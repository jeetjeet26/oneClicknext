-- Public names must pass the same eligibility checks as other public facts.
-- A reviewed but expired name is not permission to substitute an internal label.
create or replace function public.community_public_name(p_property_id uuid)
returns text language sql stable security invoker set search_path='' as $$
 with candidate as (
   select case when f.id is null then p.name
     when f.status='approved' and f.payload->>'visibility'='public'
       and coalesce(f.payload->>'effectiveFrom','0001-01-01')<=current_date::text
       and coalesce(f.payload->>'effectiveTo','9999-12-31')>=current_date::text
       and f.payload->>'reviewAfter'>=current_date::text
       then f.payload->>'value' end as label
   from public.properties p left join lateral (
     select d.* from public.property_intelligence_documents d
     where d.property_id=p.id and d.org_id=p.org_id and d.kind='fact' and d.key='canonical_name'
     order by d.updated_at desc, d.id limit 1
   ) f on true where p.id=p_property_id
 )
 select btrim(label) from candidate where length(btrim(label)) between 1 and 200
   and label !~ '[[:cntrl:]]'
   and label !~* '(^|[^a-z0-9])(qa|test|testing|fixture|fictional|placeholder|sandbox|demo)($|[^a-z0-9])'
$$;
revoke all on function public.community_public_name(uuid) from public, anon, authenticated;
grant execute on function public.community_public_name(uuid) to service_role;

-- Strategy PDFs are separate from logos. Downloads are mediated by the
-- authenticated brand route. No end-user Storage policies grant direct access.
insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values('brand-exports','brand-exports',false,20971520,array['application/pdf'])
on conflict (id) do nothing;
do $$
begin
 if not exists(select 1 from storage.buckets where id='brand-exports' and public=false) then
  raise exception 'Private brand exports storage required';
 end if;
end $$;
