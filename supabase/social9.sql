-- Carver: everyone is findable (run after social8.sql). Safe to run again.
-- Paste this whole file into Supabase → SQL Editor → New query, then click Run.
--
-- Until now a profile was only made for people who'd been in a group, or once someone
-- opened the new Social page. Everyone else couldn't be found in Find people.
-- Now every account with a name in Settings gets a profile, named from it, and new
-- accounts get one as soon as they save a name.

-- Make someone's profile (not callable from the app; used below)
create or replace function public.carver_make_profile(uid uuid, nm text) returns void
language plpgsql security definer set search_path = public as $$
declare gid uuid; n text := left(trim(coalesce(nm, '')), 30);
begin
  if n = '' or exists (select 1 from public.carver_groups where created_by = uid and personal) then return; end if;
  insert into public.carver_groups (name, code, created_by, personal) values (n, public.carver_new_code(), uid, true) returning id into gid;
  insert into public.carver_members (group_id, user_id, name, shares)
    values (gid, uid, n, '{"workouts": true, "prs": true, "cardio": true, "week": true, "numbers": true}')
    on conflict (group_id, user_id) do nothing;
end $$;
revoke execute on function public.carver_make_profile(uuid, text) from public, anon, authenticated;

-- When someone's saved data has a name and they have no profile yet, make one
create or replace function public.carver_state_profile() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  perform public.carver_make_profile(new.user_id, new.data->'profile'->>'name');
  return new;
end $$;
drop trigger if exists carver_state_profile on public.carver_state;
create trigger carver_state_profile after insert or update of data on public.carver_state
  for each row execute function public.carver_state_profile();

-- One time: everyone who already has a name
select public.carver_make_profile(s.user_id, s.data->'profile'->>'name') from public.carver_state s;
