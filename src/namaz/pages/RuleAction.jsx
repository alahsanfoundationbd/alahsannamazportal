import { useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useNamaz } from "../context/NamazContext";
import { Card, Notice, Spinner } from "../components/ui";
import { prayerLabel } from "../lib/format";

/**
 * Landing page for admin-rule email buttons: "পড়েছি" (marks the prayer in the
 * tracker), "পড়ে নিব" (follow-ups until the waqt ends), "পরে মনে করান"
 * (snooze), "ইফতার করেছি" and "ইমেইল বন্ধ করুন" (unsubscribe).
 * The link carries a signed token, so no login is needed.
 */
const RuleAction = () => {
  const { supabase } = useNamaz();
  const [params] = useSearchParams();
  const fields = Object.fromEntries(["u", "d", "p", "a", "r", "e", "s"].map((k) => [k, params.get(k) || ""]));
  const [state, setState] = useState({ status: "busy" });
  const sent = useRef(false);

  useEffect(() => {
    if (!supabase || sent.current || !fields.s) return;
    sent.current = true;
    supabase.functions.invoke("rule-action", { body: { ...fields, src: "email" } }).then(({ data, error }) => {
      if (error || !data?.ok) setState({ status: "error", message: data?.error });
      else setState({ status: "done", message: data.message });
    });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [supabase]);

  if (!fields.s || !fields.a) return <Notice tone="red">লিংকটি সঠিক নয়।</Notice>;
  const heading = { unsubscribe: "ইমেইল বন্ধ", snooze: "পরে মনে করানো", later: "পড়ে নিব", done: "ইফতার করেছি", att_jamaat: "হাজিরা: জামাতে পড়েছি", att_alone: "হাজিরা: একা পড়েছি", att_prayed: "হাজিরা: নামাজ পড়েছি", att_not_prayed: "হাজিরা: এখনো পড়িনি", att_qada: "হাজিরা: কাজা আদায় করেছি" }[fields.a] || "নামাজ পড়া হয়েছে";
  return (
    <Card className="mx-auto max-w-lg text-center">
      <h2 className="text-xl font-bold">{heading}</h2>
      {fields.p && fields.p !== "-" && fields.a !== "done" && <p className="mt-1 text-sm text-gray-500">{prayerLabel(fields.p, "bn")} · {fields.d}</p>}
      {state.status === "busy" && <div className="py-6"><Spinner /></div>}
      {state.status === "error" && <div className="mt-4"><Notice tone="red">{state.message || "লিংকের মেয়াদ শেষ বা সমস্যা হয়েছে। ট্র্যাকার থেকে নিজে চিহ্ন দিন।"}</Notice></div>}
      {state.status === "done" && <div className="mt-4"><Notice tone="green">{state.message}</Notice></div>}
      <div className="mt-4 flex justify-center gap-4 text-sm">
        <Link to="/namaz/tracker" className="text-primary hover:underline">আমার নামাজ ট্র্যাকার</Link>
        <Link to="/namaz/notifications" className="text-primary hover:underline">রিমাইন্ডার সেটিংস</Link>
      </div>
    </Card>
  );
};
export default RuleAction;
