-- Wave 2B: true attributed outcomes, community ILS package spend, and
-- organization white-label branding for the client portal.
begin;

-- 1. Organization branding (nullable; absent branding keeps the P11 default).
alter table public.organizations add column if not exists brand_name text;
alter table public.organizations add column if not exists brand_logo_url text;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'organizations_brand_name_check'
                 and conrelid = 'public.organizations'::regclass) then
    alter table public.organizations add constraint organizations_brand_name_check check (
      brand_name is null or (length(btrim(brand_name)) between 1 and 80 and brand_name !~ E'[\\x00-\\x1f\\x7f]'));
  end if;
end $$;

-- Matches ClientPortalHeader.safeLogo: no control characters, whitespace or
-- backslashes; either a single-slash site path without '//' anywhere, or an
-- https URL whose authority is a well-formed host with an optional valid port
-- (0-65535). The host is either a DNS name of 1-63 character labels (no
-- leading/trailing hyphen, no empty or '..' labels) ending in an alphabetic or
-- punycode TLD, or a dotted-quad IPv4 address with every octet 0-255. A last
-- label that is all digits is never a DNS name, so malformed numeric hosts
-- such as 999.999.999.999 (which the WHATWG URL parser rejects) are refused
-- here too. No userinfo ('@' is outside every host character class) and no
-- protocol-relative '//'.
-- Dropped and re-added so a re-run always installs this definition.
alter table public.organizations drop constraint if exists organizations_brand_logo_url_check;
alter table public.organizations add constraint organizations_brand_logo_url_check check (
  brand_logo_url is null or (
    length(brand_logo_url) <= 500
    and brand_logo_url !~ E'[\\x00-\\x20\\x7f]'
    and strpos(brand_logo_url, chr(92)) = 0
    and (
      (brand_logo_url ~ '^/[^/]' and strpos(brand_logo_url, '//') = 0)
      or brand_logo_url ~ ('^https://('
        -- DNS hostname: labels, then an alphabetic or punycode (xn--) TLD.
        || '([A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+([A-Za-z]{2,63}|xn--[A-Za-z0-9-]{1,59})'
        -- IPv4: exactly four octets, each 0-255 without leading zeros.
        || '|((25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])\.){3}(25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])'
        || ')(:([0-9]{1,4}|[1-5][0-9]{4}|6[0-4][0-9]{3}|65[0-4][0-9]{2}|655[0-2][0-9]|6553[0-5]))?'
        || '([/?#].*)?$')
    )));

-- 2. Client portal scope now carries the organization's branding. Every
-- existing check, key, ordering and grant is preserved.
create or replace function public.read_client_portal_scope(p_actor_id uuid) returns jsonb language plpgsql stable security invoker set search_path='' as $$
declare a public.client_portal_accounts;b_name text;b_logo text;begin
 select c.*into a from public.client_portal_accounts c join public.profiles p on p.id=c.user_id where c.user_id=p_actor_id and p.org_id is null and p.role='viewer'and coalesce((public.team_member_view(p_actor_id)->>'accessBlocked')::boolean,true)=false and coalesce((public.team_member_view(p_actor_id)->>'emailConfirmed')::boolean,false);
 if not found or a.status<>'active'then return '{"state":"forbidden"}';end if;
 select o.brand_name,o.brand_logo_url into b_name,b_logo from public.organizations o where o.id=a.org_id;
 return jsonb_build_object('state','ready','name',a.display_name,'orgId',a.org_id,'revision',a.revision,'products',a.portal_products,'brandName',b_name,'brandLogoUrl',b_logo,'properties',(
  select coalesce(jsonb_agg(jsonb_build_object('id',p.id,'name',p.name,'address',jsonb_build_object('street',p.address->>'street','city',p.address->>'city','state',p.address->>'state','zip',p.address->>'zip'))order by p.name,p.id),'[]')
  from public.client_portal_property_access g join public.properties p on p.id=g.property_id where g.user_id=p_actor_id and p.org_id=a.org_id));
end $$;
revoke all on function public.read_client_portal_scope(uuid) from public,anon,authenticated;
grant execute on function public.read_client_portal_scope(uuid) to service_role;

-- 3. Community ILS packages: staff-entered listing spend by effective period.
create table if not exists public.community_ils_packages (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  property_id uuid not null references public.properties(id) on delete cascade,
  source text not null check (length(btrim(source)) between 1 and 80),
  label text not null check (length(btrim(label)) between 1 and 120),
  monthly_spend numeric(12,2) check (monthly_spend is null or monthly_spend >= 0),
  effective_start date not null,
  effective_end date check (effective_end is null or effective_end >= effective_start),
  notes text check (notes is null or length(notes) <= 1000),
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp()
);
create index if not exists community_ils_packages_property_period_idx
  on public.community_ils_packages (property_id, effective_start, effective_end);
alter table public.community_ils_packages enable row level security;
revoke all on table public.community_ils_packages from public, anon, authenticated;
grant select, insert, update, delete on table public.community_ils_packages to service_role;
drop policy if exists community_ils_packages_service_role on public.community_ils_packages;
create policy community_ils_packages_service_role on public.community_ils_packages
  for all to service_role using (true) with check (true);

-- 4. Delivery funnel adds attributedSources from marketing attribution only.
-- Every existing CTE, key and behavior is preserved; signature and grants are unchanged.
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
  select c.id,c.source,lower(nullif(btrim(c.attribution->>'source'),'')) as attr_source,
    bool_or(s.stage='booked') booked,bool_or(s.stage='attended') attended,
    bool_or(s.stage='application') application,bool_or(s.stage='lease') lease,
    bool_or(s.stage='contract') contract,bool_or(s.stage='closing') closing
  from cohort c left join stages s on s.id=c.id group by c.id,c.source,lower(nullif(btrim(c.attribution->>'source'),''))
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
 -- Marketing attribution comes only from leads.attribution->>'source'. The
 -- capture surface (leads.source) is never treated as an attributed source.
 'attributedSources',(select coalesce(jsonb_agg(to_jsonb(x) order by x.attributed desc, x.source),'[]') from (
   select coalesce(attr_source, 'unattributed') as source,
     (attr_source is not null) as attributed,
     count(*) as inquiries,
     count(*) filter(where booked) as booked,
     count(*) filter(where attended) as attended,
     count(*) filter(where application) as applications,
     count(*) filter(where lease) as leases,
     count(*) filter(where contract) as contracts,
     count(*) filter(where closing) as closings
   from per_lead group by 1, 2
 ) x),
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
revoke all on function private.delivery_funnel(uuid,date,date) from public,anon,authenticated;
grant execute on function private.delivery_funnel(uuid,date,date) to service_role;

notify pgrst, 'reload schema';

commit;
