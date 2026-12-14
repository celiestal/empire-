import { describe, expect, it } from "vitest";
import { formatInZone, reconcile, resolveDeadline } from "@/lib/deadlines/parse";
import { alertSlots, backSchedule, dueAlerts, isUrgent, supplierOrderDeadline } from "@/lib/deadlines/schedule";

describe("resolveDeadline", () => {
  it("reads Eastern time in winter", () => {
    const r = resolveDeadline({ date: "2027-01-15", time: "14:00", timezoneText: "EST" });
    expect(r.utc).toBe("2027-01-15T19:00:00.000Z");
    expect(r.zone).toBe("America/New_York");
    expect(r.problems).toEqual([]);
  });

  it("reads 'Central Time' across daylight saving", () => {
    expect(resolveDeadline({ date: "2027-07-01", time: "10:00", timezoneText: "Central Time" }).utc).toBe("2027-07-01T15:00:00.000Z");
    expect(resolveDeadline({ date: "2027-12-01", time: "10:00", timezoneText: "CT" }).utc).toBe("2027-12-01T16:00:00.000Z");
  });

  it("flags EST written in summer and uses the earlier reading", () => {
    const r = resolveDeadline({ date: "2027-07-01", time: "14:00", timezoneText: "EST" });
    // Local EDT 14:00 = 18:00Z; strict EST 14:00 = 19:00Z. Earlier wins.
    expect(r.utc).toBe("2027-07-01T18:00:00.000Z");
    expect(r.problems[0]).toMatch(/daylight/);
  });

  it("flags PDT written in winter and uses the earlier reading", () => {
    const r = resolveDeadline({ date: "2027-01-10", time: "12:00", timezoneText: "PDT" });
    // Strict PDT (UTC-7) 12:00 = 19:00Z; local PST 12:00 = 20:00Z.
    expect(r.utc).toBe("2027-01-10T19:00:00.000Z");
    expect(r.problems.length).toBe(1);
  });

  it("handles local time with a split-zone state", () => {
    const r = resolveDeadline({ date: "2027-02-01", time: "16:00", timezoneText: "local time", stateCode: "TX" });
    expect(r.zone).toBe("America/Chicago");
    expect(r.problems[0]).toMatch(/more than one timezone/);
  });

  it("never invents a time: missing time means start of day, flagged", () => {
    const r = resolveDeadline({ date: "2027-02-01", time: null, timezoneText: "ET" });
    expect(r.utc).toBe("2027-02-01T05:00:00.000Z");
    expect(r.problems[0]).toMatch(/No time/);
  });

  it("missing or unknown zone assumes Eastern and says so", () => {
    const r = resolveDeadline({ date: "2027-02-01", time: "12:00", timezoneText: null });
    expect(r.utc).toBe("2027-02-01T17:00:00.000Z");
    expect(r.problems.join(" ")).toMatch(/No timezone stated.*Eastern/);
    expect(resolveDeadline({ date: "2027-02-01", time: "12:00", timezoneText: "Zulu-ish" }).problems[0]).toMatch(/Unrecognized/);
  });

  it("handles Guam, Hawaii and UTC", () => {
    expect(resolveDeadline({ date: "2027-03-01", time: "09:00", timezoneText: "ChST" }).utc).toBe("2027-02-28T23:00:00.000Z");
    expect(resolveDeadline({ date: "2027-03-01", time: "09:00", timezoneText: "HST" }).utc).toBe("2027-03-01T19:00:00.000Z");
    expect(resolveDeadline({ date: "2027-03-01", time: "09:00", timezoneText: "UTC" }).utc).toBe("2027-03-01T09:00:00.000Z");
  });

  it("rejects an unreadable date", () => {
    expect(resolveDeadline({ date: "Jan 5", time: "10:00", timezoneText: "ET" }).utc).toBeNull();
  });

  it("formats in the solicitation's zone", () => {
    expect(formatInZone("2027-01-15T19:00:00.000Z", "America/New_York")).toBe("Fri Jan 15, 2027 2:00 PM EST");
  });
});

describe("reconcile", () => {
  it("agrees within a minute", () => {
    expect(reconcile("2027-01-15T19:00:00.000Z", "2027-01-15T19:00:30.000Z")).toEqual({ utc: "2027-01-15T19:00:00.000Z", conflict: null });
  });
  it("keeps the earlier and reports a conflict", () => {
    const r = reconcile("2027-01-15T19:00:00.000Z", "2027-01-14T19:00:00.000Z");
    expect(r.utc).toBe("2027-01-14T19:00:00.000Z");
    expect(r.conflict).toMatch(/SAM.gov says/);
  });
});

describe("alerts", () => {
  const due = new Date("2027-01-15T19:00:00Z");
  it("creates the default 14d/7d/72h/24h/6h slots", () => {
    expect(alertSlots(due).map((s) => s.offsetHours)).toEqual([336, 168, 72, 24, 6]);
    expect(alertSlots(due)[4].fireAt.toISOString()).toBe("2027-01-15T13:00:00.000Z");
  });
  it("fires only the closest overdue alert, once", () => {
    const now = new Date("2027-01-14T20:00:00Z"); // 23h before
    const slots = alertSlots(due);
    expect(dueAlerts(slots, due, now, new Set()).map((s) => s.offsetHours)).toEqual([24]);
    expect(dueAlerts(slots, due, now, new Set([24]))).toEqual([]);
    expect(dueAlerts(slots, due, new Date("2027-01-16T00:00:00Z"), new Set())).toEqual([]);
  });
  it("flags deadlines under 14 days as urgent", () => {
    expect(isUrgent(due, new Date("2027-01-02T00:00:00Z"))).toBe(true);
    expect(isUrgent(due, new Date("2026-12-20T00:00:00Z"))).toBe(false);
    expect(isUrgent(due, new Date("2027-01-16T00:00:00Z"))).toBe(false);
  });
});

describe("internal back-scheduling", () => {
  const bid = new Date("2027-01-15T19:00:00Z");
  it("schedules steps before the bid deadline", () => {
    const s = backSchedule(bid, new Date("2026-12-01T00:00:00Z"));
    expect(s.find((x) => x.kind === "submit_target")!.due.toISOString()).toBe("2027-01-15T07:00:00.000Z");
    expect(s.every((x) => x.due < bid && x.problems.length === 0)).toBe(true);
  });
  it("compresses steps when time is short, keeping order", () => {
    const now = new Date("2027-01-12T19:00:00Z"); // 72h left
    const s = backSchedule(bid, now);
    const times = s.map((x) => x.due.getTime());
    expect([...times].sort((a, b) => a - b)).toEqual(times);
    expect(s.every((x) => x.due >= now && x.due < bid)).toBe(true);
    expect(s[0].problems[0]).toMatch(/Compressed/);
  });
  it("supplier order deadline states its assumptions", () => {
    const r = supplierOrderDeadline(new Date("2027-01-29T00:00:00Z"), {});
    expect(r.due.toISOString()).toBe("2027-01-11T00:00:00.000Z");
    expect(r.assumptions.length).toBe(2);
    expect(supplierOrderDeadline(new Date("2027-01-29T00:00:00Z"), { leadDays: 2, transitDays: 3, bufferDays: 1 }).assumptions).toEqual([]);
  });
});
