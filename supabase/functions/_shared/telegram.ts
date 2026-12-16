// Telegram I/O for the Namaz Portal: Bot API calls, planning into the shared
// queue (called by the existing scheduler), delivery (called by the existing
// dispatcher) and the webhook's command handling. Pure logic lives in telegramCore.js.
import * as adhan from "npm:adhan@4.4.3";
import type { SupabaseClient } from "npm:@supabase/supabase-js@2.49.4";
import { computeDay, zonedDateString, addDays } from "./prayerCore.js";
import { jamaatTimesForDay, mosqueForDate, pickMosque } from "./jamaatCore.js";
import { backoffMinutes } from "./notifyCore.js";
import { enqueue, healthLog, loadCatalog, platformSettings } from "./server.ts";
import { BRAIN_PRAYERS, learnProfile, modeSkipReason, normalizeBrain, periodSummary, planBrainJobsForUser, renderBrainMessage, renderReportMessage, streaks } from "./brainCore.js";
import { renderAttendanceMessage, renderAttendanceReply } from "./attendanceCore.js";
import {
  ATT_BUTTON, MIRROR_KINDS, mirrorToTelegram, renderMirrored,
  BOT_COMMANDS, PREF_FIELDS, aboutText, classifyTelegramError, districtLabel, districtsKeyboard, divisionsKeyboard, esc, helpText, lang2,
  locationKeyOf, parseCallback, parseCommand, parseLinkPayload, pickIslamic, planTelegramAnnouncementJobs, planTelegramJobsForAccount,
  renderAnnouncement, renderFajr, renderIslamic, renderPrayerMessage, renderSchedule, replyKeyboard, resolveLocation, settingsKeyboard,
  settingsText, sha256Hex, telegramSkipReason, welcomeText,
} from "./telegramCore.js";

type Db = SupabaseClient;
type Row = Record<string, any>;

export const telegramConfigured = () => Boolean(Deno.env.get("TELEGRAM_BOT_TOKEN"));
const siteBase = () => (Deno.env.get("SITE_URL") || "").replace(/\/$/, "");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export type TgResult = { ok: boolean; status: number; result?: any; description?: string; retryAfter?: number | null };

/** One Bot API call. The token never leaves the server and is never logged. */
export async function tgApi(method: string, body: Row = {}, timeoutMs = 10000): Promise<TgResult> {
  const token = Deno.env.get("TELEGRAM_BOT_TOKEN") || "";
  if (!token) return { ok: false, status: 0, description: "TELEGRAM_BOT_TOKEN is not set" };
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal: ctrl.signal,
    });
    const data = await res.json().catch(() => ({}));
    return { ok: Boolean(data?.ok), status: res.status, result: data?.result, description: data?.description, retryAfter: data?.parameters?.retry_after ?? null };
  } catch (e) {
    return { ok: false, status: 0, description: `network: ${String((e as Error)?.message || e).slice(0, 200)}` };
  } finally { clearTimeout(timer); }
}

export async function telegramSettings(db: Db) {
  const s = await platformSettings(db);
  return { all: s, tg: (s.telegram || {}) as Row };
}

export async function touchState(db: Db, patch: Row) {
  await db.from("telegram_bot_state").upsert({ id: 1, ...patch, updated_at: new Date().toISOString() }, { onConflict: "id" });
}

// ---------------------------------------------------------------- per-chat context (location, times, jamaat)
/** Everything needed to compute a chat's day with the portal's own engine. */
export async function loadContexts(db: Db, accounts: Row[], all: Row) {
  const userIds = [...new Set(accounts.map((a) => a.user_id).filter(Boolean))];
  const today = zonedDateString(new Date(), "Asia/Dhaka");
  const [{ data: locs }, { data: calc }, { data: jprefs }, { data: mosques }, { data: overrides }, { data: calendar }] = await Promise.all([
    userIds.length ? db.from("user_locations").select("*").in("user_id", userIds).eq("is_default", true) : Promise.resolve({ data: [] }),
    userIds.length ? db.from("prayer_settings").select("*").in("user_id", userIds) : Promise.resolve({ data: [] }),
    userIds.length ? db.from("jamaat_preferences").select("user_id,enabled,mosque_id,custom_times,own_mosque_name").in("user_id", userIds) : Promise.resolve({ data: [] }),
    db.from("mosques").select("id,name,jamaat_times,adhan_times,is_default").eq("is_active", true),
    db.from("prayer_time_overrides").select("*").eq("is_active", true),
    db.from("mosque_jamaat_calendar").select("mosque_id,jamaat_date,jamaat_times,adhan_times,note").gte("jamaat_date", addDays(today, -1)).lte("jamaat_date", addDays(today, 2)),
  ]);
  const defaultLoc = all.default_location || null;
  const defaultCalc = all.default_calculation || {};
  return (a: Row) => {
    const userLoc = a.user_id ? (locs || []).find((l: Row) => l.user_id === a.user_id) || null : null;
    const location = resolveLocation({ account: a, userLocation: userLoc, defaultLocation: defaultLoc });
    const cs = { ...defaultCalc, ...((a.user_id && (calc || []).find((c: Row) => c.user_id === a.user_id)) || {}) };
    const tz = cs.timezone_override || location.timezone || "Asia/Dhaka";
    const jp = a.user_id ? (jprefs || []).find((j: Row) => j.user_id === a.user_id) || null : null;
    // Jamaat only for website members (their mosque, or the admin's default mosque, like on the website).
    const mosque = a.user_id && !(jp && jp.enabled === false) ? pickMosque(jp, mosques || []) : null;
    const lk = locationKeyOf(location);
    const dayFor = (date: string) => {
      const times = computeDay(adhan, { latitude: location.latitude, longitude: location.longitude, date, settings: cs, overrides: overrides || [], timeZone: tz, locationKey: lk });
      const [y, m, d] = date.split("-").map(Number);
      const weekday = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
      const dayMosque = mosqueForDate(mosque, calendar || [], date);
      const jamaat = dayMosque ? jamaatTimesForDay({ times, date, timeZone: tz, weekday, custom: jp?.custom_times || {}, mosque: dayMosque }) : {};
      return { times, jamaat, weekday };
    };
    return { location, tz, dayFor, mosqueName: mosque?.name || "", hijriOffset: Number(cs.hijri_offset_days) || 0, cs, mosque: a.user_id ? mosque : pickMosque(null, mosques || []), overrides: overrides || [], calendar: calendar || [], jp };
  };
}

async function activeAccounts(db: Db) {
  const out: Row[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await db.from("telegram_accounts").select("*").eq("is_active", true).is("blocked_at", null).order("id").range(from, from + 999);
    if (error) throw error;
    out.push(...(data || []));
    if (!data || data.length < 1000) break;
  }
  return out;
}

// ---------------------------------------------------------------- planning (from the existing scheduler)
/**
 * First run after the bot token is added (or after the project URL changes): read the bot
 * and register the webhook + commands automatically, so no manual step is needed.
 */
export async function ensureBotSetup(db: Db) {
  if (!telegramConfigured() || (Deno.env.get("TELEGRAM_WEBHOOK_SECRET") || "").length < 24) return null;
  const expected = `${(Deno.env.get("SUPABASE_URL") || "").replace(/\/$/, "")}/functions/v1/telegram-webhook`;
  const { data: st } = await db.from("telegram_bot_state").select("bot_username,webhook_url,last_error_at").eq("id", 1).maybeSingle();
  if (st?.bot_username && st?.webhook_url === expected) return null;
  // After a failure wait 30 minutes before trying again (the scheduler runs every 10).
  if (st?.last_error_at && Date.now() - new Date(st.last_error_at).getTime() < 30 * 60000 && !st?.bot_username) return null;
  const me = await botIdentity(db);
  if (!me.ok) { await healthLog(db, "telegram", "error", `Telegram bot token is not working: ${me.error}`); return me; }
  const r = await registerWebhook(db);
  await healthLog(db, "telegram", r.ok ? "ok" : "error", r.ok ? `Telegram bot @${me.username} ready, webhook registered` : `Telegram webhook failed: ${r.error}`);
  if (!r.ok) await touchState(db, { last_error: `setWebhook: ${r.error}`, last_error_at: new Date().toISOString() });
  return r;
}

/**
 * Telegram planning. With the central brain on, every chat gets the website's
 * stream: linked chats are mirrored by the scheduler while it plans the user
 * (`mirrored` = those chat ids); chats without a website stream (not linked, or a
 * linked user with no web channel) get the same plan made here. Old single
 * "waqt started" messages are then not planned (and waiting ones stop).
 */
export async function planTelegramJobs(db: Db, { now = new Date(), lookaheadHours = 6, mirrored = new Set<string>() as Set<string> } = {}) {
  try { await ensureBotSetup(db); } catch (e) { console.warn("telegram setup", String((e as Error)?.message || e)); }
  const { all, tg } = await telegramSettings(db);
  if (tg.enabled === false || all.notifications_global?.paused) return { planned: 0, inserted: 0 };
  const accounts = await activeAccounts(db);
  if (!accounts.length) return { planned: 0, inserted: 0 };
  const brain = normalizeBrain(all.brain);
  const ctxFor = await loadContexts(db, accounts, all);
  const rows: Row[] = [];
  let library: Row[] = [], catalog: Row[] = [], states: Row[] = [], tracking: Row[] = [], tgAnswers: Row[] = [];
  const own = accounts.filter((a) => !mirrored.has(a.id));
  if (brain.enabled) {
    // Waiting old-style prayer messages stop: the stream replaces them (no doubles).
    await db.from("notification_jobs").update({ status: "cancelled", locked_at: null, last_error: "মূল মস্তিষ্ক চালু: Telegram এখন ওয়েবসাইটের মতো একই বার্তা পায়" })
      .in("status", ["pending", "retry"]).eq("kind", "telegram_prayer");
    if (own.length) {
      const linked = own.map((a) => a.user_id).filter(Boolean);
      const since = new Date(now.getTime() - 31 * 86400000).toISOString().slice(0, 10);
      const [lib, cat, st, tr, ta] = await Promise.all([
        db.from("brain_messages").select("id,kind,stage,prayer,is_active,source,body_bn").eq("is_active", true),
        loadCatalog(db),
        linked.length ? db.from("user_brain_state").select("*").in("user_id", linked) : Promise.resolve({ data: [] }),
        linked.length ? db.from("prayer_tracking").select("user_id,prayer_date,prayer,status").in("user_id", linked).gte("prayer_date", since) : Promise.resolve({ data: [] }),
        db.from("telegram_attendance").select("account_id,prayer_date,prayer,response").in("account_id", own.map((a) => a.id)).gte("prayer_date", since),
      ]);
      library = lib.data || []; catalog = cat as Row[]; states = (st as Row).data || []; tracking = (tr as Row).data || [];
      tgAnswers = ta.error ? [] : ta.data || [];
    }
  }
  for (const a of accounts) {
    const c = ctxFor(a);
    rows.push(...planTelegramJobsForAccount({ account: a, settings: tg, location: c.location, tz: c.tz, dayFor: c.dayFor, now, lookaheadHours, skipPrayer: brain.enabled }));
    if (!brain.enabled || mirrored.has(a.id)) continue;
    // The same stream the website would send this person (same planner, same texts).
    const uid = a.user_id || `tg-${a.id}`;
    const today = zonedDateString(now, c.tz);
    const history = a.user_id
      ? tracking.filter((t) => t.user_id === a.user_id)
      : tgAnswers.filter((t) => t.account_id === a.id).map((t) => ({ prayer_date: t.prayer_date, prayer: t.prayer === "jumuah" ? "dhuhr" : t.prayer, status: TG_STATUS[t.response] || "missed" }));
    const loc = { ...c.location, location_key: locationKeyOf(c.location) };
    const web = planBrainJobsForUser(adhan, {
      user: { id: uid }, prefs: { language: a.language }, brain, channels: ["in_app"], location: loc, settings: c.cs, overrides: c.overrides,
      mosque: c.mosque, calendar: c.calendar, schedules: [], ownName: c.jp?.own_mosque_name || "",
      state: states.find((x) => x.user_id === a.user_id) || {}, profile: learnProfile(history, { today, threshold: brain.weak_threshold } as any),
      // No website stream here, so no admin হাজিরা schedule either: the brain asks the question itself.
      library, attendancePrayers: [], catalog, now, lookaheadHours,
    });
    rows.push(...mirrorToTelegram(web, a, tg, { pseudo: true }));
  }
  const inserted = await enqueue(db, rows);
  return { planned: rows.length, inserted, accounts: accounts.length, mirrored: mirrored.size, own: brain.enabled ? own.length : 0 };
}

/** Telegram answer → tracker status (for chats without a website account). */
const TG_STATUS: Record<string, string> = { jamaat: "jamaat", alone: "on_time", prayed: "on_time", qada: "qada", not_prayed: "missed" };

/** Telegram copies of an announcement whose channels include "telegram" (called when it is due). */
export async function planTelegramAnnouncement(db: Db, announcement: Row, now = new Date()) {
  if (!(announcement.channels || []).includes("telegram")) return 0;
  const { tg } = await telegramSettings(db);
  const accounts = await activeAccounts(db);
  return await enqueue(db, planTelegramAnnouncementJobs({ accounts, announcement, now, settings: tg }));
}

// ---------------------------------------------------------------- delivery (from the existing dispatcher)
/** Telegram allows ~30 messages/second; keep well under it, and one message per chat per second. */
const MIN_GAP_MS = 40;
const PER_RUN_LIMIT = 200;

export async function deliverTelegramJobs(db: Db, jobs: Row[]) {
  const counts: Record<string, number> = { processed: 0, sent: 0, failed: 0, skipped: 0, retry: 0 };
  if (!jobs.length) return counts;
  // Over the per-run budget: hand the rest back to the queue untouched (the next worker takes them).
  const sorted = [...jobs].sort((a, b) => new Date(a.scheduled_at).getTime() - new Date(b.scheduled_at).getTime());
  const mine = sorted.slice(0, PER_RUN_LIMIT), later = sorted.slice(PER_RUN_LIMIT);
  for (const j of later) {
    await db.from("notification_jobs").update({ status: "pending", locked_at: null, attempts: Math.max(0, (j.attempts || 1) - 1) }).eq("id", j.id).eq("status", "processing");
  }
  const { all, tg } = await telegramSettings(db);
  const ids = [...new Set(mine.map((j) => j.payload?.telegram_account_id).filter(Boolean))];
  const { data: accRows } = ids.length ? await db.from("telegram_accounts").select("*").in("id", ids) : { data: [] };
  const accounts = new Map((accRows || []).map((a: Row) => [a.id, a]));
  const ctxFor = await loadContexts(db, accRows || [], all);
  // Prayers already marked as prayed on the website stop their Telegram copy.
  const pj = mine.filter((j) => j.kind === "telegram_prayer" && j.user_id);
  const { data: tracked } = pj.length
    ? await db.from("prayer_tracking").select("user_id,prayer_date,prayer,status").in("user_id", [...new Set(pj.map((j) => j.user_id))])
      .in("prayer_date", [...new Set(pj.map((j) => j.payload?.date))]).in("status", ["on_time", "late", "qada", "jamaat"])
    : { data: [] };
  const prayed = new Set((tracked || []).map((t: Row) => `${t.user_id}|${t.prayer_date}|${t.prayer}`));
  // The website's stream on Telegram: texts, answers and modes, exactly as the web sender reads them.
  const mx = await mirrorContext(db, mine.filter((j) => MIRROR_KINDS.includes(j.kind)), all);
  for (const k of mx.prayed) prayed.add(k);
  const site = siteBase();
  const lastChat = new Map<number, number>();
  let lastSend = 0, lastOkAt: string | null = null, lastErr: string | null = null;

  for (const job of mine) {
    const wait = new Date(job.scheduled_at).getTime() - Date.now();
    if (wait > 0) await sleep(Math.min(wait, 14000));
    const account = accounts.get(job.payload?.telegram_account_id) as Row;
    const p = job.payload || {};
    const who = job.user_id || `tg-${p.telegram_account_id}`;
    const pk = p.prayer === "jumuah" ? "dhuhr" : p.prayer;
    const reason = telegramSkipReason(job, {
      account, settings: tg, now: new Date(),
      prayed: prayed.has(`${who}|${p.date}|${pk}`),
      attended: mx.attended.has(`${who}|${p.date}|${pk}`),
      brainReason: mx.brainReason(job),
    });
    let update: Row, log: Row;
    if (reason) {
      update = { status: "skipped", last_error: reason, locked_at: null };
      log = { status: "skipped", provider: "telegram", error: reason };
    } else {
      const msg = MIRROR_KINDS.includes(job.kind) ? await mx.render(job) : renderTelegramJob(job, account, ctxFor(account), tg, site);
      // Pace: global gap, and at least a second between two messages to the same chat.
      const gap = Math.max(0, lastSend + MIN_GAP_MS - Date.now(), (lastChat.get(account.chat_id) || 0) + 1000 - Date.now());
      if (gap) await sleep(gap);
      lastSend = Date.now(); lastChat.set(account.chat_id, lastSend);
      const r = await tgApi("sendMessage", { chat_id: account.chat_id, text: msg.text, parse_mode: "HTML", disable_web_page_preview: true, ...(msg.markup ? { reply_markup: msg.markup } : {}) });
      if (r.ok) {
        update = { status: "sent", sent_at: new Date().toISOString(), last_error: null, locked_at: null };
        log = { status: "sent", provider: "telegram", provider_message_id: String(r.result?.message_id ?? ""), provider_status: r.status, provider_response: { telegram_account_id: account.id, latency_ms: Date.now() - new Date(job.scheduled_at).getTime() } };
        lastOkAt = new Date().toISOString();
        await db.from("telegram_accounts").update({ last_success_at: lastOkAt, failure_count: 0 }).eq("id", account.id);
      } else {
        const c = classifyTelegramError({ status: r.status, description: r.description, retryAfter: r.retryAfter });
        const error = `${r.status || "network"}: ${String(r.description || "error").slice(0, 300)}`;
        lastErr = error;
        if (c.gone) {
          await db.from("telegram_accounts").update({ blocked_at: new Date().toISOString(), failure_count: (account.failure_count || 0) + 1 }).eq("id", account.id);
        } else {
          await db.from("telegram_accounts").update({ failure_count: (account.failure_count || 0) + 1 }).eq("id", account.id);
        }
        if (c.defer) {
          // Rate limited: wait the time Telegram asks, without using up an attempt.
          update = { status: "retry", last_error: error, locked_at: null, next_attempt_at: new Date(Date.now() + c.defer * 1000).toISOString(), attempts: Math.max(0, (job.attempts || 1) - 1) };
        } else if (c.permanent || (job.attempts || 1) >= (job.max_attempts || 4)) {
          update = { status: "failed", last_error: error, locked_at: null };
        } else {
          update = { status: "retry", last_error: error, locked_at: null, next_attempt_at: new Date(Date.now() + backoffMinutes(job.attempts || 1) * 60000).toISOString() };
        }
        log = { status: update.status === "failed" ? "failed" : "retry", provider: "telegram", provider_status: r.status || null, error, provider_response: { telegram_account_id: account.id, permanent: Boolean(c.permanent), blocked: Boolean(c.gone) } };
        if (c.defer) await sleep(Math.min(c.defer * 1000, 3000));
      }
    }
    await db.from("notification_jobs").update(update).eq("id", job.id);
    await db.from("notification_logs").insert({ job_id: job.id, user_id: job.user_id || null, channel: "telegram", attempt: job.attempts || 1, ...log });
    counts.processed++; counts[update.status] = (counts[update.status] || 0) + 1;
  }
  const patch: Row = { last_api_ok_at: lastOkAt || undefined, last_message_at: lastOkAt || undefined };
  if (lastErr) { patch.last_error = lastErr; patch.last_error_at = new Date().toISOString(); }
  if (lastOkAt || lastErr) await touchState(db, Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)));
  if (counts.failed) await healthLog(db, "telegram", "warning", `${counts.failed} Telegram message(s) failed`, counts);
  return counts;
}

/**
 * What the web sender knows for the mirrored jobs of one run: library texts, the
 * admin's message list, attendance schedules/replies, who answered, users' modes.
 * Chats without a website account use their Telegram answers (telegram_attendance).
 */
async function mirrorContext(db: Db, jobs: Row[], all: Row) {
  const empty = { prayed: new Set<string>(), attended: new Set<string>(), brainReason: (_j: Row) => null as string | null, render: async (_j: Row) => ({ text: "", markup: null as any }) };
  if (!jobs.length) return empty;
  const brain = normalizeBrain(all.brain);
  const users = [...new Set(jobs.map((j) => j.user_id).filter(Boolean))];
  const accs = [...new Set(jobs.filter((j) => !j.user_id).map((j) => j.payload?.telegram_account_id).filter(Boolean))];
  const dates = [...new Set(jobs.map((j) => j.payload?.date).filter(Boolean))];
  const contentIds = [...new Set(jobs.map((j) => j.payload?.content_id).filter(Boolean))];
  const schedIds = [...new Set(jobs.map((j) => j.payload?.schedule_id).filter(Boolean))];
  const none = Promise.resolve({ data: [] as Row[] });
  const [catalog, { data: contents }, { data: scheds }, { data: states }, { data: answers }, { data: tracked }, ta] = await Promise.all([
    loadCatalog(db),
    contentIds.length ? db.from("brain_messages").select("*").in("id", contentIds) : none,
    schedIds.length ? db.from("attendance_schedules").select("*").in("id", schedIds) : none,
    users.length ? db.from("user_brain_state").select("*").in("user_id", users) : none,
    users.length && dates.length ? db.from("attendance_responses").select("user_id,prayer_date,prayer,response").in("user_id", users).in("prayer_date", dates) : none,
    users.length && dates.length ? db.from("prayer_tracking").select("user_id,prayer_date,prayer,status").in("user_id", users).in("prayer_date", dates).in("status", ["on_time", "late", "qada", "jamaat"]) : none,
    accs.length && dates.length ? db.from("telegram_attendance").select("account_id,prayer_date,prayer,response").in("account_id", accs).in("prayer_date", dates) : none,
  ]);
  const norm = (pr: string) => (pr === "jumuah" ? "dhuhr" : pr);
  const attended = new Set<string>(), prayed = new Set<string>();
  for (const a of (answers || []) as Row[]) attended.add(`${a.user_id}|${a.prayer_date}|${norm(a.prayer)}`);
  for (const t of (tracked || []) as Row[]) prayed.add(`${t.user_id}|${t.prayer_date}|${t.prayer}`);
  for (const a of ((ta as Row).error ? [] : (ta as Row).data || []) as Row[]) {
    const k = `tg-${a.account_id}|${a.prayer_date}|${norm(a.prayer)}`;
    attended.add(k);
    if (a.response !== "not_prayed") prayed.add(k);
  }
  const contentById = new Map((contents || []).map((c: Row) => [c.id, c]));
  const schedById = new Map((scheds || []).map((c: Row) => [c.id, c]));
  const replies = all.attendance_replies || {};
  const brainReason = (job: Row) => {
    if (!String(job.kind).startsWith("brain_")) return null;
    if (job.payload?.test) return null;
    if (!brain.enabled) return "অ্যাডমিন মূল মস্তিষ্ক বন্ধ করেছেন";
    const st = ((states || []) as Row[]).find((x) => x.user_id === job.user_id) || {};
    return modeSkipReason({ kind: job.kind, stage: job.payload?.stage }, st, new Date(job.scheduled_at), job.payload?.timezone || "Asia/Dhaka");
  };
  const site = siteBase();
  const render = async (job: Row) => {
    const p = job.payload || {};
    const lang = p.language === "en" ? "en" : "bn";
    let title = "", body = "";
    if (job.kind === "brain_report") {
      let rows: Row[] = [];
      if (job.user_id) {
        const { data } = await db.from("prayer_tracking").select("prayer_date,prayer,status").eq("user_id", job.user_id)
          .gte("prayer_date", new Date(Date.now() - 400 * 86400000).toISOString().slice(0, 10));
        rows = data || [];
      } else {
        const { data } = await db.from("telegram_attendance").select("prayer_date,prayer,response").eq("account_id", p.telegram_account_id)
          .gte("prayer_date", new Date(Date.now() - 400 * 86400000).toISOString().slice(0, 10));
        rows = (data || []).map((t: Row) => ({ prayer_date: t.prayer_date, prayer: norm(t.prayer), status: TG_STATUS[t.response] || "missed" }));
      }
      const inRange = rows.filter((r) => String(r.prayer_date) >= p.from && String(r.prayer_date) <= p.to);
      ({ title, body } = renderReportMessage(p, periodSummary(inRange, { from: p.from, to: p.to }), streaks(rows, p.to)) as Row);
    } else if (String(job.kind).startsWith("brain_")) {
      ({ title, body } = renderBrainMessage({ ...p, kind: job.kind }, p.content_id ? contentById.get(p.content_id) || null : null, catalog) as Row);
    } else if (job.kind === "attendance") {
      const sc = schedById.get(p.schedule_id);
      ({ title, body } = renderAttendanceMessage(sc || {}, p, {}) as Row);
    } else if (job.kind === "attendance_reply") {
      ({ title, body } = renderAttendanceReply(replies, p, {}) as Row);
    }
    const m = renderMirrored({ title, body, kind: job.kind, date: p.date, prayer: p.prayer, lang, siteUrl: site });
    return { text: m.text, markup: m.reply_markup || null };
  };
  return { prayed, attended, brainReason, render };
}

/** Text and buttons for one queued Telegram job. */
export function renderTelegramJob(job: Row, account: Row, ctx: Row, tg: Row, site: string) {
  const p = job.payload || {};
  const l = lang2(account.language);
  const web = site ? [{ text: l === "en" ? "🌐 Open website" : "🌐 ওয়েবসাইট খুলুন", url: `${site}/namaz` }] : [];
  if (job.kind === "telegram_prayer") {
    const text = renderPrayerMessage({ prayer: p.prayer, waqtAt: new Date(p.prayer_time), jamaatAt: p.jamaat_time ? new Date(p.jamaat_time) : null,
      location: p.location || ctx.location?.label || "", tz: p.timezone || ctx.tz, lang: l, templates: tg.templates || {}, isJumuah: Boolean(p.jumuah) });
    const row1 = account.user_id ? [{ text: l === "en" ? "✅ I prayed" : "✅ নামাজ পড়েছি", callback_data: `p:${p.date}:${p.prayer}` }] : [];
    return { text, markup: { inline_keyboard: [[...row1, { text: l === "en" ? "🕌 Today's times" : "🕌 আজকের সময়", callback_data: "today" }], ...(web.length ? [web] : [])] } };
  }
  if (job.kind === "telegram_daily") {
    const { times, jamaat } = ctx.dayFor(p.date);
    const title = l === "en" ? "🌄 <b>Good morning — today's prayer times</b>" : "🌄 <b>শুভ সকাল — আজকের নামাজের সময়সূচি</b>";
    return { text: renderSchedule({ times, date: p.date, tz: ctx.tz, lang: l, location: ctx.location?.label || "", jamaat, now: new Date(job.scheduled_at), hijriOffset: ctx.hijriOffset, title }), markup: web.length ? { inline_keyboard: [web] } : null };
  }
  if (job.kind === "telegram_islamic") {
    const type = account.dua_enabled && account.hadith_enabled ? "any" : account.dua_enabled ? "dua" : "hadith";
    return { text: renderIslamic(pickIslamic(p.date, type), l), markup: null };
  }
  if (job.kind === "telegram_announcement" || job.kind === "telegram_system") {
    const link = p.link ? (String(p.link).startsWith("/") ? `${site}${p.link}` : String(p.link)) : "";
    return { text: renderAnnouncement({ title: p.title, body: p.body, lang: l, link }), markup: web.length ? { inline_keyboard: [web] } : null };
  }
  // telegram_test
  return { text: l === "en"
    ? `✅ <b>Test message</b>\n\nYour Telegram is connected to <b>Al Ahsan Namaz</b>. Prayer-time messages will arrive here.\n\n<b>AL AHSAN NAMAZ</b>`
    : `✅ <b>পরীক্ষামূলক বার্তা</b>\n\nআপনার Telegram <b>আল আহসান নামাজ</b>-এর সাথে সংযুক্ত। নামাজের সময়ের বার্তা এখানেই আসবে।\n\n<b>AL AHSAN NAMAZ</b>`, markup: null };
}

// ---------------------------------------------------------------- webhook handling
const reply = (chat: number, text: string, extra: Row = {}) => tgApi("sendMessage", { chat_id: chat, text, parse_mode: "HTML", disable_web_page_preview: true, ...extra });

async function upsertChat(db: Db, from: Row, chat: Row) {
  const { data: existing } = await db.from("telegram_accounts").select("*").eq("telegram_user_id", from.id).maybeSingle();
  const base = { chat_id: chat.id, username: from.username || null, first_name: from.first_name || null, last_name: from.last_name || null, last_interaction_at: new Date().toISOString() };
  if (existing) {
    const { data } = await db.from("telegram_accounts").update(base).eq("id", existing.id).select("*").single();
    return { account: data || { ...existing, ...base }, created: false };
  }
  const language = String(from.language_code || "").startsWith("en") ? "en" : "bn";
  const { data, error } = await db.from("telegram_accounts").insert({ telegram_user_id: from.id, ...base, language, is_active: true, consent_at: new Date().toISOString() }).select("*").single();
  if (error) {
    // Two updates at once: the other one created it.
    const { data: again } = await db.from("telegram_accounts").select("*").eq("telegram_user_id", from.id).single();
    return { account: again, created: false };
  }
  return { account: data, created: true };
}

async function todayFor(db: Db, account: Row, all: Row) {
  const ctx = (await loadContexts(db, [account], all))(account);
  const date = zonedDateString(new Date(), ctx.tz);
  return { ctx, date, ...ctx.dayFor(date) };
}

async function defaultPlace(db: Db, account: Row, all: Row) {
  const ctx = (await loadContexts(db, [account], all))(account);
  return ctx.location?.label || "";
}

/** Handle one Telegram update (already de-duplicated by the caller). */
export async function handleUpdate(db: Db, update: Row) {
  const { all, tg } = await telegramSettings(db);
  const site = siteBase();
  const me = (await db.from("telegram_bot_state").select("bot_username").eq("id", 1).maybeSingle()).data?.bot_username || "";

  if (update.callback_query) {
    const q = update.callback_query;
    const chat = q.message?.chat;
    if (!chat || chat.type !== "private") { await tgApi("answerCallbackQuery", { callback_query_id: q.id }); return "callback:ignored"; }
    const { account } = await upsertChat(db, q.from, chat);
    const l = lang2(account.language);
    const act = parseCallback(q.data);
    const edit = async (text: string, markup: Row | null) => {
      await tgApi("editMessageText", { chat_id: chat.id, message_id: q.message.message_id, text, parse_mode: "HTML", disable_web_page_preview: true, ...(markup ? { reply_markup: markup } : {}) });
    };
    let toast = "";
    if (!act) toast = l === "en" ? "This button has expired." : "এই বোতামটি আর কাজ করে না।";
    else if (act.action === "toggle") {
      const { data, error } = await db.from("telegram_accounts").update({ [act.field]: !account[act.field] }).eq("id", account.id).select("*").single();
      if (error || !data) toast = l === "en" ? "Could not save, please try again." : "সংরক্ষণ হয়নি, আবার চেষ্টা করুন।";
      else {
        // The ✅ / ▫️ shown comes from the saved row, so it always matches what is stored.
        await edit(settingsText(data, l, { defaultPlace: await defaultPlace(db, data, all) }), settingsKeyboard(data, l));
        toast = l === "en" ? "Saved" : "সংরক্ষণ হয়েছে";
      }
    } else if (act.action === "all") {
      const patch = Object.fromEntries(PREF_FIELDS.map((f) => [f, act.on]));
      const { data, error } = await db.from("telegram_accounts").update({ ...patch, is_active: true, stopped_at: null }).eq("id", account.id).select("*").single();
      if (!error && data) await edit(settingsText(data, l, { defaultPlace: await defaultPlace(db, data, all) }), settingsKeyboard(data, l));
      toast = error || !data ? (l === "en" ? "Could not save, please try again." : "সংরক্ষণ হয়নি, আবার চেষ্টা করুন।") : act.on ? (l === "en" ? "All on" : "সব চালু") : (l === "en" ? "All off" : "সব বন্ধ");
    } else if (act.action === "lang") {
      const { data } = await db.from("telegram_accounts").update({ language: act.lang }).eq("id", account.id).select("*").single();
      await edit(settingsText(data, act.lang, { defaultPlace: await defaultPlace(db, data, all) }), settingsKeyboard(data, act.lang));
      await reply(chat.id, act.lang === "en" ? "Language: English ✅" : "ভাষা: বাংলা ✅", { reply_markup: replyKeyboard(act.lang) });
    } else if (act.action === "divisions") {
      await edit(l === "en" ? "📍 <b>Choose your division</b>" : "📍 <b>আপনার বিভাগ বেছে নিন</b>", divisionsKeyboard(l));
    } else if (act.action === "districts") {
      await edit(l === "en" ? "📍 <b>Choose your district</b>" : "📍 <b>আপনার জেলা বেছে নিন</b>", districtsKeyboard(act.division, l));
    } else if (act.action === "district") {
      const { data } = await db.from("telegram_accounts").update({ district: act.district }).eq("id", account.id).select("*").single();
      await edit(settingsText(data, l, { defaultPlace: await defaultPlace(db, data, all) }), settingsKeyboard(data, l));
      toast = `📍 ${districtLabel(act.district, l)}`;
    } else if (act.action === "settings") {
      await edit(settingsText(account, l, { defaultPlace: await defaultPlace(db, account, all) }), settingsKeyboard(account, l));
    } else if (act.action === "today") {
      const t = await todayFor(db, account, all);
      await reply(chat.id, renderSchedule({ times: t.times, date: t.date, tz: t.ctx.tz, lang: l, location: t.ctx.location?.label || "", jamaat: t.jamaat, hijriOffset: t.ctx.hijriOffset }));
    } else if (act.action === "attend") {
      // হাজিরা from Telegram: the same record as the website (linked) or the chat's own (not linked).
      const { data: r, error } = await db.rpc("telegram_attendance_record", { _account: account.id, _date: act.date, _prayer: act.prayer, _response: act.response });
      if (error) toast = l === "en" ? "Could not save, please try again." : "সংরক্ষণ হয়নি, আবার চেষ্টা করুন।";
      else {
        toast = l === "en" ? "Saved. May Allah accept it." : "সংরক্ষণ হয়েছে। আল্লাহ কবুল করুন।";
        // The buttons of that message now show the answer.
        const label = (ATT_BUTTON as Record<string, Record<string, string>>)[l][act.response] || "";
        await tgApi("editMessageReplyMarkup", { chat_id: chat.id, message_id: q.message.message_id, reply_markup: { inline_keyboard: [[{ text: `✔ ${label}`, callback_data: "set" }]] } });
        if (r?.changed === false) toast = l === "en" ? "Already saved." : "আগেই সংরক্ষণ হয়েছে।";
      }
    } else if (act.action === "prayed") {
      if (!account.user_id) toast = l === "en" ? "Connect your website account (/connect) to keep a record." : "হিসাব রাখতে ওয়েবসাইটের অ্যাকাউন্ট যুক্ত করুন (/connect)।";
      else {
        await db.from("prayer_tracking").upsert({ user_id: account.user_id, prayer_date: act.date, prayer: act.prayer, status: "on_time" }, { onConflict: "user_id,prayer_date,prayer", ignoreDuplicates: true });
        toast = l === "en" ? "Recorded. May Allah accept it." : "লিখে রাখা হলো। আল্লাহ কবুল করুন।";
      }
    }
    await tgApi("answerCallbackQuery", { callback_query_id: q.id, ...(toast ? { text: toast } : {}) });
    return `callback:${act?.action || "unknown"}`;
  }

  const msg = update.message;
  if (!msg?.from || !msg.chat) return "ignored";
  if (msg.chat.type !== "private") {
    if (String(msg.text || "").startsWith("/")) await reply(msg.chat.id, "এই বট শুধু ব্যক্তিগত চ্যাটে কাজ করে। / This bot works in private chats only.");
    return "group:ignored";
  }
  if (msg.from.is_bot) return "bot:ignored";
  const { account: acc0, created } = await upsertChat(db, msg.from, msg.chat);
  let account = acc0;
  const parsed = parseCommand(msg.text, me);
  const l = lang2(account.language);
  const kb = { reply_markup: replyKeyboard(l) };
  if (!parsed) {
    await reply(msg.chat.id, l === "en" ? "Please use the buttons below or /help." : "নিচের বোতাম অথবা /help ব্যবহার করুন।", kb);
    return "text";
  }
  const name = msg.from.first_name || "";
  switch (parsed.cmd) {
    case "start": {
      const token = parseLinkPayload(parsed.arg);
      // Back after /stop or a block: messages start again (fresh consent).
      if (!account.is_active || account.blocked_at) {
        const { data } = await db.from("telegram_accounts").update({ is_active: true, blocked_at: null, stopped_at: null, consent_at: new Date().toISOString() }).eq("id", account.id).select("*").single();
        account = data || account;
      }
      if (token) {
        const hash = await sha256Hex(token);
        const { data: r } = await db.rpc("telegram_consume_link_token", { _hash: hash, _tg_user: msg.from.id, _chat: msg.chat.id, _username: msg.from.username || null, _first: msg.from.first_name || null, _last: msg.from.last_name || null });
        if (r?.ok) {
          await reply(msg.chat.id, l === "en"
            ? `✅ <b>Connected successfully.</b>\n\nThis Telegram is now linked to your Al Ahsan Namaz account${r.member_id ? ` (ID <b>${esc(r.member_id)}</b>)` : ""}. Prayer-time messages follow your website location and mosque.\n\n/settings — choose what you receive.`
            : `✅ <b>সফলভাবে সংযুক্ত হয়েছে।</b>\n\nএই Telegram এখন আপনার আল আহসান নামাজ অ্যাকাউন্টের সাথে যুক্ত${r.member_id ? ` (আইডি <b>${esc(r.member_id)}</b>)` : ""}। নামাজের বার্তা ওয়েবসাইটের এলাকা ও মসজিদ অনুযায়ী আসবে।\n\n/settings — কী কী পাবেন বেছে নিন।`, kb);
          return "start:linked";
        }
        const why: Record<string, [string, string]> = {
          used: ["এই সংযোগ লিংক আগেই ব্যবহার হয়েছে। ওয়েবসাইট থেকে নতুন লিংক নিন।", "This connection link was already used. Get a new one on the website."],
          expired: ["সংযোগ লিংকের মেয়াদ শেষ (১০ মিনিট)। ওয়েবসাইট থেকে আবার চেষ্টা করুন।", "The connection link expired (10 minutes). Please try again on the website."],
          invalid: ["সংযোগ লিংকটি সঠিক নয়। ওয়েবসাইট থেকে আবার চেষ্টা করুন।", "The connection link is not valid. Please try again on the website."],
          telegram_linked_elsewhere: ["এই Telegram অন্য একটি অ্যাকাউন্টের সাথে যুক্ত। আগে সেখান থেকে বিচ্ছিন্ন করুন।", "This Telegram is linked to another account. Disconnect it there first."],
        };
        const [bn, en] = why[r?.reason] || why.invalid;
        await reply(msg.chat.id, `⚠️ ${l === "en" ? en : bn}`, kb);
        return `start:link_${r?.reason || "error"}`;
      }
      await reply(msg.chat.id, welcomeText({ lang: l, name, custom: l === "en" ? tg.welcome_en : tg.welcome_bn }), kb);
      return created ? "start:new" : "start";
    }
    case "help": await reply(msg.chat.id, helpText(l), kb); return "help";
    case "about": await reply(msg.chat.id, aboutText(l, site), kb); return "about";
    case "today": case "namaz": {
      const t = await todayFor(db, account, all);
      await reply(msg.chat.id, renderSchedule({ times: t.times, date: t.date, tz: t.ctx.tz, lang: l, location: t.ctx.location?.label || "", jamaat: t.jamaat, hijriOffset: t.ctx.hijriOffset,
        title: parsed.cmd === "namaz" ? (l === "en" ? "📅 <b>Five-prayer schedule</b>" : "📅 <b>পাঁচ ওয়াক্তের সময়সূচি</b>") : null }), kb);
      return parsed.cmd;
    }
    case "fajr": {
      const t = await todayFor(db, account, all);
      await reply(msg.chat.id, renderFajr({ times: t.times, tz: t.ctx.tz, lang: l, location: t.ctx.location?.label || "", jamaatAt: t.jamaat?.fajr || null }), kb);
      return "fajr";
    }
    case "settings": {
      await reply(msg.chat.id, settingsText(account, l, { defaultPlace: await defaultPlace(db, account, all) }), { reply_markup: settingsKeyboard(account, l) });
      return "settings";
    }
    case "lang": {
      const next = parsed.raw === "english" ? "en" : parsed.raw === "bangla" ? "bn" : l === "en" ? "bn" : "en";
      await db.from("telegram_accounts").update({ language: next }).eq("id", account.id);
      await reply(msg.chat.id, next === "en" ? "Language: English ✅" : "ভাষা: বাংলা ✅", { reply_markup: replyKeyboard(next) });
      return "lang";
    }
    case "stop": {
      await db.from("telegram_accounts").update({ is_active: false, stopped_at: new Date().toISOString() }).eq("id", account.id);
      await db.from("notification_jobs").update({ status: "cancelled", last_error: "ব্যবহারকারী /stop দিয়েছেন" })
        .eq("channel", "telegram").in("status", ["pending", "retry"]).eq("payload->>telegram_account_id", account.id);
      await reply(msg.chat.id, l === "en" ? "⏸️ All messages are stopped. Send /start any time to turn them on again." : "⏸️ সব বার্তা বন্ধ করা হলো। আবার চালু করতে যেকোনো সময় /start পাঠান।", kb);
      return "stop";
    }
    case "connect": case "account": {
      if (account.user_id) {
        const { data: p } = await db.from("profiles").select("member_id,full_name").eq("id", account.user_id).maybeSingle();
        await reply(msg.chat.id, l === "en"
          ? `👤 <b>My account</b>\n\nConnected to <b>${esc(p?.full_name || "your account")}</b>${p?.member_id ? ` · ID <b>${esc(p.member_id)}</b>` : ""}.\nTo disconnect, open your profile on the website.`
          : `👤 <b>আমার অ্যাকাউন্ট</b>\n\n<b>${esc(p?.full_name || "আপনার অ্যাকাউন্ট")}</b>-এর সাথে যুক্ত${p?.member_id ? ` · আইডি <b>${esc(p.member_id)}</b>` : ""}।\nবিচ্ছিন্ন করতে ওয়েবসাইটে প্রোফাইল খুলুন।`,
          site ? { reply_markup: { inline_keyboard: [[{ text: l === "en" ? "Open my profile" : "আমার প্রোফাইল", url: `${site}/namaz/profile#telegram` }]] } } : kb);
        return "account:linked";
      }
      // Never accept a member ID typed here: linking needs the signed-in website and a one-time link.
      await reply(msg.chat.id, l === "en"
        ? `🔗 <b>Connect your website account</b>\n\n1. Sign in on the Al Ahsan Namaz website.\n2. Open Profile → <b>Connect Telegram</b>.\n3. Press Start when Telegram opens.\n\nFor your safety the bot never asks for your ID or password.`
        : `🔗 <b>ওয়েবসাইটের অ্যাকাউন্ট যুক্ত করুন</b>\n\n১. আল আহসান নামাজ ওয়েবসাইটে লগইন করুন।\n২. প্রোফাইল → <b>Telegram যুক্ত করুন</b> চাপুন।\n৩. Telegram খুললে Start চাপুন।\n\nআপনার নিরাপত্তার জন্য বট কখনো আইডি বা পাসওয়ার্ড চায় না।`,
        site ? { reply_markup: { inline_keyboard: [[{ text: l === "en" ? "Open the website" : "ওয়েবসাইট খুলুন", url: `${site}/namaz/profile#telegram` }]] } } : kb);
      return "account:unlinked";
    }
    case "islamic": {
      const date = zonedDateString(new Date(), "Asia/Dhaka");
      await reply(msg.chat.id, renderIslamic(pickIslamic(date, "any", Math.floor(Date.now() / 3600000)), l), kb);
      return "islamic";
    }
    case "website": {
      await reply(msg.chat.id, l === "en" ? "🌐 Al Ahsan Namaz website" : "🌐 আল আহসান নামাজ ওয়েবসাইট",
        site ? { reply_markup: { inline_keyboard: [[{ text: l === "en" ? "Open website" : "ওয়েবসাইট খুলুন", url: `${site}/namaz` }]] } } : kb);
      return "website";
    }
    default:
      await reply(msg.chat.id, helpText(l), kb);
      return "unknown";
  }
}

/** setWebhook + command menu. The URL is this project's telegram-webhook function. */
export async function registerWebhook(db: Db) {
  const secret = Deno.env.get("TELEGRAM_WEBHOOK_SECRET") || "";
  if (secret.length < 24) return { ok: false, error: "TELEGRAM_WEBHOOK_SECRET missing" };
  const url = `${(Deno.env.get("SUPABASE_URL") || "").replace(/\/$/, "")}/functions/v1/telegram-webhook`;
  const r = await tgApi("setWebhook", { url, secret_token: secret, allowed_updates: ["message", "callback_query"], max_connections: 20 });
  if (!r.ok) return { ok: false, error: r.description || `HTTP ${r.status}` };
  await tgApi("setMyCommands", { commands: BOT_COMMANDS.bn.map(([command, description]) => ({ command, description })) });
  await tgApi("setMyCommands", { commands: BOT_COMMANDS.en.map(([command, description]) => ({ command, description })), language_code: "en" });
  await tgApi("setMyDescription", { description: "আল আহসান নামাজ — পাঁচ ওয়াক্ত নামাজের বিনামূল্যে নোটিফিকেশন, আজকের সময়সূচি ও ইসলামিক বার্তা। Al Ahsan Namaz: free five-prayer reminders." });
  await tgApi("setMyShortDescription", { short_description: "পাঁচ ওয়াক্ত নামাজের বিনামূল্যে নোটিফিকেশন · Free prayer reminders" });
  await touchState(db, { webhook_url: url, last_api_ok_at: new Date().toISOString() });
  return { ok: true, url };
}

export async function botIdentity(db: Db) {
  const r = await tgApi("getMe");
  if (r.ok) {
    await touchState(db, { bot_id: r.result.id, bot_username: r.result.username, bot_name: r.result.first_name, last_api_ok_at: new Date().toISOString() });
    return { ok: true, id: r.result.id, username: r.result.username, name: r.result.first_name };
  }
  await touchState(db, { last_error: `getMe: ${r.description || r.status}`, last_error_at: new Date().toISOString() });
  return { ok: false, error: r.description || `HTTP ${r.status}` };
}
