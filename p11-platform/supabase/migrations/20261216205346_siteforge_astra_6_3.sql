-- New builds use GPT-6.3 Astra. Prior jobs have an immutable model and retain it.
alter table public.siteforge_package_jobs
  drop constraint siteforge_package_jobs_model_check,
  add constraint siteforge_package_jobs_model_check
    check (model in ('gpt-6-astra', 'gpt-6.3-astra')),
  alter column model set default 'gpt-6.3-astra';
