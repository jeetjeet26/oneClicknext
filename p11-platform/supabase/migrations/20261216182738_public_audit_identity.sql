-- Only new question drafts, measurements and reports use the public name.
-- Keep existing job snapshots, source hashes, decisions and grants intact.
-- These bodies are guarded replacements so that a future contract change
-- aborts the migration instead of installing an older authorization path.
do $migration$
declare
  item record;
  definition text;
begin
  for item in select * from (values
    ('public.geo_operator_context(uuid)',
     $old$'name',p.name,'address',p.address$old$,
     $new$'name',coalesce(public.community_public_name(p.id),''),'address',p.address$new$),
    ('public.enqueue_geo_execution(uuid)',
     $old$'name',name,'address',address$old$,
     $new$'name',public.community_public_name(r.property_id),'address',address$new$),
    ('public.enqueue_geo_execution(uuid)',
     $old$insert into public.geo_execution_jobs(run_id,property_id,surface,snapshot)$old$,
     $new$if nullif(btrim(prop->>'name'),'') is null then raise exception 'A public community name is required before an audit'; end if;
  insert into public.geo_execution_jobs(run_id,property_id,surface,snapshot)$new$),
    ('public.geo_report_source(uuid,jsonb)',
     $old$'name',name,'address',address$old$,
     $new$'name',coalesce(public.community_public_name(p_property_id),'Community'),'address',address$new$),
    ('public.geo_analysis_source(uuid,uuid,uuid)',
     $old$'name',name,'website_url',website_url$old$,
     $new$'name',coalesce(public.community_public_name(p_property_id),'Community'),'website_url',website_url$new$),
    ('public._brain_read_marketvision_analysis(uuid,uuid,integer)',
     $old$'propertyName',(select name from public.properties where id=p_property_id)$old$,
     $new$'propertyName',coalesce(public.community_public_name(p_property_id),'Your community')$new$),
    ('public._brain_decide_geo_operator(uuid,uuid,uuid,jsonb)',
     $old$v_count:=(v_context->>'queryCount')$old$,
     $new$if nullif(btrim(v_context#>>'{property,name}'),'') is null then return '{"state":"public_name_required"}'; end if;
  if exists(
    select 1 from jsonb_array_elements(v_context->'queries') qv
    join public.properties p on p.id=p_property_id
    where qv->>'text' ~* '(\m(test|demo|qa)[[:space:]]*[-:]+[[:space:]]|\(onboarding qa\)|\[property name\])'
       or (lower(btrim(p.name))<>lower(btrim(v_context#>>'{property,name}'))
           and length(btrim(p.name))>2
           and strpos(replace(lower(qv->>'text'), lower(v_context#>>'{property,name}'), ''),lower(btrim(p.name)))>0)
  ) then return '{"state":"internal_audit_question"}'; end if;
  v_count:=(v_context->>'queryCount')$new$),
    ('public._brain_decide_geo_operator(uuid,uuid,uuid,jsonb)',
     $old$if not found or not exists(select 1 from public.geo_execution_items where run_id=r.id)then return'{"state":"legacy_source_unavailable"}';end if;$old$,
     $new$if not found or not exists(select 1 from public.geo_execution_items where run_id=r.id)then return'{"state":"legacy_source_unavailable"}';end if;
   if not coalesce(source_job.snapshot#>>'{property,name}' = public.community_public_name(p_property_id),false)
      or exists(select 1 from public.geo_execution_items x where x.run_id=r.id
        and x.query_snapshot->>'text' ~* '(\m(test|demo|qa)[[:space:]]*[-:]+[[:space:]]|\(onboarding qa\)|\[property name\])')
   then return '{"state":"audit_name_changed"}'; end if;$new$)
  ) as changes(signature, original, replacement)
  loop
    definition := pg_get_functiondef(item.signature::regprocedure);
    if position(item.original in definition) = 0 then
      raise exception 'Unexpected source for %, review public identity migration',item.signature;
    end if;
    execute replace(definition,item.original,item.replacement);
  end loop;
end $migration$;
