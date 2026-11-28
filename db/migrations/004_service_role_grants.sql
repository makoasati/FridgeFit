-- Newer Supabase projects no longer grant the API roles access to tables made over a direct
-- database connection. Only the server (service_role, via the secret key) talks to these tables,
-- so grant it everything and leave anon/authenticated without access. RLS stays on as a backstop.
grant usage on schema public to service_role;
grant all on all tables in schema public to service_role;
grant all on all sequences in schema public to service_role;
grant execute on all functions in schema public to service_role;

-- Tables, sequences and functions added by later migrations get the same access.
alter default privileges in schema public grant all on tables to service_role;
alter default privileges in schema public grant all on sequences to service_role;
alter default privileges in schema public grant execute on functions to service_role;
