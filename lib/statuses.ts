export const STATUSES = ["new", "analyzed", "pursuing", "awaiting_quotes", "quotes_received", "bid_ready", "bid_submitted", "won", "lost", "passed"] as const;
export type Status = (typeof STATUSES)[number];

export const STATUS_LABELS: Record<Status, string> = {
  new: "New",
  analyzed: "Analyzed",
  pursuing: "Pursuing",
  awaiting_quotes: "Awaiting supplier quotes",
  quotes_received: "Supplier pricing received",
  bid_ready: "Ready for bid preparation",
  bid_submitted: "Bid submitted",
  won: "Won",
  lost: "Lost",
  passed: "Passed (not pursuing)",
};
