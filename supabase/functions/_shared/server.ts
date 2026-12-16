// Shared Deno helpers for the Namaz Portal Edge Functions.
import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2.49.4";
import { normalizeJobRows } from "./notifyCore.js";

export const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-cron-secret",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

export const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

export function env(name: string, required = true): string {
  const v = Deno.env.get(name) ?? "";
  if (required && !v) throw new Error(`Missing function secret ${name}`);
  return v;
}

/** Service-role client: bypasses RLS, only ever used server side. */
export function adminClient(): SupabaseClient {
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || Deno.env.get("SUPABASE_SECRET_KEY") || "";
  return createClient(env("SUPABASE_URL"), key, { auth: { persistSession: false, autoRefreshToken: false } });
}

function timingSafeEqual(a: string, b: string): boolean {
  const ea = new TextEncoder().encode(a), eb = new TextEncoder().encode(b);
  if (ea.length !== eb.length) return false;
  let diff = 0;
  for (let i = 0; i < ea.length; i++) diff |= ea[i] ^ eb[i];
  return diff === 0;
}

/** Cron calls must carry the shared CRON_SECRET header (Vault → pg_net). */
export function isCronAuthorized(req: Request): boolean {
  const secret = Deno.env.get("CRON_SECRET") || "";
  const got = req.headers.get("x-cron-secret") || "";
  return secret.length >= 16 && timingSafeEqual(secret, got);
}

export async function platformSettings(db: SupabaseClient) {
  const { data } = await db.from("platform_settings").select("key,value");
  return Object.fromEntries((data || []).map((r: { key: string; value: unknown }) => [r.key, r.value])) as Record<string, any>;
}

export async function healthLog(db: SupabaseClient, component: string, status: "ok" | "warning" | "error", message: string, details: unknown = null) {
  await db.from("system_health_logs").insert({ component, status, message, details });
}

/** Insert jobs; duplicates (same idempotency_key) are silently ignored. */
export async function enqueue(db: SupabaseClient, rows: any[]) {
  let inserted = 0;
  // Same columns on every row (see normalizeJobRows): one row without
  // max_attempts must not turn the column NULL for the whole batch.
  const all = normalizeJobRows(rows);
  for (let i = 0; i < all.length; i += 500) {
    const chunk = all.slice(i, i + 500);
    const { data, error } = await db.from("notification_jobs")
      .upsert(chunk, { onConflict: "idempotency_key", ignoreDuplicates: true }).select("id");
    if (error) throw error;
    inserted += data?.length || 0;
  }
  return inserted;
}

/** The admin's message list (message_catalog). Empty when the table is not there yet. */
export async function loadCatalog(db: SupabaseClient) {
  const { data, error } = await db.from("message_catalog").select("*").order("sort").order("created_at");
  return error ? [] : (data || []);
}
