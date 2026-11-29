-- The in-app shopping list: things to buy, added from recipes or by hand, checked off in the store.
-- Kept on the profile as one small list (it's replaced whole on each save, like the app sends it).
alter table profiles add column if not exists shopping jsonb not null default '[]'::jsonb;
