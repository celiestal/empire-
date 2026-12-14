/**
 * Red flags learned from earlier bid reviews. Each match quotes the text it found,
 * so the owner can check it. `blocking` flags force DO NOT PURSUE.
 */
export interface RedFlagRule {
  id: string;
  label: string;
  pattern: RegExp;
  blocking: boolean;
  /** Which score category it lowers. */
  affects: "feasibility" | "availability" | "risk" | "competition";
}

export const RED_FLAG_RULES: RedFlagRule[] = [
  { id: "abilityone", label: "AbilityOne / procurement list item (must be bought from AbilityOne nonprofits)", pattern: /\bAbility\s?One\b|\bprocurement list\b|\bNIB\b|\bNISH\b|\bSourceAmerica\b/i, blocking: true, affects: "competition" },
  { id: "no_brokers", label: "Excludes brokers / requires a manufacturer or regular dealer", pattern: /\b(brokers?\s+(are|will)\s+not|no\s+brokers|brokers?\s+(is|are)\s+(not\s+)?(acceptable|eligible|excluded))\b/i, blocking: true, affects: "competition" },
  { id: "idiq", label: "IDIQ / long-term distribution contract", pattern: /\bIDIQ\b|indefinite[- ]delivery|indefinite[- ]quantity|prime vendor/i, blocking: false, affects: "feasibility" },
  { id: "preaward_survey", label: "Pre-award facility survey", pattern: /pre-?award (facility )?survey/i, blocking: false, affects: "feasibility" },
  { id: "edi", label: "EDI / STORES ordering system required", pattern: /\bEDI\b|electronic data interchange|\bSTORES\b/, blocking: false, affects: "feasibility" },
  { id: "cold_chain", label: "Refrigerated / frozen / perishable goods", pattern: /\b(refrigerat\w*|frozen|perishable|cold[- ]chain|chilled)\b/i, blocking: false, affects: "feasibility" },
  { id: "warehouse", label: "Requires a warehouse, trucks or local storage", pattern: /\b(warehouse|cold storage|delivery vehicles?|refrigerated trucks?|fleet of)\b/i, blocking: false, affects: "feasibility" },
  { id: "milspec", label: "Military specification / NSN part numbers", pattern: /\bMIL-(STD|SPEC|DTL|PRF)-?\w*|\bNSN\b|\b\d{4}-\d{2}-\d{3}-\d{4}\b/i, blocking: false, affects: "availability" },
  { id: "brand_only", label: "Brand name only (no equal)", pattern: /brand[- ]name only|no substitut|no equal/i, blocking: false, affects: "availability" },
  { id: "liquidated", label: "Liquidated damages", pattern: /liquidated damages/i, blocking: false, affects: "risk" },
  { id: "bonding", label: "Bid, performance or payment bond", pattern: /\b(bid|performance|payment) bond\b/i, blocking: false, affects: "risk" },
  { id: "first_article", label: "First article testing", pattern: /first article/i, blocking: false, affects: "risk" },
];

export interface RedFlagHit {
  id: string;
  label: string;
  blocking: boolean;
  affects: RedFlagRule["affects"];
  quote: string;
  document: string;
  page: number | null;
}

export interface SearchableText {
  document: string;
  page: number | null;
  text: string;
}

export function findRedFlags(texts: SearchableText[], rules = RED_FLAG_RULES): RedFlagHit[] {
  const hits: RedFlagHit[] = [];
  for (const rule of rules) {
    for (const t of texts) {
      const m = rule.pattern.exec(t.text);
      if (!m) continue;
      const start = Math.max(0, m.index - 80);
      const quote = t.text.slice(start, m.index + m[0].length + 80).replace(/\s+/g, " ").trim();
      hits.push({ id: rule.id, label: rule.label, blocking: rule.blocking, affects: rule.affects, quote, document: t.document, page: t.page });
      break; // one citation per rule is enough
    }
  }
  return hits;
}
