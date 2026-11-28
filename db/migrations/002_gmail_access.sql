-- Gmail beta: who asked for access, and whether the admin approved them.
-- Google has no API for adding OAuth test users, so approving is two steps: the admin adds the Gmail address
-- in Google Cloud (Audience → Test users), then marks the request approved here. Approved people see
-- "Connect Gmail" in the app. Google caps testing apps at 100 test users.

create table if not exists gmail_access (
  user_id       uuid primary key references auth.users(id) on delete cascade,
  signin_email  text,
  gmail_address text not null,
  status        text not null default 'requested' check (status in ('requested', 'approved', 'declined')),
  requested_at  timestamptz not null default now(),
  decided_at    timestamptz
);
create index if not exists gmail_access_status on gmail_access (status, requested_at);

alter table gmail_access enable row level security;
