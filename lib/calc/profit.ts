/**
 * Profitability math. All money is in integer cents to avoid rounding drift.
 * Contingency is a percentage added on top of all costs.
 */

export interface CostInputs {
  /** Government revenue, if known (award value or our bid price). Null means unknown: never invented. */
  revenueCents: number | null;
  productCents: number;
  supplierShippingCents: number;
  freightCents: number;
  packagingCents: number;
  insuranceCents: number;
  adminCents: number;
  subcontractCents: number;
  otherCents: number;
  /** e.g. 0.05 for 5% */
  contingencyPct: number;
}

export const ZERO_COSTS: CostInputs = {
  revenueCents: null,
  productCents: 0,
  supplierShippingCents: 0,
  freightCents: 0,
  packagingCents: 0,
  insuranceCents: 0,
  adminCents: 0,
  subcontractCents: 0,
  otherCents: 0,
  contingencyPct: 0,
};

export interface ProfitResult {
  /** Product + supplier shipping + freight + packaging. */
  directCostCents: number;
  /** Insurance + admin + subcontracting + other. */
  overheadCents: number;
  contingencyCents: number;
  totalCostCents: number;
  /** The price at which profit is exactly zero. */
  breakEvenCents: number;
  grossProfitCents: number | null;
  netProfitCents: number | null;
  grossMarginPct: number | null;
  netMarginPct: number | null;
}

export function profit(i: CostInputs): ProfitResult {
  const direct = i.productCents + i.supplierShippingCents + i.freightCents + i.packagingCents;
  const overhead = i.insuranceCents + i.adminCents + i.subcontractCents + i.otherCents;
  const contingency = Math.round((direct + overhead) * i.contingencyPct);
  const total = direct + overhead + contingency;
  const rev = i.revenueCents;
  return {
    directCostCents: direct,
    overheadCents: overhead,
    contingencyCents: contingency,
    totalCostCents: total,
    breakEvenCents: total,
    grossProfitCents: rev === null ? null : rev - direct,
    netProfitCents: rev === null ? null : rev - total,
    grossMarginPct: rev ? (rev - direct) / rev : null,
    netMarginPct: rev ? (rev - total) / rev : null,
  };
}

/** Lowest price that still earns `marginPct` net margin on revenue. */
export function minBidForMargin(totalCostCents: number, marginPct: number): number {
  if (marginPct >= 1) throw new Error("Margin must be below 100%");
  return Math.ceil(totalCostCents / (1 - marginPct));
}

/**
 * Highest product cost (from the supplier) that still leaves `marginPct` net margin,
 * given everything else stays the same.
 */
export function maxProductCost(i: CostInputs, revenueCents: number, marginPct: number): number {
  const allowedTotal = revenueCents * (1 - marginPct);
  const others =
    i.supplierShippingCents + i.freightCents + i.packagingCents + i.insuranceCents + i.adminCents + i.subcontractCents + i.otherCents;
  return Math.floor(allowedTotal / (1 + i.contingencyPct) - others);
}

/** Highest supplier shipping cost that still leaves `marginPct` net margin. */
export function maxShippingCost(i: CostInputs, revenueCents: number, marginPct: number): number {
  const allowedTotal = revenueCents * (1 - marginPct);
  const others =
    i.productCents + i.freightCents + i.packagingCents + i.insuranceCents + i.adminCents + i.subcontractCents + i.otherCents;
  return Math.floor(allowedTotal / (1 + i.contingencyPct) - others);
}

export const TARGET_MARGINS = [0.1, 0.15, 0.2, 0.25];

export interface MarginRow {
  marginPct: number;
  minBidCents: number;
  maxProductCostCents: number | null;
}

/** When revenue is unknown: what to bid for each margin. When known: the most we can pay the supplier. */
export function marginTable(i: CostInputs, margins = TARGET_MARGINS): MarginRow[] {
  const p = profit(i);
  return margins.map((m) => ({
    marginPct: m,
    minBidCents: minBidForMargin(p.totalCostCents, m),
    maxProductCostCents: i.revenueCents === null ? null : maxProductCost(i, i.revenueCents, m),
  }));
}

export interface Scenario {
  name: "conservative" | "moderate" | "optimistic";
  inputs: CostInputs;
  result: ProfitResult;
  assumptions: string[];
}

/**
 * Three views of the same opportunity. These multiply OUR cost estimates; they never invent revenue.
 * Conservative: costs 15% higher, contingency +5 points. Optimistic: costs 5% lower.
 */
export function scenarios(base: CostInputs): Scenario[] {
  const mk = (name: Scenario["name"], costMult: number, contingencyAdd: number, note: string): Scenario => {
    const s = (c: number) => Math.round(c * costMult);
    const inputs: CostInputs = {
      ...base,
      productCents: s(base.productCents),
      supplierShippingCents: s(base.supplierShippingCents),
      freightCents: s(base.freightCents),
      packagingCents: s(base.packagingCents),
      insuranceCents: s(base.insuranceCents),
      adminCents: s(base.adminCents),
      subcontractCents: s(base.subcontractCents),
      otherCents: s(base.otherCents),
      contingencyPct: Math.max(0, base.contingencyPct + contingencyAdd),
    };
    return { name, inputs, result: profit(inputs), assumptions: [note] };
  };
  return [
    mk("conservative", 1.15, 0.05, "All costs 15% above the entered figures; contingency +5 points."),
    mk("moderate", 1, 0, "Costs as entered."),
    mk("optimistic", 0.95, 0, "All costs 5% below the entered figures (e.g. a volume discount)."),
  ];
}
