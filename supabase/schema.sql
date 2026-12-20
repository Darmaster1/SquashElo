-- ============================================================================
-- Tacticore — Supabase PostgreSQL Schema (Free Tier Compatible)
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

create table if not exists public.group_members (
  group_slug text not null references public.groups(slug) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role text not null default 'member' check (role in ('owner', 'member')),
  created_at timestamptz not null default now(),
  primary key (group_slug, user_id)
);
create index if not exists idx_group_members_user on public.group_members(user_id, group_slug);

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
  sport_ratings jsonb not null default '{}'::jsonb,
  goals jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now()
);
alter table public.players add column if not exists sport_ratings jsonb not null default '{}'::jsonb;
alter table public.players add column if not exists goals jsonb not null default '[]'::jsonb;
create index if not exists idx_players_group on public.players(group_slug);

-- 3. MATCHES (Immutable match ledger + two-sided confirmation status)
create table if not exists public.matches (
  id text primary key,
  group_slug text not null references public.groups(slug) on delete cascade,
  sport_id text not null default 'squash',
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
alter table public.matches add column if not exists sport_id text not null default 'squash';
create index if not exists idx_matches_group on public.matches(group_slug, date);
create index if not exists idx_matches_group_sport on public.matches(group_slug, sport_id, date);

-- 4. TOURNAMENTS (Double elimination brackets)
create table if not exists public.tournaments (
  id text primary key,
  group_slug text not null references public.groups(slug) on delete cascade,
  name text not null,
  sport_id text not null default 'squash',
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
alter table public.tournaments add column if not exists sport_id text not null default 'squash';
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
-- ROW LEVEL SECURITY (Authenticated, group-scoped access)
-- ============================================================================
alter table public.group_members enable row level security;
alter table public.groups enable row level security;
alter table public.players enable row level security;
alter table public.matches enable row level security;
alter table public.tournaments enable row level security;
alter table public.payments enable row level security;

create or replace function public.is_group_member(p_group_slug text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.group_members gm
    where gm.group_slug = p_group_slug
      and gm.user_id = auth.uid()
  );
$$;

create or replace function public.is_group_owner(p_group_slug text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.group_members gm
    where gm.group_slug = p_group_slug
      and gm.user_id = auth.uid()
      and gm.role = 'owner'
  );
$$;

create or replace function public.join_group(p_slug text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'Authentication required';
  end if;
  if not exists (select 1 from public.groups g where g.slug = p_slug) then
    return false;
  end if;

  insert into public.group_members (group_slug, user_id, role)
  values (p_slug, auth.uid(), 'member')
  on conflict (group_slug, user_id) do nothing;
  return true;
end;
$$;

create or replace function public.create_group(
  p_slug text,
  p_name text,
  p_admin_pin_hash text,
  p_settings jsonb
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'Authentication required';
  end if;
  if nullif(trim(p_slug), '') is null or nullif(trim(p_name), '') is null then
    raise exception 'Group code and name are required';
  end if;
  if length(p_slug) > 40 or p_slug !~ '^[a-z0-9]+(-[a-z0-9]+)*-[abcdefghjkmnpqrstuvwxyz23456789]{10}$' then
    raise exception 'Group code must end with its generated 10-character suffix';
  end if;

  insert into public.groups (slug, name, admin_pin_hash, settings)
  values (p_slug, p_name, p_admin_pin_hash, coalesce(p_settings, '{}'::jsonb));
  insert into public.group_members (group_slug, user_id, role)
  values (p_slug, auth.uid(), 'owner');
end;
$$;

create or replace function public.reset_group(p_slug text, p_settings jsonb)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or not public.is_group_owner(p_slug) then
    raise exception 'Only the group owner can reset this group';
  end if;

  delete from public.matches where group_slug = p_slug;
  delete from public.tournaments where group_slug = p_slug;
  delete from public.players where group_slug = p_slug;
  update public.groups set settings = coalesce(p_settings, '{}'::jsonb) where slug = p_slug;
end;
$$;

revoke all on schema public from anon;
revoke all on public.group_members, public.groups, public.players, public.matches,
  public.tournaments, public.payments from anon, authenticated;
grant usage on schema public to authenticated;
grant select on public.group_members to authenticated;
grant select, update, delete on public.groups to authenticated;
grant select, insert, update, delete on public.players, public.matches, public.tournaments to authenticated;
grant select on public.payments to authenticated;

revoke all on function public.is_group_member(text) from public, anon;
revoke all on function public.is_group_owner(text) from public, anon;
revoke all on function public.join_group(text) from public, anon;
revoke all on function public.create_group(text, text, text, jsonb) from public, anon;
revoke all on function public.reset_group(text, jsonb) from public, anon;
grant execute on function public.is_group_member(text) to authenticated;
grant execute on function public.is_group_owner(text) to authenticated;
grant execute on function public.join_group(text) to authenticated;
grant execute on function public.create_group(text, text, text, jsonb) to authenticated;
grant execute on function public.reset_group(text, jsonb) to authenticated;

drop policy if exists "groups_rw" on public.groups;
drop policy if exists "players_rw" on public.players;
drop policy if exists "matches_rw" on public.matches;
drop policy if exists "tournaments_rw" on public.tournaments;
drop policy if exists "payments_read" on public.payments;
drop policy if exists "group_members_select_self" on public.group_members;
drop policy if exists "groups_select_member" on public.groups;
drop policy if exists "groups_update_owner" on public.groups;
drop policy if exists "groups_delete_owner" on public.groups;
drop policy if exists "players_member_access" on public.players;
drop policy if exists "matches_member_access" on public.matches;
drop policy if exists "tournaments_member_access" on public.tournaments;
drop policy if exists "payments_select_member" on public.payments;

create policy "group_members_select_self" on public.group_members
  for select to authenticated using (user_id = auth.uid());
create policy "groups_select_member" on public.groups
  for select to authenticated using (public.is_group_member(slug));
create policy "groups_update_owner" on public.groups
  for update to authenticated using (public.is_group_owner(slug)) with check (public.is_group_owner(slug));
create policy "groups_delete_owner" on public.groups
  for delete to authenticated using (public.is_group_owner(slug));
create policy "players_member_access" on public.players
  for all to authenticated using (public.is_group_member(group_slug)) with check (public.is_group_member(group_slug));
create policy "matches_member_access" on public.matches
  for all to authenticated using (public.is_group_member(group_slug)) with check (public.is_group_member(group_slug));
create policy "tournaments_member_access" on public.tournaments
  for all to authenticated using (public.is_group_member(group_slug)) with check (public.is_group_member(group_slug));
create policy "payments_select_member" on public.payments
  for select to authenticated using (public.is_group_member(group_slug));

-- ============================================================================
-- REALTIME SYNC
-- ============================================================================
do $$
declare
  table_name text;
begin
  if not exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    raise exception 'Supabase Realtime publication is missing';
  end if;
  foreach table_name in array array['groups', 'players', 'matches', 'tournaments', 'payments']
  loop
    if not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime'
        and schemaname = 'public'
        and tablename = table_name
    ) then
      execute format('alter publication supabase_realtime add table public.%I', table_name);
    end if;
  end loop;
end;
$$;
