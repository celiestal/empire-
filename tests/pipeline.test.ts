import { readFileSync } from "node:fs";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { analyzeOpportunity } from "@/lib/analyze";
import { fireDueAlerts } from "@/lib/alerts";
import { migrate, q, q1, setPool } from "@/lib/db";
import { fetchDocuments } from "@/lib/documents/fetch";
import { Extraction } from "@/lib/extraction/schema";
import { enqueue, runJobs } from "@/lib/jobs";
import { getSettings, saveSettings } from "@/lib/repo/settings";
import { SamBudgetExhausted, type SamClientDeps } from "@/lib/sam/client";
import { runDiscovery } from "@/lib/sam/discover";
import { buildWorkbook, SHEET_NAMES } from "@/lib/spreadsheet/generate";
import { loadSheetData } from "@/lib/spreadsheet/load";
import { DOCS, extractionFixture } from "./fixtures/extraction";
import { rawNotice } from "./fixtures/notice";

const url = process.env.TEST_DATABASE_URL;
const NOW = new Date("2026-12-14T12:00:00Z");

/** Serves fake SAM.gov search results and documents. */
function fakeSam(notices: () => unknown[], files: Record<string, () => Response>, budget = 100) {
  let left = budget;
  const fetchImpl = (async (input: string) => {
    const u = new URL(input);
    if (u.pathname.endsWith("/opportunities/v2/search")) {
      const data = notices();
      return new Response(JSON.stringify({ totalRecords: data.length, limit: 1000, offset: 0, opportunitiesData: data }));
    }
    const key = Object.keys(files).find((k) => input.startsWith(k));
    if (key) return files[key]();
    return new Response("not found", { status: 404 });
  }) as unknown as typeof fetch;
  const deps: SamClientDeps = {
    apiKey: "TESTKEY",
    fetchImpl,
    reserveCall: async () => left-- > 0,
    recordCall: async () => {},
    sleep: async () => {},
  };
  return deps;
}

const docText = DOCS[0].pages.map((p) => p.text).join("\n\n");
const files = (attachment: string = docText) => ({
  "https://api.sam.gov/prod/opportunities/v1/noticedesc": () => new Response(JSON.stringify({ description: "<p>Paper towels and soap.</p>" }), { headers: { "content-type": "application/json" } }),
  "https://sam.gov/api/prod/opps/v3/opportunities/resources/files/1/download": () =>
    new Response(attachment, { headers: { "content-type": "text/plain", "content-disposition": 'attachment; filename="Solicitation W911S2-27-Q-0001.pdf"' } }),
  "https://sam.gov/api/prod/opps/v3/opportunities/resources/files/2/download": () =>
    new Response(new Uint8Array(readFileSync("tests/fixtures/files/sample.docx")), {
      headers: { "content-type": "application/vnd.openxmlformats-officedocument.wordprocessingml.document", "content-disposition": 'attachment; filename="Attachment 1.docx"' },
    }),
});

const serviceNotice = { ...rawNotice(), noticeId: "svc1", title: "Custodial services", classificationCode: "S201", naicsCode: "561720" };

describe.skipIf(!url)("pipeline (Postgres)", () => {
  let pool: Pool;
  let oppId: string;

  beforeAll(async () => {
    pool = new Pool({ connectionString: url });
    await pool.query("drop schema if exists public cascade; create schema public;");
    setPool(pool);
    await migrate();
    const s = await getSettings();
    await saveSettings({ businessProfile: { ...s.businessProfile, samRegistered: true, cageCode: "1ABC2" } });
  });
  afterAll(async () => {
    setPool(null);
    await pool?.end();
  });

  it("discovers relevant notices only and queues document downloads", async () => {
    const deps = fakeSam(() => [rawNotice(), serviceNotice], files());
    const r = await runDiscovery(deps, NOW);
    expect(r).toMatchObject({ fetched: 2, relevant: 1, created: 1 });
    const opp = await q1<{ id: string; category: string; version_no: number }>("select id, category, version_no from opportunities");
    oppId = opp!.id;
    expect(opp!.category).toBe("Paper towels, toilet paper and tissues");
    expect((await q("select * from jobs where kind = 'fetch_documents'")).length).toBe(1);
    expect((await getSettings()).searchProfile.lastSweepAt).toBe(NOW.toISOString());
  });

  it("downloads the description and attachments and reads their text", async () => {
    const deps = fakeSam(() => [], files());
    await fetchDocuments(oppId, { sam: deps, fetchImpl: deps.fetchImpl });
    const docs = await q<{ filename: string; text_status: string }>("select filename, text_status from documents where opportunity_id = $1 order by filename", [oppId]);
    expect(docs).toEqual([
      { filename: "Attachment 1.docx", text_status: "ok" },
      { filename: "SAM.gov notice description", text_status: "ok" },
      { filename: "Solicitation W911S2-27-Q-0001.pdf", text_status: "ok" },
    ]);
  });

  it("extracts, verifies, schedules deadlines and scores", async () => {
    const score = await analyzeOpportunity(oppId, { now: NOW, extractor: async () => ({ model: "test", extraction: Extraction.parse(extractionFixture()) }) });
    expect(score.gates).toEqual([]);
    const items = await q<{ line_no: string; quantity: string; packages_needed: string | null; verified: boolean }>(
      "select line_no, quantity, packages_needed, verified from line_items where opportunity_id = $1 order by sort",
      [oppId],
    );
    expect(items.map((i) => [i.line_no, Number(i.quantity), i.packages_needed && Number(i.packages_needed)])).toEqual([
      ["0001", 1200, 75],
      ["0002", 300, null],
    ]);
    const dest = await q1<{ address_verbatim: string; verified: boolean }>("select address_verbatim, verified from destinations where opportunity_id = $1", [oppId]);
    expect(dest).toEqual({ address_verbatim: "Bldg 10720, Supply Support Activity\n10720 Mount Belvedere Blvd\nFort Drum, NY 13602", verified: true });

    const dls = await q<{ kind: string; due_utc: Date; official: boolean; problems: string[] }>("select kind, due_utc, official, problems from deadlines where opportunity_id = $1", [oppId]);
    const bid = dls.find((d) => d.kind === "bid_submission")!;
    expect(bid.due_utc.toISOString()).toBe("2027-01-15T19:00:00.000Z");
    expect(bid.problems).toEqual([]);
    expect(dls.find((d) => d.kind === "questions")!.due_utc.toISOString()).toBe("2027-01-08T17:00:00.000Z");
    expect(dls.filter((d) => !d.official).map((d) => d.kind)).toContain("pricing_decision");
    const alerts = await q("select a.* from alerts a join deadlines d on d.id = a.deadline_id where d.opportunity_id = $1 and d.kind = 'bid_submission'", [oppId]);
    expect(alerts.length).toBe(5);

    const reqs = await q<{ text: string }>("select text from requirements where opportunity_id = $1", [oppId]);
    expect(reqs.map((r) => r.text)).toContain("Buy American (52.225-1)");
    const opp = await q1<{ priority: string; status: string }>("select priority, status from opportunities where id = $1", [oppId]);
    expect(opp!.status).toBe("analyzed");
    expect(opp!.priority).toBe(score.priority);
  });

  it("keeps the owner's checklist progress when re-analyzing", async () => {
    await q("update requirements set status = 'done' where opportunity_id = $1 and text = 'Buy American (52.225-1)'", [oppId]);
    await analyzeOpportunity(oppId, { now: NOW, extractor: async () => ({ model: "test", extraction: Extraction.parse(extractionFixture()) }) });
    const r = await q1<{ status: string }>("select status from requirements where opportunity_id = $1 and text = 'Buy American (52.225-1)'", [oppId]);
    expect(r!.status).toBe("done");
  });

  it("records a changed deadline as a new version and flags it", async () => {
    const changed = { ...rawNotice(), responseDeadLine: "2027-01-12T14:00:00-05:00" };
    const deps = fakeSam(() => [changed], files());
    const r = await runDiscovery(deps, new Date(NOW.getTime() + 86_400_000));
    expect(r.changed).toBe(1);
    const v = await q<{ version_no: number; changes: { field: string; critical: boolean }[] }>("select version_no, changes from opportunity_versions where opportunity_id = $1 order by version_no", [oppId]);
    expect(v.map((x) => x.version_no)).toEqual([1, 2]);
    expect(v[1].changes.find((c) => c.field === "responseDeadlineUtc")!.critical).toBe(true);
    const opp = await q1<{ unacknowledged_changes: boolean; version_no: number }>("select unacknowledged_changes, version_no from opportunities where id = $1", [oppId]);
    expect(opp).toEqual({ unacknowledged_changes: true, version_no: 2 });

    // The SAM deadline now disagrees with the documents: both kept, earlier one used, flagged.
    await analyzeOpportunity(oppId, { now: NOW, extractor: async () => ({ model: "test", extraction: Extraction.parse(extractionFixture()) }) });
    const bid = await q1<{ due_utc: Date; problems: string[] }>("select due_utc, problems from deadlines where opportunity_id = $1 and kind = 'bid_submission'", [oppId]);
    expect(bid!.due_utc.toISOString()).toBe("2027-01-12T19:00:00.000Z");
    expect(bid!.problems.join()).toMatch(/SAM.gov says/);
    const o = await q1<{ needs_human_review: boolean }>("select needs_human_review from opportunities where id = $1", [oppId]);
    expect(o!.needs_human_review).toBe(true);
  });

  it("keeps the old copy of a changed attachment", async () => {
    const deps = fakeSam(() => [], files(docText + "\nAMENDMENT 0001: Quantity for CLIN 0001 changed to 1,300 CS"));
    await fetchDocuments(oppId, { sam: deps, fetchImpl: deps.fetchImpl });
    const rows = await q<{ state: string }>("select state from documents where opportunity_id = $1 and filename = 'Solicitation W911S2-27-Q-0001.pdf' order by fetched_at", [oppId]);
    expect(rows.map((r) => r.state).sort()).toEqual(["current", "superseded"]);
  });

  it("records failed extraction instead of hiding it, and keeps earlier results", async () => {
    await analyzeOpportunity(oppId, {
      now: NOW,
      extractor: async () => {
        throw new Error("model unavailable");
      },
    });
    const o = await q1<{ review_reasons: string[] }>("select review_reasons from opportunities where id = $1", [oppId]);
    expect(o!.review_reasons.join()).toMatch(/AI extraction failed: model unavailable/);
    expect((await q("select 1 from line_items where opportunity_id = $1", [oppId])).length).toBe(2);
    expect((await q("select 1 from errors where module = 'extraction'")).length).toBe(1);
  });

  it("builds the workbook from the database", async () => {
    await q("insert into suppliers (id, name, source_url) values ('sup_a', 'Supplier A', 'entered by owner')");
    const li = await q1<{ id: string }>("select id from line_items where opportunity_id = $1 and line_no = '0001'", [oppId]);
    await q("insert into quotes (id, opportunity_id, supplier_id, line_item_id, product_cost_cents, shipping_cents, status) values ('q1', $1, 'sup_a', $2, 1100000, 120000, 'selected')", [oppId, li!.id]);
    const data = await loadSheetData(oppId, NOW);
    expect(data.lineItems.length).toBe(2);
    expect(data.quotes[0]).toMatchObject({ supplier: "Supplier A", selected: true, productCents: 1100000 });
    expect(data.costs.productCents).toBe(0); // the sheet sums selected quotes itself
    expect(data.opportunity.responseDeadline).toBe("Tue Jan 12, 2027 2:00 PM EST");
    const wb = await buildWorkbook(data);
    expect(wb.getWorksheet(SHEET_NAMES.products)!.rowCount).toBe(3);
  });

  it("fires the closest alert once", async () => {
    const at = new Date("2027-01-11T20:00:00Z"); // 23h before the (moved) bid deadline
    const fired = await fireDueAlerts(at);
    expect(fired.find((f) => f.label.startsWith("Bid"))!.offsetHours).toBe(24);
    expect((await fireDueAlerts(at)).length).toBe(0);
  });

  it("retries failing jobs with backoff and defers on an exhausted SAM budget", async () => {
    await q("delete from jobs");
    await enqueue("analyze", oppId);
    await enqueue("fetch_documents", oppId);
    let n = 0;
    await runJobs(
      {
        analyze: async () => {
          n++;
          throw new Error("boom");
        },
        fetch_documents: async () => {
          throw new SamBudgetExhausted();
        },
      },
      { timeBudgetMs: 5_000 },
    );
    expect(n).toBe(1);
    const jobs = await q<{ kind: string; status: string; attempts: number; run_after: Date }>("select kind, status, attempts, run_after from jobs order by kind");
    const a = jobs.find((j) => j.kind === "analyze")!;
    expect(a).toMatchObject({ status: "queued", attempts: 1 });
    expect(a.run_after.getTime()).toBeGreaterThan(Date.now());
    expect(jobs.find((j) => j.kind === "fetch_documents")).toMatchObject({ status: "queued", attempts: 0 });
  });
});
