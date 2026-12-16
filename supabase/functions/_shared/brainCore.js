// =====================================================================
// Al Ahsan Namaz Portal — the central brain (মূল মস্তিষ্ক).
// Pure JavaScript shared by the Edge Functions, the React app and the tests.
//
// For every user and every waqt the brain decides, step by step:
//   1. the message stream from the start of the waqt until the jamaat
//      (Maghrib: from 30 minutes before the waqt), with a different text at
//      every step and the adhan at the adhan time;
//   2. the attendance question ("নামাজ আদায় করেছেন কি?") after the jamaat;
//   3. a gentle last call before the waqt ends, and a caring alert when the
//      prayer was missed — only when the user has not marked it prayed.
// It adapts to each person: prayers a user often misses get more help,
// quiet hours and sleep/sick modes reduce or stop messages, and travel mode
// follows the user's current location and adds the qasr reminder.
// The admin sets how many messages go out per waqt (e.g. 15 for Dhuhr).
// =====================================================================
import { PRAYER_LABELS, addDays, computeDay, formatClock, zonedDateString, zonedParts, zonedTimeToInstant } from "./prayerCore.js";
import { adhanTimesForDay, isValidJamaatSpec, jamaatTimesForDay, mosqueForDate } from "./jamaatCore.js";
import { waqtEnd } from "./ruleCore.js";

export const BRAIN_PRAYERS = ["fajr", "dhuhr", "asr", "maghrib", "isha"];
/** Every job kind the brain plans. */
export const BRAIN_KINDS = ["brain_step", "brain_ask", "brain_last_call", "brain_missed", "brain_report", "brain_custom", "brain_nasihat"];
/** Kinds that stop once the prayer is marked prayed (or answered). */
export const BRAIN_PRAYER_KINDS = ["brain_step", "brain_ask", "brain_last_call", "brain_missed", "brain_custom"];
export const BRAIN_STAGES = ["approach", "start", "prepare", "adhan", "remind", "urgent", "jamaat"];
export const USER_MODES = ["normal", "sleep", "travel", "sick"];
export const QUIET_LEVELS = ["reduce", "mute"];
export const MAX_STEPS = 30;
/** Stages a "reduce" setting keeps (the essentials). */
export const ESSENTIAL_STAGES = ["start", "approach", "adhan", "jamaat"];

export const DEFAULT_BRAIN = Object.freeze({
  enabled: true,
  /** Total messages from the start of the waqt until the jamaat. */
  steps: { fajr: 10, dhuhr: 15, asr: 10, maghrib: 6, isha: 12 },
  /** Maghrib: the stream starts this long before the waqt. */
  maghrib_lead_minutes: 30,
  /** Never closer than this between two messages. */
  min_gap_minutes: 3,
  /** Prayers a user often misses get this many extra messages. */
  weak_boost: 4,
  /** Share of missed answers (last 30 days) that marks a prayer "weak". */
  weak_threshold: 0.35,
  /** Ask "did you pray?" this long after the jamaat (or after the waqt starts when no jamaat). */
  ask_after_minutes: 20,
  /** Gentle last call this long before the waqt ends. */
  last_call_minutes: 30,
  /** Caring alert after the waqt ended without a prayed mark. */
  missed_alert: true,
  /** Also send the missed alert to Gmail. */
  missed_email: true,
  /** Weekly (Friday evening) and monthly (1st morning) progress reports. */
  weekly_report: true,
  monthly_report: true,
  /** Parallel dispatcher workers (each runs every 10 seconds). */
  dispatch_shards: 1,
});

const clampInt = (v, lo, hi, d) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d;
};

/** Admin brain settings with defaults filled in and limits applied. */
export function normalizeBrain(raw = {}) {
  const r = raw && typeof raw === "object" ? raw : {};
  const steps = {};
  for (const p of BRAIN_PRAYERS) steps[p] = clampInt(r.steps?.[p], 1, MAX_STEPS, DEFAULT_BRAIN.steps[p]);
  return {
    enabled: r.enabled !== false,
    steps,
    maghrib_lead_minutes: clampInt(r.maghrib_lead_minutes, 0, 90, DEFAULT_BRAIN.maghrib_lead_minutes),
    min_gap_minutes: clampInt(r.min_gap_minutes, 1, 30, DEFAULT_BRAIN.min_gap_minutes),
    weak_boost: clampInt(r.weak_boost, 0, 10, DEFAULT_BRAIN.weak_boost),
    weak_threshold: Math.min(1, Math.max(0.05, Number.isFinite(Number(r.weak_threshold)) ? Number(r.weak_threshold) : DEFAULT_BRAIN.weak_threshold)),
    ask_after_minutes: clampInt(r.ask_after_minutes, 0, 120, DEFAULT_BRAIN.ask_after_minutes),
    last_call_minutes: clampInt(r.last_call_minutes, 5, 120, DEFAULT_BRAIN.last_call_minutes),
    missed_alert: r.missed_alert !== false,
    missed_email: r.missed_email !== false,
    weekly_report: r.weekly_report !== false,
    monthly_report: r.monthly_report !== false,
    dispatch_shards: clampInt(r.dispatch_shards, 1, 16, DEFAULT_BRAIN.dispatch_shards),
  };
}

// ---------- the user's own mosque and jamaat calendar ----------
const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s ?? ""));
export const SCHEDULE_PRAYERS = ["fajr", "dhuhr", "asr", "maghrib", "isha", "jumuah"];

/** Is a personal schedule row valid? Returns an error string or null. */
export function validatePersonalSchedule(s = {}) {
  if (!SCHEDULE_PRAYERS.includes(s.prayer)) return "ওয়াক্ত বাছাই করুন";
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(String(s.jamaat_time || ""))) return "জামাতের সময় দিন (যেমন ২০:৩০)";
  if (!isDate(s.start_date)) return "শুরুর তারিখ দিন";
  if (s.end_date && !isDate(s.end_date)) return "শেষের তারিখ সঠিক নয়";
  if (s.end_date && s.end_date < s.start_date) return "শেষের তারিখ শুরুর তারিখের আগে হতে পারে না";
  return null;
}

/** The last day of the month of a YYYY-MM-DD date ("মাসের শেষ পর্যন্ত"). */
export function endOfMonth(date) {
  const [y, m] = String(date).split("-").map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return `${y}-${String(m).padStart(2, "0")}-${String(last).padStart(2, "0")}`;
}

/** The user's own jamaat times for one date: per prayer, the schedule that starts latest (then the newest) wins. */
export function personalTimesForDate(schedules = [], date) {
  const out = {};
  const rows = [...(schedules || [])]
    .filter((s) => s && s.is_active !== false && isDate(s.start_date) && s.start_date <= date && (!s.end_date || s.end_date >= date) && isValidJamaatSpec(s.jamaat_time))
    .sort((a, b) => String(a.start_date).localeCompare(String(b.start_date)) || String(a.created_at || "").localeCompare(String(b.created_at || "")));
  for (const s of rows) out[s.prayer] = String(s.jamaat_time).trim();
  return out;
}

/**
 * The mosque in force for one date: the admin's mosque (and its calendar),
 * with the user's own schedules on top. A user with no mosque but with own
 * schedules gets a "personal" mosque named after their own mosque name.
 */
export function userMosqueForDate({ mosque = null, calendar = [], schedules = [], ownName = "" } = {}, date) {
  const base = mosqueForDate(mosque, calendar, date);
  const own = personalTimesForDate(schedules, date);
  if (!Object.keys(own).length) return base ? { ...base, name: ownName || base.name } : (ownName ? { id: "personal", name: ownName, jamaat_times: {}, adhan_times: {} } : null);
  const b = base || { id: "personal", name: ownName || "", jamaat_times: {}, adhan_times: {} };
  return { ...b, name: ownName || b.name, jamaat_times: { ...(b.jamaat_times || {}), ...own }, personal: Object.keys(own) };
}

// ---------- learning: which prayers does this user tend to miss? ----------
/**
 * Per-prayer picture of the last `days` days from tracker rows
 * ({prayer_date, prayer, status}). A prayer is "weak" when the share of
 * missed/qada marks reaches the threshold (at least 4 marks needed).
 */
export function learnProfile(rows = [], { today, days = 30, threshold = DEFAULT_BRAIN.weak_threshold } = {}) {
  const from = today ? addDays(today, -days) : null;
  const per = Object.fromEntries(BRAIN_PRAYERS.map((p) => [p, { marked: 0, prayed: 0, missed: 0, rate: null, weak: false }]));
  for (const r of rows || []) {
    if (!per[r.prayer]) continue;
    const d = String(r.prayer_date).slice(0, 10);
    if (from && (d < from || d >= today)) continue;
    const s = per[r.prayer];
    s.marked++;
    if (["on_time", "late", "jamaat"].includes(r.status)) s.prayed++;
    else s.missed++;
  }
  for (const p of BRAIN_PRAYERS) {
    const s = per[p];
    s.rate = s.marked ? s.prayed / s.marked : null;
    s.weak = s.marked >= 4 && s.missed / s.marked >= threshold;
  }
  return { prayers: per, weak: BRAIN_PRAYERS.filter((p) => per[p].weak) };
}

/** Consecutive full days (all five prayed) ending yesterday or today. */
export function streaks(rows = [], today) {
  const full = new Map();
  for (const r of rows || []) {
    if (!["on_time", "late", "jamaat"].includes(r.status) || !BRAIN_PRAYERS.includes(r.prayer)) continue;
    const d = String(r.prayer_date).slice(0, 10);
    full.set(d, (full.get(d) || new Set()).add(r.prayer));
  }
  const isFull = (d) => (full.get(d)?.size || 0) === 5;
  let current = 0;
  let d = isFull(today) ? today : addDays(today, -1);
  while (isFull(d)) { current++; d = addDays(d, -1); }
  const daysFull = [...full.keys()].filter(isFull).sort();
  let best = 0, run = 0, prev = null;
  for (const x of daysFull) { run = prev && addDays(prev, 1) === x ? run + 1 : 1; best = Math.max(best, run); prev = x; }
  return { current, best: Math.max(best, current), fullDays: daysFull.length };
}

// ---------- quiet hours and modes ----------
const toMin = (s) => { const m = /^(\d{1,2}):(\d{2})$/.exec(String(s || "")); return m ? Number(m[1]) * 60 + Number(m[2]) : null; };

/** The user's state in force at `now` (an expired mode falls back to normal). */
export function activeState(state = {}, now = new Date()) {
  const s = state || {};
  const until = s.mode_until ? new Date(s.mode_until) : null;
  const expired = until && !Number.isNaN(until.getTime()) && until.getTime() <= now.getTime();
  const mode = !expired && USER_MODES.includes(s.mode) ? s.mode : "normal";
  return {
    mode,
    mode_level: QUIET_LEVELS.includes(s.mode_level) ? s.mode_level : "reduce",
    quiet_enabled: Boolean(s.quiet_enabled) && toMin(s.quiet_start) !== null && toMin(s.quiet_end) !== null,
    quiet_start: s.quiet_start || "23:00",
    quiet_end: s.quiet_end || "04:30",
    quiet_level: QUIET_LEVELS.includes(s.quiet_level) ? s.quiet_level : "reduce",
  };
}

/** Is an instant inside the user's quiet hours (window may cross midnight)? */
export function inQuietHours(state, at, timeZone) {
  const s = activeState(state, at);
  if (!s.quiet_enabled) return false;
  const p = zonedParts(at, timeZone);
  const m = p.hour * 60 + p.minute;
  const a = toMin(s.quiet_start), b = toMin(s.quiet_end);
  return a <= b ? m >= a && m < b : m >= a || m < b;
}

/**
 * Should a planned message still go, given the user's modes at send time?
 * Returns null (send) or a reason. Sleep/sick: "reduce" keeps the essentials,
 * "mute" stops everything. Sick mode never sends missed alerts.
 */
export function modeSkipReason({ kind, stage }, state, at, timeZone) {
  const s = activeState(state, at);
  const essential = kind === "brain_step" ? ESSENTIAL_STAGES.includes(stage) : kind === "brain_ask";
  if (s.mode === "sick" && (kind === "brain_missed" || kind === "brain_last_call")) return "অসুস্থতা মোড চালু";
  if (s.mode === "sleep" || s.mode === "sick") {
    if (s.mode_level === "mute") return s.mode === "sleep" ? "ঘুম মোড: নোটিফিকেশন বন্ধ" : "অসুস্থতা মোড: নোটিফিকেশন বন্ধ";
    if (!essential && kind !== "brain_report") return s.mode === "sleep" ? "ঘুম মোড: শুধু জরুরি বার্তা" : "অসুস্থতা মোড: শুধু জরুরি বার্তা";
  }
  if (inQuietHours(state, at, timeZone)) {
    if (s.quiet_level === "mute") return "কোয়াইট আওয়ার্স";
    if (!(kind === "brain_step" && stage === "adhan")) return "কোয়াইট আওয়ার্স: শুধু আজান";
  }
  return null;
}

// ---------- the message stream ----------
const minute = 60000;
const floorMin = (t) => Math.floor(t / minute) * minute;

/**
 * The step plan for one prayer. Returns [{ at: Date, stage, step, total, adhan }].
 * `total` messages are spread evenly from the start to the jamaat, at least
 * `minGap` minutes apart; the step closest to the adhan becomes the adhan step.
 */
export function stagePlan({ prayer, waqt, adhanAt = null, jamaatAt = null, end = null, total = 10, maghribLead = 30, minGap = 3 }) {
  if (!(waqt instanceof Date)) return [];
  const start = prayer === "maghrib" ? new Date(waqt.getTime() - maghribLead * minute) : waqt;
  let stop = jamaatAt instanceof Date ? jamaatAt : new Date(waqt.getTime() + (prayer === "maghrib" ? 10 : 45) * minute);
  if (end instanceof Date && stop > end) stop = end;
  if (stop.getTime() - start.getTime() < 5 * minute) stop = new Date(start.getTime() + 5 * minute);
  const span = stop.getTime() - start.getTime();
  const n = Math.max(1, Math.min(MAX_STEPS, Math.round(total), Math.floor(span / (minGap * minute)) + 1));
  const times = n === 1 ? [start.getTime()] : Array.from({ length: n }, (_, i) => floorMin(start.getTime() + (span * i) / (n - 1)));
  const adhan = adhanAt instanceof Date ? floorMin(Math.max(waqt.getTime(), Math.min(adhanAt.getTime(), stop.getTime()))) : floorMin(waqt.getTime());
  // The step nearest the adhan moves onto the adhan time (never the first or last when there are 3+).
  let ai = 0, best = Infinity;
  times.forEach((t, i) => { const d = Math.abs(t - adhan); if (d < best) { best = d; ai = i; } });
  if (n >= 3 && (ai === 0 || ai === n - 1) && prayer !== "maghrib") ai = ai === 0 ? 1 : n - 2;
  times[ai] = adhan;
  const urgentFrom = stop.getTime() - 15 * minute;
  const uniq = [...new Set(times)].sort((a, b) => a - b);
  return uniq.map((t, i) => {
    let stage;
    if (t === adhan) stage = "adhan";
    else if (i === uniq.length - 1 && jamaatAt) stage = "jamaat";
    else if (i === 0) stage = t < waqt.getTime() ? "approach" : "start";
    else if (t < adhan) stage = t < waqt.getTime() ? "approach" : "prepare";
    else stage = t >= urgentFrom ? "urgent" : "remind";
    return { at: new Date(t), stage, step: i + 1, total: uniq.length, adhan: stage === "adhan" };
  });
}

/** Small deterministic hash (FNV-1a) for message rotation. */
export function hash(s) {
  let h = 0x811c9dc5;
  for (const c of String(s)) { h ^= c.codePointAt(0); h = Math.imul(h, 0x01000193) >>> 0; }
  return h >>> 0;
}

/** Which content stages fit each step. */
const CONTENT_STAGES = {
  approach: ["prepare", "any"], start: ["prepare", "any"], prepare: ["prepare", "any"], adhan: ["adhan"],
  remind: ["jamaat", "any"], urgent: ["jamaat"], jamaat: ["jamaat"], ask: ["ask", "any"], last_call: ["missed", "any"],
  missed: ["missed"], prayed: ["prayed"], report: ["streak", "any"], travel: ["travel"],
};

/**
 * Pick a library text for a step, varying by user, day, prayer and step so the
 * same text does not repeat within a day's stream. `used` collects picked ids.
 */
export function pickContent(library = [], { userId = "", date = "", prayer = "", stage = "any", step = 0, used = new Set() } = {}) {
  const want = CONTENT_STAGES[stage] || ["any"];
  const fits = (x) => x && x.is_active !== false && want.includes(x.stage) && (!x.prayer || x.prayer === prayer);
  let pool = (library || []).filter(fits);
  if (!pool.length) pool = (library || []).filter((x) => x && x.is_active !== false && x.stage === "any");
  if (!pool.length) return null;
  const fresh = pool.filter((x) => !used.has(x.id));
  const list = fresh.length ? fresh : pool;
  const pick = list[hash(`${userId}|${date}|${prayer}|${stage}|${step}`) % list.length];
  used.add(pick.id);
  return pick;
}

const STAGE_TEXT = {
  bn: {
    approach: ["{prayer}-এর সময় ঘনিয়ে আসছে", "আর {until_waqt} মিনিট পর {prayer}-এর ওয়াক্ত শুরু। এখনই অজু করে প্রস্তুত হয়ে নিন।"],
    start: ["{prayer}-এর ওয়াক্ত শুরু হয়েছে", "প্রস্তুতি নিন।{jamaat_line}"],
    prepare: ["{prayer}-এর প্রস্তুতি", "জামাতের আর {left} মিনিট বাকি। কাজ গুছিয়ে অজু করে নিন।"],
    adhan: ["{prayer}-এর আজান", "হাইয়া আলাস সালাহ, নামাজের দিকে আসুন।{jamaat_line}"],
    remind: ["{prayer}: জামাতের আর {left} মিনিট", "সময় নষ্ট না করে মসজিদের দিকে রওনা দিন।"],
    urgent: ["{prayer}-এর জামাত শীঘ্রই", "আর মাত্র {left} মিনিট। এখনই রওনা দিন, জামাত যেন না ছোটে।"],
    jamaat: ["{prayer}-এর জামাত শুরু হচ্ছে", "জামাত এখন শুরু হচ্ছে{place_line}। আল্লাহ কবুল করুন।"],
    ask: ["নামাজ আদায় করেছেন কি?", "আজকের {prayer}-এর হাজিরা দিন। এক ট্যাপেই উত্তর দেওয়া যায়।"],
    last_call: ["{prayer}-এর ওয়াক্ত শেষ হয়ে আসছে", "আর প্রায় {left_waqt} মিনিট বাকি। এখনো না পড়ে থাকলে এখনই আদায় করে নিন।"],
    missed: ["{prayer} হয়তো ছুটে গেছে", "চিন্তা করবেন না, এখনই কাজা আদায় করে নিন। পরের ওয়াক্তে আবার নতুন করে শুরু করি, ইনশাআল্লাহ।"],
    travel: "সফরে আছেন: {prayer} কসর (২ রাকাত) আদায় করবেন।",
    nasihat: ["আজকের নসিহত ({step}/{total})", ""],
    jamaat_line: " জামাত {jamaat_time}-এ।",
    place_line: " {place}-এ",
  },
  en: {
    approach: ["{prayer} is near", "{prayer} begins in {until_waqt} minutes. Make wudu and get ready."],
    start: ["{prayer} time has begun", "Get ready.{jamaat_line}"],
    prepare: ["Getting ready for {prayer}", "{left} minutes to the jamaat. Wrap up and make wudu."],
    adhan: ["Adhan for {prayer}", "Hayya 'alas-salah, come to prayer.{jamaat_line}"],
    remind: ["{prayer}: {left} minutes to the jamaat", "Don't lose time, head to the mosque."],
    urgent: ["{prayer} jamaat is close", "Only {left} minutes left. Leave now so you don't miss it."],
    jamaat: ["{prayer} jamaat is starting", "The jamaat is starting{place_line}. May Allah accept it."],
    ask: ["Did you pray?", "Mark today's {prayer}. One tap is enough."],
    last_call: ["{prayer} time is ending", "About {left_waqt} minutes left. If you haven't prayed yet, pray now."],
    missed: ["{prayer} may have been missed", "Don't worry, make it up (qada) now. We start fresh at the next prayer, in sha Allah."],
    travel: "Travelling: pray {prayer} as qasr (2 rak'ah).",
    nasihat: ["Today's reminder ({step}/{total})", ""],
    jamaat_line: " Jamaat at {jamaat_time}.",
    place_line: " at {place}",
  },
};

const BN_DIGITS = "০১২৩৪৫৬৭৮৯";
const num = (n, lang) => (lang === "en" ? String(n) : String(n).replace(/\d/g, (d) => BN_DIGITS[Number(d)]));
/** {key} placeholders; keys may be Bangla ({ওয়াক্ত}, {সময়}, {মিনিট}). Unknown keys stay as written. */
// Keys are compared in NFC, so "য়" typed either way on a phone keyboard matches.
const fill = (s, v) => {
  const nv = {};
  for (const [k, x] of Object.entries(v || {})) nv[k.normalize("NFC")] = x;
  return String(s || "").replace(/\{\{?([^{}\s]{1,30})\}?\}/g, (all, k) => { const key = k.normalize("NFC"); return key in nv ? (nv[key] ?? "") : all; });
};

// ---------- the admin's message list (message_catalog) ----------
/** Catalog slugs of the brain's built-in texts, in the order the admin list shows them. */
export const CATALOG_STAGES = ["approach", "start", "prepare", "adhan", "remind", "urgent", "jamaat", "ask", "last_call", "missed", "nasihat"];
/** Daily nasihat defaults: 10 a day, 06:00 then every 90 minutes (Asia/Dhaka). */
export const NASIHAT_DEFAULT = { repeat_count: 10, fixed_time: "06:00", repeat_interval_minutes: 90 };
export const CATALOG_ANCHORS = ["waqt", "adhan", "jamaat", "waqt_end", "fixed"];
/** Placeholders every message text may use (shown in the admin list). */
export const PLACEHOLDERS = {
  bn: [["{ওয়াক্ত}", "নামাজের নাম"], ["{সময়}", "জামাত/ওয়াক্তের সময়"], ["{মিনিট}", "কত মিনিট বাকি"], ["{মসজিদ}", "মসজিদের নাম"]],
  en: [["{waqt}", "prayer name"], ["{time}", "jamaat / waqt time"], ["{minutes}", "minutes left"], ["{mosque}", "mosque name"]],
};
/** Built-in text of a stage ([title, body]) in a language. */
export const defaultStageText = (stage, lang = "bn") => {
  const t = STAGE_TEXT[lang === "en" ? "en" : "bn"][stage];
  return Array.isArray(t) ? t : null;
};

/**
 * Which text a stage uses for one prayer, from the admin's catalog rows.
 * Returns { off: true } when the admin turned the stage off, a row when one fits
 * (prayer-specific rows first; several fitting rows rotate by `seed`), or null
 * for the built-in text (no catalog, or the row was deleted).
 */
export function catalogText(catalog, stage, prayer, seed = "") {
  if (!Array.isArray(catalog) || !catalog.length) return null;
  const rows = catalog.filter((r) => r && r.kind !== "custom" && (r.stage || r.kind) === stage);
  // Once the list is set up (built-in rows saved), a stage the admin deleted is off.
  if (!rows.length) return catalog.some((r) => r && r.is_system) ? { off: true } : null;
  const active = rows.filter((r) => r.is_active !== false);
  const own = active.filter((r) => r.prayer && r.prayer === prayer);
  const general = active.filter((r) => !r.prayer);
  const pool = own.length ? own : general;
  if (!pool.length) {
    // Every fitting row is off: the stage is off for this prayer.
    const relevant = rows.filter((r) => !r.prayer || r.prayer === prayer);
    return relevant.length ? { off: true } : null;
  }
  return pool[hash(`${seed}|${stage}|${prayer}`) % pool.length];
}

/** Is a stage switched off for a prayer in the catalog? */
export const stageOff = (catalog, stage, prayer) => Boolean(catalogText(catalog, stage, prayer)?.off);

/**
 * Title and body for a brain message. The body is the stage line, then the
 * library text (ayah / hadith / nasihat) with its source, then the qasr note
 * in travel mode. No emoji: the same calm tone as the emails and the portal.
 * @param {any} [payload]
 * @param {any} [content]
 * @param {any[] | null} [catalog]
 */
export function renderBrainMessage(payload = {}, content = null, catalog = null) {
  const p = payload || {};
  const lang = p.language === "en" ? "en" : "bn";
  const T = STAGE_TEXT[lang];
  const stage = p.kind === "brain_step" ? p.stage : p.kind === "brain_custom" ? "custom" : String(p.kind || "").replace(/^brain_/, "");
  const lang0 = p.language === "en" ? "en" : "bn";
  const tz = p.timezone || "Asia/Dhaka";
  const locale = lang === "en" ? "en-GB" : "bn-BD";
  const at = p.at ? new Date(p.at) : null;
  const mins = (iso) => (iso && at ? Math.max(0, Math.round((new Date(iso).getTime() - at.getTime()) / minute)) : 0);
  const prayerName = PRAYER_LABELS[lang]?.[p.prayer_label_key || p.prayer] || p.prayer || "";
  const v = {
    prayer: prayerName,
    left: num(mins(p.jamaat_at), lang),
    until_waqt: num(mins(p.waqt_at), lang),
    left_waqt: num(mins(p.waqt_end), lang),
    jamaat_time: p.jamaat_at ? formatClock(new Date(p.jamaat_at), tz, locale) : "",
    place: p.place || "",
    step: num(p.step || 1, lang0),
    total: num(p.total || 1, lang0),
  };
  v.jamaat_line = p.jamaat_at ? fill(T.jamaat_line, v) : "";
  v.place_line = p.place ? fill(T.place_line, v) : "";
  // The admin's short placeholders: {ওয়াক্ত} {সময়} {মিনিট} {মসজিদ} (and the English ones).
  const minutesFor = stage === "approach" ? v.until_waqt : stage === "last_call" ? v.left_waqt
    : p.jamaat_at ? v.left : p.waqt_end ? v.left_waqt : v.until_waqt;
  const timeIso = p.jamaat_at || p.waqt_at || p.at;
  const clockText = timeIso ? formatClock(new Date(timeIso), tz, locale) : "";
  Object.assign(v, { "ওয়াক্ত": prayerName, "সময়": clockText, "মিনিট": minutesFor, "মসজিদ": v.place, waqt: prayerName, time: clockText, minutes: minutesFor, mosque: v.place });
  // Text: the admin's catalog row (custom message, or a stage text they edited), else the built-in one.
  let row = null;
  if (stage === "custom") row = (catalog || []).find((r) => r && r.id === p.catalog_id) || null;
  else if (p.catalog_id) row = (catalog || []).find((r) => r && r.id === p.catalog_id) || null;
  if (!row && stage !== "custom") { const c = catalogText(catalog, stage, stage === "nasihat" ? null : p.prayer, `${p.date}|${p.step || 0}`); if (c && !c.off) row = c; }
  const fromRow = row ? [(lang === "en" && row.title_en) || row.title_bn || "", (lang === "en" && row.body_en) || row.body_bn || ""] : null;
  const [t, b] = fromRow && (fromRow[0] || fromRow[1]) ? fromRow : (T[stage] || T.start);
  const parts = [fill(b, v)];
  if (content) {
    const text = (lang === "en" && content.body_en) || content.body_bn || content.body_en || "";
    if (text) parts.push(content.source ? `${text} (${content.source})` : text);
  }
  if (p.travel && ["dhuhr", "asr", "isha"].includes(p.prayer) && ["start", "adhan", "jamaat", "ask"].includes(stage)) parts.push(fill(T.travel, v));
  return { title: fill(t, v), body: parts.filter(Boolean).join("\n\n"), stage };
}

/** Library texts that may go out as a daily nasihat: active and with a source (সূত্র). */
export const sourcedNasihat = (library = []) => (library || []).filter((x) => x && x.is_active !== false && String(x.source || "").trim() && String(x.body_bn || "").trim());

/** N different texts for one user and day (repeats only when the library is smaller than N). */
export function dailyPicks(pool = [], seed = "", n = 10) {
  const list = [...pool].sort((a, b) => (hash(`${seed}|${a.id}`) - hash(`${seed}|${b.id}`)) || String(a.id).localeCompare(String(b.id)));
  return list.slice(0, Math.max(1, Math.min(n, list.length)));
}

/** Base instant of a custom message for one prayer (null when that time is unknown). */
export function customAnchorTime(row, { waqt = null, adhanAt = null, jamaatAt = null, end = null } = {}) {
  const a = CATALOG_ANCHORS.includes(row?.anchor) ? row.anchor : "waqt";
  if (a === "adhan") return adhanAt || waqt;
  if (a === "jamaat") return jamaatAt || null;
  if (a === "waqt_end") return end || null;
  return waqt;
}

/** Clean custom-message timing: offset −240…+600 min, 1–12 times, 1–240 min apart. */
export function customTiming(row = {}) {
  const c = (v, lo, hi, d) => { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };
  return {
    anchor: CATALOG_ANCHORS.includes(row.anchor) ? row.anchor : "waqt",
    offset: c(row.offset_minutes, -240, 600, 0),
    count: c(row.repeat_count, 1, 12, 1),
    every: c(row.repeat_interval_minutes, 1, 240, 10),
    fixed: /^([01]\d|2[0-3]):[0-5]\d$/.test(String(row.fixed_time || "")) ? row.fixed_time : null,
  };
}

/**
 * Brain jobs for one user inside [now - grace, now + lookahead].
 * opts: user, prefs, brain (normalized), channels (enabled for the user),
 * location, settings, overrides, mosque, calendar, schedules (personal),
 * ownName, state (modes), profile (learnProfile result), library,
 * attendancePrayers (prayers an admin attendance schedule already asks).
 */
export function planBrainJobsForUser(adhan, opts) {
  const { user, prefs, brain: rawBrain, channels = [], location, settings = {}, overrides = [], mosque = null, calendar = [], schedules = [], ownName = "", state = {}, profile = null, library = [], attendancePrayers = [], catalog = [], now = new Date(), lookaheadHours = 6, graceMinutes = 2 } = opts || {};
  const customs = (catalog || []).filter((r) => r && r.kind === "custom" && r.is_active !== false && (r.body_bn || r.title_bn));
  const brain = normalizeBrain(rawBrain);
  if (!brain.enabled || !location || !user?.id) return [];
  const live = channels.filter((c) => c === "push" || c === "in_app");
  // Every message reaches the user's inbox: push when a phone is registered, else the in-app inbox.
  const stream = live.includes("push") ? "push" : live.includes("in_app") ? "in_app" : null;
  if (!stream) return [];
  const tz = settings?.timezone_override || location.timezone || "Asia/Dhaka";
  const from = now.getTime() - graceMinutes * minute;
  const to = now.getTime() + lookaheadHours * 3600000;
  const today = zonedDateString(now, tz);
  const lang = prefs?.language === "en" ? "en" : "bn";
  const st = activeState(state, now);
  const travel = st.mode === "travel";
  const weak = new Set(profile?.weak || []);
  const rows = [];
  const push = (kind, channel, at, key, payload) => {
    if (at.getTime() < from || at.getTime() > to) return;
    rows.push({
      user_id: user.id, channel, kind, template_key: kind, scheduled_at: at.toISOString(), max_attempts: 3,
      idempotency_key: `${user.id}:${channel}:${key}`,
      payload: { language: lang, timezone: tz, at: at.toISOString(), ...payload },
    });
  };
  const dayOpts = (dt) => ({ latitude: location.latitude, longitude: location.longitude, date: dt, settings, overrides, timeZone: tz, locationKey: location.location_key || null });
  for (const date of [addDays(today, -1), today, addDays(today, 1)]) {
    const [y, m, d] = date.split("-").map(Number);
    const weekday = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
    const times = computeDay(adhan, dayOpts(date));
    let nextTimes = null;
    const endOf = (k) => {
      if (k === "isha" && !nextTimes) nextTimes = computeDay(adhan, dayOpts(addDays(date, 1)));
      return waqtEnd(k, times, nextTimes || {});
    };
    // Travelling: the home mosque does not apply, the stream follows the waqt where the user is.
    const dayMosque = travel ? null : userMosqueForDate({ mosque, calendar, schedules, ownName }, date);
    const jt = dayMosque ? jamaatTimesForDay({ times, date, timeZone: tz, weekday, custom: {}, mosque: dayMosque }) : {};
    const at = adhanTimesForDay({ times, date, timeZone: tz, weekday, mosque: dayMosque, jamaatTimes: jt });
    for (const prayer of BRAIN_PRAYERS) {
      const waqt = times[prayer];
      if (!waqt) continue;
      const end = endOf(prayer);
      const jamaatAt = jt[prayer] || null;
      const isWeak = weak.has(prayer);
      const total = brain.steps[prayer] + (isWeak ? brain.weak_boost : 0);
      const labelKey = prayer === "dhuhr" && weekday === 5 ? "jumuah" : prayer;
      const base = {
        prayer, prayer_label_key: labelKey, date, waqt_at: waqt.toISOString(), waqt_end: end ? end.toISOString() : null,
        jamaat_at: jamaatAt ? jamaatAt.toISOString() : null, place: dayMosque?.name || "", weak: isWeak, travel,
        tag: `brain:${date}:${prayer}`,
      };
      const plan = stagePlan({ prayer, waqt, adhanAt: at[prayer] || null, jamaatAt, end, total, maghribLead: brain.maghrib_lead_minutes, minGap: brain.min_gap_minutes });
      const used = new Set();
      for (const s of plan) {
        if (modeSkipReason({ kind: "brain_step", stage: s.stage }, state, s.at, tz)) continue;
        // The admin turned this step's text off in the message list.
        if (stageOff(catalog, s.stage, prayer)) continue;
        const c = pickContent(library, { userId: user.id, date, prayer, stage: s.stage, step: s.step, used });
        push("brain_step", stream, s.at, `brain:${date}:${prayer}:${s.at.getTime() / minute}`, {
          ...base, stage: s.stage, step: s.step, total: s.total, adhan: s.adhan, content_id: c?.id || null,
        });
      }
      // "নামাজ আদায় করেছেন কি?" unless an admin attendance schedule already asks this prayer.
      const askBase = jamaatAt || waqt;
      const askAt = new Date(floorMin(askBase.getTime() + brain.ask_after_minutes * minute));
      if (!attendancePrayers.includes(prayer) && !stageOff(catalog, "ask", prayer) && (!end || askAt < end) && !modeSkipReason({ kind: "brain_ask" }, state, askAt, tz)) {
        const c = pickContent(library, { userId: user.id, date, prayer, stage: "ask", step: 0, used });
        push("brain_ask", stream, askAt, `brain-ask:${date}:${prayer}`, { ...base, content_id: c?.id || null });
      }
      if (end) {
        const lastAt = new Date(floorMin(end.getTime() - brain.last_call_minutes * minute));
        if (lastAt > askAt && !stageOff(catalog, "last_call", prayer) && !modeSkipReason({ kind: "brain_last_call" }, state, lastAt, tz)) {
          const c = pickContent(library, { userId: user.id, date, prayer, stage: "last_call", step: 0, used });
          push("brain_last_call", stream, lastAt, `brain-last:${date}:${prayer}`, { ...base, content_id: c?.id || null });
        }
        const missAt = new Date(floorMin(end.getTime() + minute));
        if (brain.missed_alert && !stageOff(catalog, "missed", prayer) && !modeSkipReason({ kind: "brain_missed" }, state, missAt, tz)) {
          const c = pickContent(library, { userId: user.id, date, prayer, stage: "missed", step: 0, used });
          const chans = [stream, ...(brain.missed_email && channels.includes("email") ? ["email"] : [])];
          for (const ch of chans) push("brain_missed", ch, missAt, `brain-missed:${date}:${prayer}`, { ...base, content_id: c?.id || null, dedupe: `brain-missed:${date}:${prayer}`, important: true });
        }
      }
    }
    // Daily nasihat: N sourced texts a day from the admin's library (never written by AI).
    // Count and times come from the message list's "নসিহত" row.
    if (!stageOff(catalog, "nasihat", null) && (!Array.isArray(catalog) || !catalog.length || catalog.some((r) => r && r.kind === "nasihat"))) {
      const nr = (catalog || []).find((r) => r && r.kind === "nasihat" && r.is_active !== false) || NASIHAT_DEFAULT;
      const t = customTiming({ ...NASIHAT_DEFAULT, ...nr, anchor: "fixed", fixed_time: nr.fixed_time || NASIHAT_DEFAULT.fixed_time, repeat_count: nr.repeat_count ?? NASIHAT_DEFAULT.repeat_count, repeat_interval_minutes: nr.repeat_interval_minutes ?? NASIHAT_DEFAULT.repeat_interval_minutes });
      const pool = sourcedNasihat(library);
      if (t.fixed && pool.length) {
        const [hh, mm] = t.fixed.split(":").map(Number);
        const baseAt = zonedTimeToInstant(y, m, d, hh, mm, tz);
        const picks = dailyPicks(pool, `${user.id}|${date}`, t.count);
        for (let i = 0; i < t.count; i++) {
          const at1 = new Date(floorMin(baseAt.getTime() + i * t.every * minute));
          if (modeSkipReason({ kind: "brain_nasihat" }, state, at1, tz)) continue;
          push("brain_nasihat", stream, at1, `brain-nasihat:${date}:${i}`, {
            date, prayer: null, content_id: picks[i % picks.length].id, step: i + 1, total: t.count, tag: `brain-nasihat:${date}:${i}`,
          });
        }
      }
    }
    // The admin's own messages (message list → "নতুন বার্তা"): per prayer, from the
    // waqt / adhan / jamaat / end of waqt, or at a fixed clock time; repeated N times.
    for (const row of customs) {
      const t = customTiming(row);
      if (t.anchor === "fixed") {
        if (!t.fixed) continue;
        const [hh, mm] = t.fixed.split(":").map(Number);
        const baseAt = zonedTimeToInstant(y, m, d, hh, mm, tz);
        for (let i = 0; i < t.count; i++) {
          const at1 = new Date(floorMin(baseAt.getTime() + i * t.every * minute));
          if (modeSkipReason({ kind: "brain_custom" }, state, at1, tz)) continue;
          push("brain_custom", stream, at1, `brain-custom:${row.id}:${date}:fixed:${i}`, {
            date, prayer: row.prayer || null, catalog_id: row.id, step: i + 1, total: t.count, tag: `brain-custom:${row.id}:${date}`,
          });
        }
        continue;
      }
      for (const prayer of BRAIN_PRAYERS) {
        if (row.prayer && row.prayer !== prayer) continue;
        const waqt = times[prayer];
        if (!waqt) continue;
        const end = endOf(prayer);
        const jamaatAt = jt[prayer] || null;
        const baseAt = customAnchorTime(row, { waqt, adhanAt: at[prayer] || null, jamaatAt, end });
        if (!baseAt) continue;
        const labelKey = prayer === "dhuhr" && weekday === 5 ? "jumuah" : prayer;
        for (let i = 0; i < t.count; i++) {
          const at1 = new Date(floorMin(baseAt.getTime() + (t.offset + i * t.every) * minute));
          if (modeSkipReason({ kind: "brain_custom" }, state, at1, tz)) continue;
          push("brain_custom", stream, at1, `brain-custom:${row.id}:${date}:${prayer}:${i}`, {
            prayer, prayer_label_key: labelKey, date, waqt_at: waqt.toISOString(), waqt_end: end ? end.toISOString() : null,
            jamaat_at: jamaatAt ? jamaatAt.toISOString() : null, place: dayMosque?.name || "", travel,
            catalog_id: row.id, step: i + 1, total: t.count, tag: `brain-custom:${row.id}:${date}:${prayer}`,
          });
        }
      }
    }
    // Progress reports: Friday 20:00 (weekly) and the 1st at 09:00 (monthly), local time.
    const reportChans = [...new Set([stream === "push" && channels.includes("in_app") ? "in_app" : stream, ...(channels.includes("email") ? ["email"] : [])])];
    const local = (hh, mm) => zonedTimeToInstant(y, m, d, hh, mm, tz);
    if (brain.weekly_report && weekday === 5) {
      const rAt = local(20, 0);
      for (const ch of reportChans) push("brain_report", ch, rAt, `brain-report:week:${date}`, { period: "week", date, from: addDays(date, -6), to: date, dedupe: `brain-report:week:${date}` });
    }
    if (brain.monthly_report && d === 1) {
      const rAt = local(9, 0);
      const prevMonthEnd = addDays(date, -1);
      for (const ch of reportChans) push("brain_report", ch, rAt, `brain-report:month:${date}`, { period: "month", date, from: `${prevMonthEnd.slice(0, 8)}01`, to: prevMonthEnd, dedupe: `brain-report:month:${date}` });
    }
  }
  return rows;
}

/** Summary numbers for a period from tracker rows (reports, dashboard, guardian view). */
export function periodSummary(rows = [], { from, to } = {}) {
  const inRange = (rows || []).filter((r) => BRAIN_PRAYERS.includes(r.prayer) && (!from || String(r.prayer_date).slice(0, 10) >= from) && (!to || String(r.prayer_date).slice(0, 10) <= to));
  const count = (st) => inRange.filter((r) => st.includes(r.status)).length;
  const days = from && to ? Math.round((Date.parse(to) - Date.parse(from)) / 86400000) + 1 : null;
  const expected = days ? days * 5 : inRange.length;
  const prayed = count(["on_time", "late", "jamaat"]);
  return {
    days, expected, prayed, jamaat: count(["jamaat"]), on_time: count(["on_time"]), late: count(["late"]),
    qada: count(["qada"]), missed: count(["missed"]), unmarked: Math.max(0, expected - inRange.length),
    rate: expected ? Math.round((prayed / expected) * 100) : 0,
  };
}

/** Report message (weekly/monthly) — warm, encouraging, never scolding. */
export function renderReportMessage(payload = {}, summary = {}, streak = {}) {
  const lang = payload.language === "en" ? "en" : "bn";
  const n = (x) => num(x ?? 0, lang);
  const week = payload.period === "week";
  if (lang === "en") {
    const title = week ? "Your weekly prayer report" : "Your monthly prayer report";
    const body = `You prayed ${summary.prayed} of ${summary.expected} prayers (${summary.rate}%), ${summary.jamaat} in jamaat. Current streak: ${streak.current || 0} full days.\n\n${summary.rate >= 80 ? "MashaAllah, keep it up." : "Every prayer counts. Let's aim for one more each day, in sha Allah."}`;
    return { title, body };
  }
  const title = week ? "আপনার সাপ্তাহিক নামাজ প্রতিবেদন" : "আপনার মাসিক নামাজ প্রতিবেদন";
  const body = `${n(summary.expected)} ওয়াক্তের মধ্যে ${n(summary.prayed)} ওয়াক্ত আদায় করেছেন (${n(summary.rate)}%), জামাতে ${n(summary.jamaat)} ওয়াক্ত। টানা পূর্ণ দিন: ${n(streak.current || 0)}।\n\n${summary.rate >= 80 ? "মাশাআল্লাহ, এভাবেই ধরে রাখুন।" : "প্রতিটি নামাজই মূল্যবান। প্রতিদিন আরেকটি ওয়াক্ত বাড়ানোর নিয়ত করি, ইনশাআল্লাহ।"}`;
  return { title, body };
}

/** Rank as "top X%" among users by 30-day rate (lower `position` is better). */
export function rankLabel(position, total, lang = "bn") {
  if (!total || !position) return "";
  const pct = Math.max(1, Math.ceil((position / total) * 100));
  return lang === "en" ? `Top ${pct}%` : `শীর্ষ ${num(pct, "bn")}%`;
}
