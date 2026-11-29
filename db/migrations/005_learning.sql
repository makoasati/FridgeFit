-- Learning loop (Assignments #2–#4).
-- When an item stopped being in the kitchen (used or went bad): with purchased_on this gives
-- "days until the user used or threw out the item", the target for learned shelf life.
alter table inventory_items add column if not exists ended_at timestamptz;

-- Where a cooked recipe came from, to link outcomes to recommendations:
-- source is tonight / search / similar / saved / replacement; rec_id is the impression event's id.
alter table meals add column if not exists source text;
alter table meals add column if not exists rec_id text;

create index if not exists events_type_created on events (type, created_at desc);
