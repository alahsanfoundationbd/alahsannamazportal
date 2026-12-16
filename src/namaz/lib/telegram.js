// Website ⇄ Telegram helpers (Edge Functions telegram-link / telegram-auth).
export const TG_PENDING_KEY = "namaz.telegram.pending";
export const TG_PREFS = [
  ["fajr_enabled", "ফজর", "Fajr"], ["dhuhr_enabled", "যোহর", "Dhuhr"], ["asr_enabled", "আসর", "Asr"], ["maghrib_enabled", "মাগরিব", "Maghrib"], ["isha_enabled", "এশা", "Isha"],
  ["daily_schedule_enabled", "প্রতিদিন সকালে আজকের সময়সূচি", "Daily timetable every morning"], ["dua_enabled", "দৈনিক দোয়া", "Daily dua"],
  ["hadith_enabled", "হাদিস ও কুরআনের আয়াত", "Hadith & Qur'an verses"], ["announcements_enabled", "ইসলামিক ঘোষণা", "Islamic announcements"],
  ["system_enabled", "জরুরি সিস্টেম বার্তা", "Important system notices"],
];

/** Call an Edge Function and return its JSON; throws with the server's own message. */
export async function callFn(supabase, name, body) {
  const { data, error } = await supabase.functions.invoke(name, { body });
  if (error) {
    let j = null;
    try { j = await error.context?.json?.(); } catch { /* ignore */ }
    if (j && j.reason) return j;
    throw new Error(j?.error || error.message);
  }
  if (data && data.ok === false && !data.reason) throw new Error(data.error || "সমস্যা হয়েছে");
  return data;
}

export const savePending = (p) => { try { sessionStorage.setItem(TG_PENDING_KEY, JSON.stringify({ p, at: Date.now() })); } catch { /* ignore */ } };
export const takePending = () => {
  try {
    const raw = sessionStorage.getItem(TG_PENDING_KEY);
    sessionStorage.removeItem(TG_PENDING_KEY);
    const v = raw ? JSON.parse(raw) : null;
    return v && Date.now() - v.at < 15 * 60000 ? v.p : null;
  } catch { return null; }
};
