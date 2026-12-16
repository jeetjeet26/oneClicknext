-- ReviewFlow drafts, approvals and publication must all use the same approved brand voice.
-- Keep the exact context contract, including the hash checked by the response workers.
create or replace function public.reviewflow_inherited_voice(p_property_id uuid)
returns jsonb language sql stable security invoker set search_path='' as $$
  with brand as (
    select coalesce(section_2_positioning->'voice',section_2_positioning->'brandVoice') as v
    from public.property_brand_assets
    where property_id=p_property_id and approval_status='approved'
    order by revision desc limit 1
  ), voice as (
    select case jsonb_typeof(v)
      when 'array' then (select string_agg(btrim(item),', ' order by n)
        from jsonb_array_elements_text(v) with ordinality t(item,n) where btrim(item)<>'')
      when 'string' then btrim(v #>> '{}')
    end as text_value from brand
  )
  select jsonb_build_object(
    'voice', coalesce(nullif(voice.text_value,''),p.brand_voice),
    'source', case when nullif(voice.text_value,'') is not null then 'brand_book'
                   when nullif(btrim(p.brand_voice),'') is not null then 'community' else 'default' end
  ) from public.properties p left join voice on true where p.id=p_property_id
$$;
revoke all on function public.reviewflow_inherited_voice(uuid) from public,anon,authenticated;
grant execute on function public.reviewflow_inherited_voice(uuid) to service_role;
-- Update only the implementation. The public SECURITY DEFINER wrapper
-- continues to enforce brain_can(actor, property, 'manage').
create or replace function public._brain_reviewflow_response_context(p_property_id uuid,p_actor_id uuid,p_review_id uuid) returns jsonb language plpgsql security invoker set search_path='' as $$
declare source public.reviews;property public.properties;config jsonb;analysis jsonb;context jsonb;responses jsonb;begin
 if not exists(select 1 from public.properties p join public.profiles u on u.org_id=p.org_id where p.id=p_property_id and u.id=p_actor_id) then return '{"state":"forbidden"}';end if;
 select * into source from public.reviews where id=p_review_id and property_id=p_property_id for share;if not found then return '{"state":"not_found"}';end if;
 select * into property from public.properties where id=p_property_id for share;
 select jsonb_build_object('propertyPersonality',property_personality,'defaultTone',default_tone) into config from public.reviewflow_config where property_id=p_property_id;
 select jsonb_build_object('id',a.id,'sourceVersion',a.source_version,'policyClass',a.policy_class,'riskClass',a.risk_class,'confidence',a.confidence,'isUrgent',a.is_urgent) into analysis from public.review_analyses a where a.review_id=p_review_id and a.property_id=p_property_id and a.source_version=source.source_version and a.status in('completed','manual_review_required') order by a.analysis_version desc limit 1;
 context:=jsonb_build_object('review',jsonb_build_object('id',source.id,'sourceVersion',source.source_version,'reviewText',source.review_text,'rating',source.rating,'reviewerName',source.reviewer_name,'platform',source.platform,'sentiment',source.sentiment,'topics',source.topics,'isUrgent',source.is_urgent),'property',jsonb_build_object('id',property.id,'orgId',property.org_id,'name',property.name,'brandVoice',public.reviewflow_inherited_voice(p_property_id)->>'voice','targetAudience',property.target_audience,'websiteUrl',property.website_url),'configuration',config,'analysis',analysis);
 select coalesce(jsonb_agg(jsonb_build_object('id',d.id,'version',d.version,'status',d.status,'contentHash',coalesce(d.content_hash,public.crm_configuration_hash(to_jsonb(d.response_text))),'legacy',d.source_version is null) order by d.id),'[]'::jsonb) into responses from public.review_responses d where d.review_id=p_review_id and d.property_id=p_property_id and d.superseded_at is null and d.status in('draft','approved');
 return jsonb_build_object('state','ready','context',context,'contextHash',public.crm_configuration_hash(context),'pendingResponses',responses,'responseSetHash',public.crm_configuration_hash(responses));
end$$;

-- A link is an identifier, never a bearer credential. An explicit invitation to
-- one version does not add SiteForge to the client's general portal permissions.
create table public.siteforge_client_signoffs (
  id uuid primary key,
  preview_id uuid not null references public.siteforge_package_releases(id),
  job_id uuid not null references public.siteforge_package_jobs(id),
  property_id uuid not null references public.properties(id),
  org_id uuid not null references public.organizations(id),
  client_id uuid not null references public.client_portal_accounts(user_id),
  account_revision integer not null,
  issued_by uuid not null references public.profiles(id),
  package_hash text not null,
  content_hash text not null check(content_hash ~ '^[a-f0-9]{64}$'),
  destination_id uuid not null references public.siteforge_wordpress_targets(id),
  destination_url text not null,
  state text not null default 'design_pending' check(state in ('design_pending','design_approved','launch_approved','changes_requested')),
  feedback text check(length(feedback) between 1 and 2000),
  issued_at timestamptz not null default clock_timestamp(),
  design_at timestamptz,
  launch_at timestamptz,
  declined_at timestamptz,
  expires_at timestamptz not null default clock_timestamp()+interval '14 days',
  superseded_at timestamptz
);
alter table public.siteforge_client_signoffs enable row level security;
revoke all on public.siteforge_client_signoffs from public,anon,authenticated;
grant select,insert,update on public.siteforge_client_signoffs to service_role;
create unique index siteforge_client_signoff_current on public.siteforge_client_signoffs(job_id) where superseded_at is null;
create index siteforge_client_signoff_owner on public.siteforge_client_signoffs(client_id,property_id);
create function public.siteforge_signer_active(s public.siteforge_client_signoffs) returns boolean
language sql stable security invoker set search_path='' as $$
  select coalesce(public.read_client_portal_scope(s.client_id) @> jsonb_build_object(
    'state','ready','orgId',s.org_id,'revision',s.account_revision,
    'properties',jsonb_build_array(jsonb_build_object('id',s.property_id))),false)
$$;

create function public.guard_siteforge_client_signoff() returns trigger
language plpgsql security invoker set search_path='' as $$
declare p public.siteforge_package_releases; d public.siteforge_wordpress_targets;
begin
  if tg_op='UPDATE' and old.superseded_at is null and new.superseded_at is not null
    and to_jsonb(old)-'superseded_at'=to_jsonb(new)-'superseded_at' and pg_trigger_depth()>1 then
    return new;
  end if;
  select * into strict p from public.siteforge_package_releases where id=new.preview_id;
  perform pg_advisory_xact_lock(hashtextextended(p.target_snapshot->>'websiteId',742));
  select * into strict d from public.siteforge_wordpress_targets where id=new.destination_id for share;
  if p.kind<>'preview' or p.state<>'succeeded' or p.receipt->'quality' is null
    or p.job_id<>new.job_id or p.property_id<>new.property_id or p.org_id<>new.org_id or p.package_hash<>new.package_hash
    or d.website_id::text is distinct from p.target_snapshot->>'websiteId' or d.target_type<>'production'
    or d.property_id<>new.property_id or d.org_id<>new.org_id or not d.is_active or d.status<>'ready'
    or d.site_url is distinct from new.destination_url or new.destination_url=p.target_snapshot->>'url'
    or exists(select 1 from public.siteforge_package_releases r where
      (r.target_id=p.target_id and r.kind in('preview','deploy') and r.created_at>p.created_at) or (r.job_id=p.job_id and r.kind='deploy'))
    or not public.siteforge_signer_active(new)
  then raise exception 'The client, preview or launch destination changed'; end if;

  if tg_op='INSERT' then
    if not exists(select 1 from public.profiles where id=new.issued_by and org_id=new.org_id and role in ('admin','manager'))
      or new.state<>'design_pending' or new.superseded_at is not null or new.design_at is not null
      or new.launch_at is not null or new.declined_at is not null or new.feedback is not null
    then raise exception 'A manager must request a fresh design review'; end if;
    update public.siteforge_client_signoffs set superseded_at=clock_timestamp()
      where job_id=new.job_id and superseded_at is null;
    return new;
  end if;
  if old.superseded_at is not null or old.expires_at<=clock_timestamp()
    or (to_jsonb(new)-array['state','feedback']) is distinct from (to_jsonb(old)-array['state','feedback'])
    or old.state not in('design_pending','design_approved')
  then raise exception 'The review is closed or has changed'; end if;
  if new.state='changes_requested' and nullif(btrim(new.feedback),'') is not null then
    new.declined_at=clock_timestamp();
  elsif old.state='design_pending' and new.state='design_approved' and new.feedback is null then
    new.design_at=clock_timestamp();
  elsif old.state='design_approved' and new.state='launch_approved' and new.feedback is null then
    new.launch_at=clock_timestamp();
  else raise exception 'Review the design before approving launch'; end if;
  return new;
end $$;
create trigger siteforge_client_signoff_guard before insert or update on public.siteforge_client_signoffs
for each row execute function public.guard_siteforge_client_signoff();

-- Existing internal-only releases are unaffected. Once review is requested,
-- a replaced preview, changed destination or revoked client blocks publication.
create function public.guard_siteforge_client_launch() returns trigger
language plpgsql security invoker set search_path='' as $$
declare s public.siteforge_client_signoffs;
begin
  if new.kind='deploy' then
    perform pg_advisory_xact_lock(hashtextextended(new.target_snapshot->>'websiteId',742));
    select * into s from public.siteforge_client_signoffs where job_id=new.job_id and superseded_at is null;
    if found and (s.preview_id<>new.preview_id or s.state<>'launch_approved'
        or s.destination_id<>new.target_id or s.destination_url is distinct from new.target_snapshot->>'url'
        or s.package_hash<>new.package_hash or not public.siteforge_signer_active(s)
        or s.content_hash is distinct from (select receipt->>'contentHash' from public.siteforge_package_releases where id=new.approval_id))
    then raise exception 'Confirm current client design and launch approval'; end if;
  end if;
  return new;
end $$;
create trigger siteforge_client_launch_guard before insert on public.siteforge_package_releases
for each row execute function public.guard_siteforge_client_launch();
revoke all on function public.siteforge_signer_active(public.siteforge_client_signoffs),public.guard_siteforge_client_signoff(),public.guard_siteforge_client_launch() from public,anon,authenticated;
grant execute on function public.siteforge_signer_active(public.siteforge_client_signoffs),public.guard_siteforge_client_signoff(),public.guard_siteforge_client_launch() to service_role;
