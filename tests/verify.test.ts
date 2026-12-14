import { describe, expect, it } from "vitest";
import { Extraction } from "@/lib/extraction/schema";
import { checkQuote, verifyExtraction } from "@/lib/extraction/verify";
import { DOCS, extractionFixture } from "./fixtures/extraction";

describe("checkQuote", () => {
  it("finds quotes despite whitespace and case differences", () => {
    expect(checkQuote(DOCS, { document: "Solicitation W911S2-27-Q-0001.pdf", page: 2, quote: "quantity:  1,200 cs" })).toEqual({ ok: true, page: 2, moved: false });
  });
  it("corrects a wrong page number", () => {
    expect(checkQuote(DOCS, { document: "Solicitation W911S2-27-Q-0001.pdf", page: 1, quote: "Quantity: 300 EA" })).toEqual({ ok: true, page: 2, moved: true });
  });
  it("rejects invented quotes and unknown documents", () => {
    expect(checkQuote(DOCS, { document: "Solicitation W911S2-27-Q-0001.pdf", page: 2, quote: "Quantity: 5,000 CS" }).ok).toBe(false);
    expect(checkQuote(DOCS, { document: "Attachment 9.pdf", page: 1, quote: "Quantity" }).ok).toBe(false);
  });
});

describe("verifyExtraction", () => {
  it("passes a clean extraction and fixes page numbers in place", () => {
    const x = Extraction.parse(extractionFixture());
    const issues = verifyExtraction(x, DOCS);
    expect(issues.filter((i) => i.severity === "critical")).toEqual([]);
    expect(x.line_items[1].name!.source!.page).toBe(2); // was cited as page 1
    expect(x.line_items[0].quantity!.verified).toBe(true);
    expect(x.destinations[0].address_verbatim!.verified).toBe(true);
  });

  it("flags a fabricated quantity as critical", () => {
    const raw = extractionFixture();
    raw.line_items[0].quantity = { value: 5000, source: { document: DOCS[0].name, page: 2, quote: "Quantity: 5,000 CS" } };
    const x = Extraction.parse(raw);
    const issues = verifyExtraction(x, DOCS);
    expect(issues.some((i) => i.severity === "critical" && /Line 0001 quantity/.test(i.where))).toBe(true);
    expect(x.line_items[0].quantity!.verified).toBe(false);
  });

  it("flags a missing quantity and a reformatted address", () => {
    const raw = extractionFixture();
    raw.line_items[1].quantity = null;
    raw.destinations[0].address_verbatim = {
      value: "Building 10720, SSA, 10720 Mt. Belvedere Boulevard, Fort Drum NY",
      source: { document: DOCS[0].name, page: 3, quote: "Bldg 10720, Supply Support Activity" },
    };
    const issues = verifyExtraction(Extraction.parse(raw), DOCS);
    expect(issues.some((i) => /Quantity not found/.test(i.issue))).toBe(true);
    expect(issues.some((i) => /not verbatim/.test(i.issue) && i.severity === "critical")).toBe(true);
  });

  it("treats values without a source as unverified", () => {
    const raw = extractionFixture();
    raw.line_items[0].brand = { value: "Georgia-Pacific", source: null };
    const x = Extraction.parse(raw);
    const issues = verifyExtraction(x, DOCS);
    expect(x.line_items[0].brand!.verified).toBe(false);
    expect(issues.some((i) => /no source/.test(i.issue))).toBe(true);
  });

  it("scanned documents produce warnings, not false passes", () => {
    const raw = extractionFixture();
    const issues = verifyExtraction(Extraction.parse(raw), [{ ...DOCS[0], scanned: true }]);
    expect(issues.length).toBeGreaterThan(0);
    expect(issues.every((i) => i.severity === "warning" || /Quantity not found|verbatim/.test(i.issue) === false)).toBe(true);
  });
});
