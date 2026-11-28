-- Forwarding inbox: people forward grocery receipts to FridgeFit's own Gmail address, and the app reads that
-- one inbox. Each email is matched to a person by the address it was forwarded from, which they must prove
-- they own (their sign-in email counts; other addresses are confirmed with a code sent from that address).

-- App-wide settings the server needs (for example the inbox's sealed Google sign-in). Server-only.
create table if not exists app_settings (
  key        text primary key,
  value      text not null,
  updated_at timestamptz not null default now()
);

-- Addresses a person forwards receipts from. One address belongs to one person.
create table if not exists receipt_senders (
  email      text primary key,
  user_id    uuid not null references auth.users(id) on delete cascade,
  verified   boolean not null default false,
  code       text,
  created_at timestamptz not null default now()
);
create index if not exists receipt_senders_user on receipt_senders (user_id);

-- Inbox messages already read for someone, so a receipt is never added twice
create table if not exists forwarded_seen (
  message_id text primary key,
  user_id    uuid not null references auth.users(id) on delete cascade,
  seen_at    timestamptz not null default now()
);

alter table app_settings    enable row level security;
alter table receipt_senders enable row level security;
alter table forwarded_seen  enable row level security;
