-- Separate Analytics consent from the Ads manager grant. Reuse the registered
-- OAuth application and its one-use, operator-bound PKCE challenge.
create table private.ga4_organization_grants (
  org_id uuid primary key references public.organizations(id) on delete cascade,
  client_id text not null,
  refresh_secret_id uuid not null,
  authorized_at timestamptz not null,
  revision integer not null default 1
);

-- GA4 measurements are website activity, not ad impressions/clicks/conversions.
create table private.ga4_daily_traffic (
  property_id uuid not null references public.properties(id) on delete cascade,
  account_id text not null,
  day date not null,
  channel text not null,
  sessions bigint not null check (sessions >= 0),
  engaged_sessions bigint not null check (engaged_sessions >= 0),
  key_events numeric not null check (key_events >= 0),
  timezone text not null,
  job_id uuid not null,
  primary key (property_id, account_id, day, channel)
);
alter table private.ga4_organization_grants enable row level security;
alter table private.ga4_daily_traffic enable row level security;
revoke all on private.ga4_organization_grants, private.ga4_daily_traffic from public,anon,authenticated,service_role;

create function public.finish_ga4_oauth(p_org_id uuid,p_actor_id uuid,p_revision integer,p_state_hash text,p_refresh_token text)
returns boolean language plpgsql security definer set search_path = '' as $$
declare config private.google_ads_agency_credentials; current_grant private.ga4_organization_grants; client text;
begin
  select * into config from private.google_ads_agency_credentials where org_id=p_org_id for update;
  if not found or config.revision is distinct from p_revision or coalesce(length(p_refresh_token),0)=0
    or not public.team_admin_current(p_org_id,p_actor_id)
    or not exists (select 1 from private.google_ads_oauth_requests r where r.state_hash=p_state_hash
      and r.verifier is null and r.org_id=p_org_id and r.actor_id=p_actor_id and r.revision=p_revision
      and r.expires_at > clock_timestamp()) then return false; end if;
  select decrypted_secret::jsonb->>'clientId' into client from vault.decrypted_secrets where id=config.app_secret_id;
  select * into current_grant from private.ga4_organization_grants where org_id=p_org_id for update;
  if found then
    perform vault.update_secret(current_grant.refresh_secret_id,p_refresh_token);
    update private.ga4_organization_grants set client_id=client,authorized_at=clock_timestamp(),revision=revision+1 where org_id=p_org_id;
  else
    insert into private.ga4_organization_grants(org_id,client_id,refresh_secret_id,authorized_at)
    values(p_org_id,client,vault.create_secret(p_refresh_token),clock_timestamp());
  end if;
  delete from private.google_ads_oauth_requests where state_hash=p_state_hash;
  return true;
end $$;

create function public.read_ga4_credentials(p_org_id uuid)
returns jsonb language sql stable security definer set search_path='' as $$
  select jsonb_build_object('revision',g.revision,'authorizedAt',g.authorized_at,'refreshToken',t.decrypted_secret,
    'clientId',g.client_id,'clientSecret',a.decrypted_secret::jsonb->>'clientSecret')
  from private.ga4_organization_grants g
  join private.google_ads_agency_credentials c on c.org_id=g.org_id
  join vault.decrypted_secrets a on a.id=c.app_secret_id and a.decrypted_secret::jsonb->>'clientId'=g.client_id
  join vault.decrypted_secrets t on t.id=g.refresh_secret_id
  where g.org_id=p_org_id
$$;

create function public.read_ga4_import_credentials(p_property_id uuid,p_connection_id uuid,p_account_id text)
returns jsonb language sql stable security definer set search_path='' as $$
  select public.read_ga4_credentials(p.org_id)
  from public.properties p join public.ad_account_connections c on c.property_id=p.id and c.org_id=p.org_id
  where p.id=p_property_id and c.id=p_connection_id and c.account_id=p_account_id and c.platform='ga4' and c.is_active
$$;

create function public.link_ga4_property(p_org_id uuid,p_actor_id uuid,p_property_id uuid,p_revision integer,p_account_id text,p_account_name text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare conn public.ad_account_connections;
begin
  if coalesce(p_account_id,'') !~ '^[1-9][0-9]{0,19}$' or coalesce(length(p_account_name),0) not between 1 and 255
    or not public.team_admin_current(p_org_id,p_actor_id)
    or not public.brain_can(p_actor_id,p_property_id,'manage')
    or not exists(select 1 from public.properties p where p.id=p_property_id and p.org_id=p_org_id)
    then raise insufficient_privilege; end if;
  perform 1 from private.ga4_organization_grants where org_id=p_org_id and revision=p_revision for update;
  if not found then return null; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('ga4-property:'||p_account_id,0));
  if exists (select 1 from public.ad_account_connections c where c.platform='ga4'
    and (c.account_id=p_account_id or c.property_id=p_property_id)) then
    raise exception 'This Analytics property or community is already linked' using errcode='23505'; end if;
  insert into public.ad_account_connections (org_id,property_id,platform,account_id,account_name,is_active,connected_by)
  values(p_org_id,p_property_id,'ga4',p_account_id,p_account_name,true,p_actor_id) returning * into conn;
  return jsonb_build_object('id',conn.id,'property_id',conn.property_id,'platform',conn.platform,
    'account_id',conn.account_id,'account_name',conn.account_name,'is_active',conn.is_active);
end $$;

-- Preserve the existing decision, role, history, lease and stale-request checks.
do $$
declare original text; updated text;
begin
  original:=pg_get_functiondef('public._brain_decide_pipeline(uuid,uuid,uuid,jsonb)'::regprocedure);
  updated:=replace(original,$old$a.platform in('google_ads','meta_ads')$old$,$new$a.platform in('google_ads','meta_ads','ga4')$new$);
  if original=updated then raise exception 'Review the current pipeline decision contract'; end if;
  execute updated;
  -- The measurement receipts cover paid advertising. A linked website must
  -- neither downgrade verified paid coverage nor be counted as an ad campaign.
  original:=pg_get_functiondef('public.brain_measurement_coverage(uuid,uuid,date,date)'::regprocedure);
  updated:=replace(original,$old$from public.ad_account_connections a where a.property_id=p_property_id and a.is_active$old$,
    $new$from public.ad_account_connections a where a.property_id=p_property_id and a.is_active and a.platform<>'ga4'$new$);
  if original=updated then raise exception 'Review the current campaign coverage contract'; end if;
  execute updated;
  original:=pg_get_functiondef('public.finish_marketing_import(uuid,uuid)'::regprocedure);
  updated:=replace(original,$old$where position<=(a->>'offset')::integer$old$,$new$where a->>'platform'<>'ga4' and position<=(a->>'offset')::integer$new$);
  if original=updated then raise exception 'Review the current import summary contract'; end if;
  execute updated;
end $$;

-- A maximum of 31 dates by default channel group fits in one report. Save its
-- receipt, corrected daily data and worker progress together, or none of them.
create function public.commit_ga4_report(p_job_id uuid,p_token uuid,p_connection_id uuid,p_report jsonb)
returns void language plpgsql security definer set search_path='' as $$
declare
  job public.import_jobs; acct jsonb; idx integer; first_day date; last_day date; today date;
  zone_name text:=p_report->>'timezone'; entries jsonb:=p_report->'records'; n integer;
begin
  perform public.assert_marketing_import_lease(p_job_id,p_token);
  select * into strict job from public.import_jobs where id=p_job_id;
  select value,(ordinality-1)::integer into strict acct,idx from public.marketing_import_checkpoints cp,
    jsonb_array_elements(cp.accounts) with ordinality where cp.job_id=p_job_id and value->>'connection_id'=p_connection_id::text;
  if acct->>'platform' is distinct from 'ga4' or acct->>'account_id' is distinct from p_report->>'account_id'
    then raise exception 'Analytics account differs from request'; end if;
  if (acct->>'done')::boolean then return; end if;
  perform 1 from public.ad_account_connections c join public.properties p on p.id=c.property_id and c.org_id=p.org_id
    join private.ga4_organization_grants g on g.org_id=p.org_id and g.revision=(p_report->>'revision')::integer
    where c.id=p_connection_id and c.property_id=job.property_id and c.account_id=acct->>'account_id'
    and c.is_active and c.platform='ga4' for update of c,g;
  if not found or jsonb_typeof(entries) is distinct from 'array' or jsonb_array_length(entries)>10000
    or not exists(select 1 from pg_timezone_names where name=zone_name)
    then raise exception 'Analytics connection or coverage changed'; end if;
  today:=(coalesce(job.reference_at,job.created_at) at time zone zone_name)::date;
  last_day:=case job.date_range when 'TODAY' then today when 'THIS_MONTH' then today when 'LAST_MONTH' then date_trunc('month',today)::date-1 else today-1 end;
  first_day:=case job.date_range when 'TODAY' then today when 'YESTERDAY' then today-1 when 'THIS_MONTH' then date_trunc('month',today)::date
    when 'LAST_MONTH' then (date_trunc('month',today)-interval '1 month')::date when 'LAST_7_DAYS' then today-7 when 'LAST_14_DAYS' then today-14 when 'LAST_30_DAYS' then today-30 end;
  if first_day is null or (p_report->>'start_date')::date is distinct from first_day or (p_report->>'end_date')::date is distinct from last_day
    or exists(select 1 from jsonb_array_elements(entries) r where (r->>'day')::date not between first_day and last_day or length(r->>'channel') not between 1 and 150)
    then raise exception 'Analytics window differs from request'; end if;
  -- Do not let a late retry roll back a newer snapshot.
  if exists(select 1 from private.ga4_daily_traffic f join public.import_jobs j on j.id=f.job_id
    where f.property_id=job.property_id and f.account_id=acct->>'account_id' and f.day between first_day and last_day
      and coalesce(j.reference_at,j.created_at)>coalesce(job.reference_at,job.created_at))
    then raise exception 'A more recent Analytics report already covers this window'; end if;
  delete from private.ga4_daily_traffic f where f.property_id=job.property_id and f.account_id=acct->>'account_id' and f.day between first_day and last_day;
  insert into private.ga4_daily_traffic(property_id,account_id,day,channel,sessions,engaged_sessions,key_events,timezone,job_id)
    select job.property_id,acct->>'account_id',r.day,r.channel,r.sessions,r.engaged_sessions,r.key_events,zone_name,p_job_id
    from jsonb_to_recordset(entries) r(day date,channel text,sessions bigint,engaged_sessions bigint,key_events numeric);
  get diagnostics n=row_count;
  if n<>jsonb_array_length(entries) then raise exception 'Analytics row count differs from report'; end if;
  update public.ad_account_connections set last_synced_at=clock_timestamp(),account_timezone=zone_name,
    last_imported_at=case when n>0 then clock_timestamp() else last_imported_at end,last_error=null,error_count=0
    where id=p_connection_id;
  update public.import_jobs set records_imported=coalesce(records_imported,0)+n,current_step='Saved Analytics traffic',
    lease_expires_at=clock_timestamp()+interval '90 seconds' where id=p_job_id;
  acct:=acct||jsonb_build_object('records',entries,'offset',n,'done',true,'start_date',first_day,'end_date',last_day,'timezone',zone_name);
  update public.marketing_import_checkpoints set accounts=jsonb_set(accounts,array[idx::text],acct) where job_id=p_job_id;
end $$;

create function public.read_ga4_traffic(p_property_id uuid,p_start date,p_end date)
returns jsonb language sql stable security definer set search_path='' as $$
  select jsonb_build_object('accountId',c.account_id,'name',c.account_name,'active',c.is_active,'lastSyncedAt',c.last_synced_at,
    'timeZone',c.account_timezone,'days',count(distinct d.day),'channels',coalesce((
      select jsonb_agg(to_jsonb(t) order by t.sessions desc,t.channel) from (
        select channel,sum(sessions) sessions,sum(engaged_sessions) engaged,sum(key_events) as "keyEvents"
        from private.ga4_daily_traffic where property_id=p_property_id and account_id=c.account_id and day between p_start and p_end
        group by channel
      ) t
    ),'[]'))
  from public.ad_account_connections c left join private.ga4_daily_traffic d on d.property_id=c.property_id and d.account_id=c.account_id and d.day between p_start and p_end
  where c.platform='ga4' and c.property_id=p_property_id and p_end-p_start between 0 and 365
  group by c.id
$$;

revoke all on function public.finish_ga4_oauth(uuid,uuid,integer,text,text),public.read_ga4_credentials(uuid),
  public.read_ga4_import_credentials(uuid,uuid,text),public.link_ga4_property(uuid,uuid,uuid,integer,text,text),
  public.commit_ga4_report(uuid,uuid,uuid,jsonb),public.read_ga4_traffic(uuid,date,date) from public,anon,authenticated;
grant execute on function public.finish_ga4_oauth(uuid,uuid,integer,text,text),public.read_ga4_credentials(uuid),
  public.read_ga4_import_credentials(uuid,uuid,text),public.link_ga4_property(uuid,uuid,uuid,integer,text,text),
  public.commit_ga4_report(uuid,uuid,uuid,jsonb),public.read_ga4_traffic(uuid,date,date) to service_role;
notify pgrst,'reload schema';
