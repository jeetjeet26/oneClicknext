-- Community Brain is on for every community (brain_remember_chat_adoption keeps
-- each community's settings enabled), so its worker must not depend on a
-- per-community allowlist. A signed-in worker principal (the
-- community_brain_worker role, issued only to verified worker accounts) may
-- process any existing community. A community_worker_grants row with
-- revoked_at set still stops that principal for that community. Expiry dates
-- on grant rows no longer limit which communities the worker can process.
create or replace function public.brain_worker_can(p_property_id uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select current_setting('role', true) in ('service_role', 'postgres', 'supabase_admin', 'none')
    or (
      current_setting('role', true) = 'community_brain_worker'
      and exists (
        select 1 from auth.users u
        where u.id = auth.uid() and u.deleted_at is null
          and (u.banned_until is null or u.banned_until <= statement_timestamp())
      )
      and exists (select 1 from public.properties p where p.id = p_property_id)
      and not exists (
        select 1 from public.community_worker_grants g
        where g.principal_id = auth.uid() and g.property_id = p_property_id and g.revoked_at is not null
      )
    )
$$;
