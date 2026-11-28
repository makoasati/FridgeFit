-- FridgeFit: first schema. Run with `npm run migrate` (uses DATABASE_URL from .env).
-- Only the server talks to the database, with the service-role key. Row-level security is on
-- with no policies, so the public (anon) key can't read or write anything here.
-- Every user table points at auth.users with ON DELETE CASCADE: deleting the account deletes the data.

create extension if not exists pgcrypto;

-- One row per person: quiz answers and setup state
create table if not exists profiles (
  user_id       uuid primary key references auth.users(id) on delete cascade,
  email         text,
  prefs         jsonb not null default '{}'::jsonb,
  taste_answers jsonb not null default '{}'::jsonb,
  setup_done    boolean not null default false,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

-- Groceries. Freshness is stored as a purchase date plus a day range, so the label can be
-- recomputed on every visit instead of going stale. `data` keeps display-only fields (emoji, notes).
create table if not exists inventory_items (
  user_id       uuid not null references auth.users(id) on delete cascade,
  id            text not null,               -- the app's own id for the item, unique per person
  name          text not null,
  canonical     text,
  qty           text,
  category      text,
  purchased_on  date,
  min_days      integer,
  max_days      integer,
  high_risk     boolean not null default false,
  status        text not null default 'have' check (status in ('have', 'used', 'spoiled', 'removed')),
  source        text,
  data          jsonb not null default '{}'::jsonb,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  primary key (user_id, id)
);
create index if not exists inventory_items_user_status on inventory_items (user_id, status);

-- The recipe catalog (imported from TheMealDB, filled in with steps, times and allergens)
create table if not exists recipes (
  id            text primary key,
  source        text not null default 'themealdb',
  source_id     text,
  name          text not null,
  cuisine       text,
  category      text,
  minutes       integer,
  difficulty    text,
  servings      integer,
  image_url     text,
  source_url    text,
  video_url     text,
  tags          text[] not null default '{}',
  ingredients   jsonb not null default '[]'::jsonb,
  steps         jsonb not null default '[]'::jsonb,
  allergens     text[] not null default '{}',
  dislike_tags  text[] not null default '{}',
  enriched_by   text,
  updated_at    timestamptz not null default now()
);

-- Meals someone cooked, with how it went and the next-day follow-up
create table if not exists meals (
  id             uuid primary key default gen_random_uuid(),
  user_id        uuid not null references auth.users(id) on delete cascade,
  recipe_id      text,
  recipe_name    text,
  cooked_at      timestamptz not null default now(),
  rating         integer check (rating between 1 and 5),
  swaps          jsonb not null default '[]'::jsonb,
  used_items     jsonb not null default '[]'::jsonb,
  went_bad       jsonb not null default '[]'::jsonb,
  notes          text,
  follow_up      jsonb,
  follow_up_done boolean not null default false
);
create index if not exists meals_user_cooked on meals (user_id, cooked_at desc);

-- Recipes saved for later, or rejected with a reason ("Too long", "Not in the mood"...)
create table if not exists recipe_marks (
  user_id    uuid not null references auth.users(id) on delete cascade,
  recipe_id  text not null,
  mark       text not null check (mark in ('saved', 'rejected')),
  reason     text,
  created_at timestamptz not null default now(),
  primary key (user_id, recipe_id, mark)
);

-- The data loop: every tap and piece of feedback the app logs
create table if not exists events (
  id         bigint generated always as identity primary key,
  user_id    uuid references auth.users(id) on delete cascade,
  type       text not null,
  message    text,
  data       jsonb,
  created_at timestamptz not null default now()
);
create index if not exists events_user_created on events (user_id, created_at desc);

-- AI calls per person per day, for the daily limit
create table if not exists ai_usage (
  user_id uuid not null references auth.users(id) on delete cascade,
  day     date not null,
  count   integer not null default 0,
  primary key (user_id, day)
);

-- Adds one AI call and returns the new count for the day, in one atomic step
create or replace function increment_ai_usage(p_user uuid, p_day date)
returns integer language sql security definer set search_path = public as $$
  insert into ai_usage (user_id, day, count) values (p_user, p_day, 1)
  on conflict (user_id, day) do update set count = ai_usage.count + 1
  returning count;
$$;
revoke all on function increment_ai_usage(uuid, date) from public, anon, authenticated;

alter table profiles        enable row level security;
alter table inventory_items enable row level security;
alter table recipes         enable row level security;
alter table meals           enable row level security;
alter table recipe_marks    enable row level security;
alter table events          enable row level security;
alter table ai_usage        enable row level security;
