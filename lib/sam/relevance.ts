import type { NormalizedOpportunity } from "./types";

/**
 * Product categories a small reseller can realistically source, keyed by the 2-digit
 * Federal Supply Class group (the first two characters of a product PSC). Services PSCs
 * start with a letter and are not a resale fit.
 */
export const PSC_GROUPS: Record<string, { category: string; caution?: string }> = {
  "85": { category: "Toiletries and personal hygiene" },
  "79": { category: "Cleaning and janitorial supplies" },
  "75": { category: "Office supplies and stationery" },
  "74": { category: "Office machines and equipment" },
  "71": { category: "Furniture" },
  "72": { category: "Household and facility furnishings" },
  "73": { category: "Food service equipment and disposables" },
  "76": { category: "Books, maps and publications" },
  "69": { category: "Training aids and educational supplies" },
  "84": { category: "Clothing and individual equipment", caution: "Berry Amendment often applies to DoD textiles" },
  "83": { category: "Textiles and tents", caution: "Berry Amendment often applies to DoD textiles" },
  "81": { category: "Containers and packaging supplies" },
  "80": { category: "Brushes, paints and adhesives" },
  "62": { category: "Lighting fixtures and lamps" },
  "53": { category: "Hardware" },
  "51": { category: "Hand tools" },
  "52": { category: "Measuring tools" },
  "42": { category: "Safety and rescue equipment" },
  "78": { category: "Recreational and athletic equipment" },
  "77": { category: "Musical instruments and home electronics" },
  "67": { category: "Photographic equipment" },
  "70": { category: "IT equipment and supplies" },
  "7A": { category: "IT equipment and supplies" },
  "7B": { category: "IT equipment and supplies" },
  "87": { category: "Agricultural supplies" },
  "99": { category: "Miscellaneous" },
  "89": { category: "Food (subsistence)", caution: "Perishable or catered food is a red flag for a beginner" },
  "65": { category: "Medical and dental supplies", caution: "Often regulated (FDA, DLA medical); verify carefully" },
};

/** Specific PSCs that map to a more useful category than their group. */
const PSC_SPECIFIC: Record<string, string> = {
  "8540": "Paper towels, toilet paper and tissues",
  "7510": "Office supplies and stationery",
  "7530": "Printer paper and stationery forms",
  "7520": "Office supplies and stationery",
  "7920": "Cleaning and janitorial supplies",
  "7930": "Cleaning and janitorial supplies",
  "8520": "Toiletries and personal hygiene",
  "8530": "Toiletries and personal hygiene",
  "7350": "Food service equipment and disposables",
  "7360": "Food service equipment and disposables",
};

/** NAICS prefixes for product resale (wholesale trade and manufacturing). */
const PRODUCT_NAICS = ["42", "31", "32", "33", "44", "45"];

export const DEFAULT_KEYWORDS = [
  "soap", "shampoo", "toothpaste", "toothbrush", "deodorant", "hygiene", "toiletr",
  "paper towel", "toilet paper", "toilet tissue", "tissue", "napkin",
  "janitorial", "cleaning", "disinfect", "sanitiz", "trash bag", "can liner", "mop",
  "office suppl", "stationery", "copy paper", "printer paper", "toner", "ink cartridge",
  "school suppl", "notebook", "pens", "folders", "binders",
  "cups", "plates", "utensil", "disposable", "food service",
  "towels", "linen", "blanket", "socks", "t-shirt", "uniform", "gloves",
  "batteries", "light bulb", "lamps", "furniture", "chairs",
];

export interface RelevanceResult {
  relevant: boolean;
  category: string | null;
  reasons: string[];
  cautions: string[];
}

export function categorize(o: Pick<NormalizedOpportunity, "psc" | "naics" | "title">, keywords = DEFAULT_KEYWORDS): RelevanceResult {
  const reasons: string[] = [];
  const cautions: string[] = [];
  const psc = (o.psc ?? "").toUpperCase();
  let category: string | null = null;

  if (psc && PSC_SPECIFIC[psc]) {
    category = PSC_SPECIFIC[psc];
    reasons.push(`PSC ${psc}`);
  } else if (psc && PSC_GROUPS[psc.slice(0, 2)]) {
    const g = PSC_GROUPS[psc.slice(0, 2)];
    category = g.category;
    reasons.push(`PSC group ${psc.slice(0, 2)}`);
    if (g.caution) cautions.push(g.caution);
  }
  if (psc && /^[A-Z]/.test(psc) && !/^7[AB]/.test(psc)) {
    // A letter-first PSC is a service, R&D or construction code.
    return { relevant: false, category: null, reasons: [`PSC ${psc} is a service code`], cautions };
  }

  const naics = o.naics ?? "";
  if (naics && PRODUCT_NAICS.some((p) => naics.startsWith(p))) reasons.push(`NAICS ${naics}`);

  const title = (o.title ?? "").toLowerCase();
  const hit = keywords.find((k) => title.includes(k));
  if (hit) {
    reasons.push(`title mentions "${hit}"`);
    category ??= "Other commercial products";
  }

  return { relevant: reasons.length > 0 && (category !== null || reasons.some((r) => r.startsWith("NAICS"))), category, reasons, cautions };
}

/** Notice types we consider (SAM letters: o, k, r, p). */
export const DEFAULT_PTYPES = ["o", "k", "r", "p"];
