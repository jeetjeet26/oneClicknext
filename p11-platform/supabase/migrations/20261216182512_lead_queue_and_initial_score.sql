-- Retain the authorized lead reader and its stable page hash. The interval
-- includes both entered UTC dates. Stage totals remain community-wide.
begin;
-- Keep the public brain_can authorization wrapper and its permissions intact.
do $$begin
 if to_regprocedure('public._brain_read_lead_records(uuid,uuid,jsonb)') is null
 then raise exception 'Expected the scoped lead reader beneath the Community Brain authorization wrapper';end if;
end$$;
create or replace function public._brain_read_lead_records(p_actor_id uuid,p_property_id uuid,p_input jsonb)returns jsonb language plpgsql stable security invoker set search_path=''as $$
declare organization uuid;member_role text;kind text:=coalesce(p_input->>'kind','list');v_offset integer:=coalesce((p_input->>'offset')::integer,0);v_limit integer:=coalesce((p_input->>'limit')::integer,25);v_page integer:=coalesce((p_input->>'page')::integer,1);v_search text:=btrim(coalesce(p_input->>'search',''));v_status text:=nullif(p_input->>'status','all');v_source text:=nullif(p_input->>'source','all');v_sort text:=coalesce(p_input->>'sortBy','created_at');v_order text:=coalesce(p_input->>'sortOrder','desc');l public.leads;c public.lead_record_commands;v_items jsonb;v_count integer;v_hash text;v_sources jsonb;v_summary jsonb;
 start_at timestamptz := (p_input->>'createdFrom')::date::timestamp at time zone 'UTC';
 end_at timestamptz := ((p_input->>'createdThrough')::date + 1)::timestamp at time zone 'UTC';
 crm_state text;
begin
 select p.org_id,a.role into organization,member_role from public.properties p join public.profiles a on a.org_id=p.org_id where p.id=p_property_id and a.id=p_actor_id;if not found then return'{"state":"forbidden"}';end if;
 if start_at >= end_at then return '{"state":"invalid_input"}';end if;
 if kind in ('context','list') then
   select case when count(*)=0 then 'missing'
     when count(*)=1 and bool_and(public.crm_handoff_configuration_ready(
       credential.id,credential.crm_revision,credential.crm_approved_review_id,credential.crm_validation_receipt_id,public.crm_configuration_hash(credential.credentials)
     )) then 'ready' else 'incomplete' end into crm_state
   from public.integration_credentials credential
   where credential.property_id=p_property_id and credential.platform in ('crm','yardi','realpage','salesforce','hubspot','lasso');
 end if;
 if kind='command'then
  select*into c from public.lead_record_commands where id=(p_input->>'id')::uuid and property_id=p_property_id and org_id=organization and actor_id=p_actor_id;if not found then return'{"state":"not_found"}';end if;
  if c.lead_id is not null and not exists(select 1 from public.leads where id=c.lead_id and property_id=p_property_id)then return'{"state":"not_found"}';end if;return c.result||'{"state":"ready"}';
 elsif kind='context'then
  return jsonb_build_object('state','ready','propertyId',p_property_id,'crmState',crm_state,'followup',public.lead_followup_context(p_property_id),'canManage',coalesce(member_role in('admin','manager'),false));
 elsif kind in('lead','history')then
  select*into l from public.leads where id=(p_input->>'id')::uuid and property_id=p_property_id;if not found then return'{"state":"not_found"}';end if;
  if kind='lead'then return jsonb_build_object('state','ready','propertyId',p_property_id,'lead',public.lead_record_view(to_jsonb(l)),'followup',public.lead_followup_context(p_property_id),'canManage',coalesce(member_role in('admin','manager'),false));end if;
  if v_offset<0 then return'{"state":"invalid_input"}';end if;
  select count(*),public.knowledge_hash(coalesce(jsonb_agg(id order by created_at desc,id desc),'[]'))into v_count,v_hash from public.lead_record_commands where property_id=p_property_id and org_id=organization and lead_id=l.id;
  select coalesce(jsonb_agg(value order by created_at desc,id desc),'[]')into v_items from(select to_jsonb(cmd)||jsonb_build_object('actorName',coalesce(member.full_name,'Team member'))value,cmd.created_at,cmd.id from public.lead_record_commands cmd left join public.profiles member on member.id=cmd.actor_id where cmd.property_id=p_property_id and cmd.org_id=organization and cmd.lead_id=l.id order by cmd.created_at desc,cmd.id desc offset v_offset limit 20)x;
  if p_input->>'expectedHash'is not null and p_input->>'expectedHash'<>v_hash then return'{"state":"history_changed"}';end if;
  return jsonb_build_object('state','ready','propertyId',p_property_id,'items',v_items,'count',v_count,'hash',v_hash,'offset',v_offset,'canManage',coalesce(member_role in('admin','manager'),false));
 elsif kind<>'list'then return'{"state":"invalid_input"}';end if;
 if v_page<1 or v_page>1000000 or v_limit not between 1 and 100 or length(v_search)>200 or v_sort not in('created_at','updated_at','first_name','last_name','status','source')or v_order not in('asc','desc')then return'{"state":"invalid_input"}';end if;
 select count(*),public.knowledge_hash(coalesce(jsonb_agg(jsonb_build_array(id,record_revision)order by id),'[]'))into v_count,v_hash from public.leads where property_id=p_property_id and(start_at is null or created_at>=start_at)and(end_at is null or created_at<end_at)and(v_status is null or status=v_status)and(v_source is null or source=v_source)and(v_search=''or position(lower(v_search)in lower(concat_ws(' ',first_name,last_name,email,phone)))>0);
 if p_input->>'expectedHash'is not null and p_input->>'expectedHash'<>v_hash then return'{"state":"history_changed"}';end if;
 select coalesce(jsonb_agg(value order by position_n),'[]')into v_items from(select public.lead_record_view(to_jsonb(row))value,row_number()over()position_n from(select*from public.leads where property_id=p_property_id and(start_at is null or created_at>=start_at)and(end_at is null or created_at<end_at)and(v_status is null or status=v_status)and(v_source is null or source=v_source)and(v_search=''or position(lower(v_search)in lower(concat_ws(' ',first_name,last_name,email,phone)))>0)order by
  case when v_order='asc'then case v_sort when'created_at'then created_at::text when'updated_at'then coalesce(updated_at,created_at)::text when'first_name'then lower(first_name)when'last_name'then lower(last_name)when'status'then status else source end end asc nulls last,
  case when v_order='desc'then case v_sort when'created_at'then created_at::text when'updated_at'then coalesce(updated_at,created_at)::text when'first_name'then lower(first_name)when'last_name'then lower(last_name)when'status'then status else source end end desc nulls last,id
  offset(v_page-1)*v_limit limit v_limit)row)x;
 select coalesce(jsonb_agg(source order by source),'[]')into v_sources from(select distinct source from public.leads where property_id=p_property_id and nullif(source,'')is not null)x;
 select coalesce(jsonb_object_agg(status,n),'{}')into v_summary from(select coalesce(status,'unknown')status,count(*)n from public.leads where property_id=p_property_id group by coalesce(status,'unknown'))x;
 return jsonb_build_object('state','ready','propertyId',p_property_id,'crmState',crm_state,'dateFilters',true,'leads',v_items,'hash',v_hash,'pagination',jsonb_build_object('page',v_page,'limit',v_limit,'total',v_count,'totalPages',ceil(v_count::numeric/v_limit)),'filters',jsonb_build_object('sources',v_sources,'statuses',jsonb_build_array('new','contacted','tour_booked','toured','leased','lost')),'statusSummary',v_summary,'canManage',coalesce(member_role in('admin','manager'),false));
end$$;

-- Cover manual entries, imports and widget leads at their common write boundary.
-- No delivery or workflow side effects. A scoring error must never lose an inquiry.
create or replace function private.score_incoming_lead()
returns trigger language plpgsql security definer set search_path='' as $$
begin
 if tg_op='UPDATE' and (new.status is not distinct from old.status
     or new.status is distinct from 'tour_booked') then return new; end if;
 if new.property_id is null then return new; end if;
 perform public.score_lead(new.id);
 return new;
exception when others then
 raise warning 'Automatic lead score unavailable (%)', sqlstate;
 return new;
end;
$$;
revoke all on function private.score_incoming_lead() from public, anon, authenticated;
create trigger leadpulse_incoming_score after insert or update of status on public.leads
 for each row execute function private.score_incoming_lead();
commit;
