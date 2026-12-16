-- Web ⇄ Telegram parity, 4-answer হাজিরা and the admin message list.
-- Run after supabase_stub.sql + migrations (run_db_tests.sh does this).
\set ON_ERROR_STOP 1
set client_min_messages = warning;

insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-0000-0000-0000000000c1', 'c1@example.com', '{"full_name":"User C"}')
on conflict do nothing;
insert into public.telegram_accounts (id, telegram_user_id, chat_id, user_id, language) values
  ('00000000-0000-0000-0000-0000000000a1', 9001, 9001, '00000000-0000-0000-0000-0000000000c1', 'bn'),
  ('00000000-0000-0000-0000-0000000000a2', 9002, 9002, null, 'bn');

do $$
declare d date := (now() at time zone 'Asia/Dhaka')::date; r jsonb; n int;
begin
  -- An older answer ("prayed") stays valid next to the new ones.
  insert into public.attendance_responses (user_id, prayer_date, prayer, response, source)
    values ('00000000-0000-0000-0000-0000000000c1', d - 1, 'fajr', 'prayed', 'web');
  assert (select count(*) from public.attendance_responses where response = 'prayed' and user_id = '00000000-0000-0000-0000-0000000000c1') = 1, 'old answer kept';
  raise notice 'PASS older answers kept';

  -- জামাতে → tracker jamaat, reply on push + Telegram (once).
  r := public.attendance_record('00000000-0000-0000-0000-0000000000c1', d, 'dhuhr', 'jamaat', 'telegram', null);
  assert (r->>'tracked') = 'jamaat', 'jamaat tracked: ' || r::text;
  assert (select status from public.prayer_tracking where user_id = '00000000-0000-0000-0000-0000000000c1' and prayer_date = d and prayer = 'dhuhr') = 'jamaat', 'tracker jamaat';
  select count(*) into n from public.notification_jobs where user_id = '00000000-0000-0000-0000-0000000000c1' and kind = 'attendance_reply' and channel = 'telegram';
  assert n = 1, 'telegram reply queued once, got ' || n;
  perform public.attendance_record('00000000-0000-0000-0000-0000000000c1', d, 'dhuhr', 'jamaat', 'web', null);
  select count(*) into n from public.notification_jobs where user_id = '00000000-0000-0000-0000-0000000000c1' and kind = 'attendance_reply';
  assert n = 3, 'same answer twice → no new reply (email + push + telegram = 3), got ' || n;
  raise notice 'PASS jamaat answer, tracker, one reply per channel';

  r := public.attendance_record('00000000-0000-0000-0000-0000000000c1', d, 'asr', 'alone', 'web', null);
  assert (r->>'tracked') = 'on_time', 'alone → on time';
  r := public.attendance_record('00000000-0000-0000-0000-0000000000c1', d, 'isha', 'not_prayed', 'web', null);
  assert (r->>'tracked') = 'missed', 'not yet → missed';
  begin
    perform public.attendance_record('00000000-0000-0000-0000-0000000000c1', d, 'isha', 'maybe', 'web', null);
    assert false, 'bad answer accepted';
  exception when sqlstate '22023' then null; end;
  raise notice 'PASS একা / এখনো পড়িনি / bad answer rejected';

  -- Telegram-only chat: saved in telegram_attendance; its waiting copies stop.
  insert into public.notification_jobs (user_id, channel, kind, template_key, payload, scheduled_at, idempotency_key)
    values (null, 'telegram', 'brain_step', 'brain_step', jsonb_build_object('telegram_account_id', '00000000-0000-0000-0000-0000000000a2', 'date', d::text, 'prayer', 'maghrib'),
            now() + interval '20 minutes', 'tg:a2:test-step');
  r := public.telegram_attendance_record('00000000-0000-0000-0000-0000000000a2', d, 'maghrib', 'qada');
  assert (r->>'stopped')::int = 1, 'telegram-only stream stopped: ' || r::text;
  assert (select response from public.telegram_attendance where account_id = '00000000-0000-0000-0000-0000000000a2' and prayer_date = d and prayer = 'maghrib') = 'qada', 'tg answer saved';
  -- Linked chat goes through the website record.
  r := public.telegram_attendance_record('00000000-0000-0000-0000-0000000000a1', d, 'fajr', 'alone');
  assert (select source from public.attendance_responses where user_id = '00000000-0000-0000-0000-0000000000c1' and prayer_date = d and prayer = 'fajr') = 'telegram', 'linked → website answer';
  raise notice 'PASS Telegram buttons (linked and Telegram-only)';

  -- Admin message list seeded once, sourced nasihat available.
  assert (select count(*) from public.message_catalog where is_system) = 11, 'catalog seeded';
  assert (select repeat_count from public.message_catalog where slug = 'nasihat') >= 10, '10+ nasihat a day';
  assert (select count(*) from public.brain_messages where is_active and coalesce(source, '') <> '') >= 10, '10+ sourced texts';
  raise notice 'PASS message list and sourced nasihat';
end $$;

-- Admin report includes Telegram-only answers; non-admins cannot edit the list.
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000ff', false);
select set_config('request.jwt.claim.role', 'authenticated', false);
set role authenticated;
do $$ begin
  assert (select count(*) from public.admin_attendance_report(current_date - 3, current_date + 1) where source = 'telegram' and user_id is null) = 1, 'tg-only in report';
  update public.message_catalog set body_bn = 'নতুন লেখা' where slug = 'adhan';
  assert (select body_bn from public.message_catalog where slug = 'adhan') = 'নতুন লেখা', 'admin edits';
  raise notice 'PASS admin report + admin edit';
end $$;
reset role;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000c1', false);
set role authenticated;
do $$ declare n int; begin
  update public.message_catalog set body_bn = 'hack' where slug = 'adhan';
  get diagnostics n = row_count;
  assert n = 0, 'user cannot edit';
  assert (select count(*) from public.telegram_attendance) = 0, 'user cannot read tg answers';
  raise notice 'PASS users cannot edit the list';
end $$;
reset role;
\echo PARITY TESTS PASSED
