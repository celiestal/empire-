import { createHash } from "node:crypto";
import { newId, q, q1 } from "@/lib/db";
import { logActivity } from "@/lib/log";
import { stableStringify } from "@/lib/sam/normalize";

/**
 * Actions that commit the business (send an email, submit a bid, accept a quote, place an order,
 * pay) never run directly. They become an approval showing exactly what will happen. Approval
 * is tied to a hash of the payload: if anything changes after approval, it must be approved again.
 */
export type ApprovalKind = "send_email" | "submit_bid" | "accept_quote" | "place_order" | "payment" | "sign";

export const hashPayload = (payload: unknown) => createHash("sha256").update(stableStringify(payload)).digest("hex");

export async function requestApproval(kind: ApprovalKind, summary: string, payload: Record<string, unknown>, opportunityId: string | null) {
  const id = newId("apr");
  await q("insert into approvals (id, kind, summary, payload, payload_hash, opportunity_id) values ($1,$2,$3,$4,$5,$6)", [
    id,
    kind,
    summary,
    JSON.stringify(payload),
    hashPayload(payload),
    opportunityId,
  ]);
  await logActivity("system", `Approval requested: ${summary}`, opportunityId, { approvalId: id, kind });
  return id;
}

export async function decideApproval(id: string, approve: boolean) {
  const a = await q1<{ status: string; summary: string; opportunity_id: string | null }>("select status, summary, opportunity_id from approvals where id = $1", [id]);
  if (!a || a.status !== "pending") throw new Error("This approval is not pending.");
  await q("update approvals set status = $2, decided_at = now() where id = $1", [id, approve ? "approved" : "rejected"]);
  await logActivity("owner", `${approve ? "Approved" : "Rejected"}: ${a.summary}`, a.opportunity_id, { approvalId: id });
}

/** Called by an executor right before acting: the payload must be exactly what was approved. */
export async function assertApproved(id: string, payload: Record<string, unknown>) {
  const a = await q1<{ status: string; payload_hash: string }>("select status, payload_hash from approvals where id = $1", [id]);
  if (!a || a.status !== "approved") throw new Error("Not approved.");
  if (a.payload_hash !== hashPayload(payload)) throw new Error("The action changed after it was approved; approve it again.");
}
