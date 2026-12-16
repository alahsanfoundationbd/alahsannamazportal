// One-tap answers from admin-rule messages (push action or email button):
//   prayed      → marks the prayer done in the user's tracker; that prayer's
//                 remaining reminders stop (also enforced by a DB trigger)
//   later       → "পড়ে নিব": the remaining reminders of that prayer stop and the
//                 section's follow-ups are queued (count / interval set by the
//                 admin), all before the waqt ends
//   done        → "ইফতার করেছি": the remaining Iftar messages of that day stop
//   snooze      → one more reminder after N minutes (N from the rule's button)
//   unsubscribe → turns the user's reminder emails off
// The link carries a signed token bound to one user (and date/prayer), so no
// login is needed. Messages are in Bangla.
import { adminClient, corsHeaders, enqueue, json } from "../_shared/server.ts";
import { RESPONSE_TRACKER_STATUS } from "../_shared/jamaatCore.js";
import { BD_TZ, DEFAULT_SNOOZE_MINUTES, followupTimes, verifyRuleToken } from "../_shared/ruleCore.js";
import { ATT_ACTION_TO_RESPONSE } from "../_shared/attendanceCore.js";

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "method not allowed" }, 405);
  const b = await req.json().catch(() => ({}));
  const fields = { u: String(b.u || ""), d: String(b.d || ""), p: String(b.p || ""), a: String(b.a || ""), r: String(b.r || "-"), e: String(b.e || ""), s: String(b.s || "") };
  const secret = Deno.env.get("JAMAAT_ACTION_SECRET") || Deno.env.get("CRON_SECRET") || "";
  if (!(await verifyRuleToken(fields, secret))) return json({ ok: false, error: "লিংকের মেয়াদ শেষ বা লিংকটি সঠিক নয়।" }, 401);
  const db = adminClient();
  const now = new Date();
  const { u: userId, d: date, p: prayer, a: action } = fields;

  // হাজিরা: নামাজ পড়েছি / পড়িনি / কাজা আদায় করেছি → saved, tracker written, reply (শুকরিয়া/নসিহত) queued.
  const attResponse = (ATT_ACTION_TO_RESPONSE as Record<string, string>)[action];
  if (attResponse) {
    const source = b.src === "email" ? "email" : "push";
    const { data, error } = await db.rpc("attendance_record", {
      _user: userId, _date: date, _prayer: prayer, _response: attResponse, _source: source, _schedule: fields.r !== "-" ? fields.r : null,
    });
    if (error) return json({ ok: false, error: "হাজিরা সংরক্ষণ করা যায়নি, পরে আবার চেষ্টা করুন।" }, 500);
    const message = ({
      jamaat: "আলহামদুলিল্লাহ! আপনার হাজিরা \"জামাতে পড়েছি\" হিসেবে সংরক্ষিত হয়েছে। আল্লাহ কবুল করুন।",
      alone: "আলহামদুলিল্লাহ! আপনার হাজিরা \"একা পড়েছি\" হিসেবে সংরক্ষিত হয়েছে। আল্লাহ কবুল করুন।",
      prayed: "আলহামদুলিল্লাহ! আপনার হাজিরা \"নামাজ পড়েছি\" হিসেবে সংরক্ষিত হয়েছে। আল্লাহ কবুল করুন।",
      not_prayed: "আপনার হাজিরা \"এখনো পড়িনি\" হিসেবে সংরক্ষিত হয়েছে। ওয়াক্ত থাকতে আদায় করে নিন; আপনার জিমেইলে একটি নসিহত পাঠানো হচ্ছে।",
      qada: "আপনার হাজিরা \"কাজা আদায় করেছি\" হিসেবে সংরক্ষিত হয়েছে। আল্লাহ কবুল করুন।",
    } as Record<string, string>)[attResponse];
    return json({ ok: true, action, response: attResponse, date, prayer, ...(data || {}), message });
  }

  if (action === "unsubscribe") {
    const { error } = await db.from("notification_preferences").update({ email_enabled: false }).eq("user_id", userId);
    if (error) return json({ ok: false, error: "ইমেইল বন্ধ করা যায়নি, পরে আবার চেষ্টা করুন।" }, 500);
    await db.from("notification_jobs").update({ status: "cancelled", last_error: "ব্যবহারকারী ইমেইল বন্ধ করেছেন" })
      .eq("user_id", userId).eq("channel", "email").in("status", ["pending", "retry"]);
    return json({ ok: true, action, message: "আপনার রিমাইন্ডার ইমেইল বন্ধ করা হয়েছে। চাইলে নোটিফিকেশন সেটিংস থেকে আবার চালু করতে পারবেন।" });
  }

  if (action === "prayed") {
    const status = (RESPONSE_TRACKER_STATUS as Record<string, string | null>).prayed || "on_time";
    const { error } = await db.from("prayer_tracking").upsert({ user_id: userId, prayer_date: date, prayer, status }, { onConflict: "user_id,prayer_date,prayer" });
    if (error) return json({ ok: false, error: "ট্র্যাকারে লেখা যায়নি, পরে আবার চেষ্টা করুন।" }, 500);
    await db.from("jamaat_responses").upsert({ user_id: userId, prayer_date: date, prayer, response: "prayed", responded_at: now.toISOString() }, { onConflict: "user_id,prayer_date,prayer" });
    const { data: stopped } = await db.from("notification_jobs").update({ status: "cancelled", last_error: "নামাজ পড়া হয়েছে বলে চিহ্নিত" })
      .eq("user_id", userId).in("status", ["pending", "retry"]).in("kind", ["rule_reminder", "rule_snooze", "rule_followup", "nasihat"])
      .eq("payload->>date", date).eq("payload->>prayer", prayer).or("payload->>prayer_key.is.null,payload->>prayer_key.neq.iftar").select("id");
    return json({ ok: true, action, date, prayer, tracked: status, stopped: stopped?.length || 0, message: "আলহামদুলিল্লাহ! আপনার প্রোফাইলের ট্র্যাকারে নামাজটি পড়া হয়েছে বলে লেখা হয়েছে। এই ওয়াক্তের বাকি রিমাইন্ডার আর যাবে না।" });
  }

  const { data: rule } = fields.r !== "-" ? await db.from("notification_rules").select("*").eq("id", fields.r).maybeSingle() : { data: null };
  if (!rule) return json({ ok: false, error: "এই রিমাইন্ডারের নিয়মটি আর নেই।" }, 404);
  const stopKinds = ["rule_reminder", "rule_snooze", "rule_followup"];

  if (action === "done") {
    const { data: stopped } = await db.from("notification_jobs").update({ status: "cancelled", last_error: "ইফতার করেছেন বলে চিহ্নিত" })
      .eq("user_id", userId).in("status", ["pending", "retry"]).in("kind", stopKinds)
      .eq("payload->>date", date).eq("payload->>prayer_key", rule.prayer).select("id");
    return json({ ok: true, action, stopped: stopped?.length || 0, message: "আলহামদুলিল্লাহ! আল্লাহ আপনার রোজা ও ইফতার কবুল করুন। আজ ইফতারের বাকি মেসেজ আর যাবে না।" });
  }

  if (action === "later") {
    const channel = (rule.channels || [])[0] === "email" ? "email" : "push";
    const [{ data: section }, { data: last }] = await Promise.all([
      db.from("notification_sections").select("*").eq("section", rule.prayer).eq("channel", channel).maybeSingle(),
      db.from("notification_jobs").select("payload").eq("user_id", userId).in("kind", ["rule_reminder", "rule_manual"])
        .eq("payload->>date", date).eq("payload->>prayer_key", rule.prayer).order("scheduled_at", { ascending: false }).limit(1),
    ]);
    // The regular reminders of this prayer stop; the follow-ups take over.
    await db.from("notification_jobs").update({ status: "cancelled", last_error: "ব্যবহারকারী \"পড়ে নিব\" চেপেছেন" })
      .eq("user_id", userId).in("status", ["pending", "retry"]).in("kind", ["rule_reminder", "rule_snooze"])
      .eq("payload->>date", date).eq("payload->>prayer_key", rule.prayer);
    const base = last?.[0]?.payload || { prayer, prayer_key: rule.prayer, rule_type: rule.rule_type, date, timezone: BD_TZ, language: "bn" };
    const { adhan: _a, adhan_url: _u, dedupe: _d, ...rest } = base;
    if (!section?.followup_enabled) {
      return json({ ok: true, action, queued: 0, message: "ঠিক আছে, ওয়াক্ত থাকতে পড়ে নিতে ভুলবেন না। পড়ার পর ট্র্যাকারে চিহ্ন দিন।" });
    }
    // Never open-ended: without a known waqt end (old rows), stop within 90 minutes.
    const waqtEnd = base.waqt_end || new Date(now.getTime() + 90 * 60000).toISOString();
    const times = followupTimes({ now, waqtEnd, count: section.followup_count, interval: section.followup_interval_minutes });
    const queued = await enqueue(db, times.map((at, k) => ({
      user_id: userId, channel, kind: "rule_followup", template_key: "rule", scheduled_at: at.toISOString(), max_attempts: 2,
      // One follow-up series per user, prayer and day (pressing again does not double it).
      idempotency_key: `${userId}:${channel}:rule_followup:${rule.prayer}:${date}:${k + 1}`,
      payload: { ...rest, waqt_end: waqtEnd, rule_id: rule.id, version: rule.version, followup: true, step: k + 1, total: times.length, tag: `rule:${date}:${rule.prayer}` },
    })));
    const label = new Intl.NumberFormat("bn-BD").format(times.length);
    return json({ ok: true, action, queued, message: times.length
      ? `ঠিক আছে, ওয়াক্ত শেষ হওয়ার আগে আরও ${label} বার মনে করিয়ে দেব ইনশাআল্লাহ। পড়ে নিলে “পড়েছি” চাপুন।`
      : "ঠিক আছে, ওয়াক্ত প্রায় শেষ; এখনই পড়ে নিন।" });
  }

  // snooze
  const btn = (rule.buttons || []).find((x: any) => x?.action === "snooze");
  const minutes = Math.min(120, Math.max(1, Number(btn?.snooze_minutes) || DEFAULT_SNOOZE_MINUTES));
  const [{ data: last }, { data: subs }, { data: prefs }] = await Promise.all([
    db.from("notification_jobs").select("payload").eq("user_id", userId).eq("kind", "rule_reminder")
      .eq("payload->>date", date).eq("payload->>prayer", prayer).order("scheduled_at", { ascending: false }).limit(1),
    db.from("push_subscriptions").select("id").eq("user_id", userId).eq("is_active", true).limit(1),
    db.from("notification_preferences").select("push_enabled,email_enabled").eq("user_id", userId).maybeSingle(),
  ]);
  const channel = subs?.length && prefs?.push_enabled !== false ? "push" : "email";
  const base = last?.[0]?.payload || { prayer, prayer_key: rule.prayer, rule_type: rule.rule_type, date, timezone: BD_TZ, language: "bn" };
  const { adhan: _a, adhan_url: _u, dedupe: _d, ...rest } = base;
  const at = new Date(now.getTime() + minutes * 60000);
  await enqueue(db, [{
    user_id: userId, channel, kind: "rule_snooze", template_key: "rule", scheduled_at: at.toISOString(), max_attempts: 3,
    idempotency_key: `${userId}:${channel}:rule_snooze:${rule.id}:${date}:${prayer}:${Math.floor(now.getTime() / 60000)}`,
    payload: { ...rest, rule_id: rule.id, version: rule.version, snoozed: true, tag: `rule:${date}:${prayer}` },
  }]);
  const label = new Intl.NumberFormat("bn-BD").format(minutes);
  return json({ ok: true, action: "snooze", minutes, at: at.toISOString(), message: `ঠিক আছে, ${label} মিনিট পরে আবার মনে করিয়ে দেব ইনশাআল্লাহ।` });
});
