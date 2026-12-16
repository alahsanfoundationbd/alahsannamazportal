import { describe, expect, it } from "vitest";
import * as adhan from "adhan";
import {
  ATT_ACTION_TO_RESPONSE, attendanceOpenUrl, attendancePushActions, normalizeReplies, planAttendanceJobsForUser, renderAttendanceMessage,
  renderAttendanceReply, scheduleOffsets, schedulesForDay, trackerFor, validateSchedule,
} from "../../../supabase/functions/_shared/attendanceCore.js";
import { RULE_TOKEN_ACTIONS, makeRuleToken, verifyRuleToken } from "../../../supabase/functions/_shared/ruleCore.js";
import { skipReason } from "../../../supabase/functions/_shared/notifyCore.js";
import { computeDay } from "../../../supabase/functions/_shared/prayerCore.js";
import { describeSchedule, validateScheduleForm } from "../lib/attendance";

const TZ = "Asia/Dhaka";
const DHAKA = { latitude: 23.8103, longitude: 90.4125, timezone: TZ, label: "ঢাকা" };
const user = { id: "u1" };
const prefs = { language: "bn" };
const base = { id: "s1", version: 3, prayer: "dhuhr", timing: "jamaat", offset_minutes: 20, repeat_count: 1, repeat_interval_minutes: 15, weekdays: [0, 1, 2, 3, 4, 5, 6], channels: ["push", "email"], title: "হাজিরা: {{prayer}}", body: "{{prayer}} জামাত {{time}}-এ হয়েছে", is_active: true };
const mosque = { id: "m1", name: "বায়তুল আমান", is_active: true, jamaat_times: { fajr: "05:30", dhuhr: "13:30", asr: "16:15", maghrib: "+5", isha: "20:00", jumuah: "13:15" } };
const clock = (iso) => new Intl.DateTimeFormat("en-GB", { timeZone: TZ, hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(iso));

describe("attendance schedules", () => {
  it("validates in Bangla", () => {
    expect(validateSchedule(base)).toEqual([]);
    expect(validateSchedule({ ...base, timing: "fixed", fixed_time: "25:00" }).join()).toMatch(/নির্দিষ্ট সময়/);
    expect(validateSchedule({ ...base, channels: [] }).join()).toMatch(/অন্তত একটি/);
    expect(validateScheduleForm({ ...base, repeat_count: 0 }).join()).toMatch(/কতবার/);
  });
  it("repeats at the interval", () => {
    expect(scheduleOffsets({ ...base, offset_minutes: -15, repeat_count: 3, repeat_interval_minutes: 5 })).toEqual([-15, -10, -5]);
    expect(scheduleOffsets({ ...base, timing: "fixed", fixed_time: "10:00", repeat_count: 2, repeat_interval_minutes: 60 })).toEqual([0, 60]);
  });
  it("Jumu'ah replaces Dhuhr on Fridays only", () => {
    const list = [base, { ...base, id: "j", prayer: "jumuah" }];
    expect(schedulesForDay(list, 5).map((s) => s.prayer)).toEqual(["jumuah"]);
    expect(schedulesForDay(list, 4).map((s) => s.prayer)).toEqual(["dhuhr"]);
    expect(schedulesForDay([{ ...base, is_active: false }], 4)).toEqual([]);
    expect(schedulesForDay([{ ...base, weekdays: [1] }], 2)).toEqual([]);
  });
  it("describes timing in plain Bangla", () => {
    expect(describeSchedule({ ...base, offset_minutes: -15 }, "যোহর")).toMatch(/জামাতের ১৫ মিনিট আগে/);
    expect(describeSchedule({ ...base, timing: "fixed", fixed_time: "14:30" }, "যোহর")).toMatch(/14:30/);
  });
});

describe("attendance job planning", () => {
  const now = new Date("2026-12-03T05:00:00Z"); // Thursday 11:00 Dhaka
  it("plans at the mosque jamaat + offset for each channel", () => {
    const rows = planAttendanceJobsForUser(adhan, { user, prefs, schedules: [base], channels: ["push", "email"], location: DHAKA, mosque, now, lookaheadHours: 6 });
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => clock(r.scheduled_at))).toEqual(["13:50", "13:50"]);
    expect(rows[0].payload).toMatchObject({ schedule_id: "s1", version: 3, prayer: "dhuhr", date: "2026-12-03", location: "বায়তুল আমান" });
    expect(new Set(rows.map((r) => r.idempotency_key)).size).toBe(2);
  });
  it("15 / 5 minutes before and at the jamaat", () => {
    const list = [-15, -5, 0].map((o, i) => ({ ...base, id: `s${i}`, offset_minutes: o, channels: ["push"] }));
    const rows = planAttendanceJobsForUser(adhan, { user, prefs, schedules: list, channels: ["push"], location: DHAKA, mosque, now });
    expect(rows.map((r) => clock(r.scheduled_at)).sort()).toEqual(["13:15", "13:25", "13:30"]);
  });
  it("fixed clock time any time of day", () => {
    const rows = planAttendanceJobsForUser(adhan, { user, prefs, schedules: [{ ...base, timing: "fixed", fixed_time: "15:05", channels: ["email"] }], channels: ["email", "push"], location: DHAKA, now });
    expect(rows.map((r) => clock(r.scheduled_at))).toEqual(["15:05"]);
  });
  it("no mosque → falls back to the waqt start", () => {
    const rows = planAttendanceJobsForUser(adhan, { user, prefs, schedules: [{ ...base, offset_minutes: 0, channels: ["push"] }], channels: ["push"], location: DHAKA, now });
    const dhuhr = computeDay(adhan, { latitude: DHAKA.latitude, longitude: DHAKA.longitude, date: "2026-12-03", timeZone: TZ }).dhuhr;
    expect(rows[0].scheduled_at).toBe(dhuhr.toISOString());
  });
  it("only the channels the user has", () => {
    const rows = planAttendanceJobsForUser(adhan, { user, prefs, schedules: [base], channels: ["email"], location: DHAKA, mosque, now });
    expect(rows.map((r) => r.channel)).toEqual(["email"]);
  });
});

describe("attendance messages", () => {
  const payload = { prayer: "dhuhr", date: "2026-12-03", prayer_time: "2026-12-03T07:30:00Z", timezone: TZ, language: "bn" };
  it("email has the four answers as links", () => {
    const urls = { jamaat: "https://x/j", alone: "https://x/a", not_prayed: "https://x/n", qada: "https://x/q" };
    const m = renderAttendanceMessage(base, payload, { actionUrls: urls });
    expect(m.title).toBe("হাজিরা: যোহর");
    expect(m.buttons.map((b) => b.label)).toEqual(["জামাতে পড়েছি", "একা পড়েছি", "এখনো পড়িনি", "কাযা আদায় করেছি"]);
    expect(m.html).toContain("https://x/q");
  });
  it("push shows two buttons and opens the four-answer pop-up", () => {
    const a = attendancePushActions({ jamaat: { s: 1 }, alone: { s: 2 }, not_prayed: { s: 3 }, qada: { s: 4 } });
    expect(a.actions.map((x) => x.action)).toEqual(["att_jamaat", "att_alone"]);
    expect(attendanceOpenUrl(payload)).toBe("/namaz?attend=dhuhr&d=2026-12-03");
  });
  it("replies: thanks for prayed, nasihat for missed and qada, admin text wins", () => {
    expect(renderAttendanceReply({}, { ...payload, response: "prayed" }).title).toMatch(/আলহামদুলিল্লাহ/);
    expect(renderAttendanceReply({}, { ...payload, response: "not_prayed" }).subject).toMatch(/নসিহত/);
    expect(renderAttendanceReply({ qada: { title: "কাস্টম {{prayer}}", body: "b" } }, { ...payload, response: "qada" }).title).toBe("কাস্টম যোহর");
    expect(normalizeReplies({}).prayed.channels).toEqual(["email", "push"]);
  });
  it("tracker mapping keeps a jamaat mark", () => {
    expect(trackerFor("prayed", "jamaat")).toBe("jamaat");
    expect(trackerFor("prayed", null)).toBe("on_time");
    expect(trackerFor("not_prayed")).toBe("missed");
    expect(trackerFor("qada")).toBe("qada");
  });
});

describe("attendance answers and delivery gate", () => {
  it("signed answer tokens verify and map to responses", async () => {
    for (const a of ["att_prayed", "att_not_prayed", "att_qada"]) expect(RULE_TOKEN_ACTIONS).toContain(a);
    const t = await makeRuleToken({ userId: "u1", date: "2026-12-03", prayer: "dhuhr", action: "att_qada", ruleId: "s1", expiresAt: new Date(Date.now() + 3600000) }, "secret");
    expect(await verifyRuleToken(t, "secret")).toBe(true);
    expect(await verifyRuleToken({ ...t, a: "att_prayed" }, "secret")).toBe(false);
    expect(ATT_ACTION_TO_RESPONSE[t.a]).toBe("qada");
  });
  const job = { kind: "attendance", channel: "push", payload: { version: 3, prayer: "dhuhr", date: "2026-12-03" }, scheduled_at: new Date().toISOString() };
  const ctx = { prefs: { push_enabled: true, push_consent_at: "x", email_enabled: true, email_consent_at: "x" }, profile: { is_active: true }, emailVerified: true, now: new Date() };
  it("stops when answered, switched off or edited", () => {
    expect(skipReason(job, { ...ctx, schedule: { is_active: true, version: 3 } })).toBeNull();
    expect(skipReason(job, { ...ctx, schedule: { is_active: true, version: 3 }, attended: true })).toMatch(/হাজিরা দিয়েছেন/);
    expect(skipReason(job, { ...ctx, schedule: { is_active: false, version: 3 } })).toMatch(/বন্ধ/);
    expect(skipReason(job, { ...ctx, schedule: { is_active: true, version: 4 } })).toMatch(/বদলানো/);
    expect(skipReason(job, { ...ctx, schedule: null })).toMatch(/মুছে/);
    expect(skipReason({ ...job, payload: { ...job.payload, test: true } }, { ...ctx, schedule: { is_active: true, version: 3 }, attended: true })).toBeNull();
  });
});
