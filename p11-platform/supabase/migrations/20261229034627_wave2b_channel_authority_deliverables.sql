-- Wave 2B / Phase 1B: split agency channel authority and deliverable vs. placement accounting.
-- Additive only. Publishing stays default-on: a community with no authority rows publishes exactly as before.
begin;

create table if not exists public.community_channel_authorities (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  property_id uuid not null references public.properties(id) on delete cascade,
  channel text not null check (channel in ('instagram','facebook','linkedin','tiktok','x','google_business_profile')),
  action text not null check (action in ('publish','profile_edit','review_reply')),
  authority_holder text not null check (authority_holder in ('p11','other_agency','client','shared')),
  p11_capability text not null check (p11_capability in ('publish','suggest_only','view_only')),
  effective_start date not null default current_date,
  effective_end date check (effective_end is null or effective_end >= effective_start),
  notes text check (notes is null or length(notes) <= 1000),
  updated_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp()
);

create index if not exists community_channel_authorities_lookup_idx
  on public.community_channel_authorities (property_id, channel, action, effective_start desc);

alter table public.community_channel_authorities enable row level security;
revoke all on table public.community_channel_authorities from public, anon, authenticated;
grant select, insert, update, delete on table public.community_channel_authorities to service_role;
drop policy if exists community_channel_authorities_service_role on public.community_channel_authorities;
create policy community_channel_authorities_service_role on public.community_channel_authorities
  for all to service_role using (true) with check (true);

alter table public.social_content_packages
  add column if not exists delivered_by text not null default 'p11' check (delivered_by in ('p11','other_agency','client')),
  add column if not exists counting_rule text not null default 'per_concept' check (counting_rule in ('per_concept','per_localized_variant')),
  add column if not exists deliverable_count_override integer check (deliverable_count_override is null or deliverable_count_override >= 0);

-- Default-on: true unless an active publish row for this channel restricts P11. Most restrictive row wins.
create or replace function private.channel_publish_allowed(p_property_id uuid, p_channel text, p_on_date date)
returns boolean language sql stable security invoker set search_path = '' as $$
  select not exists (
    select 1
    from public.community_channel_authorities a
    where a.property_id = p_property_id
      and a.channel = case when lower(trim(coalesce(p_channel,''))) = 'twitter' then 'x' else lower(trim(coalesce(p_channel,''))) end
      and a.action = 'publish'
      and a.effective_start <= p_on_date
      and (a.effective_end is null or a.effective_end >= p_on_date)
      and a.p11_capability <> 'publish'
  );
$$;
revoke all on function private.channel_publish_allowed(uuid, text, date) from public, anon, authenticated;
grant execute on function private.channel_publish_allowed(uuid, text, date) to service_role;

-- Body verbatim from 20260917201115_phase_five_forgestudio_sources.sql plus the channel authority check.
-- 20261013234107 renamed that body to public._brain_schedule_forgestudio_publications and placed a
-- security definer brain_can(p_actor_id,p_property_id,'manage') guard at public.schedule_forgestudio_publications.
-- Replace only the inner body so the guarded wrapper stays exactly as it is.
create or replace function public._brain_schedule_forgestudio_publications(p_id uuid,p_property_id uuid,p_actor_id uuid,p_payload jsonb) returns jsonb language plpgsql security invoker set search_path='' as $$
declare response jsonb;revision public.social_content_revisions;pkg public.social_content_packages;destination jsonb;connection public.social_connections;variant public.social_content_variants;job uuid;attempt uuid;publication public.social_publications;results jsonb:='[]';seen text[]:='{}';identity text;scheduled timestamptz;tz text;publications uuid[]:='{}';
begin
 response:=public.forgestudio_command_start(p_id,p_property_id,p_actor_id,'publications.scheduled',p_payload);if response->>'state'<>'new' then return response;end if;
 if jsonb_typeof(p_payload->'destinations') is distinct from 'array' or jsonb_array_length(p_payload->'destinations') not between 1 and 20 then raise exception 'Choose one to twenty destinations';end if;
 select * into revision from public.social_content_revisions where id=(p_payload->>'revisionId')::uuid and property_id=p_property_id for update;
 if not found then return '{"state":"not_found"}';end if;
 select * into pkg from public.social_content_packages where id=revision.package_id for update;
 if revision.approval_status<>'approved' or pkg.current_revision_id is distinct from revision.id or revision.content_hash is distinct from p_payload->>'contentHash' then return '{"state":"stale_revision"}';end if;
 response:=public.check_forgestudio_sources(p_property_id,revision.context_snapshot_id,revision.content);if response->>'state'<>'current' then return response;end if;
 if not exists(select 1 from public.profiles u where u.id=revision.approved_by and u.org_id=revision.org_id and u.role in('admin','manager')) then return '{"state":"approval_access_changed"}';end if;
 -- Validate every destination before creating any executable job.
 for destination in select value from jsonb_array_elements(p_payload->'destinations') loop
  select * into connection from public.social_connections where id=(destination->>'connectionId')::uuid and property_id=p_property_id and is_active for share;
  if not found or nullif(connection.account_id,'') is null then return '{"state":"connection_unavailable"}';end if;
  select * into variant from public.social_content_variants where id=(destination->>'variantId')::uuid and revision_id=revision.id and property_id=p_property_id and platform=case when connection.platform='twitter' then 'x' else connection.platform end;
  if not found or variant.validation->'issues' is distinct from '[]'::jsonb then return '{"state":"variant_unavailable"}';end if;
  identity:=connection.id::text||':'||variant.id::text;
  if identity=any(seen) then return '{"state":"duplicate_destination"}';end if;seen:=array_append(seen,identity);
  if exists(select 1 from public.social_publications where variant_id=variant.id and connection_id=connection.id and status in('scheduled','queued','publishing','reconciling','published')) then return '{"state":"already_scheduled"}';end if;
  if exists(select 1 from public.social_publications p join public.social_publication_attempts a on a.publication_id=p.id where p.variant_id=variant.id and p.connection_id=connection.id) then return '{"state":"history_review_required"}';end if;
  scheduled:=(destination->>'scheduledFor')::timestamptz;tz:=destination->>'timezone';
  if scheduled is null or not isfinite(scheduled) or scheduled<clock_timestamp() or scheduled>clock_timestamp()+interval '366 days' then return '{"state":"schedule_time_required"}';end if;
  if tz is null or not exists(select 1 from pg_timezone_names where name=tz) then return '{"state":"timezone_required"}';end if;
  -- Split agency authority: the most restrictive active publish authority wins on both the scheduled
  -- calendar day and today, each taken in the destination's validated IANA time zone.
  if not private.channel_publish_allowed(p_property_id,variant.platform,(scheduled at time zone tz)::date)
     or not private.channel_publish_allowed(p_property_id,variant.platform,(clock_timestamp() at time zone tz)::date) then
    return '{"state":"channel_authority_restricted"}';
  end if;
  if (nullif(destination->>'experimentKey','') is null)<>(nullif(destination->>'experimentGroup','') is null) or destination->>'experimentGroup' not in('control','treatment') then return '{"state":"experiment_invalid"}';end if;
 end loop;
 for destination in select value from jsonb_array_elements(p_payload->'destinations') loop
  select * into connection from public.social_connections where id=(destination->>'connectionId')::uuid;
  select * into variant from public.social_content_variants where id=(destination->>'variantId')::uuid;
  scheduled:=(destination->>'scheduledFor')::timestamptz;job:=gen_random_uuid();attempt:=gen_random_uuid();
  insert into public.shared_jobs(id,org_id,property_id,domain,subject_type,lifecycle_status,status_reason,dedupe_key,payload,available_at,max_attempts)
  values(job,revision.org_id,p_property_id,'forgestudio.publication','social_publication','queued','scheduled','publication:'||p_id||':'||variant.id||':'||connection.id,jsonb_build_object('revisionId',revision.id,'variantId',variant.id,'connectionId',connection.id,'scheduledFor',scheduled),scheduled,1);
  insert into public.shared_action_attempts(id,job_id,org_id,property_id,action_type,lifecycle_status,proposal_decision_status,execution_status,requested_by,reviewed_by,request_payload,execution_payload,policy_snapshot,rollback_metadata,policy_reason,proposed_at,decided_at)
  values(attempt,job,revision.org_id,p_property_id,'publish_social_content_revision','queued','approved','approved_pending_execution',p_actor_id,revision.approved_by,jsonb_build_object('revisionId',revision.id,'variantId',variant.id,'connectionId',connection.id,'scheduledFor',scheduled),jsonb_build_object('revisionId',revision.id,'variantId',variant.id,'connectionId',connection.id,'scheduledFor',scheduled),jsonb_build_object('policy','forgestudio.social-publishing','version','2026-09-17','contentHash',revision.content_hash,'exactRevisionApproved',true),'{"supportedBeforeRemotePublish":true,"operation":"cancel_publication"}',revision.approval_note,clock_timestamp(),clock_timestamp());
  insert into public.shared_approvals(action_attempt_id,org_id,property_id,decision_status,decision_reason,reviewer_profile_id,decision_payload)
  values(attempt,revision.org_id,p_property_id,'approved',revision.approval_note,revision.approved_by,jsonb_build_object('revisionId',revision.id,'contentHash',revision.content_hash,'scheduledBy',p_actor_id));
  insert into public.shared_policy_decisions(org_id,property_id,job_id,action_attempt_id,policy_name,policy_version,decision_status,decision_reason,decision_payload)
  values(revision.org_id,p_property_id,job,attempt,'forgestudio.social-publishing','2026-09-17','approved',revision.approval_note,jsonb_build_object('contentHash',revision.content_hash,'scheduledFor',scheduled));
  insert into public.social_publications(org_id,property_id,package_id,revision_id,variant_id,connection_id,platform,scheduled_for,timezone,experiment_key,experiment_group,status,max_attempts,shared_job_id,shared_action_attempt_id,created_by,delivery_snapshot)
  values(revision.org_id,p_property_id,pkg.id,revision.id,variant.id,connection.id,variant.platform,scheduled,destination->>'timezone',nullif(destination->>'experimentKey',''),nullif(destination->>'experimentGroup',''),'scheduled',1,job,attempt,p_actor_id,jsonb_build_object('version','studio-delivery-v1','contentHash',revision.content_hash,'variantHash',public.crm_configuration_hash(to_jsonb(variant)),'accountId',connection.account_id,'pageId',connection.page_id,'platform',connection.platform,'connectionId',connection.id)) returning * into publication;
  update public.shared_jobs set subject_id=publication.id where id=job;
  results:=results||jsonb_build_array(to_jsonb(publication));publications:=array_append(publications,publication.id);
 end loop;
 update public.social_content_packages set status='scheduled',updated_at=clock_timestamp() where id=pkg.id;
 return public.forgestudio_command_finish(p_id,p_property_id,p_actor_id,'publications.scheduled',p_payload,jsonb_build_object('revisionId',revision.id,'packageStatus',pkg.status),jsonb_build_object('revisionId',revision.id,'publicationIds',publications,'count',cardinality(publications)),jsonb_build_object('publications',results,'publicationIds',publications,'count',cardinality(publications)),jsonb_build_object('contextId',revision.context_snapshot_id));
end;$$;

-- Only the security definer wrapper may call the inner body.
revoke all on function public._brain_schedule_forgestudio_publications(uuid,uuid,uuid,jsonb) from public, anon, authenticated, service_role;

-- Verbatim from 20260918001027_phase_five_forgestudio_connections.sql (latest definition) plus the channel authority check.
create or replace function public.prepare_forgestudio_publication_write(p_job_id uuid,p_worker text,p_claim_id uuid,p_fingerprint text default null) returns jsonb language plpgsql security invoker set search_path='' as $$
declare publication public.social_publications;job public.shared_jobs;revision public.social_content_revisions;pkg public.social_content_packages;variant public.social_content_variants;connection public.social_connections;source_check jsonb;fingerprint text;receipt public.forgestudio_publication_receipts;publication_tz text;begin
 select * into publication from public.social_publications where shared_job_id=p_job_id;
 if not found then return '{"state":"publication_missing"}';end if;
 perform pg_advisory_xact_lock(hashtextextended(publication.property_id::text,12));
 select * into job from public.shared_jobs where id=p_job_id for update;
 select * into publication from public.social_publications where id=publication.id for update;
 if job.domain<>'forgestudio.publication' or job.subject_id is distinct from publication.id::text or job.property_id is distinct from publication.property_id or job.org_id is distinct from publication.org_id then return '{"state":"job_mismatch"}';end if;
 if exists(select 1 from public.forgestudio_publication_receipts r where r.publication_id=publication.id and r.kind='write_intent') then return '{"state":"write_already_recorded"}';end if;
 if p_claim_id is null or nullif(p_worker,'') is null or job.lifecycle_status<>'running' or job.lease_owner is distinct from p_worker or job.lease_expires_at is null or job.lease_expires_at<=clock_timestamp() then return '{"state":"lease_lost"}';end if;
 if publication.delivery_snapshot is null or publication.status not in('scheduled','queued') or exists(select 1 from public.social_publication_attempts where publication_id=publication.id) then return '{"state":"history_review_required"}';end if;
 select * into revision from public.social_content_revisions where id=publication.revision_id;
 select * into pkg from public.social_content_packages where id=publication.package_id;
 select * into variant from public.social_content_variants where id=publication.variant_id;
 select * into connection from public.social_connections where id=publication.connection_id for share;
 if revision.id is null or variant.id is null or revision.approval_status<>'approved' or pkg.current_revision_id is distinct from revision.id or revision.content_hash is distinct from publication.delivery_snapshot->>'contentHash' or public.crm_configuration_hash(to_jsonb(variant)) is distinct from publication.delivery_snapshot->>'variantHash' or variant.validation->'issues' is distinct from '[]'::jsonb then return '{"state":"approval_changed"}';end if;
 source_check:=public.check_forgestudio_sources(publication.property_id,revision.context_snapshot_id,revision.content);if source_check->>'state'<>'current' then return source_check;end if;
 if not exists(select 1 from public.properties p join public.profiles u on u.org_id=p.org_id where p.id=publication.property_id and p.org_id=publication.org_id and u.id=revision.approved_by and u.role in('admin','manager')) or not exists(select 1 from public.profiles where id=publication.created_by and org_id=publication.org_id) then return '{"state":"access_changed"}';end if;
 if connection.id is null or connection.is_active is not true or connection.property_id is distinct from publication.property_id or connection.account_id is distinct from publication.delivery_snapshot->>'accountId' or connection.page_id is distinct from publication.delivery_snapshot->>'pageId' or connection.platform is distinct from publication.delivery_snapshot->>'platform' then return '{"state":"destination_changed"}';end if;
 if connection.token_expires_at is not null and connection.token_expires_at<=clock_timestamp()+interval '10 minutes' then return '{"state":"reconnect_required"}';end if;
 if not public.forgestudio_social_grant_ready(connection) then return '{"state":"grant_review_required"}';end if;
 -- Split agency authority can change after scheduling; recheck before preparing or recording write intent,
 -- on today and on the scheduled day, both in the publication's validated IANA time zone.
 publication_tz:=coalesce(nullif(publication.timezone,''),'UTC');
 if not exists(select 1 from pg_timezone_names where name=publication_tz) then publication_tz:='UTC';end if;
 if not private.channel_publish_allowed(publication.property_id,variant.platform,(clock_timestamp() at time zone publication_tz)::date)
    or not private.channel_publish_allowed(publication.property_id,variant.platform,(publication.scheduled_for at time zone publication_tz)::date) then
   return '{"state":"channel_authority_restricted"}';
 end if;
 fingerprint:=public.crm_configuration_hash(jsonb_build_object('snapshot',publication.delivery_snapshot,'accessToken',connection.access_token,'pageAccessToken',connection.page_access_token,'refreshToken',connection.refresh_token,'tokenExpiresAt',connection.token_expires_at,'securityVersion',connection.security_version));
 if p_fingerprint is null then return jsonb_build_object('state','prepared','fingerprint',fingerprint,'publication',to_jsonb(publication),'variant',to_jsonb(variant),'connection',to_jsonb(connection));end if;
 if p_fingerprint is distinct from fingerprint then return '{"state":"destination_changed"}';end if;
 insert into public.forgestudio_publication_receipts(property_id,publication_id,job_id,claim_id,worker_id,kind,evidence)
 values(publication.property_id,publication.id,job.id,p_claim_id,p_worker,'write_intent',jsonb_build_object('snapshot',publication.delivery_snapshot,'idempotencyKey','publication:'||publication.id,'origin','system_worker')) returning * into receipt;
 insert into public.social_publication_attempts(publication_id,org_id,property_id,shared_action_attempt_id,attempt_number,idempotency_key,status,request_summary)
 values(publication.id,publication.org_id,publication.property_id,publication.shared_action_attempt_id,job.attempt_count,'publication:'||publication.id,'running',jsonb_build_object('claimId',p_claim_id,'receiptId',receipt.id,'contentHash',revision.content_hash,'accountId',connection.account_id));
 update public.social_publications set status='publishing',attempt_count=job.attempt_count,updated_at=clock_timestamp() where id=publication.id;
 update public.shared_action_attempts set lifecycle_status='running',execution_status='executing',updated_at=clock_timestamp() where id=publication.shared_action_attempt_id;
 return jsonb_build_object('state','proceed_once','receiptId',receipt.id,'publicationId',publication.id,'idempotencyKey','publication:'||publication.id);
end;$$;

revoke all on function public.prepare_forgestudio_publication_write(uuid,text,uuid,text) from public,anon,authenticated;
grant execute on function public.prepare_forgestudio_publication_write(uuid,text,uuid,text) to service_role;

-- Channel authority writes serialize on the same property lock as prepare_forgestudio_publication_write and
-- forgestudio_command_start, so a restriction cannot interleave with a publication being prepared or scheduled.
create or replace function public.create_community_channel_authority(p_actor_id uuid, p_property_id uuid, p_payload jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_org_id uuid;
  v_channel text;
  v_action text;
  v_holder text;
  v_capability text;
  v_start date;
  v_end date;
  v_notes text;
  v_row public.community_channel_authorities;
begin
  if p_actor_id is null or p_property_id is null or jsonb_typeof(p_payload) is distinct from 'object' then
    return '{"state":"invalid"}';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(p_property_id::text, 12));
  select p.org_id into v_org_id
  from public.properties p
  join public.profiles u on u.org_id = p.org_id
  where p.id = p_property_id and u.id = p_actor_id and u.role in ('admin','manager');
  if v_org_id is null or not public.brain_can(p_actor_id, p_property_id, 'manage') then
    return '{"state":"forbidden"}';
  end if;

  v_channel := lower(trim(coalesce(p_payload->>'channel','')));
  if v_channel = 'twitter' then v_channel := 'x'; end if;
  v_action := p_payload->>'action';
  v_holder := p_payload->>'authorityHolder';
  v_capability := p_payload->>'p11Capability';
  v_notes := nullif(trim(coalesce(p_payload->>'notes','')), '');
  if v_channel not in ('instagram','facebook','linkedin','tiktok','x','google_business_profile')
     or v_action is null or v_action not in ('publish','profile_edit','review_reply')
     or v_holder is null or v_holder not in ('p11','other_agency','client','shared')
     or v_capability is null or v_capability not in ('publish','suggest_only','view_only')
     or coalesce(p_payload->>'effectiveStart','') !~ '^\d{4}-\d{2}-\d{2}$'
     or (nullif(p_payload->>'effectiveEnd','') is not null and p_payload->>'effectiveEnd' !~ '^\d{4}-\d{2}-\d{2}$')
     or (v_notes is not null and length(v_notes) > 1000) then
    return '{"state":"invalid"}';
  end if;
  begin
    v_start := (p_payload->>'effectiveStart')::date;
    v_end := nullif(p_payload->>'effectiveEnd','')::date;
  exception when others then
    return '{"state":"invalid"}';
  end;
  if to_char(v_start, 'YYYY-MM-DD') <> p_payload->>'effectiveStart'
     or (v_end is not null and (to_char(v_end, 'YYYY-MM-DD') <> p_payload->>'effectiveEnd' or v_end < v_start)) then
    return '{"state":"invalid"}';
  end if;

  insert into public.community_channel_authorities
    (org_id, property_id, channel, action, authority_holder, p11_capability, effective_start, effective_end, notes, updated_by)
  values (v_org_id, p_property_id, v_channel, v_action, v_holder, v_capability, v_start, v_end, v_notes, p_actor_id)
  returning * into v_row;
  return jsonb_build_object('state','saved','authority', to_jsonb(v_row));
end;
$$;
revoke all on function public.create_community_channel_authority(uuid, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.create_community_channel_authority(uuid, uuid, jsonb) to service_role;

create or replace function public.delete_community_channel_authority(p_actor_id uuid, p_property_id uuid, p_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_org_id uuid;
  v_deleted integer;
begin
  if p_actor_id is null or p_property_id is null or p_id is null then
    return '{"state":"invalid"}';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(p_property_id::text, 12));
  select p.org_id into v_org_id
  from public.properties p
  join public.profiles u on u.org_id = p.org_id
  where p.id = p_property_id and u.id = p_actor_id and u.role in ('admin','manager');
  if v_org_id is null or not public.brain_can(p_actor_id, p_property_id, 'manage') then
    return '{"state":"forbidden"}';
  end if;
  delete from public.community_channel_authorities
  where id = p_id and property_id = p_property_id and org_id = v_org_id;
  get diagnostics v_deleted = row_count;
  if v_deleted = 0 then
    return '{"state":"not_found"}';
  end if;
  return '{"state":"deleted"}';
end;
$$;
revoke all on function public.delete_community_channel_authority(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.delete_community_channel_authority(uuid, uuid, uuid) to service_role;

notify pgrst, 'reload schema';

commit;
