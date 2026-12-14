export const money = (cents: number | null | undefined) =>
  cents === null || cents === undefined ? "—" : (cents / 100).toLocaleString("en-US", { style: "currency", currency: "USD" });

export const pctFmt = (p: number | null | undefined) => (p === null || p === undefined ? "—" : `${(p * 100).toFixed(1)}%`);

export function priorityClass(p: string | null | undefined) {
  if (!p) return "";
  if (p.startsWith("HIGH")) return "high";
  if (p.startsWith("MEDIUM")) return "medium";
  if (p.startsWith("LOW")) return "low";
  return "dnp";
}

export function daysLeft(due: Date | string | null, now = new Date()) {
  if (!due) return null;
  return (new Date(due).getTime() - now.getTime()) / 86_400_000;
}

export function daysLabel(d: number | null) {
  if (d === null) return "unknown";
  if (d < 0) return "passed";
  if (d < 1) return `${Math.round(d * 24)}h left`;
  return `${Math.floor(d)}d left`;
}
