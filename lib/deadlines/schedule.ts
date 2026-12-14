/** Alert times and internal back-scheduled deadlines. All pure functions. */

export const DEFAULT_ALERT_OFFSETS_HOURS = [336, 168, 72, 24, 6];
export const URGENT_WINDOW_HOURS = 14 * 24;

export interface AlertSlot {
  offsetHours: number;
  fireAt: Date;
}

export function alertSlots(due: Date, offsetsHours: number[] = DEFAULT_ALERT_OFFSETS_HOURS): AlertSlot[] {
  return [...new Set(offsetsHours)]
    .filter((h) => h > 0)
    .sort((a, b) => b - a)
    .map((h) => ({ offsetHours: h, fireAt: new Date(due.getTime() - h * 3_600_000) }));
}

/** Alerts that should fire now: their time has come, the deadline hasn't passed, and they haven't fired. */
export function dueAlerts(slots: AlertSlot[], due: Date, now: Date, fired: Set<number>): AlertSlot[] {
  if (now >= due) return [];
  // Once a closer alert has fired, the earlier (larger-offset) ones are moot.
  const closestFired = Math.min(Infinity, ...fired);
  const ready = slots.filter((s) => s.fireAt <= now && !fired.has(s.offsetHours) && s.offsetHours < closestFired);
  // When several are overdue at once (e.g. a new opportunity due in 2 days), only the closest one matters.
  return ready.length ? [ready.reduce((a, b) => (a.offsetHours < b.offsetHours ? a : b))] : [];
}

export function isUrgent(due: Date | null, now: Date): boolean {
  return !!due && due > now && due.getTime() - now.getTime() < URGENT_WINDOW_HOURS * 3_600_000;
}

export function hoursLeft(due: Date | null, now: Date): number | null {
  return due ? (due.getTime() - now.getTime()) / 3_600_000 : null;
}

/** Internal steps that must finish before the bid deadline, counted back in hours. */
export const DEFAULT_INTERNAL_BEFORE_BID: Array<{ kind: string; label: string; hoursBefore: number }> = [
  { kind: "supplier_quotes_requested", label: "Supplier quote requests sent", hoursBefore: 240 },
  { kind: "supplier_quotes_due", label: "Supplier quotes and availability confirmed", hoursBefore: 120 },
  { kind: "pricing_decision", label: "Internal pricing decision", hoursBefore: 72 },
  { kind: "compliance_review", label: "Final compliance review", hoursBefore: 48 },
  { kind: "submission_prep", label: "Bid package ready", hoursBefore: 24 },
  { kind: "submit_target", label: "Submit bid (target, before the official deadline)", hoursBefore: 12 },
];

export interface InternalDeadline {
  kind: string;
  label: string;
  due: Date;
  problems: string[];
}

export function backSchedule(
  bidDue: Date,
  now: Date,
  steps = DEFAULT_INTERNAL_BEFORE_BID,
): InternalDeadline[] {
  const totalHours = Math.max(0, (bidDue.getTime() - now.getTime()) / 3_600_000);
  const maxBefore = Math.max(...steps.map((s) => s.hoursBefore));
  // If the plan doesn't fit in the time left, shrink every step by the same factor so the order holds.
  const scale = Math.min(1, totalHours / maxBefore);
  const out: InternalDeadline[] = steps.map((s) => ({
    kind: s.kind,
    label: s.label,
    due: new Date(bidDue.getTime() - s.hoursBefore * scale * 3_600_000),
    problems: scale < 1 ? [`Compressed to ${Math.round(scale * 100)}% of the normal lead time: less time is left than the plan needs.`] : [],
  }));
  return out;
}

/**
 * Latest day to place the supplier order so goods arrive by the delivery date.
 * Lead and transit days are assumptions until a supplier confirms them.
 */
export function supplierOrderDeadline(
  deliveryDue: Date,
  opts: { leadDays?: number | null; transitDays?: number | null; bufferDays?: number },
): { due: Date; assumptions: string[] } {
  const assumptions: string[] = [];
  const lead = opts.leadDays ?? (assumptions.push("Supplier lead time assumed 10 days (no quote yet)."), 10);
  const transit = opts.transitDays ?? (assumptions.push("Shipping time assumed 5 days (no quote yet)."), 5);
  const buffer = opts.bufferDays ?? 3;
  return { due: new Date(deliveryDue.getTime() - (lead + transit + buffer) * 86_400_000), assumptions };
}
