// Super admin → ইঞ্জিন: is the automatic engine really running? Live numbers from the
// database: the timers (cron), the last scheduler run, messages actually sent by
// Gmail and phone push in the last 24 hours, failures, overdue jobs and the next ones.
import { useCallback, useEffect, useState } from "react";
import { useNamaz } from "../context/NamazContext";
import { Button, Card, Notice, SectionTitle } from "../components/ui";
import { ATT_BADGE, attLabel } from "../lib/attendance";
import { bnNum as bn } from "./labels";

const TZ = "Asia/Dhaka";
const when = (d) => (d ? new Date(d).toLocaleString("bn-BD", { timeZone: TZ, dateStyle: "short", timeStyle: "medium" }) : "—");
const ago = (d) => { if (!d) return "কখনো না"; const m = Math.round((Date.now() - new Date(d).getTime()) / 60000); return m < 1 ? "এইমাত্র" : m < 60 ? `${bn(m)} মিনিট আগে` : m < 1440 ? `${bn(Math.round(m / 60))} ঘণ্টা আগে` : `${bn(Math.round(m / 1440))} দিন আগে`; };
const CRON_BN = { "namaz-scheduler": "সময়সূচি তৈরি (প্রতি ১০ মিনিট)", "namaz-dispatcher": "মেসেজ পাঠানো (প্রতি মিনিট)", "namaz-cleanup": "পরিষ্কার (দিনে একবার)" };
const CH_BN = { email: "জিমেইল", push: "ফোন নোটিফিকেশন", in_app: "পোর্টাল ইনবক্স" };
const KIND_BN = { attendance: "হাজিরা", attendance_reply: "হাজিরার উত্তর", rule_reminder: "ওয়াক্ত রিমাইন্ডার", rule_test: "পরীক্ষা", test: "পরীক্ষা", jamaat_reminder: "জামাত রিমাইন্ডার", brain_step: "ধাপ", brain_ask: "হাজিরা প্রশ্ন", brain_last_call: "শেষ ডাক", brain_missed: "ছুটে গেলে", brain_report: "রিপোর্ট", brain_custom: "নিজের বার্তা", brain_nasihat: "দৈনিক নসিহত" };

export default function EngineStatus() {
  const { supabase } = useNamaz();
  const [s, setS] = useState(null);
  const [err, setErr] = useState("");
  const load = useCallback(async () => {
    const { data, error } = await supabase.rpc("admin_engine_status");
    if (error) setErr(error.message); else { setErr(""); setS(data); }
  }, [supabase]);
  useEffect(() => { load(); const iv = setInterval(load, 30000); return () => clearInterval(iv); }, [load]);
  if (err) return <Notice tone="red">ইঞ্জিনের তথ্য আনা যায়নি: {err}</Notice>;
  if (!s) return <Card>লোড হচ্ছে…</Card>;

  const runs = Object.fromEntries((s.cron_runs || []).map((r) => [r.name, r]));
  const disp = runs["namaz-dispatcher"];
  const dispatcherOk = disp && disp.last_status === "succeeded" && Date.now() - new Date(disp.last_start).getTime() < 5 * 60000;
  const schedOk = s.last_scheduler && Date.now() - new Date(s.last_scheduler.at).getTime() < 25 * 60000;
  const healthy = dispatcherOk && schedOk && Number(s.overdue) === 0;

  return (
    <div className="space-y-4">
      <Notice tone={healthy ? "green" : "red"}>
        {healthy
          ? <><b>ইঞ্জিন চালু আছে।</b> মেসেজ পাঠানোর টাইমার শেষ চলেছে {ago(disp?.last_start)}, সময়সূচি তৈরি হয়েছে {ago(s.last_scheduler?.at)}। কোনো মেসেজ দেরিতে আটকে নেই।</>
          : <><b>ইঞ্জিনে সমস্যা থাকতে পারে।</b> {!dispatcherOk && "মেসেজ পাঠানোর টাইমার ৫ মিনিটের বেশি চলেনি। "}{!schedOk && "সময়সূচি ২৫ মিনিটের বেশি তৈরি হয়নি। "}{Number(s.overdue) > 0 && `${bn(s.overdue)}টি মেসেজ সময় পেরিয়ে আটকে আছে।`}</>}
      </Notice>
      <div className="flex justify-end"><Button variant="outline" onClick={load}>রিফ্রেশ (প্রতি ৩০ সেকেন্ডে নিজে থেকেই হয়)</Button></div>

      <div className="grid gap-3 sm:grid-cols-3">
        {["email", "push", "in_app"].map((c) => (
          <Card key={c}>
            <p className="text-sm text-gray-500">{CH_BN[c]} · গত ২৪ ঘণ্টা</p>
            <p className="text-3xl font-bold text-blue-700 dark:text-blue-400">{bn(s.sent_24h?.[c] || 0)} <span className="text-sm font-normal">পাঠানো</span></p>
            <p className="text-sm text-red-600">{bn(s.failed_24h?.[c] || 0)} ব্যর্থ</p>
            <p className="text-xs text-gray-500">শেষ পাঠানো: {ago(s.last_sent?.[c])}</p>
          </Card>
        ))}
      </div>

      <Card>
        <SectionTitle>টাইমার (স্বয়ংক্রিয় ইঞ্জিন)</SectionTitle>
        <ul className="divide-y divide-gray-100 text-sm dark:divide-slate-700">
          {(s.cron || []).map((c) => c.error ? <li key="e" className="py-2 text-red-600">{c.error}</li> : (
            <li key={c.name} className="flex flex-wrap items-center gap-2 py-2">
              <span className="font-medium">{CRON_BN[c.name] || c.name}</span>
              <span className={`rounded-full px-2 py-0.5 text-xs ${c.active ? "bg-blue-100 text-blue-800" : "bg-red-100 text-red-800"}`}>{c.active ? "চালু" : "বন্ধ"}</span>
              <span className="ms-auto text-xs text-gray-500">শেষ চলেছে {ago(runs[c.name]?.last_start)} · গত ১ ঘণ্টায় {bn(runs[c.name]?.runs_1h || 0)} বার{runs[c.name]?.failed_1h ? `, ${bn(runs[c.name].failed_1h)} বার ব্যর্থ` : ""}</span>
            </li>
          ))}
        </ul>
        <p className="mt-2 text-xs text-gray-500">শেষ সময়সূচি: {when(s.last_scheduler?.at)} — {s.last_scheduler?.message}</p>
        <p className="text-xs text-gray-500">চালু ডিভাইস (নোটিফিকেশন): {bn(s.devices || 0)} · অপেক্ষমাণ মেসেজ: {bn(s.pending || 0)}</p>
      </Card>

      <Card>
        <SectionTitle>আজকের হাজিরা</SectionTitle>
        <div className="flex flex-wrap gap-2">{["jamaat", "alone", "prayed", "not_prayed", "qada"].map((r) => <span key={r} className={`rounded-full px-3 py-1 text-sm ${ATT_BADGE[r]}`}>{attLabel(r)}: {bn(s.attendance_today?.[r] || 0)}</span>)}</div>
      </Card>

      <Card>
        <SectionTitle>পরের মেসেজগুলো</SectionTitle>
        {!(s.next_jobs || []).length ? <p className="text-sm text-gray-500">এখন কোনো মেসেজ অপেক্ষায় নেই।</p> : (
          <ul className="text-sm">{s.next_jobs.map((j, i) => <li key={i} className="py-1">{when(j.at)} · {KIND_BN[j.kind] || j.kind} · {CH_BN[j.channel] || j.channel}{j.prayer ? ` · ${j.prayer}` : ""}</li>)}</ul>
        )}
      </Card>

      <Card>
        <SectionTitle>সাম্প্রতিক পাঠানো (আসল প্রমাণ)</SectionTitle>
        <p className="mb-2 text-xs text-gray-500">জিমেইল: Google-এর উত্তর কোড ২০০ মানে মেইল পাঠানো হয়েছে। ফোন: ২০১ মানে নোটিফিকেশন সার্ভিস গ্রহণ করেছে।</p>
        <div className="overflow-x-auto"><table className="w-full min-w-[560px] text-xs">
          <thead><tr className="text-gray-500"><th className="p-1.5 text-start">সময়</th><th className="p-1.5 text-start">ধরন</th><th className="p-1.5 text-start">মাধ্যম</th><th className="p-1.5 text-start">ফল</th><th className="p-1.5 text-start">কোড</th></tr></thead>
          <tbody>{(s.recent || []).map((r, i) => (
            <tr key={i} className="border-t border-gray-100 dark:border-slate-700">
              <td className="p-1.5">{when(r.at)}</td><td className="p-1.5">{KIND_BN[r.kind] || r.kind || "—"}</td><td className="p-1.5">{CH_BN[r.channel] || r.channel}</td>
              <td className={`p-1.5 ${r.status === "sent" ? "text-blue-700" : r.status === "failed" ? "text-red-600" : "text-gray-500"}`}>{r.status}{r.error ? ` — ${r.error}` : ""}</td>
              <td className="p-1.5">{r.provider ? `${r.provider} ${r.code ?? ""}` : ""}</td>
            </tr>))}
          </tbody>
        </table></div>
      </Card>
    </div>
  );
}
