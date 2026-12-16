// Client helpers for নামাজের হাজিরা (attendance). The server keeps the rules:
// one answer per user, date and prayer; the tracker and the reply message
// (শুকরিয়া / নসিহত) are written by the database function.
export const ATT_PRAYERS = ["fajr", "dhuhr", "asr", "maghrib", "isha"];
/** The four answers asked everywhere (web, email, push, Telegram). */
export const ATT_RESPONSES = ["jamaat", "alone", "not_prayed", "qada"];
/** Every answer kept in the database ("prayed" = answers given before জামাতে/একা). */
export const ATT_ALL_RESPONSES = ["jamaat", "alone", "prayed", "not_prayed", "qada"];
/** Reply settings (শুকরিয়া / নসিহত): জামাতে and একা share the "prayed" reply. */
export const REPLY_KEYS = ["prayed", "not_prayed", "qada"];
export const replyKeyOf = (r) => (r === "jamaat" || r === "alone" || r === "prayed" ? "prayed" : r === "qada" ? "qada" : "not_prayed");
export const ATT_LABELS = {
  bn: { jamaat: "জামাতে পড়েছি", alone: "একা পড়েছি", prayed: "নামাজ পড়েছি", not_prayed: "এখনো পড়িনি", qada: "কাযা আদায় করেছি" },
  en: { jamaat: "Prayed in jamaat", alone: "Prayed alone", prayed: "I prayed", not_prayed: "Not yet", qada: "Made it up (qada)" },
};
export const ATT_STYLE = {
  jamaat: "bg-blue-700 text-white hover:bg-blue-800",
  alone: "bg-blue-500 text-white hover:bg-blue-600",
  prayed: "bg-blue-600 text-white hover:bg-blue-700",
  not_prayed: "bg-red-600 text-white hover:bg-red-700",
  qada: "bg-slate-600 text-white hover:bg-slate-700",
};
export const ATT_BADGE = {
  jamaat: "bg-blue-200 text-blue-900 dark:bg-blue-500/30 dark:text-blue-200",
  alone: "bg-blue-100 text-blue-800 dark:bg-blue-500/20 dark:text-blue-300",
  prayed: "bg-blue-100 text-blue-800 dark:bg-blue-500/20 dark:text-blue-300",
  not_prayed: "bg-red-100 text-red-800 dark:bg-red-500/20 dark:text-red-300",
  qada: "bg-slate-100 text-slate-800 dark:bg-slate-500/20 dark:text-slate-300",
};
export const attLabel = (r, lang = "bn") => (ATT_LABELS[lang === "en" ? "en" : "bn"][r] || r);

/** Save my answer (signed-in user). Returns the server result. */
export async function sendAttendance(supabase, { date, prayer, response, source = "web" }) {
  const { data, error } = await supabase.rpc("my_attendance", { _date: date, _prayer: prayer, _response: response, _source: source });
  if (error) throw error;
  return data;
}

/** The reply the user gets, shown right after answering. */
export function thanksText(response, lang = "bn") {
  const bn = lang !== "en";
  if (replyKeyOf(response) === "prayed") return bn ? "আলহামদুলিল্লাহ! হাজিরা সংরক্ষিত হয়েছে। আল্লাহ কবুল করুন।" : "Alhamdulillah! Attendance saved. May Allah accept it.";
  if (response === "qada") return bn ? "কাজা আদায়ের হাজিরা সংরক্ষিত হয়েছে। আল্লাহ কবুল করুন।" : "Qada saved. May Allah accept it.";
  return bn ? "হাজিরা সংরক্ষিত হয়েছে। ওয়াক্ত থাকতে আদায় করে নিন; আপনার জিমেইলে একটি নসিহত যাচ্ছে।" : "Saved. Please pray while there is time; a reminder is on its way to your Gmail.";
}

/** Validation mirror of the server rules for the admin form (Bangla messages). */
export function validateScheduleForm(s = {}) {
  const errs = [];
  const clock = /^([01]\d|2[0-3]):[0-5]\d$/;
  if (s.timing === "fixed" && !clock.test(String(s.fixed_time || ""))) errs.push("নির্দিষ্ট সময় ২৪ ঘণ্টা ধরনে দিন, যেমন 13:45");
  const off = Number(s.offset_minutes);
  if (s.timing !== "fixed" && (!Number.isFinite(off) || off < -240 || off > 600)) errs.push("মিনিট −২৪০ থেকে +৬০০ এর মধ্যে দিন");
  const rc = Number(s.repeat_count);
  if (!(rc >= 1 && rc <= 12)) errs.push("দিনে কতবার: ১ থেকে ১২");
  if (rc > 1 && !(Number(s.repeat_interval_minutes) >= 1 && Number(s.repeat_interval_minutes) <= 240)) errs.push("কত মিনিট পরপর: ১ থেকে ২৪০");
  if (!(s.channels || []).length) errs.push("নোটিফিকেশন বা জিমেইল, অন্তত একটি বাছাই করুন");
  if (s.prayer !== "jumuah" && !(s.weekdays || []).length) errs.push("অন্তত একটি দিন বাছাই করুন");
  if (!String(s.title || "").trim()) errs.push("শিরোনাম লিখুন");
  if (!String(s.body || "").trim()) errs.push("মূল লেখা লিখুন");
  return errs;
}

/** Plain-Bangla description of when a schedule sends. */
export function describeSchedule(s, prayerName) {
  const n = (x) => new Intl.NumberFormat("bn-BD").format(x);
  let when;
  if (s.timing === "fixed") when = `প্রতিদিন ${s.fixed_time}-এ`;
  else {
    const base = s.timing === "jamaat" ? "জামাতের" : "ওয়াক্ত শুরুর";
    const off = Number(s.offset_minutes) || 0;
    when = off === 0 ? `ঠিক ${base} সময়ে` : off < 0 ? `${base} ${n(-off)} মিনিট আগে` : `${base} ${n(off)} মিনিট পরে`;
  }
  const rep = Number(s.repeat_count) > 1 ? `, মোট ${n(s.repeat_count)} বার (${n(s.repeat_interval_minutes)} মিনিট পরপর, উত্তর দিলে থামবে)` : "";
  return `${prayerName}: ${when}${rep}`;
}
