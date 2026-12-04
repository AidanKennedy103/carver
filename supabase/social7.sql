-- Carver: fix hearts and comments (run after social6.sql). Safe to run again.
-- Paste this whole file into Supabase → SQL Editor → New query, then click Run.
--
-- The notification for a heart or a comment read new.body and new.kind directly, but a
-- heart has no body and a comment has no kind, so Postgres refused to save either one.
-- Reading them through to_jsonb(new) gives null for the field a row doesn't have.

create or replace function public.carver_notify_reply() returns trigger
language plpgsql security definer set search_path = public as $$
declare r jsonb := to_jsonb(new);
begin
  perform net.http_post(
    url := 'https://hfayaseunuyfxlyebwzc.supabase.co/functions/v1/carver-push',
    body := jsonb_build_object('reply', jsonb_build_object('table', tg_table_name, 'event', new.event_id, 'user', new.user_id,
      'text', r->>'body',
      'kind', r->>'kind')),
    headers := '{"Content-Type": "application/json"}'::jsonb);
  return new;
end $$;
