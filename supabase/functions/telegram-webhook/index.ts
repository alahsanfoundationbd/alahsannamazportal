// Telegram → Al Ahsan Namaz bot. Telegram calls this for every message / button press.
// Security: the secret header set with setWebhook must match (constant-time compare);
// each update_id is handled once; a chat sending too much is ignored for a minute.
import { adminClient, json } from "../_shared/server.ts";
import { handleUpdate, touchState } from "../_shared/telegram.ts";

function same(a: string, b: string) {
  const x = new TextEncoder().encode(a), y = new TextEncoder().encode(b);
  if (x.length !== y.length) return false;
  let d = 0;
  for (let i = 0; i < x.length; i++) d |= x[i] ^ y[i];
  return d === 0;
}
const MAX_PER_MINUTE = 20;

Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ error: "method not allowed" }, 405);
  const secret = Deno.env.get("TELEGRAM_WEBHOOK_SECRET") || "";
  if (secret.length < 24 || !same(secret, req.headers.get("x-telegram-bot-api-secret-token") || "")) return json({ error: "forbidden" }, 403);
  let update: any;
  try { update = await req.json(); } catch { return json({ ok: true }); }
  const updateId = Number(update?.update_id);
  if (!Number.isSafeInteger(updateId)) return json({ ok: true });
  const from = update.message?.from || update.callback_query?.from || null;
  const db = adminClient();

  // Already handled (Telegram re-sends when an answer is slow) → done.
  const { data: fresh } = await db.from("telegram_updates")
    .upsert({ update_id: updateId, telegram_user_id: from?.id ?? null, kind: update.callback_query ? "callback" : update.message ? "message" : "other" }, { onConflict: "update_id", ignoreDuplicates: true })
    .select("update_id");
  if (!fresh?.length) return json({ ok: true, duplicate: true });

  if (from?.id) {
    const { count } = await db.from("telegram_updates").select("update_id", { count: "exact", head: true })
      .eq("telegram_user_id", from.id).gte("received_at", new Date(Date.now() - 60000).toISOString());
    if ((count || 0) > MAX_PER_MINUTE) {
      await db.from("telegram_updates").update({ processed_at: new Date().toISOString(), error: "rate limited" }).eq("update_id", updateId);
      return json({ ok: true, limited: true });
    }
  }

  let kind = "", error: string | null = null;
  try { kind = await handleUpdate(db, update); }
  catch (e) { error = String((e as Error)?.message || e).slice(0, 500); console.error("telegram update failed", error); }
  await db.from("telegram_updates").update({ processed_at: new Date().toISOString(), kind: kind || undefined, error }).eq("update_id", updateId);
  await touchState(db, error ? { last_webhook_at: new Date().toISOString(), last_error: `webhook: ${error}`, last_error_at: new Date().toISOString() } : { last_webhook_at: new Date().toISOString() });
  // Old bookkeeping goes now and then (no extra cron).
  if (Math.random() < 0.02) {
    await db.from("telegram_updates").delete().lt("received_at", new Date(Date.now() - 7 * 86400000).toISOString());
    await db.from("telegram_connection_tokens").delete().lt("expires_at", new Date(Date.now() - 86400000).toISOString());
    await db.from("telegram_login_states").delete().lt("expires_at", new Date(Date.now() - 86400000).toISOString());
  }
  // Always 200: a failed update is logged, Telegram must not resend it forever.
  return json({ ok: true });
});
