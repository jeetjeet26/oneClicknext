-- A mirror can be created in a different month from the original reservation.
-- Determine the first booking across both sources before filtering by date.
-- Preserve the existing signature, grants and all saved report snapshots.
create or replace function private.delivery_funnel(p_property uuid,p_start date,p_end date)
returns jsonb language sql stable security invoker set search_path='' as $$
 with cohort as (
  select l.id,l.created_at,l.attribution,coalesce(nullif(l.source,''),'Unknown') source
  from public.leads l join public.properties p on p.id=l.property_id
  where l.property_id=p_property and (l.org_id is null or l.org_id=p.org_id)
    and l.created_at >= p_start::timestamp at time zone 'UTC'
    and l.created_at < (p_end+1)::timestamp at time zone 'UTC'
 ), reservations as (
  select t.id,t.lead_id,t.tour_date visit_day,t.tour_time visit_time,t.created_at,t.status,
    null::jsonb attribution,'tours' origin
  from public.tours t join public.properties p on p.id=t.property_id
  where t.property_id=p_property and (t.org_id is null or t.org_id=p.org_id) and t.status<>'cancelled'
  union all
  select t.id,t.lead_id,t.scheduled_date,t.scheduled_time,t.created_at,t.status,
    t.attribution,'tour_bookings'
  from public.tour_bookings t where t.property_id=p_property and t.status<>'cancelled'
 ), slots as (
  -- A known lead can match across systems. Anonymous guests keep their own
  -- source and row IDs, even when they share a date and time.
  select r.lead_id,r.visit_day,r.visit_time,(min(r.created_at) at time zone 'UTC')::date booking_day,
    bool_or(r.status='completed') attended,
    (array_agg(r.attribution order by r.created_at,r.id) filter (
      where coalesce(nullif(r.attribution->>'source',''),nullif(r.attribution->>'medium',''),
        nullif(r.attribution->>'campaign','')) is not null
    ))[1] attribution
  from reservations r
  where r.lead_id is null or exists (
    select 1 from public.leads l join public.properties p on p.id=l.property_id
    where l.id=r.lead_id and l.property_id=p_property and (l.org_id is null or l.org_id=p.org_id))
  group by r.lead_id,r.visit_day,r.visit_time,
    case when r.lead_id is null then r.origin end,case when r.lead_id is null then r.id end
 ), visits as (
  select * from slots where booking_day between p_start and p_end or visit_day between p_start and p_end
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
   from visits t where t.booking_day between p_start and p_end and t.attribution is not null
   group by 1,2,3) x),
 'reportedRecords',(select count(*)from public.delivery_outcomes o join cohort c on c.id=o.lead_id join public.properties p on p.id=o.property_id and p.org_id=o.org_id where o.property_id=p_property and o.state='active' and o.occurred_on between p_start and p_end),
 'lastOutcomeUpdate',(select max(o.updated_at)from public.delivery_outcomes o join public.properties p on p.id=o.property_id and p.org_id=o.org_id where o.property_id=p_property),
 'limitations','Bookings use the date reserved. Scheduled and attended visits use the visit date. The inquiry cohort counts each inquiry once at each recorded stage through the end date. Contracts, closings, applications and leases require a reported outcome.');
$$;
