import { describe, expect, it } from "vitest";
import * as adhan from "adhan";
import { catalogText, planBrainJobsForUser, renderBrainMessage, sourcedNasihat } from "../../../supabase/functions/_shared/brainCore.js";
import { mirrorToTelegram, renderMirrored, telegramSkipReason, ATT_CODE } from "../../../supabase/functions/_shared/telegramCore.js";
import { ATT_RESPONSES, replyKeyOf, trackerFor } from "../../../supabase/functions/_shared/attendanceCore.js";
import { describeTiming, validateCatalogRow } from "../admin/messageCatalog.js";

const TZ = "Asia/Dhaka";
const at = (hhmm, date = "2026-12-04") => new Date(`${date}T${hhmm}:00+06:00`);
const loc = { latitude: 23.8103, longitude: 90.4125, timezone: TZ, city: "Dhaka" };
const user = { id: "u1" };
const mosque = { id: "m", name: "বায়তুল মোকাররম", jamaat_times: { fajr: "05:30", dhuhr: "13:30", asr: "16:15", maghrib: "+5", isha: "19:30" } };
const account = { id: "t1", user_id: "u1", is_active: true, blocked_at: null, fajr_enabled: true, dhuhr_enabled: true, asr_enabled: true, maghrib_enabled: true, isha_enabled: true, language: "bn" };
const lib = Array.from({ length: 12 }, (_, i) => ({ id: `n${i}`, kind: "hadith", stage: "any", is_active: true, body_bn: `হাদিস ${i}`, source: `সহিহ বুখারি ${i}` }));
const plan = (extra = {}) => planBrainJobsForUser(adhan, { user, prefs: {}, brain: {}, channels: ["in_app", "push", "email"], location: loc, mosque, now: at("00:05"), lookaheadHours: 24, library: lib, ...extra });

describe("web ⇄ Telegram: the same messages, the same count, the same time", () => {
  it("every web message gets exactly one Telegram copy, at the same second, with a stable key", () => {
    const web = plan();
    const tg = mirrorToTelegram(web, account, {});
    const distinct = new Set(web.map((r) => r.idempotency_key.split(":").slice(2).join(":")));
    expect(tg).toHaveLength(distinct.size);
    const byKey = new Map(web.map((r) => [r.idempotency_key.split(":").slice(2).join(":"), r]));
    for (const t of tg) {
      const rest = t.idempotency_key.split(":").slice(2).join(":");
      expect(t.channel).toBe("telegram");
      expect(t.scheduled_at).toBe(byKey.get(rest).scheduled_at);
      expect(t.payload.telegram_account_id).toBe("t1");
    }
    // Per prayer, the Telegram count equals the web count (Dhuhr: 15 steps etc.).
    for (const p of ["fajr", "dhuhr", "asr", "maghrib", "isha"]) {
      const w = new Set(web.filter((r) => r.payload.prayer === p).map((r) => r.idempotency_key.split(":").slice(2).join(":"))).size;
      expect(tg.filter((r) => r.payload.prayer === p)).toHaveLength(w);
    }
    expect(tg.filter((r) => r.payload.prayer === "dhuhr" && r.kind === "brain_step")).toHaveLength(15);
    // Planning again gives the same keys: the queue never sends twice.
    expect(mirrorToTelegram(plan(), account, {}).map((r) => r.idempotency_key)).toEqual(tg.map((r) => r.idempotency_key));
  });
  it("a prayer switched off (by the user in the bot or by the admin) is not copied", () => {
    const web = plan();
    expect(mirrorToTelegram(web, { ...account, asr_enabled: false }, {}).some((r) => r.payload.prayer === "asr")).toBe(false);
    expect(mirrorToTelegram(web, account, { prayers: { isha: false } }).some((r) => r.payload.prayer === "isha")).toBe(false);
    expect(mirrorToTelegram(web, { ...account, is_active: false }, {})).toEqual([]);
    expect(mirrorToTelegram(web, account, { enabled: false })).toEqual([]);
  });
  it("the Telegram text is the web title and body, with the four answer buttons on the question", () => {
    const web = plan();
    const ask = web.find((r) => r.kind === "brain_ask");
    const { title, body } = renderBrainMessage({ ...ask.payload, kind: ask.kind }, null, []);
    const m = renderMirrored({ title, body, kind: "brain_ask", date: ask.payload.date, prayer: ask.payload.prayer, lang: "bn" });
    expect(m.text).toContain(title);
    const buttons = m.reply_markup.inline_keyboard.flat();
    expect(buttons).toHaveLength(4);
    expect(buttons.map((b) => ATT_CODE[b.callback_data.split(":").at(-1)])).toEqual(ATT_RESPONSES);
  });
  it("a Telegram copy stops like the web one once the prayer is marked or answered", () => {
    const job = { kind: "brain_step", scheduled_at: new Date().toISOString(), user_id: "u1", payload: { prayer: "dhuhr", date: "2026-12-04" } };
    expect(telegramSkipReason(job, { account, prayed: true })).toMatch(/পড়া হয়েছে/);
    expect(telegramSkipReason({ ...job, kind: "brain_ask" }, { account, attended: true })).toMatch(/হাজিরা/);
    expect(telegramSkipReason(job, { account })).toBeNull();
  });
});

describe("admin message list", () => {
  it("an edited text replaces the built-in one, with {ওয়াক্ত} {সময়} {মিনিট} filled in", () => {
    const catalog = [{ id: "c1", kind: "stage", stage: "prepare", is_system: true, is_active: true, title_bn: "{ওয়াক্ত} — {মিনিট} মিনিট", body_bn: "জামাত {সময়}-এ, {মসজিদ}" }];
    const web = plan({ catalog });
    const r = web.find((x) => x.kind === "brain_step" && x.payload.stage === "prepare" && x.payload.prayer === "dhuhr");
    const m = renderBrainMessage({ ...r.payload, kind: r.kind }, null, catalog);
    expect(m.title).toMatch(/^যোহর|^জুমা/);
    expect(m.title).toMatch(/\d|[০-৯]/);
    expect(m.body).toContain("বায়তুল মোকাররম");
    expect(m.title + m.body).not.toMatch(/\{/);
  });
  it("a stage turned off or deleted is not sent; other stages keep going", () => {
    expect(catalogText([{ kind: "stage", stage: "adhan", is_active: false, is_system: true }], "adhan", "dhuhr")).toEqual({ off: true });
    expect(catalogText([{ kind: "stage", stage: "remind", is_system: true, is_active: true }], "adhan", "dhuhr")).toEqual({ off: true });
    expect(catalogText([], "adhan", "dhuhr")).toBeNull();
  });
  it("own messages: time, prayer and count are the admin's", () => {
    const own = { id: "x1", kind: "custom", prayer: "asr", anchor: "jamaat", offset_minutes: -20, repeat_count: 3, repeat_interval_minutes: 5, is_active: true, title_bn: "আসর আসছে", body_bn: "{ওয়াক্ত} {সময়}" };
    const rows = plan({ catalog: [own] }).filter((r) => r.kind === "brain_custom");
    const asr = rows.filter((r) => r.payload.date === "2026-12-04");
    expect(asr).toHaveLength(3);
    expect(asr.map((r) => new Date(r.scheduled_at).getTime())).toEqual([at("15:55"), at("16:00"), at("16:05")].map((d) => d.getTime()));
    expect(plan({ catalog: [{ ...own, is_active: false }] }).some((r) => r.kind === "brain_custom")).toBe(false);
  });
  it("form checks and the timing line", () => {
    expect(validateCatalogRow({ kind: "custom", body_bn: "", anchor: "fixed", fixed_time: "25:00", repeat_count: 0, repeat_interval_minutes: 10 }).length).toBeGreaterThanOrEqual(3);
    expect(describeTiming({ kind: "custom", anchor: "jamaat", offset_minutes: -10, repeat_count: 2, repeat_interval_minutes: 5 })).toContain("আগে");
  });
});

describe("daily nasihat", () => {
  it("at least 10 a day, only sourced texts, never twice in a day", () => {
    const rows = plan().filter((r) => r.kind === "brain_nasihat" && r.channel !== "email");
    const day = rows.filter((r) => r.payload.date === "2026-12-04");
    const keys = new Set(day.map((r) => r.idempotency_key.split(":").slice(2).join(":")));
    expect(keys.size).toBe(10);
    const ids = new Set(day.map((r) => r.payload.content_id));
    expect(ids.size).toBe(10);
    for (const id of ids) expect(lib.find((x) => x.id === id).source).toBeTruthy();
  });
  it("texts without a source are never used", () => {
    expect(sourcedNasihat([{ id: "a", body_bn: "লেখা", source: "" }, { id: "b", body_bn: "লেখা", source: "সহিহ মুসলিম ১" }]).map((x) => x.id)).toEqual(["b"]);
    expect(plan({ library: lib.map((x) => ({ ...x, source: null })) }).some((r) => r.kind === "brain_nasihat")).toBe(false);
  });
});

describe("four attendance answers", () => {
  it("জামাতে / একা share the prayed reply; tracker gets jamaat / on time", () => {
    expect(ATT_RESPONSES).toEqual(["jamaat", "alone", "not_prayed", "qada"]);
    expect(replyKeyOf("jamaat")).toBe("prayed");
    expect(replyKeyOf("alone")).toBe("prayed");
    expect(trackerFor("jamaat")).toBe("jamaat");
    expect(trackerFor("alone")).toBe("on_time");
    expect(trackerFor("not_prayed")).toBe("missed");
    expect(trackerFor("qada")).toBe("qada");
  });
});
