// Return page of "Log in with Telegram" (/namaz/telegram/callback?code&state).
import { useEffect, useRef, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { useNamaz } from "../context/NamazContext";
import { Card, Notice, Spinner } from "../components/ui";
import { callFn, savePending } from "../lib/telegram";

export default function TelegramCallback() {
  const { supabase, lang } = useNamaz();
  const L = (bn, en) => (lang === "en" ? en : bn);
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const [msg, setMsg] = useState(null);
  const once = useRef(false);

  useEffect(() => {
    if (!supabase || once.current) return;
    once.current = true;
    const code = params.get("code"), state = params.get("state"), err = params.get("error");
    // The code must not stay in the address bar or browser history.
    window.history.replaceState(null, "", "/namaz/telegram/callback");
    if (err || !code || !state) { setMsg({ tone: "red", text: L("Telegram লগইন বাতিল বা অসম্পূর্ণ হয়েছে।", "Telegram login was cancelled or incomplete.") }); return; }
    (async () => {
      try {
        const r = await callFn(supabase, "telegram-auth", { action: "callback", code, state });
        if (r.reason === "not_linked") {
          savePending(r.pending);
          setMsg({ tone: "gold", notLinked: true, text: L("এই Telegram এখনো কোনো অ্যাকাউন্টের সাথে যুক্ত নয়। ইমেইল বা Google দিয়ে লগইন/রেজিস্টার করুন — তারপর এই Telegram নিজে থেকেই আপনার অ্যাকাউন্টে যুক্ত হবে (১৫ মিনিটের মধ্যে)।", "This Telegram is not linked to an account yet. Sign in or register with email or Google — this Telegram will then be linked automatically (within 15 minutes).") });
          return;
        }
        if (r.mode === "login") {
          const { error } = await supabase.auth.verifyOtp({ token_hash: r.token_hash, type: "magiclink" });
          if (error) throw error;
          navigate(r.next || "/namaz", { replace: true });
          return;
        }
        navigate(r.next || "/namaz/profile#telegram", { replace: true });
      } catch (e) { setMsg({ tone: "red", text: e.message }); }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [supabase]);

  return (
    <Card className="mx-auto max-w-md space-y-4 text-center">
      <h2 className="text-xl font-bold text-primary">Telegram</h2>
      {!msg ? <div className="py-6"><Spinner /><p className="mt-2 text-sm text-gray-500">{L("যাচাই করা হচ্ছে…", "Verifying…")}</p></div> : <Notice tone={msg.tone}>{msg.text}</Notice>}
      {msg?.notLinked && (
        <div className="flex justify-center gap-2">
          <Link to="/namaz/login?next=/namaz/profile" className="btn btn-sm btn-primary">{L("লগইন", "Sign in")}</Link>
          <Link to="/namaz/register" className="btn btn-sm btn-outline">{L("রেজিস্টার", "Register")}</Link>
        </div>
      )}
      {msg && !msg.notLinked && <Link to="/namaz/login" className="text-sm text-primary underline">{L("লগইন পেজে ফিরে যান", "Back to sign in")}</Link>}
    </Card>
  );
}
