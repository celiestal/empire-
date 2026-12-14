import { z } from "zod";

/** Where a fact came from. `quote` must be copied exactly from the document text. */
export const Source = z.object({
  document: z.string(),
  page: z.number().int().nullable().optional(),
  section: z.string().nullable().optional(),
  quote: z.string(),
});
export type Source = z.infer<typeof Source>;

const basis = z.enum(["stated", "inferred"]).default("stated");
const confidence = z.enum(["high", "medium", "low"]).default("medium");

/** A value plus its citation. value null = not stated in the documents (never guessed). */
export function sourced<T extends z.ZodTypeAny>(t: T) {
  return z
    .object({
      value: t.nullable(),
      source: Source.nullable().optional(),
      basis: basis.optional(),
      confidence: confidence.optional(),
      /** Set by our verifier, not by the model. */
      verified: z.boolean().optional(),
      verification_note: z.string().optional(),
    })
    .nullable()
    .optional();
}

const S = sourced(z.string());
const N = sourced(z.number());
const B = sourced(z.boolean());

export const LineItem = z.object({
  line_no: S,
  name: S,
  manufacturer: S,
  brand: S,
  model_number: S,
  part_number: S,
  nsn: S,
  description: S,
  specifications: S,
  dimensions: S,
  material: S,
  color: S,
  size: S,
  weight: S,
  packaging: S,
  units_per_package: N,
  quantity: N,
  unit_of_measure: S,
  brand_requirement: sourced(z.enum(["brand_name_only", "brand_name_or_equal", "no_brand_specified", "unclear"])),
  substitutions_allowed: B,
  acceptable_alternatives: S,
  quality_standards: S,
  shelf_life: S,
  country_of_origin: S,
  split_between_suppliers_allowed: B,
  destination_labels: z.array(z.string()).default([]),
  needs_verification: z.array(z.string()).default([]),
});
export type LineItem = z.infer<typeof LineItem>;

export const Destination = z.object({
  label: z.string(),
  /** The full address block exactly as written. Never re-formatted. */
  address_verbatim: S,
  building: S,
  street: S,
  city: S,
  state: S,
  zip: S,
  delivery_contact: S,
  receiving_department: S,
  delivery_hours: S,
  required_delivery_date: S,
  delivery_window: S,
  partial_deliveries_allowed: B,
  shipping_method: S,
  fob: S,
  freight_requirements: S,
  packaging_and_labeling: S,
  palletization: S,
  special_handling: S,
  appointment_required: S,
  inspection_and_acceptance: S,
  line_item_refs: z.array(z.string()).default([]),
});
export type Destination = z.infer<typeof Destination>;

export const DeadlineKind = z.enum(["bid_submission", "questions", "site_visit", "pre_bid_meeting", "delivery", "other"]);

export const ExtractedDeadline = z.object({
  kind: DeadlineKind,
  label: z.string(),
  /** YYYY-MM-DD */
  date: z.string().nullable(),
  /** HH:mm 24h, null if not given */
  time: z.string().nullable(),
  /** Exactly as written, e.g. "EST", "Central Time", "local time"; null if none. */
  timezone_text: z.string().nullable(),
  raw_text: z.string(),
  source: Source.nullable().optional(),
});
export type ExtractedDeadline = z.infer<typeof ExtractedDeadline>;

export const ComplianceItem = z.object({
  category: z.string(),
  requirement: z.string(),
  classification: z.enum(["mandatory", "conditional", "recommended", "unclear"]),
  clause_number: z.string().nullable().optional(),
  needs_professional_review: z.boolean().default(false),
  source: Source.nullable().optional(),
});
export type ComplianceItem = z.infer<typeof ComplianceItem>;

export const Flag = z.object({
  severity: z.enum(["critical", "warning"]),
  issue: z.string(),
  source: Source.nullable().optional(),
});
export type Flag = z.infer<typeof Flag>;

export const Extraction = z.object({
  summary: z.string(),
  line_items: z.array(LineItem).default([]),
  destinations: z.array(Destination).default([]),
  deadlines: z.array(ExtractedDeadline).default([]),
  submission: z
    .object({
      method: S,
      address_or_portal: S,
      instructions: S,
      evaluation_basis: S,
      required_forms: z.array(z.object({ name: z.string(), source: Source.nullable().optional() })).default([]),
    })
    .default({ required_forms: [] }),
  compliance: z.array(ComplianceItem).default([]),
  contract: z
    .object({
      duration: S,
      estimated_value: N,
      payment_terms: S,
      invoicing: S,
      warranty: S,
      penalties: S,
      cancellation: S,
    })
    .default({}),
  conflicts: z.array(z.object({ topic: z.string(), versions: z.array(z.object({ value: z.string(), source: Source })), resolution: z.string() })).default([]),
  flags: z.array(Flag).default([]),
});
export type Extraction = z.infer<typeof Extraction>;
