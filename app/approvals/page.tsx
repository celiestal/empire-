import Link from "next/link";
import { decideApprovalAction } from "@/app/actions";
import { q } from "@/lib/db";
import { formatInZone } from "@/lib/deadlines/parse";
import { requireOwner } from "@/lib/session";

export const dynamic = "force-dynamic";

export default async function ApprovalsPage() {
  await requireOwner();
  const rows = await q<{ id: string; kind: string; summary: string; payload: Record<string, unknown>; opportunity_id: string | null; status: string; requested_at: Date; decided_at: Date | null }>(
    "select * from approvals order by (status = 'pending') desc, requested_at desc limit 200",
  );
  return (
    <div className="stack">
      <h1 style={{ fontSize: 28 }}>Approvals</h1>
      <p className="muted small">
        Every supplier email, bid submission, quote acceptance, order, payment or signature must be approved here first. An approval covers exactly the content shown: if anything changes, a new approval is needed.
      </p>
      <ul className="clean">
        {rows.map((a) => (
          <li key={a.id} className="card small">
            <div className="row">
              <span className="pill">{a.kind.replace(/_/g, " ")}</span>
              <span className={`pill ${a.status === "approved" ? "good" : a.status === "rejected" ? "bad" : "warn"}`}>{a.status}</span>
              <strong>{a.summary}</strong>
              {a.opportunity_id && <Link href={`/opportunities/${a.opportunity_id}`}>opportunity</Link>}
              <span className="muted">requested {formatInZone(a.requested_at, "America/New_York")}</span>
            </div>
            <pre>{JSON.stringify(a.payload, null, 2)}</pre>
            {a.status === "pending" && (
              <form action={decideApprovalAction} className="row">
                <input type="hidden" name="approvalId" value={a.id} />
                <button name="decision" value="approve" className="good">Approve exactly this</button>
                <button name="decision" value="reject" className="danger">Reject</button>
              </form>
            )}
          </li>
        ))}
        {!rows.length && <li className="muted">Nothing waiting. Supplier email drafting arrives in a later stage.</li>}
      </ul>
    </div>
  );
}
