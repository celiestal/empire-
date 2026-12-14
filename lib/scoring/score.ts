import type { RedFlagHit } from "./redflags";

/** Set-aside codes a business can bid on given its certifications. */
export const SET_ASIDE_NEEDS: Record<string, string | null> = {
  SBA: "small", SBP: "small", "8A": "8a", "8AN": "8a", HZC: "hubzone", HZS: "hubzone",
  SDVOSBC: "sdvosb", SDVOSBS: "sdvosb", WOSB: "wosb", WOSBSS: "wosb", EDWOSB: "edwosb", EDWOSBSS: "edwosb",
  VSA: "vosb", VSS: "vosb", LAS: "local", IEE: "iee", ISBEE: "iee", BICiv: "indian",
};
const SOLE_SOURCE = new Set(["8AN", "HZS", "SDVOSBS", "WOSBSS", "EDWOSBSS", "VSS"]);

export interface BusinessProfile {
  legalName?: string;
  samRegistered?: boolean;
  uei?: string | null;
  cageCode?: string | null;
  smallBusiness?: boolean;
  /** e.g. ["small"], ["small","wosb"] */
  certifications?: string[];
  naics?: string[];
  /** Most cash the business can put up front for one order, in cents. */
  maxUpfrontCents?: number | null;
  hasPieeAccess?: boolean;
}

/** A fact, estimate or assumption, labelled so the owner can tell them apart. */
export interface Basis {
  kind: "fact" | "estimate" | "assumption";
  text: string;
}

export interface ScoreInputs {
  now: Date;
  active: boolean | null;
  noticeType: string | null;
  setAsideCode: string | null;
  responseDeadline: Date | null;
  deliveryDeadline: Date | null;
  /** Net margin from real quotes, or null if unknown. */
  netMarginPct: number | null;
  netProfitCents: number | null;
  totalCostCents: number | null;
  lineItemCount: number;
  destinationCount: number;
  redFlags: RedFlagHit[];
  /** Submission requires PIEE (DoD solicitation module). */
  requiresPiee: boolean;
  /** Extraction found critical gaps (missing quantity, address, deadline...). */
  criticalGaps: string[];
  profile: BusinessProfile;
}

export type Priority = "HIGH PRIORITY" | "MEDIUM PRIORITY" | "LOW PRIORITY" | "DO NOT PURSUE";

export interface CategoryScore {
  key: "profit" | "feasibility" | "competition" | "availability" | "deadline" | "risk";
  label: string;
  weight: number;
  score: number;
  basis: Basis[];
}

export interface ScoreResult {
  total: number;
  priority: Priority;
  categories: CategoryScore[];
  gates: string[];
  needsHumanReview: boolean;
  reviewReasons: string[];
}

export const WEIGHTS = { profit: 0.3, feasibility: 0.25, competition: 0.15, availability: 0.15, deadline: 0.1, risk: 0.05 } as const;

const clamp = (n: number) => Math.max(0, Math.min(100, Math.round(n)));

export function scoreOpportunity(i: ScoreInputs): ScoreResult {
  const gates: string[] = [];
  const review: string[] = [...i.criticalGaps];
  const days = i.responseDeadline ? (i.responseDeadline.getTime() - i.now.getTime()) / 86_400_000 : null;

  // --- Eligibility gates: any of these means DO NOT PURSUE, whatever the score.
  if (i.active === false) gates.push("The notice is no longer active on SAM.gov.");
  if (days !== null && days <= 0) gates.push("The response deadline has passed.");
  if (/award/i.test(i.noticeType ?? "")) gates.push("This is an award notice, not an open solicitation.");
  const sa = i.setAsideCode;
  const certs = new Set(i.profile.certifications ?? (i.profile.smallBusiness ? ["small"] : []));
  if (sa && SET_ASIDE_NEEDS[sa] !== undefined) {
    const need = SET_ASIDE_NEEDS[sa];
    const ok = need === "small" ? certs.has("small") || i.profile.smallBusiness : need ? certs.has(need) : true;
    if (!ok) gates.push(`Set-aside ${sa} requires "${need}" status, which the business profile doesn't have.`);
    if (SOLE_SOURCE.has(sa)) gates.push(`Set-aside ${sa} is a sole-source award to a named firm.`);
  }
  for (const f of i.redFlags.filter((f) => f.blocking)) gates.push(`${f.label} (${f.document}${f.page ? ` p.${f.page}` : ""}).`);
  if (i.requiresPiee && !i.profile.cageCode) {
    gates.push("Submission is through PIEE, which needs a CAGE code. The business profile has none yet.");
  }
  if (!i.profile.samRegistered && !/sources sought|presolicitation/i.test(i.noticeType ?? "")) {
    gates.push("Award requires an active SAM.gov registration (\"All Awards\"). The business profile says it isn't active yet.");
  }

  // --- Profit (30%)
  const profitBasis: Basis[] = [];
  let profitScore: number;
  if (i.netMarginPct === null) {
    profitScore = 40;
    profitBasis.push({ kind: "assumption", text: "No supplier pricing or government price yet, so profit is unknown. Neutral-low score until quotes arrive." });
  } else {
    const m = i.netMarginPct;
    profitScore = m <= 0 ? 0 : m < 0.05 ? 25 : m < 0.1 ? 50 : m < 0.15 ? 70 : m < 0.25 ? 85 : 100;
    profitBasis.push({ kind: "estimate", text: `Net margin ${(m * 100).toFixed(1)}% from the procurement calculator.` });
    if (i.netProfitCents !== null && i.netProfitCents < 20_000) {
      profitScore = Math.min(profitScore, 40);
      profitBasis.push({ kind: "estimate", text: "Net profit under $200; capped at 40." });
    }
  }

  // --- Fulfillment feasibility (25%)
  const feasBasis: Basis[] = [];
  let feas = 90;
  if (i.destinationCount > 1) {
    feas -= Math.min(30, 10 * (i.destinationCount - 1));
    feasBasis.push({ kind: "fact", text: `${i.destinationCount} delivery destinations.` });
  }
  if (i.lineItemCount > 20) {
    feas -= 15;
    feasBasis.push({ kind: "fact", text: `${i.lineItemCount} line items to source.` });
  }
  for (const f of i.redFlags.filter((f) => f.affects === "feasibility")) {
    feas -= 25;
    feasBasis.push({ kind: "fact", text: `${f.label}: "${f.quote}"` });
  }
  const maxCash = i.profile.maxUpfrontCents;
  if (maxCash && i.totalCostCents && i.totalCostCents > maxCash) {
    feas -= 35;
    feasBasis.push({ kind: "estimate", text: `Estimated cost exceeds the upfront cash limit in the business profile.` });
  }
  if (i.deliveryDeadline && i.responseDeadline) {
    const window = (i.deliveryDeadline.getTime() - i.responseDeadline.getTime()) / 86_400_000;
    if (window < 14) {
      feas -= 20;
      feasBasis.push({ kind: "fact", text: `Only ${Math.max(0, Math.round(window))} days between bid deadline and required delivery.` });
    }
  }
  if (!feasBasis.length) feasBasis.push({ kind: "assumption", text: "No feasibility problems found in the extracted requirements." });

  // --- Competition (15%)
  const compBasis: Basis[] = [];
  let comp: number;
  if (sa === "SBA" || sa === "SBP") {
    comp = 80;
    compBasis.push({ kind: "fact", text: "Small-business set-aside: only small businesses compete." });
  } else if (sa) {
    comp = 70;
    compBasis.push({ kind: "fact", text: `Set-aside ${sa}.` });
  } else {
    comp = 45;
    compBasis.push({ kind: "fact", text: "No set-aside: open to large distributors too." });
  }
  if (/sources sought/i.test(i.noticeType ?? "")) {
    compBasis.push({ kind: "fact", text: "Sources sought: market research only, no award from this notice." });
  }
  for (const f of i.redFlags.filter((f) => f.affects === "competition" && !f.blocking)) {
    comp -= 20;
    compBasis.push({ kind: "fact", text: f.label });
  }

  // --- Product availability (15%)
  const availBasis: Basis[] = [];
  let avail = 80;
  for (const f of i.redFlags.filter((f) => f.affects === "availability")) {
    avail -= 30;
    availBasis.push({ kind: "fact", text: `${f.label}: "${f.quote}"` });
  }
  if (!availBasis.length) availBasis.push({ kind: "assumption", text: "Commercial products assumed available until supplier research confirms." });

  // --- Deadline feasibility (10%)
  const dlBasis: Basis[] = [];
  let dl: number;
  if (days === null) {
    dl = 30;
    dlBasis.push({ kind: "fact", text: "No confirmed response deadline." });
    review.push("Response deadline is missing or unreadable.");
  } else {
    dl = days >= 14 ? 100 : days >= 7 ? 70 : days >= 3 ? 40 : days > 0 ? 10 : 0;
    dlBasis.push({ kind: "fact", text: `${days.toFixed(1)} days until the response deadline.` });
  }

  // --- Contractual risk (5%)
  const riskBasis: Basis[] = [];
  let risk = 90;
  for (const f of i.redFlags.filter((f) => f.affects === "risk")) {
    risk -= 30;
    riskBasis.push({ kind: "fact", text: `${f.label}: "${f.quote}"` });
  }
  if (!riskBasis.length) riskBasis.push({ kind: "assumption", text: "No unusual clauses detected by the keyword scan." });

  const categories: CategoryScore[] = [
    { key: "profit", label: "Profit potential", weight: WEIGHTS.profit, score: clamp(profitScore), basis: profitBasis },
    { key: "feasibility", label: "Fulfillment feasibility", weight: WEIGHTS.feasibility, score: clamp(feas), basis: feasBasis },
    { key: "competition", label: "Competition", weight: WEIGHTS.competition, score: clamp(comp), basis: compBasis },
    { key: "availability", label: "Product availability", weight: WEIGHTS.availability, score: clamp(avail), basis: availBasis },
    { key: "deadline", label: "Deadline feasibility", weight: WEIGHTS.deadline, score: clamp(dl), basis: dlBasis },
    { key: "risk", label: "Contractual risk", weight: WEIGHTS.risk, score: clamp(risk), basis: riskBasis },
  ];
  const total = clamp(categories.reduce((s, c) => s + c.score * c.weight, 0));
  let priority: Priority = total >= 75 ? "HIGH PRIORITY" : total >= 55 ? "MEDIUM PRIORITY" : total >= 35 ? "LOW PRIORITY" : "DO NOT PURSUE";
  if (gates.length) priority = "DO NOT PURSUE";
  return { total, priority, categories, gates, needsHumanReview: review.length > 0, reviewReasons: review };
}
