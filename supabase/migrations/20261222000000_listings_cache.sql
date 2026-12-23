-- Cached RentCast listings for the map's Homes layer.
-- Only the listings edge function (service role) reads or writes it.
create table if not exists public.listings_cache (
  id text primary key,
  data jsonb not null,
  updated_at timestamptz not null default now()
);
alter table public.listings_cache enable row level security;
