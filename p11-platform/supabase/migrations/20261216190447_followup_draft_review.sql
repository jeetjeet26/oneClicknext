-- Lock reviewed definitions and their messages together. A save never enables
-- delivery, updates a shared template or changes an enrolled lead's sequence.
begin;
create function public.review_followup_workflows(
  p_actor_id uuid, p_property_id uuid, p_action text,
  p_expected jsonb, p_templates jsonb, p_edits jsonb
) returns text language plpgsql security invoker set search_path = '' as $$
declare
  w public.workflow_definitions;
  t public.follow_up_templates;
  expected jsonb;
  step jsonb;
  edit jsonb;
  i integer;
  chosen uuid[] := '{}';
  new_steps jsonb := '[]';
  new_slug text;
  minutes numeric;
  content text;
  title text;
begin
  if public.brain_can(p_actor_id,p_property_id,'manage') is not true or not exists (
    select 1 from public.profiles u join public.properties p on p.org_id = u.org_id
    where u.id = p_actor_id and p.id = p_property_id and u.role in ('admin','manager')
  ) then return 'forbidden'; end if;

  if coalesce(p_action,'') not in ('edit','activate','pause')
     or jsonb_typeof(p_expected) is distinct from 'array'
     or jsonb_array_length(p_expected) not between 1 and 100
     or jsonb_typeof(p_templates) is distinct from 'array'
     or jsonb_typeof(p_edits) is distinct from 'array'
     or (p_action = 'edit' and jsonb_array_length(p_expected) <> 1)
     or (p_action <> 'edit' and jsonb_array_length(p_edits) <> 0)
  then return 'invalid'; end if;

  perform pg_advisory_xact_lock(hashtextextended(p_property_id::text,12));
  for expected in select value from jsonb_array_elements(p_expected) order by value->>'id' loop
    select * into w from public.workflow_definitions
      where property_id = p_property_id and id = (expected->>'id')::uuid for update;
    if not found or w.id = any(chosen)
       or w.is_active is distinct from (p_action = 'pause')
       or w.updated_at is distinct from (expected->>'updated_at')::timestamptz
       or w.name is distinct from expected->>'name'
       or w.trigger_on is distinct from expected->>'trigger_on'
       or w.steps is distinct from expected->'steps'
       or coalesce(w.exit_conditions,'null'::jsonb) is distinct from expected->'exit_conditions'
    then return 'changed'; end if;
    chosen := array_append(chosen,w.id);
    if p_action = 'pause' then continue; end if;
    if not public.valid_followup_steps(w.steps) then return 'invalid'; end if;
    for step in select value from jsonb_array_elements(w.steps) loop
      if step->>'action' = 'wait' then continue; end if;
      select * into t from public.follow_up_templates
        where property_id = p_property_id and slug = step->>'template_slug' for share;
      if not found or t.is_active is not true or t.channel <> step->>'action'
         or not (p_templates @> jsonb_build_array(jsonb_build_object(
           'slug',t.slug,'channel',t.channel,'is_active',t.is_active,'subject',t.subject,'body',t.body
         )))
      then return 'changed'; end if;
      if p_action = 'activate' and (nullif(trim(t.body),'') is null
        or (t.channel = 'email' and nullif(trim(t.subject),'') is null))
      then return 'invalid'; end if;
    end loop;
  end loop;

  if p_action in ('activate','pause') then
    update public.workflow_definitions set is_active = (p_action = 'activate'), updated_at = clock_timestamp()
      where property_id = p_property_id and id = any(chosen);
    return 'saved';
  end if;

  if exists (select 1 from public.lead_workflows where workflow_id = w.id and status in ('active','paused'))
  then return 'enrolled'; end if;
  if jsonb_array_length(w.steps) <> jsonb_array_length(p_edits) then return 'invalid'; end if;

  for i in 0 .. jsonb_array_length(w.steps)-1 loop
    step := w.steps->i;
    edit := p_edits->i;
    minutes := (edit->>'delayMinutes')::numeric;
    if edit->>'action' is distinct from step->>'action'
      or minutes is null or minutes <> trunc(minutes) or minutes not between 0 and 43200
    then raise exception 'Invalid draft step' using errcode='22023'; end if;
    if minutes <> round((step->>'delay_hours')::numeric * 60) then
      step := jsonb_set(step, '{delay_hours}', to_jsonb(round(minutes / 60, 10)));
    end if;
    if step->>'action' <> 'wait' then
      select * into strict t from public.follow_up_templates
        where property_id = p_property_id and slug = step->>'template_slug';
      content := edit->>'body';
      title := edit->>'subject';
      if nullif(trim(content),'') is null or length(content) > 10000
        or (t.channel = 'sms' and (length(content) > 1600 or title is not null))
        or (t.channel = 'email' and (nullif(trim(title),'') is null or length(title) > 200 or title ~ E'[\r\n]'))
      then raise exception 'Invalid draft message' using errcode='22023'; end if;
      if content is distinct from t.body or title is distinct from t.subject then
        new_slug := 'follow-up-' || gen_random_uuid()::text;
        insert into public.follow_up_templates(property_id,slug,name,channel,body,subject,variables,is_active)
        values (p_property_id,new_slug,t.name,t.channel,content,title,
          (select coalesce(jsonb_agg(distinct token[1]),'[]'::jsonb)
             from regexp_matches(concat(content,' ',title),'[{](first_name|last_name|property_name|tour_link)[}]','g') as token),
          true);
        step := jsonb_set(step, '{template_slug}', to_jsonb(new_slug));
      end if;
    end if;
    new_steps := new_steps || jsonb_build_array(step);
  end loop;
  if new_steps = w.steps then return 'unchanged'; end if;
  update public.workflow_definitions set steps = new_steps, is_active = false, updated_at = clock_timestamp()
    where id = w.id and property_id = p_property_id;
  return 'saved';
end $$;
revoke all on function public.review_followup_workflows(uuid,uuid,text,jsonb,jsonb,jsonb) from public,anon,authenticated;
grant execute on function public.review_followup_workflows(uuid,uuid,text,jsonb,jsonb,jsonb) to service_role;
commit;
