import { q, q1 } from "@/lib/db";
import { formatInZone } from "@/lib/deadlines/parse";
import type { Destination, LineItem } from "@/lib/extraction/schema";
import { costInputsFor } from "@/lib/repo/calc";
import type { ScoreResult } from "@/lib/scoring/score";
import { cite } from "./generate";
import type { SheetData } from "./types";

interface Opp {
  id: string;
  notice_id: string;
  solicitation_number: string | null;
  title: string;
  agency_path: string | null;
  office: string | null;
  notice_type: string | null;
  set_aside: string | null;
  naics: string | null;
  psc: string | null;
  ui_link: string | null;
  status: string;
  score: ScoreResult | null;
  needs_human_review: boolean;
  review_reasons: string[];
  points_of_contact: { fullName?: string; title?: string; email?: string; phone?: string }[];
  place_of_performance: { city?: { name?: string }; state?: { code?: string }; zip?: string } | null;
}

export function samUrl(noticeId: string, uiLink: string | null) {
  return uiLink ?? `https://sam.gov/opp/${noticeId}/view`;
}

interface QuoteRow {
  line_no: string | null;
  li_name: string | null;
  supplier: string;
  email: string | null;
  phone: string | null;
  website: string | null;
  product_cost_cents: string | null;
  shipping_cents: string | null;
  lead_days: number | null;
  moq: string | null;
  payment_terms: string | null;
  expires_on: Date | null;
  status: string;
  source: string;
  source_url: string | null;
}

interface ReqRow {
  category: string;
  text: string;
  classification: string;
  status: string;
  source: { document?: string; page?: number; section?: string; quote?: string; professionalReview?: boolean } | null;
}

interface DeadlineRow {
  kind: string;
  label: string;
  due_utc: Date | null;
  timezone: string | null;
  official: boolean;
  status: string;
  problems: string[];
  source: { document?: string; page?: number } | null;
}

interface ExtractionRow {
  result: {
    contract?: { estimated_value?: { value: number | null } | null };
    submission?: { method?: { value: string | null } | null; address_or_portal?: { value: string | null } | null };
  };
}

/** Everything the workbook needs, read from the database. */
export async function loadSheetData(opportunityId: string, now = new Date()): Promise<SheetData> {
  const o = await q1<Opp>("select * from opportunities where id = $1", [opportunityId]);
  if (!o) throw new Error("Opportunity not found");
  const [items, dests, reqs, quotes, dls, ext] = await Promise.all([
    q<{ details: LineItem }>("select details from line_items where opportunity_id = $1 order by sort", [opportunityId]),
    q<{ details: Destination }>("select details from destinations where opportunity_id = $1 order by sort", [opportunityId]),
    q<ReqRow>("select category, text, classification, status, source from requirements where opportunity_id = $1 order by sort", [opportunityId]),
    q<QuoteRow>(
      `select li.line_no, li.name as li_name, s.name as supplier, s.email, s.phone, s.website, qu.product_cost_cents, qu.shipping_cents,
              qu.lead_days, qu.moq, qu.payment_terms, qu.expires_on, qu.status, qu.source, s.source_url
         from quotes qu join suppliers s on s.id = qu.supplier_id left join line_items li on li.id = qu.line_item_id
        where qu.opportunity_id = $1 order by li.sort nulls first, qu.created_at`,
      [opportunityId],
    ),
    q<DeadlineRow>("select kind, label, due_utc, timezone, official, status, problems, source from deadlines where opportunity_id = $1", [opportunityId]),
    q1<ExtractionRow>("select result from extractions where opportunity_id = $1 and status = 'ok' order by created_at desc limit 1", [opportunityId]),
  ]);
  const bid = dls.find((d) => d.kind === "bid_submission");
  const delivery = dls.find((d) => d.kind === "delivery");
  const pop = o.place_of_performance;
  const est = ext?.result.contract?.estimated_value?.value;
  const sub = ext?.result.submission;
  return {
    generatedAt: now,
    opportunity: {
      solicitationNumber: o.solicitation_number,
      noticeId: o.notice_id,
      title: o.title,
      agency: o.agency_path,
      office: o.office,
      noticeType: o.notice_type,
      setAside: o.set_aside,
      naics: o.naics,
      psc: o.psc,
      estimatedValue: typeof est === "number" ? `$${est.toLocaleString("en-US")} (stated in the solicitation)` : null,
      responseDeadline: bid?.due_utc ? formatInZone(bid.due_utc, bid.timezone) : "Unknown",
      deliveryDeadline: delivery?.due_utc ? formatInZone(delivery.due_utc, delivery.timezone) : "Not found in documents",
      deliveryLocation: dests.length
        ? dests.map((d) => `${d.details.label}: ${d.details.address_verbatim?.value ?? "(address missing)"}`).join("\n\n")
        : [pop?.city?.name, pop?.state?.code, pop?.zip].filter(Boolean).join(", ") + " (SAM.gov place of performance; exact address not extracted)",
      status: o.status,
      samUrl: samUrl(o.notice_id, o.ui_link),
      contacts: o.points_of_contact.map((p) => [p.fullName, p.title, p.email, p.phone].filter(Boolean).join(", ")).join("\n") || "None listed",
      submission: sub?.method?.value ? `${sub.method.value}${sub.address_or_portal?.value ? `: ${sub.address_or_portal.value}` : ""}` : "See solicitation (not extracted)",
    },
    score: o.score,
    needsHumanReview: o.needs_human_review,
    reviewReasons: o.review_reasons,
    lineItems: items.map((i) => i.details),
    destinations: dests.map((d) => d.details),
    requirements: reqs.map((r) => ({
      category: r.category,
      text: r.text,
      classification: r.classification,
      clause: /\(([\d.\-]+)\)$/.exec(r.text)?.[1] ?? null,
      status: r.status === "done" ? "Done" : r.status === "n_a" ? "N/A" : "Open",
      source: r.source?.document ? cite({ document: r.source.document, page: r.source.page ?? null, section: r.source.section ?? null, quote: r.source.quote ?? "" }) : "",
      professionalReview: !!r.source?.professionalReview,
    })),
    quotes: quotes.map((x) => ({
      lineNo: x.line_no ?? "All",
      product: x.li_name ?? "Whole order",
      supplier: x.supplier,
      email: x.email,
      phone: x.phone,
      website: x.website,
      productCents: x.product_cost_cents === null ? null : Number(x.product_cost_cents),
      shippingCents: x.shipping_cents === null ? null : Number(x.shipping_cents),
      leadDays: x.lead_days,
      moq: x.moq === null ? null : Number(x.moq),
      terms: x.payment_terms,
      expiresOn: x.expires_on ? new Date(x.expires_on).toISOString().slice(0, 10) : null,
      status: x.status,
      source: x.source_url ?? x.source,
      selected: x.status === "selected",
    })),
    costs: await costInputsForSheet(opportunityId),
    deadlines: dls.map((d) => ({
      kind: d.kind,
      label: d.label,
      dueUtc: d.due_utc ? new Date(d.due_utc) : null,
      dueDisplay: d.due_utc ? formatInZone(d.due_utc, d.timezone) : "Unknown",
      official: d.official,
      status: d.status === "done" ? "Done" : d.status === "missed" ? "Missed" : "Open",
      problems: d.problems,
      source: d.source?.document ? `${d.source.document}${d.source.page ? `, p.${d.source.page}` : ""}` : d.official ? "" : "Internal plan",
    })),
  };
}

/** The sheet sums selected quotes itself, so only the manual parts go in as inputs. */
async function costInputsForSheet(opportunityId: string) {
  const all = await costInputsFor(opportunityId);
  const sums = await q1<{ p: string | null; s: string | null }>(
    "select sum(product_cost_cents) as p, sum(shipping_cents) as s from quotes where opportunity_id = $1 and status = 'selected'",
    [opportunityId],
  );
  return { ...all, productCents: all.productCents - Number(sums?.p ?? 0), supplierShippingCents: all.supplierShippingCents - Number(sums?.s ?? 0) };
}
