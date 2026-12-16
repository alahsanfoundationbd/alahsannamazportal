// Delivery: claims due jobs and sends them through in-app / email (Gmail) / Web Push / the Android app
// (a local notification already scheduled on the phone, else Firebase Cloud Messaging).
import type { SupabaseClient } from "npm:@supabase/supabase-js@2.49.4";
import webpush from "npm:web-push@3.6.7";
import { INBOX_VIA, PRAYED_STOPS_KINDS, inboxActions, inboxKey, inboxMeta, processJob } from "./notifyCore.js";
import { signJamaatToken } from "./jamaatCore.js";
import { RULE_KINDS, dhakaDayBounds, emailLimit, makeRuleToken, renderRuleMessage, ruleOpenUrl, rulePushActions, sectionEnabled } from "./ruleCore.js";
import { gmailConfigured, sendGmail } from "./gmail.ts";
import { ATT_ACTIONS, ATT_LABELS, ATT_RESPONSES, attendanceOpenUrl, attendancePushActions, renderAttendanceMessage, renderAttendanceReply } from "./attendanceCore.js";
import { brandEmail, emailBrand } from "./emailBrand.js";
import { healthLog, platformSettings } from "./server.ts";
import { BRAIN_KINDS, modeSkipReason, normalizeBrain, periodSummary, renderBrainMessage, renderReportMessage, streaks } from "./brainCore.js";
import { brainAnswers as answersFor } from "./telegramCore.js";
import { loadCatalog } from "./server.ts";
import { emailVerifiedMap } from "./scheduler.ts";
import { coveredLocally, fcmMessage } from "./nativeCore.js";
import { fcmConfigured, sendFcm } from "./fcm.ts";
import { deliverTelegramJobs } from "./telegram.ts";

type Job = Record<string, any>;

function configurePush(): boolean {
  const pub = Deno.env.get("VAPID_PUBLIC_KEY"), priv = Deno.env.get("VAPID_PRIVATE_KEY");
  if (!pub || !priv) return false;
  webpush.setVapidDetails(Deno.env.get("VAPID_SUBJECT") || "mailto:admin@example.com", pub, priv);
  return true;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Run `fn` over items with at most `limit` running at once. */
async function pool<T>(items: T[], limit: number, fn: (x: T) => Promise<void>) {
  let i = 0;
  const worker = async () => { while (i < items.length) { const x = items[i++]; await fn(x); } };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}

/**
 * Claims jobs due now or within `ahead` seconds (one shard of the users),
 * waits until each job's exact second and sends them in parallel.
 *
 * Preview (`jobs` + `preview: true`): runs the same checks and rendering for the given
 * jobs without sending or changing anything, and returns each push payload. The Android
 * app uses it (device-sync) to schedule the very same messages as local notifications.
 */
export async function deliverDueJobs(db: SupabaseClient, { batch = 500, ahead = 12, shard = 0, shards = 1, concurrency = 40, jobs: given = null, preview = false }: { batch?: number; ahead?: number; shard?: number; shards?: number; concurrency?: number; jobs?: Job[] | null; preview?: boolean } = {}): Promise<any> {
  const settings = await platformSettings(db);
  const global = settings.notifications_global || {};
  const siteUrl = (Deno.env.get("SITE_URL") || "").replace(/\/$/, "");
  const manageUrl = `${siteUrl}/namaz/notifications`;
  const pushReady = configurePush();
  // Website branding (name, foundation, logo, colour) for every email; defaults when unreadable.
  const { data: siteRow } = await db.from("site_settings").select("value").eq("key", "settings").maybeSingle();
  const brand = emailBrand({ site: (siteRow as any)?.value || {}, platform: settings.branding || {}, siteUrl });

  const { data: claimed, error } = given
    ? { data: given, error: null }
    : await db.rpc("claim_notification_jobs_window", { _batch: batch, _ahead_seconds: ahead, _shard: shard, _shards: shards });
  if (error) throw error;
  const all: Job[] = claimed || [];
  if (!all.length) return { processed: 0, sent: 0, failed: 0, skipped: 0, retry: 0 };
  // Telegram jobs come from the same queue; they go out through the Telegram sender
  // (its own pacing and rate limits) while the other channels continue below.
  const tgJobs = all.filter((j) => (j.channel as string) === "telegram");
  if (tgJobs.length) {
    const rest = all.filter((j) => (j.channel as string) !== "telegram");
    const [tg, other] = await Promise.all([
      preview ? Promise.resolve({ processed: 0, sent: 0, failed: 0, skipped: 0, retry: 0 }) : deliverTelegramJobs(db, tgJobs as any[]).catch(async (e) => {
        await healthLog(db, "telegram", "error", `Telegram delivery failed: ${String((e as Error)?.message || e).slice(0, 300)}`);
        // Hand the jobs back so the next run tries them again.
        for (const j of tgJobs) await db.from("notification_jobs").update({ status: "retry", locked_at: null, next_attempt_at: new Date(Date.now() + 60000).toISOString() }).eq("id", j.id).eq("status", "processing");
        return { processed: 0, sent: 0, failed: 0, skipped: 0, retry: tgJobs.length };
      }),
      rest.length ? deliverDueJobs(db, { batch, ahead, shard, shards, concurrency, jobs: rest, preview }) : Promise.resolve({ processed: 0, sent: 0, failed: 0, skipped: 0, retry: 0 }),
    ]);
    const merged: Record<string, any> = { ...other };
    for (const k of ["processed", "sent", "failed", "skipped", "retry"]) merged[k] = ((other as any)[k] || 0) + ((tg as any)[k] || 0);
    merged.telegram = tg;
    return merged;
  }
  const jobs: Job[] = all;

  const [{ data: templates }, { data: emailTemplates }] = await Promise.all([
    db.from("notification_templates").select("*"), db.from("email_templates").select("*"),
  ]);
  const userIds = [...new Set(jobs.map((j) => j.user_id).filter(Boolean))];
  const [{ data: prefsRows }, { data: profiles }, { data: subs }] = await Promise.all([
    db.from("notification_preferences").select("*").in("user_id", userIds),
    db.from("profiles").select("id,email,is_active").in("id", userIds),
    db.from("push_subscriptions").select("*").in("user_id", userIds).eq("is_active", true),
  ]);
  // Android app installs, and the reminders each phone already holds as local notifications.
  const pushJobIds = jobs.filter((j) => j.channel === "push" && j.id).map((j) => j.id);
  const [{ data: nativeRows }, { data: coverRows }] = await Promise.all([
    db.from("native_devices").select("*").in("user_id", userIds).eq("is_active", true),
    pushJobIds.length && !preview ? db.from("native_device_jobs").select("device_id,job_id").in("job_id", pushJobIds) : Promise.resolve({ data: [] as any[] }),
  ]);
  const covered = new Set((coverRows || []).map((r: any) => `${r.device_id}|${r.job_id}`));
  const previewOut = new Map<string, any>();
  const fcmReady = fcmConfigured();
  // Jamaat reminders, nasihat and rule reminders: the user's switch, and which prayers are already marked done.
  const jamaatJobs = jobs.filter((j) => j.kind === "jamaat_reminder" || PRAYED_STOPS_KINDS.includes(j.kind));
  const jamaatUsers = [...new Set(jamaatJobs.map((j) => j.user_id))];
  const jamaatDates = [...new Set(jamaatJobs.map((j) => j.payload?.date).filter(Boolean))];
  // Admin rules referenced by these jobs (current version decides whether a waiting message still goes).
  const ruleIds = [...new Set(jobs.map((j) => j.payload?.rule_id).filter(Boolean))];
  const { data: ruleRows } = ruleIds.length ? await db.from("notification_rules").select("*").in("id", ruleIds) : { data: [] };
  const rulesById = new Map((ruleRows || []).map((r: any) => [r.id, r]));
  // Section tabs (on/off, "পড়ে নিব" follow-up text).
  const { data: sections } = await db.from("notification_sections").select("*");
  const sectionFor = (job: Job) => (sections || []).find((x: any) => x.section === job.payload?.prayer_key && x.channel === job.channel) || null;
  // Duplicate guard: the same rule message (rule, day, minute) already sent to this user on this channel.
  const dedupes = [...new Set(jobs.filter((j) => RULE_KINDS.includes(j.kind) && j.payload?.dedupe).map((j) => j.payload.dedupe))];
  const sentKeys = new Set<string>();
  if (dedupes.length) {
    const { data: done } = await db.from("notification_jobs").select("user_id,channel,payload->>dedupe")
      .eq("status", "sent").in("user_id", userIds).in("payload->>dedupe", dedupes);
    for (const d of (done || []) as any[]) sentKeys.add(`${d.user_id}|${d.channel}|${d.dedupe}`);
  }
  const dedupeKey = (job: Job) => (job.payload?.dedupe ? `${job.user_id}|${job.channel}|${job.payload.dedupe}` : "");
  // হাজিরা: schedules of these jobs, and who already answered (one answer per prayer and day).
  const attJobs = jobs.filter((j) => j.kind === "attendance");
  const scheduleIds = [...new Set(attJobs.map((j) => j.payload?.schedule_id).filter(Boolean))];
  const { data: scheduleRows } = scheduleIds.length ? await db.from("attendance_schedules").select("*").in("id", scheduleIds) : { data: [] };
  const schedulesById = new Map((scheduleRows || []).map((r: any) => [r.id, r]));
  const attUsers = [...new Set(attJobs.map((j) => j.user_id))];
  const attDates = [...new Set(attJobs.map((j) => j.payload?.date).filter(Boolean))];
  const { data: attAnswers } = attUsers.length
    ? await db.from("attendance_responses").select("user_id,prayer_date,prayer").in("user_id", attUsers).in("prayer_date", attDates)
    : { data: [] };
  const attended = new Set((attAnswers || []).map((a: any) => `${a.user_id}|${a.prayer_date}|${a.prayer}`));
  const replies = settings.attendance_replies || {};
  // Central brain: settings, library texts, users' modes, and who already answered.
  const brain = normalizeBrain(settings.brain);
  const brainJobs = jobs.filter((j) => BRAIN_KINDS.includes(j.kind));
  const brainUsers = [...new Set(brainJobs.map((j) => j.user_id))];
  const brainDates = [...new Set(brainJobs.map((j) => j.payload?.date).filter(Boolean))];
  const contentIds = [...new Set(brainJobs.map((j) => j.payload?.content_id).filter(Boolean))];
  const [{ data: contents }, { data: states }, { data: brainAnswers }] = brainJobs.length
    ? await Promise.all([
      contentIds.length ? db.from("brain_messages").select("*").in("id", contentIds) : Promise.resolve({ data: [] }),
      db.from("user_brain_state").select("*").in("user_id", brainUsers),
      brainDates.length ? db.from("attendance_responses").select("user_id,prayer_date,prayer").in("user_id", brainUsers).in("prayer_date", brainDates) : Promise.resolve({ data: [] }),
    ])
    : [{ data: [] }, { data: [] }, { data: [] }];
  const contentById = new Map((contents || []).map((c: any) => [c.id, c]));
  // The admin's message list (edited texts and own messages); missing table = built-in texts.
  const catalog = brainJobs.length ? await loadCatalog(db) : [];
  for (const a of (brainAnswers || []) as any[]) attended.add(`${a.user_id}|${a.prayer_date}|${a.prayer === "jumuah" ? "dhuhr" : a.prayer}`);
  const brainReason = (job: Job) => {
    if (!BRAIN_KINDS.includes(job.kind)) return null;
    if (!brain.enabled) return "অ্যাডমিন মূল মস্তিষ্ক বন্ধ করেছেন";
    const st = (states || []).find((x: any) => x.user_id === job.user_id) || {};
    return modeSkipReason({ kind: job.kind, stage: job.payload?.stage }, st, new Date(job.scheduled_at), job.payload?.timezone || "Asia/Dhaka");
  };
  const ruleFor = (job: Job) => job.kind === "rule_test" ? (job.payload?.rule_snapshot || null) : (rulesById.get(job.payload?.rule_id) || null);
  // Gmail daily limit (Bangladesh day): emails already sent today.
  const limit = emailLimit(settings);
  const { start: dayStart, next: nextDay } = dhakaDayBounds();
  const hasEmail = jobs.some((j) => j.channel === "email");
  let sentToday = 0;
  if (hasEmail) {
    const { count } = await db.from("notification_logs").select("id", { count: "exact", head: true })
      .eq("channel", "email").eq("status", "sent").gte("created_at", dayStart.toISOString());
    sentToday = count || 0;
  }
  const ruleActionFn = `${(Deno.env.get("SUPABASE_URL") || "").replace(/\/$/, "")}/functions/v1/rule-action`;
  const adhanDefault = settings.adhan?.audio_url || "/namaz-adhan.mp3";
  const [{ data: jamaatPrefs }, { data: answers }, { data: tracked }] = jamaatUsers.length
    ? await Promise.all([
      db.from("jamaat_preferences").select("user_id,enabled").in("user_id", jamaatUsers),
      db.from("jamaat_responses").select("user_id,prayer_date,prayer,response").in("user_id", jamaatUsers).in("prayer_date", jamaatDates),
      db.from("prayer_tracking").select("user_id,prayer_date,prayer,status").in("user_id", jamaatUsers).in("prayer_date", jamaatDates).in("status", ["on_time", "late", "qada", "jamaat"]),
    ])
    : [{ data: [] }, { data: [] }, { data: [] }];
  const prayed = new Set<string>([
    ...(answers || []).filter((a: any) => a.response === "prayed").map((a: any) => `${a.user_id}|${a.prayer_date}|${a.prayer}`),
    ...(tracked || []).map((t: any) => `${t.user_id}|${t.prayer_date}|${t.prayer}`),
  ]);
  const actionSecret = Deno.env.get("JAMAAT_ACTION_SECRET") || Deno.env.get("CRON_SECRET") || "";
  const respondFn = `${(Deno.env.get("SUPABASE_URL") || "").replace(/\/$/, "")}/functions/v1/jamaat-respond`;

  /** Signed one-tap answer links for a jamaat reminder (valid until 6h after the jamaat). */
  const jamaatVars = async (job: Job) => {
    if (job.kind !== "jamaat_reminder" || !actionSecret) return {};
    const p = job.payload || {};
    const fields = { u: job.user_id, d: p.date, p: p.prayer, e: String(Math.floor(new Date(p.prayer_time).getTime() / 1000) + 6 * 3600) };
    const sig = await signJamaatToken(fields, actionSecret);
    const qs = new URLSearchParams({ ...fields, s: sig }).toString();
    const base = `${siteUrl}/namaz/respond?${qs}`;
    return { respond_url: base, going_url: `${base}&r=going`, later_url: `${base}&r=later`, prayed_url: `${base}&r=prayed`, preparing_url: `${base}&r=preparing`, _token: { ...fields, s: sig } };
  };

  /** Signed one-click "stop emails" link for a user (valid 90 days). */
  const unsubscribeUrl = async (userId: string) => {
    if (!actionSecret || !userId) return "";
    const t = await makeRuleToken({ userId, action: "unsubscribe", expiresAt: new Date(Date.now() + 90 * 86400000) }, actionSecret);
    return `${siteUrl}/namaz/action?${new URLSearchParams(t as any).toString()}`;
  };
  /** Signed tokens for the rule buttons ("prayed" / "snooze"), valid until 12h after the prayer time. */
  const ruleTokens = async (job: Job, rule: any) => {
    const p = job.payload || {};
    if (!actionSecret || !job.user_id || !p.date || !p.prayer) return {};
    const exp = new Date(Math.max(Date.now(), new Date(p.prayer_time || Date.now()).getTime()) + 12 * 3600000);
    const out: Record<string, any> = {};
    for (const b of (rule?.buttons || [])) {
      if (!["prayed", "snooze", "later", "done"].includes(b?.action)) continue;
      out[b.action] = await makeRuleToken({ userId: job.user_id, date: p.date, prayer: p.prayer, action: b.action, ruleId: rule?.id || "-", expiresAt: exp }, actionSecret);
    }
    return out;
  };
  /** Signed tokens for the three attendance answers (valid 36 hours). */
  const attendanceTokens = async (job: Job) => {
    const p = job.payload || {};
    if (!actionSecret || !job.user_id || !p.date || !p.prayer) return {};
    const exp = new Date(Date.now() + 36 * 3600000);
    const out: Record<string, any> = {};
    for (const r of ATT_RESPONSES) {
      out[r] = await makeRuleToken({ userId: job.user_id, date: p.date, prayer: p.prayer, action: (ATT_ACTIONS as any)[r], ruleId: p.schedule_id || "-", expiresAt: exp }, actionSecret);
    }
    return out;
  };
  /** Rule messages: content from the admin's rule, buttons as signed links. */
  /** Signed one-tap answers for a brain message (same tokens as the attendance question). */
  const brainTokens = async (job: Job, which: string[]) => {
    const p = job.payload || {};
    if (!actionSecret || !job.user_id || !p.date || !p.prayer) return {} as Record<string, any>;
    const exp = new Date(Date.now() + 36 * 3600000);
    const out: Record<string, any> = {};
    for (const r of which) out[r] = await makeRuleToken({ userId: job.user_id, date: p.date, prayer: p.prayer, action: (ATT_ACTIONS as any)[r], ruleId: "-", expiresAt: exp }, actionSecret);
    return out;
  };
  const BRAIN_BUTTONS: Record<string, Record<string, string>> = {
    bn: { prayed: "নামাজ পড়েছি", jamaat: "জামাতে পড়েছি", alone: "একা পড়েছি", not_prayed: "এখনো পড়িনি", qada: "কাযা আদায় করেছি" },
    en: { prayed: "I prayed", jamaat: "Prayed in jamaat", alone: "Prayed alone", not_prayed: "Not yet", qada: "Made it up (qada)" },
  };
  const renderBrain = async (job: Job) => {
    const p = job.payload || {};
    const lang = p.language === "en" ? "en" : "bn";
    if (job.kind === "brain_report") {
      const [{ data: rows }, { data: recent }] = await Promise.all([
        db.from("prayer_tracking").select("prayer_date,prayer,status").eq("user_id", job.user_id).gte("prayer_date", p.from).lte("prayer_date", p.to),
        db.from("prayer_tracking").select("prayer_date,prayer,status").eq("user_id", job.user_id).gte("prayer_date", new Date(Date.now() - 400 * 86400000).toISOString().slice(0, 10)),
      ]);
      const sum = periodSummary(rows || [], { from: p.from, to: p.to });
      const msg: any = renderReportMessage(p, sum, streaks(recent || [], p.to));
      msg.link = "/namaz/dashboard";
      msg.subject = msg.title;
      msg.text = msg.body;
      msg.inbox = [{ label: lang === "en" ? "Open my dashboard" : "আমার ড্যাশবোর্ড দেখুন", url: "/namaz/dashboard" }];
      return msg;
    }
    const content = p.content_id ? contentById.get(p.content_id) || null : null;
    const msg: any = renderBrainMessage({ ...p, kind: job.kind }, content, catalog);
    const which: string[] = answersFor(job.kind);
    const tokens = await brainTokens(job, which);
    const urls = Object.fromEntries(Object.entries(tokens).map(([r, t]) => [r, `${siteUrl}/namaz/action?${new URLSearchParams(t as any).toString()}`]));
    msg.link = p.adhan ? `/namaz?adhan=${p.prayer}` : job.kind === "brain_ask" ? attendanceOpenUrl(p) : `/namaz?prayer=${p.prayer}`;
    msg.inbox = [
      ...(p.adhan ? [{ label: lang === "en" ? "Play the adhan" : "আজান শুনুন", url: `/namaz?adhan=${p.prayer}` }] : []),
      ...which.filter((r) => urls[r]).map((r) => ({ label: BRAIN_BUTTONS[lang][r], url: urls[r], kind: r })),
    ];
    msg.brainPush = {
      actions: which.slice(0, 2).filter((r) => tokens[r]).map((r) => ({ action: (ATT_ACTIONS as any)[r], title: BRAIN_BUTTONS[lang][r] })),
      respond: Object.fromEntries(which.filter((r) => tokens[r]).map((r) => [(ATT_ACTIONS as any)[r], tokens[r]])),
    };
    msg.subject = msg.title;
    msg.text = msg.body;
    return msg;
  };
  const render = async (job: Job) => {
    if (BRAIN_KINDS.includes(job.kind)) return await renderBrain(job);
    if (job.kind === "attendance") {
      const schedule = schedulesById.get(job.payload?.schedule_id);
      if (!schedule) return null;
      const tokens = await attendanceTokens(job);
      const actionUrls = Object.fromEntries(Object.entries(tokens).map(([r, t]) => [r, `${siteUrl}/namaz/action?${new URLSearchParams(t as any).toString()}`]));
      const unsub = job.channel === "email" ? await unsubscribeUrl(job.user_id) : "";
      const msg: any = renderAttendanceMessage(schedule, job.payload || {}, { actionUrls, brand, unsubscribeUrl: unsub, manageUrl });
      msg.link = attendanceOpenUrl(job.payload || {});
      msg.att = attendancePushActions(tokens, job.payload?.language === "en" ? "en" : "bn");
      // Inbox (bell) buttons: the same three signed answers as the email.
      const attLang = job.payload?.language === "en" ? "en" : "bn";
      msg.inbox = Object.entries(actionUrls).map(([r, url]) => ({ label: (ATT_LABELS as any)[attLang][r], url, kind: r }));
      msg.unsubscribe = unsub;
      return msg;
    }
    if (job.kind === "attendance_reply") {
      const msg: any = renderAttendanceReply(replies, job.payload || {}, { brand, siteUrl, manageUrl });
      msg.link = "/namaz/tracker";
      return msg;
    }
    if (!job.kind?.startsWith("rule_")) return null;
    const rule = ruleFor(job);
    if (!rule) return null;
    const tokens = await ruleTokens(job, rule);
    const actionUrls = Object.fromEntries(Object.entries(tokens).map(([a, t]) => [a, `${siteUrl}/namaz/action?${new URLSearchParams(t as any).toString()}`]));
    const unsub = job.channel === "email" ? await unsubscribeUrl(job.user_id) : "";
    const msg: any = renderRuleMessage(rule, job.payload || {}, { siteUrl, actionUrls, unsubscribeUrl: unsub, manageUrl, section: sectionFor(job), brand });
    msg.link = ruleOpenUrl(job.payload || {}, adhanDefault);
    msg.push = rulePushActions(rule, job.payload || {}, { adhanUrl: ruleOpenUrl({ ...(job.payload || {}), adhan: true }, adhanDefault), respondTokens: tokens });
    // Inbox (bell) buttons: "আজান শুনুন", the rule's links and its one-tap answers.
    msg.inbox = [
      ...(job.payload?.adhan ? [{ label: "আজান শুনুন", url: ruleOpenUrl({ ...(job.payload || {}), adhan: true }, adhanDefault) }] : []),
      ...((rule.buttons || []) as any[]).map((b: any) => b?.action === "link" ? { label: b.label, url: b.url }
        : actionUrls[b?.action] ? { label: b.label, url: actionUrls[b.action], kind: b.action } : null).filter(Boolean),
    ];
    msg.unsubscribe = unsub;
    return msg;
  };

  // Email-verified flags only matter for Gmail jobs; looked up in parallel.
  const verified = await emailVerifiedMap(db, [...new Set(jobs.filter((j) => j.channel === "email").map((j) => j.user_id).filter(Boolean))]);

  /**
   * Bell inbox: every message that goes out (push, Gmail or in-app) is also kept in the
   * user's chat-style inbox, once per reminder. "delivered" adds the channel to the
   * message's "via" list; a failed push/Gmail still leaves the message in the inbox.
   */
  const inboxButtons = (job: Job, msg: any) => {
    if (Array.isArray(msg.inbox)) return msg.inbox;
    if (job.kind === "jamaat_reminder" && msg.token && msg.link) {
      const en = job.payload?.language === "en";
      return [
        { label: en ? "I prayed" : "নামাজ পড়েছি", url: `${msg.link}&r=prayed`, kind: "prayed" },
        { label: en ? "Getting ready" : "প্রস্তুত হচ্ছি", url: `${msg.link}&r=preparing`, kind: "preparing" },
      ];
    }
    return [];
  };
  const toInbox = async (job: Job, msg: any, channel: string, delivered: boolean) => {
    const key = inboxKey(job);
    if (!key || !msg) return { error: null };
    return await db.rpc("inbox_record", {
      _user: job.user_id, _key: key, _kind: job.kind, _title: msg.title || msg.subject || "", _body: msg.body || msg.text || "",
      _link: msg.link || null, _via: delivered ? (INBOX_VIA as any)[channel] || null : null, _job: job.id || null,
      _meta: inboxMeta(job), _actions: inboxActions(inboxButtons(job, msg), siteUrl),
    });
  };

  const send: Record<string, (job: Job, msg: any, ctx?: any) => Promise<any>> = {
    in_app: async (job: Job, msg: any) => {
      const { error } = await toInbox(job, msg, "in_app", true);
      return error ? { ok: false, error: error.message, provider: "in_app" } : { ok: true, provider: "in_app" };
    },
    email: async (job: Job, msg: any, ctx: any) => {
      if (!gmailConfigured()) return { ok: false, permanent: true, provider: "gmail", error: "Gmail is not connected (GMAIL_* secrets missing)" };
      if (!ctx.email) return { ok: false, permanent: true, provider: "gmail", error: "user has no email" };
      if (sentToday >= limit) {
        const error = `Gmail দৈনিক সীমা (${limit}) পূর্ণ`;
        // Announcements wait for tomorrow; time-bound reminders are skipped (they would arrive too late).
        return job.kind === "announcement"
          ? { ok: false, provider: "gmail", error: `${error}: আগামীকাল যাবে`, defer_until: new Date(nextDay.getTime() + 60000).toISOString() }
          : { ok: false, skipped: true, provider: "gmail", error };
      }
      const unsub = msg.unsubscribe || await unsubscribeUrl(job.user_id);
      const headers: Record<string, string> = unsub
        ? { "List-Unsubscribe": `<${unsub}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" }
        : { "List-Unsubscribe": `<${manageUrl}>` };
      // Older stored templates and plain-text messages get the same branded layout as rule messages.
      const html = brandEmail(brand, {
        html: msg.html, text: msg.text || msg.body, subject: msg.subject || msg.title, lang: job.payload?.language === "en" ? "en" : "bn",
        // Older templates already carry the settings link; add it only when missing.
        links: msg.html && String(msg.html).includes(manageUrl) ? [] : [{ label: job.payload?.language === "en" ? "Notification settings" : "নোটিফিকেশন সেটিংস", href: manageUrl }],
      });
      const result = await sendGmail({ to: ctx.email, subject: msg.subject, html, text: msg.text, headers, fromName: brand.siteName });
      if (result.ok) sentToday++;
      return { ...result, provider: "gmail" };
    },
    push: async (job: Job, msg: any, ctx: any) => {
      const devices = ctx.pushSubs || [];
      const phones = ctx.nativeDevices || [];
      if (!preview && !devices.length && !phones.length) return { ok: false, permanent: true, provider: "push", error: "no active push devices" };
      const en = job.payload?.language === "en";
      const isNow = Number(job.payload?.minutes) === 0;
      // Before the jamaat: "Preparing" / "Later". When it starts: "Going" / "Later".
      const actions = isNow
        ? (en ? [{ action: "going", title: "Going to pray" }, { action: "later", title: "I'll pray later" }]
          : [{ action: "going", title: "নামাজে যাচ্ছি" }, { action: "later", title: "পরে পড়ব" }])
        : (en ? [{ action: "preparing", title: "Getting ready" }, { action: "later", title: "I'll pray later" }]
          : [{ action: "preparing", title: "প্রস্তুত হচ্ছি" }, { action: "later", title: "পরে পড়ব" }]);
      // The adhan message opens the pop-up that plays the adhan; the "get ready"
      // reminders before it and the ones after it open the pop-up without the sound.
      const isAdhan = Boolean(job.payload?.adhan);
      const openUrl = job.payload?.prayer ? `/namaz?${isAdhan ? "adhan" : "prayer"}=${job.payload.prayer}` : msg.link;
      const isAdhanRule = Boolean(job.payload?.adhan);
      const brainLoud = ["adhan", "urgent", "jamaat"].includes(job.payload?.stage) || ["brain_ask", "brain_missed"].includes(job.kind);
      const payload = JSON.stringify(msg.brainPush
        ? {
          title: msg.title, body: msg.body, url: msg.link, tag: job.payload?.tag || job.idempotency_key,
          brand: brand.siteName || "", step: job.kind === "brain_step" && Number(job.payload?.total) > 1 ? `${job.payload.step}/${job.payload.total}` : "",
          requireInteraction: brainLoud, adhan: Boolean(job.payload?.adhan), audio: job.payload?.adhan ? adhanDefault : null,
          attendance: job.kind === "brain_ask", important: Boolean(job.payload?.important),
          vibrate: job.payload?.adhan ? [800, 300, 800, 300, 800, 300, 1200] : brainLoud ? [400, 200, 400, 200, 700] : [300, 150, 300],
          actions: msg.brainPush.actions, respond_url: ruleActionFn, respond_map: msg.brainPush.respond,
        }
        : job.kind === "brain_report"
        ? { title: msg.title, body: msg.body, url: msg.link, tag: job.payload?.dedupe || job.idempotency_key, brand: brand.siteName || "" }
        : job.kind === "attendance" && msg.att
        ? {
          title: msg.title, body: msg.body, url: msg.link, tag: job.payload?.tag || job.idempotency_key, requireInteraction: true,
          attendance: true, vibrate: [400, 200, 400, 200, 700],
          actions: msg.att.actions, respond_url: ruleActionFn, respond_map: msg.att.respond,
        }
        : job.kind === "attendance_reply"
        ? { title: msg.title, body: msg.body, url: msg.link, tag: job.payload?.tag || job.idempotency_key, vibrate: [200, 100, 200] }
        : job.kind?.startsWith("rule_") && msg.push
        ? {
          title: msg.title, body: msg.body, url: msg.link, tag: job.kind === "rule_test" ? `test:${job.id}` : (job.payload?.tag || job.idempotency_key),
          // Brand line under the text, and "৩/৫" so repeated reminders don't look like duplicates.
          brand: brand.siteName || "", step: Number(job.payload?.total) > 1 ? `${job.payload.step}/${job.payload.total}` : "",
          requireInteraction: true, adhan: isAdhanRule, audio: isAdhanRule ? (job.payload?.adhan_url || adhanDefault) : null,
          vibrate: isAdhanRule ? [800, 300, 800, 300, 800, 300, 1200] : [300, 150, 300, 150, 600],
          actions: msg.push.actions, links: msg.push.links, respond_url: ruleActionFn, respond_map: msg.push.respond,
        }
        : job.kind === "jamaat_reminder" && msg.token
        ? {
          title: msg.title, body: msg.body, url: openUrl, tag: job.payload?.tag || job.idempotency_key, requireInteraction: true,
          adhan: isAdhan, step: job.payload?.step || null,
          // Alarm-like vibration for the adhan, a shorter one for the reminders.
          vibrate: isAdhan ? [800, 300, 800, 300, 800, 300, 1200] : [300, 150, 300, 150, 600], actions,
          respond: { url: respondFn, body: msg.token },
        }
        : job.kind === "prayer_reminder" && Number(job.payload?.minutes) === 0
          // No mosque chosen: the adhan is called when the waqt begins.
          ? { title: msg.title, body: msg.body, url: `/namaz?adhan=${job.payload?.prayer}`, tag: job.idempotency_key, adhan: true, requireInteraction: true, vibrate: [800, 300, 800, 300, 800, 300, 1200] }
          : { title: msg.title, body: msg.body, url: msg.link, tag: job.idempotency_key });
      if (preview) { previewOut.set(job.id, JSON.parse(payload)); return { ok: true, provider: "preview" }; }
      const logs: any[] = [];
      let anyOk = false, allGone = true;
      if (devices.length && !pushReady) logs.push({ status: "failed", provider: "webpush", error: "VAPID keys not configured" });
      for (const s of pushReady ? devices : []) {
        try {
          const r = await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload, { TTL: 1800, urgency: "high" });
          anyOk = true; allGone = false;
          logs.push({ status: "sent", provider: "webpush", provider_status: r.statusCode, provider_response: { device: s.device_label } });
          await db.from("push_subscriptions").update({ last_success_at: new Date().toISOString(), failure_count: 0 }).eq("id", s.id);
        } catch (e: any) {
          const code = e?.statusCode;
          const gone = code === 404 || code === 410;
          if (!gone) allGone = false;
          logs.push({ status: "failed", provider: "webpush", provider_status: code || null, error: String(e?.body || e?.message || e).slice(0, 500), provider_response: { device: s.device_label } });
          await db.from("push_subscriptions").update({ failure_count: (s.failure_count || 0) + 1, is_active: gone ? false : (s.failure_count || 0) + 1 < 10 }).eq("id", s.id);
        }
      }
      // Android phones: one that already scheduled this reminder rings by itself (also offline),
      // so it gets no Firebase copy; the others get it through FCM. Never both, never twice.
      if (phones.length) {
        const data = JSON.parse(payload);
        for (const d of phones) {
          if (coveredLocally(job, d, covered)) {
            anyOk = true; allGone = false;
            logs.push({ status: "sent", provider: "android_local", provider_response: { device: d.device_label, scheduled_on_device: true } });
            continue;
          }
          if (!d.fcm_token || !fcmReady || !d.can_notify) continue;
          const r = await sendFcm(fcmMessage(d.fcm_token, job, data, siteUrl));
          if (r.ok) {
            anyOk = true; allGone = false;
            logs.push({ status: "sent", provider: "fcm", provider_status: r.status, provider_response: { device: d.device_label, id: r.id } });
            await db.from("native_devices").update({ last_success_at: new Date().toISOString(), failure_count: 0 }).eq("id", d.id);
          } else {
            if (!r.gone) allGone = false;
            logs.push({ status: "failed", provider: "fcm", provider_status: r.status || null, error: r.error, provider_response: { device: d.device_label } });
            // A dead token is dropped; the phone's local reminders keep working and it re-registers on next open.
            await db.from("native_devices").update({ failure_count: (d.failure_count || 0) + 1, ...(r.gone ? { fcm_token: null } : {}) }).eq("id", d.id);
          }
        }
      }
      return anyOk ? { ok: true, provider: "push", logs } : { ok: false, provider: "push", permanent: allGone, error: allGone ? "no device could receive it" : "push failed", logs };
    },
  };

  // Push and Gmail messages are kept in the bell inbox too (never lost if a phone is offline).
  for (const ch of ["push", "email"]) {
    const original = send[ch];
    send[ch] = async (job: Job, msg: any, ctx: any) => {
      const result = await original(job, msg, ctx);
      if (preview) return result;
      try {
        const { error } = await toInbox(job, msg, ch, Boolean(result?.ok));
        if (error) console.warn("inbox_record failed", error.message);
      } catch (e) { console.warn("inbox_record failed", String((e as Error)?.message || e)); }
      return result;
    };
  }

  const counts: Record<string, number> = { processed: 0, sent: 0, failed: 0, skipped: 0, retry: 0 };
  const previews: any[] = [];
  await pool(jobs, concurrency, async (job: Job) => {
    // Claimed a few seconds early: wait for the exact second it is planned for.
    const wait = new Date(job.scheduled_at).getTime() - Date.now();
    if (wait > 0 && !preview) await sleep(Math.min(wait, (ahead + 2) * 1000));
    const prefs = (prefsRows || []).find((p: any) => p.user_id === job.user_id);
    const profile = (profiles || []).find((p: any) => p.id === job.user_id);
    const outcome = await processJob(job, {
      templates: templates || [], emailTemplates: emailTemplates || [], manageUrl, send,
      extraVars: jamaatVars, render,
      getContext: async () => ({ prefs, profile, global, email: profile?.email, emailVerified: verified.get(job.user_id),
        pushSubs: (subs || []).filter((s: any) => s.user_id === job.user_id),
        nativeDevices: (nativeRows || []).filter((d: any) => d.user_id === job.user_id),
        jamaat: (jamaatPrefs || []).find((j: any) => j.user_id === job.user_id),
        rule: ruleFor(job),
        sectionOn: job.payload?.prayer_key ? sectionEnabled(sections || [], job.payload.prayer_key, job.channel) : true,
        duplicate: Boolean(dedupeKey(job) && sentKeys.has(dedupeKey(job))),
        schedule: job.kind === "attendance" ? (schedulesById.get(job.payload?.schedule_id) || null) : null,
        attended: (job.kind === "attendance" || BRAIN_KINDS.includes(job.kind)) && attended.has(`${job.user_id}|${job.payload?.date}|${job.payload?.prayer}`),
        brainReason: brainReason(job),
        prayed: prayed.has(`${job.user_id}|${job.payload?.date}|${job.payload?.prayer}`) }),
    });
    if (preview) {
      previews.push({ job, status: outcome.update.status, payload: previewOut.get(job.id) || null });
      return;
    }
    await db.from("notification_jobs").update(outcome.update).eq("id", job.id);
    if (outcome.update.status === "sent" && dedupeKey(job)) sentKeys.add(dedupeKey(job));
    if (outcome.logs.length) {
      await db.from("notification_logs").insert(outcome.logs.map((l: any) => ({
        job_id: job.id, user_id: job.user_id, channel: job.channel, attempt: job.attempts, ...l,
      })));
    }
    counts.processed++; counts[outcome.update.status] = (counts[outcome.update.status] || 0) + 1;
  });
  if (preview) return { ...counts, previews };
  if (counts.failed > 0) await healthLog(db, "dispatcher", "warning", `${counts.failed} job(s) failed permanently`, counts);
  return counts;
}
