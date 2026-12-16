-- Keep correction history, authorization, replay protection and the existing report snapshots.
-- A sale is an explicit outcome with an inquiry, date, actor and source reference.
alter table public.delivery_outcomes drop constraint delivery_outcomes_stage_check;
alter table public.delivery_outcomes add constraint delivery_outcomes_stage_check
  check(stage in ('booked','attended','application','lease','contract','closing'));

-- Preserve other deployed decisions verbatim. Fail the migration if the expected validation changed.
do $migration$
declare
  original text := pg_get_functiondef('public._brain_decide_delivery(uuid,uuid,uuid,jsonb)'::regprocedure);
  needle text := $fragment$coalesce(row_input->>'stage','')not in('booked','attended','application','lease')$fragment$;
  amended text;
begin
  amended := replace(original,needle,$fragment$coalesce(row_input->>'stage','') not in ('booked','attended','application','lease','contract','closing')
    or (row_input->>'stage' in ('contract','closing') and not exists (
      select 1 from public.properties p where p.id=p_property_id and p.org_id=org
        and p.settings#>>'{onboarding,transaction}'='for_sale'))
    or (row_input->>'stage' in ('application','lease') and exists (
      select 1 from public.properties p where p.id=p_property_id and p.org_id=org
        and p.settings#>>'{onboarding,transaction}'='for_sale'))$fragment$);
  if amended = original then raise exception 'Unexpected outcome validation in _brain_decide_delivery'; end if;
  execute amended;
end
$migration$;

-- Reservations use creation timestamps in UTC. Visits use the appointment's calendar day.
-- A lead may have several visits but can advance only once per stage in the inquiry cohort.
create or replace function private.delivery_funnel(p_property uuid,p_start date,p_end date)
returns jsonb language sql stable security invoker set search_path='' as $$
 with cohort as (
  select l.id,l.created_at,l.attribution,coalesce(nullif(l.source,''),'Unknown') source
  from public.leads l join public.properties p on p.id=l.property_id
  where l.property_id=p_property and (l.org_id is null or l.org_id=p.org_id)
    and l.created_at >= p_start::timestamp at time zone 'UTC'
    and l.created_at < (p_end+1)::timestamp at time zone 'UTC'
 ), reservations as (
  select t.id,t.lead_id,t.tour_date visit_day,t.tour_time visit_time,t.created_at,t.status
  from public.tours t join public.properties p on p.id=t.property_id
  where t.property_id=p_property and (t.org_id is null or t.org_id=p.org_id) and t.status<>'cancelled'
    and (t.tour_date between p_start and p_end or
      (t.created_at >= p_start::timestamp at time zone 'UTC' and t.created_at < (p_end+1)::timestamp at time zone 'UTC'))
  union all
  select t.id,t.lead_id,t.scheduled_date,t.scheduled_time,t.created_at,t.status
  from public.tour_bookings t where t.property_id=p_property and t.status<>'cancelled'
    and (t.scheduled_date between p_start and p_end or
      (t.created_at >= p_start::timestamp at time zone 'UTC' and t.created_at < (p_end+1)::timestamp at time zone 'UTC'))
 ), visits as (
  -- A single lead's same time slot can appear in both booking systems.
  select r.lead_id,r.visit_day,r.visit_time,(min(r.created_at) at time zone 'UTC')::date booking_day,
    bool_or(r.status='completed') attended
  from reservations r
  where r.lead_id is null or exists (
    select 1 from public.leads l join public.properties p on p.id=l.property_id
    where l.id=r.lead_id and l.property_id=p_property and (l.org_id is null or l.org_id=p.org_id))
  group by r.lead_id,case when r.lead_id is null then r.id end,r.visit_day,r.visit_time
 ), outcomes as (
  select o.lead_id,o.occurred_on,o.stage from public.delivery_outcomes o
  join public.properties p on p.id=o.property_id and p.org_id=o.org_id
  join public.leads l on l.property_id=p.id and l.id=o.lead_id and (l.org_id is null or l.org_id=p.org_id)
  where o.property_id=p_property and o.state='active' and o.occurred_on between p_start and p_end
 ), stages as (
  select c.id,'booked' stage from cohort c join visits v on v.lead_id=c.id
    where v.booking_day between (c.created_at at time zone 'UTC')::date and p_end
  union all select c.id,'attended' from cohort c join visits v on v.lead_id=c.id
    where v.attended and v.visit_day between (c.created_at at time zone 'UTC')::date and p_end
  union all select c.id,o.stage from cohort c join outcomes o on o.lead_id=c.id
    where o.occurred_on >= (c.created_at at time zone 'UTC')::date
 ), per_lead as (
  select c.id,c.source,bool_or(s.stage='booked') booked,bool_or(s.stage='attended') attended,
    bool_or(s.stage='application') application,bool_or(s.stage='lease') lease,
    bool_or(s.stage='contract') contract,bool_or(s.stage='closing') closing
  from cohort c left join stages s on s.id=c.id group by c.id,c.source
 ) select jsonb_build_object(
 'definition','inquiry-cohort-v2','start',p_start,'end',p_end,
 'visitActivity',(select jsonb_build_object(
    'bookings',count(*) filter(where booking_day between p_start and p_end),
    'scheduled',count(*) filter(where visit_day between p_start and p_end),
    'attended',count(*) filter(where attended and visit_day between p_start and p_end)
 ) from visits),
 'salesActivity',(select jsonb_build_object(
    'contracts',count(*) filter(where stage='contract'),
    'closings',count(*) filter(where stage='closing')
 ) from outcomes),
 'inquiries',(select count(*)from cohort),
 'booked',(select count(*)from per_lead where booked),'attended',(select count(*)from per_lead where attended),
 'applications',(select count(*)from per_lead where application),'leases',(select count(*)from per_lead where lease),
 'contracts',(select count(*)from per_lead where contract),'closings',(select count(*)from per_lead where closing),
 'sources',(select coalesce(jsonb_agg(to_jsonb(x)order by x.source),'[]')from(
   select source,count(*) inquiries,count(*)filter(where booked)booked,count(*)filter(where attended)attended,
    count(*)filter(where application)applications,count(*)filter(where lease)leases,
    count(*)filter(where contract)contracts,count(*)filter(where closing)closings
   from per_lead group by source)x),
 'campaigns',(select coalesce(jsonb_agg(to_jsonb(x) order by x.inquiries desc,x."captureSource",x.source,x.medium,x.campaign),'[]') from (
   select c.source as "captureSource", c.attribution->>'source' as source, c.attribution->>'medium' as medium,
          c.attribution->>'campaign' as campaign, count(*) as inquiries,count(*) filter(where s.booked) as booked
   from cohort c join per_lead s on s.id=c.id
   where coalesce(nullif(c.attribution->>'source',''),nullif(c.attribution->>'medium',''),nullif(c.attribution->>'campaign','')) is not null
   group by 1,2,3,4) x),
 'bookingCampaigns',(select coalesce(jsonb_agg(to_jsonb(x) order by x.bookings desc,x.source,x.medium,x.campaign),'[]') from (
   select t.attribution->>'source' source, t.attribution->>'medium' medium, t.attribution->>'campaign' campaign, count(*) bookings
   from public.tour_bookings t
   where t.property_id=p_property and t.status<>'cancelled'
     and t.created_at >= p_start::timestamp at time zone 'UTC' and t.created_at < (p_end+1)::timestamp at time zone 'UTC'
     and coalesce(nullif(t.attribution->>'source',''),nullif(t.attribution->>'medium',''),nullif(t.attribution->>'campaign','')) is not null
   group by 1,2,3) x),
 'reportedRecords',(select count(*)from public.delivery_outcomes o join cohort c on c.id=o.lead_id join public.properties p on p.id=o.property_id and p.org_id=o.org_id where o.property_id=p_property and o.state='active' and o.occurred_on between p_start and p_end),
 'lastOutcomeUpdate',(select max(o.updated_at)from public.delivery_outcomes o join public.properties p on p.id=o.property_id and p.org_id=o.org_id where o.property_id=p_property),
 'limitations','Bookings use the date reserved. Scheduled and attended visits use the visit date. The inquiry cohort counts each inquiry once at each recorded stage through the end date. Contracts, closings, applications and leases require a reported outcome.');
$$;
