import Link from "next/link";
import { q } from "@/lib/db";
import { formatInZone } from "@/lib/deadlines/parse";
import { requireOwner } from "@/lib/session";

export const dynamic = "force-dynamic";
const et = (d: Date) => formatInZone(d, "America/New_York");

export default async function ActivityPage() {
  await requireOwner();
  const [log, errors, jobs, calls] = await Promise.all([
    q<{ id: string; at: Date; actor: string; action: string; opportunity_id: string | null; detail: Record<string, unknown> }>("select * from activity_log order by at desc limit 300"),
    q<{ id: string; at: Date; module: string; message: string; context: Record<string, unknown> }>("select * from errors order by at desc limit 100"),
    q<{ id: string; kind: string; opportunity_id: string | null; status: string; attempts: number; run_after: Date; last_error: string | null }>(
      "select * from jobs where status <> 'done' order by run_after limit 100",
    ),
    q<{ at: Date; http_status: number | null; total_records: number | null; returned: number | null; error: string | null; params: Record<string, unknown> }>(
      "select * from sam_api_calls order by at desc limit 30",
    ),
  ]);
  return (
    <div className="stack">
      <h1 style={{ fontSize: 28 }}>Activity</h1>
      <section className="card small">
        <h2>Pending and failed jobs ({jobs.length})</h2>
        <table>
          <thead><tr><th>Job</th><th>Opportunity</th><th>Status</th><th>Attempts</th><th>Next run</th><th>Last error</th></tr></thead>
          <tbody>
            {jobs.map((j) => (
              <tr key={j.id}>
                <td>{j.kind}</td>
                <td>{j.opportunity_id && <Link href={`/opportunities/${j.opportunity_id}`}>open</Link>}</td>
                <td>{j.status}</td>
                <td>{j.attempts}</td>
                <td>{et(j.run_after)}</td>
                <td className="assumption">{j.last_error}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
      <section className="card small">
        <h2>Errors</h2>
        <ul className="clean">
          {errors.map((e) => (
            <li key={e.id}>
              <span className="muted">{et(e.at)}</span> <strong>{e.module}</strong>: {e.message}
              {Object.keys(e.context ?? {}).length > 0 && <div className="src">{JSON.stringify(e.context)}</div>}
            </li>
          ))}
          {!errors.length && <li className="muted">No errors recorded.</li>}
        </ul>
      </section>
      <section className="card small">
        <h2>SAM.gov API calls</h2>
        <table>
          <thead><tr><th>When</th><th>HTTP</th><th>Total</th><th>Returned</th><th>Error</th></tr></thead>
          <tbody>
            {calls.map((c, i) => (
              <tr key={i}>
                <td>{et(c.at)}</td>
                <td>{c.http_status ?? "—"}</td>
                <td>{c.total_records ?? "—"}</td>
                <td>{c.returned ?? "—"}</td>
                <td className="assumption">{c.error}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
      <section className="card small">
        <h2>Activity log</h2>
        <ul className="clean">
          {log.map((l) => (
            <li key={l.id}>
              <span className="muted">{et(l.at)}</span> <span className="pill">{l.actor}</span> {l.action}{" "}
              {l.opportunity_id && <Link href={`/opportunities/${l.opportunity_id}`}>open</Link>}
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
