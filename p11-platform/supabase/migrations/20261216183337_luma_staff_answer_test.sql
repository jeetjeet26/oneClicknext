-- Answer tests use the same public evidence constraints as the live widget,
-- without creating a visitor, conversation or delivery job. Only staff may
-- spend the community's AI allowance. The HTTP endpoint also checks its actor.
create function public.luma_staff_test_context(p_actor_id uuid,p_property_id uuid,p_query text)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  facts jsonb;
  items jsonb;
  settings jsonb;
begin
  if not public.brain_can(p_actor_id,p_property_id,'generate')
     or not public.brain_feature_enabled(p_property_id,'chat')
     or not exists (
       select 1 from public.profiles m
       join public.properties p on p.org_id=m.org_id
       join auth.users u on u.id=m.id
       where m.id=p_actor_id and p.id=p_property_id and m.role in ('manager','admin')
       and coalesce(u.raw_app_meta_data->>'community_worker','false')<>'true'
       and not exists(select 1 from public.client_portal_accounts a where a.user_id=m.id)
     ) then raise insufficient_privilege; end if;
  if p_query is null or length(p_query) not between 1 and 1000 then
    raise invalid_parameter_value;
  end if;

  facts:=public.brain_canonical_context(p_property_id,'chat','{}');
  select coalesce(jsonb_agg(to_jsonb(q)),'[]') into items from (
    select d.id,d.evidence_id,left(d.content,5000) as content,e.content_hash,e.allowed_uses
    from public.documents d
    join public.community_evidence e on e.id=d.evidence_id and e.property_id=d.property_id
    where d.property_id=p_property_id and public.brain_evidence_eligible(e.id,p_property_id,'chat','public')
      and d.search_text @@ websearch_to_tsquery('english',p_query)
    order by ts_rank_cd(d.search_text,websearch_to_tsquery('english',p_query)) desc,d.id limit 8
  ) q;
  select jsonb_build_object('widget_name',widget_name,'floor_plans_url',floor_plans_url,'availability_url',availability_url)
    into settings from public.lumaleasing_config where property_id=p_property_id;
  return jsonb_build_object('propertyId',p_property_id,'canonical',facts,'evidence',items,
    'publicName',public.community_public_name(p_property_id),'config',coalesce(settings,'{}'::jsonb),
    'asOf',statement_timestamp());
end$$;
revoke all on function public.luma_staff_test_context(uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.luma_staff_test_context(uuid,uuid,text) to service_role;
