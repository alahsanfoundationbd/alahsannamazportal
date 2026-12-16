// =====================================================================
// Al Ahsan Namaz Portal — নামাজের হাজিরা (attendance), pure JavaScript.
// The super admin decides when attendance messages go (a fixed clock time,
// or minutes from the jamaat / waqt), on which weekdays, how many times and
// by push and/or Gmail. Each message asks one question with three answers:
//   prayed (নামাজ পড়েছি) · not_prayed (নামাজ পড়িনি) · qada (কাজা আদায় করেছি)
// The answer gets a reply the admin writes: শুকরিয়া for "prayed", নসিহত for
// the other two. No I/O here; shared by the Edge Functions and the tests.
// =====================================================================
import { PRAYER_LABELS, addDays, computeDay, formatClock, renderTemplate, zonedDateString, zonedTimeToInstant } from "./prayerCore.js";
import { jamaatTimesForDay, mosqueForDate } from "./jamaatCore.js";
import { DEFAULT_EMAIL_BRAND, brandedEmailHtml } from "./emailBrand.js";

export const ATT_PRAYERS = ["fajr", "dhuhr", "asr", "maghrib", "isha", "jumuah"];
export const ATT_TIMINGS = ["fixed", "jamaat", "waqt"];
export const ATT_CHANNELS = ["push", "email"];
/** The four answers of the question (web, email, push and Telegram): জামাতে · একা · এখনো পড়িনি · কাযা. */
export const ATT_RESPONSES = ["jamaat", "alone", "not_prayed", "qada"];
/** Every answer the database keeps ("prayed" = older answers, before জামাতে/একা). */
export const ATT_ALL_RESPONSES = ["jamaat", "alone", "prayed", "not_prayed", "qada"];
/** Reply settings (শুকরিয়া / নসিহত) are per outcome: জামাতে and একা share the "prayed" reply. */
export const REPLY_KEYS = ["prayed", "not_prayed", "qada"];
export const replyKeyOf = (r) => (r === "jamaat" || r === "alone" || r === "prayed" ? "prayed" : r === "qada" ? "qada" : "not_prayed");
/** Signed-token actions for the answers. */
export const ATT_ACTIONS = { jamaat: "att_jamaat", alone: "att_alone", prayed: "att_prayed", not_prayed: "att_not_prayed", qada: "att_qada" };
export const ATT_ACTION_TO_RESPONSE = { att_jamaat: "jamaat", att_alone: "alone", att_prayed: "prayed", att_not_prayed: "not_prayed", att_qada: "qada" };
export const ATT_LABELS = {
  bn: { jamaat: "জামাতে পড়েছি", alone: "একা পড়েছি", prayed: "নামাজ পড়েছি", not_prayed: "এখনো পড়িনি", qada: "কাযা আদায় করেছি" },
  en: { jamaat: "Prayed in jamaat", alone: "Prayed alone", prayed: "I prayed", not_prayed: "Not yet", qada: "Made it up (qada)" },
};
export const ATT_COLORS = { jamaat: "#1E5FAF", alone: "#4A90E2", prayed: "#4A90E2", not_prayed: "#b91c1c", qada: "#475569" };
const BD_TZ = "Asia/Dhaka";

const int = (v, lo, hi, fallback) => {
  const n = Number(v);
  return v !== null && v !== "" && v !== undefined && Number.isFinite(n) ? Math.min(hi, Math.max(lo, Math.round(n))) : fallback;
};
const str = (v, max) => String(v ?? "").trim().slice(0, max);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
export const isClock = (s) => /^([01]\d|2[0-3]):[0-5]\d$/.test(String(s ?? ""));

/** Clean copy of a schedule (DB row or admin form). */
export function normalizeSchedule(s = {}) {
  const channels = [...new Set((Array.isArray(s.channels) ? s.channels : []).filter((c) => ATT_CHANNELS.includes(c)))];
  const weekdays = [...new Set((Array.isArray(s.weekdays) ? s.weekdays : [0, 1, 2, 3, 4, 5, 6]).map(Number).filter((d) => d >= 0 && d <= 6))].sort();
  const prayer = ATT_PRAYERS.includes(s.prayer) ? s.prayer : "fajr";
  return {
    id: s.id || null,
    prayer,
    timing: ATT_TIMINGS.includes(s.timing) ? s.timing : "jamaat",
    fixed_time: isClock(s.fixed_time) ? s.fixed_time : null,
    offset_minutes: int(s.offset_minutes, -240, 600, 0),
    repeat_count: int(s.repeat_count, 1, 12, 1),
    repeat_interval_minutes: int(s.repeat_interval_minutes, 1, 240, 15),
    // Jumu'ah is only on Fridays.
    weekdays: prayer === "jumuah" ? [5] : (weekdays.length ? weekdays : [0, 1, 2, 3, 4, 5, 6]),
    channels: channels.length ? channels : ["push"],
    title: str(s.title, 120),
    body: str(s.body, 1000),
    email_subject: str(s.email_subject, 160),
    is_active: s.is_active !== false,
    version: int(s.version, 1, 1e9, 1),
  };
}

/** Problems with a schedule form, in Bangla (empty = valid). */
export function validateSchedule(s = {}) {
  const errs = [];
  if (!ATT_PRAYERS.includes(s.prayer)) errs.push("ওয়াক্ত বাছাই করুন");
  if (!ATT_TIMINGS.includes(s.timing)) errs.push("কখন যাবে বাছাই করুন");
  if (s.timing === "fixed" && !isClock(s.fixed_time)) errs.push("নির্দিষ্ট সময় ২৪ ঘণ্টা ধরনে দিন, যেমন 13:45");
  const off = Number(s.offset_minutes);
  if (s.timing !== "fixed" && (!Number.isFinite(off) || off < -240 || off > 600)) errs.push("মিনিট −২৪০ থেকে +৬০০ এর মধ্যে দিন");
  const rc = Number(s.repeat_count);
  if (!(rc >= 1 && rc <= 12)) errs.push("দিনে কতবার: ১ থেকে ১২");
  if (rc > 1 && !(Number(s.repeat_interval_minutes) >= 1 && Number(s.repeat_interval_minutes) <= 240)) errs.push("কত মিনিট পরপর: ১ থেকে ২৪০");
  if (!(Array.isArray(s.channels) && s.channels.some((c) => ATT_CHANNELS.includes(c)))) errs.push("নোটিফিকেশন বা জিমেইল, অন্তত একটি বাছাই করুন");
  if (s.prayer !== "jumuah" && !(Array.isArray(s.weekdays) && s.weekdays.length)) errs.push("অন্তত একটি দিন বাছাই করুন");
  if (!str(s.title, 120)) errs.push("শিরোনাম লিখুন");
  if (!str(s.body, 1000)) errs.push("মূল লেখা লিখুন");
  return errs;
}

/** Minutes after the base time for each message of a schedule. */
export const scheduleOffsets = (s) => {
  const n = normalizeSchedule(s);
  return Array.from({ length: n.repeat_count }, (_, i) => (n.timing === "fixed" ? 0 : n.offset_minutes) + i * n.repeat_interval_minutes);
};

/** Schedules that run on a weekday (0 = Sunday … 5 = Friday). On Fridays a Jumu'ah schedule replaces Dhuhr ones. */
export function schedulesForDay(schedules = [], weekday) {
  const active = (schedules || []).map(normalizeSchedule).filter((s) => s.is_active && s.weekdays.includes(weekday));
  const hasJumuah = weekday === 5 && active.some((s) => s.prayer === "jumuah");
  return active.filter((s) => !(hasJumuah && s.prayer === "dhuhr"));
}

/**
 * Queue rows for one user, inside [now - grace, now + lookahead]. Uses that
 * day's real prayer and jamaat times (the user's mosque, or the default one).
 * @param {any} adhan
 * @param {{ user: any, prefs?: any, schedules?: any[], channels?: string[], location: any, settings?: any, overrides?: any[], mosque?: any, calendar?: any[], now?: Date, lookaheadHours?: number, graceMinutes?: number }} opts
 * @returns {any[]}
 */
export function planAttendanceJobsForUser(adhan, { user, prefs, schedules = [], channels = [], location, settings = {}, overrides = [], mosque = null, calendar = [], now = new Date(), lookaheadHours = 6, graceMinutes = 2 }) {
  if (!location || !user?.id) return [];
  const usable = channels.filter((c) => ATT_CHANNELS.includes(c));
  if (!usable.length) return [];
  const tz = settings?.timezone_override || location.timezone || BD_TZ;
  const from = now.getTime() - graceMinutes * 60000;
  const to = now.getTime() + lookaheadHours * 3600000;
  const today = zonedDateString(now, tz);
  const lang = prefs?.language === "en" ? "en" : "bn";
  const rows = [];
  for (const date of [addDays(today, -1), today, addDays(today, 1)]) {
    const [y, m, d] = date.split("-").map(Number);
    const weekday = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
    const day = schedulesForDay(schedules, weekday);
    if (!day.length) continue;
    const times = computeDay(adhan, { latitude: location.latitude, longitude: location.longitude, date, settings, overrides, timeZone: tz, locationKey: location.location_key || null });
    const dayMosque = mosqueForDate(mosque, calendar, date);
    const jt = dayMosque ? jamaatTimesForDay({ times, date, timeZone: tz, weekday, custom: {}, mosque: dayMosque }) : {};
    for (const s of day) {
      const key = s.prayer === "jumuah" ? "dhuhr" : s.prayer;
      let base = null;
      if (s.timing === "fixed") { const [hh, mm] = s.fixed_time.split(":").map(Number); base = zonedTimeToInstant(y, m, d, hh, mm, tz); }
      else if (s.timing === "jamaat") base = jt[key] || times[key] || null; // no mosque time → the waqt
      else base = times[key] || null;
      if (!base) continue;
      const prayerTime = (s.timing === "jamaat" && jt[key]) || times[key] || base;
      const chans = s.channels.filter((c) => usable.includes(c));
      scheduleOffsets(s).forEach((minutes, i) => {
        const at = new Date(base.getTime() + minutes * 60000);
        if (at.getTime() < from || at.getTime() > to) return;
        for (const channel of chans) {
          rows.push({
            user_id: user.id, channel, kind: "attendance", template_key: "attendance", scheduled_at: at.toISOString(), max_attempts: 3,
            idempotency_key: `${user.id}:${channel}:att:${s.id}:v${s.version}:${date}:${i}`,
            payload: {
              schedule_id: s.id, version: s.version, prayer: s.prayer, date, timezone: tz, timing: s.timing,
              prayer_time: prayerTime.toISOString(), minutes, step: i + 1, total: s.repeat_count, language: lang,
              location: (s.timing === "jamaat" && dayMosque?.name) || location.label || location.city || "",
              tag: `att:${date}:${s.prayer}`,
            },
          });
        }
      });
    }
  }
  return rows;
}

/** Template variables ({{prayer}}, {{time}}, {{date}}, {{location}}). */
export function attendanceVars(payload = {}, lang = "bn") {
  const locale = lang === "en" ? "en-GB" : "bn-BD";
  const p = payload || {};
  return {
    prayer: PRAYER_LABELS[lang]?.[p.prayer] || PRAYER_LABELS.bn[p.prayer] || "",
    time: p.prayer_time ? formatClock(new Date(p.prayer_time), p.timezone || BD_TZ, locale) : "",
    date: p.date || "",
    location: p.location || "",
  };
}

export const DEFAULT_REPLIES = {
  prayed: { enabled: true, channels: ["email", "push"], title: "আলহামদুলিল্লাহ! {{prayer}} আদায় করেছেন", body: "আসসালামু আলাইকুম। আজকের {{prayer}} নামাজ আদায় করার জন্য আল্লাহর শুকরিয়া। আল্লাহ আপনার নামাজ কবুল করুন।", nasihat: "", email_subject: "জাযাকাল্লাহু খাইরান — {{prayer}} আদায় করেছেন" },
  not_prayed: { enabled: true, channels: ["email", "push"], title: "{{prayer}} এখনো বাকি — সময় থাকতে আদায় করে নিন", body: "আসসালামু আলাইকুম। আজকের {{prayer}} নামাজ এখনো পড়া হয়নি। ওয়াক্ত থাকতে আদায় করে নিন।", nasihat: "", email_subject: "নসিহত: {{prayer}} নামাজ যেন ছুটে না যায়" },
  qada: { enabled: true, channels: ["email", "push"], title: "কাজা আদায় করেছেন — আল্লাহ কবুল করুন", body: "আসসালামু আলাইকুম। {{prayer}} কাজা আদায় করেছেন। পরের ওয়াক্তগুলো সময়মতো আদায়ের নিয়ত করুন।", nasihat: "", email_subject: "নসিহত: কাজা আদায় করেছেন, এবার সময়মতো" },
};

/** Admin reply settings with defaults filled in. */
export function normalizeReplies(raw = {}) {
  const out = {};
  for (const r of REPLY_KEYS) {
    const v = { ...DEFAULT_REPLIES[r], ...((raw && raw[r]) || {}) };
    const ch = [...new Set((Array.isArray(v.channels) ? v.channels : []).filter((c) => ATT_CHANNELS.includes(c)))];
    out[r] = { enabled: v.enabled !== false, channels: ch, title: str(v.title, 160), body: str(v.body, 2000), nasihat: str(v.nasihat, 2000), email_subject: str(v.email_subject, 160) };
  }
  return out;
}

function emailHtml(brand, { title, body, nasihat, buttons = [], links = [], lang, accent }) {
  const b = { ...DEFAULT_EMAIL_BRAND, ...(brand || {}) };
  const para = (s) => esc(s).replace(/\n/g, "<br>");
  const btn = buttons.map((x) => `<a href="${esc(x.href)}" style="display:inline-block;margin:4px 6px 4px 0;padding:11px 18px;border-radius:8px;background:${x.color || b.accent};color:#fff;text-decoration:none;font-weight:600">${esc(x.label)}</a>`).join("");
  const content = `<h2 style="margin:0 0 10px;font-size:20px;line-height:1.4;color:#111827">${esc(title)}</h2>
<p style="margin:0 0 12px;font-size:15px;line-height:1.7">${para(body)}</p>
${nasihat ? `<div style="margin:12px 0;padding:12px 14px;background:#f8fafc;border-left:4px solid ${accent || b.accent};border-radius:6px;font-size:14px;line-height:1.7">${para(nasihat)}</div>` : ""}
${btn ? `<div style="margin-top:14px">${btn}</div>` : ""}`;
  return brandedEmailHtml(b, { contentHtml: content, links, lang });
}

/**
 * The attendance question. actionUrls: { prayed, not_prayed, qada } signed links.
 * Returns { title, body, subject, html, text, buttons }.
 */
/**
 * @param {any} schedule @param {any} [payload]
 * @param {{ actionUrls?: Record<string,string>, brand?: any, unsubscribeUrl?: string, manageUrl?: string }} [opts]
 */
export function renderAttendanceMessage(schedule, payload = {}, { actionUrls = {}, brand = null, unsubscribeUrl = "", manageUrl = "" } = {}) {
  const s = normalizeSchedule(schedule);
  const lang = payload?.language === "en" ? "en" : "bn";
  const vars = attendanceVars(payload, lang);
  const title = renderTemplate(s.title, vars) || (lang === "en" ? "Prayer attendance" : "নামাজের হাজিরা");
  const body = renderTemplate(s.body, vars);
  const subject = renderTemplate(s.email_subject, vars) || title;
  const buttons = ATT_RESPONSES.map((r) => ({ response: r, label: ATT_LABELS[lang][r], href: actionUrls[r] || "", color: ATT_COLORS[r] })).filter((b) => b.href);
  const links = [
    unsubscribeUrl ? { label: lang === "en" ? "Stop these emails" : "এই ইমেইল আর চাই না (ইমেইল বন্ধ করুন)", href: unsubscribeUrl } : null,
    manageUrl ? { label: lang === "en" ? "Reminder settings" : "রিমাইন্ডার সেটিংস", href: manageUrl } : null,
  ].filter(Boolean);
  const html = emailHtml(brand, { title, body, buttons, links, lang });
  const text = [title, "", body, "", ...buttons.map((b) => `${b.label}: ${b.href}`)].join("\n").trim();
  return { title, body, subject, html, text, buttons };
}

/** The reply after an answer (শুকরিয়া / নসিহত). */
/**
 * @param {any} replies @param {any} [payload]
 * @param {{ brand?: any, siteUrl?: string, manageUrl?: string }} [opts]
 */
export function renderAttendanceReply(replies, payload = {}, { brand = null, siteUrl = "", manageUrl = "" } = {}) {
  const all = normalizeReplies(replies);
  const answer = ATT_ALL_RESPONSES.includes(payload?.response) ? payload.response : "prayed";
  const r = replyKeyOf(answer);
  const cfg = all[r];
  const lang = payload?.language === "en" ? "en" : "bn";
  const vars = attendanceVars(payload, lang);
  const title = renderTemplate(cfg.title, vars) || ATT_LABELS[lang][r];
  const body = renderTemplate(cfg.body, vars);
  const nasihat = renderTemplate(cfg.nasihat, vars);
  const subject = renderTemplate(cfg.email_subject, vars) || title;
  const links = [
    siteUrl ? { label: lang === "en" ? "My prayer tracker" : "আমার নামাজ ট্র্যাকার", href: `${siteUrl}/namaz/tracker` } : null,
    manageUrl ? { label: lang === "en" ? "Reminder settings" : "রিমাইন্ডার সেটিংস", href: manageUrl } : null,
  ].filter(Boolean);
  const html = emailHtml(brand, { title, body, nasihat, links, lang, accent: ATT_COLORS[r] });
  const text = [title, "", body, nasihat ? `\n${nasihat}` : ""].join("\n").trim();
  return { title, body: nasihat ? `${body}\n\n${nasihat}`.trim() : body, subject, html, text, response: answer };
}

/** Push buttons (browsers show two): জামাতে + একা. Tapping the notification opens all four. */
export function attendancePushActions(tokens = {}, lang = "bn") {
  const actions = []; const respond = {};
  for (const r of ["jamaat", "alone"]) {
    const a = ATT_ACTIONS[r];
    if (!tokens[r]) continue;
    actions.push({ action: a, title: ATT_LABELS[lang][r] });
    respond[a] = tokens[r];
  }
  return { actions, respond };
}

/** The portal page the notification opens: the three-answer pop-up. */
export const attendanceOpenUrl = (payload = {}) => `/namaz?attend=${payload.prayer || ""}&d=${payload.date || ""}`;

/** Tracker status an answer writes (Jumu'ah is the Dhuhr slot). */
export function trackerFor(response, current = null) {
  if (response === "jamaat") return "jamaat";
  if (response === "alone") return current === "late" ? "late" : "on_time";
  if (response === "prayed") return ["jamaat", "on_time", "late"].includes(current) ? current : "on_time";
  return response === "qada" ? "qada" : "missed";
}

/** Today's date in Dhaka (answers from links are bound to the message date instead). */
export const dhakaToday = (now = new Date()) => zonedDateString(now, BD_TZ);
