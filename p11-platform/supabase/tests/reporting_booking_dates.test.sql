begin;
set local timezone='UTC';
do $test$
declare
 org uuid:=gen_random_uuid(); property uuid:=gen_random_uuid(); actor uuid:=gen_random_uuid();
 lead uuid:=gen_random_uuid(); prior_lead uuid:=gen_random_uuid(); outcome jsonb; f jsonb; draft jsonb;
begin
 insert into public.organizations(id,name) values(org,'Reporting dates fixture');
 insert into auth.users(id,instance_id,aud,role,email,email_confirmed_at,created_at,updated_at)
   values(actor,'00000000-0000-0000-0000-000000000000','authenticated','authenticated',actor::text||'@fixture.invalid',now(),now(),now());
 insert into public.profiles(id,org_id,role,full_name) values(actor,org,'manager','Reporting manager')
   on conflict(id) do update set org_id=excluded.org_id,role=excluded.role;
 insert into public.properties(id,org_id,name,address,settings) values(property,org,'Reporting fixture','{}','{"timezone":"UTC","onboarding":{"version":1,"subjectKind":"real_estate_development","scope":"development","sector":"residential","transaction":"rental","lifecycle":"lease_up","products":[],"sources":[],"publicContact":{"name":"","phone":"","email":"","confirmed":false}}}');
 insert into public.community_access_grants(actor_id,property_id,capabilities,granted_by)
 values(actor,property,array['read','manage'],actor)
 on conflict(actor_id,property_id)do update set capabilities=excluded.capabilities;
 if has_function_privilege('service_role','public._brain_decide_delivery(uuid,uuid,uuid,jsonb)','execute') then
   raise exception 'Direct bypass of the public delivery access wrapper';end if;
 insert into public.leads(id,org_id,property_id,first_name,last_name,email,source,created_at) values
   (lead,org,property,'New','Test','new-reporting@fixture.invalid','manual',now()),
   (prior_lead,org,property,'Prior','Test','prior-reporting@fixture.invalid','event',now()-interval '50 days');
 insert into public.tours(lead_id,property_id,tour_date,tour_time,status,created_at) values
   (lead,property,current_date+1,'12:00','scheduled',now()),
   (prior_lead,property,current_date,'10:00','completed',now()-interval '1 day'),
   (lead,property,current_date+2,'13:00','cancelled',now());
 insert into public.tour_bookings(lead_id,property_id,scheduled_date,scheduled_time,status,created_at)
   values(prior_lead,property,current_date,'10:00','completed',now()-interval '1 day');
 f:=private.delivery_funnel(property,current_date,current_date);
 if (f->'visitActivity') is distinct from '{"bookings":1,"scheduled":1,"attended":1}'::jsonb
    or f->>'inquiries' is distinct from '1' or f->>'booked' is distinct from '1'
    or f->>'attended' is distinct from '0' or f#>>'{sources,0,source}' is distinct from 'manual'
    then raise exception 'Wrong booking, visit or inquiry dates: %',f; end if;
 f:=private.delivery_funnel(property,current_date+1,current_date+1);
 if f->'visitActivity' is distinct from '{"bookings":0,"scheduled":1,"attended":0}'::jsonb
    or f->>'booked' is distinct from '0' then raise exception 'Future visit was counted as a new booking'; end if;
 outcome:=jsonb_build_object('operation','outcomes','rows',jsonb_build_array(jsonb_build_object(
   'leadId',lead,'stage','contract','occurredOn',current_date,'source','staff_reported','reference','Test CRM contract 1','revision',null,'reason','')));
 if public.decide_delivery(gen_random_uuid(),actor,property,outcome)->>'state' is distinct from 'invalid_input'
    then raise exception 'Sale recorded at a rental property'; end if;
 update public.properties set settings=jsonb_set(settings,'{onboarding,transaction}','"for_sale"') where id=property;
 if public.decide_delivery(gen_random_uuid(),actor,property,outcome)->>'state' is distinct from 'saved'
    then raise exception 'Sale not saved'; end if;
 f:=private.delivery_funnel(property,current_date,current_date);
 if f->>'contracts' is distinct from '1' or f->>'closings' is distinct from '0'
    or f#>>'{salesActivity,contracts}' is distinct from '1' then raise exception 'Sale reporting failed'; end if;
 set local role service_role;
 draft:=public.decide_delivery(gen_random_uuid(),actor,property,jsonb_build_object('operation','report_draft','month',to_char(current_date-interval '1 month','YYYY-MM')));
 reset role;
 if draft->>'state' is distinct from 'saved' or not exists(select 1 from public.delivery_reports where id=(draft->>'targetId')::uuid and state='draft' and evidence->'funnel'?'visitActivity')
    then raise exception 'Monthly draft with no imported marketing metrics failed: %',draft; end if;
end
$test$;

-- Mirror rows may arrive in different months. The visit is outside both
-- booking periods, so neither query can rely on the appointment date.
do $boundary$
declare
 org uuid:=gen_random_uuid(); property uuid:=gen_random_uuid(); other_property uuid:=gen_random_uuid();
 lead uuid:=gen_random_uuid(); other_lead uuid:=gen_random_uuid();
 nov jsonb; dec jsonb; jan jsonb; combined jsonb; anonymous_slots jsonb;
begin
 insert into public.organizations(id,name) values(org,'Booking boundary fixture');
 insert into public.properties(id,org_id,name,address,settings) values
   (property,org,'Boundary fixture','{}','{}'),(other_property,org,'Separate property','{}','{}');
 insert into public.leads(id,org_id,property_id,first_name,last_name,email,source,created_at) values
   (lead,org,property,'Booking','Fixture','booking-boundary@fixture.invalid','manual','2026-11-28 09:00Z'),
   (other_lead,org,other_property,'Separate','Fixture','booking-other@fixture.invalid','manual','2026-11-28 09:00Z');
 insert into public.tours(lead_id,property_id,tour_date,tour_time,status,created_at) values
   (lead,property,'2027-01-08','10:00','completed','2026-11-30 23:59Z'),
   (lead,property,'2027-01-08','10:00','cancelled','2026-10-15 12:00Z');
 insert into public.tour_bookings(lead_id,property_id,scheduled_date,scheduled_time,status,created_at,attribution) values
   (lead,property,'2027-01-08','10:00','completed','2026-12-01 00:01Z','{"source":"search","campaign":"winter"}');
 nov:=private.delivery_funnel(property,'2026-11-01','2026-11-30');
 dec:=private.delivery_funnel(property,'2026-12-01','2026-12-31');
 jan:=private.delivery_funnel(property,'2027-01-01','2027-01-31');
 combined:=private.delivery_funnel(property,'2026-11-01','2027-01-31');
 if nov->'visitActivity' is distinct from '{"bookings":1,"scheduled":0,"attended":0}'::jsonb
    or dec->'visitActivity' is distinct from '{"bookings":0,"scheduled":0,"attended":0}'::jsonb
    or jan->'visitActivity' is distinct from '{"bookings":0,"scheduled":1,"attended":1}'::jsonb
    or combined->'visitActivity' is distinct from '{"bookings":1,"scheduled":1,"attended":1}'::jsonb
    then raise exception 'Duplicate booking across months. Nov %, Dec %, Jan %, combined %',
      nov->'visitActivity',dec->'visitActivity',jan->'visitActivity',combined->'visitActivity'; end if;
 if nov->>'booked' is distinct from '1' or nov->>'attended' is distinct from '0'
    or combined->>'booked' is distinct from '1' or combined->>'attended' is distinct from '1'
    or nov#>>'{bookingCampaigns,0,campaign}' is distinct from 'winter'
    or nov#>>'{bookingCampaigns,0,bookings}' is distinct from '1'
    or dec->'bookingCampaigns' is distinct from '[]'::jsonb
    then raise exception 'Inquiry cohort or campaign month does not match canonical booking'; end if;

 -- Separate anonymous guests can have the same appointment time. A booking
 -- whose lead belongs to another property must never contribute attribution.
 insert into public.tour_bookings(lead_id,property_id,scheduled_date,scheduled_time,status,created_at,attribution) values
   (null,other_property,'2027-01-08','10:00','completed','2026-12-02 12:00Z','{}'),
   (null,other_property,'2027-01-08','10:00','completed','2026-12-02 12:00Z','{}'),
   (other_lead,property,'2027-01-08','10:00','completed','2026-12-03 12:00Z','{"campaign":"wrong property"}');
 anonymous_slots:=private.delivery_funnel(other_property,'2026-12-01','2027-01-31');
 if anonymous_slots->'visitActivity' is distinct from '{"bookings":2,"scheduled":2,"attended":2}'::jsonb
    or anonymous_slots->>'booked' is distinct from '0'
    or private.delivery_funnel(property,'2026-12-01','2026-12-31') is distinct from dec
    then raise exception 'Anonymous reservations merged or property scope was lost'; end if;
end
$boundary$;
rollback;
