begin;
do $test$
declare
  org uuid := gen_random_uuid(); actor uuid := gen_random_uuid(); community uuid := gen_random_uuid();
  workflow uuid := gen_random_uuid(); lead uuid := gen_random_uuid();
  original jsonb := '[{"id":0,"action":"sms","delay_hours":0.083,"template_slug":"original"},{"id":1,"action":"email","delay_hours":2,"template_slug":"invite"}]';
  edits jsonb := '[{"action":"sms","delayMinutes":15,"body":"Hi {first_name}"},{"action":"email","delayMinutes":45,"body":"See {tour_link}","subject":"Welcome!"}]';
  reviewed jsonb; messages jsonb; result text; revised jsonb;
begin
  insert into public.organizations(id,name) values(org,'Follow-up test');
  insert into auth.users(id,instance_id,aud,role,email,email_confirmed_at,created_at,updated_at)
    values(actor,'00000000-0000-0000-0000-000000000000','authenticated','authenticated',actor::text||'@fixture.invalid',now(),now(),now());
  insert into public.profiles(id,org_id,role,full_name) values(actor,org,'manager','Manager')
    on conflict(id) do update set org_id=excluded.org_id, role=excluded.role;
  insert into public.properties(id,org_id,name,address,settings) values(community,org,'Workflow fixture','{}','{}');
  insert into public.community_access_grants(actor_id,property_id,capabilities,granted_by)
    values(actor,community,array['read'],actor)
    on conflict(actor_id,property_id) do update set capabilities=excluded.capabilities;
  insert into public.follow_up_templates(property_id,slug,name,channel,body,subject)
    values(community,'original','First text','sms','Hello',null),(community,'invite','Invite','email','Come visit','Tour');
  insert into public.workflow_definitions(id,property_id,name,trigger_on,steps,is_active)
    values(workflow,community,'Follow-up','lead_created',original,false),
          (gen_random_uuid(),community,'Shares a template','tour_no_show',original,true);
  select jsonb_agg(d) into reviewed from public.workflow_definitions d where id=workflow;
  select jsonb_agg(t) into messages from public.follow_up_templates t where property_id=community;
  if has_function_privilege('authenticated','public.review_followup_workflows(uuid,uuid,text,jsonb,jsonb,jsonb)','execute')
    or public.review_followup_workflows(actor,community,'edit',reviewed,messages,edits) <> 'forbidden'
  then raise exception 'Unprivileged edits should be rejected'; end if;
  update public.community_access_grants set capabilities=array['read','manage'] where actor_id=actor and property_id=community;
  result := public.review_followup_workflows(actor,community,'edit',reviewed,messages,edits);
  if result is distinct from 'saved' then raise exception 'Expected saved, got %', result; end if;
  if exists (select 1 from public.workflow_definitions where id=workflow and is_active)
    or not exists (select 1 from public.follow_up_templates where property_id=community and slug='original' and body='Hello')
    or not exists (select 1 from public.workflow_definitions d join public.follow_up_templates t
       on t.property_id=d.property_id and t.slug=d.steps#>>'{0,template_slug}'
       where d.id=workflow and (d.steps#>>'{0,delay_hours}')::numeric=0.25 and t.body='Hi {first_name}' and t.variables='["first_name"]')
    or not exists (select 1 from public.workflow_definitions d join public.follow_up_templates t
       on t.property_id=d.property_id and t.slug=d.steps#>>'{1,template_slug}'
       where d.id=workflow and (d.steps#>>'{1,delay_hours}')::numeric=0.75 and t.subject='Welcome!')
  then raise exception 'Changed a shared message, activated on save or failed to store the edits'; end if;
  select jsonb_agg(d) into revised from public.workflow_definitions d where id=workflow;
  if public.review_followup_workflows(actor,community,'activate',reviewed,messages,'[]') <> 'changed' or
     public.review_followup_workflows(actor,community,'activate',revised,messages,'[]') <> 'changed'
  then raise exception 'Stale content authorized'; end if;
  select jsonb_agg(t) into messages from public.follow_up_templates t where property_id=community;
  if public.review_followup_workflows(actor,community,'activate',revised,messages,'[]') <> 'saved'
  then raise exception 'Could not activate the reviewed draft'; end if;
  select jsonb_agg(d) into revised from public.workflow_definitions d where id=workflow;
  if public.review_followup_workflows(actor,community,'edit',revised,messages,edits) <> 'changed'
  then raise exception 'Active sequence changed'; end if;
  if public.review_followup_workflows(actor,community,'pause',revised,messages,'[]') <> 'saved'
  then raise exception 'Pause failed'; end if;
  insert into public.leads(id,org_id,property_id,first_name,last_name,email,source,status)
    values(lead,org,community,'Test','Lead',lead::text||'@fixture.invalid','manual','new');
  insert into public.lead_workflows(lead_id,workflow_id,status) values(lead,workflow,'paused');
  select jsonb_agg(d) into revised from public.workflow_definitions d where id=workflow;
  if public.review_followup_workflows(actor,community,'edit',revised,messages,edits) <> 'enrolled'
  then raise exception 'Enrolled lead was not protected'; end if;
end $test$;
rollback;
