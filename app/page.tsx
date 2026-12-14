import Link from "next/link";
import { runNow } from "@/app/actions";
import { q } from "@/lib/db";
import { formatInZone } from "@/lib/deadlines/parse";
import { aiConfigured } from "@/lib/extraction/extract";
import { profit } from "@/lib/calc/profit";
import { costInputsFor } from "@/lib/repo/calc";
import { getSettings, samCallsToday } from "@/lib/repo/settings";
import { samApiKey } from "@/lib/sam/budget";
import type { ScoreResult } from "@/lib/scoring/score";
import { daysLabel, daysLeft, money, priorityClass } from "@/lib/format";
import { requireOwner } from "@/lib/session";
import { STATUS_LABELS, type Status } from "@/lib/statuses";

export const dynamic = "force-dynamic";

interface Row {
  id: string;
  title: string;
  solicitation_number: string | null;
  department: string | null;
  subtier: string | null;
  agency_path: string | null;
  category: string | null;
  set_aside_code: string | null;
  notice_type: string | null;
  status: Status;
  priority: string | null;
  score: (ScoreResult & { redFlags?: unknown[] }) | null;
  needs_human_review: boolean;
  unacknowledged_changes: boolean;
  active: boolean | null;
  bid_due: Date | null;
  bid_tz: string | null;
  delivery_due: Date | null;
  calc_inputs: { revenueCents?: number | null };
  quotes: string;
  requested: string;
}

type Filters = Partial<Record<"agency" | "category" | "setAside" | "priority" | "minScore" | "dueWithin" | "deliveryWithin" | "minProfit" | "minSize" | "difficulty" | "status" | "show", string>>;

export default async function Dashboard({ searchParams }: { searchParams: Promise<Filters & { ran?: string }> }) {
  await requireOwner();
  const f = await searchParams;
  const now = new Date();
  const [rows, settings, callsToday, alerts, errors, failedJobs] = await Promise.all([
    q<Row>(
      `select o.id, o.title, o.solicitation_number, o.department, o.subtier, o.agency_path, o.category, o.set_aside_code, o.notice_type,
              o.status, o.priority, o.score, o.needs_human_review, o.unacknowledged_changes, o.active, o.calc_inputs,
              b.due_utc as bid_due, b.timezone as bid_tz, d.due_utc as delivery_due,
              (select count(*) from quotes qu where qu.opportunity_id = o.id and qu.status in ('received','selected')) as quotes,
              (select count(*) from quotes qu where qu.opportunity_id = o.id and qu.status = 'requested') as requested
         from opportunities o
         left join deadlines b on b.opportunity_id = o.id and b.kind = 'bid_submission'
         left join deadlines d on d.opportunity_id = o.id and d.kind = 'delivery'
        order by o.first_seen_at desc`,
    ),
    getSettings(),
    samCallsToday(),
    q<{ opportunity_id: string; action: string; at: Date }>("select opportunity_id, action, at from activity_log where action like 'Deadline alert:%' and at > now() - interval '3 days' order by at desc limit 10"),
    q<{ module: string; message: string; at: Date }>("select module, message, at from errors where not resolved and at > now() - interval '7 days' order by at desc limit 8"),
    q<{ n: string }>("select count(*) as n from jobs where status = 'failed'"),
  ]);

  // Profit is only shown where both a price and a cost exist.
  const money_ = new Map<string, { revenue: number | null; net: number | null }>();
  for (const r of rows) {
    if (r.calc_inputs?.revenueCents == null) continue;
    const ci = await costInputsFor(r.id);
    const p = profit(ci);
    money_.set(r.id, { revenue: ci.revenueCents, net: ci.productCents > 0 ? p.netProfitCents : null });
  }

  const open = (r: Row) => r.active !== false && (!r.bid_due || new Date(r.bid_due) > now) && !["won", "lost", "passed"].includes(r.status);
  const stats = [
    ["Opportunities discovered", rows.length],
    ["Active", rows.filter(open).length],
    ["High priority", rows.filter((r) => open(r) && r.priority === "HIGH PRIORITY").length],
    ["Deadline within 14 days", rows.filter((r) => open(r) && r.bid_due && daysLeft(r.bid_due, now)! < 14).length],
    ["Awaiting supplier quotes", rows.filter((r) => r.status === "awaiting_quotes").length],
    ["With supplier pricing", rows.filter((r) => Number(r.quotes) > 0).length],
    ["Ready for bid preparation", rows.filter((r) => r.status === "bid_ready").length],
    ["Potential revenue (priced)", money([...money_.values()].reduce((s, m) => s + (m.revenue ?? 0), 0))],
    ["Potential net profit (priced)", money([...money_.values()].reduce((s, m) => s + (m.net ?? 0), 0))],
    ["Won / committed", rows.filter((r) => r.status === "won").length],
    ["Outstanding supplier responses", rows.reduce((s, r) => s + Number(r.requested), 0)],
    ["Needs human review", rows.filter((r) => open(r) && r.needs_human_review).length],
  ] as const;

  const cat = (k: string) => r_score(k);
  function r_score(k: string) {
    return (r: Row) => r.score?.categories.find((c) => c.key === k)?.score ?? null;
  }
  const feasibility = cat("feasibility");
  const filtered = rows.filter((r) => {
    if (f.show !== "all" && !open(r)) return false;
    if (f.agency && !(r.agency_path ?? "").toLowerCase().includes(f.agency.toLowerCase())) return false;
    if (f.category && r.category !== f.category) return false;
    if (f.setAside && (r.set_aside_code ?? "none") !== f.setAside) return false;
    if (f.priority && r.priority !== f.priority) return false;
    if (f.status && r.status !== f.status) return false;
    if (f.minScore && (r.score?.total ?? -1) < Number(f.minScore)) return false;
    if (f.dueWithin && !(r.bid_due && daysLeft(r.bid_due, now)! <= Number(f.dueWithin))) return false;
    if (f.deliveryWithin && !(r.delivery_due && daysLeft(r.delivery_due, now)! <= Number(f.deliveryWithin))) return false;
    if (f.minProfit && !((money_.get(r.id)?.net ?? -Infinity) >= Number(f.minProfit) * 100)) return false;
    if (f.minSize && !((money_.get(r.id)?.revenue ?? -Infinity) >= Number(f.minSize) * 100)) return false;
    if (f.difficulty) {
      const s = feasibility(r);
      if (s === null) return false;
      if (f.difficulty === "easy" && s < 70) return false;
      if (f.difficulty === "moderate" && (s < 40 || s >= 70)) return false;
      if (f.difficulty === "hard" && s >= 40) return false;
    }
    return true;
  });
  const order = ["HIGH PRIORITY", "MEDIUM PRIORITY", "LOW PRIORITY", "DO NOT PURSUE"];
  filtered.sort((a, b) => order.indexOf(a.priority ?? "") - order.indexOf(b.priority ?? "") || (b.score?.total ?? 0) - (a.score?.total ?? 0));

  const categories = [...new Set(rows.map((r) => r.category).filter(Boolean))].sort() as string[];
  const setAsides = [...new Set(rows.map((r) => r.set_aside_code ?? "none"))].sort();
  const problems: string[] = [];
  if (!samApiKey()) problems.push("SAM_API_KEY is not set, so discovery can't run. Get a key on SAM.gov under Account Details.");
  if (!aiConfigured()) problems.push("ANTHROPIC_API_KEY is not set, so requirements are not extracted from documents.");
  if (settings.killSwitch) problems.push("The kill switch is on: scheduled discovery and analysis are paused (Settings).");
  if (!settings.businessProfile.samRegistered) problems.push("Business profile says SAM.gov registration isn't active yet, so solicitations are marked DO NOT PURSUE until it is (Settings).");

  return (
    <>
      <div className="row" style={{ justifyContent: "space-between" }}>
        <h1>Opportunities</h1>
        <form action={runNow}>
          <button className="primary">Search SAM.gov now</button>
        </form>
      </div>
      <p className="muted small">
        SAM.gov calls today: {callsToday} of {settings.samDailyCallBudget}. Last sweep:{" "}
        {settings.searchProfile.lastSweepAt ? formatInZone(settings.searchProfile.lastSweepAt, "America/New_York") : "never"}.
      </p>
      {f.ran && <p className="notice ok small">Run finished: {f.ran}</p>}
      {problems.map((p) => (
        <p key={p} className="notice error small">
          {p}
        </p>
      ))}
      {Number(failedJobs[0]?.n ?? 0) > 0 && <p className="notice error small">{failedJobs[0].n} background jobs failed after 5 attempts. See Activity.</p>}

      {alerts.length > 0 && (
        <section className="card">
          <h3>Deadline alerts</h3>
          <ul className="clean small">
            {alerts.map((a, i) => (
              <li key={i}>
                <Link href={`/opportunities/${a.opportunity_id}`}>{a.action}</Link> <span className="muted">({formatInZone(a.at, "America/New_York")})</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="stats">
        {stats.map(([l, n]) => (
          <div className="stat" key={l}>
            <div className="n">{n}</div>
            <div className="l">{l}</div>
          </div>
        ))}
      </section>

      <section className="card">
        <form className="filters" method="get">
          <div>
            <label>Agency contains</label>
            <input type="text" name="agency" defaultValue={f.agency} />
          </div>
          <div>
            <label>Product category</label>
            <select name="category" defaultValue={f.category ?? ""}>
              <option value="">Any</option>
              {categories.map((c) => (
                <option key={c}>{c}</option>
              ))}
            </select>
          </div>
          <div>
            <label>Set-aside</label>
            <select name="setAside" defaultValue={f.setAside ?? ""}>
              <option value="">Any</option>
              {setAsides.map((c) => (
                <option key={c}>{c}</option>
              ))}
            </select>
          </div>
          <div>
            <label>Priority</label>
            <select name="priority" defaultValue={f.priority ?? ""}>
              <option value="">Any</option>
              {order.map((c) => (
                <option key={c}>{c}</option>
              ))}
            </select>
          </div>
          <div>
            <label>Status</label>
            <select name="status" defaultValue={f.status ?? ""}>
              <option value="">Any</option>
              {Object.entries(STATUS_LABELS).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label>Min score</label>
            <input type="number" name="minScore" defaultValue={f.minScore} />
          </div>
          <div>
            <label>Bid due within (days)</label>
            <input type="number" name="dueWithin" defaultValue={f.dueWithin} />
          </div>
          <div>
            <label>Delivery due within (days)</label>
            <input type="number" name="deliveryWithin" defaultValue={f.deliveryWithin} />
          </div>
          <div>
            <label>Min net profit ($)</label>
            <input type="number" name="minProfit" defaultValue={f.minProfit} />
          </div>
          <div>
            <label>Min contract size ($)</label>
            <input type="number" name="minSize" defaultValue={f.minSize} />
          </div>
          <div>
            <label>Fulfillment difficulty</label>
            <select name="difficulty" defaultValue={f.difficulty ?? ""}>
              <option value="">Any</option>
              <option value="easy">Easy</option>
              <option value="moderate">Moderate</option>
              <option value="hard">Hard</option>
            </select>
          </div>
          <div>
            <label>Show</label>
            <select name="show" defaultValue={f.show ?? "open"}>
              <option value="open">Open only</option>
              <option value="all">All, incl. closed</option>
            </select>
          </div>
          <div className="row">
            <button className="primary">Filter</button>
            <Link className="btn" href="/">
              Clear
            </Link>
          </div>
        </form>
      </section>

      <section className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Priority</th>
              <th className="num">Score</th>
              <th>Opportunity</th>
              <th>Agency</th>
              <th>Category</th>
              <th>Set-aside</th>
              <th>Bid due</th>
              <th>Status</th>
              <th className="num">Net profit</th>
            </tr>
          </thead>
          <tbody>
            {filtered.map((r) => {
              const d = daysLeft(r.bid_due, now);
              return (
                <tr key={r.id}>
                  <td>
                    <span className={`pill ${priorityClass(r.priority)}`}>{r.priority ?? "Not scored"}</span>
                    {r.needs_human_review && (
                      <div>
                        <span className="pill warn">Needs review</span>
                      </div>
                    )}
                    {r.unacknowledged_changes && (
                      <div>
                        <span className="pill bad">Changed</span>
                      </div>
                    )}
                  </td>
                  <td className="num">{r.score?.total ?? "—"}</td>
                  <td>
                    <Link href={`/opportunities/${r.id}`}>{r.title}</Link>
                    <div className="src">
                      {r.solicitation_number ?? "no solicitation #"} · {r.notice_type}
                    </div>
                  </td>
                  <td className="small">{r.subtier ?? r.department}</td>
                  <td className="small">{r.category ?? "—"}</td>
                  <td className="small">{r.set_aside_code ?? "none"}</td>
                  <td className="small">
                    {r.bid_due ? formatInZone(r.bid_due, r.bid_tz) : "unknown"}
                    <div className={d !== null && d < 14 ? "pill bad" : "src"}>{daysLabel(d)}</div>
                  </td>
                  <td className="small">{STATUS_LABELS[r.status] ?? r.status}</td>
                  <td className="num">{money(money_.get(r.id)?.net ?? null)}</td>
                </tr>
              );
            })}
            {!filtered.length && (
              <tr>
                <td colSpan={9} className="muted">
                  No opportunities match. {rows.length === 0 && "Run a SAM.gov search to start."}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </section>

      {errors.length > 0 && (
        <section className="card">
          <h3>Recent errors</h3>
          <ul className="clean small">
            {errors.map((e, i) => (
              <li key={i}>
                <strong>{e.module}</strong>: {e.message} <span className="muted">({formatInZone(e.at, "America/New_York")})</span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}
