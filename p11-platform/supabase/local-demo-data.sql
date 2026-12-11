-- Fake data for end-to-end testing on the LOCAL database only.
-- Fills "P11 Local Demo Property" with two months of made-up activity.
-- Safe to run again: rows use fixed ids or conflict keys.
--
-- Run:  docker exec -i supabase_db_p11-platform psql -U postgres -v ON_ERROR_STOP=1 < supabase/local-demo-data.sql

begin;

-- The seeded local admin needs an explicit grant to open the demo community.
with granted as (
  insert into public.community_access_grants (actor_id, property_id, capabilities, granted_by)
  values ('11111111-1111-1111-1111-111111111111', '33333333-3333-3333-3333-333333333333',
    array['read','manage','generate','portfolio','download'], '11111111-1111-1111-1111-111111111111')
  on conflict (actor_id, property_id) do nothing
  returning to_jsonb(community_access_grants.*) as state
)
insert into public.community_access_events (actor_id, property_id, target_actor_id, after_state, reason)
select '11111111-1111-1111-1111-111111111111', '33333333-3333-3333-3333-333333333333',
  '11111111-1111-1111-1111-111111111111', state, 'Local demo access'
from granted;

-- Leads: 64 over the last 60 days, more recent ones weighted higher.
insert into public.leads (id, property_id, source, first_name, last_name, email, phone, status, bedrooms, move_in_date, notes, score, score_bucket, created_at, updated_at, last_contacted_at)
select
  ('fa000000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid,
  '33333333-3333-3333-3333-333333333333',
  (array['website','google_ads','meta_ads','apartments.com','zillow','referral','walk_in'])[1 + n % 7],
  (array['Avery','Blake','Casey','Devon','Emery','Finley','Gray','Harper','Indigo','Jules','Kai','Logan','Morgan','Noel','Parker','Quinn','Reese','Sage','Taylor','Wren'])[1 + n % 20],
  (array['Alvarez','Brooks','Chen','Dawson','Ellis','Flores','Gupta','Hayes','Ito','Jensen','Kim','Lopez','Mendez','Nguyen','Okafor','Patel'])[1 + (n * 7) % 16],
  'demo.lead' || n || '@p11.test',
  '+1512555' || lpad((1000 + n)::text, 4, '0'),
  (array['new','new','contacted','contacted','tour_booked','toured','leased','lost'])[1 + (n * 3) % 8],
  (array['Studio','1','1','2','2','3'])[1 + n % 6],
  current_date + 14 + (n * 5) % 75,
  'Made-up lead for local testing.',
  20 + (n * 37) % 78,
  case when 20 + (n * 37) % 78 >= 70 then 'hot' when 20 + (n * 37) % 78 >= 40 then 'warm' else 'cold' end,
  now() - ((n * 59) % 60 || ' days')::interval - ((n * 7) % 23 || ' hours')::interval,
  now() - ((n * 59) % 60 || ' days')::interval,
  case when (n * 3) % 8 >= 2 then now() - (((n * 59) % 60) || ' days')::interval + interval '3 hours' end
from generate_series(1, 64) as s(n)
on conflict (id) do nothing;

-- Marketing results: four campaigns across Google Ads and Meta Ads for 60 days.
insert into public.fact_marketing_performance
  (date, property_id, channel_id, source_account_id, currency_code, campaign_name, campaign_id, impressions, clicks, spend, conversions, raw_source)
select current_date - d, '33333333-3333-3333-3333-333333333333', c.channel, c.account, 'USD', c.name, c.id,
  (c.base * (1 + 0.25 * sin(d / 4.0)))::int + (d * 13) % 90,
  ((c.base * (1 + 0.25 * sin(d / 4.0))) * c.ctr)::int + d % 5,
  round((c.base * c.ctr * c.cpc * (1 + 0.2 * cos(d / 5.0)))::numeric, 2),
  ((d + c.base) % 4)::numeric,
  'local-demo'
from generate_series(1, 60) as days(d)
cross join (values
  ('google_ads', '9999999999', 'Search · Brand terms',          'demo-g-brand',  900, 0.085, 2.10),
  ('google_ads', '9999999999', 'Search · Downtown apartments',  'demo-g-nonbr', 2400, 0.041, 3.40),
  ('meta_ads',   '888888888888', 'Meta · Rooftop lounge video', 'demo-m-video', 5200, 0.012, 0.95),
  ('meta_ads',   '888888888888', 'Meta · Tour retargeting',     'demo-m-retar', 1800, 0.022, 1.30)
) as c(channel, account, name, id, base, ctr, cpc)
on conflict (date, property_id, channel_id, source_account_id, campaign_id) do nothing;

-- Leasing assistant conversations.
insert into public.conversations (id, property_id, lead_id, channel, created_at)
select ('fb000000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid, '33333333-3333-3333-3333-333333333333',
  null, 'widget', now() - (n * 2 || ' days')::interval   -- unlinked, so no engagement record is required
from generate_series(1, 10) as s(n)
on conflict (id) do nothing;

insert into public.messages (id, conversation_id, role, content, created_at)
select ('fc000000-0000-4000-8000-' || lpad((n * 10 + m.i)::text, 12, '0'))::uuid,
  ('fb000000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid, m.role,
  case m.i
    when 1 then (array['Do you have any two-bedrooms available next month?','Is the building pet friendly?','What does parking cost?','Can I tour this weekend?','Are utilities included in rent?'])[1 + n % 5]
    when 2 then (array['Yes, we have two-bedroom homes opening next month. Would you like to book a tour?','Yes. Cats and dogs are welcome, with a two-pet limit per home.','Garage parking is available. The leasing team can confirm current pricing.','We have Saturday tours at 11:00 and 1:30. Which works better?','Water and trash are included. Electricity and internet are set up by the resident.'])[1 + n % 5]
    when 3 then (array['Saturday morning works.','Great, is there a pet fee?','Thanks. Is there guest parking too?','11:00 please.','Good to know, thank you.'])[1 + n % 5]
    else 'Done. The leasing team will follow up with the details by email.'
  end,
  now() - (n * 2 || ' days')::interval + (m.i || ' minutes')::interval
from generate_series(1, 10) as s(n)
cross join (values (1, 'user'), (2, 'assistant'), (3, 'user'), (4, 'assistant')) as m(i, role)
where n % 4 <> 0 or m.i <= 3   -- a few conversations end on an unanswered visitor message
on conflict (id) do nothing;

-- Reviews across platforms and ratings.
insert into public.reviewflow_config (property_id, is_active, auto_generate_responses, auto_respond_positive, auto_analyze_reviews)
values ('33333333-3333-3333-3333-333333333333', true, false, false, false)
on conflict (property_id) do update set is_active = true;

insert into public.reviews (id, property_id, platform, platform_review_id, reviewer_name, rating, review_text, review_date, sentiment, retrieval_method, source_completeness)
select ('fd000000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid, '33333333-3333-3333-3333-333333333333',
  (array['google','google','yelp','apartments_com'])[1 + n % 4], 'local-demo-review-' || n,
  (array['Maya R.','Chris T.','Dana L.','Sam W.','Priya K.','Alex J.','Noah B.','Lena F.'])[1 + n % 8],
  r.rating, r.body, now() - (n * 4 || ' days')::interval,
  case when r.rating >= 4 then 'positive' when r.rating = 3 then 'neutral' else 'negative' end,
  'manual', 'sample'
from (values
  (1, 5, 'The leasing team made the move easy and the rooftop lounge is even better in person.'),
  (2, 4, 'Great location and a quiet building. The elevators can be slow in the morning.'),
  (3, 2, 'Maintenance took over a week to fix my dishwasher and nobody followed up.'),
  (4, 5, 'Self-guided tour was simple and the apartment matched the photos exactly.'),
  (5, 3, 'Nice finishes, but parking is expensive and guest spots are hard to find.'),
  (6, 5, 'Friendly staff, clean gym, and packages are always handled quickly.'),
  (7, 1, 'Noise from the unit above has been an ongoing problem and the office has not responded.'),
  (8, 4, 'Pet friendly with a real dog run. Wish the pool hours were longer.'),
  (9, 5, 'Renewed for a second year. Management communicates well about building updates.'),
  (10, 3, 'Good value for downtown. Hallways could be cleaned more often.'),
  (11, 4, 'Smooth application and a helpful walkthrough on move-in day.'),
  (12, 2, 'The rent increase at renewal was higher than I was told to expect.')
) as r(n, rating, body)
on conflict (id) do nothing;

-- Competitors with unit pricing.
insert into public.competitors (id, property_id, name, address, website_url, units_count, year_built, notes)
values
  ('fe000000-0000-4000-8000-000000000001','33333333-3333-3333-3333-333333333333','Juniper Row (demo)','410 W 5th St, Austin, TX','https://juniperrow.example',212,2018,'Made-up competitor.'),
  ('fe000000-0000-4000-8000-000000000002','33333333-3333-3333-3333-333333333333','The Calloway (demo)','88 Rainey St, Austin, TX','https://thecalloway.example',318,2021,'Made-up competitor.'),
  ('fe000000-0000-4000-8000-000000000003','33333333-3333-3333-3333-333333333333','Larkspur Lofts (demo)','1200 E 6th St, Austin, TX','https://larkspurlofts.example',146,2015,'Made-up competitor.'),
  ('fe000000-0000-4000-8000-000000000004','33333333-3333-3333-3333-333333333333','Brazos Tower (demo)','601 Brazos St, Austin, TX','https://brazostower.example',274,2023,'Made-up competitor.')
on conflict (id) do nothing;

insert into public.market_source_captures (id, property_id, competitor_id, source_type, raw_ref)
select ('fe100000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid, '33333333-3333-3333-3333-333333333333',
  ('fe000000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid, 'manual', 'Made-up rent sheet'
from generate_series(1, 4) as s(n)
on conflict (id) do nothing;

insert into public.competitor_units (id, competitor_id, unit_type, bedrooms, bathrooms, rent_min, rent_max, sqft_min, sqft_max, available_count, capture_id)
select ('fe200000-0000-4000-8000-' || lpad((n * 10 + u.beds)::text, 12, '0'))::uuid,
  ('fe000000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid, u.label, u.beds, u.baths,
  u.rent + n * 85, u.rent + n * 85 + 220, u.sqft, u.sqft + 110, 1 + (n + u.beds) % 5,
  ('fe100000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid
from generate_series(1, 4) as s(n)
cross join (values ('Studio', 0, 1, 1480, 510), ('One bedroom', 1, 1, 1790, 720), ('Two bedroom', 2, 2, 2540, 1080)) as u(label, beds, baths, rent, sqft)
on conflict (id) do nothing;

-- Content drafts in different stages.
insert into public.content_drafts (id, property_id, content_type, title, platform, caption, status)
values
  ('ff000000-0000-4000-8000-000000000001','33333333-3333-3333-3333-333333333333','social_post','Rooftop lounge at sunset','instagram','Golden hour looks good from the eleventh floor. Book a tour and see it yourself.','draft'),
  ('ff000000-0000-4000-8000-000000000002','33333333-3333-3333-3333-333333333333','social_post','Pet-friendly living','facebook','Two pets per home, a dog run downstairs and a trail two blocks away.','pending_review'),
  ('ff000000-0000-4000-8000-000000000003','33333333-3333-3333-3333-333333333333','social_post','Two-bedroom walkthrough','instagram','Split bedrooms, a real pantry and a balcony facing the skyline.','approved'),
  ('ff000000-0000-4000-8000-000000000004','33333333-3333-3333-3333-333333333333','social_post','Weekend tour times','facebook','Saturday tours at 11:00 and 1:30. Self-guided tours every day.','draft')
on conflict (id) do nothing;

-- Questions tracked for search and AI visibility.
insert into public.geo_queries (id, property_id, text, type, geo)
values
  ('ff100000-0000-4000-8000-000000000001','33333333-3333-3333-3333-333333333333','Which downtown Austin apartments offer a rooftop lounge?','local','Austin, TX'),
  ('ff100000-0000-4000-8000-000000000002','33333333-3333-3333-3333-333333333333','Best pet-friendly apartments near Rainey Street','local','Austin, TX'),
  ('ff100000-0000-4000-8000-000000000003','33333333-3333-3333-3333-333333333333','Apartments in downtown Austin with self-guided tours','local','Austin, TX')
on conflict (id) do nothing;

-- A client login for testing the client portal on the LOCAL database only.
--   email: local-client@p11.test
--   password: local-client-password
insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
  confirmation_token, email_change, email_change_token_new, recovery_token, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
values ('00000000-0000-0000-0000-000000000000', 'c1000000-0000-4000-8000-000000000001', 'authenticated', 'authenticated',
  'local-client@p11.test', extensions.crypt('local-client-password', extensions.gen_salt('bf')), now(),
  '', '', '', '', '{"provider":"email","providers":["email"]}'::jsonb, '{"full_name":"Demo Client"}'::jsonb, now(), now())
on conflict (id) do nothing;

insert into auth.identities (id, user_id, provider_id, identity_data, provider, last_sign_in_at, created_at, updated_at)
values ('c1000000-0000-4000-8000-000000000002', 'c1000000-0000-4000-8000-000000000001', 'c1000000-0000-4000-8000-000000000001',
  '{"sub":"c1000000-0000-4000-8000-000000000001","email":"local-client@p11.test","email_verified":true}'::jsonb,
  'email', now(), now(), now())
on conflict (id) do nothing;

insert into public.client_portal_accounts (user_id, org_id, display_name, email, portal_products)
values ('c1000000-0000-4000-8000-000000000001', '22222222-2222-2222-2222-222222222222', 'Demo Client', 'local-client@p11.test',
  array['reporting','lumaleasing','marketvision','reviewflow'])
on conflict (user_id) do nothing;

insert into public.client_portal_property_access (user_id, property_id)
values ('c1000000-0000-4000-8000-000000000001', '33333333-3333-3333-3333-333333333333')
on conflict do nothing;

-- Engineer view (system notes) for the seeded local admin. On production this flag
-- belongs on the one account that should see engineer notes.
update auth.users set raw_app_meta_data = raw_app_meta_data || '{"engineer_view": true}'::jsonb
where id = '11111111-1111-1111-1111-111111111111';

commit;
