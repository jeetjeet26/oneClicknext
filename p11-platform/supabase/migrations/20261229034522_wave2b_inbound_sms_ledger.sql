-- Inbound SMS replies are routed to a tenant only when exactly one lead in one
-- community has a provider-confirmed outbound text from one of the receiving
-- numbers, and no other lead has an in-flight, uncertain or unledgered send to
-- the same prospect. Everything else is quarantined: no workflow is paused and
-- the body is not attached to any tenant.
--
-- Manual SMS records a pre-transport intent ('attempting') before the provider
-- call and settles it afterwards, so a reply that races the send is serialized
-- on the prospect's phone key and never routed to a different community.
begin;

create table private.sms_outbound_ledger (
  id uuid primary key default gen_random_uuid(),
  dispatch_id uuid not null unique,
  property_id uuid not null references public.properties(id) on delete cascade,
  lead_id uuid not null references public.leads(id) on delete cascade,
  sender text not null,
  recipient text not null,
  source_kind text not null check (source_kind in ('manual_sms','workflow_sms','tour_reminder_sms','notice_sms')),
  state text not null check (state in ('attempting','accepted','failed','uncertain')),
  provider_id text,
  -- The assistant message this accepted manual send was logged as. Assistant
  -- SMS messages without such a link (historical, or written by an app build
  -- that predates the ledger) block reply routing for that prospect forever.
  message_id uuid unique references public.messages(id) on delete set null,
  sent_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  -- An accepted send is provider-confirmed: it must carry the provider id.
  constraint sms_outbound_ledger_accepted_provider_id_check
    check (state <> 'accepted' or nullif(btrim(provider_id), '') is not null),
  constraint sms_outbound_ledger_message_id_accepted_check
    check (message_id is null or (state = 'accepted' and source_kind = 'manual_sms'))
);
create index sms_outbound_ledger_route_idx on private.sms_outbound_ledger (sender, recipient, property_id, lead_id);
create index sms_outbound_ledger_recipient_state_idx on private.sms_outbound_ledger (recipient, state);

create table private.inbound_sms_replies (
  id uuid primary key default gen_random_uuid(),
  event_key text not null unique,
  sender text not null,
  senders text[] not null default '{}',
  recipient text not null,
  body text not null,
  status text not null check (status in ('routed','quarantined')),
  property_id uuid references public.properties(id) on delete cascade,
  lead_id uuid references public.leads(id) on delete cascade,
  conversation_id uuid references public.conversations(id) on delete set null,
  received_at timestamptz not null default clock_timestamp(),
  reviewed_at timestamptz,
  reviewed_by uuid references public.profiles(id) on delete set null,
  resolution_note text
);
create index inbound_sms_replies_lead_idx on private.inbound_sms_replies (property_id, lead_id, received_at desc);
create index inbound_sms_replies_status_idx on private.inbound_sms_replies (status, received_at desc);

alter table private.sms_outbound_ledger enable row level security;
alter table private.inbound_sms_replies enable row level security;
revoke all on private.sms_outbound_ledger, private.inbound_sms_replies from public, anon, authenticated;
grant select, insert, update on private.sms_outbound_ledger, private.inbound_sms_replies to service_role;

-- Phone-key expression indexes for the reply matcher (sms_phone_key is
-- immutable strict, so it is indexable). Each partial predicate is implied by
-- both the confirmed branch (state = 'accepted'/'completed') and the blocker
-- branch (first_attempt_at/started_at is not null) of record_inbound_sms_reply.
create index if not exists idx_leads_sms_phone_key
  on public.leads (private.sms_phone_key(phone)) where phone is not null;
create index if not exists idx_wf_deliv_sms_keys
  on public.workflow_deliveries (private.sms_phone_key(sender), private.sms_phone_key(recipient))
  where channel = 'sms' and (state = 'accepted' or first_attempt_at is not null);
create index if not exists idx_tour_rem_sms_keys
  on public.tour_reminder_channels (private.sms_phone_key(sender), private.sms_phone_key(recipient))
  where channel = 'sms' and (state = 'accepted' or started_at is not null);
create index if not exists idx_tour_work_notice_sms_keys
  on public.tour_schedule_work (private.sms_phone_key(dispatch->>'from'), private.sms_phone_key(dispatch->>'to'))
  where kind = 'notice_sms' and (state = 'completed' or started_at is not null);

-- Records the intent to send before the provider is called. Serialized with
-- record_inbound_sms_reply on the prospect's phone key.
create function public.begin_sms_outbound_attempt(
  p_dispatch_id uuid, p_property_id uuid, p_lead_id uuid, p_sender text, p_recipient text, p_source_kind text
) returns void language plpgsql security definer set search_path = '' as $$
declare
  snd text := private.sms_phone_key(p_sender);
  rcpt text := private.sms_phone_key(p_recipient);
  existing private.sms_outbound_ledger;
begin
  if p_dispatch_id is null or snd is null or rcpt is null then
    raise exception 'Invalid dispatch, sender or recipient' using errcode = '22023';
  end if;
  if p_source_kind is null or p_source_kind not in ('manual_sms','workflow_sms','tour_reminder_sms','notice_sms') then
    raise exception 'Invalid SMS source kind' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(rcpt, 73));
  if not exists (
    select 1 from public.leads l
     where l.id = p_lead_id and l.property_id = p_property_id and private.sms_phone_key(l.phone) = rcpt
  ) then
    raise exception 'Lead does not match property and recipient' using errcode = '22023';
  end if;
  select * into existing from private.sms_outbound_ledger where dispatch_id = p_dispatch_id;
  if found then
    if existing.property_id is distinct from p_property_id or existing.lead_id is distinct from p_lead_id
       or existing.sender is distinct from snd or existing.recipient is distinct from rcpt
       or existing.source_kind is distinct from p_source_kind then
      raise exception 'Dispatch id already used for a different SMS target' using errcode = '22023';
    end if;
    return;
  end if;
  insert into private.sms_outbound_ledger(dispatch_id, property_id, lead_id, sender, recipient, source_kind, state)
  values (p_dispatch_id, p_property_id, p_lead_id, snd, rcpt, p_source_kind, 'attempting')
  on conflict (dispatch_id) do nothing;
end;
$$;

-- Settles an attempt. Only 'attempting' and 'uncertain' rows can move; settled
-- rows are left untouched so a late retry cannot rewrite history. An accepted
-- manual send may link the assistant message it was logged as, which is what
-- retires that message as a reply-routing blocker.
create function public.finish_sms_outbound_attempt(
  p_dispatch_id uuid, p_state text, p_provider_id text default null, p_message_id uuid default null
) returns void language plpgsql security definer set search_path = '' as $$
declare
  v_provider text := nullif(btrim(p_provider_id), '');
  v_recipient text;
  v_property_id uuid;
  v_lead_id uuid;
  v_source_kind text;
begin
  if p_dispatch_id is null or p_state is null or p_state not in ('accepted','failed','uncertain') then
    raise exception 'Invalid SMS attempt state' using errcode = '22023';
  end if;
  if p_state = 'accepted' and v_provider is null then
    raise exception 'Accepted SMS requires a provider id' using errcode = '22023';
  end if;
  -- These columns never change after begin_sms_outbound_attempt, so it is safe
  -- to read them before taking the same per-prospect lock as begin/record_inbound.
  select o.recipient, o.property_id, o.lead_id, o.source_kind
    into v_recipient, v_property_id, v_lead_id, v_source_kind
    from private.sms_outbound_ledger o where o.dispatch_id = p_dispatch_id;
  if not found then
    raise exception 'Unknown SMS dispatch' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(v_recipient, 73));
  if p_message_id is not null then
    if p_state <> 'accepted' or v_source_kind <> 'manual_sms' then
      raise exception 'Only an accepted manual SMS can link a message' using errcode = '22023';
    end if;
    if not exists (
      select 1 from public.messages m
        join public.conversations cv on cv.id = m.conversation_id
       where m.id = p_message_id and cv.property_id = v_property_id and cv.lead_id = v_lead_id
         and cv.channel = 'sms' and m.role = 'assistant'
    ) then
      raise exception 'Message does not match the SMS dispatch' using errcode = '22023';
    end if;
  end if;
  update private.sms_outbound_ledger
     set state = p_state,
         provider_id = v_provider,
         message_id = coalesce(p_message_id, message_id),
         updated_at = clock_timestamp()
   where dispatch_id = p_dispatch_id and state in ('attempting','uncertain');
end;
$$;

-- p_senders are our receiving numbers (Telnyx `to`, all destinations of one
-- message); p_recipient is the prospect (Telnyx `from`), matching
-- record_workflow_sms_optout.
create function public.record_inbound_sms_reply(p_senders text[], p_recipient text, p_message_id text, p_text text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  rcpt text := private.sms_phone_key(p_recipient);
  v_senders text[];
  v_body text := left(coalesce(p_text, ''), 8000);
  v_event_key text;
  v_reply_id uuid;
  v_confirmed_count integer;
  v_blocker_count integer;
  v_other_blocker_count integer;
  v_property_id uuid;
  v_lead_id uuid;
  v_conversation_id uuid;
begin
  if rcpt is null or nullif(btrim(p_message_id), '') is null
     or p_senders is null or cardinality(p_senders) = 0
     or exists (select 1 from unnest(p_senders) s where private.sms_phone_key(s) is null) then
    return '{"state":"invalid"}'::jsonb;
  end if;
  select array_agg(distinct private.sms_phone_key(s) order by private.sms_phone_key(s))
    into v_senders from unnest(p_senders) s;
  if v_senders is null or cardinality(v_senders) = 0 then
    return '{"state":"invalid"}'::jsonb;
  end if;

  perform pg_advisory_xact_lock(hashtextextended(rcpt, 73));

  -- One provider message is one reply, however many of our numbers it reached.
  v_event_key := public.crm_configuration_hash(jsonb_build_array('telnyx_inbound_sms_v2', rcpt, btrim(p_message_id)));
  insert into private.inbound_sms_replies(event_key, sender, senders, recipient, body, status)
  values (v_event_key, v_senders[1], v_senders, rcpt, v_body, 'quarantined')
  on conflict (event_key) do nothing
  returning id into v_reply_id;
  if v_reply_id is null then return '{"state":"replayed"}'::jsonb; end if;

  with confirmed as (
  -- Provider-confirmed sends only.
    select distinct e.property_id, e.lead_id
      from (
        select o.property_id, o.lead_id from private.sms_outbound_ledger o
         where o.state = 'accepted' and nullif(btrim(o.provider_id), '') is not null
           and o.sender = any(v_senders) and o.recipient = rcpt
        union
        select d.property_id, d.lead_id from public.workflow_deliveries d
         where d.channel = 'sms' and d.state = 'accepted' and nullif(btrim(d.provider_id), '') is not null
           and private.sms_phone_key(d.sender) = any(v_senders) and private.sms_phone_key(d.recipient) = rcpt
        union
        select w.property_id, w.lead_id from public.tour_reminder_channels c
          join public.tour_schedule_work w on w.id = c.work_id
         where c.channel = 'sms' and c.state = 'accepted' and nullif(btrim(c.provider_id), '') is not null
           and private.sms_phone_key(c.sender) = any(v_senders) and private.sms_phone_key(c.recipient) = rcpt
        union
        select w.property_id, w.lead_id from public.tour_schedule_work w
         where w.kind = 'notice_sms' and w.state = 'completed' and nullif(btrim(w.receipt->>'messageId'), '') is not null
           and private.sms_phone_key(w.dispatch->>'from') = any(v_senders) and private.sms_phone_key(w.dispatch->>'to') = rcpt
      ) e
      join public.leads l on l.id = e.lead_id and l.property_id = e.property_id and private.sms_phone_key(l.phone) = rcpt
  ), blockers as (
  -- In-flight or uncertain sends, plus every assistant SMS message that is not
  -- linked to an accepted manual_sms ledger row. Unlinked messages (sent before
  -- the ledger existed, or by an older app build during rollout) carry no
  -- sender, so any of them blocks; later ledger rows never retire them.
    select distinct e.property_id, e.lead_id
      from (
        select o.property_id, o.lead_id from private.sms_outbound_ledger o
         where o.state in ('attempting','uncertain') and o.sender = any(v_senders) and o.recipient = rcpt
        union
        select d.property_id, d.lead_id from public.workflow_deliveries d
         where d.channel = 'sms' and d.state in ('running','review') and d.first_attempt_at is not null
           and private.sms_phone_key(d.sender) = any(v_senders) and private.sms_phone_key(d.recipient) = rcpt
        union
        select w.property_id, w.lead_id from public.tour_reminder_channels c
          join public.tour_schedule_work w on w.id = c.work_id
         where c.channel = 'sms' and c.state in ('running','review') and c.started_at is not null
           and private.sms_phone_key(c.sender) = any(v_senders) and private.sms_phone_key(c.recipient) = rcpt
        union
        select w.property_id, w.lead_id from public.tour_schedule_work w
         where w.kind = 'notice_sms' and w.state in ('running','review') and w.started_at is not null
           and private.sms_phone_key(w.dispatch->>'from') = any(v_senders) and private.sms_phone_key(w.dispatch->>'to') = rcpt
      ) e
      join public.leads l on l.id = e.lead_id and l.property_id = e.property_id and private.sms_phone_key(l.phone) = rcpt
    union
    -- Unlinked or tenant-mismatched assistant SMS history, keyed by the lead's
    -- own property and phone. A conversation whose property differs from its
    -- lead's (or is null) always blocks, so a mismatched row can never drop
    -- out of the blocker set or be absorbed by the lead's confirmed send.
    select l.property_id, l.id from public.conversations cv
      join public.messages m on m.conversation_id = cv.id
      join public.leads l on l.id = cv.lead_id and private.sms_phone_key(l.phone) = rcpt
     where cv.channel = 'sms' and m.role = 'assistant'
       and (
         cv.property_id is distinct from l.property_id
         or not exists (
           select 1 from private.sms_outbound_ledger o
            where o.message_id = m.id
              and o.property_id = l.property_id
              and o.lead_id = l.id
              and o.source_kind = 'manual_sms'
              and o.state = 'accepted'
              and nullif(btrim(o.provider_id), '') is not null
         )
       )
    union
    -- The mismatched conversation's own tenant key never equals the lead's
    -- confirmed (property, lead) pair, so it counts as another blocker.
    select cv.property_id, l.id from public.conversations cv
      join public.messages m on m.conversation_id = cv.id
      join public.leads l on l.id = cv.lead_id and private.sms_phone_key(l.phone) = rcpt
     where cv.channel = 'sms' and m.role = 'assistant'
       and cv.property_id is distinct from l.property_id
  )
  select (select count(*)::integer from confirmed),
         (select count(*)::integer from blockers),
         (select count(*)::integer from blockers b
           where not exists (select 1 from confirmed c where c.property_id is not distinct from b.property_id and c.lead_id = b.lead_id)),
         (select c.property_id from confirmed c order by c.property_id, c.lead_id limit 1),
         (select c.lead_id from confirmed c order by c.property_id, c.lead_id limit 1)
    into v_confirmed_count, v_blocker_count, v_other_blocker_count, v_property_id, v_lead_id;

  if v_confirmed_count <> 1 or v_other_blocker_count > 0 then
    -- Ambiguous or unknown: leave the reply in quarantine with no tenant link
    -- and do not touch any tenant's workflows.
    return jsonb_build_object('state', 'quarantined', 'replyId', v_reply_id,
      'matchCount', v_confirmed_count, 'blockerCount', v_blocker_count);
  end if;

  perform pg_advisory_xact_lock(hashtextextended(v_property_id::text, 12));
  -- A reply stops automated follow-up until staff review it.
  update public.lead_workflows
     set status = 'paused', next_action_at = null, updated_at = now()
   where lead_id = v_lead_id and status = 'active';

  select c.id into v_conversation_id from public.conversations c
   where c.property_id = v_property_id and c.lead_id = v_lead_id and c.channel = 'sms'
   order by c.created_at nulls last, c.id limit 1;
  if v_conversation_id is null then
    insert into public.conversations(property_id, lead_id, channel)
    values (v_property_id, v_lead_id, 'sms') returning id into v_conversation_id;
  end if;
  insert into public.messages(conversation_id, role, content) values (v_conversation_id, 'user', v_body);
  insert into public.lead_activities(lead_id, type, description, metadata)
  values (v_lead_id, 'note', 'Inbound SMS reply received. Follow-up paused for staff review.',
          jsonb_build_object('reply_id', v_reply_id, 'channel', 'sms'));
  update private.inbound_sms_replies
     set status = 'routed', property_id = v_property_id, lead_id = v_lead_id, conversation_id = v_conversation_id
   where id = v_reply_id;
  return jsonb_build_object('state', 'routed', 'replyId', v_reply_id);
end;
$$;

revoke all on function public.begin_sms_outbound_attempt(uuid, uuid, uuid, text, text, text) from public, anon, authenticated;
revoke all on function public.finish_sms_outbound_attempt(uuid, text, text, uuid) from public, anon, authenticated;
revoke all on function public.record_inbound_sms_reply(text[], text, text, text) from public, anon, authenticated;
grant execute on function public.begin_sms_outbound_attempt(uuid, uuid, uuid, text, text, text) to service_role;
grant execute on function public.finish_sms_outbound_attempt(uuid, text, text, uuid) to service_role;
grant execute on function public.record_inbound_sms_reply(text[], text, text, text) to service_role;

notify pgrst, 'reload schema';
commit;
