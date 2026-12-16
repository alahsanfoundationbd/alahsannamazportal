// Profile → Telegram: connect (one-time link or Telegram login), choose messages, test, disconnect.
import { useCallback, useEffect, useState } from "react";
import toast from "react-hot-toast";
import { FaTelegramPlane } from "react-icons/fa";
import { useNamaz } from "../context/NamazContext";
import { Button, Field, Notice, Toggle, inputCls } from "./ui";
import { BD_DISTRICTS } from "../data/bangladesh";
import { TG_PREFS, callFn, takePending } from "../lib/telegram";

export default function TelegramCard() {
  const { supabase, user, lang } = useNamaz();
  const L = (bn, en) => (lang === "en" ? en : bn);
  const [state, setState] = useState(null);
  const [busy, setBusy] = useState("");
  const [link, setLink] = useState(null);
  const [loginOn, setLoginOn] = useState(false);

  const load = useCallback(async () => {
    const { data, error } = await supabase.rpc("telegram_my_account");
    if (!error) setState(data || { connected: false });
  }, [supabase]);

  useEffect(() => {
    if (!user) return;
    load();
    callFn(supabase, "telegram-auth", { action: "config" }).then((r) => setLoginOn(Boolean(r?.enabled))).catch(() => setLoginOn(false));
    // Back from "Log in with Telegram" with a Telegram that had no account yet: link it now.
    const pending = takePending();
    if (pending) {
      callFn(supabase, "telegram-auth", { action: "claim_pending", pending })
        .then(() => { toast.success(L("Telegram আপনার অ্যাকাউন্টে যুক্ত হয়েছে", "Telegram linked to your account")); load(); })
        .catch((e) => toast.error(e.message));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user, supabase, load]);

  // While a connection link is open, check every few seconds whether the bot confirmed it.
  useEffect(() => {
    if (!link || state?.connected) return undefined;
    const id = setInterval(load, 4000);
    const stop = setTimeout(() => setLink(null), Math.max(0, new Date(link.expires_at).getTime() - Date.now()));
    return () => { clearInterval(id); clearTimeout(stop); };
  }, [link, state?.connected, load]);
  useEffect(() => { if (state?.connected && link) { setLink(null); toast.success(L("Telegram সংযুক্ত হয়েছে", "Telegram connected")); } }, [state?.connected]); // eslint-disable-line react-hooks/exhaustive-deps

  const connect = async () => {
    setBusy("connect");
    try {
      const r = await callFn(supabase, "telegram-link", { action: "create" });
      setLink(r);
      window.open(r.url, "_blank", "noopener");
    } catch (e) { toast.error(e.message); }
    setBusy("");
  };
  const loginLink = async () => {
    setBusy("login");
    try {
      const r = await callFn(supabase, "telegram-auth", { action: "start", mode: "link", next: "/namaz/profile#telegram", lang });
      window.location.assign(r.url);
    } catch (e) { toast.error(e.message); setBusy(""); }
  };
  const setPref = async (patch) => {
    const { data, error } = await supabase.rpc("telegram_set_my_prefs", { _prefs: patch });
    if (error) return toast.error(error.message);
    setState(data);
  };
  const test = async () => {
    setBusy("test");
    try { const r = await callFn(supabase, "telegram-link", { action: "test" }); toast.success(r.message); } catch (e) { toast.error(e.message); }
    setBusy("");
  };
  const unlink = async () => {
    if (!window.confirm(L("Telegram বিচ্ছিন্ন করবেন? এই অ্যাকাউন্টের Telegram বার্তা বন্ধ হবে।", "Disconnect Telegram? Messages for this account will stop."))) return;
    const { data, error } = await supabase.rpc("telegram_unlink_me");
    if (error) return toast.error(error.message);
    setState(data); toast.success(L("বিচ্ছিন্ন করা হয়েছে", "Disconnected"));
  };

  if (!state) return null;
  const a = state.account;
  return (
    <section id="telegram" className="space-y-3 border-t border-gray-200 pt-4 dark:border-slate-700">
      <h3 className="flex items-center gap-2 text-lg font-bold"><FaTelegramPlane className="text-sky-500" aria-hidden /> Telegram</h3>
      {!state.connected ? (
        <>
          <p className="text-sm text-gray-600 dark:text-slate-300">{L("Telegram যুক্ত করলে পাঁচ ওয়াক্ত নামাজের সময়, আজকের সময়সূচি ও ঘোষণা বিনামূল্যে Telegram-এ পাবেন। আপনার এলাকা ও মসজিদের জামাতের সময় অনুযায়ী।", "Connect Telegram to get the five prayer times, today's timetable and announcements in Telegram for free, following your area and mosque.")}</p>
          <div className="flex flex-wrap gap-2">
            <Button onClick={connect} disabled={busy === "connect"}><FaTelegramPlane aria-hidden /> {L("Telegram যুক্ত করুন", "Connect Telegram")}</Button>
            {loginOn && <Button variant="outline" onClick={loginLink} disabled={busy === "login"}>{L("Telegram লগইন দিয়ে যুক্ত করুন", "Link with Telegram login")}</Button>}
          </div>
          {link && (
            <Notice tone="gold">
              {L("Telegram খুলেছে। সেখানে ", "Telegram opened. Press ")}<strong>Start</strong>{L(" চাপুন — এখানে নিজে থেকেই দেখাবে। না খুললে ", " there — this page updates by itself. If it did not open, ")}
              <a href={link.url} target="_blank" rel="noopener noreferrer" className="font-medium text-primary underline">{L("এখানে চাপুন", "tap here")}</a>
              {L(" (লিংক ১০ মিনিট ও একবার কাজ করবে)।", " (the link works once, for 10 minutes).")}
            </Notice>
          )}
          {state.login_linked && <p className="text-xs text-gray-500">{L("Telegram লগইন যুক্ত আছে; বার্তার জন্য উপরের বোতামে বট যুক্ত করুন।", "Telegram login is linked; use the button above to receive messages.")}</p>}
        </>
      ) : (
        <>
          <p className="text-sm">
            {L("সংযুক্ত", "Connected")}: <strong>{a.username ? `@${a.username}` : a.first_name || "Telegram"}</strong>
            {a.blocked && <span className="ms-2 text-red-600">{L("· বটটি ব্লক করা — Telegram-এ বট খুলে Start চাপুন", "· the bot is blocked — open it in Telegram and press Start")}</span>}
            {state.login_linked && <span className="ms-2 text-xs text-gray-500">{L("· Telegram দিয়ে লগইন চালু", "· Telegram login on")}</span>}
          </p>
          <Toggle label={L("Telegram বার্তা চালু", "Telegram messages on")} checked={a.is_active} onChange={(v) => setPref({ is_active: v })} />
          <div className="grid gap-1 sm:grid-cols-2">
            {TG_PREFS.map(([k, bn, en]) => <Toggle key={k} label={L(bn, en)} checked={Boolean(a[k])} disabled={!a.is_active} onChange={(v) => setPref({ [k]: v })} />)}
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={L("Telegram-এর এলাকা", "Telegram area")} hint={L("খালি রাখলে ওয়েবসাইটের এলাকা", "Empty: your website location")}>
              <select className={inputCls} value={a.district || ""} onChange={(e) => setPref({ district: e.target.value })}>
                <option value="">{L("ওয়েবসাইটের এলাকা অনুযায়ী", "Same as website")}</option>
                {[...BD_DISTRICTS].sort((x, y) => x.name.localeCompare(y.name)).map((d) => <option key={d.name} value={d.name}>{lang === "en" ? d.name : d.bn}</option>)}
              </select>
            </Field>
            <Field label={L("Telegram-এর ভাষা", "Telegram language")}>
              <select className={inputCls} value={a.language} onChange={(e) => setPref({ language: e.target.value })}><option value="bn">বাংলা</option><option value="en">English</option></select>
            </Field>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" onClick={test} disabled={busy === "test" || !a.is_active}>{L("পরীক্ষামূলক বার্তা পাঠান", "Send a test message")}</Button>
            <Button variant="danger" onClick={unlink}>{L("বিচ্ছিন্ন করুন", "Disconnect")}</Button>
          </div>
        </>
      )}
    </section>
  );
}
