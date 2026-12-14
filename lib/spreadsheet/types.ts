import type { Destination, LineItem } from "@/lib/extraction/schema";
import type { CostInputs } from "@/lib/calc/profit";
import type { ScoreResult } from "@/lib/scoring/score";

export interface SheetDeadline {
  kind: string;
  label: string;
  dueUtc: Date | null;
  /** The deadline shown in the solicitation's own timezone. */
  dueDisplay: string;
  official: boolean;
  status: string;
  problems: string[];
  source: string;
}

export interface SheetRequirement {
  category: string;
  text: string;
  classification: string;
  clause: string | null;
  status: string;
  source: string;
  professionalReview: boolean;
}

export interface SheetQuote {
  lineNo: string;
  product: string;
  supplier: string;
  email: string | null;
  phone: string | null;
  website: string | null;
  productCents: number | null;
  shippingCents: number | null;
  leadDays: number | null;
  moq: number | null;
  terms: string | null;
  expiresOn: string | null;
  status: string;
  source: string;
  selected: boolean;
}

export interface SheetData {
  generatedAt: Date;
  opportunity: {
    solicitationNumber: string | null;
    noticeId: string;
    title: string;
    agency: string | null;
    office: string | null;
    noticeType: string | null;
    setAside: string | null;
    naics: string | null;
    psc: string | null;
    estimatedValue: string | null;
    responseDeadline: string;
    deliveryDeadline: string;
    deliveryLocation: string;
    status: string;
    samUrl: string;
    contacts: string;
    submission: string;
  };
  score: ScoreResult | null;
  needsHumanReview: boolean;
  reviewReasons: string[];
  lineItems: LineItem[];
  destinations: Destination[];
  requirements: SheetRequirement[];
  quotes: SheetQuote[];
  costs: CostInputs;
  deadlines: SheetDeadline[];
}
