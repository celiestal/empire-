import { describe, expect, it } from "vitest";
import { buildSearchQuery, SamBudgetExhausted, searchAll, withApiKey, type CallRecord } from "@/lib/sam/client";
import { contentHash, diff, normalize, parseSamDeadline } from "@/lib/sam/normalize";
import { categorize } from "@/lib/sam/relevance";
import type { SamRawOpportunity } from "@/lib/sam/types";
import { rawNotice } from "./fixtures/notice";

describe("normalize", () => {
  it("maps SAM fields and keeps the raw deadline", () => {
    const n = normalize(rawNotice());
    expect(n.noticeId).toBe("abc123");
    expect(n.solicitationNumber).toBe("W911S2-27-Q-0001");
    expect(n.department).toBe("DEPT OF DEFENSE");
    expect(n.responseDeadlineRaw).toBe("2027-01-15T14:00:00-05:00");
    expect(n.responseDeadlineUtc).toBe("2027-01-15T19:00:00.000Z");
    expect(n.active).toBe(true);
    expect(n.resourceLinks).toEqual(["https://sam.gov/api/prod/opps/v3/opportunities/resources/files/1/download", "https://sam.gov/api/prod/opps/v3/opportunities/resources/files/2/download"]);
  });

  it("refuses to invent a time or zone for the deadline", () => {
    expect(parseSamDeadline("2027-01-15")).toBeNull();
    expect(parseSamDeadline("2027-01-15T14:00:00")).toBeNull();
    expect(parseSamDeadline(null)).toBeNull();
    expect(parseSamDeadline("2027-07-01T10:30:00-07:00")).toBe("2027-07-01T17:30:00.000Z");
  });

  it("hash ignores link order but catches real changes", () => {
    const a = normalize(rawNotice());
    const b = normalize({ ...rawNotice(), resourceLinks: [...rawNotice().resourceLinks!].reverse() });
    expect(contentHash(a)).toBe(contentHash(b));
    const c = normalize({ ...rawNotice(), responseDeadLine: "2027-01-20T14:00:00-05:00" });
    expect(contentHash(c)).not.toBe(contentHash(a));
  });

  it("flags deadline and attachment changes as critical", () => {
    const a = normalize(rawNotice());
    const b = normalize({
      ...rawNotice(),
      responseDeadLine: "2027-01-20T14:00:00-05:00",
      resourceLinks: [...rawNotice().resourceLinks!, "https://sam.gov/x/3/download"],
      pointOfContact: [],
    });
    const ch = diff(a, b);
    const fields = ch.map((c) => c.field);
    expect(fields).toContain("responseDeadlineRaw");
    expect(fields).toContain("resourceLinks");
    expect(ch.find((c) => c.field === "responseDeadlineUtc")!.critical).toBe(true);
    expect(ch.find((c) => c.field === "pointsOfContact")!.critical).toBe(false);
  });
});

describe("relevance", () => {
  it("categorizes product PSCs and rejects service codes", () => {
    expect(categorize({ psc: "8540", naics: "424130", title: "Toilet paper" })).toMatchObject({ relevant: true, category: "Paper towels, toilet paper and tissues" });
    expect(categorize({ psc: "7930", naics: null, title: "Cleaning compounds" }).category).toBe("Cleaning and janitorial supplies");
    expect(categorize({ psc: "S201", naics: "561720", title: "Janitorial services" }).relevant).toBe(false);
    const food = categorize({ psc: "8905", naics: null, title: "Frozen meat" });
    expect(food.cautions[0]).toMatch(/Perishable/);
    expect(categorize({ psc: null, naics: null, title: "Purchase of copy paper" })).toMatchObject({ relevant: true });
    expect(categorize({ psc: null, naics: "541512", title: "IT consulting" }).relevant).toBe(false);
  });
});

describe("SAM client", () => {
  const page = (ids: string[], total: number) => ({ totalRecords: total, limit: 2, offset: 0, opportunitiesData: ids.map((noticeId) => ({ noticeId }) as SamRawOpportunity) });
  const mkDeps = (responses: (() => Response)[], budget = 10) => {
    const calls: string[] = [];
    const records: CallRecord[] = [];
    let left = budget;
    return {
      calls,
      records,
      deps: {
        apiKey: "SECRET",
        fetchImpl: (async (url: string) => {
          calls.push(url);
          const next = responses.shift();
          if (!next) throw new Error("no more responses");
          return next();
        }) as unknown as typeof fetch,
        reserveCall: async () => left-- > 0,
        recordCall: async (c: CallRecord) => {
          records.push(c);
        },
        sleep: async () => {},
      },
    };
  };
  const json = (b: unknown, status = 200) => () => new Response(JSON.stringify(b), { status });
  const params = { postedFrom: new Date("2026-12-01"), postedTo: new Date("2026-12-14"), ptype: ["o", "k"], limit: 2 };

  it("builds the documented query and enforces the 1-year range", () => {
    expect(buildSearchQuery(params, 0)).toEqual({ postedFrom: "12/01/2026", postedTo: "12/14/2026", limit: "2", offset: "0", ptype: "o,k" });
    expect(() => buildSearchQuery({ ...params, postedFrom: new Date("2025-01-01") }, 0)).toThrow(/1-year/);
  });

  it("pages with page-index offsets and never records the key", async () => {
    const { deps, calls, records } = mkDeps([json(page(["a", "b"], 3)), json(page(["c"], 3))]);
    const out = await searchAll(deps, params);
    expect(out.map((o) => o.noticeId)).toEqual(["a", "b", "c"]);
    expect(calls[1]).toContain("offset=1");
    expect(JSON.stringify(records)).not.toContain("SECRET");
  });

  it("switches to record offsets when page 2 repeats page 1", async () => {
    const { deps, calls } = mkDeps([json(page(["a", "b"], 4)), json(page(["b", "c"], 4)), json(page(["d"], 4))]);
    const out = await searchAll(deps, params);
    expect(out.map((o) => o.noticeId).sort()).toEqual(["a", "b", "c", "d"]);
    expect(calls[2]).toContain("offset=3");
  });

  it("retries server errors, then succeeds", async () => {
    const { deps } = mkDeps([json({ error: "busy" }, 503), json(page(["a"], 1))]);
    expect((await searchAll(deps, params)).length).toBe(1);
  });

  it("does not retry a 400 and surfaces the message", async () => {
    const { deps, calls } = mkDeps([json({ error: "Invalid Date Entered" }, 400)]);
    await expect(searchAll(deps, params)).rejects.toThrow(/400/);
    expect(calls.length).toBe(1);
  });

  it("stops when the daily budget is used up", async () => {
    const { deps } = mkDeps([json(page(["a", "b"], 10))], 1);
    await expect(searchAll(deps, params)).rejects.toBeInstanceOf(SamBudgetExhausted);
  });

  it("adds the API key only to sam.gov links", () => {
    expect(withApiKey("https://sam.gov/api/prod/opps/v3/x/download", "K")).toContain("api_key=K");
    expect(withApiKey("https://api.sam.gov/prod/opportunities/v1/noticedesc?noticeid=1", "K")).toContain("api_key=K");
    expect(withApiKey("https://example.com/file.pdf", "K")).not.toContain("api_key");
  });
});
