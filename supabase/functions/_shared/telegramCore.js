// =====================================================================
// Al Ahsan Namaz — Telegram core (pure JavaScript, no I/O).
// Message texts, keyboards, command parsing, job planning and Telegram
// error handling. Shared by the Edge Functions and the unit tests.
// Prayer times always come from prayerCore (the portal's one engine).
// =====================================================================
import { PRAYERS, PRAYER_LABELS, addDays, formatClock, hijriDate, renderTemplate, zonedDateString, zonedTimeToInstant } from "./prayerCore.js";
import { BD_DISTRICTS, BD_DIVISIONS } from "./bdDistricts.js";

export const TG_KINDS = ["telegram_prayer", "telegram_daily", "telegram_islamic", "telegram_announcement", "telegram_test", "telegram_system"];
/** A Telegram message that could not go out within this time is dropped instead of arriving late. */
// ---------------------------------------------------------------- web ⇄ Telegram parity
/** Website kinds Telegram receives too (same rows, same time, same text). */
export const MIRROR_KINDS = ["brain_step", "brain_ask", "brain_last_call", "brain_missed", "brain_report", "brain_custom", "brain_nasihat", "attendance", "attendance_reply"];
/** Attendance buttons on Telegram: j=জামাতে a=একা n=এখনো পড়িনি q=কাযা (p = older "পড়েছি"). */
export const ATT_CODE = { j: "jamaat", a: "alone", n: "not_prayed", q: "qada", p: "prayed" };
export const ATT_CODE_OF = Object.fromEntries(Object.entries(ATT_CODE).map(([c, r]) => [r, c]));
/** Answer buttons a brain message carries (web inbox/push and Telegram alike). */
export const brainAnswers = (kind) =>
  kind === "brain_ask" ? ["jamaat", "alone", "not_prayed", "qada"]
    : kind === "brain_missed" ? ["qada", "alone"]
      : kind === "brain_step" || kind === "brain_last_call" || kind === "brain_custom" ? ["jamaat", "alone"] : [];

/**
 * The website rows of one user → the same rows for their Telegram chat.
 * One Telegram row per message (push + in-app + email of the same reminder are one
 * message), same scheduled second, same payload; the key is the web key with the
 * channel swapped, so planning again never sends twice.
 * `pseudo` = rows planned only for Telegram (no website stream): keyed per chat.
 */
export function mirrorToTelegram(rows = [], account, settings = {}, { pseudo = false } = {}) {
  if (!account || !account.is_active || account.blocked_at || settings.enabled === false) return [];
  const seen = new Set();
  const out = [];
  for (const r of rows || []) {
    if (!r || !MIRROR_KINDS.includes(r.kind) || r.kind === "attendance_reply" || r.channel === "telegram") continue;
    const key = String(r.idempotency_key || "");
    const parts = key.split(":");
    const rest = parts.length > 2 ? parts.slice(2).join(":") : key;
    if (seen.has(rest)) continue;
    seen.add(rest);
    const p = r.payload || {};
    const pk = p.prayer === "jumuah" ? "dhuhr" : p.prayer;
    if (pk && PRAYERS.includes(pk) && (account[`${pk}_enabled`] === false || settings.prayers?.[pk] === false)) continue;
    const linked = Boolean(account.user_id) && (!pseudo || r.user_id === account.user_id);
    out.push({
      ...r,
      user_id: linked ? account.user_id : null,
      channel: "telegram",
      max_attempts: 4,
      idempotency_key: linked ? `${account.user_id}:telegram:${rest}` : `tg:${account.id}:${rest}`,
      payload: { ...p, telegram_account_id: account.id },
    });
  }
  return out;
}

/** A website message as a Telegram message: same title and text, plus the answer buttons. */
export function renderMirrored({ title = "", body = "", kind = "", date = "", prayer = "", lang = "bn", siteUrl = "" }) {
  const l = lang2(lang);
  const text = `<b>${esc(title)}</b>${body ? `\n\n${esc(body)}` : ""}`;
  const answers = prayer && date ? (kind === "attendance" ? ["jamaat", "alone", "not_prayed", "qada"] : brainAnswers(kind)) : [];
  const rows = [];
  const btn = (r) => ({ text: ATT_BUTTON[l][r], callback_data: `a:${date}:${prayer}:${ATT_CODE_OF[r]}` });
  for (let i = 0; i < answers.length; i += 2) rows.push(answers.slice(i, i + 2).map(btn));
  if (siteUrl && /^https:\/\//.test(siteUrl) && (kind === "brain_report")) rows.push([{ text: l === "en" ? "My prayer tracker" : "আমার নামাজ ট্র্যাকার", url: `${siteUrl.replace(/\/$/, "")}/namaz/tracker` }]);
  return { text, reply_markup: rows.length ? { inline_keyboard: rows } : undefined };
}
export const ATT_BUTTON = {
  bn: { jamaat: "🕌 জামাতে", alone: "✅ একা", not_prayed: "⏳ এখনো পড়িনি", qada: "🔁 কাযা", prayed: "✅ পড়েছি" },
  en: { jamaat: "🕌 In jamaat", alone: "✅ Alone", not_prayed: "⏳ Not yet", qada: "🔁 Qada", prayed: "✅ Prayed" },
};

export const TG_STALE_MINUTES = { telegram_prayer: 25, telegram_daily: 180, telegram_islamic: 360, telegram_announcement: 24 * 60, telegram_test: 30, telegram_system: 24 * 60,
  // mirrored website kinds: the same "too late" limits as on the web
  brain_step: 10, brain_ask: 60, brain_last_call: 20, brain_missed: 120, brain_report: 24 * 60, brain_custom: 15, brain_nasihat: 45, attendance: 45, attendance_reply: 180 };
export const PREF_FIELDS = ["fajr_enabled", "dhuhr_enabled", "asr_enabled", "maghrib_enabled", "isha_enabled", "daily_schedule_enabled", "announcements_enabled", "dua_enabled", "hadith_enabled", "system_enabled"];
export const BRAND = "AL AHSAN NAMAZ";

export const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const bnDigits = (s) => String(s).replace(/\d/g, (d) => "০১২৩৪৫৬৭৮৯"[d]);
export const lang2 = (l) => (l === "en" ? "en" : "bn");

/** "ফজরের", "যোহরের" … (Bengali genitive used in sentences). */
export const PRAYER_OF = { fajr: "ফজরের", dhuhr: "যোহরের", asr: "আসরের", maghrib: "মাগরিবের", isha: "এশার", jumuah: "জুমার" };
const PRAYER_ICON = { fajr: "🌅", dhuhr: "☀️", asr: "🌤️", maghrib: "🌇", isha: "🌙", sunrise: "🌄", jumuah: "🕌" };

// ---------------------------------------------------------------- keyboard & commands
export const MENU_BUTTONS = {
  bn: [["🕌 আজকের নামাজের সময়", "📅 পাঁচ ওয়াক্তের সময়সূচি"], ["🔔 নোটিফিকেশন সেটিংস", "👤 আমার অ্যাকাউন্ট"], ["📖 ইসলামিক বার্তা", "🌐 ওয়েবসাইট খুলুন"], ["❓ সাহায্য"]],
  en: [["🕌 Today's prayer times", "📅 Five-prayer schedule"], ["🔔 Notification settings", "👤 My account"], ["📖 Islamic message", "🌐 Open website"], ["❓ Help"]],
};
const BUTTON_COMMANDS = ["today", "namaz", "settings", "account", "islamic", "website", "help"];
const BUTTON_MAP = Object.fromEntries(["bn", "en"].flatMap((l) => MENU_BUTTONS[l].flat().map((label, i) => [label, BUTTON_COMMANDS[i]])));
export const COMMANDS = ["start", "help", "namaz", "today", "fajr", "settings", "connect", "stop", "about", "lang", "account", "islamic", "website"];

/** "/start abc", "/today@AlAhsanNamazBot" or a keyboard button → { cmd, arg } (null when it is plain text). */
export function parseCommand(text, botUsername = "") {
  const t = String(text || "").trim();
  if (!t) return null;
  if (BUTTON_MAP[t]) return { cmd: BUTTON_MAP[t], arg: "" };
  const m = t.match(/^\/([A-Za-z_]+)(?:@([A-Za-z0-9_]+))?(?:\s+([\s\S]*))?$/);
  if (!m) return null;
  if (m[2] && botUsername && m[2].toLowerCase() !== String(botUsername).toLowerCase()) return null;
  const cmd = m[1].toLowerCase();
  const alias = { bangla: "lang", english: "lang", schedule: "namaz", menu: "help" }[cmd];
  return { cmd: alias || cmd, arg: (m[3] || "").trim().slice(0, 200), raw: cmd };
}

export const replyKeyboard = (lang) => ({ keyboard: MENU_BUTTONS[lang2(lang)].map((row) => row.map((text) => ({ text }))), resize_keyboard: true, is_persistent: true });

/** Commands shown in Telegram's menu (setMyCommands), Bengali by default and English for English apps. */
export const BOT_COMMANDS = {
  bn: [
    ["start", "শুরু করুন"], ["today", "আজকের নামাজের সময়"], ["namaz", "পাঁচ ওয়াক্তের সময়সূচি"], ["fajr", "ফজরের নামাজের তথ্য"],
    ["settings", "নোটিফিকেশন সেটিংস"], ["connect", "ওয়েবসাইট অ্যাকাউন্ট যুক্ত করুন"], ["stop", "সব বার্তা বন্ধ করুন"],
    ["about", "আল আহসান নামাজ সম্পর্কে"], ["help", "সাহায্য ও কমান্ডের তালিকা"],
  ],
  en: [
    ["start", "Start"], ["today", "Today's prayer times"], ["namaz", "Five-prayer schedule"], ["fajr", "About Fajr"],
    ["settings", "Notification settings"], ["connect", "Connect your website account"], ["stop", "Stop all messages"],
    ["about", "About Al Ahsan Namaz"], ["help", "Help and commands"],
  ],
};

// ---------------------------------------------------------------- formatting
export function clock(instant, tz, lang) {
  if (!instant) return "—";
  const s = formatClock(instant, tz || "Asia/Dhaka", lang === "en" ? "en-GB" : "bn-BD", true);
  return s;
}

export function dateLine(date, tz, lang, hijriOffset = 0) {
  const [y, m, d] = date.split("-").map(Number);
  const inst = zonedTimeToInstant(y, m, d, 12, 0, tz || "Asia/Dhaka");
  const greg = new Intl.DateTimeFormat(lang === "en" ? "en-GB" : "bn-BD", { timeZone: tz || "Asia/Dhaka", weekday: "long", day: "numeric", month: "long", year: "numeric" }).format(inst);
  let hijri = "";
  try { hijri = hijriDate(date, hijriOffset, lang === "en" ? "en" : "bn") || ""; } catch { hijri = ""; }
  return hijri ? `${greg} · ${hijri}` : greg;
}

const footer = (lang) => (lang === "en" ? `\n\n<b>${BRAND}</b>\n<i>Official Prayer Notification</i>` : `\n\n<b>${BRAND}</b>\n<i>Official Prayer Notification</i>`);

/** Default prayer-time messages (the admin may replace any of them; {{time}}, {{location}}, {{jamaat}} …). */
export const DEFAULT_PRAYER_TEMPLATES = {
  bn: {
    fajr: "আসসালামু আলাইকুম।\n\n🌅 <b>ফজরের নামাজের সময় হয়েছে।</b>\n\nএখন ফজরের নামাজ আদায়ের সময়। আজানে বলা হয় — ঘুমের চেয়ে নামাজ উত্তম। অজু করে প্রস্তুত হোন।",
    dhuhr: "আসসালামু আলাইকুম।\n\n☀️ <b>যোহরের নামাজের সময় হয়েছে।</b>\n\nএখন যোহরের নামাজ আদায়ের সময়। কাজের ব্যস্ততার মাঝে কিছু সময় আল্লাহর জন্য রাখুন।",
    asr: "আসসালামু আলাইকুম।\n\n🌤️ <b>আসরের নামাজের সময় হয়েছে।</b>\n\nএখন আসরের নামাজ আদায়ের সময়। দেরি না করে সময়মতো আদায় করুন।",
    maghrib: "আসসালামু আলাইকুম।\n\n🌇 <b>মাগরিবের নামাজের সময় হয়েছে।</b>\n\nএখন মাগরিবের নামাজ আদায়ের সময়। মাগরিবের ওয়াক্ত অল্প সময়ের, তাই দেরি করবেন না।",
    isha: "আসসালামু আলাইকুম।\n\n🌙 <b>এশার নামাজের সময় হয়েছে।</b>\n\nএখন এশার নামাজ আদায়ের সময়। দিনের শেষ ফরজ নামাজ আদায় করে প্রশান্ত মনে বিশ্রাম নিন।",
  },
  en: {
    fajr: "Assalamu alaikum.\n\n🌅 <b>It is time for Fajr.</b>\n\nThe Fajr prayer has begun. The adhan reminds us: prayer is better than sleep. Make wudu and get ready.",
    dhuhr: "Assalamu alaikum.\n\n☀️ <b>It is time for Dhuhr.</b>\n\nThe Dhuhr prayer has begun. Set aside a few minutes for Allah in the middle of your day.",
    asr: "Assalamu alaikum.\n\n🌤️ <b>It is time for Asr.</b>\n\nThe Asr prayer has begun. Pray it on time, without delay.",
    maghrib: "Assalamu alaikum.\n\n🌇 <b>It is time for Maghrib.</b>\n\nThe Maghrib prayer has begun. Its time is short, so do not delay.",
    isha: "Assalamu alaikum.\n\n🌙 <b>It is time for Isha.</b>\n\nThe Isha prayer has begun. Complete the last obligatory prayer of the day and rest with a peaceful heart.",
  },
};

/** Prayer-time notification (HTML). Times are never part of a template: they come from the schedule. */
/** @param {any} [_o] */
export function renderPrayerMessage({ prayer, waqtAt, jamaatAt = null, location = "", tz = "Asia/Dhaka", lang = "bn", templates = {}, isJumuah = false }) {
  const l = lang2(lang);
  const custom = templates?.[l]?.[prayer];
  const base = (typeof custom === "string" && custom.trim()) ? custom : DEFAULT_PRAYER_TEMPLATES[l][prayer];
  const label = PRAYER_LABELS[l][isJumuah ? "jumuah" : prayer];
  const vars = { prayer: esc(label), time: esc(clock(waqtAt, tz, l)), jamaat: jamaatAt ? esc(clock(jamaatAt, tz, l)) : "", location: esc(location) };
  // An admin template is plain text: escape it, then the placeholders are filled with escaped values.
  const body = custom && custom.trim() ? renderTemplate(esc(base), vars) : renderTemplate(base, vars);
  const lines = [body, ""];
  lines.push(l === "en" ? `⏰ Prayer time: <b>${vars.time}</b>` : `⏰ ওয়াক্ত শুরু: <b>${vars.time}</b>`);
  if (jamaatAt) lines.push(l === "en" ? `👥 Jamaat: <b>${vars.jamaat}</b>` : `👥 জামাত: <b>${vars.jamaat}</b>`);
  lines.push("");
  lines.push(l === "en" ? "May Allah grant us all the ability to establish the five daily prayers." : "আল্লাহ আমাদের সবাইকে পাঁচ ওয়াক্ত নামাজ আদায় করার তাওফিক দান করুন।");
  if (location) lines.push("", `📍 ${vars.location}`);
  return lines.join("\n") + footer(l);
}

/** Today's timetable (HTML). */
/** @param {any} [_o] */
export function renderSchedule({ times, date, tz = "Asia/Dhaka", lang = "bn", location = "", jamaat = {}, now = new Date(), hijriOffset = 0, title = null }) {
  const l = lang2(lang);
  const head = title || (l === "en" ? "🕌 <b>Today's prayer times</b>" : "🕌 <b>আজকের নামাজের সময়সূচি</b>");
  const rows = [head, `🗓️ ${esc(dateLine(date, tz, l, hijriOffset))}`];
  if (location) rows.push(`📍 ${esc(location)}`);
  rows.push("");
  const next = PRAYERS.find((p) => times[p] && times[p].getTime() > now.getTime());
  for (const k of ["fajr", "sunrise", "dhuhr", "asr", "maghrib", "isha"]) {
    if (!times[k]) continue;
    const label = PRAYER_LABELS[l][k];
    const j = jamaat?.[k] ? (l === "en" ? ` · jamaat ${esc(clock(jamaat[k], tz, l))}` : ` · জামাত ${esc(clock(jamaat[k], tz, l))}`) : "";
    const mark = k === next ? (l === "en" ? "  ⬅️ next" : "  ⬅️ পরবর্তী") : "";
    rows.push(`${PRAYER_ICON[k]} ${esc(label)}: <b>${esc(clock(times[k], tz, l))}</b>${j}${mark}`);
  }
  rows.push("", l === "en" ? "<i>Times follow the Al Ahsan Namaz calendar and the admin's corrections.</i>" : "<i>সময়গুলো আল আহসান নামাজের ক্যালেন্ডার ও অ্যাডমিনের সংশোধন অনুযায়ী।</i>");
  return rows.join("\n") + `\n\n<b>${BRAND}</b>`;
}

/** @param {any} [_o] */
export function renderFajr({ times, tz = "Asia/Dhaka", lang = "bn", location = "", jamaatAt = null }) {
  const l = lang2(lang);
  const f = clock(times.fajr, tz, l), s = clock(times.sunrise, tz, l);
  if (l === "en") {
    return [`🌅 <b>Fajr</b>`, location ? `📍 ${esc(location)}` : "", "",
      `Fajr begins: <b>${esc(f)}</b>`, `Fajr ends (sunrise): <b>${esc(s)}</b>`, jamaatAt ? `Jamaat: <b>${esc(clock(jamaatAt, tz, l))}</b>` : "",
      "", "Fajr is two rak'ahs fard. Two sunnah rak'ahs are prayed before it.",
      "Its time lasts from true dawn until sunrise.", `\n<b>${BRAND}</b>`].filter((x) => x !== "").join("\n");
  }
  return [`🌅 <b>ফজরের নামাজ</b>`, location ? `📍 ${esc(location)}` : "", "",
    `ওয়াক্ত শুরু: <b>${esc(f)}</b>`, `ওয়াক্ত শেষ (সূর্যোদয়): <b>${esc(s)}</b>`, jamaatAt ? `জামাত: <b>${esc(clock(jamaatAt, tz, l))}</b>` : "",
    "", "ফজরের নামাজ দুই রাকাত ফরজ। এর আগে দুই রাকাত সুন্নত পড়া হয়।",
    "সুবহে সাদিক থেকে সূর্যোদয়ের আগ পর্যন্ত ফজরের ওয়াক্ত থাকে।", `\n<b>${BRAND}</b>`].filter((x) => x !== "").join("\n");
}

/** @param {any} [_o] */
export function welcomeText({ lang = "bn", name = "", custom = "" }) {
  const l = lang2(lang);
  if (custom && custom.trim()) return `${esc(custom.trim()).replace(/\{\{\s*name\s*\}\}/g, esc(name))}\n\n<b>${BRAND}</b>`;
  if (l === "en") {
    return `Assalamu alaikum${name ? `, ${esc(name)}` : ""}!\n\nWelcome to <b>Al Ahsan Namaz</b> — free reminders for the five daily prayers, today's timetable and short Islamic messages.\n\n✅ Prayer-time messages are now <b>on</b> for all five prayers. Use /settings to choose prayers, your district and language, and /stop to stop everything.\n\nPress a button below to begin.\n\n<b>${BRAND}</b>`;
  }
  return `আসসালামু আলাইকুম${name ? `, ${esc(name)}` : ""}!\n\n<b>আল আহসান নামাজ</b>-এ আপনাকে স্বাগতম — পাঁচ ওয়াক্ত নামাজের বিনামূল্যে নোটিফিকেশন, আজকের সময়সূচি ও ছোট ইসলামিক বার্তা।\n\n✅ পাঁচ ওয়াক্তের নোটিফিকেশন এখন <b>চালু</b>। কোন নামাজ, আপনার জেলা ও ভাষা বেছে নিতে /settings, সব বন্ধ করতে /stop।\n\nনিচের বোতাম চেপে শুরু করুন।\n\n<b>${BRAND}</b>`;
}

export function helpText(lang = "bn") {
  if (lang2(lang) === "en") {
    return ["❓ <b>Help</b>", "", "/today — today's prayer times", "/namaz — five-prayer schedule", "/fajr — Fajr times and information",
      "/settings — notifications, district and language", "/connect — connect your Al Ahsan Namaz website account", "/stop — stop all messages",
      "/about — about Al Ahsan Namaz", "/lang — switch between বাংলা and English", "", "You can also use the buttons below.", `\n<b>${BRAND}</b>`].join("\n");
  }
  return ["❓ <b>সাহায্য</b>", "", "/today — আজকের নামাজের সময়", "/namaz — পাঁচ ওয়াক্তের সময়সূচি", "/fajr — ফজরের সময় ও তথ্য",
    "/settings — নোটিফিকেশন, জেলা ও ভাষা", "/connect — আল আহসান নামাজ ওয়েবসাইটের অ্যাকাউন্ট যুক্ত করুন", "/stop — সব বার্তা বন্ধ করুন",
    "/about — আল আহসান নামাজ সম্পর্কে", "/lang — বাংলা / English বদলান", "", "নিচের বোতামগুলোও ব্যবহার করতে পারেন।", `\n<b>${BRAND}</b>`].join("\n");
}

export function aboutText(lang = "bn", siteUrl = "") {
  if (lang2(lang) === "en") {
    return `🕌 <b>Al Ahsan Namaz</b>\n\nAn Al-Ahsan Foundation Bangladesh service: prayer times for every district of Bangladesh, mosque jamaat calendars, a prayer tracker and free reminders by app, email and Telegram.\n\nThis bot never asks for a password or payment.${siteUrl ? `\n\n🌐 ${esc(siteUrl)}/namaz` : ""}\n\n<b>${BRAND}</b>`;
  }
  return `🕌 <b>আল আহসান নামাজ</b>\n\nআল-আহসান ফাউন্ডেশন বাংলাদেশের একটি সেবা: বাংলাদেশের প্রতিটি জেলার নামাজের সময়, মসজিদের জামাতের ক্যালেন্ডার, নামাজের হিসাব এবং অ্যাপ, ইমেইল ও Telegram-এ বিনামূল্যে রিমাইন্ডার।\n\nএই বট কখনো পাসওয়ার্ড বা টাকা চায় না।${siteUrl ? `\n\n🌐 ${esc(siteUrl)}/namaz` : ""}\n\n<b>${BRAND}</b>`;
}

// ---------------------------------------------------------------- settings keyboards
const ON = "✅", OFF = "▫️";
export const PREF_LABELS = {
  bn: { fajr_enabled: "ফজর", dhuhr_enabled: "যোহর", asr_enabled: "আসর", maghrib_enabled: "মাগরিব", isha_enabled: "এশা",
    daily_schedule_enabled: "দৈনিক সময়সূচি", announcements_enabled: "ইসলামিক ঘোষণা", dua_enabled: "দৈনিক দোয়া", hadith_enabled: "হাদিস ও আয়াত", system_enabled: "জরুরি সিস্টেম বার্তা" },
  en: { fajr_enabled: "Fajr", dhuhr_enabled: "Dhuhr", asr_enabled: "Asr", maghrib_enabled: "Maghrib", isha_enabled: "Isha",
    daily_schedule_enabled: "Daily timetable", announcements_enabled: "Islamic announcements", dua_enabled: "Daily dua", hadith_enabled: "Hadith & verses", system_enabled: "Important system notices" },
};
/** Short codes in callback data (64-byte limit). */
export const PREF_CODES = { f: "fajr_enabled", d: "dhuhr_enabled", a: "asr_enabled", m: "maghrib_enabled", i: "isha_enabled", s: "daily_schedule_enabled", n: "announcements_enabled", u: "dua_enabled", h: "hadith_enabled", y: "system_enabled" };
const CODE_OF = Object.fromEntries(Object.entries(PREF_CODES).map(([c, f]) => [f, c]));

export function districtLabel(name, lang = "bn") {
  const d = BD_DISTRICTS.find((x) => x.name === name);
  if (!d) return "";
  return lang2(lang) === "en" ? d.name : d.bn;
}

export function settingsText(account, lang = "bn", { defaultPlace = "" } = {}) {
  const l = lang2(lang);
  const place = account.district ? districtLabel(account.district, l) : defaultPlace;
  const state = account.is_active ? (l === "en" ? "✅ Messages are on" : "✅ বার্তা চালু") : (l === "en" ? "⏸️ Messages are stopped" : "⏸️ বার্তা বন্ধ");
  return l === "en"
    ? `🔔 <b>Notification settings</b>\n\n${state}\n📍 District: <b>${esc(place || "—")}</b>\n🌐 Language: <b>English</b>\n\nTap to turn an item on or off. Changes also appear on the website.`
    : `🔔 <b>নোটিফিকেশন সেটিংস</b>\n\n${state}\n📍 জেলা: <b>${esc(place || "—")}</b>\n🌐 ভাষা: <b>বাংলা</b>\n\nচাপ দিয়ে চালু/বন্ধ করুন। পরিবর্তন ওয়েবসাইটেও দেখা যাবে।`;
}

export function settingsKeyboard(account, lang = "bn") {
  const l = lang2(lang);
  const b = (field) => ({ text: `${account[field] ? ON : OFF} ${PREF_LABELS[l][field]}`, callback_data: `t:${CODE_OF[field]}` });
  return {
    inline_keyboard: [
      [b("fajr_enabled"), b("dhuhr_enabled"), b("asr_enabled")],
      [b("maghrib_enabled"), b("isha_enabled")],
      [b("daily_schedule_enabled"), b("dua_enabled")],
      [b("hadith_enabled"), b("announcements_enabled")],
      [b("system_enabled")],
      [{ text: l === "en" ? "✅ All on" : "✅ সব চালু", callback_data: "all:1" }, { text: l === "en" ? "⏸️ All off" : "⏸️ সব বন্ধ", callback_data: "all:0" }],
      [{ text: l === "en" ? "📍 Change district" : "📍 জেলা বদলান", callback_data: "loc" }, { text: l === "en" ? "🇧🇩 বাংলা" : "🇬🇧 English", callback_data: l === "en" ? "lang:bn" : "lang:en" }],
    ],
  };
}

export function divisionsKeyboard(lang = "bn") {
  const l = lang2(lang);
  const btn = (d) => ({ text: l === "en" ? d.name : d.bn, callback_data: `div:${d.id}` });
  const rows = [];
  for (let i = 0; i < BD_DIVISIONS.length; i += 2) rows.push(BD_DIVISIONS.slice(i, i + 2).map(btn));
  rows.push([{ text: l === "en" ? "↩️ Back" : "↩️ ফিরে যান", callback_data: "set" }]);
  return { inline_keyboard: rows };
}

export function districtsKeyboard(divisionId, lang = "bn") {
  const l = lang2(lang);
  const list = BD_DISTRICTS.filter((d) => d.division === String(divisionId)).sort((a, b) => a.name.localeCompare(b.name));
  const rows = [];
  for (let i = 0; i < list.length; i += 3) rows.push(list.slice(i, i + 3).map((d) => ({ text: l === "en" ? d.name : d.bn, callback_data: `dis:${d.name}` })));
  rows.push([{ text: l === "en" ? "↩️ Divisions" : "↩️ বিভাগ", callback_data: "loc" }]);
  return { inline_keyboard: rows };
}

/** Callback data → action. Unknown data gives null. */
export function parseCallback(data) {
  const s = String(data || "");
  let m;
  if ((m = s.match(/^t:([a-z])$/)) && PREF_CODES[m[1]]) return { action: "toggle", field: PREF_CODES[m[1]] };
  if ((m = s.match(/^all:([01])$/))) return { action: "all", on: m[1] === "1" };
  if ((m = s.match(/^lang:(bn|en)$/))) return { action: "lang", lang: m[1] };
  if (s === "loc") return { action: "divisions" };
  if (s === "set") return { action: "settings" };
  if (s === "today") return { action: "today" };
  if ((m = s.match(/^div:(\d{1,2})$/)) && BD_DIVISIONS.some((d) => d.id === m[1])) return { action: "districts", division: m[1] };
  if ((m = s.match(/^dis:([A-Za-z' -]{2,40})$/)) && BD_DISTRICTS.some((d) => d.name === m[1])) return { action: "district", district: m[1] };
  if ((m = s.match(/^p:(\d{4}-\d{2}-\d{2}):(fajr|dhuhr|asr|maghrib|isha)$/))) return { action: "prayed", date: m[1], prayer: m[2] };
  if ((m = s.match(/^a:(\d{4}-\d{2}-\d{2}):(fajr|dhuhr|asr|maghrib|isha|jumuah):([janqp])$/))) return { action: "attend", date: m[1], prayer: m[2], response: ATT_CODE[m[3]] };
  if (s === "resume") return { action: "resume" };
  return null;
}

// ---------------------------------------------------------------- Islamic library
// Short, well-known texts with their sources. Arabic is kept exactly; the Bengali/English
// lines are translations of meaning (marked as such in the message). Admins can add
// longer content through announcements; nothing here is generated.
export const ISLAMIC_LIBRARY = [
  { type: "quran", ar: "إِنَّ الصَّلَاةَ كَانَتْ عَلَى الْمُؤْمِنِينَ كِتَابًا مَّوْقُوتًا", bn: "নিশ্চয়ই নির্ধারিত সময়ে নামাজ আদায় করা মুমিনদের জন্য ফরজ।", en: "Indeed, prayer has been decreed upon the believers at fixed times.", ref_bn: "সূরা আন-নিসা ৪:১০৩", ref_en: "Surah An-Nisa 4:103" },
  { type: "quran", ar: "حَافِظُوا عَلَى الصَّلَوَاتِ وَالصَّلَاةِ الْوُسْطَىٰ وَقُومُوا لِلَّهِ قَانِتِينَ", bn: "তোমরা নামাজসমূহের প্রতি যত্নবান হও, বিশেষ করে মধ্যবর্তী নামাজের; আর আল্লাহর সামনে বিনীতভাবে দাঁড়াও।", en: "Guard strictly the prayers, especially the middle prayer, and stand before Allah in devotion.", ref_bn: "সূরা আল-বাকারা ২:২৩৮", ref_en: "Surah Al-Baqarah 2:238" },
  { type: "quran", ar: "وَاسْتَعِينُوا بِالصَّبْرِ وَالصَّلَاةِ ۚ وَإِنَّهَا لَكَبِيرَةٌ إِلَّا عَلَى الْخَاشِعِينَ", bn: "তোমরা ধৈর্য ও নামাজের মাধ্যমে সাহায্য প্রার্থনা করো; আর বিনয়ীরা ছাড়া অন্যদের জন্য তা অবশ্যই কঠিন।", en: "Seek help through patience and prayer; it is indeed hard except for the humble.", ref_bn: "সূরা আল-বাকারা ২:৪৫", ref_en: "Surah Al-Baqarah 2:45" },
  { type: "quran", ar: "وَأَقِمِ الصَّلَاةَ لِذِكْرِي", bn: "আর আমার স্মরণের জন্য নামাজ কায়েম করো।", en: "And establish prayer for My remembrance.", ref_bn: "সূরা ত্বা-হা ২০:১৪", ref_en: "Surah Ta-Ha 20:14" },
  { type: "quran", ar: "قَدْ أَفْلَحَ الْمُؤْمِنُونَ ۝ الَّذِينَ هُمْ فِي صَلَاتِهِمْ خَاشِعُونَ", bn: "অবশ্যই সফল হয়েছে মুমিনরা, যারা নিজেদের নামাজে বিনয়াবনত।", en: "Successful indeed are the believers, those who are humble in their prayers.", ref_bn: "সূরা আল-মুমিনুন ২৩:১–২", ref_en: "Surah Al-Mu'minun 23:1–2" },
  { type: "quran", ar: "أَلَا بِذِكْرِ اللَّهِ تَطْمَئِنُّ الْقُلُوبُ", bn: "জেনে রাখো, আল্লাহর স্মরণেই অন্তর প্রশান্ত হয়।", en: "Verily, in the remembrance of Allah do hearts find rest.", ref_bn: "সূরা আর-রা'দ ১৩:২৮", ref_en: "Surah Ar-Ra'd 13:28" },
  { type: "hadith", ar: "الصَّلَاةُ عَلَى وَقْتِهَا", bn: "আল্লাহর কাছে সবচেয়ে প্রিয় আমল কোনটি — জিজ্ঞাসা করা হলে রাসূলুল্লাহ ﷺ বললেন: „সময়মতো নামাজ আদায় করা।“", en: "Asked which deed is most beloved to Allah, the Prophet ﷺ said: “Prayer at its proper time.”", ref_bn: "সহিহ বুখারি ৫২৭; সহিহ মুসলিম ৮৫", ref_en: "Sahih al-Bukhari 527; Sahih Muslim 85" },
  { type: "hadith", ar: "صَلَاةُ الْجَمَاعَةِ تَفْضُلُ صَلَاةَ الْفَذِّ بِسَبْعٍ وَعِشْرِينَ دَرَجَةً", bn: "জামাতের নামাজ একাকী নামাজের চেয়ে সাতাশ গুণ বেশি মর্যাদাপূর্ণ।", en: "Prayer in congregation is twenty-seven degrees superior to prayer offered alone.", ref_bn: "সহিহ বুখারি ৬৪৫; সহিহ মুসলিম ৬৫০", ref_en: "Sahih al-Bukhari 645; Sahih Muslim 650" },
  { type: "hadith", ar: "الصَّلَوَاتُ الْخَمْسُ، وَالْجُمُعَةُ إِلَى الْجُمُعَةِ، كَفَّارَةٌ لِمَا بَيْنَهُنَّ، مَا لَمْ تُغْشَ الْكَبَائِرُ", bn: "পাঁচ ওয়াক্ত নামাজ এবং এক জুমা থেকে আরেক জুমা — এগুলোর মধ্যবর্তী গুনাহের কাফফারা, যদি কবিরা গুনাহ না করা হয়।", en: "The five prayers, and Friday to Friday, are an expiation for what is between them, as long as major sins are avoided.", ref_bn: "সহিহ মুসলিম ২৩৩", ref_en: "Sahih Muslim 233" },
  { type: "hadith", ar: "إِنَّمَا الْأَعْمَالُ بِالنِّيَّاتِ", bn: "নিশ্চয়ই সকল কাজ নিয়তের ওপর নির্ভরশীল।", en: "Actions are judged only by intentions.", ref_bn: "সহিহ বুখারি ১; সহিহ মুসলিম ১৯০৭", ref_en: "Sahih al-Bukhari 1; Sahih Muslim 1907" },
  { type: "dua", ar: "رَبِّ اجْعَلْنِي مُقِيمَ الصَّلَاةِ وَمِن ذُرِّيَّتِي ۚ رَبَّنَا وَتَقَبَّلْ دُعَاءِ", bn: "হে আমার রব! আমাকে ও আমার সন্তানদের নামাজ কায়েমকারী বানাও। হে আমাদের রব! আমার দোয়া কবুল করো।", en: "My Lord, make me an establisher of prayer, and from my descendants. Our Lord, accept my supplication.", ref_bn: "সূরা ইবরাহিম ১৪:৪০", ref_en: "Surah Ibrahim 14:40" },
  { type: "dua", ar: "رَبَّنَا آتِنَا فِي الدُّنْيَا حَسَنَةً وَفِي الْآخِرَةِ حَسَنَةً وَقِنَا عَذَابَ النَّارِ", bn: "হে আমাদের রব! আমাদের দুনিয়াতে কল্যাণ দাও, আখিরাতেও কল্যাণ দাও এবং আমাদের জাহান্নামের আজাব থেকে রক্ষা করো।", en: "Our Lord, give us good in this world and good in the Hereafter, and protect us from the punishment of the Fire.", ref_bn: "সূরা আল-বাকারা ২:২০১", ref_en: "Surah Al-Baqarah 2:201" },
  { type: "dua", ar: "رَّبِّ زِدْنِي عِلْمًا", bn: "হে আমার রব! আমার জ্ঞান বাড়িয়ে দাও।", en: "My Lord, increase me in knowledge.", ref_bn: "সূরা ত্বা-হা ২০:১১৪", ref_en: "Surah Ta-Ha 20:114" },
  { type: "dua", ar: "رَبَّنَا ظَلَمْنَا أَنفُسَنَا وَإِن لَّمْ تَغْفِرْ لَنَا وَتَرْحَمْنَا لَنَكُونَنَّ مِنَ الْخَاسِرِينَ", bn: "হে আমাদের রব! আমরা নিজেদের প্রতি জুলুম করেছি। যদি তুমি আমাদের ক্ষমা না করো এবং দয়া না করো, তবে আমরা অবশ্যই ক্ষতিগ্রস্তদের অন্তর্ভুক্ত হব।", en: "Our Lord, we have wronged ourselves; if You do not forgive us and have mercy on us, we will surely be among the losers.", ref_bn: "সূরা আল-আ'রাফ ৭:২৩", ref_en: "Surah Al-A'raf 7:23" },
];

const dayNumber = (date) => Math.floor(Date.UTC(...date.split("-").map((x, i) => (i === 1 ? Number(x) - 1 : Number(x)))) / 86400000);
/** The same item for everyone on a given day; types: "dua", "hadith" (hadith + Quran), "any". */
export function pickIslamic(date, type = "any", offset = 0) {
  const pool = ISLAMIC_LIBRARY.filter((x) => type === "any" || (type === "hadith" ? x.type !== "dua" : x.type === type));
  return pool[((dayNumber(date) + offset) % pool.length + pool.length) % pool.length];
}

export function renderIslamic(item, lang = "bn") {
  const l = lang2(lang);
  const head = { quran: l === "en" ? "📖 <b>From the Qur'an</b>" : "📖 <b>কুরআনের বাণী</b>", hadith: l === "en" ? "📜 <b>Hadith</b>" : "📜 <b>হাদিস</b>", dua: l === "en" ? "🤲 <b>Dua of the day</b>" : "🤲 <b>আজকের দোয়া</b>" }[item.type];
  const tr = l === "en" ? "Translation of meaning" : "অর্থের অনুবাদ";
  return `${head}\n\n<b>${esc(item.ar)}</b>\n\n<i>${tr}:</i> ${esc(l === "en" ? item.en : item.bn)}\n\n— ${esc(l === "en" ? item.ref_en : item.ref_bn)}\n\n<b>${BRAND}</b>`;
}

/** @param {any} [_o] */
export function renderAnnouncement({ title = "", body = "", lang = "bn", link = "" }) {
  const l = lang2(lang);
  const head = l === "en" ? "📢 <b>Al-Ahsan Foundation announcement</b>" : "📢 <b>আল-আহসান ফাউন্ডেশনের ঘোষণা</b>";
  return `${head}\n\n${title ? `<b>${esc(title)}</b>\n\n` : ""}${esc(body)}${link ? `\n\n🔗 ${esc(link)}` : ""}\n\n<b>${BRAND}</b>`;
}

// ---------------------------------------------------------------- locations
/** Location for a Telegram chat: chosen district → website default location → admin default. */
/** @param {any} [_o] */
export function resolveLocation({ account = {}, userLocation = null, defaultLocation = null }) {
  if (account.district) {
    const d = BD_DISTRICTS.find((x) => x.name === account.district);
    if (d) return { label: lang2(account.language) === "en" ? `${d.name}, Bangladesh` : `${d.bn}, বাংলাদেশ`, city: d.name, district: d.name, latitude: d.lat, longitude: d.lng, timezone: "Asia/Dhaka", country_code: "BD" };
  }
  if (userLocation) return userLocation;
  return defaultLocation || { label: "ঢাকা", city: "Dhaka", district: "Dhaka", latitude: 23.8103, longitude: 90.4125, timezone: "Asia/Dhaka", country_code: "BD" };
}

/** Same key the website uses for admin time corrections of a district. */
export const locationKeyOf = (loc) => (loc ? `${(loc.country_code || "XX").toUpperCase()}-${String(loc.district || loc.city || loc.label || "").toLowerCase().replace(/\s+/g, "-")}` : null);

// ---------------------------------------------------------------- planning (queue rows)
const hhmm = (v, fallback) => (/^\d{1,2}:\d{2}$/.test(String(v || "")) ? String(v) : fallback);

/**
 * Queue rows for one Telegram chat inside [now - grace, now + lookahead].
 * `dayFor(date)` returns { times, jamaat } from the portal's own engine.
 * The idempotency key is per chat, day and prayer: planning again never duplicates.
 */
/** @param {any} [_o] */
export function planTelegramJobsForAccount({ account, settings = {}, location, tz = "Asia/Dhaka", dayFor, now = new Date(), lookaheadHours = 6, graceMinutes = 2, skipPrayer = false }) {
  if (!account || !account.is_active || account.blocked_at || settings.enabled === false) return [];
  const from = now.getTime() - graceMinutes * 60000;
  const to = now.getTime() + lookaheadHours * 3600000;
  const today = zonedDateString(now, tz);
  const l = lang2(account.language);
  const place = location?.label || location?.city || "";
  const rows = [];
  const base = (kind, at, key, payload) => ({
    user_id: account.user_id || null, channel: "telegram", kind, template_key: kind, scheduled_at: at.toISOString(), max_attempts: 4,
    idempotency_key: `tg:${account.id}:${key}`,
    payload: { telegram_account_id: account.id, language: l, timezone: tz, location: place, ...payload },
  });
  for (const date of [today, addDays(today, 1)]) {
    const { times, jamaat = {} } = dayFor(date);
    const [y, m, d] = date.split("-").map(Number);
    const weekday = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
    // With the central brain on, prayer messages come from the same stream as the
    // website (mirrorToTelegram); the old single "waqt started" message is not planned.
    for (const prayer of skipPrayer ? [] : PRAYERS) {
      if (!account[`${prayer}_enabled`] || settings.prayers?.[prayer] === false || !times[prayer]) continue;
      const at = times[prayer].getTime();
      if (at < from || at > to) continue;
      rows.push(base("telegram_prayer", times[prayer], `prayer:${date}:${prayer}`, {
        prayer, date, prayer_time: times[prayer].toISOString(), jamaat_time: jamaat[prayer] ? jamaat[prayer].toISOString() : null,
        jumuah: prayer === "dhuhr" && weekday === 5,
      }));
    }
    const daily = settings.daily_schedule || {};
    if (account.daily_schedule_enabled && daily.enabled !== false) {
      const [hh, mm] = hhmm(daily.time, "04:00").split(":").map(Number);
      const at = zonedTimeToInstant(y, m, d, hh, mm, tz);
      if (at.getTime() >= from && at.getTime() <= to) rows.push(base("telegram_daily", at, `daily:${date}`, { date }));
    }
    const isl = settings.islamic || {};
    if ((account.dua_enabled || account.hadith_enabled) && isl.enabled !== false) {
      const [hh, mm] = hhmm(isl.time, "08:00").split(":").map(Number);
      const at = zonedTimeToInstant(y, m, d, hh, mm, tz);
      if (at.getTime() >= from && at.getTime() <= to) rows.push(base("telegram_islamic", at, `islamic:${date}`, { date }));
    }
  }
  return rows;
}

/** Announcement rows for every subscribed chat that wants announcements. */
/** @param {any} [_o] */
export function planTelegramAnnouncementJobs({ accounts = [], announcement, now = new Date(), kind = "telegram_announcement", settings = {} }) {
  if (settings.enabled === false) return [];
  const field = kind === "telegram_system" ? "system_enabled" : "announcements_enabled";
  return accounts.filter((a) => a.is_active && !a.blocked_at && a[field]).map((a) => {
    const l = lang2(a.language);
    return {
      user_id: a.user_id || null, channel: "telegram", kind, template_key: kind, scheduled_at: now.toISOString(), max_attempts: 4,
      idempotency_key: `tg:${a.id}:${kind === "telegram_system" ? "system" : "ann"}:${announcement.id}${announcement.starts_at ? `:${new Date(announcement.starts_at).getTime()}` : ""}`,
      payload: { telegram_account_id: a.id, language: l, announcement_id: announcement.id, link: announcement.link || null,
        title: (l === "en" && announcement.title_en) || announcement.title_bn || "", body: (l === "en" && announcement.body_en) || announcement.body_bn || "" },
    };
  });
}

// ---------------------------------------------------------------- send-time checks
/**
 * Reason to drop a claimed Telegram job, or null to send it.
 * @param {any} job
 * @param {{ account?: any, settings?: any, now?: Date, prayed?: boolean, attended?: boolean, brainReason?: string | null }} opts
 */
export function telegramSkipReason(job, { account, settings = {}, now = new Date(), prayed = false, attended = false, brainReason = null }) {
  if (!account) return "Telegram অ্যাকাউন্ট পাওয়া যায়নি";
  if (job.kind !== "telegram_test") {
    if (settings.enabled === false) return "অ্যাডমিন Telegram বন্ধ রেখেছেন";
    if (!account.is_active) return "ব্যবহারকারী Telegram বার্তা বন্ধ রেখেছেন";
    if (account.blocked_at) return "ব্যবহারকারী বট ব্লক করেছেন";
    const p = job.payload || {};
    if (job.kind === "telegram_prayer") {
      if (!account[`${p.prayer}_enabled`]) return "এই নামাজের Telegram বার্তা বন্ধ";
      if (settings.prayers?.[p.prayer] === false) return "অ্যাডমিন এই নামাজের Telegram বার্তা বন্ধ রেখেছেন";
      if (prayed) return "নামাজ পড়া হয়েছে বলে চিহ্নিত";
    }
    // The website's stream on Telegram: same switches, same stop rules as on the web.
    if (MIRROR_KINDS.includes(job.kind) && !p.test) {
      const pk = p.prayer === "jumuah" ? "dhuhr" : p.prayer;
      if (pk && PRAYERS.includes(pk)) {
        if (account[`${pk}_enabled`] === false) return "এই নামাজের Telegram বার্তা বন্ধ";
        if (settings.prayers?.[pk] === false) return "অ্যাডমিন এই নামাজের Telegram বার্তা বন্ধ রেখেছেন";
      }
      if (job.kind !== "attendance" && brainReason) return brainReason;
      if (["brain_ask", "brain_last_call", "brain_missed", "attendance"].includes(job.kind) && attended) return "ব্যবহারকারী হাজিরা দিয়েছেন";
      if (["brain_step", "brain_ask", "brain_last_call", "brain_missed", "brain_custom"].includes(job.kind) && prayed) return "নামাজ পড়া হয়েছে বলে চিহ্নিত";
    }
    if (job.kind === "telegram_daily" && (!account.daily_schedule_enabled || settings.daily_schedule?.enabled === false)) return "দৈনিক সময়সূচি বন্ধ";
    if (job.kind === "telegram_islamic" && ((!account.dua_enabled && !account.hadith_enabled) || settings.islamic?.enabled === false)) return "ইসলামিক বার্তা বন্ধ";
    if (job.kind === "telegram_announcement" && !account.announcements_enabled) return "ঘোষণা বন্ধ";
    if (job.kind === "telegram_system" && !account.system_enabled) return "সিস্টেম বার্তা বন্ধ";
    // A linked chat follows its website account: an account removed from the site stops here.
    if (job.user_id && account.user_id !== job.user_id) return "Telegram অন্য অ্যাকাউন্টে সরানো হয়েছে";
  }
  const stale = TG_STALE_MINUTES[job.kind] ?? 30;
  if (now.getTime() - new Date(job.scheduled_at).getTime() > stale * 60000) return "too late to be useful";
  return null;
}

/**
 * Telegram Bot API error → what to do.
 *  429 → wait `retry_after` seconds (not an attempt);  403 → user blocked the bot / account deleted (stop the chat);
 *  400 chat not found / user deactivated → chat gone;  401/404 → bot token wrong (retry later, admin must fix);
 *  5xx / network → retry with back-off.
 */
/** @param {any} [_o] */
export function classifyTelegramError({ status = 0, description = "", retryAfter = null } = {}) {
  const d = String(description || "").toLowerCase();
  if (status === 429) return { retry: true, defer: Math.max(1, Number(retryAfter) || 5), permanent: false, gone: false };
  if (status === 403) return { retry: false, permanent: true, gone: true, blocked: true };
  if (status === 400 && /(chat not found|user is deactivated|bot was kicked|peer_id_invalid|have no rights to send)/.test(d)) return { retry: false, permanent: true, gone: true };
  if (status === 400) return { retry: false, permanent: true, gone: false };
  if (status === 401 || status === 404) return { retry: true, permanent: false, gone: false, config: true };
  return { retry: true, permanent: false, gone: false };
}

// ---------------------------------------------------------------- crypto helpers (Web Crypto)
export const b64url = (bytes) => {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};
export const randomToken = (n = 24) => b64url(crypto.getRandomValues(new Uint8Array(n)));
export async function sha256Hex(text) {
  const h = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(String(text)));
  return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
/** PKCE S256 challenge of a verifier. */
export async function pkceChallenge(verifier) {
  const h = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return b64url(new Uint8Array(h));
}
/** Connection deep-link payload: "c_" + token (Telegram allows A-Z a-z 0-9 _ - up to 64 chars). */
export const linkPayload = (token) => `c_${token}`;
export const parseLinkPayload = (arg) => { const m = String(arg || "").match(/^c_([A-Za-z0-9_-]{20,60})$/); return m ? m[1] : null; };

export { bnDigits };
