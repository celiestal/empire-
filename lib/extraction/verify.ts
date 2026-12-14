import type { Extraction, Source } from "./schema";

export interface DocText {
  name: string;
  pages: { page: number; text: string }[];
  /** Scanned PDFs were read by the AI from images; their quotes can't be checked against text. */
  scanned?: boolean;
}

export interface VerifyIssue {
  severity: "critical" | "warning";
  where: string;
  issue: string;
}

/** Lowercase, unify quotes and dashes, collapse whitespace. */
export function norm(s: string): string {
  return s
    .toLowerCase()
    .replace(/[‘’‛′]/g, "'")
    .replace(/[“”″]/g, '"')
    .replace(/[‐-―−]/g, "-")
    .replace(/ /g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function findDoc(docs: DocText[], name: string): DocText | undefined {
  const n = norm(name);
  return docs.find((d) => norm(d.name) === n) ?? docs.find((d) => norm(d.name).includes(n) || n.includes(norm(d.name)));
}

export type QuoteCheck =
  | { ok: true; page: number | null; moved: boolean }
  | { ok: false; reason: string; scanned?: boolean };

/** Checks that the quote really appears in the cited document, on the cited page if possible. */
export function checkQuote(docs: DocText[], src: Source): QuoteCheck {
  const doc = findDoc(docs, src.document);
  if (!doc) return { ok: false, reason: `Cited document "${src.document}" is not among the downloaded files.` };
  if (doc.scanned) return { ok: false, reason: "Read from a scanned document; quote could not be checked against text.", scanned: true };
  const quote = norm(src.quote);
  if (quote.length < 3) return { ok: false, reason: "Quote is empty." };
  const onPage = doc.pages.find((p) => p.page === src.page);
  if (onPage && norm(onPage.text).includes(quote)) return { ok: true, page: onPage.page, moved: false };
  const elsewhere = doc.pages.find((p) => norm(p.text).includes(quote));
  if (elsewhere) return { ok: true, page: elsewhere.page, moved: elsewhere.page !== src.page };
  // Quotes spanning a page break.
  const all = norm(doc.pages.map((p) => p.text).join(" "));
  if (all.includes(quote)) return { ok: true, page: src.page ?? null, moved: false };
  return { ok: false, reason: "Quoted text was not found in the document." };
}

type SourcedLike = {
  value: unknown;
  source?: Source | null;
  confidence?: "high" | "medium" | "low";
  verified?: boolean;
  verification_note?: string;
} | null | undefined;

function verifyField(docs: DocText[], f: SourcedLike, where: string, issues: VerifyIssue[], critical: boolean) {
  if (!f || f.value === null || f.value === undefined || f.value === "") return;
  if (!f.source) {
    f.verified = false;
    f.confidence = "low";
    f.verification_note = "No source given.";
    issues.push({ severity: critical ? "critical" : "warning", where, issue: "Value has no source citation." });
    return;
  }
  const c = checkQuote(docs, f.source);
  if (c.ok) {
    f.verified = true;
    if (c.moved && c.page !== null) {
      f.verification_note = `Page corrected from ${f.source.page} to ${c.page}.`;
      f.source.page = c.page;
    }
  } else {
    f.verified = false;
    f.confidence = "low";
    f.verification_note = c.reason;
    issues.push({ severity: critical && !c.scanned ? "critical" : "warning", where, issue: c.reason });
  }
}

/** Digits in a number like 1,250.00 → "1250". */
const digits = (n: number) => String(n).replace(/\.0+$/, "");

/**
 * Verifies every cited value in place and returns the problems found.
 * Critical problems put the opportunity in NEEDS HUMAN REVIEW.
 */
export function verifyExtraction(x: Extraction, docs: DocText[]): VerifyIssue[] {
  const issues: VerifyIssue[] = [];
  const CRITICAL_ITEM = new Set(["name", "quantity", "unit_of_measure", "part_number", "brand_requirement"]);

  x.line_items.forEach((li, i) => {
    const label = `Line ${li.line_no?.value ?? i + 1}`;
    for (const [key, val] of Object.entries(li)) {
      if (val && typeof val === "object" && !Array.isArray(val) && "value" in val) {
        verifyField(docs, val as SourcedLike, `${label} ${key}`, issues, CRITICAL_ITEM.has(key));
      }
    }
    const q = li.quantity;
    if (!q || q.value === null || q.value === undefined) {
      issues.push({ severity: "critical", where: label, issue: "Quantity not found." });
    } else if (q.source && !norm(q.source.quote).replace(/,/g, "").includes(digits(q.value))) {
      issues.push({ severity: "warning", where: `${label} quantity`, issue: `The quote for this quantity does not contain the number ${q.value}.` });
    }
    if (!li.unit_of_measure?.value) issues.push({ severity: "warning", where: label, issue: "Unit of measure not stated." });
  });

  x.destinations.forEach((d) => {
    const where = `Destination "${d.label}"`;
    for (const [key, val] of Object.entries(d)) {
      if (val && typeof val === "object" && !Array.isArray(val) && "value" in val) {
        verifyField(docs, val as SourcedLike, `${where} ${key}`, issues, key === "address_verbatim" || key === "required_delivery_date");
      }
    }
    const addr = d.address_verbatim;
    if (!addr?.value) {
      issues.push({ severity: "critical", where, issue: "No delivery address found." });
    } else if (addr.source && !norm(addr.source.quote).includes(norm(String(addr.value)))) {
      // The stored address must be the exact text, not a reformatted version.
      const inDoc = docs.some((doc) => !doc.scanned && doc.pages.some((p) => norm(p.text).includes(norm(String(addr.value)))));
      if (!inDoc) {
        addr.verified = false;
        issues.push({ severity: "critical", where, issue: "Address text is not verbatim from the documents." });
      }
    }
  });

  for (const dl of x.deadlines) {
    if (dl.source) {
      const c = checkQuote(docs, dl.source);
      if (!c.ok) issues.push({ severity: dl.kind === "bid_submission" ? "critical" : "warning", where: `Deadline "${dl.label}"`, issue: c.reason });
    }
  }

  for (const f of x.flags) issues.push({ severity: f.severity, where: "AI review", issue: f.issue });
  for (const c of x.conflicts) issues.push({ severity: "warning", where: `Conflict: ${c.topic}`, issue: c.resolution });

  if (!x.deadlines.some((d) => d.kind === "bid_submission")) {
    issues.push({ severity: "warning", where: "Deadlines", issue: "No bid submission deadline found in the documents (SAM.gov's deadline is used)." });
  }
  return issues;
}
