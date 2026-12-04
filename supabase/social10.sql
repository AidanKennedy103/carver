-- Carver: profiles start private (run after social9.sql).
-- Paste this whole file into Supabase → SQL Editor → New query, then click Run.
--
-- New profiles are private: following one is a request the owner accepts, and only
-- followers see posts, PRs and split. Anyone can switch to public in Edit profile.
-- The update below also makes every existing profile private (people who already
-- follow someone keep following them). Run it only once, or it undoes anyone who has
-- since switched to public.

alter table public.carver_groups alter column private set default true;
update public.carver_groups set private = true where personal and not private;
