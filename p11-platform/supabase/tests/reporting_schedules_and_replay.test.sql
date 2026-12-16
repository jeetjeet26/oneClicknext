-- In both cases new schedules must remain paused. No worker or provider runs.
begin;
set local timezone='UTC';
do $test$
declare
 org uuid:=gen_random_uuid(); manager uuid:=gen_random_uuid(); viewer uuid:=gen_random_uuid();
 limited uuid:=gen_random_uuid(); empty_id uuid:=gen_random_uuid(); linked_id uuid:=gen_random_uuid();
 property uuid; request_id uuid; schedule_id uuid; report_id uuid;
 october date:=make_date(extract(year from current_date)::int - case when extract(month from current_date)<=10 then 1 else 0 end,10,1);
 expected_count integer; command jsonb; result jsonb; reopened jsonb;
 policy jsonb:='{"operation":"report_policy","enabled":true,"revision":null}';
 schedule jsonb:='{"operation":"create","config":{"name":"Monthly fixture","frequency":"monthly","weekday":null,"monthday":1,"hour":9,"window":"previous_period","comparison":true,"campaigns":true,"recipients":["test@fixture.invalid"]}}';
begin
 insert into public.organizations(id,name) values(org,'October reporting fixture');
 insert into auth.users(id,instance_id,aud,role,email,email_confirmed_at,created_at,updated_at)
   select u,'00000000-0000-0000-0000-000000000000','authenticated','authenticated',u::text||'@fixture.invalid',now(),now(),now()
   from unnest(array[manager,viewer,limited]) u;
 insert into public.profiles(id,org_id,role,full_name) values
   (manager,org,'manager','Reporting manager'),(viewer,org,'viewer','Reporting viewer'),(limited,org,'manager','Read only manager')
   on conflict(id) do update set org_id=excluded.org_id,role=excluded.role;
 insert into public.properties(id,org_id,name,address,settings) values
   (empty_id,org,'No imports','{}','{}'),(linked_id,org,'Linked account','{}','{}');
 insert into public.community_access_grants(actor_id,property_id,capabilities,granted_by)
   select u,p,case when u=limited then array['read'] else array['read','manage'] end,manager
   from unnest(array[manager,viewer,limited]) u cross join unnest(array[empty_id,linked_id]) p
   on conflict(actor_id,property_id) do update set capabilities=excluded.capabilities;
 insert into public.ad_account_connections(id,org_id,property_id,platform,account_id,is_active)
   values(gen_random_uuid(),org,linked_id,'google_ads','1111111111',true);
 insert into public.fact_marketing_performance(property_id,date,channel_id,source_account_id,currency_code,campaign_id,impressions,clicks,spend,conversions)
   values(linked_id,october+12,'google_ads','1111111111','USD','fixture',100,10,1.01,0.125);

 command:=jsonb_build_object('operation','report_draft','month',to_char(october,'YYYY-MM'));
 set local role service_role;
 foreach property in array array[empty_id,linked_id] loop
   expected_count:=case when property=empty_id then 0 else 1 end;
   -- Neither organization role nor property authority is sufficient in isolation.
   if public.read_bi_schedules(viewer,property,'{"kind":"list"}')->>'canManage' is distinct from 'false'
      or public.decide_bi_schedule(gen_random_uuid(),viewer,property,schedule)->>'state' is distinct from 'forbidden'
      or public.decide_bi_schedule(gen_random_uuid(),limited,property,schedule)->>'state' is distinct from 'forbidden'
      or public.decide_delivery(gen_random_uuid(),viewer,property,policy)->>'state' is distinct from 'forbidden'
      or public.decide_delivery(gen_random_uuid(),limited,property,command)->>'state' is distinct from 'forbidden'
      then raise exception 'Role or community authorization failed'; end if;
   if public.decide_delivery(gen_random_uuid(),manager,property,policy)->>'state' is distinct from 'saved'
      then raise exception 'Manager could not enable monthly draft creation'; end if;

   request_id:=gen_random_uuid();
   -- Roll back just this operation, as happens when a DB statement is cancelled.
   begin
     perform public.decide_delivery(request_id,manager,property,command);
     raise sqlstate '57014' using message='Simulated cancellation before commit';
   exception when query_canceled then null;
   end;
   if public.read_delivery_receipt(manager,property,request_id)->>'state' is distinct from 'not_recorded'
      then raise exception 'Cancelled write left a receipt'; end if;
   result:=public.decide_delivery(request_id,manager,property,command);
   if result->>'state' is distinct from 'saved' or result->>'status' is distinct from 'draft' or result?'existing'
      then raise exception 'October retry failed: %',result; end if;
   report_id:=(result->>'targetId')::uuid;
   -- A lost reply must recover by receipt or exact retry without creating another draft.
   if public.read_delivery_receipt(manager,property,request_id) is distinct from (result||'{"state":"replayed"}'::jsonb)
      or public.read_delivery_receipt(viewer,property,request_id)->>'state' is distinct from 'not_recorded'
      or public.decide_delivery(request_id,manager,property,command) is distinct from (result||'{"state":"replayed"}'::jsonb)
      then raise exception 'Lost reply was not safely recoverable'; end if;
   result:=public.decide_delivery(gen_random_uuid(),manager,property,command);
   if result->>'existing' is distinct from 'true' or result->>'targetId' is distinct from report_id::text
      then raise exception 'Repeat draft did not open the existing report'; end if;
   reopened:=public.read_delivery_report(manager,property,report_id);
   if reopened->>'state' is distinct from 'ready' or reopened#>>'{report,state}' is distinct from 'draft'
      or reopened#>>'{report,month}' is distinct from october::text
      or jsonb_array_length(reopened#>'{source,currentRows}') is distinct from expected_count
      then raise exception 'Reopened report did not retain October data'; end if;

   if public.preview_bi_schedule(manager,property,schedule->'config')->>'state' is distinct from 'ready'
      then raise exception 'Schedule preview failed'; end if;
   result:=public.bi_report_source(manager,property,public.bi_schedule_filters(schedule->'config',october+interval '1 month'));
   if jsonb_array_length(result#>'{source,currentRows}') is distinct from expected_count
      then raise exception 'Schedule monthly data differed from draft'; end if;
   schedule_id:=gen_random_uuid();
   result:=public.decide_bi_schedule(schedule_id,manager,property,schedule);
   if result->>'state' is distinct from 'saved' or result->>'status' is distinct from 'paused'
      or public.decide_bi_schedule(schedule_id,manager,property,schedule)->>'state' is distinct from 'replayed'
      then raise exception 'Schedule failed to save or replay safely: %',result; end if;
   result:=public.read_bi_schedules(manager,property,'{"kind":"list"}');
   if result->>'canManage' is distinct from 'true' or result->>'count' is distinct from '1'
      or result#>>'{items,0,state}' is distinct from 'paused' or result#>>'{items,0,id}' is distinct from schedule_id::text
      then raise exception 'Schedule missing, duplicated or unexpectedly activated'; end if;
 end loop;
 reset role;
end
$test$;
rollback;
