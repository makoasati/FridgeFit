-- Recipes people add themselves (lib/user-recipes.js), the AI check before one is shared,
-- reports from other cooks, and "Would you make it again?" on cooked meals.
-- (Numbered 008 so it doesn't collide with 007_reminders.sql on the reminders branch.)

create table if not exists user_recipes (
  id            text primary key,                         -- "u-..."
  user_id       uuid not null references auth.users(id) on delete cascade,
  name          text not null,
  cuisine       text,
  minutes       integer,
  difficulty    text,
  servings      integer,
  ingredients   jsonb not null default '[]'::jsonb,
  steps         jsonb not null default '[]'::jsonb,
  allergens     text[] not null default '{}',
  dislike_tags  text[] not null default '{}',
  tags          text[] not null default '{}',
  origin        text not null default 'typed',            -- typed | photo | link | text
  source_url    text,
  shared        boolean not null default false,           -- the person wants it shared
  -- The AI check that runs before a shared recipe is public:
  -- ok (public), rejected (kept private, review_note says why), unchecked (the check couldn't run yet)
  review_status text not null default 'unchecked',
  review_note   text,
  safety_note   text,                                     -- shown on the recipe, e.g. "Cook chicken to 165°F"
  duplicate_of  text,                                     -- the recipe it repeats, when rejected as a duplicate
  hidden        boolean not null default false,           -- hidden by reports or by an admin
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
create index if not exists user_recipes_user on user_recipes (user_id);
create index if not exists user_recipes_public on user_recipes (shared, review_status, hidden);

-- "Report" on a community recipe. One per person per recipe; enough of them hide it until an admin checks.
create table if not exists recipe_reports (
  user_id    uuid not null references auth.users(id) on delete cascade,
  recipe_id  text not null,
  reason     text,
  created_at timestamptz not null default now(),
  primary key (user_id, recipe_id)
);

-- Wrap-up: "Would you make it again?" (Yes / No). Drives "% would make again" on every recipe.
alter table meals add column if not exists make_again boolean;

alter table user_recipes   enable row level security;
alter table recipe_reports enable row level security;
grant all on user_recipes, recipe_reports to service_role;
