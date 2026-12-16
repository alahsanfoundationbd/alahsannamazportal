// =====================================================================
// Al Ahsan Namaz Portal — notification queue core (pure JavaScript).
// Shared by the Edge Functions and the unit tests. No I/O happens here:
// database access and providers are passed in, so the rules (planning,
// idempotency, consent checks, retries) are tested without a network.
// =====================================================================
import { PRAYER_LABELS, computeDay, zonedDateString, zonedParts, addDays, planReminders, formatClock, renderTemplate } from "./prayerCore.js";
import { STEP_TEMPLATE, adhanTimesForDay, effectiveJamaatPrefs, jamaatPolicy, jamaatTimesForDay, mosqueForDate, nasihatSlots, prayerStream, reminderOffsets } from "./jamaatCore.js";

export const CHANNELS = ["in_app", "email", "push"];
export const BACKOFF_MINUTES = [1, 5, 15, 60, 180];
/** A reminder that could not be sent within this window is skipped instead of arriving late. */
export const STALE_AFTER_MINUTES = { prayer_reminder: 20, jumuah: 30, sehri: 15, iftar: 10, announcement: 24 * 60, test: 30, jamaat_reminder: 10, nasihat: 15, prayed_thanks: 4 * 60, welcome: 24 * 60, rule_reminder: 15, rule_snooze: 15, rule_followup: 15, rule_manual: 60, rule_test: 30, attendance: 45, attendance_reply: 180, brain_step: 10, brain_ask: 60, brain_last_call: 20, brain_missed: 120, brain_report: 24 * 60, brain_custom: 15, brain_nasihat: 45 };
/** Test sends reach the admin whatever their own reminder switches say. */
export const TEST_KINDS = ["test", "rule_test"];
/** Rule kinds that stop once the prayer is marked as prayed. */
export const PRAYED_STOPS_KINDS = ["nasihat", "rule_reminder", "rule_snooze", "rule_followup", "brain_step", "brain_ask", "brain_last_call", "brain_missed", "brain_custom"];
/** Rule kinds checked against the rule (deleted / switched off / edited). */
export const RULE_LIVE_KINDS = ["rule_reminder", "rule_snooze", "rule_followup", "rule_manual"];
export const DEFAULT_MAX_ATTEMPTS = 4;

/**
 * Give every queue row the same columns before a bulk insert. PostgREST fills
 * a column missing from some rows with NULL (not the column default), so a mix
 * of rows with and without max_attempts used to fail the whole insert.
 */
export function normalizeJobRows(rows = []) {
  return rows.map((r) => ({ ...r, max_attempts: Number.isInteger(r.max_attempts) && r.max_attempts > 0 ? r.max_attempts : DEFAULT_MAX_ATTEMPTS }));
}

export const backoffMinutes = (attempt) => BACKOFF_MINUTES[Math.min(Math.max(attempt, 1), BACKOFF_MINUTES.length) - 1];

export const idempotencyKey = (userId, channel, planKey) => `${userId}:${channel}:${planKey}`;

/** Channels a user may receive right now (user prefs ∧ platform switches ∧ consent). */
export function enabledChannels(prefs, global = {}, { emailVerified = false, hasPush = false } = {}) {
  if (!prefs || prefs.admin_paused || global.paused) return [];
  /** @type {string[]} */
  const out = [];
  if (prefs.in_app_enabled && global.in_app !== false) out.push("in_app");
  if (prefs.email_enabled && prefs.email_consent_at && emailVerified && global.email !== false) out.push("email");
  if (prefs.push_enabled && prefs.push_consent_at && hasPush && global.push !== false) out.push("push");
  return out;
}

/**
 * Notification jobs for one user inside [now - graceMinutes, now + lookaheadHours].
 * Pure: the same inputs always give the same rows, and the idempotency key
 * lets the database drop anything planned before.
 * @param {any} adhan
 * @param {Record<string, any>} opts
 * @returns {Array<Record<string, any>>}
 */
export function planJobsForUser(adhan, { user, prefs, location, settings, overrides = [], global = {}, ramadan = {}, now = new Date(), lookaheadHours = 6, graceMinutes = 2, channels, suppress = null }) {
  const chans = channels || enabledChannels(prefs, global, user);
  if (!chans.length || !location) return [];
  const tz = settings?.timezone_override || location.timezone || "UTC";
  const from = now.getTime() - graceMinutes * 60000;
  const to = now.getTime() + lookaheadHours * 3600000;
  const today = zonedDateString(now, tz);
  const lang = prefs.language === "en" ? "en" : "bn";
  const rows = [];
  for (const date of [today, addDays(today, 1)]) {
    const times = computeDay(adhan, {
      latitude: location.latitude, longitude: location.longitude, date, settings, overrides, timeZone: tz,
      locationKey: location.location_key || null,
    });
    const [y, m, d] = date.split("-").map(Number);
    const weekday = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
    for (const r of planReminders({ times, date, prefs, weekday, ramadan })) {
      const at = r.fire_at.getTime();
      if (at < from || at > to) continue;
      // The jamaat stream already opens with the adhan message at this moment.
      if (suppress && r.kind === "prayer_reminder" && r.offset === 0 && suppress.has(`${date}:${r.prayer}`)) continue;
      for (const channel of chans) {
        rows.push({
          user_id: user.id, channel, kind: r.kind, template_key: r.template_key,
          scheduled_at: r.fire_at.toISOString(),
          idempotency_key: idempotencyKey(user.id, channel, r.key),
          payload: {
            prayer: r.prayer, prayer_label: PRAYER_LABELS[lang][r.kind === "jumuah" ? "jumuah" : r.prayer],
            prayer_time: r.prayer_time.toISOString(), minutes: r.offset, date, timezone: tz,
            location: location.label || location.city || "", language: lang,
          },
        });
      }
    }
  }
  return rows;
}

/**
 * Jamaat reminders for one user. With `start_from_waqt` (the one-tap default)
 * they follow the prayer stream: every `repeat_minutes` from the start of the
 * waqt (Maghrib: `maghrib_lead_minutes` before it) until the jamaat. Before the
 * adhan the message asks the user to get ready; at the adhan time the message
 * opens the adhan pop-up; then reminders continue until the jamaat starts.
 * Otherwise they begin `lead_minutes` before the jamaat (old behaviour).
 * Push repeats (each one replaces the last on the device); email (Gmail) and
 * in-app go once, at the adhan, so inboxes are not flooded. Stops early when
 * the user answers (checked at send time). `calendar` holds the admin's
 * date-wise jamaat and adhan times.
 * @param {any} adhan
 * @param {Record<string, any>} opts
 */
export function planJamaatJobsForUser(adhan, { user, prefs, jamaat: rawJamaat, policy = null, mosque = null, calendar = [], location, settings, overrides = [], global = {}, now = new Date(), lookaheadHours = 6, graceMinutes = 2, channels }) {
  if (!rawJamaat?.enabled) return [];
  // The scheduler always passes the admin's rule; without one, the stored preferences are used as they are.
  const jamaat = policy ? effectiveJamaatPrefs(rawJamaat, policy) : rawJamaat;
  const chans = channels || enabledChannels(prefs, global, user);
  if (!chans.length || !location) return [];
  const tz = settings?.timezone_override || location.timezone || "UTC";
  const from = now.getTime() - graceMinutes * 60000;
  const to = now.getTime() + lookaheadHours * 3600000;
  const today = zonedDateString(now, tz);
  const lang = prefs?.language === "en" ? "en" : "bn";
  const fromWaqt = Boolean(jamaat.start_from_waqt);
  const fixed = reminderOffsets(jamaat.lead_minutes, jamaat.repeat_minutes);
  const rows = [];
  for (const date of [addDays(today, -1), today, addDays(today, 1)]) {
    const times = computeDay(adhan, {
      latitude: location.latitude, longitude: location.longitude, date, settings, overrides, timeZone: tz,
      locationKey: location.location_key || null,
    });
    const [y, m, d] = date.split("-").map(Number);
    const weekday = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
    const dayMosque = mosqueForDate(mosque, calendar, date);
    const place = dayMosque?.name || location.label || location.city || "";
    const jt = jamaatTimesForDay({ times, date, timeZone: tz, weekday, custom: jamaat.custom_times || {}, mosque: dayMosque });
    const at = adhanTimesForDay({ times, date, timeZone: tz, weekday, mosque: dayMosque, jamaatTimes: jt, adhanBefore: jamaat.adhan_before_jamaat_minutes });
    for (const [prayer, jamaatAt] of Object.entries(jt)) {
      const isJumuah = prayer === "dhuhr" && weekday === 5;
      const events = fromWaqt
        ? prayerStream({ prayer, waqt: times[prayer], adhanAt: at[prayer], jamaatAt, repeat: jamaat.repeat_minutes, maghribLead: jamaat.maghrib_lead_minutes, maxWindow: jamaat.max_window_minutes })
        : fixed.map((off, i) => ({ at: new Date(jamaatAt.getTime() - off * 60000), step: off === 0 ? "now" : i === 0 ? "first" : "reminder", minutes: off }));
      for (const ev of events) {
        const fire = ev.at.getTime();
        if (fire < from || fire > to) continue;
        const isAdhan = ev.step === "adhan";
        // Email and in-app go once: at the adhan (or the first reminder in the old mode).
        const once = fromWaqt ? isAdhan : ev.step === "first";
        for (const channel of chans) {
          if (channel !== "push" && !once) continue;
          rows.push({
            user_id: user.id, channel, kind: "jamaat_reminder",
            template_key: STEP_TEMPLATE[ev.step] || "jamaat_reminder",
            scheduled_at: ev.at.toISOString(), max_attempts: 1,
            idempotency_key: idempotencyKey(user.id, channel, `jamaat:${date}:${prayer}:${ev.minutes}`),
            payload: {
              prayer, prayer_label: PRAYER_LABELS[lang][isJumuah ? "jumuah" : prayer],
              prayer_time: jamaatAt.toISOString(), minutes: ev.minutes, date, timezone: tz, location: place, language: lang,
              step: ev.step === "first" ? "reminder" : ev.step, tag: `jamaat:${date}:${prayer}`,
              ...(isAdhan ? { adhan: true, waqt_time: times[prayer].toISOString(), adhan_time: ev.at.toISOString() } : {}),
            },
          });
        }
      }
    }
  }
  return rows;
}

/**
 * Nasihat emails for one user: after each jamaat, every admin-set interval
 * until the next waqt. Email only; the send-time check stops them once the
 * prayer is marked done (see skipReason).
 */
export function planNasihatJobsForUser(adhan, { user, prefs, jamaat: rawJamaat, policy = null, mosque = null, calendar = [], location, settings, overrides = [], global = {}, now = new Date(), lookaheadHours = 6, graceMinutes = 2, channels }) {
  if (!rawJamaat?.enabled) return [];
  const chans = channels || enabledChannels(prefs, global, user);
  if (!chans.includes("email") || !location) return [];
  const interval = jamaatPolicy(policy).nasihat_interval_minutes;
  const tz = settings?.timezone_override || location.timezone || "UTC";
  const from = now.getTime() - graceMinutes * 60000;
  const to = now.getTime() + lookaheadHours * 3600000;
  const today = zonedDateString(now, tz);
  const lang = prefs?.language === "en" ? "en" : "bn";
  const dates = [addDays(today, -1), today, addDays(today, 1), addDays(today, 2)];
  const timesByDate = Object.fromEntries(dates.map((date) => [date, computeDay(adhan, {
    latitude: location.latitude, longitude: location.longitude, date, settings, overrides, timeZone: tz,
    locationKey: location.location_key || null,
  })]));
  const rows = [];
  for (const date of dates.slice(0, 3)) {
    const times = timesByDate[date];
    const [y, m, d] = date.split("-").map(Number);
    const weekday = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
    const dayMosque = mosqueForDate(mosque, calendar, date);
    const place = dayMosque?.name || location.label || location.city || "";
    const jt = jamaatTimesForDay({ times, date, timeZone: tz, weekday, custom: rawJamaat.custom_times || {}, mosque: dayMosque });
    const waqts = [...Object.values(times), ...Object.values(timesByDate[addDays(date, 1)])]
      .filter(Boolean).sort((a, b) => a.getTime() - b.getTime());
    for (const [prayer, jamaatAt] of Object.entries(jt)) {
      const nextWaqt = waqts.find((w) => w.getTime() > jamaatAt.getTime()) || null;
      const isJumuah = prayer === "dhuhr" && weekday === 5;
      for (const at of nasihatSlots({ jamaatAt, nextWaqt, interval })) {
        const fire = at.getTime();
        if (fire < from || fire > to) continue;
        for (const channel of ["email"]) {
          rows.push({
            user_id: user.id, channel, kind: "nasihat", template_key: "nasihat",
            scheduled_at: at.toISOString(), max_attempts: 1,
            idempotency_key: idempotencyKey(user.id, channel, `nasihat:${date}:${prayer}:${fire}`),
            payload: {
              prayer, prayer_label: PRAYER_LABELS[lang][isJumuah ? "jumuah" : prayer],
              prayer_time: jamaatAt.toISOString(), minutes_after: Math.round((fire - jamaatAt.getTime()) / 60000),
              date, timezone: tz, location: place, language: lang, tag: `nasihat:${date}:${prayer}`,
            },
          });
        }
      }
    }
  }
  return rows;
}

/** `date:prayer` pairs whose jamaat stream opens with the adhan message. */
export function adhanKeys(jamaatRows = []) {
  return new Set(jamaatRows.filter((r) => r.payload?.adhan).map((r) => `${r.payload.date}:${r.payload.prayer}`));
}

/**
 * Every reminder for one user: jamaat stream (if on) plus the regular prayer
 * reminders, without sending two messages at the start of the same waqt.
 */
export function planUserJobs(adhan, opts) {
  const jamaatRows = opts.jamaat ? planJamaatJobsForUser(adhan, opts) : [];
  const nasihatRows = opts.jamaat ? planNasihatJobsForUser(adhan, opts) : [];
  const suppress = adhanKeys(jamaatRows);
  return [...planJobsForUser(adhan, { ...opts, suppress }), ...jamaatRows, ...nasihatRows];
}

/** Jobs for a published announcement, one per enabled channel per opted-in user. */
export function planAnnouncementJobs(announcement, users, global = {}, now = new Date()) {
  const rows = [];
  // The admin may limit an announcement to some channels (default: all).
  const allowed = Array.isArray(announcement.channels) && announcement.channels.length ? announcement.channels : CHANNELS;
  for (const u of users) {
    if (!u.prefs?.announcements_enabled) continue;
    for (const channel of enabledChannels(u.prefs, global, u).filter((c) => allowed.includes(c))) {
      const lang = u.prefs.language === "en" ? "en" : "bn";
      rows.push({
        user_id: u.id, channel, kind: "announcement", template_key: "announcement", scheduled_at: now.toISOString(), max_attempts: DEFAULT_MAX_ATTEMPTS,
        // starts_at in the key: "send now" again (new time) is a new delivery; a re-run is not.
        idempotency_key: idempotencyKey(u.id, channel, `announcement:${announcement.id}${announcement.starts_at ? `:${new Date(announcement.starts_at).getTime()}` : ""}`),
        payload: {
          language: lang, announcement_id: announcement.id, link: announcement.link || null,
          title: (lang === "en" && announcement.title_en) || announcement.title_bn,
          body: (lang === "en" && announcement.body_en) || announcement.body_bn,
        },
      });
    }
  }
  return rows;
}

/** Reason to skip a claimed job at send time, or null to send it. */
export function skipReason(job, { prefs, global = {}, profile, emailVerified, jamaat, prayed = false, rule, sectionOn = true, duplicate = false, schedule = null, attended = false, brainReason = null, now = new Date() }) {
  if (global.paused) return "notifications paused by administrator";
  if (profile && profile.is_active === false) return "user deactivated";
  if (!prefs) return "no preferences";
  if (prefs.admin_paused) return "user paused by administrator";
  if (!TEST_KINDS.includes(job.kind) && !(job.payload?.test && String(job.kind).startsWith("brain_"))) {
    // The central brain decides again at send time (brain switched off, quiet hours, sleep/sick mode).
    if (String(job.kind || "").startsWith("brain_") && brainReason) return brainReason;
    // The question / last call / missed alert stop once the user answered (any answer).
    if (["brain_ask", "brain_last_call", "brain_missed"].includes(job.kind) && attended) return "ব্যবহারকারী হাজিরা দিয়েছেন";
    // Admin rules: a deleted/switched-off rule, or an edited one (new version), stops its waiting messages.
    if (RULE_LIVE_KINDS.includes(job.kind)) {
      if (!rule || (job.kind !== "rule_manual" && rule.is_active === false)) return "নিয়ম মুছে ফেলা বা বন্ধ করা হয়েছে";
      if (job.kind === "rule_reminder" && Number(job.payload?.version) !== Number(rule.version)) return "নিয়ম বদলানো হয়েছে";
      if (job.kind !== "rule_manual" && !sectionOn) return "অ্যাডমিন এই বিভাগ বন্ধ করেছেন";
      if (duplicate) return "একই মেসেজ আগেই পাঠানো হয়েছে";
      // "পড়ে নিব" follow-ups and snoozes end with the waqt.
      if ((job.kind === "rule_followup" || job.kind === "rule_snooze") && job.payload?.waqt_end && now.getTime() >= new Date(job.payload.waqt_end).getTime()) return "ওয়াক্ত শেষ";
    }
    // হাজিরা: a deleted/switched-off/edited schedule stops its messages; one answer is enough.
    if (job.kind === "attendance") {
      if (!schedule || schedule.is_active === false) return "হাজিরার সময়সূচি মুছে ফেলা বা বন্ধ করা হয়েছে";
      if (Number(job.payload?.version) !== Number(schedule.version)) return "হাজিরার সময়সূচি বদলানো হয়েছে";
      if (attended && !job.payload?.test) return "ব্যবহারকারী আগেই হাজিরা দিয়েছেন";
    }
    // Iftar messages are not prayers: marking Maghrib prayed does not stop them.
    if (PRAYED_STOPS_KINDS.includes(job.kind) && prayed && job.kind !== "nasihat" && job.payload?.prayer_key !== "iftar") return "নামাজ পড়া হয়েছে বলে চিহ্নিত";
    if (job.kind === "announcement" && !prefs.announcements_enabled) return "announcements disabled";
    if ((job.kind === "jamaat_reminder" || job.kind === "nasihat") && !jamaat?.enabled) return "jamaat reminders turned off";
    // Reminders are never dropped because the user answered; only the nasihat stops once the prayer is marked done.
    if (job.kind === "nasihat" && prayed) return "prayer already marked as done";
    if (job.channel === "email" && job.kind !== "welcome" && (!prefs.email_enabled || !prefs.email_consent_at)) return "email disabled or no consent";
    if (job.channel === "push" && (!prefs.push_enabled || !prefs.push_consent_at)) return "push disabled or no consent";
    if (job.channel === "in_app" && !prefs.in_app_enabled) return "in-app disabled";
  }
  if (job.channel === "email" && !emailVerified) return "email not verified";
  if (global[job.channel] === false) return `${job.channel} channel disabled by administrator`;
  const staleMin = STALE_AFTER_MINUTES[job.kind] ?? 30;
  if (now.getTime() - new Date(job.scheduled_at).getTime() > staleMin * 60000) return "too late to be useful";
  return null;
}

/** Render title/body (and email html/text) for a job. */
export function renderJob(job, { templates = [], emailTemplates = [], manageUrl = "", extraVars = {} }) {
  const p = job.payload || {};
  const lang = p.language === "en" ? "en" : "bn";
  const pick = (list) => list.find((t) => t.template_key === job.template_key && t.language === lang && t.is_active !== false)
    || list.find((t) => t.template_key === job.template_key && t.language === "bn" && t.is_active !== false);
  const locale = lang === "en" ? "en-GB" : "bn-BD";
  const time = p.prayer_time ? formatClock(new Date(p.prayer_time), p.timezone || "UTC", locale) : "";
  const minutes = p.minutes !== undefined ? new Intl.NumberFormat(locale).format(p.minutes) : "";
  const vars = { prayer: p.prayer_label || PRAYER_LABELS[lang]?.[p.prayer] || "", time, minutes, location: p.location || "", title: p.title || "", body: p.body || "", manage_url: manageUrl, ...Object.fromEntries(Object.entries(extraVars).filter(([k]) => !k.startsWith("_"))) };
  const tpl = pick(templates) || { title: p.title || "Al Ahsan Namaz Portal", body: p.body || "" };
  const out = { title: renderTemplate(tpl.title, vars), body: renderTemplate(tpl.body, vars), link: extraVars.respond_url || p.link || "/namaz" };
  if (extraVars._token) out.token = extraVars._token;
  const et = pick(emailTemplates);
  if (et) {
    const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
    const htmlVars = Object.fromEntries(Object.entries(vars).map(([k, v]) => [k, k === "manage_url" || k.endsWith("_url") ? v : esc(v)]));
    out.subject = renderTemplate(et.subject, vars);
    out.html = renderTemplate(et.html_body, htmlVars);
    out.text = renderTemplate(et.text_body || et.subject, vars);
  } else {
    out.subject = out.title;
    out.text = `${out.body}\n\n${manageUrl}`;
  }
  return out;
}

/** Outcome after a send attempt → job update. Permanent errors are not retried. */
export function nextJobState(job, result, now = new Date()) {
  // Daily email limit reached: wait for the next day without using up an attempt.
  if (result.defer_until) return { status: "retry", last_error: result.error, locked_at: null, next_attempt_at: result.defer_until, attempts: Math.max(0, (job.attempts || 1) - 1) };
  if (result.ok) return { status: "sent", sent_at: now.toISOString(), last_error: null, locked_at: null };
  if (result.skipped) return { status: "skipped", last_error: result.error, locked_at: null };
  if (result.permanent || job.attempts >= job.max_attempts) return { status: "failed", last_error: result.error, locked_at: null };
  return {
    status: "retry", last_error: result.error, locked_at: null,
    next_attempt_at: new Date(now.getTime() + backoffMinutes(job.attempts) * 60000).toISOString(),
  };
}

/**
 * Process one claimed job.
 * deps: { getContext(job) -> {prefs, profile, emailVerified, global, email, pushSubs},
 *         send: { in_app, email, push }, templates, emailTemplates, manageUrl, now }
 * Returns { update, logs: [...] } — the caller writes them.
 */
export async function processJob(job, deps) {
  const now = deps.now || new Date();
  const ctx = await deps.getContext(job);
  const reason = skipReason(job, { ...ctx, now });
  if (reason) {
    return { update: nextJobState(job, { skipped: true, error: reason }, now), logs: [{ status: "skipped", error: reason, provider: null }] };
  }
  const extraVars = deps.extraVars ? await deps.extraVars(job, ctx) : {};
  // Admin-rule messages bring their own renderer; everything else uses the templates.
  const msg = (deps.render ? await deps.render(job, ctx) : null) || renderJob(job, { ...deps, extraVars });
  let result;
  try {
    result = await deps.send[job.channel](job, msg, ctx);
  } catch (e) {
    result = { ok: false, error: String(e?.message || e) };
  }
  const logs = (result.logs && result.logs.length ? result.logs : [{
    status: result.ok ? "sent" : result.skipped || result.defer_until ? "skipped" : "failed", provider: result.provider || null, provider_message_id: result.id || null,
    provider_status: result.status || null, error: result.ok ? null : result.error,
  }]);
  return { update: nextJobState(job, result, now), logs };
}

export { zonedParts };

// ---------- Bell inbox (chat-style) ----------
/** Channel name shown in the inbox ("কীভাবে এসেছে"). */
export const INBOX_VIA = { push: "push", email: "gmail", in_app: "in_app" };

/**
 * One inbox message per reminder per user: the same reminder going out on push,
 * Gmail and in-app shares this key, so the inbox shows it once with every channel.
 */
export function inboxKey(job) {
  if (!job?.user_id) return null;
  const p = job.payload || {};
  if (p.dedupe) return `${job.user_id}:${p.dedupe}`;
  const k = String(job.idempotency_key || "");
  const prefix = `${job.user_id}:${job.channel}:`;
  if (k.startsWith(prefix)) return `${job.user_id}:${k.slice(prefix.length)}`;
  if (k) return `${job.user_id}:${k}`;
  return job.id ? `job:${job.id}` : null;
}

/** Small, non-secret facts the inbox uses (which prayer, which day, adhan or not). */
export function inboxMeta(job) {
  const p = job?.payload || {};
  const out = { kind: job?.kind || "message" };
  if (p.prayer) out.prayer = String(p.prayer);
  if (p.prayer_key) out.prayer_key = String(p.prayer_key);
  if (p.date) out.date = String(p.date);
  if (p.adhan) out.adhan = true;
  if (p.announcement_id) out.announcement_id = String(p.announcement_id);
  if (p.stage) out.stage = String(p.stage);
  if (p.important) out.important = true;
  if (p.period) out.period = String(p.period);
  return out;
}

/**
 * Inbox buttons: only portal links (relative "/namaz…", or the site's own URL made
 * relative) and https links; at most three, labels trimmed.
 */
export function inboxActions(list = [], siteUrl = "") {
  const base = String(siteUrl || "").replace(/\/$/, "");
  const out = [];
  for (const a of Array.isArray(list) ? list : []) {
    if (!a || out.length >= 3) continue;
    const label = String(a.label || "").trim().slice(0, 60);
    let url = String(a.url || "").trim();
    if (!label || !url) continue;
    if (base && url.startsWith(`${base}/`)) url = url.slice(base.length);
    const portal = /^\/(?!\/)/.test(url);
    if (!portal && !/^https:\/\//i.test(url)) continue;
    out.push({ label, url: url.slice(0, 2000), ...(a.kind ? { kind: String(a.kind) } : {}) });
  }
  return out;
}
