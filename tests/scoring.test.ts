import { describe, expect, it } from "vitest";
import { findRedFlags } from "@/lib/scoring/redflags";
import { scoreOpportunity, type ScoreInputs } from "@/lib/scoring/score";

const now = new Date("2026-12-14T12:00:00Z");
const base = (over: Partial<ScoreInputs> = {}): ScoreInputs => ({
  now,
  active: true,
  noticeType: "Combined Synopsis/Solicitation",
  setAsideCode: "SBA",
  responseDeadline: new Date("2027-01-15T19:00:00Z"),
  deliveryDeadline: new Date("2027-02-28T00:00:00Z"),
  netMarginPct: 0.2,
  netProfitCents: 150_000,
  totalCostCents: 600_000,
  lineItemCount: 2,
  destinationCount: 1,
  redFlags: [],
  requiresPiee: false,
  criticalGaps: [],
  profile: { samRegistered: true, smallBusiness: true, cageCode: "1ABC2", maxUpfrontCents: 1_000_000 },
  ...over,
});

describe("scoreOpportunity", () => {
  it("scores a clean small-business supply buy as high priority with category detail", () => {
    const s = scoreOpportunity(base());
    expect(s.priority).toBe("HIGH PRIORITY");
    expect(s.categories.map((c) => c.key)).toEqual(["profit", "feasibility", "competition", "availability", "deadline", "risk"]);
    expect(s.categories.reduce((a, c) => a + c.weight, 0)).toBeCloseTo(1);
    expect(s.gates).toEqual([]);
  });

  it("a mandatory gate overrides a high score", () => {
    const s = scoreOpportunity(base({ requiresPiee: true, profile: { samRegistered: true, smallBusiness: true, cageCode: null } }));
    expect(s.total).toBeGreaterThan(70);
    expect(s.priority).toBe("DO NOT PURSUE");
    expect(s.gates[0]).toMatch(/PIEE/);
  });

  it("blocks set-asides the business doesn't qualify for and sole-source awards", () => {
    expect(scoreOpportunity(base({ setAsideCode: "SDVOSBC" })).gates[0]).toMatch(/sdvosb/);
    expect(scoreOpportunity(base({ setAsideCode: "WOSBSS", profile: { samRegistered: true, smallBusiness: true, certifications: ["small", "wosb"] } })).gates.join()).toMatch(/sole-source/);
  });

  it("blocks passed deadlines, inactive notices and missing SAM registration", () => {
    expect(scoreOpportunity(base({ responseDeadline: new Date("2026-12-01T00:00:00Z") })).priority).toBe("DO NOT PURSUE");
    expect(scoreOpportunity(base({ active: false })).priority).toBe("DO NOT PURSUE");
    expect(scoreOpportunity(base({ profile: { samRegistered: false, smallBusiness: true } })).gates.join()).toMatch(/SAM.gov registration/);
    // Sources sought only needs a response, not an award-ready registration.
    expect(scoreOpportunity(base({ noticeType: "Sources Sought", profile: { samRegistered: false, smallBusiness: true } })).gates).toEqual([]);
  });

  it("labels unknown profit as an assumption rather than inventing it", () => {
    const s = scoreOpportunity(base({ netMarginPct: null, netProfitCents: null }));
    const p = s.categories.find((c) => c.key === "profit")!;
    expect(p.score).toBe(40);
    expect(p.basis[0].kind).toBe("assumption");
  });

  it("critical extraction gaps mean needs human review", () => {
    const s = scoreOpportunity(base({ criticalGaps: ["Line 1: Quantity not found."] }));
    expect(s.needsHumanReview).toBe(true);
  });

  it("short deadlines and cash limits lower the right categories", () => {
    const s = scoreOpportunity(base({ responseDeadline: new Date("2026-12-16T12:00:00Z"), totalCostCents: 5_000_000 }));
    expect(s.categories.find((c) => c.key === "deadline")!.score).toBe(10);
    expect(s.categories.find((c) => c.key === "feasibility")!.score).toBeLessThan(60);
  });
});

describe("findRedFlags", () => {
  it("quotes the matching text and marks blocking flags", () => {
    const hits = findRedFlags([
      { document: "RFQ.pdf", page: 4, text: "This item is on the AbilityOne Procurement List." },
      { document: "RFQ.pdf", page: 5, text: "Contractor shall maintain a cold storage warehouse and refrigerated trucks." },
    ]);
    expect(hits.find((h) => h.id === "abilityone")).toMatchObject({ blocking: true, page: 4 });
    expect(hits.find((h) => h.id === "cold_chain")!.quote).toMatch(/refrigerated/);
    expect(hits.find((h) => h.id === "warehouse")).toBeTruthy();
  });
  it("blocking flags force do not pursue", () => {
    const hits = findRedFlags([{ document: "RFQ.pdf", page: 1, text: "Brokers are not acceptable." }]);
    expect(scoreOpportunity(base({ redFlags: hits })).priority).toBe("DO NOT PURSUE");
  });
});
