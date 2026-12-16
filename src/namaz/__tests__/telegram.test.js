import { describe, expect, it } from "vitest";
import fs from "node:fs";
import * as adhan from "adhan";
import { computeDay } from "../../../supabase/functions/_shared/prayerCore.js";
import {
  classifyTelegramError, districtsKeyboard, divisionsKeyboard, esc, linkPayload, parseCallback, parseCommand, parseLinkPayload, pickIslamic,
  pkceChallenge, planTelegramAnnouncementJobs, planTelegramJobsForAccount, randomToken, renderAnnouncement, renderPrayerMessage, renderSchedule,
  resolveLocation, settingsKeyboard, sha256Hex, telegramSkipReason, ISLAMIC_LIBRARY, MENU_BUTTONS, PREF_FIELDS,
} from "../../../supabase/functions/_shared/telegramCore.js";

const account = (o = {}) => ({ id: "acc-1", user_id: null, chat_id: 111, language: "bn", is_active: true, blocked_at: null, district: "Dhaka",
  ...Object.fromEntries(PREF_FIELDS.map((f) => [f, true])), hadith_enabled: false, ...o });
const loc = resolveLocation({ account: account() });
const dayFor = (date) => ({ times: computeDay(adhan, { latitude: loc.latitude, longitude: loc.longitude, date, settings: {}, timeZone: "Asia/Dhaka" }), jamaat: {} });

describe("telegram core", () => {
  it("district copy matches the website list", () => {
    const a = fs.readFileSync("src/namaz/data/bangladesh.js", "utf8");
    const b = fs.readFileSync("supabase/functions/_shared/bdDistricts.js", "utf8");
    expect(b.endsWith(a)).toBe(true);
  });

  it("parses commands, bot mentions and keyboard buttons", () => {
    expect(parseCommand("/start c_abc", "AlAhsanNamazBot")).toMatchObject({ cmd: "start", arg: "c_abc" });
    expect(parseCommand("/today@AlAhsanNamazBot", "alahsannamazbot")).toMatchObject({ cmd: "today" });
    expect(parseCommand("/today@OtherBot", "AlAhsanNamazBot")).toBeNull();
    expect(parseCommand(MENU_BUTTONS.bn[0][0])).toMatchObject({ cmd: "today" });
    expect(parseCommand(MENU_BUTTONS.en[1][0])).toMatchObject({ cmd: "settings" });
    expect(parseCommand("hello")).toBeNull();
    expect(parseCommand("/english")).toMatchObject({ cmd: "lang", raw: "english" });
  });

  it("connection tokens: only well-formed payloads are accepted", () => {
    const t = randomToken(24);
    expect(parseLinkPayload(linkPayload(t))).toBe(t);
    expect(linkPayload(t).length).toBeLessThanOrEqual(64);
    expect(parseLinkPayload("c_short")).toBeNull();
    expect(parseLinkPayload("AA-001001")).toBeNull();
  });

  it("sha256 and PKCE S256 match independent reference values", async () => {
    expect(await pkceChallenge("dBjftJeZ4CVP-mJ92K9qsqDLmTKo_8W2pGlSeLb2Mqw")).toBe("n8mjzflOOGKAhJeOSTbbDIK-uSQtVnINMKeAuqwjiSY");
    expect(await sha256Hex("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });

  it("callback data is validated and stays under 64 bytes", () => {
    expect(parseCallback("t:f")).toEqual({ action: "toggle", field: "fajr_enabled" });
    expect(parseCallback("t:z")).toBeNull();
    expect(parseCallback("dis:Dhaka")).toEqual({ action: "district", district: "Dhaka" });
    expect(parseCallback("dis:Atlantis")).toBeNull();
    expect(parseCallback("p:2026-12-16:fajr")).toEqual({ action: "prayed", date: "2026-12-16", prayer: "fajr" });
    expect(parseCallback("p:2026-12-16:sunrise")).toBeNull();
    const kbs = [settingsKeyboard(account(), "bn"), divisionsKeyboard("bn"), ...["1", "2", "3", "4", "5", "6", "7", "8"].map((d) => districtsKeyboard(d, "en"))];
    for (const kb of kbs) for (const row of kb.inline_keyboard) for (const b of row) {
      expect(new TextEncoder().encode(b.callback_data).length).toBeLessThanOrEqual(64);
      expect(parseCallback(b.callback_data)).not.toBeNull();
    }
    expect(divisionsKeyboard().inline_keyboard.flat().length).toBe(9);
  });

  it("prayer message is escaped, branded and uses the engine's time", () => {
    const { times } = dayFor("2026-12-16");
    const html = renderPrayerMessage({ prayer: "fajr", waqtAt: times.fajr, location: "ঢাকা <x>", lang: "bn" });
    expect(html).toContain("ফজরের নামাজের সময় হয়েছে");
    expect(html).toContain("AL AHSAN NAMAZ");
    expect(html).toContain("ঢাকা &lt;x&gt;");
    expect(html).not.toContain("<x>");
    const custom = renderPrayerMessage({ prayer: "isha", waqtAt: times.isha, lang: "bn", templates: { bn: { isha: "<b>এশা</b> {{time}}" } } });
    expect(custom).toContain("&lt;b&gt;এশা&lt;/b&gt;");
    expect(renderPrayerMessage({ prayer: "dhuhr", waqtAt: times.dhuhr, lang: "en", jamaatAt: times.asr })).toContain("Jamaat");
  });

  it("schedule shows all five prayers and sunrise", () => {
    const { times } = dayFor("2026-12-16");
    const html = renderSchedule({ times, date: "2026-12-16", lang: "bn", location: "ঢাকা", now: new Date("2026-12-16T00:00:00Z") });
    for (const w of ["ফজর", "সূর্যোদয়", "যোহর", "আসর", "মাগরিব", "এশা"]) expect(html).toContain(w);
    expect(html).toContain("পরবর্তী");
  });

  it("plans one row per prayer, idempotently, honouring preferences", () => {
    const now = new Date("2026-12-15T22:00:00Z"); // 04:00 Dhaka
    const rows = planTelegramJobsForAccount({ account: account(), location: loc, dayFor, now, lookaheadHours: 24 });
    const prayers = rows.filter((r) => r.kind === "telegram_prayer").map((r) => r.payload.prayer);
    expect(prayers).toEqual(expect.arrayContaining(["fajr", "dhuhr", "asr", "maghrib", "isha"]));
    expect(new Set(rows.map((r) => r.idempotency_key)).size).toBe(rows.length);
    expect(rows.every((r) => r.channel === "telegram" && r.payload.telegram_account_id === "acc-1")).toBe(true);
    const again = planTelegramJobsForAccount({ account: account(), location: loc, dayFor, now, lookaheadHours: 24 });
    expect(again.map((r) => r.idempotency_key)).toEqual(rows.map((r) => r.idempotency_key));
    const noFajr = planTelegramJobsForAccount({ account: account({ fajr_enabled: false }), location: loc, dayFor, now, lookaheadHours: 24 });
    expect(noFajr.some((r) => r.payload.prayer === "fajr")).toBe(false);
    expect(planTelegramJobsForAccount({ account: account({ is_active: false }), location: loc, dayFor, now })).toEqual([]);
    expect(planTelegramJobsForAccount({ account: account({ blocked_at: "x" }), location: loc, dayFor, now })).toEqual([]);
    expect(planTelegramJobsForAccount({ account: account(), settings: { enabled: false }, location: loc, dayFor, now })).toEqual([]);
    const adminOff = planTelegramJobsForAccount({ account: account(), settings: { prayers: { isha: false } }, location: loc, dayFor, now, lookaheadHours: 24 });
    expect(adminOff.some((r) => r.payload.prayer === "isha")).toBe(false);
  });

  it("skip rules at send time", () => {
    const job = { kind: "telegram_prayer", scheduled_at: new Date().toISOString(), payload: { prayer: "fajr" }, user_id: null };
    expect(telegramSkipReason(job, { account: account() })).toBeNull();
    expect(telegramSkipReason(job, { account: account({ fajr_enabled: false }) })).toMatch(/বন্ধ/);
    expect(telegramSkipReason(job, { account: account({ is_active: false }) })).toMatch(/বন্ধ/);
    expect(telegramSkipReason(job, { account: null })).toMatch(/পাওয়া/);
    expect(telegramSkipReason({ ...job, scheduled_at: new Date(Date.now() - 3600000).toISOString() }, { account: account() })).toBe("too late to be useful");
    expect(telegramSkipReason({ ...job, user_id: "u1" }, { account: account({ user_id: "u2" }) })).toMatch(/অন্য/);
    expect(telegramSkipReason({ ...job, user_id: "u1" }, { account: account({ user_id: "u1" }), prayed: true })).toMatch(/পড়া/);
    expect(telegramSkipReason({ kind: "telegram_test", scheduled_at: new Date().toISOString(), payload: {} }, { account: account({ is_active: false }), settings: { enabled: false } })).toBeNull();
  });

  it("Telegram errors: 429 waits, 403 stops the chat, 5xx retries", () => {
    expect(classifyTelegramError({ status: 429, retryAfter: 7 })).toMatchObject({ retry: true, defer: 7 });
    expect(classifyTelegramError({ status: 403, description: "Forbidden: bot was blocked by the user" })).toMatchObject({ permanent: true, gone: true });
    expect(classifyTelegramError({ status: 400, description: "Bad Request: chat not found" })).toMatchObject({ gone: true });
    expect(classifyTelegramError({ status: 400, description: "Bad Request: can't parse entities" })).toMatchObject({ permanent: true, gone: false });
    expect(classifyTelegramError({ status: 502 })).toMatchObject({ retry: true, permanent: false });
    expect(classifyTelegramError({ status: 0 })).toMatchObject({ retry: true });
  });

  it("announcements reach only chats that allow them, once", () => {
    const accounts = [account({ id: "a" }), account({ id: "b", announcements_enabled: false }), account({ id: "c", is_active: false }), account({ id: "d", system_enabled: false })];
    const rows = planTelegramAnnouncementJobs({ accounts, announcement: { id: "x1", title_bn: "শিরোনাম", body_bn: "লেখা" } });
    expect(rows.map((r) => r.payload.telegram_account_id)).toEqual(["a", "d"]);
    const sys = planTelegramAnnouncementJobs({ accounts, kind: "telegram_system", announcement: { id: "x2", body_bn: "জরুরি" } });
    expect(sys.map((r) => r.payload.telegram_account_id)).toEqual(["a", "b"]);
    expect(renderAnnouncement({ title: "<script>", body: "a & b" })).toContain("&lt;script&gt;");
  });

  it("Islamic library: every item has Arabic, both translations and a source; daily pick is stable", () => {
    for (const x of ISLAMIC_LIBRARY) for (const k of ["ar", "bn", "en", "ref_bn", "ref_en"]) expect(x[k]).toBeTruthy();
    expect(pickIslamic("2026-12-16", "dua")).toEqual(pickIslamic("2026-12-16", "dua"));
    expect(pickIslamic("2026-12-16", "dua").type).toBe("dua");
    expect(pickIslamic("2026-12-16", "hadith").type).not.toBe("dua");
    expect(esc('<a href="x">')).toBe("&lt;a href=&quot;x&quot;&gt;");
  });
});
