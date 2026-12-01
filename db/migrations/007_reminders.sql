-- Next-day reminder email ("How was the Tandoori chicken?") with one-tap ratings.
-- reminded_at: when the reminder went out, so each meal gets at most one.
-- profiles.reminders: the person can turn the emails off (link in every email, or the Account page).
alter table meals add column if not exists reminded_at timestamptz;
alter table profiles add column if not exists reminders boolean not null default true;
create index if not exists meals_unrated on meals (cooked_at desc) where rating is null and reminded_at is null;
