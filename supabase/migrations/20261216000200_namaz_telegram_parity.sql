-- =====================================================================
-- Al Ahsan Namaz — web ⇄ Telegram parity, admin message list, 4-answer হাজিরা
--  1. attendance answers: জামাতে / একা / এখনো পড়িনি / কাযা (+ older "prayed"), source telegram
--  2. telegram_attendance  : answers of Telegram chats without a website account
--  3. message_catalog      : every brain message text, editable by the super admin
--  4. attendance_record    : 4 answers, tracker mapping, reply also on Telegram
--  5. telegram_attendance_record : the bot's buttons
--  6. brain_stop_on_mark   : new answers + own messages stop the stream
--  7. admin_attendance_report : includes Telegram-only answers
--  8. sourced library texts for the daily nasihat (only texts with a known source)
-- Nothing is dropped or overwritten: old answers, jobs, settings and texts stay.
-- Re-runnable.
-- =====================================================================

-- ---------- 1. answers ----------
do $$
declare c record;
begin
  for c in select conname from pg_constraint
            where conrelid = 'public.attendance_responses'::regclass and contype = 'c'
              and (pg_get_constraintdef(oid) ilike '%response%' or pg_get_constraintdef(oid) ilike '%source%')
  loop
    execute format('alter table public.attendance_responses drop constraint %I', c.conname);
  end loop;
end $$;
alter table public.attendance_responses add constraint attendance_responses_response_check
  check (response in ('jamaat', 'alone', 'prayed', 'not_prayed', 'qada'));
alter table public.attendance_responses add constraint attendance_responses_source_check
  check (source in ('push', 'email', 'web', 'popup', 'telegram'));

-- ---------- 2. Telegram-only answers ----------
create table if not exists public.telegram_attendance (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references public.telegram_accounts(id) on delete cascade,
  prayer_date date not null,
  prayer text not null check (prayer in ('fajr', 'dhuhr', 'asr', 'maghrib', 'isha', 'jumuah')),
  response text not null check (response in ('jamaat', 'alone', 'prayed', 'not_prayed', 'qada')),
  responded_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (account_id, prayer_date, prayer)
);
create index if not exists idx_telegram_attendance_date on public.telegram_attendance (prayer_date desc);
alter table public.telegram_attendance enable row level security;
revoke all on public.telegram_attendance from anon, authenticated;
grant select on public.telegram_attendance to authenticated;
grant all on public.telegram_attendance to service_role;
drop policy if exists tg_att_admin_read on public.telegram_attendance;
create policy tg_att_admin_read on public.telegram_attendance for select to authenticated using (public.is_super_admin());

-- ---------- 3. the admin's message list ----------
create table if not exists public.message_catalog (
  id uuid primary key default gen_random_uuid(),
  slug text,                                  -- built-in rows: the stage they replace
  kind text not null check (kind in ('stage', 'ask', 'last_call', 'missed', 'nasihat', 'custom')),
  stage text,
  prayer text check (prayer is null or prayer in ('fajr', 'dhuhr', 'asr', 'maghrib', 'isha')),
  label text,
  title_bn text not null default '' check (char_length(title_bn) <= 200),
  body_bn text not null default '' check (char_length(body_bn) <= 1500),
  title_en text check (title_en is null or char_length(title_en) <= 200),
  body_en text check (body_en is null or char_length(body_en) <= 1500),
  anchor text not null default 'waqt' check (anchor in ('waqt', 'adhan', 'jamaat', 'waqt_end', 'fixed')),
  offset_minutes integer not null default 0 check (offset_minutes between -240 and 600),
  fixed_time text check (fixed_time is null or fixed_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  repeat_count integer not null default 1 check (repeat_count between 1 and 12),
  repeat_interval_minutes integer not null default 10 check (repeat_interval_minutes between 1 and 240),
  is_active boolean not null default true,
  is_system boolean not null default false,
  sort integer not null default 100,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists uq_message_catalog_slug on public.message_catalog (slug) where slug is not null;
alter table public.message_catalog enable row level security;
revoke all on public.message_catalog from anon;
grant select, insert, update, delete on public.message_catalog to authenticated;
grant all on public.message_catalog to service_role;
drop policy if exists mc_admin on public.message_catalog;
create policy mc_admin on public.message_catalog for all to authenticated
  using (public.is_super_admin()) with check (public.is_super_admin());

-- The texts the brain sends today, word for word, so editing starts from what users already get.
insert into public.message_catalog (slug, kind, stage, label, title_bn, body_bn, title_en, body_en, is_system, sort) values
  ('approach', 'stage', 'approach', 'ওয়াক্তের আগে', '{ওয়াক্ত}-এর সময় ঘনিয়ে আসছে', 'আর {মিনিট} মিনিট পর {ওয়াক্ত}-এর ওয়াক্ত শুরু। এখনই অজু করে প্রস্তুত হয়ে নিন।', '{waqt} is near', '{waqt} begins in {minutes} minutes. Make wudu and get ready now.', true, 10),
  ('start', 'stage', 'start', 'ওয়াক্ত শুরু', '{ওয়াক্ত}-এর ওয়াক্ত শুরু হয়েছে', 'প্রস্তুতি নিন।{jamaat_line}', '{waqt} has begun', 'Get ready.{jamaat_line}', true, 20),
  ('prepare', 'stage', 'prepare', 'প্রস্তুতি', '{ওয়াক্ত}-এর প্রস্তুতি', 'জামাতের আর {মিনিট} মিনিট বাকি। কাজ গুছিয়ে অজু করে নিন।', 'Prepare for {waqt}', '{minutes} minutes to the jamaat. Wrap up and make wudu.', true, 30),
  ('adhan', 'stage', 'adhan', 'আজান', '{ওয়াক্ত}-এর আজান', 'হাইয়া আলাস সালাহ, নামাজের দিকে আসুন।{jamaat_line}', 'Adhan for {waqt}', 'Hayya ʿalas-salah, come to prayer.{jamaat_line}', true, 40),
  ('remind', 'stage', 'remind', 'রিমাইন্ডার', '{ওয়াক্ত}: জামাতের আর {মিনিট} মিনিট', 'সময় নষ্ট না করে মসজিদের দিকে রওনা দিন।', '{waqt}: {minutes} minutes to the jamaat', 'Head to the mosque without delay.', true, 50),
  ('urgent', 'stage', 'urgent', 'শেষ মুহূর্ত', '{ওয়াক্ত}-এর জামাত শীঘ্রই', 'আর মাত্র {মিনিট} মিনিট। এখনই রওনা দিন, জামাত যেন না ছোটে।', '{waqt} jamaat soon', 'Only {minutes} minutes left. Leave now so you do not miss the jamaat.', true, 60),
  ('jamaat', 'stage', 'jamaat', 'জামাত', '{ওয়াক্ত}-এর জামাত শুরু হচ্ছে', 'জামাত এখন শুরু হচ্ছে{place_line}। আল্লাহ কবুল করুন।', '{waqt} jamaat is starting', 'The jamaat is starting now{place_line}. May Allah accept it.', true, 70),
  ('ask', 'ask', 'ask', 'হাজিরা প্রশ্ন', 'নামাজ আদায় করেছেন কি?', 'আজকের {ওয়াক্ত}-এর হাজিরা দিন। এক ট্যাপেই উত্তর দেওয়া যায়।', 'Did you pray?', 'Mark today''s {waqt}. One tap is enough.', true, 80),
  ('last_call', 'last_call', 'last_call', 'ওয়াক্ত শেষের আগে', '{ওয়াক্ত}-এর ওয়াক্ত শেষ হয়ে আসছে', 'আর প্রায় {মিনিট} মিনিট বাকি। এখনো না পড়ে থাকলে এখনই আদায় করে নিন।', '{waqt} is ending soon', 'About {minutes} minutes left. If you have not prayed yet, pray now.', true, 90),
  ('missed', 'missed', 'missed', 'ছুটে গেলে', '{ওয়াক্ত} হয়তো ছুটে গেছে', 'চিন্তা করবেন না, এখনই কাজা আদায় করে নিন। পরের ওয়াক্তে আবার নতুন করে শুরু করি, ইনশাআল্লাহ।', '{waqt} may have been missed', 'Do not worry, make it up (qada) now. We begin again at the next prayer, in sha Allah.', true, 100)
on conflict (slug) where slug is not null do nothing;
-- Daily nasihat: 10 a day, from 06:00, every 90 minutes; texts come from the sourced library.
insert into public.message_catalog (slug, kind, stage, label, title_bn, body_bn, title_en, body_en, anchor, fixed_time, repeat_count, repeat_interval_minutes, is_system, sort) values
  ('nasihat', 'nasihat', 'nasihat', 'দৈনিক নসিহত (সূত্রসহ, লাইব্রেরি থেকে)', 'আজকের নসিহত ({step}/{total})', '', 'Today''s reminder ({step}/{total})', '', 'fixed', '06:00', 10, 90, true, 110)
on conflict (slug) where slug is not null do nothing;

-- ---------- 4. save an answer ----------
create or replace function public.attendance_record(_user uuid, _date date, _prayer text, _response text,
  _source text default 'web', _schedule uuid default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  _prev text;
  _track_prayer public.prayer_name;
  _status text;
  _cur text;
  _replies jsonb;
  _cfg jsonb;
  _key text;
  _lang text;
  _ch text;
  _tg uuid;
  _queued int := 0;
  _stopped int := 0;
begin
  if _user is null then raise exception 'not signed in' using errcode = '42501'; end if;
  if _prayer not in ('fajr', 'dhuhr', 'asr', 'maghrib', 'isha', 'jumuah') then raise exception 'bad prayer' using errcode = '22023'; end if;
  if _response not in ('jamaat', 'alone', 'prayed', 'not_prayed', 'qada') then raise exception 'bad response' using errcode = '22023'; end if;
  if _date is null or _date > (now() at time zone 'Asia/Dhaka')::date + 1 or _date < (now() at time zone 'Asia/Dhaka')::date - 7 then
    raise exception 'date out of range' using errcode = '22023';
  end if;
  if _source not in ('push', 'email', 'web', 'popup', 'telegram') then _source := 'web'; end if;

  select response into _prev from public.attendance_responses where user_id = _user and prayer_date = _date and prayer = _prayer;
  insert into public.attendance_responses (user_id, prayer_date, prayer, response, source, schedule_id, responded_at, updated_at)
  values (_user, _date, _prayer, _response, _source, (select id from public.attendance_schedules where id = _schedule), now(), now())
  on conflict (user_id, prayer_date, prayer) do update
    set response = excluded.response, source = excluded.source,
        schedule_id = coalesce(excluded.schedule_id, public.attendance_responses.schedule_id), updated_at = now();

  -- Tracker: জামাতে → jamaat, একা → on time (late stays), পড়েছি → on time (a jamaat mark stays),
  -- এখনো পড়িনি → missed, কাযা → qada. Jumu'ah is the Dhuhr slot.
  _track_prayer := (case when _prayer = 'jumuah' then 'dhuhr' else _prayer end)::public.prayer_name;
  select status into _cur from public.prayer_tracking where user_id = _user and prayer_date = _date and prayer = _track_prayer;
  _status := case _response
    when 'jamaat' then 'jamaat'
    when 'alone' then (case when _cur = 'late' then 'late' else 'on_time' end)
    when 'prayed' then (case when _cur in ('jamaat', 'on_time', 'late') then _cur else 'on_time' end)
    when 'qada' then 'qada' else 'missed' end;
  insert into public.prayer_tracking (user_id, prayer_date, prayer, status)
  values (_user, _date, _track_prayer, _status)
  on conflict (user_id, prayer_date, prayer) do update set status = excluded.status, updated_at = now();

  -- Answered: the remaining attendance messages of this prayer and day stop (web and Telegram).
  with s as (
    update public.notification_jobs set status = 'cancelled', locked_at = null, last_error = 'ব্যবহারকারী হাজিরা দিয়েছেন'
     where user_id = _user and status in ('pending', 'retry') and kind = 'attendance'
       and payload->>'date' = _date::text and payload->>'prayer' = _prayer
    returning 1)
  select count(*) into _stopped from s;

  -- Reply (শুকরিয়া / নসিহত) once per answer; জামাতে and একা use the "prayed" reply.
  if _prev is distinct from _response then
    _key := case when _response in ('jamaat', 'alone', 'prayed') then 'prayed' when _response = 'qada' then 'qada' else 'not_prayed' end;
    select value into _replies from public.platform_settings where key = 'attendance_replies';
    _cfg := coalesce(_replies -> _key, '{}'::jsonb);
    select coalesce(language, 'bn') into _lang from public.notification_preferences where user_id = _user;
    select id into _tg from public.telegram_accounts where user_id = _user and is_active and blocked_at is null limit 1;
    if coalesce((_cfg->>'enabled')::boolean, true) then
      for _ch in select jsonb_array_elements_text(coalesce(_cfg->'channels', '["email","push"]'::jsonb)) loop
        if _ch not in ('email', 'push') then continue; end if;
        insert into public.notification_jobs (user_id, channel, kind, template_key, payload, scheduled_at, idempotency_key, max_attempts)
        values (_user, _ch::public.notification_channel, 'attendance_reply', 'attendance_reply',
          jsonb_build_object('response', _response, 'prayer', _prayer, 'date', _date::text, 'language', coalesce(_lang, 'bn'),
            'source', _source, 'timezone', 'Asia/Dhaka', 'tag', 'att-reply:' || _date::text || ':' || _prayer),
          now(), _user::text || ':' || _ch || ':attreply:' || _date::text || ':' || _prayer || ':' || _response, 4)
        on conflict (idempotency_key) do nothing;
        if found then _queued := _queued + 1; end if;
        -- The same reply on Telegram, wherever the push reply goes.
        if _ch = 'push' and _tg is not null then
          insert into public.notification_jobs (user_id, channel, kind, template_key, payload, scheduled_at, idempotency_key, max_attempts)
          values (_user, 'telegram'::public.notification_channel, 'attendance_reply', 'attendance_reply',
            jsonb_build_object('response', _response, 'prayer', _prayer, 'date', _date::text, 'language', coalesce(_lang, 'bn'),
              'source', _source, 'timezone', 'Asia/Dhaka', 'telegram_account_id', _tg),
            now(), _user::text || ':telegram:attreply:' || _date::text || ':' || _prayer || ':' || _response, 4)
          on conflict (idempotency_key) do nothing;
          if found then _queued := _queued + 1; end if;
        end if;
      end loop;
    end if;
  end if;
  return jsonb_build_object('ok', true, 'response', _response, 'tracked', _status, 'replies_queued', _queued, 'stopped', _stopped, 'changed', _prev is distinct from _response);
end $$;
revoke all on function public.attendance_record(uuid, date, text, text, text, uuid) from public, anon, authenticated;
grant execute on function public.attendance_record(uuid, date, text, text, text, uuid) to service_role;

-- ---------- 5. the bot's answer buttons ----------
create or replace function public.telegram_attendance_record(_account uuid, _date date, _prayer text, _response text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare _acc record; _prev text; _replies jsonb; _cfg jsonb; _key text; _stopped int := 0;
begin
  select * into _acc from public.telegram_accounts where id = _account;
  if not found then raise exception 'no telegram account' using errcode = '22023'; end if;
  if _acc.user_id is not null then
    return public.attendance_record(_acc.user_id, _date, _prayer, _response, 'telegram', null);
  end if;
  if _prayer not in ('fajr', 'dhuhr', 'asr', 'maghrib', 'isha', 'jumuah') then raise exception 'bad prayer' using errcode = '22023'; end if;
  if _response not in ('jamaat', 'alone', 'prayed', 'not_prayed', 'qada') then raise exception 'bad response' using errcode = '22023'; end if;
  if _date is null or _date > (now() at time zone 'Asia/Dhaka')::date + 1 or _date < (now() at time zone 'Asia/Dhaka')::date - 7 then
    raise exception 'date out of range' using errcode = '22023';
  end if;
  select response into _prev from public.telegram_attendance where account_id = _account and prayer_date = _date and prayer = _prayer;
  insert into public.telegram_attendance (account_id, prayer_date, prayer, response)
  values (_account, _date, _prayer, _response)
  on conflict (account_id, prayer_date, prayer) do update set response = excluded.response, updated_at = now();
  -- Same stop rules as the website: any answer stops the question; prayed / qada stop the stream.
  with s as (
    update public.notification_jobs set status = 'cancelled', locked_at = null, last_error = 'ব্যবহারকারী হাজিরা দিয়েছেন'
     where user_id is null and channel::text = 'telegram' and status in ('pending', 'retry')
       and payload->>'telegram_account_id' = _account::text and payload->>'date' = _date::text
       and payload->>'prayer' = (case when _prayer = 'jumuah' then 'dhuhr' else _prayer end)
       and (kind in ('brain_ask', 'attendance')
            or (_response <> 'not_prayed' and kind in ('brain_step', 'brain_last_call', 'brain_missed', 'brain_custom')))
    returning 1)
  select count(*) into _stopped from s;
  if _prev is distinct from _response then
    _key := case when _response in ('jamaat', 'alone', 'prayed') then 'prayed' when _response = 'qada' then 'qada' else 'not_prayed' end;
    select value into _replies from public.platform_settings where key = 'attendance_replies';
    _cfg := coalesce(_replies -> _key, '{}'::jsonb);
    if coalesce((_cfg->>'enabled')::boolean, true) then
      insert into public.notification_jobs (user_id, channel, kind, template_key, payload, scheduled_at, idempotency_key, max_attempts)
      values (null, 'telegram'::public.notification_channel, 'attendance_reply', 'attendance_reply',
        jsonb_build_object('response', _response, 'prayer', _prayer, 'date', _date::text, 'language', _acc.language,
          'source', 'telegram', 'timezone', 'Asia/Dhaka', 'telegram_account_id', _account),
        now(), 'tg:' || _account::text || ':attreply:' || _date::text || ':' || _prayer || ':' || _response, 4)
      on conflict (idempotency_key) do nothing;
    end if;
  end if;
  return jsonb_build_object('ok', true, 'response', _response, 'stopped', _stopped, 'changed', _prev is distinct from _response);
end $$;
revoke all on function public.telegram_attendance_record(uuid, date, text, text) from public, anon, authenticated;
grant execute on function public.telegram_attendance_record(uuid, date, text, text) to service_role;

-- ---------- 6. a prayed mark or an answer stops that prayer's brain messages ----------
create or replace function public.brain_stop_on_mark()
returns trigger language plpgsql security definer set search_path = public as $$
declare _prayer text; _date text; _done boolean; _answered boolean;
begin
  if tg_table_name = 'prayer_tracking' then
    _prayer := new.prayer::text; _date := new.prayer_date::text;
    _done := new.status in ('on_time', 'late', 'jamaat', 'qada'); _answered := _done;
  else
    _prayer := case when new.prayer = 'jumuah' then 'dhuhr' else new.prayer end; _date := new.prayer_date::text;
    _done := new.response in ('jamaat', 'alone', 'prayed', 'qada'); _answered := true;
  end if;
  if _done then
    update public.notification_jobs set status = 'cancelled', locked_at = null, last_error = 'নামাজ আদায় হয়েছে বলে চিহ্নিত'
     where user_id = new.user_id and status in ('pending', 'retry') and kind in ('brain_step', 'brain_ask', 'brain_last_call', 'brain_missed', 'brain_custom')
       and payload->>'date' = _date and payload->>'prayer' = _prayer;
  elsif _answered then
    update public.notification_jobs set status = 'cancelled', locked_at = null, last_error = 'ব্যবহারকারী হাজিরা দিয়েছেন'
     where user_id = new.user_id and status in ('pending', 'retry') and kind = 'brain_ask'
       and payload->>'date' = _date and payload->>'prayer' = _prayer;
  end if;
  return new;
end $$;
revoke all on function public.brain_stop_on_mark() from public;

-- ---------- 7. admin report: website and Telegram-only answers ----------
create or replace function public.admin_attendance_report(_from date, _to date)
returns table (prayer_date date, prayer text, response text, source text, responded_at timestamptz, user_id uuid, full_name text, email text)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_super_admin(auth.uid()) then raise exception 'only the super admin' using errcode = '42501'; end if;
  return query
    select * from (
      select r.prayer_date, r.prayer, r.response, r.source, r.updated_at, r.user_id, p.full_name, p.email
        from public.attendance_responses r left join public.profiles p on p.id = r.user_id
       where r.prayer_date between _from and _to
      union all
      select t.prayer_date, t.prayer, t.response, 'telegram'::text, t.updated_at, null::uuid,
             coalesce(nullif(trim(coalesce(a.first_name, '') || ' ' || coalesce(a.last_name, '')), ''), '@' || a.username, 'Telegram'), null::text
        from public.telegram_attendance t join public.telegram_accounts a on a.id = t.account_id
       where t.prayer_date between _from and _to
    ) x
    order by 1 desc, 5 desc
    limit 5000;
end $$;
revoke all on function public.admin_attendance_report(date, date) from public, anon;
grant execute on function public.admin_attendance_report(date, date) to authenticated;

-- ---------- 8. sourced texts for the daily nasihat (well-known, with references) ----------
insert into public.brain_messages (code, kind, stage, prayer, body_bn, body_en, source) values
  ('n-bukhari-574', 'hadith', 'any', null, 'যে ব্যক্তি দুই শীতল সময়ের নামাজ (ফজর ও আসর) আদায় করে, সে জান্নাতে প্রবেশ করবে।', 'Whoever prays the two cool prayers (Fajr and Asr) will enter Paradise.', 'সহিহ বুখারি ৫৭৪'),
  ('n-bukhari-645', 'hadith', 'any', null, 'জামাতের নামাজ একা নামাজের চেয়ে সাতাশ গুণ বেশি মর্যাদাপূর্ণ।', 'Prayer in congregation is twenty-seven times better than prayer alone.', 'সহিহ বুখারি ৬৪৫, সহিহ মুসলিম ৬৫০'),
  ('n-muslim-223', 'hadith', 'any', null, 'পবিত্রতা ঈমানের অর্ধেক।', 'Purity is half of faith.', 'সহিহ মুসলিম ২২৩'),
  ('n-bukhari-527', 'hadith', 'any', null, 'আল্লাহর কাছে সবচেয়ে প্রিয় আমল হলো সময়মতো নামাজ আদায় করা।', 'The deed most beloved to Allah is prayer at its proper time.', 'সহিহ বুখারি ৫২৭, সহিহ মুসলিম ৮৫'),
  ('n-tirmidhi-413', 'hadith', 'any', null, 'কিয়ামতের দিন বান্দার আমলের মধ্যে সর্বপ্রথম নামাজের হিসাব নেওয়া হবে।', 'The first deed a servant will be asked about on the Day of Judgement is the prayer.', 'জামে তিরমিজি ৪১৩, সুনান নাসায়ি ৪৬৫'),
  ('n-muslim-656', 'hadith', 'any', null, 'যে ব্যক্তি এশা জামাতে পড়ল, সে যেন অর্ধরাত নামাজ পড়ল; আর যে ফজরও জামাতে পড়ল, সে যেন সারারাত নামাজ পড়ল।', 'Whoever prays Isha in congregation, it is as if he prayed half the night; and whoever prays Fajr in congregation, it is as if he prayed the whole night.', 'সহিহ মুসলিম ৬৫৬'),
  ('n-muslim-482', 'hadith', 'any', null, 'বান্দা সিজদারত অবস্থায় তার রবের সবচেয়ে নিকটবর্তী হয়, তাই সিজদায় বেশি বেশি দোয়া করো।', 'A servant is nearest to his Lord while in prostration, so make much supplication then.', 'সহিহ মুসলিম ৪৮২'),
  ('n-ankabut-45', 'ayah', 'any', null, 'নিশ্চয়ই নামাজ অশ্লীল ও মন্দ কাজ থেকে বিরত রাখে।', 'Indeed, prayer prohibits immorality and wrongdoing.', 'সূরা আল-আনকাবুত ২৯:৪৫'),
  ('n-baqara-45', 'ayah', 'any', null, 'তোমরা ধৈর্য ও নামাজের মাধ্যমে সাহায্য প্রার্থনা করো।', 'Seek help through patience and prayer.', 'সূরা আল-বাকারা ২:৪৫'),
  ('n-taha-14', 'ayah', 'any', null, 'আমার স্মরণের জন্য নামাজ কায়েম করো।', 'Establish prayer for My remembrance.', 'সূরা ত্বা-হা ২০:১৪'),
  ('n-muminun-1-2', 'ayah', 'any', null, 'অবশ্যই মুমিনরা সফল হয়েছে, যারা নিজেদের নামাজে বিনয়ী।', 'Successful indeed are the believers, who are humble in their prayers.', 'সূরা আল-মুমিনুন ২৩:১-২'),
  ('n-tirmidhi-2621', 'hadith', 'any', null, 'আমাদের ও তাদের মধ্যে অঙ্গীকার হলো নামাজ; যে তা ছেড়ে দিল, সে কুফরি করল।', 'The covenant between us and them is the prayer; whoever abandons it has disbelieved.', 'জামে তিরমিজি ২৬২১')
on conflict (code) do nothing;
