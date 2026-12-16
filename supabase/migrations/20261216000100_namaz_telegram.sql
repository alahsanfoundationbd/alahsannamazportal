-- =====================================================================
-- Al Ahsan Namaz — Telegram bot, account connection and Telegram login.
-- Telegram is one more channel of the existing queue (notification_jobs):
-- no new scheduler, no new engine. Additive only; nothing existing changes
-- except the channel enum (new value) and the announcement channel check.
-- =====================================================================

-- 1) Channel ---------------------------------------------------------------
-- (The new value is compared as text below, so it is safe inside one transaction.)
alter type public.notification_channel add value if not exists 'telegram';

alter table public.announcements drop constraint if exists announcements_channels_check;
alter table public.announcements add constraint announcements_channels_check
  check (cardinality(channels) between 1 and 4 and channels <@ array['in_app', 'email', 'push', 'telegram']::text[]);

-- 2) Telegram chats (one row per Telegram user) ------------------------------
-- A row exists from the first /start. user_id is set only through a verified
-- link (website session + single-use token, or Telegram login while signed in).
create table if not exists public.telegram_accounts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references auth.users(id) on delete set null,
  telegram_user_id bigint not null unique,
  chat_id bigint not null,
  username text,
  first_name text,
  last_name text,
  language text not null default 'bn' check (language in ('bn', 'en')),
  is_active boolean not null default true,            -- subscribed (false after /stop or disconnect)
  consent_at timestamptz,                             -- when the user agreed to receive messages
  blocked_at timestamptz,                             -- bot blocked / chat gone (set by the dispatcher)
  stopped_at timestamptz,
  connected_at timestamptz,                           -- linked to a website account
  district text,                                      -- chosen Bangladesh district (null = account / default location)
  fajr_enabled boolean not null default true,
  dhuhr_enabled boolean not null default true,
  asr_enabled boolean not null default true,
  maghrib_enabled boolean not null default true,
  isha_enabled boolean not null default true,
  daily_schedule_enabled boolean not null default true,
  announcements_enabled boolean not null default true,
  dua_enabled boolean not null default true,
  hadith_enabled boolean not null default false,
  system_enabled boolean not null default true,
  last_interaction_at timestamptz,
  last_success_at timestamptz,
  failure_count integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
-- One Telegram account per website account (and the unique telegram_user_id gives one website account per Telegram).
create unique index if not exists telegram_accounts_user_unique on public.telegram_accounts(user_id) where user_id is not null;
create index if not exists telegram_accounts_active_idx on public.telegram_accounts(is_active) where blocked_at is null;
create index if not exists telegram_accounts_username_idx on public.telegram_accounts(lower(username));
drop trigger if exists trg_telegram_accounts_updated on public.telegram_accounts;
create trigger trg_telegram_accounts_updated before update on public.telegram_accounts
  for each row execute function public.set_updated_at();

-- 3) Single-use connection tokens (only the SHA-256 hash is stored) ----------
create table if not exists public.telegram_connection_tokens (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  token_hash text not null unique,
  expires_at timestamptz not null,
  used_at timestamptz,
  used_by_telegram_id bigint,
  created_at timestamptz not null default now()
);
create index if not exists telegram_connection_tokens_user_idx on public.telegram_connection_tokens(user_id, created_at desc);

-- 4) Telegram login identities (OpenID Connect "sub") ------------------------
create table if not exists public.telegram_login_identities (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null unique references auth.users(id) on delete cascade,
  telegram_subject text not null unique,
  telegram_user_id bigint,
  linked_at timestamptz not null default now(),
  last_login_at timestamptz
);

-- 5) Login flow state (state, PKCE verifier, nonce) — server only ------------
create table if not exists public.telegram_login_states (
  state_hash text primary key,
  mode text not null check (mode in ('login', 'link', 'pending')),
  user_id uuid references auth.users(id) on delete cascade,
  code_verifier text,
  nonce text,
  next_path text,
  claims jsonb,
  expires_at timestamptz not null,
  used_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists telegram_login_states_created_idx on public.telegram_login_states(created_at);

-- 6) Webhook updates already handled (never process one twice) --------------
create table if not exists public.telegram_updates (
  update_id bigint primary key,
  kind text,
  telegram_user_id bigint,
  received_at timestamptz not null default now(),
  processed_at timestamptz,
  error text
);
create index if not exists telegram_updates_received_idx on public.telegram_updates(received_at);

-- 7) Bot monitoring (one row) ----------------------------------------------
create table if not exists public.telegram_bot_state (
  id integer primary key default 1 check (id = 1),
  bot_id bigint,
  bot_username text,
  bot_name text,
  webhook_url text,
  last_api_ok_at timestamptz,
  last_message_at timestamptz,
  last_webhook_at timestamptz,
  last_error text,
  last_error_at timestamptz,
  updated_at timestamptz not null default now()
);
insert into public.telegram_bot_state (id) values (1) on conflict do nothing;

-- 8) Admin settings (private; edited from the admin panel) -----------------
insert into public.platform_settings (key, value, is_public) values ('telegram', jsonb_build_object(
  'enabled', true,
  'prayers', jsonb_build_object('fajr', true, 'dhuhr', true, 'asr', true, 'maghrib', true, 'isha', true),
  'daily_schedule', jsonb_build_object('enabled', true, 'time', '04:00'),
  'islamic', jsonb_build_object('enabled', true, 'time', '08:00'),
  'languages', jsonb_build_array('bn', 'en'),
  'welcome_bn', '', 'welcome_en', '',
  'templates', '{}'::jsonb
), false) on conflict (key) do nothing;

-- 9) Row level security ------------------------------------------------------
alter table public.telegram_accounts enable row level security;
alter table public.telegram_connection_tokens enable row level security;
alter table public.telegram_login_identities enable row level security;
alter table public.telegram_login_states enable row level security;
alter table public.telegram_updates enable row level security;
alter table public.telegram_bot_state enable row level security;

drop policy if exists telegram_accounts_select on public.telegram_accounts;
create policy telegram_accounts_select on public.telegram_accounts for select to authenticated
  using (user_id = auth.uid() or public.is_admin());
drop policy if exists telegram_identities_select on public.telegram_login_identities;
create policy telegram_identities_select on public.telegram_login_identities for select to authenticated
  using (user_id = auth.uid() or public.is_admin());
drop policy if exists telegram_bot_state_select on public.telegram_bot_state;
create policy telegram_bot_state_select on public.telegram_bot_state for select to authenticated
  using (public.is_admin());
-- Tokens, login states and updates: no policies → only the service role (Edge Functions) can touch them.
-- Writes to accounts go through the functions below (only preference columns can change).
revoke all on public.telegram_connection_tokens, public.telegram_login_states, public.telegram_updates from anon, authenticated;
revoke insert, update, delete on public.telegram_accounts, public.telegram_login_identities, public.telegram_bot_state from anon, authenticated;

-- 10) User functions ---------------------------------------------------------
-- My Telegram connection (or nothing).
create or replace function public.telegram_my_account()
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare a public.telegram_accounts; i public.telegram_login_identities;
begin
  if auth.uid() is null then return null; end if;
  select * into a from public.telegram_accounts where user_id = auth.uid();
  select * into i from public.telegram_login_identities where user_id = auth.uid();
  return jsonb_build_object(
    'connected', a.id is not null,
    'account', case when a.id is null then null else jsonb_build_object(
      'id', a.id, 'username', a.username, 'first_name', a.first_name, 'language', a.language,
      'is_active', a.is_active, 'blocked', a.blocked_at is not null, 'connected_at', a.connected_at, 'district', a.district,
      'fajr_enabled', a.fajr_enabled, 'dhuhr_enabled', a.dhuhr_enabled, 'asr_enabled', a.asr_enabled,
      'maghrib_enabled', a.maghrib_enabled, 'isha_enabled', a.isha_enabled,
      'daily_schedule_enabled', a.daily_schedule_enabled, 'announcements_enabled', a.announcements_enabled,
      'dua_enabled', a.dua_enabled, 'hadith_enabled', a.hadith_enabled, 'system_enabled', a.system_enabled,
      'last_success_at', a.last_success_at) end,
    'login_linked', i.id is not null,
    'login_linked_at', i.linked_at);
end $$;

-- Change my preferences (same columns the bot's /settings changes).
create or replace function public.telegram_set_my_prefs(_prefs jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare k text; allowed text[] := array['fajr_enabled','dhuhr_enabled','asr_enabled','maghrib_enabled','isha_enabled',
  'daily_schedule_enabled','announcements_enabled','dua_enabled','hadith_enabled','system_enabled'];
begin
  if auth.uid() is null then raise exception 'not signed in'; end if;
  if not exists (select 1 from public.telegram_accounts where user_id = auth.uid()) then raise exception 'telegram not connected'; end if;
  for k in select jsonb_object_keys(coalesce(_prefs, '{}'::jsonb)) loop
    if k = any(allowed) then
      execute format('update public.telegram_accounts set %I = $1 where user_id = $2', k) using (_prefs->>k)::boolean, auth.uid();
    elsif k = 'language' then
      if (_prefs->>k) not in ('bn', 'en') then raise exception 'bad language'; end if;
      update public.telegram_accounts set language = _prefs->>k where user_id = auth.uid();
    elsif k = 'district' then
      update public.telegram_accounts set district = nullif(left(_prefs->>k, 60), '') where user_id = auth.uid();
    elsif k = 'is_active' then
      -- Turning messages back on is a fresh consent; a blocked bot stays blocked until the user presses Start.
      update public.telegram_accounts set is_active = (_prefs->>k)::boolean,
        consent_at = case when (_prefs->>k)::boolean then now() else consent_at end,
        stopped_at = case when (_prefs->>k)::boolean then null else now() end
       where user_id = auth.uid();
    else
      raise exception 'unknown preference %', k;
    end if;
  end loop;
  return public.telegram_my_account();
end $$;

-- Disconnect my Telegram (the Telegram chat stays a plain bot subscriber).
create or replace function public.telegram_unlink_me()
returns jsonb language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'not signed in'; end if;
  update public.telegram_accounts set user_id = null, connected_at = null where user_id = auth.uid();
  delete from public.telegram_login_identities where user_id = auth.uid();
  -- Waiting Telegram messages built for the account stop.
  update public.notification_jobs set status = 'cancelled', last_error = 'Telegram বিচ্ছিন্ন করা হয়েছে'
   where user_id = auth.uid() and channel::text = 'telegram' and status in ('pending', 'retry');
  return public.telegram_my_account();
end $$;

-- 11) Service functions (Edge Functions only) --------------------------------
-- Consume a connection token from /start, atomically. Returns the outcome.
create or replace function public.telegram_consume_link_token(_hash text, _tg_user bigint, _chat bigint, _username text, _first text, _last text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare t public.telegram_connection_tokens; existing public.telegram_accounts; member text;
begin
  update public.telegram_connection_tokens set used_at = now(), used_by_telegram_id = _tg_user
   where token_hash = _hash and used_at is null and expires_at > now()
   returning * into t;
  if t.id is null then
    if exists (select 1 from public.telegram_connection_tokens where token_hash = _hash and used_at is not null) then
      return jsonb_build_object('ok', false, 'reason', 'used');
    end if;
    if exists (select 1 from public.telegram_connection_tokens where token_hash = _hash) then
      return jsonb_build_object('ok', false, 'reason', 'expired');
    end if;
    return jsonb_build_object('ok', false, 'reason', 'invalid');
  end if;
  select * into existing from public.telegram_accounts where telegram_user_id = _tg_user;
  if existing.id is not null and existing.user_id is not null and existing.user_id <> t.user_id then
    return jsonb_build_object('ok', false, 'reason', 'telegram_linked_elsewhere');
  end if;
  -- The website account may have had another Telegram before: that one is released.
  update public.telegram_accounts set user_id = null, connected_at = null where user_id = t.user_id and telegram_user_id <> _tg_user;
  insert into public.telegram_accounts as a (user_id, telegram_user_id, chat_id, username, first_name, last_name, is_active, consent_at, connected_at, last_interaction_at, blocked_at, stopped_at)
  values (t.user_id, _tg_user, _chat, _username, _first, _last, true, now(), now(), now(), null, null)
  on conflict (telegram_user_id) do update set user_id = excluded.user_id, chat_id = excluded.chat_id, username = excluded.username,
    first_name = excluded.first_name, last_name = excluded.last_name, is_active = true, consent_at = coalesce(a.consent_at, now()),
    connected_at = now(), last_interaction_at = now(), blocked_at = null, stopped_at = null;
  select member_id into member from public.profiles where id = t.user_id;
  return jsonb_build_object('ok', true, 'user_id', t.user_id, 'member_id', member);
end $$;

-- 12) Admin functions ---------------------------------------------------------
create or replace function public.admin_telegram_overview()
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare since timestamptz := date_trunc('day', now() at time zone 'Asia/Dhaka') at time zone 'Asia/Dhaka';
begin
  if not public.is_admin() then raise exception 'admin only'; end if;
  return jsonb_build_object(
    'total', (select count(*) from public.telegram_accounts),
    'active', (select count(*) from public.telegram_accounts where is_active and blocked_at is null),
    'linked', (select count(*) from public.telegram_accounts where user_id is not null),
    'disconnected', (select count(*) from public.telegram_accounts where not is_active or blocked_at is not null),
    'blocked', (select count(*) from public.telegram_accounts where blocked_at is not null),
    'login_identities', (select count(*) from public.telegram_login_identities),
    'sent_today', (select count(*) from public.notification_jobs where channel::text = 'telegram' and status = 'sent' and sent_at >= since),
    'failed_today', (select count(*) from public.notification_jobs where channel::text = 'telegram' and status = 'failed' and updated_at >= since),
    'skipped_today', (select count(*) from public.notification_jobs where channel::text = 'telegram' and status = 'skipped' and updated_at >= since),
    'pending', (select count(*) from public.notification_jobs where channel::text = 'telegram' and status in ('pending', 'retry', 'processing')),
    'overdue', (select count(*) from public.notification_jobs where channel::text = 'telegram' and status = 'pending' and scheduled_at < now() - interval '2 minutes'),
    'avg_latency_seconds', (select round(avg(extract(epoch from (sent_at - scheduled_at)))::numeric, 1) from public.notification_jobs
       where channel::text = 'telegram' and status = 'sent' and sent_at >= now() - interval '24 hours'),
    'updates_24h', (select count(*) from public.telegram_updates where received_at >= now() - interval '24 hours'),
    'state', (select to_jsonb(s) from public.telegram_bot_state s where id = 1));
end $$;

create or replace function public.admin_telegram_accounts(_search text default null, _status text default 'all', _limit integer default 25, _offset integer default 0)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare q text := nullif(btrim(coalesce(_search, '')), ''); rows jsonb; total integer;
begin
  if not public.is_admin() then raise exception 'admin only'; end if;
  with base as (
    select a.*, p.member_id, p.full_name, p.email,
      (select count(*) from public.telegram_login_identities i where i.user_id = a.user_id) > 0 as login_linked
      from public.telegram_accounts a left join public.profiles p on p.id = a.user_id
     where (q is null or p.member_id ilike '%' || q || '%' or p.full_name ilike '%' || q || '%' or p.email ilike '%' || q || '%'
            or a.username ilike '%' || ltrim(q, '@') || '%' or a.first_name ilike '%' || q || '%' or a.telegram_user_id::text = q)
       and (coalesce(_status, 'all') = 'all'
            or (_status = 'active' and a.is_active and a.blocked_at is null)
            or (_status = 'linked' and a.user_id is not null)
            or (_status = 'unlinked' and a.user_id is null)
            or (_status = 'stopped' and not a.is_active)
            or (_status = 'blocked' and a.blocked_at is not null))
  )
  select count(*) into total from base;
  with base as (
    select a.*, p.member_id, p.full_name, p.email,
      exists (select 1 from public.telegram_login_identities i where i.user_id = a.user_id) as login_linked
      from public.telegram_accounts a left join public.profiles p on p.id = a.user_id
     where (q is null or p.member_id ilike '%' || q || '%' or p.full_name ilike '%' || q || '%' or p.email ilike '%' || q || '%'
            or a.username ilike '%' || ltrim(q, '@') || '%' or a.first_name ilike '%' || q || '%' or a.telegram_user_id::text = q)
       and (coalesce(_status, 'all') = 'all'
            or (_status = 'active' and a.is_active and a.blocked_at is null)
            or (_status = 'linked' and a.user_id is not null)
            or (_status = 'unlinked' and a.user_id is null)
            or (_status = 'stopped' and not a.is_active)
            or (_status = 'blocked' and a.blocked_at is not null))
     order by a.last_interaction_at desc nulls last, a.created_at desc
     limit least(greatest(coalesce(_limit, 25), 1), 100) offset greatest(coalesce(_offset, 0), 0)
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', id, 'user_id', user_id, 'member_id', member_id, 'full_name', full_name, 'email', email,
    'username', username, 'first_name', first_name, 'language', language, 'district', district,
    'is_active', is_active, 'blocked_at', blocked_at, 'stopped_at', stopped_at, 'connected_at', connected_at,
    'login_linked', login_linked, 'last_interaction_at', last_interaction_at, 'last_success_at', last_success_at,
    'failure_count', failure_count, 'created_at', created_at,
    'prefs', jsonb_build_object('fajr', fajr_enabled, 'dhuhr', dhuhr_enabled, 'asr', asr_enabled, 'maghrib', maghrib_enabled,
      'isha', isha_enabled, 'daily_schedule', daily_schedule_enabled, 'announcements', announcements_enabled,
      'dua', dua_enabled, 'hadith', hadith_enabled, 'system', system_enabled))), '[]'::jsonb) into rows from base;
  return jsonb_build_object('total', total, 'rows', rows);
end $$;

-- Disconnect a Telegram chat from its website account (and stop its messages). Audit logged.
create or replace function public.admin_telegram_disconnect(_id uuid, _stop boolean default false)
returns jsonb language plpgsql security definer set search_path = public as $$
declare a public.telegram_accounts;
begin
  if not public.is_admin() then raise exception 'admin only'; end if;
  select * into a from public.telegram_accounts where id = _id;
  if a.id is null then raise exception 'not found'; end if;
  update public.telegram_accounts set user_id = null, connected_at = null,
    is_active = case when _stop then false else is_active end, stopped_at = case when _stop then now() else stopped_at end
   where id = _id;
  if a.user_id is not null then delete from public.telegram_login_identities where user_id = a.user_id; end if;
  update public.notification_jobs set status = 'cancelled', last_error = 'অ্যাডমিন Telegram বিচ্ছিন্ন করেছেন'
   where channel::text = 'telegram' and status in ('pending', 'retry') and payload->>'telegram_account_id' = _id::text;
  perform public.log_admin_action('telegram_disconnect', 'telegram_accounts', _id::text,
    jsonb_build_object('user_id', a.user_id, 'telegram_username', a.username, 'stopped', _stop));
  return jsonb_build_object('ok', true);
end $$;

revoke all on function public.telegram_consume_link_token(text, bigint, bigint, text, text, text) from public, anon, authenticated;
grant execute on function public.telegram_consume_link_token(text, bigint, bigint, text, text, text) to service_role;
revoke all on function public.telegram_my_account(), public.telegram_set_my_prefs(jsonb), public.telegram_unlink_me(),
  public.admin_telegram_overview(), public.admin_telegram_accounts(text, text, integer, integer), public.admin_telegram_disconnect(uuid, boolean) from public, anon;
grant execute on function public.telegram_my_account(), public.telegram_set_my_prefs(jsonb), public.telegram_unlink_me(),
  public.admin_telegram_overview(), public.admin_telegram_accounts(text, text, integer, integer), public.admin_telegram_disconnect(uuid, boolean) to authenticated;
