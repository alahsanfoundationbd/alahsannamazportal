// Super admin → ঘোষণা: date/time, channels, text; draft, edit, cancel, send
// now, and the per-channel sending history. Two ways to send: the engine
// sends at the chosen time by itself, or the admin keeps it ready and presses
// "এখনই পাঠান". The same announcement never reaches a person twice on a
// channel (the queue keys on announcement + person + channel).
import { useCallback, useEffect, useState } from "react";
import toast from "react-hot-toast";
import { useNamaz } from "../context/NamazContext";
import { Button, Card, Field, Notice, SectionTitle, inputCls } from "../components/ui";
import { CHANNEL_SHORT, STATUS_BN } from "./labels";
import { annState, modeColumns, modeOf } from "./adminHelpers";
import { bn, callAdmin, dhakaTime, fromDhakaInput, toDhakaInput } from "./NotifyAdmin";
import { FiSend, FiX } from "react-icons/fi";

const CHANNELS = ["in_app", "push", "email", "telegram"];
const blank = () => ({ id: null, title_bn: "", body_bn: "", link: "", starts_at: "", ends_at: "", channels: ["in_app", "push", "email"], mode: "auto" });

export default function AnnouncementsAdmin() {
  const { supabase, user } = useNamaz();
  const [rows, setRows] = useState([]);
  const [hist, setHist] = useState({});
  const [f, setF] = useState(blank());
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(null);
  const load = useCallback(async () => {
    const [{ data, error }, { data: h }] = await Promise.all([
      supabase.from("announcements").select("*").order("starts_at", { ascending: false }).limit(100),
      supabase.rpc("admin_announcement_history", { _limit: 100 }),
    ]);
    if (error) toast.error(error.message); else setRows(data || []);
    const m = {};
    for (const r of h || []) { (m[r.announcement_id] ||= {}); (m[r.announcement_id][r.channel] ||= {}); m[r.announcement_id][r.channel][r.status] = Number(r.n); }
    setHist(m);
  }, [supabase]);
  useEffect(() => { load(); }, [load]);
  const toggleCh = (c) => setF((x) => ({ ...x, channels: x.channels.includes(c) ? x.channels.filter((y) => y !== c) : [...x.channels, c] }));

  const submit = async (e) => {
    e.preventDefault();
    if (!f.channels.length) return toast.error("অন্তত একটি মাধ্যম বাছাই করুন");
    setBusy(true);
    const row = {
      title_bn: f.title_bn.trim(), body_bn: f.body_bn.trim(), link: f.link.trim() || null, channels: f.channels,
      starts_at: fromDhakaInput(f.starts_at) || new Date().toISOString(), ends_at: fromDhakaInput(f.ends_at),
      ...modeColumns(f.mode),
    };
    const { error } = f.id ? await supabase.from("announcements").update(row).eq("id", f.id) : await supabase.from("announcements").insert({ ...row, created_by: user?.id });
    setBusy(false);
    if (error) return toast.error(error.message);
    toast.success(f.mode === "draft" ? "খসড়া সংরক্ষণ হয়েছে" : f.mode === "manual" ? "সংরক্ষণ হয়েছে; তালিকা থেকে “এখনই পাঠান” চাপলে যাবে"
      : new Date(row.starts_at) > new Date() ? `নির্ধারিত: ${dhakaTime(row.starts_at)}-এ ইঞ্জিন নিজে পাঠাবে` : "এক মিনিটের মধ্যে পাঠানো হবে");
    setF(blank()); load();
  };
  const sendNow = async (a) => {
    if (!window.confirm(`"${a.title_bn}" এখনই ${(a.channels || []).map((c) => CHANNEL_SHORT[c]).join(" + ")}-এ পাঠাবেন?`)) return;
    try { const out = await callAdmin(supabase, { action: "send_announcement_now", id: a.id }); toast.success(`${bn(out.queued)}টি মেসেজ পাঠানোর জন্য রাখা হয়েছে`); load(); }
    catch (e) { toast.error(e.message); }
  };
  const cancel = async (a) => {
    if (!window.confirm(`"${a.title_bn}" বাতিল করবেন? অপেক্ষমাণ মেসেজও যাবে না।`)) return;
    try { await callAdmin(supabase, { action: "cancel_announcement", id: a.id }); toast.success("ঘোষণা বাতিল হয়েছে"); load(); }
    catch (e) { toast.error(e.message); }
  };
  const remove = async (a) => {
    if (!window.confirm("ঘোষণাটি পুরোপুরি মুছে ফেলবেন? পাঠানোর ইতিহাস লগে থেকে যাবে।")) return;
    const { error } = await supabase.from("announcements").delete().eq("id", a.id);
    if (error) toast.error(error.message); else load();
  };
  const edit = (a) => { setF({ id: a.id, title_bn: a.title_bn, body_bn: a.body_bn, link: a.link || "", starts_at: toDhakaInput(a.starts_at), ends_at: toDhakaInput(a.ends_at), channels: a.channels || [...CHANNELS], mode: modeOf(a) }); window.scrollTo({ top: 0, behavior: "smooth" }); };

  return (
    <>
      <Card>
        <SectionTitle>{f.id ? "ঘোষণা এডিট" : "নতুন ঘোষণা"}</SectionTitle>
        <form onSubmit={submit} className="grid gap-3 sm:grid-cols-2">
          <Field label="শিরোনাম"><input required className={inputCls} maxLength={160} value={f.title_bn} onChange={(e) => setF({ ...f, title_bn: e.target.value })} /></Field>
          <Field label="লিংক (ঐচ্ছিক)"><input className={inputCls} placeholder="/namaz বা https://…" value={f.link} onChange={(e) => setF({ ...f, link: e.target.value })} /></Field>
          <div className="sm:col-span-2"><Field label="লেখা"><textarea required rows={4} className={inputCls} value={f.body_bn} onChange={(e) => setF({ ...f, body_bn: e.target.value })} /></Field></div>
          <Field label="পাঠানোর তারিখ-সময় (ঢাকা)" hint="খালি রাখলে এখনই"><input type="datetime-local" className={inputCls} value={f.starts_at} onChange={(e) => setF({ ...f, starts_at: e.target.value })} /></Field>
          <Field label="পোর্টালে দেখানো শেষ (ঐচ্ছিক)"><input type="datetime-local" className={inputCls} value={f.ends_at} onChange={(e) => setF({ ...f, ends_at: e.target.value })} /></Field>
          <Field label="মাধ্যম">
            <div className="flex flex-wrap gap-4 pt-2 text-sm">
              {CHANNELS.map((c) => <label key={c} className="flex items-center gap-2"><input type="checkbox" className="checkbox checkbox-sm" checked={f.channels.includes(c)} onChange={() => toggleCh(c)} />{CHANNEL_SHORT[c]}</label>)}
            </div>
          </Field>
          <Field label="কীভাবে পাঠানো হবে">
            <div className="space-y-1 pt-1 text-sm">
              <label className="flex items-center gap-2"><input type="radio" name="mode" className="radio radio-sm" checked={f.mode === "auto"} onChange={() => setF({ ...f, mode: "auto" })} />ইঞ্জিন নির্ধারিত সময়ে নিজে পাঠাবে</label>
              <label className="flex items-center gap-2"><input type="radio" name="mode" className="radio radio-sm" checked={f.mode === "manual"} onChange={() => setF({ ...f, mode: "manual" })} />পোর্টালে দেখাবে, আমি হাতে “এখনই পাঠান” চাপব</label>
              <label className="flex items-center gap-2"><input type="radio" name="mode" className="radio radio-sm" checked={f.mode === "draft"} onChange={() => setF({ ...f, mode: "draft" })} />খসড়া (কোথাও দেখাবে না)</label>
            </div>
          </Field>
          <div className="flex gap-2 sm:col-span-2">
            <Button type="submit" disabled={busy}>{busy ? "…" : f.id ? "আপডেট" : "সংরক্ষণ"}</Button>
            {f.id && <Button variant="ghost" onClick={() => setF(blank())}>বাতিল</Button>}
          </div>
        </form>
        <p className="mt-2 text-xs text-gray-500">যারা ঘোষণা পেতে সম্মতি দিয়েছেন শুধু তারা পাবেন। জিমেইলের দৈনিক সীমা পূর্ণ হলে বাকি ঘোষণা-ইমেইল পরদিন যায়।</p>
      </Card>

      <Card>
        <SectionTitle>ঘোষণার তালিকা ও পাঠানোর ইতিহাস</SectionTitle>
        {!rows.length && <Notice tone="blue">এখনো কোনো ঘোষণা নেই।</Notice>}
        <ul className="divide-y divide-gray-100 text-sm dark:divide-slate-700">
          {rows.map((a) => {
            const [label, tone] = annState(a);
            const waiting = !a.notified_at && !a.cancelled_at;
            const h = hist[a.id] || {};
            return (
              <li key={a.id} className="py-3">
                <div className="flex flex-wrap items-center gap-2">
                  <div className="w-full min-w-0 sm:w-auto sm:flex-1">
                    <p className="font-medium">{a.title_bn} <span className={`ms-1 text-xs ${tone}`}>● {label}</span></p>
                    <p className="text-xs text-gray-500">{dhakaTime(a.starts_at)} · {(a.channels || []).map((c) => CHANNEL_SHORT[c]).join(" + ")}{a.notified_at ? ` · পাঠানো ${dhakaTime(a.notified_at)}` : ""}</p>
                  </div>
                  {waiting && <Button variant="outline" className="!min-h-0 !py-1 text-xs" onClick={() => edit(a)}>এডিট</Button>}
                  {waiting && <Button variant="outline" className="!min-h-0 !py-1 text-xs" onClick={() => sendNow(a)}><FiSend aria-hidden /> এখনই পাঠান</Button>}
                  {waiting && <Button variant="ghost" className="!min-h-0 !py-1 text-xs text-blue-700" onClick={() => cancel(a)}>বাতিল</Button>}
                  {Object.keys(h).length > 0 && <Button variant="ghost" className="!min-h-0 !py-1 text-xs" onClick={() => setOpen(open === a.id ? null : a.id)}>ইতিহাস</Button>}
                  <Button variant="ghost" className="!min-h-0 !py-1 text-xs text-red-600" aria-label="মুছুন" onClick={() => remove(a)}><FiX aria-hidden /></Button>
                </div>
                {open === a.id && (
                  <div className="mt-2 grid gap-2 sm:grid-cols-3">
                    {Object.entries(h).map(([ch, st]) => (
                      <div key={ch} className="rounded-lg bg-gray-50 p-2 text-xs dark:bg-slate-900">
                        <p className="font-semibold">{CHANNEL_SHORT[ch] || ch}</p>
                        {Object.entries(st).map(([s, n]) => <p key={s}>{STATUS_BN[s] || s}: {bn(n)}</p>)}
                      </div>
                    ))}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      </Card>
    </>
  );
}
