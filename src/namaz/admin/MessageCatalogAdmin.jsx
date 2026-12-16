/* eslint-disable react/prop-types */
// Super admin → "সব বার্তা": every message the engine sends, in one list.
// Brain texts (ধাপ, হাজিরা প্রশ্ন, শেষ ডাক, ছুটে গেলে, দৈনিক নসিহত) and the admin's own
// messages live in `message_catalog`; the website and Telegram read the same rows,
// so a change here goes to both. Other texts (স্বাগত, সময়সূচি, দোয়া/হাদিস, হাজিরার
// উত্তর) are listed with a link to the page that edits them.
import { useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import toast from "react-hot-toast";
import { FiEdit2, FiPlus, FiTrash2 } from "react-icons/fi";
import { useNamaz } from "../context/NamazContext";
import { Button, Card, Field, Notice, SectionTitle, Toggle, inputCls } from "../components/ui";
import { CATALOG_ANCHORS, PLACEHOLDERS } from "../../../supabase/functions/_shared/brainCore.js";
import { bnNum } from "./labels";
import { ANCHOR_BN, KIND_BN, blank, describeTiming, validateCatalogRow } from "./messageCatalog";

const PR = [["", "সব ওয়াক্ত"], ["fajr", "ফজর"], ["dhuhr", "যোহর"], ["asr", "আসর"], ["maghrib", "মাগরিব"], ["isha", "এশা"]];
const PR_BN = Object.fromEntries(PR);
function Editor({ row, onClose, onSaved }) {
  const { supabase } = useNamaz();
  const [f, setF] = useState({ ...blank, ...row, prayer: row.prayer || "" });
  const [busy, setBusy] = useState(false);
  const set = (k, v) => setF((x) => ({ ...x, [k]: v }));
  const timed = f.kind === "custom" || f.kind === "nasihat";
  const save = async () => {
    const errs = validateCatalogRow(f);
    if (errs.length) return toast.error(errs.join(" · "));
    const rec = {
      kind: f.kind, stage: f.kind === "custom" ? null : f.stage, prayer: f.prayer || null, label: f.label?.trim() || null,
      title_bn: f.title_bn.trim(), body_bn: f.body_bn.trim(), title_en: f.title_en?.trim() || null, body_en: f.body_en?.trim() || null,
      anchor: f.anchor, offset_minutes: Number(f.offset_minutes) || 0, fixed_time: f.anchor === "fixed" ? f.fixed_time : null,
      repeat_count: Number(f.repeat_count) || 1, repeat_interval_minutes: Number(f.repeat_interval_minutes) || 10,
      is_active: f.is_active !== false, updated_at: new Date().toISOString(),
    };
    setBusy(true);
    const q = f.id ? supabase.from("message_catalog").update(rec).eq("id", f.id) : supabase.from("message_catalog").insert({ ...rec, sort: 500 });
    const { error } = await q;
    setBusy(false);
    if (error) return toast.error(error.message);
    toast.success("সংরক্ষণ হয়েছে — ওয়েব ও Telegram দুই জায়গাতেই পরের সময়সূচি থেকে এই লেখা যাবে");
    onSaved();
  };
  return (
    <Card className="border-2 border-primary/40">
      <SectionTitle>{f.id ? "বার্তা সম্পাদনা" : "নতুন বার্তা"} · {KIND_BN[f.kind]}</SectionTitle>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="নাম (শুধু অ্যাডমিন দেখবেন)"><input className={inputCls} value={f.label || ""} maxLength={80} onChange={(e) => set("label", e.target.value)} /></Field>
        <Field label="কোন ওয়াক্ত">
          <select className={inputCls} value={f.prayer} onChange={(e) => set("prayer", e.target.value)} disabled={f.kind === "nasihat" || (timed && f.anchor === "fixed")}>
            {PR.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select>
        </Field>
        <Field label="শিরোনাম (বাংলা)"><input className={inputCls} value={f.title_bn} maxLength={200} onChange={(e) => set("title_bn", e.target.value)} /></Field>
        <Field label="Title (English, ঐচ্ছিক)"><input className={inputCls} value={f.title_en || ""} maxLength={200} onChange={(e) => set("title_en", e.target.value)} /></Field>
        {f.kind !== "nasihat" && <>
          <Field label="লেখা (বাংলা)"><textarea rows={4} className={inputCls} value={f.body_bn} maxLength={1500} onChange={(e) => set("body_bn", e.target.value)} /></Field>
          <Field label="Text (English, ঐচ্ছিক)"><textarea rows={4} className={inputCls} value={f.body_en || ""} maxLength={1500} onChange={(e) => set("body_en", e.target.value)} /></Field>
        </>}
      </div>
      {f.kind === "nasihat" && <Notice tone="blue">নসিহতের লেখা আসে “মূল মস্তিষ্ক → লাইব্রেরি” থেকে — শুধু যেসব আয়াত/হাদিসের সূত্র লেখা আছে। কোনো লেখা স্বয়ংক্রিয়ভাবে বানানো হয় না।</Notice>}
      {timed && (
        <div className="mt-3 grid gap-3 sm:grid-cols-4">
          <Field label="কখন">
            <select className={inputCls} value={f.anchor} onChange={(e) => set("anchor", e.target.value)} disabled={f.kind === "nasihat"}>
              {CATALOG_ANCHORS.map((a) => <option key={a} value={a}>{ANCHOR_BN[a]}</option>)}
            </select>
          </Field>
          {f.anchor === "fixed"
            ? <Field label="সময় (বাংলাদেশ)"><input type="time" className={inputCls} value={f.fixed_time || ""} onChange={(e) => set("fixed_time", e.target.value)} /></Field>
            : <Field label="মিনিট (− আগে, + পরে)"><input type="number" className={inputCls} value={f.offset_minutes} min={-240} max={600} onChange={(e) => set("offset_minutes", e.target.value)} /></Field>}
          <Field label={f.kind === "nasihat" ? "দিনে কতটি" : "কতবার"}><input type="number" className={inputCls} value={f.repeat_count} min={1} max={12} onChange={(e) => set("repeat_count", e.target.value)} /></Field>
          <Field label="কত মিনিট পরপর"><input type="number" className={inputCls} value={f.repeat_interval_minutes} min={1} max={240} onChange={(e) => set("repeat_interval_minutes", e.target.value)} /></Field>
        </div>
      )}
      <p className="mt-2 text-xs text-gray-500">ব্যবহারযোগ্য চিহ্ন: {PLACEHOLDERS.bn.map(([k, d]) => `${k} = ${d}`).join(" · ")}</p>
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <Toggle label="চালু" checked={f.is_active !== false} onChange={(v) => set("is_active", v)} />
        <Button onClick={save} disabled={busy}>সংরক্ষণ</Button>
        <Button variant="outline" onClick={onClose}>বাতিল</Button>
      </div>
    </Card>
  );
}

export default function MessageCatalogAdmin() {
  const { supabase } = useNamaz();
  const [rows, setRows] = useState(null);
  const [edit, setEdit] = useState(null);
  const [sourced, setSourced] = useState(null);
  const load = useCallback(async () => {
    const [{ data, error }, { count }] = await Promise.all([
      supabase.from("message_catalog").select("*").order("sort").order("created_at"),
      supabase.from("brain_messages").select("id", { count: "exact", head: true }).eq("is_active", true).not("source", "is", null),
    ]);
    if (error) { toast.error(error.message); setRows([]); } else setRows(data || []);
    setSourced(count ?? null);
  }, [supabase]);
  useEffect(() => { load(); }, [load]);
  const toggle = async (r) => {
    const { error } = await supabase.from("message_catalog").update({ is_active: !r.is_active, updated_at: new Date().toISOString() }).eq("id", r.id);
    if (error) return toast.error(error.message);
    setRows((xs) => xs.map((x) => (x.id === r.id ? { ...x, is_active: !r.is_active } : x)));
  };
  const remove = async (r) => {
    const warn = r.is_system ? "এটি ইঞ্জিনের নিজস্ব বার্তা। মুছে ফেললে এই ধাপ আর যাবে না (ওয়েব ও Telegram)। মুছবেন?" : "এই বার্তাটি মুছবেন?";
    if (!window.confirm(warn)) return;
    const { error } = await supabase.from("message_catalog").delete().eq("id", r.id);
    if (error) return toast.error(error.message);
    toast.success("মুছে ফেলা হয়েছে"); load();
  };
  const groups = useMemo(() => {
    const g = { system: [], custom: [] };
    for (const r of rows || []) (r.kind === "custom" ? g.custom : g.system).push(r);
    return g;
  }, [rows]);
  const nas = (rows || []).find((r) => r.kind === "nasihat");

  const Row = ({ r }) => (
    <li className="flex flex-wrap items-start gap-3 border-t border-gray-100 py-3 first:border-0 dark:border-slate-700">
      <div className="min-w-0 flex-1">
        <p className="font-medium">{r.label || KIND_BN[r.kind]} {r.prayer && <span className="ms-1 rounded-full bg-blue-100 px-2 py-0.5 text-xs text-blue-800">{PR_BN[r.prayer]}</span>}
          {!r.is_active && <span className="ms-1 rounded-full bg-slate-100 px-2 py-0.5 text-xs text-slate-700">বন্ধ</span>}</p>
        <p className="text-sm text-gray-700 dark:text-slate-300">{r.title_bn}</p>
        {r.body_bn && <p className="line-clamp-2 text-xs text-gray-500">{r.body_bn}</p>}
        <p className="mt-1 text-xs text-blue-700 dark:text-blue-300">{describeTiming(r)}</p>
      </div>
      <div className="flex items-center gap-2">
        <Toggle label="" checked={r.is_active !== false} onChange={() => toggle(r)} />
        <Button variant="outline" onClick={() => setEdit(r)} aria-label="সম্পাদনা"><FiEdit2 aria-hidden /></Button>
        <Button variant="outline" onClick={() => remove(r)} aria-label="মুছুন"><FiTrash2 aria-hidden /></Button>
      </div>
    </li>
  );

  return (
    <div className="space-y-4">
      <Notice tone="blue">এই তালিকার প্রতিটি বার্তা ওয়েব (ইনবক্স ও ফোন নোটিফিকেশন) আর Telegram-এ একই সময়ে, একই লেখায় যায়। সময় বাংলাদেশ (Asia/Dhaka)। সার্ভার প্রতি ১০ মিনিটে সময়সূচি বানায় আর প্রতি ১০ সেকেন্ডে পাঠায় — কারও ফোন বা ব্রাউজার খোলা থাকার দরকার নেই। একই বার্তা দুবার যায় না।</Notice>
      {edit && <Editor row={edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); load(); }} />}
      <Card>
        <SectionTitle right={<Button onClick={() => setEdit({ ...blank })}><FiPlus aria-hidden /> নতুন বার্তা</Button>}>নামাজের বার্তা (মূল মস্তিষ্ক)</SectionTitle>
        {rows === null ? <p className="text-sm text-gray-500">লোড হচ্ছে…</p> : !rows.length
          ? <Notice tone="gold">তালিকা এখনো তৈরি হয়নি। ডাটাবেসে নতুন migration (20261216000200) চালু করুন; ততক্ষণ ইঞ্জিন নিজের লেখাই পাঠাবে।</Notice>
          : <ul>{groups.system.map((r) => <Row key={r.id} r={r} />)}</ul>}
      </Card>
      {nas && (
        <Card>
          <SectionTitle>দৈনিক নসিহত</SectionTitle>
          <p className="text-sm">{describeTiming(nas)} · লাইব্রেরিতে সূত্রসহ চালু লেখা: <strong>{sourced == null ? "—" : bnNum(sourced)}</strong>
            {sourced != null && sourced < (nas.repeat_count || 10) && <span className="text-red-600"> — দিনে {bnNum(nas.repeat_count || 10)}টির জন্য আরও সূত্রসহ লেখা যোগ করুন (একই দিনে একটি লেখা দুবার যায় না)।</span>}</p>
          <Link className="text-sm text-primary hover:underline" to="/namaz/admin/brain">লাইব্রেরিতে আয়াত/হাদিস যোগ করুন →</Link>
        </Card>
      )}
      <Card>
        <SectionTitle>অ্যাডমিনের নিজের বার্তা</SectionTitle>
        {!groups.custom.length ? <p className="text-sm text-gray-500">এখনো কোনো নিজের বার্তা নেই। “নতুন বার্তা” চাপুন।</p> : <ul>{groups.custom.map((r) => <Row key={r.id} r={r} />)}</ul>}
      </Card>
      <Card>
        <SectionTitle>অন্য বার্তাগুলো</SectionTitle>
        <ul className="space-y-2 text-sm">
          <li>স্বাগত বার্তা, সকালের সময়সূচি, দৈনিক দোয়া/হাদিস, নামাজের সময়ের বার্তা (Telegram) — <Link className="text-primary hover:underline" to="/namaz/admin/telegram">Telegram বট → সেটিংস</Link></li>
          <li>হাজিরার প্রশ্ন (সময়, কতবার) ও উত্তরের শুকরিয়া/নসিহত — <Link className="text-primary hover:underline" to="/namaz/admin/attendance">হাজিরা</Link></li>
          <li>কোন ওয়াক্তে কতটি ধাপ, কখন — <Link className="text-primary hover:underline" to="/namaz/admin/brain">মূল মস্তিষ্ক → ধাপ</Link></li>
        </ul>
      </Card>
    </div>
  );
}
