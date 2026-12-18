-- ============================================================================
-- Squash ELO — Supabase PostgreSQL Schema (Free Tier Compatible)
-- Run this entire script once in your Supabase SQL Editor.
-- ============================================================================

create extension if not exists pgcrypto;

-- 1. GROUPS (Private, group-first ladders)
create table if not exists public.groups (
  slug text primary key,
  name text not null,
  admin_pin_hash text,
  settings jsonb not null default '{
    "require_confirmation": false,
    "provisional_enabled": true,
    "fee_enabled": false,
    "fee_label": "Club / Tournament Entry",
    "fee_amount_inr": 200,
    "pro_unlocked": false
  }'::jsonb,
  created_at timestamptz not null default now(),
  last_accessed timestamptz not null default now()
);

-- 2. PLAYERS (Separate Singles & Doubles ELO pools)
create table if not exists public.players (
  id text primary key,
  group_slug text not null references public.groups(slug) on delete cascade,
  name text not null,
  elo_s integer not null default 1000,
  elo_d integer not null default 1000,
  mp_s integer not null default 0,
  w_s integer not null default 0,
  l_s integer not null default 0,
  mp_d integer not null default 0,
  w_d integer not null default 0,
  l_d integer not null default 0,
  matches_played integer not null default 0,
  wins integer not null default 0,
  losses integer not null default 0,
  tournament_wins integer not null default 0,
  created_at timestamptz not null default now()
);
create index if not exists idx_players_group on public.players(group_slug);

-- 3. MATCHES (Immutable match ledger + two-sided confirmation status)
create table if not exists public.matches (
  id text primary key,
  group_slug text not null references public.groups(slug) on delete cascade,
  date text not null,
  type text not null check (type in ('singles', 'doubles')),
  format text not null check (format in ('single', 'bo3', 'bo5')),
  team_a jsonb not null,
  team_b jsonb not null,
  games jsonb not null default '[]'::jsonb,
  score_a integer not null,
  score_b integer not null,
  winner text not null check (winner in ('a', 'b')),
  elo_key text not null default 'elo_s',
  elo_changes jsonb not null default '{}'::jsonb,
  elo_breakdown jsonb not null default '{}'::jsonb,
  bonuses jsonb not null default '{}'::jsonb,
  total_pts jsonb not null default '{"a":0,"b":0}'::jsonb,
  seven_nil_a integer not null default 0,
  seven_nil_b integer not null default 0,
  seven_nil_count integer not null default 0,
  point_diff_bonus integer not null default 0,
  status text not null default 'confirmed' check (status in ('pending', 'confirmed', 'void')),
  confirmed_by text,
  tournament_id text,
  tournament_round integer,
  created_at timestamptz not null default now()
);
create index if not exists idx_matches_group on public.matches(group_slug, date);

-- 4. TOURNAMENTS (Double elimination brackets)
create table if not exists public.tournaments (
  id text primary key,
  group_slug text not null references public.groups(slug) on delete cascade,
  name text not null,
  type text not null check (type in ('singles', 'doubles')),
  format text not null check (format in ('single', 'bo3', 'bo5')),
  date_created text not null,
  status text not null default 'active' check (status in ('active', 'completed')),
  participants jsonb not null default '[]'::jsonb,
  losses jsonb not null default '{}'::jsonb,
  rounds jsonb not null default '[]'::jsonb,
  champion text,
  runner_up text,
  created_at timestamptz not null default now()
);
create index if not exists idx_tournaments_group on public.tournaments(group_slug);

-- 5. PAYMENTS (Razorpay order & verified payment ledger)
create table if not exists public.payments (
  id uuid primary key default gen_random_uuid(),
  group_slug text not null references public.groups(slug) on delete cascade,
  player_id text,
  payer_name text,
  purpose text not null default 'group_fee',
  tournament_id text,
  amount_paise integer not null check (amount_paise > 0),
  currency text not null default 'INR',
  razorpay_order_id text unique,
  razorpay_payment_id text,
  status text not null default 'created' check (status in ('created', 'paid', 'failed')),
  created_at timestamptz not null default now()
);
create index if not exists idx_payments_group on public.payments(group_slug, created_at desc);

-- ============================================================================
-- ROW LEVEL SECURITY (Zero-friction pilot group access)
-- ============================================================================
alter table public.groups enable row level security;
alter table public.players enable row level security;
alter table public.matches enable row level security;
alter table public.tournaments enable row level security;
alter table public.payments enable row level security;

grant usage on schema public to anon, authenticated;
grant select, insert, update, delete
  on public.groups, public.players, public.matches, public.tournaments
  to anon, authenticated;
grant select on public.payments to anon, authenticated;

-- Public/anon group access (groups are isolated by private unguessable slug)
create policy "groups_rw" on public.groups for all to anon, authenticated using (true) with check (true);
create policy "players_rw" on public.players for all to anon, authenticated using (true) with check (true);
create policy "matches_rw" on public.matches for all to anon, authenticated using (true) with check (true);
create policy "tournaments_rw" on public.tournaments for all to anon, authenticated using (true) with check (true);

-- Payments: clients can read group payment statuses; only service_role Edge Functions
-- can insert/update verified payment records.
create policy "payments_read" on public.payments for select to anon, authenticated using (true);

-- ============================================================================
-- REALTIME SYNC
-- ============================================================================
alter publication supabase_realtime add table public.groups;
alter publication supabase_realtime add table public.players;
alter publication supabase_realtime add table public.matches;
alter publication supabase_realtime add table public.tournaments;
alter publication supabase_realtime add table public.payments;
