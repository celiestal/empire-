import { describe, expect, it } from "vitest";
import { marginTable, maxProductCost, maxShippingCost, minBidForMargin, profit, scenarios, ZERO_COSTS, type CostInputs } from "@/lib/calc/profit";
import { optimizeSourcing, packagesNeeded } from "@/lib/calc/optimizer";

// The owner's illustrative example (not real contract data): revenue $25,000.
const base = (product: number, shipping: number): CostInputs => ({
  ...ZERO_COSTS,
  revenueCents: 2_500_000,
  productCents: product,
  supplierShippingCents: shipping,
  freightCents: 100_000,
  packagingCents: 20_000,
  otherCents: 30_000,
});

describe("profit", () => {
  it("supplier A: $11,000 + $1,200 shipping", () => {
    const r = profit(base(1_100_000, 120_000));
    expect(r.totalCostCents).toBe(1_370_000);
    expect(r.netProfitCents).toBe(1_130_000);
    expect(r.netMarginPct).toBeCloseTo(0.452, 6);
    expect(r.grossProfitCents).toBe(2_500_000 - 1_340_000);
    expect(r.breakEvenCents).toBe(1_370_000);
  });

  it("supplier B: $12,500 + $500 shipping", () => {
    const r = profit(base(1_250_000, 50_000));
    expect(r.totalCostCents).toBe(1_450_000);
    expect(r.netProfitCents).toBe(1_050_000);
  });

  it("applies contingency to all costs", () => {
    const r = profit({ ...base(1_100_000, 120_000), contingencyPct: 0.1 });
    expect(r.contingencyCents).toBe(137_000);
    expect(r.totalCostCents).toBe(1_507_000);
  });

  it("never invents revenue", () => {
    const r = profit({ ...base(1_100_000, 120_000), revenueCents: null });
    expect(r.netProfitCents).toBeNull();
    expect(r.netMarginPct).toBeNull();
    expect(marginTable({ ...base(1_100_000, 120_000), revenueCents: null })[0].maxProductCostCents).toBeNull();
  });

  it("min bid for a margin", () => {
    expect(minBidForMargin(1_370_000, 0.2)).toBe(1_712_500);
    expect(() => minBidForMargin(100, 1)).toThrow();
  });

  it("max product and shipping cost round-trip to the target margin", () => {
    const i = { ...base(1_100_000, 120_000), contingencyPct: 0.05 };
    const maxP = maxProductCost(i, 2_500_000, 0.2);
    const atMax = profit({ ...i, productCents: maxP });
    expect(atMax.netMarginPct!).toBeGreaterThanOrEqual(0.2 - 1e-6);
    expect(profit({ ...i, productCents: maxP + 100 }).netMarginPct!).toBeLessThan(0.2);
    const maxS = maxShippingCost(i, 2_500_000, 0.2);
    expect(profit({ ...i, supplierShippingCents: maxS }).netMarginPct!).toBeGreaterThanOrEqual(0.2 - 1e-6);
  });

  it("scenarios order conservative < moderate < optimistic profit", () => {
    const [c, m, o] = scenarios(base(1_100_000, 120_000));
    expect(c.result.netProfitCents!).toBeLessThan(m.result.netProfitCents!);
    expect(m.result.netProfitCents!).toBeLessThan(o.result.netProfitCents!);
    expect(m.result.totalCostCents).toBe(1_370_000);
  });
});

describe("optimizeSourcing", () => {
  const items = [
    { lineItemId: "L1", quantity: 100 },
    { lineItemId: "L2", quantity: 50 },
  ];
  it("prefers one supplier unless splitting saves more than the complexity cost", () => {
    const quotes = [
      { supplierId: "A", lineItemId: "L1", productCents: 100_000 },
      { supplierId: "A", lineItemId: "L2", productCents: 50_000 },
      { supplierId: "B", lineItemId: "L1", productCents: 95_000 },
      { supplierId: "B", lineItemId: "L2", productCents: 70_000 },
    ];
    const ship = [
      { supplierId: "A", shippingCents: 10_000 },
      { supplierId: "B", shippingCents: 2_000 },
    ];
    const { plans } = optimizeSourcing(items, quotes, ship, { perExtraSupplierCents: 15_000 });
    expect(plans[0].suppliers).toEqual(["A"]);
    expect(plans[0].totalCents).toBe(160_000);
    const cheapSplit = optimizeSourcing(items, quotes, ship, { perExtraSupplierCents: 0 });
    expect(cheapSplit.plans[0].suppliers.sort()).toEqual(["A", "B"]);
    expect(cheapSplit.plans[0].assignment).toEqual({ L1: "B", L2: "A" });
  });

  it("reports items no supplier can cover", () => {
    const { uncovered } = optimizeSourcing(items, [{ supplierId: "A", lineItemId: "L1", productCents: 1, available: 10 }], []);
    expect(uncovered).toEqual(["L1", "L2"]);
  });

  it("computes packages and overage", () => {
    expect(packagesNeeded(1000, 12)).toEqual({ packages: 84, overage: 8 });
    expect(packagesNeeded(10, null)).toEqual({ packages: null, overage: null });
  });
});
