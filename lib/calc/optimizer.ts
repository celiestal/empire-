/**
 * Chooses which supplier to buy each line item from.
 * Every subset of suppliers is tried (exact for up to 12 suppliers); each extra supplier
 * adds a complexity cost (more orders, more shipments, more things to go wrong).
 */

export interface ItemNeed {
  lineItemId: string;
  quantity: number;
}

export interface SupplierQuote {
  supplierId: string;
  lineItemId: string;
  /** Price for the full quantity of this line item. */
  productCents: number;
  /** Minimum order quantity, if any. */
  moq?: number | null;
  /** Max quantity they can supply; null = enough. */
  available?: number | null;
}

export interface SupplierShipping {
  supplierId: string;
  /** Shipping for that supplier's whole order to the destination. */
  shippingCents: number;
}

export interface Plan {
  suppliers: string[];
  assignment: Record<string, string>;
  productCents: number;
  shippingCents: number;
  complexityCents: number;
  totalCents: number;
}

export function optimizeSourcing(
  items: ItemNeed[],
  quotes: SupplierQuote[],
  shipping: SupplierShipping[],
  opts: { perExtraSupplierCents?: number; maxSuppliers?: number; top?: number } = {},
): { plans: Plan[]; uncovered: string[] } {
  const penalty = opts.perExtraSupplierCents ?? 15_000;
  const suppliers = [...new Set(quotes.map((q) => q.supplierId))].sort();
  if (suppliers.length > (opts.maxSuppliers ?? 12)) throw new Error("Too many suppliers to compare exactly; narrow the list to 12.");
  const ship = new Map(shipping.map((s) => [s.supplierId, s.shippingCents]));
  const usable = quotes.filter((q) => {
    const need = items.find((i) => i.lineItemId === q.lineItemId);
    if (!need) return false;
    if (q.available != null && q.available < need.quantity) return false;
    return true;
  });
  const uncovered = items.filter((i) => !usable.some((q) => q.lineItemId === i.lineItemId)).map((i) => i.lineItemId);

  const plans: Plan[] = [];
  for (let mask = 1; mask < 1 << suppliers.length; mask++) {
    const set = suppliers.filter((_, i) => mask & (1 << i));
    const assignment: Record<string, string> = {};
    let product = 0;
    let ok = true;
    for (const item of items) {
      if (uncovered.includes(item.lineItemId)) continue;
      const best = usable
        .filter((q) => q.lineItemId === item.lineItemId && set.includes(q.supplierId))
        .sort((a, b) => a.productCents - b.productCents)[0];
      if (!best) {
        ok = false;
        break;
      }
      assignment[item.lineItemId] = best.supplierId;
      product += best.productCents;
    }
    if (!ok) continue;
    const used = [...new Set(Object.values(assignment))];
    if (used.length !== set.length) continue; // a subset with an unused supplier duplicates a smaller plan
    const shippingCents = used.reduce((s, id) => s + (ship.get(id) ?? 0), 0);
    const complexity = Math.max(0, used.length - 1) * penalty;
    plans.push({
      suppliers: used,
      assignment,
      productCents: product,
      shippingCents,
      complexityCents: complexity,
      totalCents: product + shippingCents + complexity,
    });
  }
  plans.sort((a, b) => a.totalCents - b.totalCents || a.suppliers.length - b.suppliers.length);
  return { plans: plans.slice(0, opts.top ?? 5), uncovered };
}

/** Units to buy when the product only comes in packs. */
export function packagesNeeded(quantity: number, unitsPerPackage: number | null): { packages: number | null; overage: number | null } {
  if (!unitsPerPackage || unitsPerPackage <= 0) return { packages: null, overage: null };
  const packages = Math.ceil(quantity / unitsPerPackage);
  return { packages, overage: packages * unitsPerPackage - quantity };
}
