begin;
set local timezone='UTC';
do $test$
declare
 org uuid:=gen_random_uuid(); property uuid:=gen_random_uuid(); actor uuid:=gen_random_uuid();
 lead uuid:=gen_random_uuid(); prior_lead uuid:=gen_random_uuid(); result jsonb;
begin
 insert into public.organizations(id,name) values(org,'Lead lifecycle fixture');
 insert into auth.users(id,instance_id,aud,role,email,email_confirmed_at,created_at,updated_at)
   values(actor,'00000000-0000-0000-0000-000000000000','authenticated','authenticated',actor::text||'@fixture.invalid',now(),now(),now());
 insert into public.profiles(id,org_id,role,full_name) values(actor,org,'manager','Manager')
   on conflict(id) do update set org_id=excluded.org_id,role=excluded.role;
 insert into public.properties(id,org_id,name,address,settings) values(property,org,'Test - Harborlight','{}','{"onboarding":{"transaction":"rental"}}');
 insert into public.community_access_grants(actor_id,property_id,capabilities,granted_by)
 values(actor,property,array['read','manage','generate'],actor)
 on conflict(actor_id,property_id)do update set capabilities=excluded.capabilities;
 if has_function_privilege('service_role','public._brain_read_lead_records(uuid,uuid,jsonb)','execute')
    or has_function_privilege('authenticated','public.luma_staff_test_context(uuid,uuid,text)','execute') then
   raise exception 'An unscoped direct access path exists';end if;
 insert into public.leads(id,org_id,property_id,first_name,last_name,email,phone,source,status,created_at) values
   (lead,org,property,'New','Example','new-lead@fixture.invalid','+15555550199','manual','new',now()),
   (prior_lead,org,property,'Prior','Example','old-lead@fixture.invalid',null,'event','new',now()-interval '50 days');
 if (select score from public.leads where id=lead) is distinct from 47 then raise exception 'Initial score should be 47';end if;
 update public.leads set status='tour_booked' where id=lead;
 update public.leads set status='tour_booked' where id=lead;
 if (select score from public.leads where id=lead) is distinct from 57 or
    (select score_bucket from public.leads where id=lead) is distinct from 'warm' or
    (select count(*) from public.lead_scores where lead_id=lead)<>2 then
    raise exception 'Booking should produce one additional 57 Warm score';end if;
 result:=public.read_lead_records(actor,property,jsonb_build_object('createdFrom',current_date,'createdThrough',current_date));
 if result#>>'{pagination,total}' is distinct from '1' or result#>>'{leads,0,id}' is distinct from lead::text or
    result->>'crmState' is distinct from 'missing' then raise exception 'Expected one new lead and no CRM';end if;
 result:=public.luma_staff_test_context(actor,property,'Parking?');
 if result->>'propertyId' is distinct from property::text or result->>'publicName' is not null
    or exists(select from public.conversations where property_id=property) then
   raise exception 'Wrong QA scope or visitor record created';end if;
 begin
   perform public.luma_staff_test_context(gen_random_uuid(),property,'Parking?');
   raise exception 'An unauthorized user accessed the test context';
 exception when insufficient_privilege then null; end;
end $test$;
rollback;
