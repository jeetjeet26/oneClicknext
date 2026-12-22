-- Allow staged rollout of the new model alongside the old web build.
-- Retain all existing source, transaction and caller checks, and all prior receipts.
do $migration$
declare
  fn regprocedure;
  definition text;
  previous text;
  replacement text := $test$coalesce(p_model_input->>'model','') not in ('gpt-4o-mini','gpt-6-luna') $test$;
begin
  for fn, previous in
    select * from (values
      ('public._brain_begin_marketvision_extraction(uuid,uuid,uuid,jsonb,jsonb)'::regprocedure,
       $test$p_model_input->>'model' is distinct from 'gpt-4o-mini'$test$),
      ('public._brain_begin_marketvision_brand(uuid,uuid,uuid,jsonb,jsonb)'::regprocedure,
       $test$p_model_input->>'model'is distinct from 'gpt-4o-mini'$test$)
    ) as guards(signature, guard)
  loop
    definition := pg_get_functiondef(fn);
    if cardinality(string_to_array(definition, previous)) <> 2 then
      raise exception 'Unexpected MarketVision model guard in %', fn;
    end if;
    execute replace(definition, previous, replacement);
  end loop;
end
$migration$;
