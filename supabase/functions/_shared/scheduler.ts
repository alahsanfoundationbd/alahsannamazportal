// Plans the queue: admin rules (when any rule is on) or the older per-user
// reminders, plus scheduled announcements. Used by the cron scheduler, the
// dispatcher (announcements, every minute) and the admin "re-plan now" action.
import * as adhan from "npm:adhan@4.4.3";
import type { SupabaseClient } from "npm:@supabase/supabase-js@2.49.4";
import { enqueue, healthLog, loadCatalog, platformSettings } from "./server.ts";
import { mirrorToTelegram } from "./telegramCore.js";
import { enabledChannels, planAnnouncementJobs, planUserJobs } from "./notifyCore.js";
import { jamaatPolicy, pickMosque } from "./jamaatCore.js";
import { LEGACY_REMINDER_KINDS, activeRulesFor, planRuleJobsForUser } from "./ruleCore.js";
import { planAttendanceJobsForUser } from "./attendanceCore.js";
import { BRAIN_PRAYERS, learnProfile, normalizeBrain, planBrainJobsForUser } from "./brainCore.js";
import { planTelegramAnnouncement, planTelegramJobs } from "./telegram.ts";

const PAGE = 500;

/**
 * Email-verified flags for a page of users, looked up in parallel (bounded),
 * instead of one auth call after another.
 */
export async function emailVerifiedMap(db: SupabaseClient, ids: string[], concurrency = 20) {
  const out = new Map<string, boolean>();
  let i = 0;
  const worker = async () => {
    while (i < ids.length) {
      const id = ids[i++];
      try {
        const { data } = await db.auth.admin.getUserById(id);
        out.set(id, Boolean(data?.user?.email_confirmed_at));
      } catch { out.set(id, false); }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, ids.length) }, worker));
  return out;
}

/** Every user with preferences, with email-verified and push-device flags. */
/**
 * Users with somewhere to push to: an active browser subscription, or the Android app with
 * notifications allowed. Same { data: [{ user_id }] } shape as the old push_subscriptions query.
 */
async function pushUsers(db: SupabaseClient, ids: string[]) {
  const [web, phones] = await Promise.all([
    db.from("push_subscriptions").select("user_id").in("user_id", ids).eq("is_active", true),
    db.from("native_devices").select("user_id").in("user_id", ids).eq("is_active", true).eq("can_notify", true),
  ]);
  // native_devices is missing until the Android migration runs: ignore that error.
  return { data: [...(web.data || []), ...(phones.error ? [] : phones.data || [])], error: null };
}

export async function loadAudience(db: SupabaseClient) {
  const out: any[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data: prefs, error } = await db.from("notification_preferences").select("*").eq("admin_paused", false)
      .order("user_id").range(from, from + PAGE - 1);
    if (error) throw error;
    if (!prefs?.length) break;
    const ids = prefs.map((p: any) => p.user_id);
    const [{ data: profiles }, { data: subs }] = await Promise.all([
      db.from("profiles").select("id,is_active").in("id", ids),
      pushUsers(db, ids),
    ]);
    const verified = await emailVerifiedMap(db, ids);
    for (const p of prefs) {
      const profile = profiles?.find((x: any) => x.id === p.user_id);
      if (!profile || profile.is_active === false) continue;
      out.push({ id: p.user_id, emailVerified: Boolean(verified.get(p.user_id)), hasPush: Boolean(subs?.some((s: any) => s.user_id === p.user_id)), prefs: p });
    }
    if (prefs.length < PAGE) break;
  }
  return out;
}

/** Announcements whose send time has come: published, "notify users", not sent, not cancelled. */
export async function planDueAnnouncements(db: SupabaseClient, now = new Date(), audience: any[] | null = null) {
  const { data: anns, error } = await db.from("announcements").select("*").eq("is_published", true).eq("notify_users", true)
    .is("notified_at", null).is("cancelled_at", null).lte("starts_at", now.toISOString());
  if (error) throw error;
  if (!anns?.length) return 0;
  const settings = await platformSettings(db);
  const global = settings.notifications_global || {};
  if (global.paused) return 0;
  const users = audience || await loadAudience(db);
  let inserted = 0;
  for (const a of anns) {
    // Claim it first so two runs never send the same announcement twice.
    const { data: claimed } = await db.from("announcements").update({ notified_at: now.toISOString() })
      .eq("id", a.id).is("notified_at", null).select("id");
    if (!claimed?.length) continue;
    inserted += await enqueue(db, planAnnouncementJobs(a, users, global, now));
    try { inserted += await planTelegramAnnouncement(db, a, now); }
    catch (e) { await healthLog(db, "telegram", "warning", `Telegram announcement planning failed: ${String((e as Error)?.message || e).slice(0, 300)}`); }
  }
  return inserted;
}

export async function runScheduler(db: SupabaseClient, now = new Date()) {
  const settings = await platformSettings(db);
  const global = settings.notifications_global || {};
  if (global.paused) {
    await healthLog(db, "scheduler", "warning", "skipped: notifications paused globally");
    return { ok: true, paused: true };
  }
  const lookahead = Number(settings.scheduler?.lookahead_hours ?? 6);
  const ramadan = settings.ramadan || {};
  const defaultLoc = settings.default_location || null;
  const defaultCalc = settings.default_calculation || {};
  const policy = jamaatPolicy(settings.jamaat_reminders);
  const [{ data: overrides }, { data: mosques }, { data: ruleRows }, { data: sections }, { data: attSchedules }] = await Promise.all([
    db.from("prayer_time_overrides").select("*").eq("is_active", true),
    db.from("mosques").select("id,name,jamaat_times,adhan_times,is_default").eq("is_active", true),
    db.from("notification_rules").select("*").eq("is_active", true),
    db.from("notification_sections").select("*"),
    db.from("attendance_schedules").select("*").eq("is_active", true),
  ]);
  // The central brain owns the prayer message stream (push / inbox) when it is on;
  // the admin's Gmail rules, attendance schedules, Sehri/Iftar and announcements stay.
  const brain = normalizeBrain(settings.brain);
  const streamRule = (r: any) => BRAIN_PRAYERS.includes(r.prayer) && (r.channels || []).some((c: string) => c !== "email");
  // Only messages whose section tab is on count.
  const rules = activeRulesFor(ruleRows || [], sections || []).filter((r: any) => !(brain.enabled && streamRule(r)));
  const { data: library } = brain.enabled ? await db.from("brain_messages").select("id,kind,stage,prayer,is_active,source,body_bn").eq("is_active", true) : { data: [] };
  // The admin's message list: edited texts, switched-off steps, own messages, daily nasihat.
  const catalog = brain.enabled ? await loadCatalog(db) : [];
  // Telegram gets the very same rows as the website (same time, same text, same count).
  const tg = settings.telegram || {};
  const tgOn = tg.enabled !== false;
  const mirrored = new Set<string>();
  const attendancePrayers = [...new Set((attSchedules || []).map((s: any) => s.prayer === "jumuah" ? "dhuhr" : s.prayer))];
  if (brain.enabled) {
    // One stream, no duplicates: the older reminders and the push/inbox rule messages stop.
    await db.from("notification_jobs").update({ status: "cancelled", last_error: "মূল মস্তিষ্ক চালু: বার্তা এখন মস্তিষ্ক পাঠায়" })
      .in("status", ["pending", "retry"]).in("kind", ["prayer_reminder", "jamaat_reminder", "nasihat", "jumuah"]);
    await db.from("notification_jobs").update({ status: "cancelled", last_error: "মূল মস্তিষ্ক চালু: বার্তা এখন মস্তিষ্ক পাঠায়" })
      .in("status", ["pending", "retry"]).eq("kind", "rule_reminder").in("channel", ["push", "in_app"]).in("payload->>prayer_key", BRAIN_PRAYERS);
  } else {
    await db.from("notification_jobs").update({ status: "cancelled", last_error: "অ্যাডমিন মূল মস্তিষ্ক বন্ধ করেছেন" })
      .in("status", ["pending", "retry"]).like("kind", "brain_%");
  }
  const prayerRules = rules.filter((r: any) => r.prayer !== "iftar");
  const iftarRules = rules.filter((r: any) => r.prayer === "iftar");
  const day = (n: number) => new Date(now.getTime() + n * 86400000).toISOString().slice(0, 10);
  const { data: calendar } = await db.from("mosque_jamaat_calendar").select("mosque_id,jamaat_date,jamaat_times,adhan_times,note")
    .gte("jamaat_date", day(-2)).lte("jamaat_date", day(2));

  // Admin rules replace the older per-user reminders as soon as one rule is on.
  // Iftar messages alone do not switch the prayer reminders over; they only replace the old Iftar reminder.
  const rulesMode = prayerRules.length > 0;
  const iftarMode = iftarRules.length > 0;
  const replaced = [...(rulesMode ? LEGACY_REMINDER_KINDS : []), ...(iftarMode ? ["iftar"] : [])];
  if (replaced.length) {
    await db.from("notification_jobs").update({ status: "cancelled", last_error: "অ্যাডমিনের নিয়ম চালু হওয়ায় পুরনো রিমাইন্ডার বাতিল" })
      .in("status", ["pending", "retry"]).in("kind", replaced);
  }

  let planned = 0, inserted = 0, users = 0, moved = 0;
  for (let from = 0; ; from += PAGE) {
    const { data: prefs, error } = await db.from("notification_preferences").select("*")
      .eq("admin_paused", false).or("in_app_enabled.eq.true,email_enabled.eq.true,push_enabled.eq.true")
      .order("user_id").range(from, from + PAGE - 1);
    if (error) throw error;
    if (!prefs?.length) break;
    const ids = prefs.map((p: any) => p.user_id);
    const since = day(-31);
    const [{ data: profiles }, { data: locs }, { data: calc }, { data: subs }, { data: jamaatRows }, { data: personal }, { data: states }, { data: tracking }, verified] = await Promise.all([
      db.from("profiles").select("id,is_active,email").in("id", ids),
      db.from("user_locations").select("*").in("user_id", ids).eq("is_default", true),
      db.from("prayer_settings").select("*").in("user_id", ids),
      pushUsers(db, ids),
      db.from("jamaat_preferences").select("*").in("user_id", ids),
      brain.enabled ? db.from("user_jamaat_schedules").select("*").in("user_id", ids).eq("is_active", true) : Promise.resolve({ data: [] }),
      brain.enabled ? db.from("user_brain_state").select("*").in("user_id", ids) : Promise.resolve({ data: [] }),
      brain.enabled ? db.from("prayer_tracking").select("user_id,prayer_date,prayer,status").in("user_id", ids).gte("prayer_date", since) : Promise.resolve({ data: [] }),
      emailVerifiedMap(db, ids),
    ]);
    const { data: tgLinked } = tgOn
      ? await db.from("telegram_accounts").select("*").in("user_id", ids).eq("is_active", true).is("blocked_at", null)
      : { data: [] };
    const rows: any[] = [];
    for (const p of prefs) {
      const profile = profiles?.find((x: any) => x.id === p.user_id);
      if (!profile || profile.is_active === false) continue;
      const user = { id: p.user_id, emailVerified: Boolean(verified.get(p.user_id)), hasPush: Boolean(subs?.some((s: any) => s.user_id === p.user_id)) };
      const loc = locs?.find((l: any) => l.user_id === p.user_id) || defaultLoc;
      const cs = { ...defaultCalc, ...(calc?.find((c: any) => c.user_id === p.user_id) || {}) };
      const channels = enabledChannels(p, global, user);
      const jpRow = jamaatRows?.find((j: any) => j.user_id === p.user_id) || null;
      const startAt = rows.length;
      if (rulesMode) {
        // Users who turned jamaat reminders off get only waqt rules; everyone else follows
        // their mosque, or the admin's default mosque.
        const mosque = pickMosque(jpRow, mosques || []);
        rows.push(...planRuleJobsForUser(adhan, {
          user, prefs: p, rules, sections: sections || [], ramadan, channels, location: loc, settings: cs, overrides: overrides || [],
          mosque, calendar: calendar || [], jamaatOptOut: jpRow ? jpRow.enabled === false : false, now, lookaheadHours: lookahead,
        }));
        // Sehri (and Iftar while no Iftar message is on) stay with the user's own switches.
        rows.push(...planUserJobs(adhan, {
          user, prefs: p, jamaat: null, policy, mosque: null, calendar: [], location: loc, settings: cs, overrides: overrides || [],
          global, ramadan, now, lookaheadHours: lookahead, channels,
        }).filter((r: any) => r.kind === "sehri" || (r.kind === "iftar" && !iftarMode)));
      } else {
        const jamaat = jpRow?.enabled ? jpRow : null;
        const mosque = jamaat ? pickMosque(jamaat, mosques || []) : null;
        rows.push(...planUserJobs(adhan, {
          user, prefs: p, jamaat, policy, mosque, calendar: calendar || [], location: loc, settings: cs, overrides: overrides || [],
          global, ramadan, now, lookaheadHours: lookahead, channels,
        }).filter((r: any) => !(iftarMode && r.kind === "iftar") && !(brain.enabled && LEGACY_REMINDER_KINDS.includes(r.kind))));
        if (iftarMode) {
          rows.push(...planRuleJobsForUser(adhan, {
            user, prefs: p, rules: iftarRules, sections: sections || [], ramadan, channels, location: loc, settings: cs,
            overrides: overrides || [], now, lookaheadHours: lookahead,
          }));
        }
      }
      // The central brain: step-by-step stream, attendance question, last call, missed alert, reports.
      if (brain.enabled) {
        const tz = cs.timezone_override || loc?.timezone || "Asia/Dhaka";
        const today = new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(now);
        const mine = (tracking || []).filter((t: any) => t.user_id === p.user_id);
        rows.push(...planBrainJobsForUser(adhan, {
          user, prefs: p, brain, channels, location: loc, settings: cs, overrides: overrides || [],
          mosque: jpRow && jpRow.enabled === false ? null : pickMosque(jpRow, mosques || []), calendar: calendar || [],
          schedules: (personal || []).filter((x: any) => x.user_id === p.user_id), ownName: jpRow?.own_mosque_name || "",
          state: (states || []).find((x: any) => x.user_id === p.user_id) || {},
          profile: learnProfile(mine, { today, threshold: brain.weak_threshold } as any),
          library: library || [], attendancePrayers, catalog, now, lookaheadHours: lookahead,
        }));
      }
      // হাজিরা messages run alongside whichever reminders are on.
      if (attSchedules?.length) {
        rows.push(...planAttendanceJobsForUser(adhan, {
          user, prefs: p, schedules: attSchedules, channels, location: loc, settings: cs, overrides: overrides || [],
          mosque: pickMosque(jpRow, mosques || []), calendar: calendar || [], now, lookaheadHours: lookahead,
        }));
      }
      // This user's Telegram chat: a copy of every brain / হাজিরা message planned above.
      const acc = (tgLinked || []).find((a: any) => a.user_id === p.user_id);
      if (acc && (brain.enabled || attSchedules?.length)) {
        const mine = rows.slice(startAt);
        if (mine.some((r: any) => String(r.kind).startsWith("brain_") || r.kind === "attendance") || !brain.enabled) {
          rows.push(...mirrorToTelegram(mine, acc, tg));
          if (brain.enabled) mirrored.add(acc.id);
        }
      }
      users++;
    }
    planned += rows.length;
    inserted += await enqueue(db, rows);
    // A changed jamaat time, mode or step count moves the brain's messages: the
    // waiting ones that are no longer in today's plan stop, so nobody gets both.
    if (brain.enabled) moved += await dropReplacedBrainJobs(db, ids, rows, now, lookahead);
    if (prefs.length < PAGE) break;
  }

  inserted += await planDueAnnouncements(db, now);
  // Telegram: the same prayer times, planned into the same queue. A Telegram problem never stops the rest.
  let telegram: any = null;
  try { telegram = await planTelegramJobs(db, { now, lookaheadHours: lookahead, mirrored }); inserted += telegram.inserted || 0; }
  catch (e) { await healthLog(db, "telegram", "warning", `Telegram planning failed: ${String((e as Error)?.message || e).slice(0, 300)}`); }
  const attendance = attSchedules?.length || 0;
  await healthLog(db, "scheduler", "ok", `users ${users}, planned ${planned}, new ${inserted}${moved ? `, moved ${moved}` : ""}${brain.enabled ? ", brain on" : ""}${rules.length ? `, rules ${rules.length}` : ""}${attendance ? `, attendance ${attendance}` : ""}`, { users, planned, inserted, moved, lookahead, rules: rules.length, attendance, brain: brain.enabled });
  return { ok: true, users, planned, inserted, rulesMode, iftarMode, attendance, brain: brain.enabled, telegram };
}

/**
 * Cancel waiting brain messages of these users that today's plan no longer has
 * (the user changed their jamaat time or mode, or the admin changed the steps).
 * Only messages more than 20 seconds away are touched, so nothing being sent
 * right now is pulled back.
 */
async function dropReplacedBrainJobs(db: any, ids: string[], rows: any[], now: Date, lookaheadHours: number) {
  const keep = new Set(rows.filter((r) => String(r.kind).startsWith("brain_")).map((r) => r.idempotency_key));
  const from = new Date(now.getTime() + 20000).toISOString();
  const to = new Date(now.getTime() + lookaheadHours * 3600000).toISOString();
  const drop: string[] = [];
  for (let off = 0; ; off += 1000) {
    const { data, error } = await db.from("notification_jobs").select("id,idempotency_key,payload")
      .in("user_id", ids).in("status", ["pending", "retry"]).like("kind", "brain_%")
      .gt("scheduled_at", from).lte("scheduled_at", to).order("id").range(off, off + 999);
    if (error || !data?.length) break;
    for (const j of data) if (!j.payload?.test && !keep.has(j.idempotency_key)) drop.push(j.id);
    if (data.length < 1000) break;
  }
  for (let i = 0; i < drop.length; i += 300) {
    await db.from("notification_jobs").update({ status: "cancelled", last_error: "নতুন সময়সূচিতে বদলে গেছে" })
      .in("id", drop.slice(i, i + 300)).in("status", ["pending", "retry"]);
  }
  return drop.length;
}
