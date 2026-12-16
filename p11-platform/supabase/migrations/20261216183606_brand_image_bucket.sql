-- Public logo and artwork URLs still need the original media bucket on a fresh
-- installation. Existing installations retain their current access settings.
-- Approved PDF exports use the separate, private brand-exports bucket.
insert into storage.buckets(id,name,public,file_size_limit)
values('brand-assets','brand-assets',true,52428800)
on conflict (id) do nothing;
