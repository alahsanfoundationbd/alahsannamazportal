// Signed-in website user ⇄ Telegram bot.
//   { action: "create" } → one-time deep link https://t.me/<bot>?start=c_<token> (10 minutes, single use)
//   { action: "test" }   → one test message to my connected Telegram
// Only the SHA-256 hash of a token is stored; the token itself is shown once.
import { createClient } from "npm:@supabase/supabase-js@2.49.4";
import { adminClient, corsHeaders, enqueue, env, json } from "../_shared/server.ts";
import { botIdentity, telegramConfigured } from "../_shared/telegram.ts";
import { linkPayload, randomToken, sha256Hex } from "../_shared/telegramCore.js";

const TOKEN_MINUTES = 10;
const MAX_TOKENS_PER_10_MIN = 5;

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "method not allowed" }, 405);
  const userClient = createClient(env("SUPABASE_URL"), env("SUPABASE_ANON_KEY"), { global: { headers: { Authorization: req.headers.get("Authorization") || "" } } });
  const { data: { user } } = await userClient.auth.getUser();
  if (!user) return json({ ok: false, error: "লগইন করুন।" }, 401);
  if (!telegramConfigured()) return json({ ok: false, error: "Telegram বট এখনো চালু হয়নি। অ্যাডমিনকে জানান।" }, 503);
  const db = adminClient();
  const b = await req.json().catch(() => ({}));

  if (b.action === "create") {
    const { count } = await db.from("telegram_connection_tokens").select("id", { count: "exact", head: true })
      .eq("user_id", user.id).gte("created_at", new Date(Date.now() - 10 * 60000).toISOString());
    if ((count || 0) >= MAX_TOKENS_PER_10_MIN) return json({ ok: false, error: "অনেকবার চেষ্টা হয়েছে। ১০ মিনিট পরে আবার চেষ্টা করুন।" }, 429);
    let { data: st } = await db.from("telegram_bot_state").select("bot_username").eq("id", 1).maybeSingle();
    if (!st?.bot_username) { await botIdentity(db); ({ data: st } = await db.from("telegram_bot_state").select("bot_username").eq("id", 1).maybeSingle()); }
    if (!st?.bot_username) return json({ ok: false, error: "Telegram বটের সাথে যোগাযোগ হচ্ছে না। একটু পরে চেষ্টা করুন।" }, 503);
    // Older unused links of this user stop working: only the newest one is valid.
    await db.from("telegram_connection_tokens").update({ expires_at: new Date().toISOString() }).eq("user_id", user.id).is("used_at", null).gt("expires_at", new Date().toISOString());
    const token = randomToken(24);
    const expires = new Date(Date.now() + TOKEN_MINUTES * 60000);
    const { error } = await db.from("telegram_connection_tokens").insert({ user_id: user.id, token_hash: await sha256Hex(token), expires_at: expires.toISOString() });
    if (error) return json({ ok: false, error: "লিংক তৈরি হয়নি। আবার চেষ্টা করুন।" }, 500);
    return json({ ok: true, url: `https://t.me/${st.bot_username}?start=${linkPayload(token)}`, bot_username: st.bot_username, expires_at: expires.toISOString() });
  }

  if (b.action === "test") {
    const { data: acc } = await db.from("telegram_accounts").select("id,language,is_active,blocked_at").eq("user_id", user.id).maybeSingle();
    if (!acc) return json({ ok: false, error: "আপনার Telegram যুক্ত নেই।" }, 400);
    if (acc.blocked_at) return json({ ok: false, error: "বটটি ব্লক করা আছে। Telegram-এ বট খুলে Start চাপুন।" }, 400);
    const minute = Math.floor(Date.now() / 60000);
    const n = await enqueue(db, [{ user_id: user.id, channel: "telegram", kind: "telegram_test", template_key: "telegram_test", scheduled_at: new Date().toISOString(), max_attempts: 2,
      idempotency_key: `tg:${acc.id}:test:${minute}`, payload: { telegram_account_id: acc.id, language: acc.language } }]);
    return json({ ok: true, queued: n, message: n ? "পরীক্ষামূলক বার্তা কয়েক সেকেন্ডের মধ্যে Telegram-এ যাবে।" : "এক মিনিটে একবার পরীক্ষা করা যায়।" });
  }
  return json({ ok: false, error: "unknown action" }, 400);
});
