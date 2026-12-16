/* eslint-disable react/prop-types */
import { useEffect, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import toast from "react-hot-toast";
import { FcGoogle } from "react-icons/fc";
import { useNamaz } from "../context/NamazContext";
import { Button, Card, Field, Notice, inputCls } from "../components/ui";
import { isNativeApp, siteOrigin } from "../../native/platform";
import { nativeGoogleSignIn } from "../../native/googleAuth";
import { FaTelegramPlane } from "react-icons/fa";
import TelegramCard from "../components/TelegramCard";
import { callFn } from "../lib/telegram";

// Email links and redirects must reach the public site (inside the app the page is on localhost).
const origin = () => siteOrigin();
// Where to go after sign-in (?next=/admin). Only same-site paths are accepted.
const safeNext = (value) => (typeof value === "string" && /^\/(?!\/)/.test(value) ? value : "/namaz");

function Shell({ title, children }) {
  const { t, configured, ready } = useNamaz();
  return (
    <Card className="mx-auto max-w-md">
      <h2 className="mb-4 text-center text-2xl font-bold text-primary">{title}</h2>
      {ready && !configured ? <Notice tone="red">{t("authNotConfigured")}</Notice> : children}
    </Card>
  );
}

function GoogleButton({ next = "/namaz" }) {
  const { t, supabase } = useNamaz();
  const [busy, setBusy] = useState(false);
  const go = async () => {
    setBusy(true);
    if (isNativeApp()) {
      // Android app: native Google account picker (browser page as fallback).
      const r = await nativeGoogleSignIn(supabase, next);
      if (r.error) toast.error(r.error);
      setBusy(false);
      return;
    }
    const { error } = await supabase.auth.signInWithOAuth({ provider: "google", options: { redirectTo: `${origin()}${next}` } });
    if (error) { toast.error(error.message); setBusy(false); }
  };
  return (
    <>
      <Button variant="outline" className="w-full" onClick={go} disabled={busy}><FcGoogle className="text-lg" />{t("continueGoogle")}</Button>
      <div className="my-4 flex items-center gap-3 text-xs text-gray-400"><span className="h-px flex-1 bg-gray-200 dark:bg-slate-700" />{t("or")}<span className="h-px flex-1 bg-gray-200 dark:bg-slate-700" /></div>
    </>
  );
}

// "Log in with Telegram" (shown only when the admin has set up Telegram login; not inside the Android app).
function TelegramLoginButton({ next = "/namaz" }) {
  const { supabase, lang } = useNamaz();
  const [on, setOn] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!supabase || isNativeApp()) return;
    callFn(supabase, "telegram-auth", { action: "config" }).then((r) => setOn(Boolean(r?.enabled))).catch(() => setOn(false));
  }, [supabase]);
  if (!on) return null;
  const go = async () => {
    setBusy(true);
    try {
      const r = await callFn(supabase, "telegram-auth", { action: "start", mode: "login", next, lang });
      window.location.assign(r.url);
    } catch (e) { toast.error(e.message); setBusy(false); }
  };
  return (
    <Button variant="outline" className="mb-3 w-full" onClick={go} disabled={busy}>
      <FaTelegramPlane className="text-lg text-sky-500" aria-hidden />{lang === "en" ? "Continue with Telegram" : "Telegram দিয়ে লগইন"}
    </Button>
  );
}

export function NamazLogin() {
  const { t, supabase, user } = useNamaz();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const next = safeNext(params.get("next"));
  const [form, setForm] = useState({ email: "", password: "" });
  const [busy, setBusy] = useState(false);
  const [unconfirmed, setUnconfirmed] = useState(false);
  useEffect(() => { if (user) navigate(next, { replace: true }); }, [user, navigate, next]);

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true); setUnconfirmed(false);
    const { error } = await supabase.auth.signInWithPassword(form);
    setBusy(false);
    if (error) {
      if (/confirm/i.test(error.message)) setUnconfirmed(true);
      toast.error(error.message);
    }
  };
  const resend = async () => {
    const { error } = await supabase.auth.resend({ type: "signup", email: form.email, options: { emailRedirectTo: `${origin()}/namaz` } });
    error ? toast.error(error.message) : toast.success(t("verifySent"));
  };

  return (
    <Shell title={t("login")}>
      <TelegramLoginButton next={next} />
      <GoogleButton next={next} />
      <form onSubmit={submit} className="space-y-3">
        <Field label={t("emailLabel")}><input required type="email" autoComplete="email" className={inputCls} value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></Field>
        <Field label={t("password")}><input required type="password" autoComplete="current-password" className={inputCls} value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} /></Field>
        <div className="text-end text-sm"><Link to="/namaz/forgot-password" className="text-primary hover:underline">{t("forgot")}</Link></div>
        <Button type="submit" className="w-full" disabled={busy}>{busy ? t("loading") : t("login")}</Button>
      </form>
      {unconfirmed && <div className="mt-3"><Notice tone="gold" action={<Button variant="ghost" onClick={resend}>{t("resendVerify")}</Button>}>{t("emailUnverified")}</Notice></div>}
      <p className="mt-4 text-center text-sm">{t("noAccount")} <Link to="/namaz/register" className="font-medium text-primary">{t("register")}</Link></p>
    </Shell>
  );
}

export function NamazRegister() {
  const { t, supabase, user, lang } = useNamaz();
  const navigate = useNavigate();
  const [form, setForm] = useState({ name: "", email: "", password: "", confirm: "" });
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  useEffect(() => { if (user) navigate("/namaz", { replace: true }); }, [user, navigate]);

  const submit = async (e) => {
    e.preventDefault();
    if (form.password.length < 8) return toast.error(t("passwordMin"));
    if (form.password !== form.confirm) return toast.error(t("passwordMismatch"));
    setBusy(true);
    const { data, error } = await supabase.auth.signUp({
      email: form.email, password: form.password,
      options: { data: { full_name: form.name, preferred_language: lang }, emailRedirectTo: `${origin()}/namaz` },
    });
    setBusy(false);
    if (error) return toast.error(error.message);
    if (!data.session) setSent(true);
  };

  if (sent) return <Shell title={t("register")}><Notice tone="green">{t("verifySent")}</Notice></Shell>;
  return (
    <Shell title={t("register")}>
      <GoogleButton />
      <form onSubmit={submit} className="space-y-3">
        <Field label={t("fullName")}><input required className={inputCls} autoComplete="name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field>
        <Field label={t("emailLabel")}><input required type="email" autoComplete="email" className={inputCls} value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></Field>
        <Field label={t("password")} hint={t("passwordMin")}><input required type="password" autoComplete="new-password" minLength={8} className={inputCls} value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} /></Field>
        <Field label={t("confirmPassword")}><input required type="password" autoComplete="new-password" className={inputCls} value={form.confirm} onChange={(e) => setForm({ ...form, confirm: e.target.value })} /></Field>
        <Button type="submit" className="w-full" disabled={busy}>{busy ? t("loading") : t("register")}</Button>
      </form>
      <p className="mt-4 text-center text-sm">{t("haveAccount")} <Link to="/namaz/login" className="font-medium text-primary">{t("login")}</Link></p>
    </Shell>
  );
}

export function NamazForgotPassword() {
  const { t, supabase } = useNamaz();
  const [email, setEmail] = useState("");
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    const { error } = await supabase.auth.resetPasswordForEmail(email, { redirectTo: `${origin()}/namaz/reset-password` });
    setBusy(false);
    error ? toast.error(error.message) : setSent(true);
  };
  return (
    <Shell title={t("forgot")}>
      {sent ? <Notice tone="green">{t("resetSent")}</Notice> : (
        <form onSubmit={submit} className="space-y-3">
          <Field label={t("emailLabel")}><input required type="email" className={inputCls} value={email} onChange={(e) => setEmail(e.target.value)} /></Field>
          <Button type="submit" className="w-full" disabled={busy}>{t("sendReset")}</Button>
        </form>
      )}
    </Shell>
  );
}

export function NamazResetPassword() {
  const { t, supabase, user } = useNamaz();
  const navigate = useNavigate();
  const [pw, setPw] = useState({ a: "", b: "" });
  const [busy, setBusy] = useState(false);
  const submit = async (e) => {
    e.preventDefault();
    if (pw.a.length < 8) return toast.error(t("passwordMin"));
    if (pw.a !== pw.b) return toast.error(t("passwordMismatch"));
    setBusy(true);
    const { error } = await supabase.auth.updateUser({ password: pw.a });
    setBusy(false);
    if (error) return toast.error(error.message);
    toast.success(t("saved"));
    navigate("/namaz/profile");
  };
  return (
    <Shell title={t("updatePassword")}>
      {!user ? <Notice tone="gold">{t("loading")}</Notice> : (
        <form onSubmit={submit} className="space-y-3">
          <Field label={t("newPassword")}><input required type="password" autoComplete="new-password" className={inputCls} value={pw.a} onChange={(e) => setPw({ ...pw, a: e.target.value })} /></Field>
          <Field label={t("confirmPassword")}><input required type="password" autoComplete="new-password" className={inputCls} value={pw.b} onChange={(e) => setPw({ ...pw, b: e.target.value })} /></Field>
          <Button type="submit" className="w-full" disabled={busy}>{t("updatePassword")}</Button>
        </form>
      )}
    </Shell>
  );
}

export function NamazProfile() {
  const { t, supabase, user, profile, emailVerified, reloadUser, lang, setLang, theme, setTheme, signOut } = useNamaz();
  const navigate = useNavigate();
  const [name, setName] = useState("");
  useEffect(() => setName(profile?.full_name || ""), [profile]);
  useEffect(() => { if (supabase && !user) navigate("/namaz/login", { replace: true }); }, [supabase, user, navigate]);
  if (!user) return null;
  const save = async (e) => {
    e.preventDefault();
    const { error } = await supabase.from("profiles").update({ full_name: name }).eq("id", user.id);
    if (error) return toast.error(error.message);
    toast.success(t("saved")); reloadUser();
  };
  const signOutAll = async () => { await supabase.auth.signOut({ scope: "global" }); signOut(); navigate("/namaz"); };
  return (
    <Card className="mx-auto max-w-xl space-y-5">
      <h2 className="text-xl font-bold">{t("profileTitle")}</h2>
      <div className="text-sm">
        <p>{t("signedInAs")}: <strong>{user.email}</strong></p>
        {profile?.member_id && <p className="mt-1">{lang === "en" ? "Your ID" : "আপনার আইডি"}: <strong className="font-mono">{profile.member_id}</strong> <span className="text-xs text-gray-500">{lang === "en" ? "(every message goes to this ID's inbox)" : "(সব বার্তা এই আইডির ইনবক্সে যায়)"}</span></p>}
        <p className="mt-1">{emailVerified ? <span className="text-blue-600">{t("emailVerified")}</span> : <span className="text-blue-600">{t("emailUnverified")}</span>}</p>
      </div>
      <form onSubmit={save} className="space-y-3">
        <Field label={t("fullName")}><input className={inputCls} value={name} onChange={(e) => setName(e.target.value)} /></Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={t("preferredLanguage")}>
            <select className={inputCls} value={lang} onChange={(e) => setLang(e.target.value)}>
              <option value="bn">বাংলা</option><option value="en">English</option><option value="ar">العربية</option>
            </select>
          </Field>
          <Field label={t("theme")}>
            <select className={inputCls} value={theme} onChange={(e) => setTheme(e.target.value)}>
              <option value="system">{t("system")}</option><option value="light">{t("lightMode")}</option><option value="dark">{t("darkMode")}</option>
            </select>
          </Field>
        </div>
        <Button type="submit">{t("save")}</Button>
      </form>
      <TelegramCard />
      <div className="flex flex-wrap gap-2 border-t border-gray-200 pt-4 dark:border-slate-700">
        <Link to="/namaz/reset-password" className="btn btn-sm btn-outline">{t("updatePassword")}</Link>
        <Button variant="outline" onClick={signOutAll}>{t("signOutAll")}</Button>
        <Button variant="danger" onClick={signOut}>{t("logout")}</Button>
      </div>
    </Card>
  );
}
