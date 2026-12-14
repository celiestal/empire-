import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";
import { Extraction } from "@/lib/extraction/schema";
import { ZERO_COSTS } from "@/lib/calc/profit";
import { EXECUTION_STEPS, SHEET_NAMES, buildWorkbook, workbookBuffer } from "@/lib/spreadsheet/generate";
import type { SheetData } from "@/lib/spreadsheet/types";
import { extractionFixture } from "./fixtures/extraction";

function data(lineCount: number, revenueCents: number | null = 2_500_000): SheetData {
  const x = Extraction.parse(extractionFixture());
  const template = x.line_items[0];
  const items = Array.from({ length: lineCount }, (_, i) => ({
    ...structuredClone(template),
    line_no: { value: String(i + 1).padStart(4, "0"), source: null },
  }));
  return {
    generatedAt: new Date("2026-12-14T12:00:00Z"),
    opportunity: {
      solicitationNumber: "W911S2-27-Q-0001",
      noticeId: "abc123",
      title: "Janitorial supplies",
      agency: "DEPT OF DEFENSE",
      office: "MICC Fort Drum",
      noticeType: "Combined Synopsis/Solicitation",
      setAside: "Total Small Business",
      naics: "424130",
      psc: "8540",
      estimatedValue: null,
      responseDeadline: "Fri Jan 15, 2027 2:00 PM EST",
      deliveryDeadline: "unknown",
      deliveryLocation: "Fort Drum, NY",
      status: "reviewing",
      samUrl: "https://sam.gov/opp/abc123/view",
      contacts: "Test Officer",
      submission: "Email",
    },
    score: null,
    needsHumanReview: true,
    reviewReasons: ["test"],
    lineItems: items,
    destinations: x.destinations,
    requirements: [{ category: "far_clause", text: "Buy American", classification: "mandatory", clause: "52.225-1", status: "Open", source: "Solicitation p.4", professionalReview: false }],
    quotes: [
      { lineNo: "0001", product: "Paper towels", supplier: "Supplier A", email: null, phone: null, website: null, productCents: 1_100_000, shippingCents: 120_000, leadDays: 7, moq: null, terms: "Net 30", expiresOn: null, status: "received", source: "manual", selected: true },
      { lineNo: "0001", product: "Paper towels", supplier: "Supplier B", email: null, phone: null, website: null, productCents: 1_250_000, shippingCents: 50_000, leadDays: 5, moq: null, terms: null, expiresOn: null, status: "received", source: "manual", selected: false },
    ],
    costs: { ...ZERO_COSTS, revenueCents, freightCents: 100_000, packagingCents: 20_000, otherCents: 30_000 },
    deadlines: [
      { kind: "bid_submission", label: "Quotes due", dueUtc: new Date("2027-01-15T19:00:00Z"), dueDisplay: "Fri Jan 15, 2027 2:00 PM EST", official: true, status: "Open", problems: [], source: "Solicitation p.1" },
    ],
  };
}

describe("spreadsheet", () => {
  it("has all 8 tabs and one row per line item, even for hundreds of items", async () => {
    const wb = await buildWorkbook(data(350));
    expect(wb.worksheets.map((w) => w.name)).toEqual(Object.values(SHEET_NAMES));
    const products = wb.getWorksheet(SHEET_NAMES.products)!;
    expect(products.rowCount).toBe(351);
    expect(products.getCell("A351").value).toBe("0350");
    // Packages-to-buy is a formula, not a pasted number.
    expect((products.getCell("S2").value as { formula: string }).formula).toMatch(/ROUNDUP\(Q2\/P2,0\)/);
    expect(wb.getWorksheet(SHEET_NAMES.execution)!.rowCount).toBe(EXECUTION_STEPS.length + 1);
    expect(wb.getWorksheet(SHEET_NAMES.delivery)!.getCell("B2").value).toBe("Bldg 10720, Supply Support Activity\n10720 Mount Belvedere Blvd\nFort Drum, NY 13602");
  });

  it("calculator cells are formulas", async () => {
    const wb = await buildWorkbook(data(1));
    const calc = wb.getWorksheet(SHEET_NAMES.calculator)!;
    for (const ref of ["B5", "B14", "B17", "B19", "B20", "B27", "C27"]) {
      expect(calc.getCell(ref).value, ref).toHaveProperty("formula");
    }
  });

  const soffice = ["/usr/bin/soffice", "/usr/bin/libreoffice"].find(existsSync);
  it.skipIf(!soffice)("formulas recalculate to the same numbers as the TypeScript calculator", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "sheet-"));
    const input = path.join(dir, "in.xlsx");
    writeFileSync(input, await workbookBuffer(data(3)));
    const outDir = path.join(dir, "out");
    execFileSync(soffice!, ["--headless", "--calc", "--convert-to", "xlsx", "--outdir", outDir, input], { stdio: "ignore", timeout: 90_000 });
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(readFileSync(path.join(outDir, "in.xlsx")) as unknown as ArrayBuffer);
    const calc = wb.getWorksheet(SHEET_NAMES.calculator)!;
    const val = (ref: string) => {
      const c = calc.getCell(ref).value as { result?: number } | number;
      return typeof c === "number" ? c : c?.result;
    };
    // Supplier A selected: 11,000 + 1,200 + freight 1,000 + packaging 200 + other 300 = 13,700.
    expect(val("B5")).toBe(11000);
    expect(val("B17")).toBe(13700);
    expect(val("B19")).toBe(11300);
    expect(val("B20")).toBeCloseTo(0.452, 6);
    expect(val("B29")).toBe(17125); // 20% margin min bid
    const products = wb.getWorksheet(SHEET_NAMES.products)!;
    const pk = products.getCell("S2").value as { result?: number };
    expect(pk.result).toBe(75); // 1200 cases / 16 = 75
  }, 120_000);
});
