import Link from "next/link";
import { notFound } from "next/navigation";
import {
  acknowledgeChanges,
  addQuote,
  reanalyze,
  saveCalculator,
  setDeadlineStatus,
  setQuoteStatus,
  setRequirementStatus,
  setStatus,
} from "@/app/actions";
import { marginTable, profit, scenarios } from "@/lib/calc/profit";
import { optimizeSourcing } from "@/lib/calc/optimizer";
import { q, q1 } from "@/lib/db";
import { formatInZone } from "@/lib/deadlines/parse";
import type { Source } from "@/lib/extraction/schema";
import { daysLabel, daysLeft, money, pctFmt, priorityClass } from "@/lib/format";
import { costInputsFor, type StoredCalcInputs } from "@/lib/repo/calc";
import type { RedFlagHit } from "@/lib/scoring/redflags";
import type { ScoreResult } from "@/lib/scoring/score";
import { requireOwner } from "@/lib/session";
import { samUrl } from "@/lib/spreadsheet/load";
import { STATUSES, STATUS_LABELS, type Status } from "@/lib/statuses";

export const dynamic = "force-dynamic";

type Sourced = { value: unknown; source?: Source | null; basis?: string; confidence?: string; verified?: boolean; verification_note?: string } | null | undefined;

interface Opp {
  id: string;
  notice_id: string;
  solicitation_number: string | null;
  title: string;
  notice_type: string | null;
  agency_path: string | null;
  department: string | null;
  subtier: string | null;
  office: string | null;
  posted_at: Date | null;
  response_deadline_raw: string | null;
  active: boolean | null;
  set_aside: string | null;
  set_aside_code: string | null;
  naics: string | null;
  psc: string | null;
  category: string | null;
  place_of_performance: Record<string, unknown> | null;
  points_of_contact: { fullName?: string; email?: string; phone?: string; type?: string }[];
  ui_link: string | null;
  version_no: number;
  status: Status;
  needs_human_review: boolean;
  review_reasons: string[];
  unacknowledged_changes: boolean;
  score: (ScoreResult & { redFlags?: RedFlagHit[]; requiresPiee?: boolean; scoredAt?: string }) | null;
  priority: string | null;
  calc_inputs: StoredCalcInputs;
}

const cite = (s: Source | null | undefined) =>
  s ? `${s.document}${s.page ? `, p.${s.page}` : ""}${s.section ? `, ${s.section}` : ""}` : "no source";

function Val({ v }: { v: Sourced }) {
  if (!v || v.value === null || v.value === undefined || v.value === "") return <span className="muted">not stated</span>;
  return (
    <span title={v.source?.quote ?? ""}>
      {String(v.value)}{" "}
      {v.verified === false && <span className="pill warn">unverified</span>}
      {v.basis === "inferred" && <span className="pill">inferred</span>}
      <span className="src"> [{cite(v.source)}]</span>
    </span>
  );
}

const dollars = (c: number | null | undefined) => (c === null || c === undefined || c === 0 ? "" : (c / 100).toFixed(2));

export default async function OpportunityPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ error?: string }>;
}) {
  await requireOwner();
  const { id } = await params;
  const { error } = await searchParams;
  const o = await q1<Opp>("select * from opportunities where id = $1", [id]);
  if (!o) notFound();

  const [versions, documents, extraction, lineItems, destinations, requirements, deadlines, quotes, related] = await Promise.all([
    q<{ version_no: number; fetched_at: Date; changes: { field: string; before: unknown; after: unknown; critical: boolean }[] }>(
      "select version_no, fetched_at, changes from opportunity_versions where opportunity_id = $1 order by version_no desc",
      [id],
    ),
    q<{ id: string; filename: string | null; url: string; state: string; text_status: string; size_bytes: number | null; fetched_at: Date; error: string | null }>(
      "select id, filename, url, state, text_status, size_bytes, fetched_at, error from documents where opportunity_id = $1 order by state, fetched_at desc",
      [id],
    ),
    q1<{ created_at: Date; model: string | null; status: string; result: { summary?: string; submission?: Record<string, Sourced>; contract?: Record<string, Sourced>; flags?: { severity: string; issue: string; source?: Source }[]; conflicts?: { topic: string; resolution: string }[] } | null; issues: { severity?: string; message?: string; field?: string }[]; error: string | null }>(
      "select created_at, model, status, result, issues, error from extractions where opportunity_id = $1 order by created_at desc limit 1",
      [id],
    ),
    q<{ id: string; line_no: string | null; name: string | null; quantity: string | null; unit: string | null; units_per_package: string | null; packages_needed: string | null; overage_units: string | null; details: Record<string, Sourced>; verified: boolean }>(
      "select * from line_items where opportunity_id = $1 order by sort",
      [id],
    ),
    q<{ id: string; label: string | null; address_verbatim: string | null; details: Record<string, Sourced>; verified: boolean }>(
      "select * from destinations where opportunity_id = $1 order by sort",
      [id],
    ),
    q<{ id: string; category: string; text: string; classification: string; status: string; source: Source | null }>(
      "select * from requirements where opportunity_id = $1 order by sort",
      [id],
    ),
    q<{ id: string; kind: string; label: string; due_utc: Date | null; timezone: string | null; raw_text: string | null; official: boolean; source: Source | null; problems: string[]; status: string; confirmed_at: Date | null }>(
      "select * from deadlines where opportunity_id = $1 order by official desc, due_utc nulls last",
      [id],
    ),
    q<{ id: string; supplier_id: string; supplier: string; website: string | null; email: string | null; line_item_id: string | null; product_cost_cents: string | null; shipping_cents: string | null; lead_days: number | null; moq: string | null; payment_terms: string | null; expires_on: Date | null; status: string; notes: string | null; source: string }>(
      `select qu.*, s.name as supplier, s.website, s.email from quotes qu join suppliers s on s.id = qu.supplier_id
        where qu.opportunity_id = $1 order by qu.created_at`,
      [id],
    ),
    o.solicitation_number
      ? q<{ id: string; title: string; notice_type: string | null }>(
          "select id, title, notice_type from opportunities where solicitation_number = $1 and id <> $2",
          [o.solicitation_number, id],
        )
      : Promise.resolve([]),
  ]);

  const costs = await costInputsFor(id);
  const result = profit(costs);
  const margins = marginTable(costs);
  const scen = scenarios(costs);
  const ci = o.calc_inputs ?? {};
  const now = new Date();
  const bid = deadlines.find((d) => d.kind === "bid_submission");
  const bidDays = daysLeft(bid?.due_utc ?? null, now);

  // Sourcing suggestion from line-item quotes only (quotes for the whole order are compared by hand).
  const itemQuotes = quotes.filter((x) => x.line_item_id && x.product_cost_cents !== null && x.status !== "rejected");
  let plan: ReturnType<typeof optimizeSourcing> | null = null;
  let planError: string | null = null;
  if (itemQuotes.length) {
    try {
      const shipBySupplier = new Map<string, number>();
      for (const x of itemQuotes) shipBySupplier.set(x.supplier_id, Math.max(shipBySupplier.get(x.supplier_id) ?? 0, Number(x.shipping_cents ?? 0)));
      plan = optimizeSourcing(
        lineItems.filter((li) => li.quantity !== null).map((li) => ({ lineItemId: li.id, quantity: Number(li.quantity) })),
        itemQuotes.map((x) => ({ supplierId: x.supplier_id, lineItemId: x.line_item_id!, productCents: Number(x.product_cost_cents), moq: x.moq === null ? null : Number(x.moq) })),
        [...shipBySupplier].map(([supplierId, shippingCents]) => ({ supplierId, shippingCents })),
        { top: 3 },
      );
    } catch (e) {
      planError = e instanceof Error ? e.message : String(e);
    }
  }
  const supplierName = (sid: string) => quotes.find((x) => x.supplier_id === sid)?.supplier ?? sid;
  const lineName = (lid: string | null) => {
    const li = lineItems.find((l) => l.id === lid);
    return li ? `${li.line_no ?? ""} ${li.name ?? ""}`.trim() : "Whole order";
  };

  const score = o.score;
  const ext = extraction?.result;

  return (
    <div className="stack">
      <p className="small">
        <Link href="/">← All opportunities</Link>
      </p>
      <h1 style={{ fontSize: 28 }}>{o.title}</h1>
      <div className="row small">
        {o.priority && <span className={`pill ${priorityClass(o.priority)}`}>{o.priority}</span>}
        {score && <span className="pill">Score {score.total}/100</span>}
        <span className="pill">{STATUS_LABELS[o.status] ?? o.status}</span>
        {o.needs_human_review && <span className="pill warn">NEEDS HUMAN REVIEW</span>}
        {o.unacknowledged_changes && <span className="pill bad">Changed on SAM.gov</span>}
        {o.active === false && <span className="pill bad">Inactive on SAM.gov</span>}
        {bidDays !== null && bidDays < 14 && <span className="pill bad">Bid due in under 14 days</span>}
        <a href={samUrl(o.notice_id, o.ui_link)} target="_blank" rel="noreferrer">
          Open on SAM.gov ↗
        </a>
        <a className="btn" href={`/api/opportunities/${id}/spreadsheet`}>
          Download spreadsheet (.xlsx)
        </a>
        <form action={reanalyze} className="inline-form">
          <input type="hidden" name="id" value={id} />
          <button>Re-run analysis</button>
        </form>
      </div>
      {error && <p className="notice error">{error}</p>}

      {o.unacknowledged_changes && (
        <section className="card highlight">
          <h2>SAM.gov changed this notice</h2>
          <p className="small">An amendment, new attachment, or changed field was detected. Review the changes below before relying on any earlier analysis.</p>
          <form action={acknowledgeChanges}>
            <input type="hidden" name="id" value={id} />
            <button className="primary">I reviewed the changes</button>
          </form>
        </section>
      )}

      {o.review_reasons?.length > 0 && (
        <section className="card">
          <h2>Needs human review</h2>
          <ul className="small">
            {o.review_reasons.map((r) => (
              <li key={r}>{r}</li>
            ))}
          </ul>
        </section>
      )}

      <section className="grid two">
        <div className="card small">
          <h2>Notice</h2>
          <table>
            <tbody>
              <tr><th>Solicitation #</th><td>{o.solicitation_number ?? "—"}</td></tr>
              <tr><th>Notice type</th><td>{o.notice_type ?? "—"}</td></tr>
              <tr><th>Agency</th><td>{o.agency_path ?? [o.department, o.subtier, o.office].filter(Boolean).join(" / ")}</td></tr>
              <tr><th>Posted</th><td>{o.posted_at ? formatInZone(o.posted_at, "America/New_York") : "—"}</td></tr>
              <tr><th>Response deadline (SAM)</th><td>{o.response_deadline_raw ?? "not given"}</td></tr>
              <tr><th>Set-aside</th><td>{o.set_aside ?? o.set_aside_code ?? "None stated"}</td></tr>
              <tr><th>NAICS / PSC</th><td>{o.naics ?? "—"} / {o.psc ?? "—"} {o.category && <span className="muted">({o.category})</span>}</td></tr>
              <tr><th>Place of performance</th><td>{o.place_of_performance ? JSON.stringify(o.place_of_performance) : "—"}</td></tr>
              <tr><th>SAM version</th><td>{o.version_no}</td></tr>
            </tbody>
          </table>
          {o.points_of_contact?.length > 0 && (
            <>
              <h3 style={{ marginTop: 12 }}>Contracting contacts (from SAM.gov)</h3>
              <ul className="clean">
                {o.points_of_contact.map((p, i) => (
                  <li key={i}>
                    {p.fullName ?? "—"} {p.type && <span className="muted">({p.type})</span>} {p.email} {p.phone}
                  </li>
                ))}
              </ul>
            </>
          )}
          {related.length > 0 && (
            <p className="notice small">
              Other notices share this solicitation number:{" "}
              {related.map((r) => (
                <Link key={r.id} href={`/opportunities/${r.id}`}>
                  {r.notice_type ?? "notice"}: {r.title}{" "}
                </Link>
              ))}
            </p>
          )}
        </div>

        <div className="card small">
          <h2>Pipeline status</h2>
          <form action={setStatus} className="stack">
            <input type="hidden" name="id" value={id} />
            <select name="status" defaultValue={o.status}>
              {STATUSES.map((s) => (
                <option key={s} value={s}>
                  {STATUS_LABELS[s]}
                </option>
              ))}
            </select>
            <label className="checks">
              <input type="checkbox" name="confirm" value="yes" /> If choosing “Bid submitted”: I submitted it myself.
            </label>
            <button>Update status</button>
          </form>
          <p className="muted">
            This app never submits bids, sends email, accepts quotes, orders or pays. Those steps are yours, and any automated version will need your approval on the Approvals page.
          </p>
          {ext?.summary && (
            <>
              <h3>Summary (AI, from the documents)</h3>
              <p>{ext.summary}</p>
            </>
          )}
          {extraction && (
            <p className="muted">
              Extraction {extraction.status} {extraction.model ? `by ${extraction.model}` : ""} on {formatInZone(extraction.created_at, "America/New_York")}
              {extraction.error ? `: ${extraction.error}` : ""}
            </p>
          )}
        </div>
      </section>

      {score && (
        <section className="card">
          <h2>
            Score {score.total}/100 · <span className={`pill ${priorityClass(score.priority)}`}>{score.priority}</span>
          </h2>
          {score.gates.length > 0 && (
            <div className="notice error small">
              <strong>Eligibility gates (these override the score):</strong>
              <ul>
                {score.gates.map((g) => (
                  <li key={g}>{g}</li>
                ))}
              </ul>
            </div>
          )}
          <table className="small">
            <thead>
              <tr>
                <th>Category</th>
                <th className="num">Weight</th>
                <th className="num">Score</th>
                <th>Why (fact · estimate · assumption)</th>
              </tr>
            </thead>
            <tbody>
              {score.categories.map((c) => (
                <tr key={c.key}>
                  <td>{c.label}</td>
                  <td className="num">{Math.round(c.weight * 100)}%</td>
                  <td className="num">{c.score}</td>
                  <td>
                    {c.basis.map((b, i) => (
                      <div key={i}>
                        <span className={b.kind}>[{b.kind}]</span> {b.text}
                      </div>
                    ))}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {score.redFlags && score.redFlags.length > 0 && (
            <>
              <h3 style={{ marginTop: 12 }}>Red flags found in the documents</h3>
              <ul className="small">
                {score.redFlags.map((f, i) => (
                  <li key={i}>
                    <strong className={f.blocking ? "assumption" : ""}>{f.label}</strong>
                    {f.blocking && " (blocking)"}: “{f.quote}” <span className="src">[{f.document}{f.page ? `, p.${f.page}` : ""}]</span>
                  </li>
                ))}
              </ul>
            </>
          )}
        </section>
      )}

      <section className="card" id="deadlines">
        <h2>Deadlines</h2>
        <p className="muted small">Shown in the solicitation’s own time zone. Internal deadlines are working targets, not government dates.</p>
        <div className="table-wrap">
          <table className="small">
            <thead>
              <tr>
                <th>Deadline</th>
                <th>When</th>
                <th>Left</th>
                <th>Source / problems</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {deadlines.map((d) => {
                const left = daysLeft(d.due_utc, now);
                return (
                  <tr key={d.id}>
                    <td>
                      {d.label} {!d.official && <span className="pill">internal</span>}
                    </td>
                    <td>
                      {d.due_utc ? formatInZone(d.due_utc, d.timezone) : "unknown"}
                      {d.raw_text && <div className="src">as written: “{d.raw_text}”</div>}
                    </td>
                    <td>
                      <span className={left !== null && left < 14 && d.status === "open" ? "assumption" : ""}>{daysLabel(left)}</span>
                    </td>
                    <td>
                      {d.source ? <span className="src">{cite(d.source)}</span> : <span className="src">{d.official ? "SAM.gov" : "calculated"}</span>}
                      {d.problems?.map((p) => (
                        <div key={p} className="assumption">
                          {p}
                        </div>
                      ))}
                    </td>
                    <td>
                      <form action={setDeadlineStatus} className="inline-form">
                        <input type="hidden" name="id" value={id} />
                        <input type="hidden" name="deadlineId" value={d.id} />
                        <select name="status" defaultValue={d.status}>
                          <option value="open">Open</option>
                          <option value="done">Done</option>
                          <option value="missed">Missed</option>
                        </select>
                        {d.kind === "bid_submission" && (
                          <label className="checks" title="An email or upload is not proof of receipt">
                            <input type="checkbox" name="receipt" value="yes" /> receipt confirmed
                          </label>
                        )}
                        <button>Save</button>
                      </form>
                    </td>
                  </tr>
                );
              })}
              {!deadlines.length && (
                <tr>
                  <td colSpan={5} className="muted">
                    No deadlines yet. They appear after analysis.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      <section className="card">
        <h2>Line items ({lineItems.length})</h2>
        <div className="table-wrap">
          <table className="small">
            <thead>
              <tr>
                <th>#</th>
                <th>Item</th>
                <th className="num">Qty</th>
                <th>Unit</th>
                <th className="num">Per pkg</th>
                <th className="num">Pkgs to buy</th>
                <th>Brand rule</th>
                <th>Details</th>
              </tr>
            </thead>
            <tbody>
              {lineItems.map((li) => (
                <tr key={li.id}>
                  <td>{li.line_no ?? "—"}</td>
                  <td>
                    {li.name ?? <span className="muted">not stated</span>} {!li.verified && <span className="pill warn">check</span>}
                  </td>
                  <td className="num">{li.quantity ?? <span className="assumption">missing</span>}</td>
                  <td>{li.unit ?? "—"}</td>
                  <td className="num">{li.units_per_package ?? "—"}</td>
                  <td className="num">
                    {li.packages_needed ?? "—"}
                    {li.overage_units && Number(li.overage_units) > 0 ? <div className="src">+{li.overage_units} extra units</div> : null}
                  </td>
                  <td>
                    <Val v={li.details.brand_requirement} />
                  </td>
                  <td>
                    <details>
                      <summary>all fields</summary>
                      <table>
                        <tbody>
                          {Object.entries(li.details)
                            .filter(([, v]) => v && typeof v === "object" && "value" in (v as object))
                            .map(([k, v]) => (
                              <tr key={k}>
                                <th>{k.replace(/_/g, " ")}</th>
                                <td>
                                  <Val v={v} />
                                </td>
                              </tr>
                            ))}
                        </tbody>
                      </table>
                    </details>
                  </td>
                </tr>
              ))}
              {!lineItems.length && (
                <tr>
                  <td colSpan={8} className="muted">
                    No line items extracted yet.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      <section className="card">
        <h2>Delivery destinations</h2>
        <p className="muted small">Addresses are shown exactly as written in the solicitation.</p>
        <div className="grid two">
          {destinations.map((d) => (
            <div key={d.id} className="card small">
              <h3>
                {d.label ?? "Destination"} {!d.verified && <span className="pill warn">check address</span>}
              </h3>
              <div className="verbatim">{d.address_verbatim ?? "Address not stated"}</div>
              <div className="src">[{cite(d.details.address_verbatim?.source)}]</div>
              <table style={{ marginTop: 8 }}>
                <tbody>
                  {["required_delivery_date", "delivery_window", "delivery_hours", "delivery_contact", "fob", "partial_deliveries_allowed", "appointment_required", "packaging_and_labeling", "palletization", "inspection_and_acceptance"].map((k) => (
                    <tr key={k}>
                      <th>{k.replace(/_/g, " ")}</th>
                      <td>
                        <Val v={d.details[k]} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ))}
          {!destinations.length && <p className="muted small">No destinations extracted yet.</p>}
        </div>
      </section>

      <section className="card">
        <h2>Compliance and submission checklist</h2>
        {ext?.submission && (
          <table className="small" style={{ marginBottom: 12 }}>
            <tbody>
              <tr><th>Submission method</th><td><Val v={ext.submission.method} /></td></tr>
              <tr><th>Submit to</th><td><Val v={ext.submission.address_or_portal} /></td></tr>
              <tr><th>Evaluation basis</th><td><Val v={ext.submission.evaluation_basis} /></td></tr>
            </tbody>
          </table>
        )}
        <div className="table-wrap">
          <table className="small">
            <thead>
              <tr>
                <th>Category</th>
                <th>Requirement</th>
                <th>Type</th>
                <th>Source</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {requirements.map((r) => (
                <tr key={r.id}>
                  <td>{r.category}</td>
                  <td>{r.text}</td>
                  <td>
                    <span className={`pill ${r.classification === "mandatory" ? "bad" : r.classification === "unclear" ? "warn" : ""}`}>{r.classification}</span>
                  </td>
                  <td className="src" title={r.source?.quote ?? ""}>
                    {cite(r.source)}
                  </td>
                  <td>
                    <form action={setRequirementStatus} className="inline-form">
                      <input type="hidden" name="id" value={id} />
                      <input type="hidden" name="reqId" value={r.id} />
                      <select name="status" defaultValue={r.status}>
                        <option value="open">Open</option>
                        <option value="done">Done</option>
                        <option value="n_a">N/A</option>
                      </select>
                      <button>Save</button>
                    </form>
                  </td>
                </tr>
              ))}
              {!requirements.length && (
                <tr>
                  <td colSpan={5} className="muted">
                    No requirements extracted yet.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        {ext?.flags && ext.flags.length > 0 && (
          <>
            <h3 style={{ marginTop: 12 }}>Issues the extractor flagged</h3>
            <ul className="small">
              {ext.flags.map((f, i) => (
                <li key={i}>
                  <strong className={f.severity === "critical" ? "assumption" : ""}>{f.severity}</strong>: {f.issue} <span className="src">[{cite(f.source)}]</span>
                </li>
              ))}
            </ul>
          </>
        )}
        {ext?.conflicts && ext.conflicts.length > 0 && (
          <>
            <h3 style={{ marginTop: 12 }}>Conflicting information between documents</h3>
            <ul className="small">
              {ext.conflicts.map((c, i) => (
                <li key={i}>
                  <strong>{c.topic}</strong>: {c.resolution}
                </li>
              ))}
            </ul>
          </>
        )}
      </section>

      <section className="card" id="calculator">
        <h2>Profit calculator</h2>
        <p className="muted small">
          Revenue is whatever you enter (your intended bid or a stated award value). It is never estimated for you. Supplier cost includes quotes you mark “use in calculator” plus any manual amount.
        </p>
        <form action={saveCalculator} className="filters">
          <input type="hidden" name="id" value={id} />
          {(
            [
              ["revenue", "Revenue / bid price ($)", ci.revenueCents ?? null],
              ["manualProduct", "Extra product cost ($)", ci.manualProductCents ?? null],
              ["manualShipping", "Extra supplier shipping ($)", ci.manualShippingCents ?? null],
              ["freight", "Freight to destination ($)", ci.freightCents ?? null],
              ["packaging", "Packaging / labeling ($)", ci.packagingCents ?? null],
              ["insurance", "Insurance ($)", ci.insuranceCents ?? null],
              ["admin", "Admin / your time ($)", ci.adminCents ?? null],
              ["subcontract", "Subcontracting ($)", ci.subcontractCents ?? null],
              ["other", "Other ($)", ci.otherCents ?? null],
            ] as const
          ).map(([name, label, v]) => (
            <div key={name}>
              <label>{label}</label>
              <input type="text" name={name} defaultValue={dollars(v)} inputMode="decimal" />
            </div>
          ))}
          <div>
            <label>Contingency (%)</label>
            <input type="text" name="contingency" defaultValue={((ci.contingencyPct ?? 0.05) * 100).toString()} />
          </div>
          <div>
            <button className="primary">Recalculate</button>
          </div>
        </form>
        <div className="grid three" style={{ marginTop: 16 }}>
          <div className="stat"><div className="n">{money(result.totalCostCents)}</div><div className="l">Total cost (break-even price)</div></div>
          <div className="stat"><div className="n">{money(result.netProfitCents)}</div><div className="l">Net profit {costs.revenueCents === null && "(enter revenue)"}</div></div>
          <div className="stat"><div className="n">{pctFmt(result.netMarginPct)}</div><div className="l">Net margin</div></div>
        </div>
        <table className="small" style={{ marginTop: 12 }}>
          <tbody>
            <tr><th>Product cost</th><td className="num">{money(costs.productCents)}</td><th>Direct cost</th><td className="num">{money(result.directCostCents)}</td></tr>
            <tr><th>Supplier shipping</th><td className="num">{money(costs.supplierShippingCents)}</td><th>Overhead</th><td className="num">{money(result.overheadCents)}</td></tr>
            <tr><th>Gross profit</th><td className="num">{money(result.grossProfitCents)}</td><th>Contingency</th><td className="num">{money(result.contingencyCents)}</td></tr>
          </tbody>
        </table>
        <div className="grid two" style={{ marginTop: 12 }}>
          <div>
            <h3>Target margins</h3>
            <table className="small">
              <thead>
                <tr>
                  <th>Margin</th>
                  <th className="num">Minimum bid</th>
                  <th className="num">Max product cost at your revenue</th>
                </tr>
              </thead>
              <tbody>
                {margins.map((m) => (
                  <tr key={m.marginPct}>
                    <td>{Math.round(m.marginPct * 100)}%</td>
                    <td className="num">{money(m.minBidCents)}</td>
                    <td className="num">{m.maxProductCostCents === null ? "enter revenue" : money(m.maxProductCostCents)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div>
            <h3>Scenarios</h3>
            <table className="small">
              <thead>
                <tr>
                  <th>Scenario</th>
                  <th className="num">Total cost</th>
                  <th className="num">Net profit</th>
                  <th className="num">Margin</th>
                </tr>
              </thead>
              <tbody>
                {scen.map((s) => (
                  <tr key={s.name} title={s.assumptions.join(" ")}>
                    <td>{s.name}</td>
                    <td className="num">{money(s.result.totalCostCents)}</td>
                    <td className="num">{money(s.result.netProfitCents)}</td>
                    <td className="num">{pctFmt(s.result.netMarginPct)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="src">Scenarios scale your cost figures (conservative +15% and +5 pts contingency, optimistic −5%). Revenue is never changed.</p>
          </div>
        </div>
      </section>

      <section className="card" id="quotes">
        <h2>Supplier quotes</h2>
        <p className="muted small">
          Enter quotes you actually received. Nothing here is generated. “Use in calculator” only affects your math; it does not accept the quote with the supplier.
        </p>
        <div className="table-wrap">
          <table className="small">
            <thead>
              <tr>
                <th>Supplier</th>
                <th>For</th>
                <th className="num">Product</th>
                <th className="num">Shipping</th>
                <th className="num">Lead days</th>
                <th>Terms / expires</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {quotes.map((x) => (
                <tr key={x.id}>
                  <td>
                    {x.supplier}
                    <div className="src">{[x.website, x.email].filter(Boolean).join(" · ")}</div>
                  </td>
                  <td>{lineName(x.line_item_id)}</td>
                  <td className="num">{money(x.product_cost_cents === null ? null : Number(x.product_cost_cents))}</td>
                  <td className="num">{money(x.shipping_cents === null ? null : Number(x.shipping_cents))}</td>
                  <td className="num">{x.lead_days ?? "—"}</td>
                  <td>
                    {x.payment_terms ?? "—"}
                    {x.expires_on && <div className="src">expires {new Date(x.expires_on).toISOString().slice(0, 10)}</div>}
                  </td>
                  <td>
                    <form action={setQuoteStatus} className="inline-form">
                      <input type="hidden" name="id" value={id} />
                      <input type="hidden" name="quoteId" value={x.id} />
                      <select name="status" defaultValue={x.status}>
                        <option value="received">Received</option>
                        <option value="selected">Use in calculator</option>
                        <option value="rejected">Rejected</option>
                      </select>
                      <button>Save</button>
                    </form>
                  </td>
                </tr>
              ))}
              {!quotes.length && (
                <tr>
                  <td colSpan={7} className="muted">
                    No quotes recorded yet.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        {plan && (
          <div className="notice small" style={{ marginTop: 12 }}>
            <strong>Cheapest supplier combinations (line-item quotes only, $150 handling cost per extra supplier):</strong>
            {plan.uncovered.length > 0 && <div className="assumption">No quote yet for: {plan.uncovered.map(lineName).join(", ")}</div>}
            <ol>
              {plan.plans.map((p, i) => (
                <li key={i}>
                  {p.suppliers.map(supplierName).join(" + ")}: {money(p.totalCents)} (product {money(p.productCents)}, shipping {money(p.shippingCents)})
                </li>
              ))}
            </ol>
          </div>
        )}
        {planError && <p className="notice error small">{planError}</p>}

        <details style={{ marginTop: 12 }}>
          <summary>Record a quote you received</summary>
          <form action={addQuote} className="filters" style={{ marginTop: 12 }}>
            <input type="hidden" name="id" value={id} />
            <div><label>Supplier name *</label><input type="text" name="supplier" required /></div>
            <div><label>Website</label><input type="text" name="website" /></div>
            <div><label>Email</label><input type="email" name="email" /></div>
            <div><label>Phone</label><input type="text" name="phone" /></div>
            <div>
              <label>For line item</label>
              <select name="lineItem" defaultValue="">
                <option value="">Whole order</option>
                {lineItems.map((li) => (
                  <option key={li.id} value={li.id}>
                    {li.line_no ?? ""} {li.name ?? ""}
                  </option>
                ))}
              </select>
            </div>
            <div><label>Product cost, full qty ($)</label><input type="text" name="productCost" /></div>
            <div><label>Shipping ($)</label><input type="text" name="shipping" /></div>
            <div><label>Lead time (days)</label><input type="number" name="leadDays" /></div>
            <div><label>Min. order qty</label><input type="number" name="moq" /></div>
            <div><label>Payment terms</label><input type="text" name="terms" /></div>
            <div><label>Quote expires</label><input type="date" name="expires" /></div>
            <div><label>Notes</label><input type="text" name="notes" /></div>
            <div><button className="primary">Save quote</button></div>
          </form>
        </details>
      </section>

      <section className="card">
        <h2>Documents</h2>
        <ul className="clean small">
          {documents.map((d) => (
            <li key={d.id}>
              <a href={`/api/documents/${d.id}`}>{d.filename ?? d.url}</a> {d.state === "superseded" && <span className="pill">superseded</span>}{" "}
              <span className={`pill ${d.text_status === "ok" ? "good" : d.text_status === "pending" ? "" : "warn"}`}>{d.text_status}</span>{" "}
              <span className="muted">
                {d.size_bytes ? `${Math.round(d.size_bytes / 1024)} KB · ` : ""}fetched {formatInZone(d.fetched_at, "America/New_York")}
              </span>
              {d.error && <div className="assumption">{d.error}</div>}
            </li>
          ))}
          {!documents.length && <li className="muted">No documents downloaded yet.</li>}
        </ul>
      </section>

      <section className="card">
        <h2>SAM.gov version history</h2>
        <ul className="clean small">
          {versions.map((v) => (
            <li key={v.version_no}>
              <strong>Version {v.version_no}</strong> <span className="muted">seen {formatInZone(v.fetched_at, "America/New_York")}</span>
              {v.changes?.length > 0 && (
                <ul>
                  {v.changes.map((c, i) => (
                    <li key={i} className={c.critical ? "assumption" : ""}>
                      {c.field}: {JSON.stringify(c.before)} → {JSON.stringify(c.after)}
                    </li>
                  ))}
                </ul>
              )}
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
