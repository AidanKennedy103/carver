-- Carver: let people edit their own group posts (run after social4.sql). Safe to run again.
-- Paste this whole file into Supabase → SQL Editor → New query, then click Run.
--
-- Until now a post could only be added or deleted. This lets you change your own
-- posts afterwards: a workout's name, caption, which stats show, its photo.
-- Only the post's contents (the data column) can change, and only by the person who
-- posted it: not who posted it, which group it's in, or what kind of post it is.

drop policy if exists "events: edit own" on public.carver_events;
create policy "events: edit own" on public.carver_events for update to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid() and public.carver_is_member(group_id));

-- Only the contents can be changed
revoke update on public.carver_events from authenticated;
grant update (data) on public.carver_events to authenticated;
