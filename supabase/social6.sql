-- Carver: profiles and following (run after social5.sql). Safe to run again.
-- Paste this whole file into Supabase → SQL Editor → New query, then click Run.
--
-- Social becomes one feed of the people you follow. Everyone gets a profile: a "personal"
-- group that only its owner posts to. Following someone means joining their profile, so
-- their posts, hearts and comments use the same rules groups already have.
-- People who are already in a group together start out following each other.

alter table public.carver_groups add column if not exists personal boolean not null default false;
alter table public.carver_groups add column if not exists handle text;
alter table public.carver_groups add column if not exists bio text;
alter table public.carver_groups drop constraint if exists carver_groups_handle_check;
alter table public.carver_groups add constraint carver_groups_handle_check check (handle is null or handle ~ '^[a-z0-9_.]{3,20}$');
alter table public.carver_groups drop constraint if exists carver_groups_bio_check;
alter table public.carver_groups add constraint carver_groups_bio_check check (bio is null or length(bio) <= 160);
create unique index if not exists carver_groups_handle on public.carver_groups (handle) where handle is not null;
create unique index if not exists carver_groups_one_profile on public.carver_groups (created_by) where personal;

-- Anyone signed in can find a profile (name, username, bio) to follow it
drop policy if exists "groups: profiles are public" on public.carver_groups;
create policy "groups: profiles are public" on public.carver_groups for select to authenticated using (personal);

-- Only the owner posts on their profile (followers can heart and comment)
create or replace function public.carver_can_post(gid uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select public.carver_is_member(gid)
     and not exists (select 1 from public.carver_groups g where g.id = gid and g.personal and g.created_by <> auth.uid())
$$;
drop policy if exists "events: post own" on public.carver_events;
create policy "events: post own" on public.carver_events for insert to authenticated
  with check (user_id = auth.uid() and public.carver_can_post(group_id));

-- A 6-letter code (groups need one; a profile's is never shown)
create or replace function public.carver_new_code() returns text
language plpgsql volatile set search_path = public as $$
declare c text; abc text := 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
begin
  loop
    c := '';
    for i in 1..6 loop c := c || substr(abc, 1 + floor(random() * length(abc))::int, 1); end loop;
    exit when not exists (select 1 from public.carver_groups where code = c);
  end loop;
  return c;
end $$;

-- Your profile, made the first time you need it. Returns its id.
create or replace function public.carver_my_profile(member_name text) returns uuid
language plpgsql security definer set search_path = public as $$
declare gid uuid; nm text := left(coalesce(nullif(trim(member_name), ''), 'Me'), 30);
begin
  if auth.uid() is null then raise exception 'Sign in first'; end if;
  select id into gid from public.carver_groups where created_by = auth.uid() and personal;
  if gid is null then
    insert into public.carver_groups (name, code, created_by, personal) values (nm, public.carver_new_code(), auth.uid(), true) returning id into gid;
  end if;
  insert into public.carver_members (group_id, user_id, name, shares)
    values (gid, auth.uid(), nm, '{"workouts": true, "prs": true, "cardio": true, "week": true, "numbers": true}')
    on conflict (group_id, user_id) do nothing;
  return gid;
end $$;

-- Follow someone's profile
create or replace function public.carver_follow(profile uuid, member_name text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'Sign in first'; end if;
  if not exists (select 1 from public.carver_groups where id = profile and personal) then raise exception 'No such profile'; end if;
  insert into public.carver_members (group_id, user_id, name, shares)
    values (profile, auth.uid(), left(coalesce(nullif(trim(member_name), ''), 'Me'), 30), '{}')
    on conflict (group_id, user_id) do nothing;
end $$;
-- Unfollowing is leaving: the "members: leave" rule already allows it.

-- Followers and following, for any profile
create or replace function public.carver_profile_counts(profile uuid) returns table (followers int, following int)
language sql stable security definer set search_path = public as $$
  select (select count(*)::int from public.carver_members m join public.carver_groups g on g.id = m.group_id
           where g.id = profile and m.user_id <> g.created_by),
         (select count(*)::int from public.carver_members m join public.carver_groups g on g.id = m.group_id
           where g.personal and m.user_id = (select created_by from public.carver_groups where id = profile) and g.id <> profile)
$$;

-- Notifications only for real posts: no "heading to the gym" or daily goal updates
drop trigger if exists carver_events_notify on public.carver_events;
create trigger carver_events_notify after insert on public.carver_events
  for each row when (new.kind in ('workout', 'cardio', 'week', 'photo', 'note'))
  execute function public.carver_notify();

-- ---------- One time: everyone in a group gets a profile, and group-mates follow each other ----------
insert into public.carver_groups (name, code, created_by, personal)
select distinct on (m.user_id) left(m.name, 30), public.carver_new_code(), m.user_id, true
from public.carver_members m join public.carver_groups g on g.id = m.group_id and not g.personal
where not exists (select 1 from public.carver_groups p where p.created_by = m.user_id and p.personal)
order by m.user_id, m.joined_at;

insert into public.carver_members (group_id, user_id, name, shares)
select p.id, p.created_by, left(p.name, 30), '{"workouts": true, "prs": true, "cardio": true, "week": true, "numbers": true}'
from public.carver_groups p where p.personal
on conflict (group_id, user_id) do nothing;

insert into public.carver_members (group_id, user_id, name, shares)
select distinct on (p.id, b.user_id) p.id, b.user_id, b.name, '{}'::jsonb
from public.carver_members a
join public.carver_members b on b.group_id = a.group_id and b.user_id <> a.user_id
join public.carver_groups g on g.id = a.group_id and not g.personal
join public.carver_groups p on p.created_by = a.user_id and p.personal
on conflict (group_id, user_id) do nothing;
