// Helpers of the admin message list (সব বার্তা): form checks and the timing line.
import { bnNum } from "./labels";

export const ANCHOR_BN = { waqt: "ওয়াক্ত শুরু থেকে", adhan: "আজান থেকে", jamaat: "জামাত থেকে", waqt_end: "ওয়াক্ত শেষ থেকে", fixed: "নির্দিষ্ট সময়ে (প্রতিদিন)" };
export const KIND_BN = { stage: "ধাপ", ask: "হাজিরা প্রশ্ন", last_call: "শেষ ডাক", missed: "ছুটে গেলে", nasihat: "দৈনিক নসিহত", custom: "নিজের বার্তা" };
export const blank = { kind: "custom", label: "", title_bn: "", body_bn: "", title_en: "", body_en: "", prayer: "", anchor: "jamaat", offset_minutes: -10, fixed_time: "09:00", repeat_count: 1, repeat_interval_minutes: 10, is_active: true };

/** Validation of one row before saving (same limits as the database). */
export function validateCatalogRow(r = {}) {
  const errs = [];
  if (r.kind !== "nasihat" && String(r.body_bn || "").trim().length < 2) errs.push("বাংলা লেখা দিন");
  if (String(r.title_bn || "").length > 200 || String(r.body_bn || "").length > 1500) errs.push("লেখা বেশি লম্বা (শিরোনাম ২০০, লেখা ১৫০০ অক্ষর)");
  if (r.kind === "custom" || r.kind === "nasihat") {
    if (r.anchor === "fixed" && !/^([01]\d|2[0-3]):[0-5]\d$/.test(String(r.fixed_time || ""))) errs.push("সময় ২৪ ঘণ্টা ধরনে দিন, যেমন 09:00");
    const off = Number(r.offset_minutes);
    if (r.anchor !== "fixed" && !(Number.isFinite(off) && off >= -240 && off <= 600)) errs.push("মিনিট −২৪০ থেকে +৬০০");
    const n = Number(r.repeat_count), g = Number(r.repeat_interval_minutes);
    if (!(n >= 1 && n <= 12)) errs.push("সংখ্যা ১ থেকে ১২");
    if (!(g >= 1 && g <= 240)) errs.push("ব্যবধান ১ থেকে ২৪০ মিনিট");
  }
  return errs;
}

/** When a row is sent, in words (Bangla). */
export function describeTiming(r = {}) {
  if (r.kind !== "custom" && r.kind !== "nasihat") return "ইঞ্জিনের ধাপ অনুযায়ী (মূল মস্তিষ্ক → ধাপ)";
  const n = Number(r.repeat_count) || 1;
  const rep = n > 1 ? `, মোট ${bnNum(n)} বার, ${bnNum(r.repeat_interval_minutes)} মিনিট পরপর` : "";
  if (r.anchor === "fixed") return `প্রতিদিন ${r.fixed_time || "—"}${rep}`;
  const off = Number(r.offset_minutes) || 0;
  const rel = off === 0 ? "ঠিক তখন" : off < 0 ? `${bnNum(-off)} মিনিট আগে` : `${bnNum(off)} মিনিট পরে`;
  return `${ANCHOR_BN[r.anchor] || r.anchor} ${rel}${rep}`;
}

