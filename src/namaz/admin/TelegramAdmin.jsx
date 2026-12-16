/* eslint-disable react/prop-types */
// Super admin → Telegram: bot health, settings, message texts, subscribers, broadcast.
// Messages go through the same queue and engine as every other channel.
import { useCallback, useEffect, useState } from "react";
import toast from "react-hot-toast";
import { FiRefreshCw, FiSend } from "react-icons/fi";
import { useNamaz } from "../context/NamazContext";
import { Button, Card, Field, Notice, SectionTitle, Toggle, inputCls } from "../components/ui";
import { callFn } from "../lib/telegram";
import { DEFAULT_PRAYER_TEMPLATES } from "../../../supabase/functions/_shared/telegramCore.js";
import { STATUS_BN } from "./labels";

const PR = [["fajr", "ফজর"], ["dhuhr", "যোহর"], ["asr", "আসর"], ["maghrib", "মাগরিব"], ["isha", "এশা"]];
const fmt = (v) => (v ? new Date(v).toLocaleString("bn-BD", { timeZone: "Asia/Dhaka", dateStyle: "short", timeStyle: "short" }) : "—");
const n = (v) => (v === null || v === undefined ? "—" : new Intl.NumberFormat("bn-BD").format(v));
const stripTags = (s) => String(s || "").replace(/<[^>]+>/g, "");
const Stat = ({ label, value, tone = "" }) => <Card className="!p-4"><p className="text-xs text-gray-500 dark:text-slate-400">{label}</p><p className={`text-2xl font-bold ${tone}`}>{value}</p></Card>;

function useTgSettings() {
  const { supabase, isSuperAdmin } = useNamaz();
  const [s, setS] = useState(null);
  const load = useCallback(async () => {
    const { data } = await supabase.from("platform_settings").select("value").eq("key", "telegram").maybeSingle();
    setS(data?.value || {});
  }, [supabase]);
  useEffect(() => { load(); }, [load]);
  const save = async (next) => {
    if (!isSuperAdmin) return toast.error("শুধু সুপার অ্যাডমিন");
    const { error } = await supabase.from("platform_settings").upsert({ key: "telegram", value: next, is_public: false }, { onConflict: "key" });
    if (error) return toast.error(error.message);
    setS(next); toast.success("সংরক্ষণ হয়েছে");
  };
  return [s, save];
}

function Health() {
  const { supabase } = useNamaz();
  const [st, setSt] = useState(null);
  const [busy, setBusy] = useState("");
  const load = useCallback(async () => {
    setBusy("load");
    try { setSt(await callFn(supabase, "telegram-admin", { action: "status" })); } catch (e) { toast.error(e.message); }
    setBusy("");
  }, [supabase]);
  useEffect(() => { load(); }, [load]);
  const run = async (action, body = {}) => {
    setBusy(action);
    try {
      const r = await callFn(supabase, "telegram-admin", { action, ...body });
      toast.success(action === "setup" ? "বট ও webhook চালু হয়েছে" : action === "retry_failed" ? `${n(r.count)}টি আবার চেষ্টা হবে` : "পাঠানোর জন্য রাখা হয়েছে");
      load();
    } catch (e) { toast.error(e.message); }
    setBusy("");
  };
  const o = st?.overview || {};
  const missing = st ? Object.entries(st.secrets || {}).filter(([, v]) => !v).map(([k]) => k) : [];
  return (
    <>
      <Card>
        <SectionTitle right={<Button variant="outline" onClick={load} disabled={busy === "load"}><FiRefreshCw aria-hidden /> রিফ্রেশ</Button>}>বটের অবস্থা</SectionTitle>
        {!st ? <p className="text-sm text-gray-500">লোড হচ্ছে…</p> : (
          <div className="space-y-2 text-sm">
            <p>বট: {st.bot?.ok ? <strong className="text-green-700">@{st.bot.username} ✓</strong> : <span className="text-red-600">সংযোগ নেই — {st.bot?.error}</span>}</p>
            <p>Webhook: {st.webhook?.ok ? <span className="text-green-700">চালু ✓</span> : <span className="text-red-600">চালু নয়{st.webhook?.url ? ` (${st.webhook.url})` : ""}</span>}
              {st.webhook?.pending ? ` · অপেক্ষমাণ ${n(st.webhook.pending)}` : ""}{st.webhook?.last_error ? ` · শেষ ত্রুটি: ${st.webhook.last_error}` : ""}</p>
            <p>শেষ সফল বার্তা: {fmt(o.state?.last_message_at)} · শেষ webhook: {fmt(o.state?.last_webhook_at)}</p>
            {o.state?.last_error && <p className="text-xs text-red-600">শেষ সমস্যা ({fmt(o.state.last_error_at)}): {o.state.last_error}</p>}
            {missing.length > 0 && <Notice tone="gold">Supabase → Edge Functions → Secrets-এ এগুলো নেই: <strong>{missing.join(", ")}</strong></Notice>}
            <div className="flex flex-wrap gap-2 pt-1">
              <Button onClick={() => run("setup")} disabled={!!busy}>বট ও webhook চালু / হালনাগাদ</Button>
              <Button variant="outline" onClick={() => run("test")} disabled={!!busy}>আমার Telegram-এ টেস্ট</Button>
              <Button variant="outline" onClick={() => run("retry_failed")} disabled={!!busy}>ব্যর্থগুলো আবার চেষ্টা (২ ঘণ্টা)</Button>
            </div>
          </div>
        )}
      </Card>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Stat label="মোট Telegram ব্যবহারকারী" value={n(o.total)} />
        <Stat label="সক্রিয়" value={n(o.active)} tone="text-green-700" />
        <Stat label="ওয়েবসাইট অ্যাকাউন্টে যুক্ত" value={n(o.linked)} />
        <Stat label="বন্ধ / ব্লক" value={`${n(o.disconnected)} / ${n(o.blocked)}`} />
        <Stat label="আজ পাঠানো" value={n(o.sent_today)} tone="text-blue-600" />
        <Stat label="আজ ব্যর্থ" value={n(o.failed_today)} tone={o.failed_today ? "text-red-600" : ""} />
        <Stat label="অপেক্ষমাণ / দেরি" value={`${n(o.pending)} / ${n(o.overdue)}`} tone={o.overdue ? "text-red-600" : ""} />
        <Stat label="গড় দেরি (২৪ ঘণ্টা)" value={o.avg_latency_seconds != null ? `${n(o.avg_latency_seconds)} সে.` : "—"} />
      </div>
    </>
  );
}

function SettingsCard() {
  const [s, save] = useTgSettings();
  const [f, setF] = useState(null);
  useEffect(() => { if (s) setF(s); }, [s]);
  if (!f) return null;
  const set = (patch) => setF({ ...f, ...patch });
  const tpl = (p) => f.templates?.bn?.[p] ?? "";
  return (
    <Card>
      <SectionTitle>Telegram সেটিংস</SectionTitle>
      <Toggle label="Telegram বার্তা চালু (সবার জন্য)" description="বন্ধ করলে কোনো Telegram বার্তা যাবে না (টেস্ট ছাড়া)" checked={f.enabled !== false} onChange={(v) => set({ enabled: v })} />
      <p className="mt-2 text-sm font-medium">কোন নামাজের সময় বার্তা যাবে</p>
      <div className="flex flex-wrap gap-4 py-1">
        {PR.map(([k, bn]) => <label key={k} className="flex items-center gap-2 text-sm"><input type="checkbox" className="checkbox checkbox-sm" checked={f.prayers?.[k] !== false} onChange={(e) => set({ prayers: { ...(f.prayers || {}), [k]: e.target.checked } })} />{bn}</label>)}
      </div>
      <div className="mt-2 grid gap-3 sm:grid-cols-2">
        <div>
          <Toggle label="প্রতিদিন সকালের সময়সূচি" checked={f.daily_schedule?.enabled !== false} onChange={(v) => set({ daily_schedule: { ...(f.daily_schedule || {}), enabled: v } })} />
          <Field label="কখন (বাংলাদেশ সময়)"><input type="time" className={inputCls} value={f.daily_schedule?.time || "04:00"} onChange={(e) => set({ daily_schedule: { ...(f.daily_schedule || {}), time: e.target.value } })} /></Field>
        </div>
        <div>
          <Toggle label="দৈনিক দোয়া / হাদিস" checked={f.islamic?.enabled !== false} onChange={(v) => set({ islamic: { ...(f.islamic || {}), enabled: v } })} />
          <Field label="কখন (বাংলাদেশ সময়)"><input type="time" className={inputCls} value={f.islamic?.time || "08:00"} onChange={(e) => set({ islamic: { ...(f.islamic || {}), time: e.target.value } })} /></Field>
        </div>
      </div>
      <div className="mt-3 grid gap-3 sm:grid-cols-2">
        <Field label="স্বাগত বার্তা (বাংলা)" hint="খালি রাখলে নিজস্ব বার্তা। {{name}} = নাম"><textarea rows={3} className={inputCls} value={f.welcome_bn || ""} onChange={(e) => set({ welcome_bn: e.target.value })} /></Field>
        <Field label="Welcome message (English)" hint="Empty = built-in text"><textarea rows={3} className={inputCls} value={f.welcome_en || ""} onChange={(e) => set({ welcome_en: e.target.value })} /></Field>
      </div>
      <details className="mt-3">
        <summary className="cursor-pointer text-sm font-medium">নামাজের বার্তার লেখা (বাংলা) বদলান</summary>
        <p className="mt-1 text-xs text-gray-500">ওয়াক্ত ও জামাতের সময়, এলাকা আর “AL AHSAN NAMAZ” স্বাক্ষর নিজে থেকেই নিচে যোগ হয়। খালি রাখলে নিজস্ব লেখা। ব্যবহারযোগ্য: {"{{prayer}} {{time}} {{jamaat}} {{location}}"}</p>
        <div className="mt-2 space-y-2">
          {PR.map(([k, bn]) => (
            <Field key={k} label={bn}>
              <textarea rows={3} className={inputCls} placeholder={stripTags(DEFAULT_PRAYER_TEMPLATES.bn[k])} value={tpl(k)}
                onChange={(e) => set({ templates: { ...(f.templates || {}), bn: { ...(f.templates?.bn || {}), [k]: e.target.value } } })} />
            </Field>
          ))}
        </div>
      </details>
      <Button className="mt-3" onClick={() => save(f)}>সংরক্ষণ</Button>
    </Card>
  );
}

function Accounts() {
  const { supabase } = useNamaz();
  const [q, setQ] = useState("");
  const [status, setStatus] = useState("all");
  const [page, setPage] = useState(0);
  const [res, setRes] = useState({ total: 0, rows: [] });
  const load = useCallback(async () => {
    const { data, error } = await supabase.rpc("admin_telegram_accounts", { _search: q || null, _status: status, _limit: 25, _offset: page * 25 });
    if (error) return toast.error(error.message);
    setRes(data || { total: 0, rows: [] });
  }, [supabase, q, status, page]);
  useEffect(() => { const t = setTimeout(load, 250); return () => clearTimeout(t); }, [load]);
  const disconnect = async (r, stop) => {
    if (!window.confirm(stop ? "এই Telegram-এর সব বার্তা বন্ধ করে বিচ্ছিন্ন করবেন?" : "ওয়েবসাইট অ্যাকাউন্ট থেকে বিচ্ছিন্ন করবেন?")) return;
    const { error } = await supabase.rpc("admin_telegram_disconnect", { _id: r.id, _stop: stop });
    if (error) return toast.error(error.message);
    toast.success("করা হয়েছে"); load();
  };
  const test = async (r) => {
    try { await callFn(supabase, "telegram-admin", { action: "test", telegram_account_id: r.id }); toast.success("টেস্ট পাঠানোর জন্য রাখা হয়েছে"); } catch (e) { toast.error(e.message); }
  };
  return (
    <Card>
      <SectionTitle>Telegram ব্যবহারকারী ({n(res.total)})</SectionTitle>
      <div className="mb-3 flex flex-wrap gap-2">
        <input className={`${inputCls} max-w-xs`} placeholder="আইডি, নাম, ইমেইল বা @username" value={q} onChange={(e) => { setQ(e.target.value); setPage(0); }} />
        <select className={`${inputCls} max-w-[12rem]`} value={status} onChange={(e) => { setStatus(e.target.value); setPage(0); }}>
          <option value="all">সব</option><option value="active">সক্রিয়</option><option value="linked">অ্যাকাউন্টে যুক্ত</option><option value="unlinked">শুধু বট</option><option value="stopped">বন্ধ</option><option value="blocked">ব্লক</option>
        </select>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead><tr className="text-left text-xs text-gray-500"><th className="p-2">Telegram</th><th className="p-2">অ্যাকাউন্ট</th><th className="p-2">অবস্থা</th><th className="p-2">শেষ সফল</th><th className="p-2" /></tr></thead>
          <tbody>
            {res.rows.map((r) => (
              <tr key={r.id} className="border-t border-gray-100 dark:border-slate-700">
                <td className="p-2">{r.username ? `@${r.username}` : r.first_name || r.id.slice(0, 8)}<div className="text-xs text-gray-500">{r.language === "en" ? "English" : "বাংলা"}{r.district ? ` · ${r.district}` : ""}</div></td>
                <td className="p-2">{r.member_id ? <><span className="font-mono">{r.member_id}</span><div className="text-xs text-gray-500">{r.full_name || r.email}</div></> : <span className="text-gray-400">শুধু বট</span>}</td>
                <td className="p-2">{r.blocked_at ? <span className="text-red-600">ব্লক</span> : r.is_active ? <span className="text-green-700">সক্রিয়</span> : <span className="text-gray-500">বন্ধ</span>}{r.failure_count ? <div className="text-xs text-red-600">ব্যর্থ {n(r.failure_count)}</div> : null}</td>
                <td className="p-2 text-xs">{fmt(r.last_success_at)}</td>
                <td className="p-2 text-right whitespace-nowrap">
                  <Button variant="ghost" className="!min-h-0" onClick={() => test(r)}>টেস্ট</Button>
                  {r.user_id && <Button variant="ghost" className="!min-h-0" onClick={() => disconnect(r, false)}>বিচ্ছিন্ন</Button>}
                  {r.is_active && <Button variant="ghost" className="!min-h-0 text-red-600" onClick={() => disconnect(r, true)}>বন্ধ</Button>}
                </td>
              </tr>
            ))}
            {!res.rows.length && <tr><td colSpan={5} className="p-4 text-center text-gray-500">কেউ নেই</td></tr>}
          </tbody>
        </table>
      </div>
      {res.total > 25 && (
        <div className="mt-2 flex justify-end gap-2">
          <Button variant="outline" disabled={page === 0} onClick={() => setPage(page - 1)}>আগের</Button>
          <Button variant="outline" disabled={(page + 1) * 25 >= res.total} onClick={() => setPage(page + 1)}>পরের</Button>
        </div>
      )}
    </Card>
  );
}

function Broadcast() {
  const { supabase } = useNamaz();
  const [f, setF] = useState({ title: "", body: "", link: "", kind: "announcement" });
  const [busy, setBusy] = useState(false);
  const send = async (e) => {
    e.preventDefault();
    if (!window.confirm(`এই বার্তা সব সক্রিয় Telegram ব্যবহারকারীকে (যাঁরা ${f.kind === "system" ? "সিস্টেম বার্তা" : "ঘোষণা"} চালু রেখেছেন) এখনই পাঠাবেন?`)) return;
    setBusy(true);
    try { const r = await callFn(supabase, "telegram-admin", { action: "broadcast", ...f }); toast.success(`${n(r.queued)} জনের জন্য পাঠানো শুরু`); setF({ title: "", body: "", link: "", kind: f.kind }); }
    catch (err) { toast.error(err.message); }
    setBusy(false);
  };
  return (
    <Card>
      <SectionTitle>Telegram-এ ঘোষণা পাঠান</SectionTitle>
      <p className="mb-2 text-xs text-gray-500">সময় ঠিক করে পাঠাতে চাইলে “ঘোষণা” পাতায় মাধ্যম হিসেবে Telegram বেছে নিন।</p>
      <form onSubmit={send} className="grid gap-3 sm:grid-cols-2">
        <Field label="শিরোনাম"><input className={inputCls} maxLength={160} value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} /></Field>
        <Field label="ধরন"><select className={inputCls} value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })}><option value="announcement">ইসলামিক ঘোষণা</option><option value="system">জরুরি সিস্টেম বার্তা</option></select></Field>
        <div className="sm:col-span-2"><Field label="লেখা"><textarea required rows={4} maxLength={3500} className={inputCls} value={f.body} onChange={(e) => setF({ ...f, body: e.target.value })} /></Field></div>
        <Field label="লিংক (ঐচ্ছিক)"><input className={inputCls} placeholder="/namaz বা https://…" value={f.link} onChange={(e) => setF({ ...f, link: e.target.value })} /></Field>
        <div className="flex items-end"><Button type="submit" disabled={busy}><FiSend aria-hidden /> পাঠান</Button></div>
      </form>
    </Card>
  );
}

function RecentJobs() {
  const { supabase } = useNamaz();
  const [rows, setRows] = useState([]);
  const load = useCallback(async () => {
    const { data } = await supabase.from("notification_jobs").select("id,kind,status,scheduled_at,sent_at,last_error,payload")
      .eq("channel", "telegram").order("scheduled_at", { ascending: false }).limit(30);
    setRows(data || []);
  }, [supabase]);
  useEffect(() => { load(); }, [load]);
  const KIND = { telegram_prayer: "নামাজের সময়", telegram_daily: "দৈনিক সময়সূচি", telegram_islamic: "দোয়া/হাদিস", telegram_announcement: "ঘোষণা", telegram_system: "সিস্টেম", telegram_test: "টেস্ট" };
  return (
    <Card>
      <SectionTitle right={<Button variant="outline" onClick={load}><FiRefreshCw aria-hidden /> রিফ্রেশ</Button>}>সাম্প্রতিক Telegram বার্তা</SectionTitle>
      <ul className="divide-y divide-gray-100 text-sm dark:divide-slate-700">
        {rows.map((r) => (
          <li key={r.id} className="flex flex-wrap gap-2 py-1.5">
            <span className="w-28 text-xs text-gray-500">{fmt(r.scheduled_at)}</span>
            <span>{KIND[r.kind] || r.kind}{r.payload?.prayer ? ` · ${PR.find(([k]) => k === r.payload.prayer)?.[1] || r.payload.prayer}` : ""}</span>
            <span className={r.status === "failed" ? "text-red-600" : r.status === "sent" ? "text-green-700" : "text-gray-500"}>{STATUS_BN[r.status] || r.status}</span>
            {r.last_error && <span className="text-xs text-gray-500">{r.last_error}</span>}
          </li>
        ))}
        {!rows.length && <li className="py-3 text-center text-gray-500">এখনো কোনো বার্তা নেই</li>}
      </ul>
    </Card>
  );
}

export default function TelegramAdmin() {
  return (
    <div className="space-y-4">
      <h2 className="text-xl font-bold">Telegram বট</h2>
      <Health />
      <SettingsCard />
      <Broadcast />
      <Accounts />
      <RecentJobs />
    </div>
  );
}
