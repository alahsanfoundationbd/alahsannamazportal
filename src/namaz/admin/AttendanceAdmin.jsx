/* eslint-disable react/prop-types */
// Super admin → হাজিরা: when attendance messages go (fixed time or minutes from
// the jamaat / waqt, days, how many times, push and/or Gmail, text), the reply
// messages (শুকরিয়া for "পড়েছি", নসিহত for "পড়িনি" and "কাজা"), and the
// report of every answer.
import { useCallback, useEffect, useMemo, useState } from "react";
import { NavLink, Navigate, Route, Routes } from "react-router-dom";
import toast from "react-hot-toast";
import { useNamaz } from "../context/NamazContext";
import { Button, Card, Field, Notice, SectionTitle, Toggle, inputCls } from "../components/ui";
import { ATT_ALL_RESPONSES, ATT_BADGE, ATT_RESPONSES, REPLY_KEYS, attLabel, describeSchedule, validateScheduleForm } from "../lib/attendance";
import { SECTION_BN, bnNum as bn } from "./labels";

const PRAYERS = ["fajr", "dhuhr", "asr", "maghrib", "isha", "jumuah"];
const DAYS = [["শনি", 6], ["রবি", 0], ["সোম", 1], ["মঙ্গল", 2], ["বুধ", 3], ["বৃহঃ", 4], ["শুক্র", 5]];
const TZ = "Asia/Dhaka";
const dhakaDate = (d = new Date()) => new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(d);
const addDays = (s, n) => { const d = new Date(`${s}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const VARS = "{{prayer}} = ওয়াক্তের নাম, {{time}} = জামাত/ওয়াক্তের সময়, {{date}} = তারিখ, {{location}} = মসজিদ/এলাকা";

const blank = (prayer = "dhuhr") => ({
  prayer, timing: "jamaat", fixed_time: "", offset_minutes: 20, repeat_count: 1, repeat_interval_minutes: 15,
  weekdays: [0, 1, 2, 3, 4, 5, 6], channels: ["push", "email"], is_active: true,
  title: "হাজিরা: {{prayer}} নামাজ",
  body: "আসসালামু আলাইকুম, আমি নামাজ পোর্টাল থেকে বলছি। আজকের {{prayer}} জামাত ({{time}}) হয়ে গেছে। আপনি কি নামাজ পড়েছেন? নিচে উত্তর দিন।",
  email_subject: "হাজিরা: আজকের {{prayer}} নামাজ পড়েছেন?",
});

function ScheduleForm({ value, onCancel, onSaved }) {
  const { supabase, user } = useNamaz();
  const [f, setF] = useState(value);
  const [busy, setBusy] = useState(false);
  const set = (k, v) => setF((x) => ({ ...x, [k]: v }));
  const toggleIn = (k, v) => setF((x) => { const s = new Set(x[k] || []); s.has(v) ? s.delete(v) : s.add(v); return { ...x, [k]: [...s] }; });
  const save = async () => {
    const errs = validateScheduleForm(f);
    if (errs.length) return toast.error(errs.join("\n"));
    setBusy(true);
    const row = {
      prayer: f.prayer, timing: f.timing, fixed_time: f.timing === "fixed" ? f.fixed_time : null,
      offset_minutes: f.timing === "fixed" ? 0 : Number(f.offset_minutes), repeat_count: Number(f.repeat_count), repeat_interval_minutes: Number(f.repeat_interval_minutes),
      weekdays: f.prayer === "jumuah" ? [5] : [...f.weekdays].sort(), channels: f.channels, title: f.title.trim(), body: f.body.trim(),
      email_subject: (f.email_subject || "").trim() || null, is_active: f.is_active !== false,
    };
    const q = f.id ? supabase.from("attendance_schedules").update(row).eq("id", f.id) : supabase.from("attendance_schedules").insert({ ...row, created_by: user?.id });
    const { error } = await q;
    setBusy(false);
    if (error) return toast.error(error.message);
    toast.success("সংরক্ষণ হয়েছে। ইঞ্জিন পরের ১০ মিনিটের মধ্যে নতুন সময়সূচি তুলবে।");
    onSaved();
  };
  return (
    <Card>
      <SectionTitle>{f.id ? "হাজিরার সময়সূচি এডিট" : "নতুন হাজিরার সময়সূচি"}</SectionTitle>
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label="ওয়াক্ত">
          <select className={inputCls} value={f.prayer} onChange={(e) => set("prayer", e.target.value)}>
            {PRAYERS.map((p) => <option key={p} value={p}>{SECTION_BN[p]}</option>)}
          </select>
        </Field>
        <Field label="কখন যাবে">
          <select className={inputCls} value={f.timing} onChange={(e) => set("timing", e.target.value)}>
            <option value="jamaat">জামাতের সময় ধরে</option>
            <option value="waqt">ওয়াক্ত শুরুর সময় ধরে</option>
            <option value="fixed">যেকোনো নির্দিষ্ট সময়ে</option>
          </select>
        </Field>
        {f.timing === "fixed" ? (
          <Field label="সময় (২৪ ঘণ্টা, বাংলাদেশ সময়)" hint="যেমন 14:30 মানে দুপুর ২:৩০">
            <input className={inputCls} type="time" value={f.fixed_time || ""} onChange={(e) => set("fixed_time", e.target.value)} />
          </Field>
        ) : (
          <Field label={`${f.timing === "jamaat" ? "জামাতের" : "ওয়াক্তের"} কত মিনিট পরে`} hint="০ = ঠিক সময়ে, −১৫ = ১৫ মিনিট আগে, ২০ = ২০ মিনিট পরে">
            <input className={inputCls} type="number" value={f.offset_minutes} onChange={(e) => set("offset_minutes", e.target.value)} />
          </Field>
        )}
        <Field label="দিনে কতবার" hint="উত্তর দিলে বাকিগুলো আর যাবে না">
          <input className={inputCls} type="number" min="1" max="12" value={f.repeat_count} onChange={(e) => set("repeat_count", e.target.value)} />
        </Field>
        {Number(f.repeat_count) > 1 && (
          <Field label="কত মিনিট পরপর">
            <input className={inputCls} type="number" min="1" max="240" value={f.repeat_interval_minutes} onChange={(e) => set("repeat_interval_minutes", e.target.value)} />
          </Field>
        )}
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-4 text-sm">
        <span className="font-medium">মাধ্যম:</span>
        {[["push", "ফোন নোটিফিকেশন"], ["email", "জিমেইল"]].map(([c, label]) => (
          <label key={c} className="flex items-center gap-1.5"><input type="checkbox" className="checkbox checkbox-primary checkbox-sm" checked={f.channels.includes(c)} onChange={() => toggleIn("channels", c)} />{label}</label>
        ))}
      </div>
      {f.prayer !== "jumuah" && (
        <div className="mt-3 flex flex-wrap items-center gap-2 text-sm">
          <span className="font-medium">দিন:</span>
          {DAYS.map(([label, d]) => (
            <button key={d} type="button" onClick={() => toggleIn("weekdays", d)}
              className={`rounded-full px-3 py-1 ${f.weekdays.includes(d) ? "bg-primary text-white" : "border border-gray-300 text-gray-600 dark:border-slate-600 dark:text-slate-300"}`}>{label}</button>
          ))}
        </div>
      )}
      <div className="mt-3 grid gap-3">
        <Field label="শিরোনাম"><input className={inputCls} value={f.title} onChange={(e) => set("title", e.target.value)} maxLength={120} /></Field>
        <Field label="মূল লেখা" hint={VARS}><textarea className={inputCls} rows={3} value={f.body} onChange={(e) => set("body", e.target.value)} maxLength={1000} /></Field>
        {f.channels.includes("email") && <Field label="জিমেইলের বিষয় (Subject)"><input className={inputCls} value={f.email_subject || ""} onChange={(e) => set("email_subject", e.target.value)} maxLength={160} /></Field>}
      </div>
      <p className="mt-3 text-xs text-gray-500">প্রতিটি মেসেজে তিনটি বাটন থাকবে: <b>নামাজ পড়েছি</b> · <b>নামাজ পড়িনি</b> · <b>কাজা আদায় করেছি</b>। ফোনের নোটিফিকেশনে প্রথম দুটি বাটন দেখায়; নোটিফিকেশনে চাপলে তিনটিসহ পপ-আপ খোলে।</p>
      <div className="mt-4 flex flex-wrap items-center gap-3">
        <Toggle label="চালু" checked={f.is_active} onChange={(v) => set("is_active", v)} />
        <Button onClick={save} disabled={busy}>সংরক্ষণ</Button>
        <Button variant="outline" onClick={onCancel}>বাতিল</Button>
      </div>
    </Card>
  );
}

function Schedules() {
  const { supabase } = useNamaz();
  const [rows, setRows] = useState([]);
  const [editing, setEditing] = useState(null);
  const load = useCallback(async () => {
    const { data, error } = await supabase.from("attendance_schedules").select("*").order("prayer").order("sort_order").order("created_at");
    if (error) toast.error(error.message);
    setRows(data || []);
  }, [supabase]);
  useEffect(() => { load(); }, [load]);
  if (editing) return <ScheduleForm value={editing} onCancel={() => setEditing(null)} onSaved={() => { setEditing(null); load(); }} />;
  const toggle = async (r, v) => { const { error } = await supabase.from("attendance_schedules").update({ is_active: v }).eq("id", r.id); if (error) toast.error(error.message); else load(); };
  const remove = async (r) => { if (!confirm("এই সময়সূচি মুছে ফেলবেন? অপেক্ষমাণ মেসেজও আর যাবে না।")) return; const { error } = await supabase.from("attendance_schedules").delete().eq("id", r.id); if (error) toast.error(error.message); else load(); };
  const test = async (r) => {
    const { data, error } = await supabase.rpc("admin_attendance_test", { _schedule: r.id });
    if (error) return toast.error(error.message);
    toast.success(`${bn(data?.queued || 0)}টি পরীক্ষামূলক হাজিরা মেসেজ আপনার কাছে যাচ্ছে (১ মিনিটের মধ্যে)। ফলাফল "ইঞ্জিন" পাতায় দেখুন।`, { duration: 7000 });
  };
  const active = rows.filter((r) => r.is_active).length;
  return (
    <Card>
      <SectionTitle right={<Button onClick={() => setEditing(blank())}>+ নতুন সময়সূচি</Button>}>হাজিরার সময়সূচি</SectionTitle>
      <p className="mb-3 text-sm text-gray-600 dark:text-slate-300">প্রতিটি লাইন একটি হাজিরা মেসেজ। দিনে যতবার চান ততগুলো লাইন যোগ করুন। এখন চালু: <b>{bn(active)}</b>টি।</p>
      {!active && <div className="mb-3"><Notice tone="gold">কোনো সময়সূচি চালু নেই, তাই এখন কোনো হাজিরা মেসেজ যাচ্ছে না। নিচের টগল চালু করুন।</Notice></div>}
      <ul className="divide-y divide-gray-100 dark:divide-slate-700">
        {rows.map((r) => (
          <li key={r.id} className="flex flex-wrap items-center gap-2 py-3 text-sm">
            <div className="min-w-0 flex-1">
              <p className="font-semibold">{describeSchedule(r, SECTION_BN[r.prayer])}</p>
              <p className="text-xs text-gray-500">{(r.channels || []).map((c) => (c === "push" ? "নোটিফিকেশন" : "জিমেইল")).join(" + ")} · {r.prayer === "jumuah" ? "শুধু শুক্রবার" : (r.weekdays || []).length === 7 ? "প্রতিদিন" : DAYS.filter(([, d]) => (r.weekdays || []).includes(d)).map(([l]) => l).join(", ")} · “{r.title}”</p>
            </div>
            {r.is_active && <Button variant="outline" className="!min-h-0 !px-2 !py-1 text-xs" onClick={() => test(r)} title="আসল ইঞ্জিন দিয়ে শুধু আপনাকে এখনই পাঠান">আমাকে পরীক্ষা পাঠান</Button>}
            <input type="checkbox" className="toggle toggle-primary toggle-sm" aria-label="চালু/বন্ধ" checked={r.is_active} onChange={(e) => toggle(r, e.target.checked)} />
            <Button variant="ghost" className="!min-h-0" onClick={() => setEditing({ ...r, fixed_time: r.fixed_time || "", email_subject: r.email_subject || "" })}>এডিট</Button>
            <Button variant="ghost" className="!min-h-0 text-red-600" onClick={() => remove(r)}>মুছুন</Button>
          </li>
        ))}
      </ul>
    </Card>
  );
}

const REPLY_INFO = {
  prayed: ["নামাজ পড়েছি বললে", "শুকরিয়া মেসেজ"],
  not_prayed: ["নামাজ পড়িনি বললে", "নসিহত মেসেজ"],
  qada: ["কাজা আদায় করেছি বললে", "নসিহত মেসেজ"],
};

function Replies() {
  const { supabase } = useNamaz();
  const [val, setVal] = useState(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    supabase.from("platform_settings").select("value").eq("key", "attendance_replies").maybeSingle().then(({ data }) => setVal(data?.value || {}));
  }, [supabase]);
  if (!val) return <Card>লোড হচ্ছে…</Card>;
  const set = (r, k, v) => setVal((x) => ({ ...x, [r]: { ...(x[r] || {}), [k]: v } }));
  const toggleCh = (r, c) => { const cur = new Set(val[r]?.channels || ["email", "push"]); cur.has(c) ? cur.delete(c) : cur.add(c); set(r, "channels", [...cur]); };
  const save = async () => {
    for (const r of REPLY_KEYS) if (!String(val[r]?.title || "").trim() || !String(val[r]?.body || "").trim()) return toast.error(`${REPLY_INFO[r][0]}: শিরোনাম ও মূল লেখা দিন`);
    setBusy(true);
    const { error } = await supabase.from("platform_settings").upsert({ key: "attendance_replies", value: val, is_public: false }, { onConflict: "key" });
    setBusy(false);
    if (error) toast.error(error.message); else toast.success("উত্তরের মেসেজ সংরক্ষণ হয়েছে");
  };
  return (
    <div className="space-y-4">
      <Notice tone="blue">ব্যবহারকারী হাজিরায় উত্তর দেওয়ামাত্র ইঞ্জিন এই মেসেজ তার জিমেইল ও ফোনে পাঠায় (এক মিনিটের মধ্যে)। একই উত্তর দুবার দিলে মেসেজ একবারই যায়। {VARS}</Notice>
      {REPLY_KEYS.map((r) => {
        const v = val[r] || {};
        const ch = v.channels || ["email", "push"];
        return (
          <Card key={r}>
            <SectionTitle right={<Toggle label="চালু" checked={v.enabled !== false} onChange={(x) => set(r, "enabled", x)} />}>
              <span className={`me-2 rounded-full px-2 py-0.5 text-sm ${ATT_BADGE[r]}`}>{r === "prayed" ? "জামাতে / একা পড়েছি" : attLabel(r)}</span>{REPLY_INFO[r][0]} → {REPLY_INFO[r][1]}
            </SectionTitle>
            <div className="mb-3 flex flex-wrap gap-4 text-sm">
              {[["email", "জিমেইল"], ["push", "ফোন নোটিফিকেশন"]].map(([c, label]) => (
                <label key={c} className="flex items-center gap-1.5"><input type="checkbox" className="checkbox checkbox-primary checkbox-sm" checked={ch.includes(c)} onChange={() => toggleCh(r, c)} />{label}</label>
              ))}
            </div>
            <div className="grid gap-3">
              <Field label="শিরোনাম"><input className={inputCls} value={v.title || ""} maxLength={160} onChange={(e) => set(r, "title", e.target.value)} /></Field>
              <Field label="মূল লেখা"><textarea className={inputCls} rows={3} value={v.body || ""} maxLength={2000} onChange={(e) => set(r, "body", e.target.value)} /></Field>
              <Field label="নসিহত / হাদিস (ঐচ্ছিক)"><textarea className={inputCls} rows={3} value={v.nasihat || ""} maxLength={2000} onChange={(e) => set(r, "nasihat", e.target.value)} /></Field>
              <Field label="জিমেইলের বিষয় (Subject)"><input className={inputCls} value={v.email_subject || ""} maxLength={160} onChange={(e) => set(r, "email_subject", e.target.value)} /></Field>
            </div>
          </Card>
        );
      })}
      <Button onClick={save} disabled={busy}>সব সংরক্ষণ করুন</Button>
    </div>
  );
}

function Report() {
  const { supabase } = useNamaz();
  const [from, setFrom] = useState(addDays(dhakaDate(), -6));
  const [to, setTo] = useState(dhakaDate());
  const [rows, setRows] = useState(null);
  const [q, setQ] = useState("");
  const load = useCallback(async () => {
    const { data, error } = await supabase.rpc("admin_attendance_report", { _from: from, _to: to });
    if (error) { toast.error(error.message); setRows([]); } else setRows(data || []);
  }, [supabase, from, to]);
  useEffect(() => { load(); }, [load]);
  const filtered = useMemo(() => (rows || []).filter((r) => !q || `${r.full_name || ""} ${r.email || ""}`.toLowerCase().includes(q.toLowerCase())), [rows, q]);
  const totals = useMemo(() => Object.fromEntries(ATT_ALL_RESPONSES.map((r) => [r, filtered.filter((x) => x.response === r).length])), [filtered]);
  // Older answers ("নামাজ পড়েছি", before জামাতে/একা) get their own column only when the range has some.
  const shown = useMemo(() => (totals.prayed ? ATT_ALL_RESPONSES : ATT_RESPONSES), [totals]);
  const perUser = useMemo(() => {
    const m = new Map();
    for (const r of filtered) {
      const k = r.user_id || `tg:${r.full_name}`; const cur = m.get(k) || { name: r.full_name || r.email || "—", email: r.email || (r.user_id ? "" : "Telegram"), jamaat: 0, alone: 0, prayed: 0, not_prayed: 0, qada: 0 };
      cur[r.response] = (cur[r.response] || 0) + 1; m.set(k, cur);
    }
    return [...m.values()].sort((a, b) => (b.jamaat + b.alone + b.prayed) - (a.jamaat + a.alone + a.prayed));
  }, [filtered]);
  const csv = () => {
    const lines = [["তারিখ", "ওয়াক্ত", "উত্তর", "মাধ্যম", "সময়", "নাম", "ইমেইল"], ...filtered.map((r) => [r.prayer_date, SECTION_BN[r.prayer], attLabel(r.response), r.source, new Date(r.responded_at).toLocaleString("bn-BD", { timeZone: TZ }), r.full_name || "", r.email || ""])];
    const blob = new Blob(["\ufeff" + lines.map((l) => l.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(",")).join("\n")], { type: "text/csv" });
    const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = `hajira-${from}-${to}.csv`; a.click();
  };
  return (
    <div className="space-y-4">
      <Card>
        <div className="flex flex-wrap items-end gap-3">
          <Field label="শুরু"><input type="date" className={inputCls} value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
          <Field label="শেষ"><input type="date" className={inputCls} value={to} onChange={(e) => setTo(e.target.value)} /></Field>
          <Field label="নাম/ইমেইল খুঁজুন"><input className={inputCls} value={q} onChange={(e) => setQ(e.target.value)} /></Field>
          <Button variant="outline" onClick={load}>রিফ্রেশ</Button>
          <Button variant="outline" onClick={csv} disabled={!filtered.length}>CSV ডাউনলোড</Button>
        </div>
        <div className="mt-4 grid grid-cols-2 gap-2 text-center sm:grid-cols-5">
          {shown.map((r) => <div key={r} className={`rounded-xl p-3 ${ATT_BADGE[r]}`}><p className="text-2xl font-bold">{bn(totals[r] || 0)}</p><p className="text-xs">{attLabel(r)}</p></div>)}
        </div>
      </Card>
      <Card>
        <SectionTitle>ব্যবহারকারী অনুযায়ী</SectionTitle>
        {!perUser.length ? <p className="text-sm text-gray-500">{rows === null ? "লোড হচ্ছে…" : "এই সময়ে কোনো হাজিরা নেই।"}</p> : (
          <div className="overflow-x-auto"><table className="w-full min-w-[480px] text-sm">
            <thead><tr className="text-gray-500"><th className="p-2 text-start">নাম</th>{shown.map((r) => <th key={r} className="p-2">{attLabel(r)}</th>)}</tr></thead>
            <tbody>{perUser.map((u) => <tr key={u.email || u.name} className="border-t border-gray-100 dark:border-slate-700"><td className="p-2">{u.name}<span className="block text-xs text-gray-500">{u.email}</span></td>{shown.map((r) => <td key={r} className="p-2 text-center">{bn(u[r] || 0)}</td>)}</tr>)}</tbody>
          </table></div>
        )}
      </Card>
      <Card>
        <SectionTitle>প্রতিটি উত্তর</SectionTitle>
        <div className="overflow-x-auto"><table className="w-full min-w-[640px] text-xs">
          <thead><tr className="text-gray-500"><th className="p-2 text-start">তারিখ</th><th className="p-2 text-start">ওয়াক্ত</th><th className="p-2 text-start">উত্তর</th><th className="p-2 text-start">কোথা থেকে</th><th className="p-2 text-start">সময়</th><th className="p-2 text-start">ব্যবহারকারী</th></tr></thead>
          <tbody>{filtered.slice(0, 500).map((r) => (
            <tr key={`${r.user_id}-${r.prayer_date}-${r.prayer}`} className="border-t border-gray-100 dark:border-slate-700">
              <td className="p-2">{r.prayer_date}</td><td className="p-2">{SECTION_BN[r.prayer]}</td>
              <td className="p-2"><span className={`rounded-full px-2 py-0.5 ${ATT_BADGE[r.response]}`}>{attLabel(r.response)}</span></td>
              <td className="p-2">{{ push: "নোটিফিকেশন", email: "জিমেইল", web: "পোর্টাল", popup: "পপ-আপ" }[r.source] || r.source}</td>
              <td className="p-2">{new Date(r.responded_at).toLocaleString("bn-BD", { timeZone: TZ, dateStyle: "short", timeStyle: "short" })}</td>
              <td className="p-2">{r.full_name || r.email}</td>
            </tr>))}
          </tbody>
        </table></div>
      </Card>
    </div>
  );
}

export default function AttendanceAdmin() {
  const tab = ({ isActive }) => `rounded-lg px-3 py-1.5 text-sm ${isActive ? "bg-primary text-white" : "border border-gray-300 text-gray-700 dark:border-slate-600 dark:text-slate-200"}`;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2">
        <NavLink to="/namaz/admin/attendance/schedules" className={tab}>সময়সূচি</NavLink>
        <NavLink to="/namaz/admin/attendance/replies" className={tab}>উত্তরের মেসেজ</NavLink>
        <NavLink to="/namaz/admin/attendance/report" className={tab}>রিপোর্ট</NavLink>
      </div>
      <Routes>
        <Route path="schedules" element={<Schedules />} />
        <Route path="replies" element={<Replies />} />
        <Route path="report" element={<Report />} />
        <Route path="*" element={<Navigate to="/namaz/admin/attendance/schedules" replace />} />
      </Routes>
    </div>
  );
}
