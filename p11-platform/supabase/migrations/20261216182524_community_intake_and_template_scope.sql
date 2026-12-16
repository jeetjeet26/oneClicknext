-- A new community has no verified client identity. Only service names are reusable.
-- Creation calls this function again before persisting the reviewed template.
create or replace function public.read_property_creation_template(
  p_source_property uuid, p_actor_id uuid, p_flags jsonb
) returns jsonb language plpgsql security invoker set search_path='' as $$
declare
  v_org uuid;
  v_name text;
  v_snapshot jsonb;
  v_plans jsonb;
begin
  select p.org_id,p.name into v_org,v_name
  from public.properties p join public.profiles u on u.org_id=p.org_id
  where p.id=p_source_property and u.id=p_actor_id and u.role in ('admin','manager')
    and public.brain_can(p_actor_id,p_source_property,'manage')
  for share of p,u;
  if v_org is null then return '{"state":"forbidden"}'; end if;
  if p_flags is distinct from '{"contacts":false,"connections":true,"guidance":false}'::jsonb then
    return '{"state":"restricted_template"}';
  end if;
  with platforms as (
    select i.platform from public.integration_credentials i where i.property_id=p_source_property
    union
    select x->>'platform' from public.property_setup_state s
    cross join lateral jsonb_array_elements(s.connection_requests) x
    where s.property_id=p_source_property and s.org_id=v_org
  )
  select coalesce(jsonb_agg(jsonb_build_object('platform',platform,'accountId','','accountName','','notes','') order by platform),'[]')
  into v_plans from platforms;
  if exists(select 1 from jsonb_array_elements(v_plans) x where x->>'platform' is null or x->>'platform' not in
    ('google_analytics','google_search_console','google_tag_manager','google_ads','google_business_profile',
     'meta_ads','linkedin_ads','tiktok_ads','email_marketing','crm','pms')) then
    return '{"state":"unsupported_connections"}';
  end if;
  v_snapshot:=jsonb_build_object('sourcePropertyId',p_source_property,'sourceName',v_name,'flags',p_flags,
    'contacts','[]'::jsonb,'connectionRequests',v_plans,'guidance',null);
  return jsonb_build_object('state','ready','sourceId',p_source_property,'snapshot',v_snapshot,
    'snapshotHash',encode(extensions.digest(v_snapshot::text,'sha256'),'hex'));
end$$;
revoke all on function public.read_property_creation_template(uuid,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.read_property_creation_template(uuid,uuid,jsonb) to service_role;

-- Keep old snapshots valid. New fields are optional private setup metadata.
CREATE OR REPLACE FUNCTION public.validate_onboarding_intake(v jsonb) RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE k text;s jsonb;
BEGIN
 IF jsonb_typeof(v) IS DISTINCT FROM 'object' OR v->'version' IS DISTINCT FROM '1'::jsonb OR octet_length(v::text)>65536 OR jsonb_typeof(v->'products') IS DISTINCT FROM 'array' OR jsonb_array_length(v->'products')>7 OR jsonb_typeof(v->'sources') IS DISTINCT FROM 'array' OR jsonb_array_length(v->'sources')>20 THEN RAISE EXCEPTION 'Invalid onboarding intake';END IF;
 IF v-array['version','subjectKind','scope','sector','transaction','lifecycle','offeringKind','primaryIntent','country','timezone','canonicalName','aliases','ownershipEntity','managementCompany','market','submarket','products','setupOwner','jobReference','websiteType','launchTarget','successMetric','successTarget','publicContact','tourUrl','applicationUrl','officeHours','brandMode','brandVoice','audience','legalEntity','jurisdiction','reviewer','sources']<>'{}' THEN RAISE EXCEPTION 'Unsupported intake field';END IF;
 IF length(v->>'jobReference')>120 OR (v?'websiteType' AND v->>'websiteType' NOT IN ('','new','redesign','update','landing_page','none')) THEN RAISE EXCEPTION 'Review the job reference and website type'; END IF;
 FOR k IN SELECT jsonb_object_keys(v-array['version','products','publicContact','sources']) LOOP IF jsonb_typeof(v->k) IS DISTINCT FROM 'string' OR length(v->>k)>2000 THEN RAISE EXCEPTION 'Invalid intake text';END IF;END LOOP;
 IF coalesce(v->>'timezone','')<>'' AND NOT EXISTS(SELECT 1 FROM pg_catalog.pg_timezone_names WHERE name=v->>'timezone') THEN RAISE EXCEPTION 'Choose a valid property timezone';END IF;
 IF jsonb_typeof(v->'publicContact') IS DISTINCT FROM 'object' OR jsonb_typeof(v->'publicContact'->'confirmed') IS DISTINCT FROM 'boolean' OR (v->'publicContact'->'confirmed'='true' AND (coalesce(v->'publicContact'->>'phone','')='' OR coalesce(v->'publicContact'->>'email','')!~'^[^@[:space:]]+@[^@[:space:]]+[.][^@[:space:]]+$')) THEN RAISE EXCEPTION 'Review the public contact before confirming use';END IF;
 FOR s IN SELECT value FROM jsonb_array_elements(v->'products') LOOP IF s#>>'{}' NOT IN('website','leads','messaging','creative','intelligence','reviews','reporting') THEN RAISE EXCEPTION 'Unsupported setup product';END IF;END LOOP;
 FOR s IN SELECT value FROM jsonb_array_elements(v->'sources') LOOP IF jsonb_typeof(s) IS DISTINCT FROM 'object' OR s->>'kind' NOT IN('website','document','google_drive','dropbox','pms','csv','manual','brand') OR s->>'visibility' NOT IN('internal','portal','public') THEN RAISE EXCEPTION 'Invalid source plan';END IF;END LOOP;
END $$;
REVOKE ALL ON FUNCTION public.validate_onboarding_intake(jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.validate_onboarding_intake(jsonb) TO service_role;
