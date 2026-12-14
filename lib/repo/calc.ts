import { q, q1 } from "@/lib/db";
import { profit, ZERO_COSTS, type CostInputs } from "@/lib/calc/profit";

/** Owner-entered calculator inputs, stored per opportunity in cents. */
export type StoredCalcInputs = Partial<Omit<CostInputs, "productCents" | "supplierShippingCents">> & {
  manualProductCents?: number;
  manualShippingCents?: number;
};

/** Combines the owner's inputs with the quotes marked "selected". */
export async function costInputsFor(opportunityId: string): Promise<CostInputs> {
  const row = await q1<{ calc_inputs: StoredCalcInputs }>("select calc_inputs from opportunities where id = $1", [opportunityId]);
  const ci = row?.calc_inputs ?? {};
  const sums = await q1<{ p: string | null; s: string | null }>(
    "select sum(product_cost_cents) as p, sum(shipping_cents) as s from quotes where opportunity_id = $1 and status = 'selected'",
    [opportunityId],
  );
  return {
    ...ZERO_COSTS,
    revenueCents: ci.revenueCents ?? null,
    productCents: Number(sums?.p ?? 0) + (ci.manualProductCents ?? 0),
    supplierShippingCents: Number(sums?.s ?? 0) + (ci.manualShippingCents ?? 0),
    freightCents: ci.freightCents ?? 0,
    packagingCents: ci.packagingCents ?? 0,
    insuranceCents: ci.insuranceCents ?? 0,
    adminCents: ci.adminCents ?? 0,
    subcontractCents: ci.subcontractCents ?? 0,
    otherCents: ci.otherCents ?? 0,
    contingencyPct: ci.contingencyPct ?? 0.05,
  };
}

export async function saveCalcInputs(opportunityId: string, inputs: StoredCalcInputs) {
  await q("update opportunities set calc_inputs = $2 where id = $1", [opportunityId, JSON.stringify(inputs)]);
}

/** Profit using real numbers only: null margin until there is both a price and a cost. */
export async function currentProfit(opportunityId: string) {
  const inputs = await costInputsFor(opportunityId);
  const hasCost = inputs.productCents > 0;
  const r = profit(inputs);
  return { inputs, result: r, known: hasCost && inputs.revenueCents !== null };
}
