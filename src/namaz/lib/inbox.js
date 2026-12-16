// Bell inbox helpers (pure parts are unit-tested).
import { playAdhan, stopAdhan } from "./adhan";

export const TRACKABLE = ["fajr", "dhuhr", "asr", "maghrib", "isha"];
/** Tracker slot for a message's prayer (Jumu'ah is the Dhuhr slot). */
export const trackerPrayer = (p) => (p === "jumuah" ? "dhuhr" : TRACKABLE.includes(p) ? p : null);

export const VIA_LABELS = {
  bn: { push: "ফোনে", gmail: "Gmail", in_app: "অ্যাপে" },
  en: { push: "Phone", gmail: "Gmail", in_app: "App" },
};

export const KIND_LABELS = {
  bn: {
    prayer_reminder: "নামাজের রিমাইন্ডার", jamaat_reminder: "জামাত", jamaat_alert15: "জামাতের ১৫ মিনিট আগে", nasihat: "নসিহত",
    attendance: "হাজিরা", attendance_reply: "হাজিরা", announcement: "অ্যাডমিনের বার্তা", welcome: "স্বাগতম", congrats: "অভিনন্দন",
    rule_reminder: "রিমাইন্ডার", rule_followup: "রিমাইন্ডার", rule_snooze: "রিমাইন্ডার", rule_manual: "অ্যাডমিনের বার্তা", rule_test: "টেস্ট", test: "টেস্ট",
    brain_step: "নামাজের আহ্বান", brain_ask: "হাজিরা", brain_last_call: "শেষ সতর্কতা", brain_missed: "ছুটে যাওয়া নামাজ", brain_report: "প্রতিবেদন",
    brain_custom: "নামাজের বার্তা", brain_nasihat: "নসিহত",
    guardian: "অগ্রগতি শেয়ার", sehri: "সেহরি", iftar: "ইফতার",
  },
  en: {
    prayer_reminder: "Prayer reminder", jamaat_reminder: "Jamaat", jamaat_alert15: "15 min before jamaat", nasihat: "Nasihat",
    attendance: "Attendance", attendance_reply: "Attendance", announcement: "Admin message", welcome: "Welcome", congrats: "Congratulations",
    rule_reminder: "Reminder", rule_followup: "Reminder", rule_snooze: "Reminder", rule_manual: "Admin message", rule_test: "Test", test: "Test",
    brain_step: "Prayer call", brain_ask: "Attendance", brain_last_call: "Last call", brain_missed: "Missed prayer", brain_report: "Report",
    brain_custom: "Prayer message", brain_nasihat: "Reminder",
    guardian: "Progress sharing", sehri: "Sehri", iftar: "Iftar",
  },
};

/** Categories (like Gmail tabs) a message belongs to. */
export const INBOX_CATEGORIES = ["prayer", "attendance", "report", "admin"];
export function inboxCategory(kind = "") {
  const k = String(kind || "");
  if (["attendance", "attendance_reply", "brain_ask", "congrats"].includes(k)) return "attendance";
  if (["brain_report", "guardian"].includes(k)) return "report";
  if (["announcement", "rule_manual", "welcome", "test", "rule_test"].includes(k)) return "admin";
  return "prayer";
}
/** Text search over title and body (case-insensitive). */
export function searchItems(items = [], q = "") {
  const t = String(q || "").trim().toLowerCase();
  if (!t) return items;
  return items.filter((i) => `${i.title || ""} ${i.body || ""}`.toLowerCase().includes(t));
}

/** Inbox folders, like Gmail. */
export const INBOX_FOLDERS = ["all", "unread", "starred", "trash"];
/** Messages in one folder (deleted ones only in the trash). */
export function folderItems(items = [], folder = "all") {
  if (folder === "trash") return items.filter((i) => i.deleted_at);
  const live = items.filter((i) => !i.deleted_at);
  if (folder === "unread") return live.filter((i) => !i.read_at);
  if (folder === "starred") return live.filter((i) => i.starred_at);
  return live;
}

/** Oldest first, grouped by calendar day in the user's time zone. */
export function groupByDay(items = [], timeZone = "Asia/Dhaka") {
  const fmt = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" });
  const sorted = [...items].sort((a, b) => new Date(a.created_at) - new Date(b.created_at));
  const groups = [];
  for (const it of sorted) {
    const day = fmt.format(new Date(it.created_at));
    const last = groups[groups.length - 1];
    if (last && last.day === day) last.items.push(it); else groups.push({ day, items: [it] });
  }
  return groups;
}

/** Add or replace one row (realtime INSERT/UPDATE), keeping the newest 300. */
export function upsertItem(items = [], row) {
  if (!row?.id) return items;
  const i = items.findIndex((x) => x.id === row.id);
  const next = i >= 0 ? items.map((x) => (x.id === row.id ? { ...x, ...row } : x)) : [...items, row];
  return next.sort((a, b) => new Date(a.created_at) - new Date(b.created_at)).slice(-300);
}

/** Portal link (opens inside the app) or an external https link; anything else is dropped. */
export function actionTarget(url = "") {
  const u = String(url || "");
  if (/^\/(?!\/)/.test(u)) return { internal: true, href: u };
  if (/^https:\/\//i.test(u)) return { internal: false, href: u };
  return null;
}

/** Does the message already carry its own "prayed" answer button? */
export const hasPrayedAction = (n) => (Array.isArray(n?.actions) ? n.actions : []).some((a) => ["prayed", "jamaat", "alone", "att_prayed", "att_jamaat", "att_alone"].includes(a?.kind));

// ---------- Sound ----------
let ctx = null;
/** Short two-tone chime (no file needed). Returns false when the browser blocks sound. */
export function playChime() {
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return false;
    ctx = ctx || new AC();
    if (ctx.state === "suspended") ctx.resume().catch(() => {});
    const t0 = ctx.currentTime;
    [[880, 0], [1320, 0.18]].forEach(([freq, at]) => {
      const o = ctx.createOscillator(); const g = ctx.createGain();
      o.type = "sine"; o.frequency.value = freq;
      g.gain.setValueAtTime(0.0001, t0 + at);
      g.gain.exponentialRampToValueAtTime(0.35, t0 + at + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + at + 0.45);
      o.connect(g).connect(ctx.destination);
      o.start(t0 + at); o.stop(t0 + at + 0.5);
    });
    return true;
  } catch { return false; }
}

let shortTimer = null;
/** The adhan, briefly (default 25 seconds), for adhan-time messages. */
export async function playShortAdhan(url, seconds = 25) {
  const ok = await playAdhan(url);
  clearTimeout(shortTimer);
  if (ok) shortTimer = setTimeout(() => stopAdhan(), seconds * 1000);
  return ok;
}
