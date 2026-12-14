import { newId, q, q1, tx } from "@/lib/db";
import { formatInZone, reconcile, resolveDeadline } from "@/lib/deadlines/parse";
import { alertSlots, backSchedule, supplierOrderDeadline } from "@/lib/deadlines/schedule";
import { aiConfigured, runExtraction, type ExtractionRun, type InputDoc } from "@/lib/extraction/extract";
import type { Extraction, Source } from "@/lib/extraction/schema";
import { verifyExtraction, type VerifyIssue } from "@/lib/extraction/verify";
import { packagesNeeded } from "@/lib/calc/optimizer";
import { logActivity, recordError } from "@/lib/log";
import { currentProfit } from "@/lib/repo/calc";
import { getSettings } from "@/lib/repo/settings";
import { findRedFlags, type SearchableText } from "@/lib/scoring/redflags";
import { scoreOpportunity } from "@/lib/scoring/score";

export type Extractor = (notice: string, docs: InputDoc[]) => Promise<ExtractionRun>;

interface OppRow {
  id: string;
  notice_id: string;
  solicitation_number: string | null;
  title: string;
  notice_type: string | null;
  agency_path: string | null;
  set_aside_code: string | null;
  set_aside: string | null;
  naics: string | null;
  psc: string | null;
  response_deadline_raw: string | null;
  response_deadline_utc: Date | null;
  active: boolean | null;
  place_of_performance: { state?: { code?: string } } | null;
  points_of_contact: unknown[];
  review_reasons: string[];
  status: string;
}

interface DocRow {
  id: string;
  filename: string | null;
  content_type: string | null;
  text_status: string;
  pages: { page: number; label: string; text: string }[] | null;
  bytes: Buffer | null;
  error: string | null;
}

const cite = (s: Source | null | undefined) => (s ? { document: s.document, page: s.page ?? null, section: s.section ?? null, quote: s.quote } : null);

function noticeSummary(o: OppRow): string {
  return [
    `Title: ${o.title}`,
    `Solicitation number: ${o.solicitation_number ?? "(none)"}`,
    `Notice type: ${o.notice_type ?? "?"}`,
    `Agency: ${o.agency_path ?? "?"}`,
    `Set-aside: ${o.set_aside ?? "none"}`,
    `NAICS: ${o.naics ?? "?"}  PSC: ${o.psc ?? "?"}`,
    `Response deadline (SAM.gov field): ${o.response_deadline_raw ?? "not given"}`,
    `Place of performance: ${JSON.stringify(o.place_of_performance)}`,
    `Points of contact: ${JSON.stringify(o.points_of_contact)}`,
  ].join("\n");
}

/** Unique, human-readable names so the AI's citations map back to one file. */
function docInputs(docs: DocRow[]): InputDoc[] {
  const seen = new Map<string, number>();
  return docs
    .filter((d) => d.text_status === "ok" || (d.text_status === "no_text" && d.bytes && /pdf/i.test(d.content_type ?? d.filename ?? "")))
    .map((d) => {
      const base = d.filename ?? d.id;
      const n = (seen.get(base) ?? 0) + 1;
      seen.set(base, n);
      const name = n > 1 ? `${base} (${n})` : base;
      const scanned = d.text_status === "no_text";
      return { name, pages: (d.pages ?? []).map((p) => ({ page: p.page, text: p.text })), scanned, pdfBytes: scanned ? new Uint8Array(d.bytes!) : undefined };
    });
}

/**
 * Reads the documents, extracts and verifies requirements, rebuilds deadlines and alerts,
 * and re-scores. Safe to run again whenever anything changes.
 */
export async function analyzeOpportunity(opportunityId: string, opts: { extractor?: Extractor; now?: Date } = {}) {
  const now = opts.now ?? new Date();
  const opp = await q1<OppRow>("select * from opportunities where id = $1", [opportunityId]);
  if (!opp) throw new Error(`Opportunity ${opportunityId} not found`);
  const docs = await q<DocRow>(
    "select id, filename, content_type, text_status, pages, bytes, error from documents where opportunity_id = $1 and state = 'current' order by fetched_at",
    [opportunityId],
  );
  const settings = await getSettings();
  const reasons: string[] = opp.review_reasons.filter((r) => r.startsWith("Another SAM.gov notice"));
  for (const d of docs.filter((d) => d.text_status === "download_failed")) reasons.push(`Could not download "${d.filename}": ${d.error}`);
  for (const d of docs.filter((d) => d.text_status === "failed" || d.text_status === "unsupported")) reasons.push(`Could not read "${d.filename}": ${d.error ?? d.text_status}`);
  if (!docs.length) reasons.push("No solicitation documents downloaded yet.");

  // --- Extraction
  const inputs = docInputs(docs);
  let extraction: Extraction | null = null;
  let issues: VerifyIssue[] = [];
  const extractor = opts.extractor ?? (aiConfigured() ? (n: string, d: InputDoc[]) => runExtraction(n, d) : null);
  if (!extractor) {
    reasons.push("Requirements were not extracted: ANTHROPIC_API_KEY is not set. Read the documents directly.");
  } else if (!inputs.length) {
    reasons.push("No readable documents to extract requirements from.");
  } else {
    try {
      const run = await extractor(noticeSummary(opp), inputs);
      extraction = run.extraction;
      issues = verifyExtraction(extraction, inputs);
      await storeExtraction(opportunityId, run.model, extraction, issues);
      await logActivity("ai", "Requirements extracted", opportunityId, {
        lineItems: extraction.line_items.length,
        destinations: extraction.destinations.length,
        critical: issues.filter((i) => i.severity === "critical").length,
      });
    } catch (e) {
      await recordError("extraction", e, { opportunityId });
      await q("insert into extractions (id, opportunity_id, status, error) values ($1,$2,'failed',$3)", [newId("ext"), opportunityId, e instanceof Error ? e.message : String(e)]);
      reasons.push(`AI extraction failed: ${e instanceof Error ? e.message : e}. Earlier results (if any) are kept but may be out of date.`);
    }
  }
  if (!extraction) {
    const prev = await q1<{ result: Extraction; issues: VerifyIssue[] }>(
      "select result, issues from extractions where opportunity_id = $1 and status = 'ok' order by created_at desc limit 1",
      [opportunityId],
    );
    if (prev) {
      extraction = prev.result;
      issues = prev.issues;
    }
  }
  for (const i of issues.filter((i) => i.severity === "critical")) reasons.push(`${i.where}: ${i.issue}`);

  // --- Deadlines
  const stateCode = opp.place_of_performance?.state?.code ?? null;
  const deliveryState = extraction?.destinations[0]?.state?.value ?? stateCode;
  const bidDoc = extraction?.deadlines.find((d) => d.kind === "bid_submission");
  const bidResolved = bidDoc ? resolveDeadline({ date: bidDoc.date, time: bidDoc.time, timezoneText: bidDoc.timezone_text, stateCode }) : null;
  const samUtc = opp.response_deadline_utc ? new Date(opp.response_deadline_utc).toISOString() : null;
  const rec = reconcile(samUtc, bidResolved?.utc ?? null, bidResolved?.zone ?? null);
  const bidProblems = [...(bidResolved?.problems ?? [])];
  if (rec.conflict) bidProblems.push(rec.conflict);
  if (!rec.utc) {
    bidProblems.push(opp.response_deadline_raw ? `SAM.gov deadline "${opp.response_deadline_raw}" has no time or timezone.` : "No response deadline found.");
    reasons.push("Bid deadline is unknown or incomplete.");
  }
  if (rec.conflict) reasons.push(rec.conflict);

  const zone = bidResolved?.zone ?? zoneFromSam(opp.response_deadline_raw);
  const rows: DeadlineUpsert[] = [
    {
      kind: "bid_submission",
      label: "Bid / quote submission deadline",
      dueUtc: rec.utc ? new Date(rec.utc) : null,
      timezone: zone,
      rawText: [opp.response_deadline_raw ? `SAM.gov: ${opp.response_deadline_raw}` : null, bidDoc ? `Documents: ${bidDoc.raw_text}` : null].filter(Boolean).join(" | "),
      official: true,
      source: bidDoc?.source ? cite(bidDoc.source) : { document: "SAM.gov notice", page: null, section: "Response date", quote: opp.response_deadline_raw ?? "" },
      problems: bidProblems,
    },
  ];
  for (const d of extraction?.deadlines ?? []) {
    if (d.kind === "bid_submission") continue;
    const r = resolveDeadline({ date: d.date, time: d.time, timezoneText: d.timezone_text, stateCode: d.kind === "delivery" ? deliveryState : stateCode });
    const kind = d.kind === "other" ? `other_${slug(d.label)}` : d.kind;
    if (rows.some((x) => x.kind === kind)) continue;
    rows.push({ kind, label: d.label, dueUtc: r.utc ? new Date(r.utc) : null, timezone: r.zone, rawText: d.raw_text, official: true, source: cite(d.source), problems: r.problems });
  }
  if (!rows.some((r) => r.kind === "delivery")) {
    const dated = (extraction?.destinations ?? []).filter((d) => d.required_delivery_date?.value);
    if (dated.length) {
      const first = dated
        .map((d) => ({ d, r: resolveDeadline({ date: String(d.required_delivery_date!.value), time: null, timezoneText: "local time", stateCode: d.state?.value ?? deliveryState }) }))
        .filter((x) => x.r.utc)
        .sort((a, b) => Date.parse(a.r.utc!) - Date.parse(b.r.utc!))[0];
      if (first) {
        rows.push({
          kind: "delivery",
          label: `Government delivery deadline (${first.d.label})`,
          dueUtc: new Date(first.r.utc!),
          timezone: first.r.zone,
          rawText: String(first.d.required_delivery_date!.value),
          official: true,
          source: cite(first.d.required_delivery_date!.source),
          problems: first.r.problems,
        });
      }
    }
  }
  if (rec.utc) {
    for (const s of backSchedule(new Date(rec.utc), now)) {
      rows.push({ kind: s.kind, label: s.label, dueUtc: s.due, timezone: zone, rawText: null, official: false, source: null, problems: s.problems });
    }
  }
  const delivery = rows.find((r) => r.kind === "delivery");
  if (delivery?.dueUtc) {
    const so = supplierOrderDeadline(delivery.dueUtc, {});
    rows.push({ kind: "supplier_order", label: "Place supplier order (latest)", dueUtc: so.due, timezone: delivery.timezone, rawText: null, official: false, source: null, problems: so.assumptions });
    rows.push({ kind: "shipping", label: "Goods shipped (latest)", dueUtc: new Date(delivery.dueUtc.getTime() - 8 * 86_400_000), timezone: delivery.timezone, rawText: null, official: false, source: null, problems: ["Assumes 5 shipping days plus 3 buffer days."] });
  }
  await upsertDeadlines(opportunityId, rows, settings.alertOffsetsHours);

  // --- Red flags and scoring
  const texts: SearchableText[] = [{ document: "SAM.gov notice", page: null, text: opp.title }];
  for (const d of inputs) for (const p of d.pages) texts.push({ document: d.name, page: p.page, text: p.text });
  const redFlags = findRedFlags(texts);
  const requiresPiee = texts.some((t) => /\bPIEE\b|solicitation module/i.test(t.text));
  const money = await currentProfit(opportunityId);
  const score = scoreOpportunity({
    now,
    active: opp.active,
    noticeType: opp.notice_type,
    setAsideCode: opp.set_aside_code,
    responseDeadline: rec.utc ? new Date(rec.utc) : null,
    deliveryDeadline: delivery?.dueUtc ?? null,
    netMarginPct: money.known ? money.result.netMarginPct : null,
    netProfitCents: money.known ? money.result.netProfitCents : null,
    totalCostCents: money.inputs.productCents > 0 ? money.result.totalCostCents : null,
    lineItemCount: extraction?.line_items.length ?? 0,
    destinationCount: extraction?.destinations.length ?? 0,
    redFlags,
    requiresPiee,
    criticalGaps: reasons,
    profile: settings.businessProfile,
  });
  await q(
    `update opportunities set score = $2, priority = $3, needs_human_review = $4, review_reasons = $5,
       status = case when status = 'new' then 'analyzed' else status end where id = $1`,
    [opportunityId, JSON.stringify({ ...score, redFlags, requiresPiee, scoredAt: now.toISOString() }), score.priority, score.needsHumanReview, JSON.stringify([...new Set(score.reviewReasons)])],
  );
  await logActivity("system", "Opportunity scored", opportunityId, { total: score.total, priority: score.priority, gates: score.gates.length });
  return score;
}

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "_").slice(0, 30);

/** SAM deadlines carry an offset, not a zone name; map common US offsets for display. */
function zoneFromSam(raw: string | null): string | null {
  const m = raw ? /([+-]\d{2}):?(\d{2})$/.exec(raw) : null;
  if (!m) return null;
  return { "-05": "America/New_York", "-04": "America/New_York", "-06": "America/Chicago", "-07": "America/Denver", "-08": "America/Los_Angeles", "-10": "Pacific/Honolulu", "+10": "Pacific/Guam" }[m[1]] ?? null;
}

interface DeadlineUpsert {
  kind: string;
  label: string;
  dueUtc: Date | null;
  timezone: string | null;
  rawText: string | null;
  official: boolean;
  source: unknown;
  problems: string[];
}

async function upsertDeadlines(opportunityId: string, rows: DeadlineUpsert[], offsets: number[]) {
  for (const r of rows) {
    const saved = await q1<{ id: string }>(
      `insert into deadlines (id, opportunity_id, kind, label, due_utc, timezone, raw_text, official, source, problems)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
       on conflict (opportunity_id, kind) do update set label = excluded.label, due_utc = excluded.due_utc, timezone = excluded.timezone,
         raw_text = excluded.raw_text, official = excluded.official, source = excluded.source, problems = excluded.problems
       returning id`,
      [newId("dl"), opportunityId, r.kind, r.label, r.dueUtc, r.timezone, r.rawText, r.official, JSON.stringify(r.source), JSON.stringify(r.problems)],
    );
    if (!saved || !r.dueUtc || !r.official) continue;
    for (const slot of alertSlots(r.dueUtc, offsets)) {
      // A moved deadline re-arms its alerts.
      await q(
        `insert into alerts (id, deadline_id, offset_hours, fire_at) values ($1,$2,$3,$4)
         on conflict (deadline_id, offset_hours) do update set fire_at = excluded.fire_at,
           fired_at = case when alerts.fire_at = excluded.fire_at then alerts.fired_at else null end`,
        [newId("al"), saved.id, slot.offsetHours, slot.fireAt],
      );
    }
    await q("delete from alerts where deadline_id = $1 and not (offset_hours = any($2))", [saved.id, offsets]);
  }
}

async function storeExtraction(opportunityId: string, model: string, x: Extraction, issues: VerifyIssue[]) {
  await tx(async (c) => {
    const extId = newId("ext");
    await c.query("insert into extractions (id, opportunity_id, model, status, result, issues) values ($1,$2,$3,'ok',$4,$5)", [
      extId,
      opportunityId,
      model,
      JSON.stringify(x),
      JSON.stringify(issues),
    ]);
    // Keep the owner's checklist progress for requirements that are still there.
    const prevStatus = new Map(
      (await c.query<{ category: string; text: string; status: string }>("select category, text, status from requirements where opportunity_id = $1", [opportunityId])).rows.map(
        (r) => [`${r.category}|${r.text}`, r.status],
      ),
    );
    await c.query("delete from line_items where opportunity_id = $1", [opportunityId]);
    await c.query("delete from destinations where opportunity_id = $1", [opportunityId]);
    await c.query("delete from requirements where opportunity_id = $1", [opportunityId]);
    for (const [i, li] of x.line_items.entries()) {
      const qty = typeof li.quantity?.value === "number" ? li.quantity.value : null;
      const upp = typeof li.units_per_package?.value === "number" ? li.units_per_package.value : null;
      const pk = qty !== null ? packagesNeeded(qty, upp) : { packages: null, overage: null };
      const fields = Object.values(li).filter((v) => v && typeof v === "object" && !Array.isArray(v) && "value" in v && (v as { value: unknown }).value != null);
      const verified = fields.every((v) => (v as { verified?: boolean }).verified !== false);
      await c.query(
        `insert into line_items (id, opportunity_id, extraction_id, line_no, name, quantity, unit, units_per_package, packages_needed, overage_units, details, verified, sort)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
        [newId("li"), opportunityId, extId, li.line_no?.value ?? String(i + 1), li.name?.value ?? null, qty, li.unit_of_measure?.value ?? null, upp, pk.packages, pk.overage, JSON.stringify(li), verified, i],
      );
    }
    for (const [i, d] of x.destinations.entries()) {
      await c.query(
        `insert into destinations (id, opportunity_id, extraction_id, label, address_verbatim, details, line_refs, verified, sort)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [newId("dst"), opportunityId, extId, d.label, d.address_verbatim?.value ?? null, JSON.stringify(d), JSON.stringify(d.line_item_refs), d.address_verbatim?.verified === true, i],
      );
    }
    const reqs: { category: string; text: string; classification: string; source: unknown; extra?: Record<string, unknown> }[] = [];
    const sub = x.submission;
    if (sub.method?.value) reqs.push({ category: "submission", text: `Submit by: ${sub.method.value}${sub.address_or_portal?.value ? ` (${sub.address_or_portal.value})` : ""}`, classification: "mandatory", source: cite(sub.method.source) });
    if (sub.instructions?.value) reqs.push({ category: "submission", text: String(sub.instructions.value), classification: "mandatory", source: cite(sub.instructions.source) });
    if (sub.evaluation_basis?.value) reqs.push({ category: "evaluation", text: String(sub.evaluation_basis.value), classification: "recommended", source: cite(sub.evaluation_basis.source) });
    for (const f of sub.required_forms) reqs.push({ category: "required_form", text: f.name, classification: "mandatory", source: cite(f.source) });
    for (const c2 of x.compliance) {
      reqs.push({
        category: c2.category,
        text: c2.clause_number ? `${c2.requirement} (${c2.clause_number})` : c2.requirement,
        classification: c2.classification,
        source: cite(c2.source),
        extra: { professionalReview: c2.needs_professional_review },
      });
    }
    for (const [k, v] of Object.entries(x.contract)) {
      if (v && typeof v === "object" && "value" in v && v.value != null && k !== "estimated_value") {
        reqs.push({ category: `contract_${k}`, text: String(v.value), classification: "mandatory", source: cite((v as { source?: Source }).source) });
      }
    }
    for (const [i, r] of reqs.entries()) {
      await c.query(
        "insert into requirements (id, opportunity_id, extraction_id, category, text, classification, status, source, sort) values ($1,$2,$3,$4,$5,$6,$7,$8,$9)",
        [newId("req"), opportunityId, extId, r.category, r.text, r.classification, prevStatus.get(`${r.category}|${r.text}`) ?? "open", JSON.stringify({ ...((r.source as object) ?? {}), ...(r.extra ?? {}) }), i],
      );
    }
  });
}

/** Text shown for a deadline in the dashboard and spreadsheet. */
export function deadlineDisplay(utc: Date | null, zone: string | null) {
  return utc ? formatInZone(utc, zone) : "unknown";
}
