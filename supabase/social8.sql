-- Carver: bigger profiles (run after social7.sql). Safe to run again.
-- Paste this whole file into Supabase → SQL Editor → New query, then click Run.
--
--   Private profiles: following one sends a request the owner approves. Only followers
--   see a private profile's workouts, PRs and split. Public ones: anyone signed in can.
--   Profile cards: the PRs and split you choose to show (nothing until you pick some).
--   Counts and lists: workouts posted, followers and following, for any profile you can see.

alter table public.carver_groups add column if not exists private boolean not null default false;

-- A new kind of post: a day of eating ('food')
alter table public.carver_events drop constraint if exists carver_events_kind_check;
alter table public.carver_events add constraint carver_events_kind_check
  check (kind in ('started', 'workout', 'cardio', 'protein', 'kcal', 'week', 'photo', 'habit', 'missed', 'weekly', 'challenge', 'gym', 'note', 'food'));
drop trigger if exists carver_events_notify on public.carver_events;
create trigger carver_events_notify after insert on public.carver_events
  for each row when (new.kind in ('workout', 'cardio', 'week', 'photo', 'note', 'food'))
  execute function public.carver_notify();

-- Can the signed-in person see this profile's posts, PRs and split?
create or replace function public.carver_can_view_profile(profile uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.carver_groups g where g.id = profile and g.personal
    and (not g.private or g.created_by = auth.uid()
         or exists (select 1 from public.carver_members m where m.group_id = g.id and m.user_id = auth.uid())))
$$;

-- What you chose to show: { prs: [...], split: {...} }
create table if not exists public.carver_profile_cards (
  profile    uuid primary key references public.carver_groups on delete cascade,
  card       jsonb not null default '{}',
  updated_at timestamptz not null default now()
);
alter table public.carver_profile_cards enable row level security;
drop policy if exists "cards: viewers read" on public.carver_profile_cards;
drop policy if exists "cards: owner writes" on public.carver_profile_cards;
create policy "cards: viewers read" on public.carver_profile_cards for select to authenticated using (public.carver_can_view_profile(profile));
create policy "cards: owner writes" on public.carver_profile_cards for all to authenticated
  using (exists (select 1 from public.carver_groups g where g.id = profile and g.created_by = auth.uid() and g.personal))
  with check (exists (select 1 from public.carver_groups g where g.id = profile and g.created_by = auth.uid() and g.personal));

-- A public profile's posts (and their hearts, comments and photos) are visible to anyone signed in
drop policy if exists "events: public profiles read" on public.carver_events;
create policy "events: public profiles read" on public.carver_events for select to authenticated
  using (exists (select 1 from public.carver_groups g where g.id = group_id and g.personal and not g.private));
create or replace function public.carver_can_see_event(eid uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.carver_events e where e.id = eid and public.carver_can_view_profile(e.group_id))
      or exists (select 1 from public.carver_events e join public.carver_members m on m.group_id = e.group_id
                 where e.id = eid and m.user_id = auth.uid())
$$;
drop policy if exists "carver group photos: public profiles read" on storage.objects;
create policy "carver group photos: public profiles read" on storage.objects for select to authenticated
  using (bucket_id = 'carver-photos' and (storage.foldername(name))[1] = 'groups'
         and exists (select 1 from public.carver_groups g where g.id::text = (storage.foldername(name))[2] and g.personal and not g.private));

-- Follow requests, for private profiles
create table if not exists public.carver_follow_requests (
  profile    uuid not null references public.carver_groups on delete cascade,
  user_id    uuid not null default auth.uid() references auth.users on delete cascade,
  name       text not null default 'Someone',
  created_at timestamptz not null default now(),
  primary key (profile, user_id)
);
alter table public.carver_follow_requests enable row level security;
drop policy if exists "requests: both sides read" on public.carver_follow_requests;
drop policy if exists "requests: both sides remove" on public.carver_follow_requests;
create policy "requests: both sides read" on public.carver_follow_requests for select to authenticated
  using (user_id = auth.uid() or exists (select 1 from public.carver_groups g where g.id = profile and g.created_by = auth.uid()));
create policy "requests: both sides remove" on public.carver_follow_requests for delete to authenticated
  using (user_id = auth.uid() or exists (select 1 from public.carver_groups g where g.id = profile and g.created_by = auth.uid()));

-- Follow someone: 'following' straight away, or 'requested' if their profile is private
drop function if exists public.carver_follow(uuid, text);
create or replace function public.carver_follow(profile uuid, member_name text) returns text
language plpgsql security definer set search_path = public as $$
declare g public.carver_groups; nm text := left(coalesce(nullif(trim(member_name), ''), 'Me'), 30);
begin
  if auth.uid() is null then raise exception 'Sign in first'; end if;
  select * into g from public.carver_groups where id = profile and personal;
  if g.id is null then raise exception 'No such profile'; end if;
  if g.created_by = auth.uid() or exists (select 1 from public.carver_members where group_id = profile and user_id = auth.uid()) then return 'following'; end if;
  if g.private then
    insert into public.carver_follow_requests (profile, user_id, name) values (profile, auth.uid(), nm) on conflict do nothing;
    return 'requested';
  end if;
  insert into public.carver_members (group_id, user_id, name, shares) values (profile, auth.uid(), nm, '{}') on conflict (group_id, user_id) do nothing;
  return 'following';
end $$;

-- Approve or turn down a request to follow you
create or replace function public.carver_answer_follow(requester uuid, accept boolean) returns void
language plpgsql security definer set search_path = public as $$
declare gid uuid; nm text;
begin
  select id into gid from public.carver_groups where created_by = auth.uid() and personal;
  if gid is null then raise exception 'No profile'; end if;
  delete from public.carver_follow_requests where profile = gid and user_id = requester returning name into nm;
  if accept and nm is not null then
    insert into public.carver_members (group_id, user_id, name, shares) values (gid, requester, nm, '{}') on conflict (group_id, user_id) do nothing;
  end if;
end $$;

-- Take someone out of your followers
create or replace function public.carver_remove_follower(follower uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  delete from public.carver_members m using public.carver_groups g
  where g.id = m.group_id and g.personal and g.created_by = auth.uid() and m.user_id = follower and follower <> auth.uid();
end $$;

-- Profiles can't be joined with a group code
create or replace function public.carver_join_group(invite text, member_name text)
returns public.carver_groups language plpgsql security definer set search_path = public as $$
declare g public.carver_groups;
begin
  if auth.uid() is null then raise exception 'Sign in first'; end if;
  select * into g from public.carver_groups where code = upper(trim(invite)) and not personal;
  if g.id is null then raise exception 'No group with that code'; end if;
  insert into public.carver_members (group_id, user_id, name) values (g.id, auth.uid(), trim(member_name))
  on conflict (group_id, user_id) do nothing;
  return g;
end $$;

-- Workouts posted, followers and following, for any profile
drop function if exists public.carver_profile_counts(uuid);
create or replace function public.carver_profile_counts(profile uuid) returns table (followers int, following int, workouts int)
language sql stable security definer set search_path = public as $$
  select (select count(*)::int from public.carver_members m join public.carver_groups g on g.id = m.group_id
           where g.id = profile and m.user_id <> g.created_by),
         (select count(*)::int from public.carver_members m join public.carver_groups g on g.id = m.group_id
           where g.personal and m.user_id = (select created_by from public.carver_groups where id = profile) and g.id <> profile),
         (select count(*)::int from public.carver_events e where e.group_id = profile and e.kind = 'workout')
$$;

-- Who follows a profile, or who it follows (only for profiles you can see)
create or replace function public.carver_profile_people(profile uuid, list text)
returns table (user_id uuid, name text, handle text, profile_id uuid, private boolean)
language sql stable security definer set search_path = public as $$
  select m.user_id, coalesce(p.name, m.name), p.handle, p.id, coalesce(p.private, false)
  from public.carver_groups g
  join public.carver_members m on m.group_id = g.id and m.user_id <> g.created_by
  left join public.carver_groups p on p.created_by = m.user_id and p.personal
  where list = 'followers' and g.id = profile and public.carver_can_view_profile(profile)
  union all
  select p.created_by, p.name, p.handle, p.id, p.private
  from public.carver_groups g
  join public.carver_members m on m.user_id = g.created_by
  join public.carver_groups p on p.id = m.group_id and p.personal and p.id <> g.id
  where list = 'following' and g.id = profile and public.carver_can_view_profile(profile)
$$;

grant execute on function public.carver_follow(uuid, text) to authenticated;
grant execute on function public.carver_answer_follow(uuid, boolean) to authenticated;
grant execute on function public.carver_remove_follower(uuid) to authenticated;
grant execute on function public.carver_profile_counts(uuid) to authenticated;
grant execute on function public.carver_profile_people(uuid, text) to authenticated;
