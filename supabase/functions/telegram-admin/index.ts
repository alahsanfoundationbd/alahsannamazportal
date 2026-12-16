// Super-admin Telegram controls:
//   status          → bot identity, webhook info, which secrets exist (names only), overview numbers
//   setup           → reads the bot, registers the webhook, commands and description
//   test {telegram_account_id?} → one test message (default: the admin's own Telegram)
//   broadcast {title, body, link?, kind: "announcement"|"system"} → to every subscribed chat that allows it
//   retry_failed    → failed Telegram messages of the last 2 hours are tried again
import { createClient } from "npm:@supabase/supabase-js@2.49.4";
import { adminClient, corsHeaders, enqueue, env, json } from "../_shared/server.ts";
import { botIdentity, registerWebhook, telegramConfigured, tgApi } from "../_shared/telegram.ts";
import { planTelegramAnnouncementJobs } from "../_shared/telegramCore.js";

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "method not allowed" }, 405);
  const userClient = createClient(env("SUPABASE_URL"), env("SUPABASE_ANON_KEY"), { global: { headers: { Authorization: req.headers.get("Authorization") || "" } } });
  const { data: { user } } = await userClient.auth.getUser();
  if (!user) return json({ ok: false, error: "লগইন করুন।" }, 401);
  const db = adminClient();
  const { data: isSuper } = await db.rpc("is_super_admin", { _user_id: user.id });
  if (!isSuper) return json({ ok: false, error: "শুধু সুপার অ্যাডমিন এটি করতে পারেন।" }, 403);
  const audit = (action: string, details: unknown, target: string | null = null) =>
    db.from("admin_audit_logs").insert({ actor_id: user.id, actor_email: user.email, action, target_table: "telegram", target_id: target, details });
  const b = await req.json().catch(() => ({}));
  try {
    switch (b.action) {
      case "status": {
        const secrets = {
          TELEGRAM_BOT_TOKEN: telegramConfigured(),
          TELEGRAM_WEBHOOK_SECRET: (Deno.env.get("TELEGRAM_WEBHOOK_SECRET") || "").length >= 24,
          TELEGRAM_LOGIN_CLIENT_ID: Boolean(Deno.env.get("TELEGRAM_LOGIN_CLIENT_ID")),
          TELEGRAM_LOGIN_CLIENT_SECRET: Boolean(Deno.env.get("TELEGRAM_LOGIN_CLIENT_SECRET")),
        };
        const me = secrets.TELEGRAM_BOT_TOKEN ? await botIdentity(db) : { ok: false, error: "TELEGRAM_BOT_TOKEN নেই" };
        const wh = secrets.TELEGRAM_BOT_TOKEN ? await tgApi("getWebhookInfo") : null;
        const { data: overview } = await userClient.rpc("admin_telegram_overview");
        const expected = `${(Deno.env.get("SUPABASE_URL") || "").replace(/\/$/, "")}/functions/v1/telegram-webhook`;
        return json({ ok: true, secrets, bot: me, webhook: wh?.ok ? { url: wh.result.url, ok: wh.result.url === expected, pending: wh.result.pending_update_count,
          last_error: wh.result.last_error_message || null, last_error_at: wh.result.last_error_date ? new Date(wh.result.last_error_date * 1000).toISOString() : null } : null, overview });
      }
      case "setup": {
        if (!telegramConfigured()) return json({ ok: false, error: "আগে Supabase-এ TELEGRAM_BOT_TOKEN যোগ করুন।" }, 400);
        const me = await botIdentity(db);
        if (!me.ok) return json({ ok: false, error: `বট টোকেন কাজ করছে না: ${me.error}` }, 400);
        const r = await registerWebhook(db);
        await audit("telegram_setup", { bot: me.username, webhook: r.ok });
        return json({ ok: r.ok, bot: me, webhook: r, error: r.ok ? undefined : r.error });
      }
      case "test": {
        let q = db.from("telegram_accounts").select("id,user_id,language,blocked_at");
        q = b.telegram_account_id ? q.eq("id", b.telegram_account_id) : q.eq("user_id", user.id);
        const { data: acc } = await q.maybeSingle();
        if (!acc) return json({ ok: false, error: b.telegram_account_id ? "অ্যাকাউন্ট পাওয়া যায়নি।" : "আপনার নিজের Telegram যুক্ত নেই। প্রোফাইল থেকে যুক্ত করুন।" }, 400);
        const minute = Math.floor(Date.now() / 60000);
        const n = await enqueue(db, [{ user_id: acc.user_id, channel: "telegram", kind: "telegram_test", template_key: "telegram_test", scheduled_at: new Date().toISOString(), max_attempts: 2,
          idempotency_key: `tg:${acc.id}:admintest:${minute}`, payload: { telegram_account_id: acc.id, language: acc.language } }]);
        await audit("telegram_test", { telegram_account_id: acc.id }, acc.id);
        return json({ ok: true, queued: n });
      }
      case "broadcast": {
        const title = String(b.title || "").trim().slice(0, 160), body = String(b.body || "").trim().slice(0, 3500);
        if (!body) return json({ ok: false, error: "লেখা দিন।" }, 400);
        const kind = b.kind === "system" ? "telegram_system" : "telegram_announcement";
        const accounts: any[] = [];
        for (let from = 0; ; from += 1000) {
          const { data } = await db.from("telegram_accounts").select("*").eq("is_active", true).is("blocked_at", null).range(from, from + 999);
          accounts.push(...(data || []));
          if (!data || data.length < 1000) break;
        }
        const id = crypto.randomUUID();
        const { data: s } = await db.from("platform_settings").select("value").eq("key", "telegram").maybeSingle();
        const rows = planTelegramAnnouncementJobs({ accounts, kind, settings: s?.value || {}, announcement: { id, title_bn: title, body_bn: body, title_en: b.title_en || "", body_en: b.body_en || "", link: b.link || null } });
        const n = await enqueue(db, rows);
        await audit("telegram_broadcast", { id, kind, title, recipients: n }, id);
        return json({ ok: true, queued: n });
      }
      case "retry_failed": {
        const { data } = await db.from("notification_jobs").update({ status: "retry", next_attempt_at: new Date().toISOString(), attempts: 0, last_error: null })
          .eq("channel", "telegram").eq("status", "failed").gte("scheduled_at", new Date(Date.now() - 2 * 3600000).toISOString()).select("id");
        await audit("telegram_retry_failed", { count: data?.length || 0 });
        return json({ ok: true, count: data?.length || 0 });
      }
      default:
        return json({ ok: false, error: "unknown action" }, 400);
    }
  } catch (e) {
    return json({ ok: false, error: String((e as Error)?.message || e).slice(0, 300) }, 500);
  }
});
