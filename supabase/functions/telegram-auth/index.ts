// "Log in with Telegram" (OpenID Connect, authorization code + PKCE S256, state, nonce).
//   { action: "config" }                         → is Telegram login available
//   { action: "start", mode: "login"|"link", next } → authorization URL (link needs a signed-in user)
//   { action: "callback", code, state }          → verifies the ID token with Telegram's keys, then:
//        link  → links the Telegram identity to the signed-in account
//        login → a one-time Supabase sign-in token for the linked account
//        not linked → { reason: "not_linked", pending } (sign in normally, then "claim_pending")
//   { action: "claim_pending", pending }         → links a verified-but-unlinked Telegram to the signed-in account
// Secrets: TELEGRAM_LOGIN_CLIENT_ID, TELEGRAM_LOGIN_CLIENT_SECRET (never sent to the browser).
import { createClient } from "npm:@supabase/supabase-js@2.49.4";
import { createRemoteJWKSet, jwtVerify } from "npm:jose@5.9.6";
import { adminClient, corsHeaders, env, json } from "../_shared/server.ts";
import { tgApi } from "../_shared/telegram.ts";
import { pkceChallenge, randomToken, sha256Hex, welcomeText } from "../_shared/telegramCore.js";

const ISSUER = "https://oauth.telegram.org";
const JWKS = createRemoteJWKSet(new URL(`${ISSUER}/.well-known/jwks.json`));
const STATE_MINUTES = 10;
const clientId = () => Deno.env.get("TELEGRAM_LOGIN_CLIENT_ID") || "";
const clientSecret = () => Deno.env.get("TELEGRAM_LOGIN_CLIENT_SECRET") || "";
const site = () => (Deno.env.get("SITE_URL") || "").replace(/\/$/, "");
const redirectUri = () => `${site()}/namaz/telegram/callback`;
const safeNext = (n: unknown) => { const s = String(n || ""); return /^\/namaz(\/[A-Za-z0-9/_#?=&-]*)?$/.test(s) && !s.startsWith("//") ? s : "/namaz"; };

async function signedInUser(req: Request) {
  const auth = req.headers.get("Authorization") || "";
  if (!auth) return null;
  const c = createClient(env("SUPABASE_URL"), env("SUPABASE_ANON_KEY"), { global: { headers: { Authorization: auth } } });
  const { data: { user } } = await c.auth.getUser();
  return user;
}

/** Take a state once: marked used in the same statement, so a replay finds nothing. */
async function takeState(db: any, token: string, modes: string[]) {
  const { data } = await db.from("telegram_login_states").update({ used_at: new Date().toISOString() })
    .eq("state_hash", await sha256Hex(token)).is("used_at", null).gt("expires_at", new Date().toISOString()).in("mode", modes).select("*");
  return data?.[0] || null;
}

/** Link a verified Telegram identity to a website account (and its bot chat when there is one). */
async function linkIdentity(db: any, userId: string, claims: any) {
  const sub = String(claims.sub);
  const { data: other } = await db.from("telegram_login_identities").select("user_id").eq("telegram_subject", sub).maybeSingle();
  if (other && other.user_id !== userId) return { ok: false, reason: "linked_elsewhere" };
  const tgId = Number(claims.id) || null;
  await db.from("telegram_login_identities").upsert({ user_id: userId, telegram_subject: sub, telegram_user_id: tgId, linked_at: new Date().toISOString() }, { onConflict: "user_id" });
  if (tgId) {
    const { data: chat } = await db.from("telegram_accounts").select("*").eq("telegram_user_id", tgId).maybeSingle();
    if (chat && chat.user_id && chat.user_id !== userId) return { ok: true, chat: "linked_elsewhere" };
    // Release another Telegram this account had before.
    await db.from("telegram_accounts").update({ user_id: null, connected_at: null }).eq("user_id", userId).neq("telegram_user_id", tgId);
    const name = claims.name ? String(claims.name).slice(0, 100) : null;
    if (chat) {
      await db.from("telegram_accounts").update({ user_id: userId, connected_at: new Date().toISOString(), username: claims.preferred_username || chat.username }).eq("id", chat.id);
      return { ok: true, chat: "linked" };
    }
    // Login with "telegram:bot_access" lets the bot write first; a private chat id is the user id.
    const { data: created } = await db.from("telegram_accounts").insert({ user_id: userId, telegram_user_id: tgId, chat_id: tgId, username: claims.preferred_username || null,
      first_name: name, language: "bn", is_active: true, consent_at: new Date().toISOString(), connected_at: new Date().toISOString() }).select("*").single();
    if (created) {
      const r = await tgApi("sendMessage", { chat_id: tgId, text: welcomeText({ lang: "bn", name: name || "" }), parse_mode: "HTML" });
      if (!r.ok) await db.from("telegram_accounts").update({ blocked_at: r.status === 403 ? new Date().toISOString() : null, is_active: r.status !== 403 }).eq("id", created.id);
      return { ok: true, chat: r.ok ? "created" : "needs_start" };
    }
  }
  return { ok: true, chat: "none" };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "method not allowed" }, 405);
  const b = await req.json().catch(() => ({}));
  const configured = Boolean(clientId() && clientSecret() && site());
  if (b.action === "config") return json({ ok: true, enabled: configured });
  if (!configured) return json({ ok: false, error: "Telegram লগইন এখনো চালু হয়নি।" }, 503);
  const db = adminClient();

  if (b.action === "start") {
    const mode = b.mode === "link" ? "link" : "login";
    const user = mode === "link" ? await signedInUser(req) : null;
    if (mode === "link" && !user) return json({ ok: false, error: "লগইন করুন।" }, 401);
    const state = randomToken(32), verifier = randomToken(48), nonce = randomToken(24);
    await db.from("telegram_login_states").insert({ state_hash: await sha256Hex(state), mode, user_id: user?.id || null, code_verifier: verifier, nonce,
      next_path: safeNext(b.next), expires_at: new Date(Date.now() + STATE_MINUTES * 60000).toISOString() });
    const u = new URL(`${ISSUER}/auth`);
    u.search = new URLSearchParams({ client_id: clientId(), redirect_uri: redirectUri(), response_type: "code", scope: "openid profile telegram:bot_access",
      state, nonce, code_challenge: await pkceChallenge(verifier), code_challenge_method: "S256", lang: b.lang === "en" ? "en" : "bn" }).toString();
    return json({ ok: true, url: u.toString() });
  }

  if (b.action === "callback") {
    const code = String(b.code || ""), stateTok = String(b.state || "");
    if (!code || code.length > 2000 || !stateTok || stateTok.length > 200) return json({ ok: false, error: "অসম্পূর্ণ লগইন তথ্য।" }, 400);
    const st = await takeState(db, stateTok, ["login", "link"]);
    if (!st) return json({ ok: false, error: "লগইনের মেয়াদ শেষ বা আগেই ব্যবহার হয়েছে। আবার চেষ্টা করুন।" }, 400);
    const tokenRes = await fetch(`${ISSUER}/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Authorization: `Basic ${btoa(`${clientId()}:${clientSecret()}`)}` },
      body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: redirectUri(), client_id: clientId(), code_verifier: st.code_verifier }),
    });
    const tok = await tokenRes.json().catch(() => ({}));
    if (!tokenRes.ok || !tok.id_token) return json({ ok: false, error: "Telegram লগইন যাচাই হয়নি। আবার চেষ্টা করুন।" }, 400);
    let claims: any;
    try {
      ({ payload: claims } = await jwtVerify(tok.id_token, JWKS, { issuer: ISSUER, audience: clientId(), maxTokenAge: "10 minutes" }));
    } catch { return json({ ok: false, error: "Telegram-এর স্বাক্ষর যাচাই হয়নি।" }, 400); }
    if (claims.nonce !== undefined && claims.nonce !== st.nonce) return json({ ok: false, error: "লগইন যাচাই হয়নি (nonce)।" }, 400);
    if (!claims.sub) return json({ ok: false, error: "Telegram পরিচয় পাওয়া যায়নি।" }, 400);
    const keep = { sub: String(claims.sub), id: claims.id ?? null, name: claims.name ?? null, preferred_username: claims.preferred_username ?? null };

    if (st.mode === "link") {
      const r = await linkIdentity(db, st.user_id, keep);
      if (!r.ok) return json({ ok: false, error: "এই Telegram অন্য একটি অ্যাকাউন্টের সাথে যুক্ত।" }, 409);
      return json({ ok: true, mode: "link", chat: r.chat, next: st.next_path || "/namaz/profile" });
    }
    const { data: ident } = await db.from("telegram_login_identities").select("user_id").eq("telegram_subject", keep.sub).maybeSingle();
    if (!ident) {
      const pending = randomToken(32);
      await db.from("telegram_login_states").insert({ state_hash: await sha256Hex(pending), mode: "pending", claims: keep, next_path: st.next_path,
        expires_at: new Date(Date.now() + 15 * 60000).toISOString() });
      return json({ ok: false, reason: "not_linked", pending, name: keep.name });
    }
    const { data: prof } = await db.from("profiles").select("is_active").eq("id", ident.user_id).maybeSingle();
    if (prof && prof.is_active === false) return json({ ok: false, error: "এই অ্যাকাউন্টটি বন্ধ আছে।" }, 403);
    const { data: u } = await db.auth.admin.getUserById(ident.user_id);
    if (!u?.user?.email) return json({ ok: false, error: "অ্যাকাউন্টে ইমেইল নেই, ইমেইল দিয়ে লগইন করুন।" }, 400);
    const { data: link, error } = await db.auth.admin.generateLink({ type: "magiclink", email: u.user.email });
    if (error || !link?.properties?.hashed_token) return json({ ok: false, error: "লগইন তৈরি হয়নি। আবার চেষ্টা করুন।" }, 500);
    await db.from("telegram_login_identities").update({ last_login_at: new Date().toISOString() }).eq("user_id", ident.user_id);
    return json({ ok: true, mode: "login", token_hash: link.properties.hashed_token, next: st.next_path || "/namaz" });
  }

  if (b.action === "claim_pending") {
    const user = await signedInUser(req);
    if (!user) return json({ ok: false, error: "লগইন করুন।" }, 401);
    const st = await takeState(db, String(b.pending || ""), ["pending"]);
    if (!st?.claims) return json({ ok: false, error: "Telegram যুক্ত করার মেয়াদ শেষ। প্রোফাইল থেকে আবার যুক্ত করুন।" }, 400);
    const r = await linkIdentity(db, user.id, st.claims);
    if (!r.ok) return json({ ok: false, error: "এই Telegram অন্য একটি অ্যাকাউন্টের সাথে যুক্ত।" }, 409);
    return json({ ok: true, chat: r.chat });
  }
  return json({ ok: false, error: "unknown action" }, 400);
});
