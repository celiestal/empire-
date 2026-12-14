import { createHash } from "node:crypto";
import { DateTime } from "luxon";
import type { FieldChange, NormalizedOpportunity, SamRawOpportunity } from "./types";

const clean = (v: unknown): string | null => {
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  return s === "" ? null : s;
};

/**
 * SAM gives the response deadline as ISO with an offset (e.g. 2026-12-23T14:00:00-05:00),
 * sometimes without a time. We keep the raw string and only produce a UTC instant when
 * the string carries both a time and an offset; otherwise the deadline needs review.
 */
export function parseSamDeadline(raw: string | null): string | null {
  if (!raw) return null;
  const s = raw.trim();
  if (!/T\d{2}:\d{2}/.test(s)) return null;
  if (!/(Z|[+-]\d{2}:?\d{2})$/.test(s)) return null;
  const dt = DateTime.fromISO(s, { setZone: true });
  return dt.isValid ? dt.toUTC().toISO() : null;
}

export function normalize(raw: SamRawOpportunity): NormalizedOpportunity {
  const deadlineRaw = clean(raw.responseDeadLine ?? raw.reponseDeadLine);
  const path = clean(raw.fullParentPathName);
  const parts = path ? path.split(".").map((p) => p.trim()) : [];
  const posted = clean(raw.postedDate);
  return {
    noticeId: String(raw.noticeId).trim(),
    solicitationNumber: clean(raw.solicitationNumber),
    title: clean(raw.title) ?? "(untitled)",
    noticeType: clean(raw.type),
    baseType: clean(raw.baseType),
    agencyPath: path,
    agencyPathCode: clean(raw.fullParentPathCode),
    department: clean(raw.department) ?? parts[0] ?? null,
    subtier: clean(raw.subTier) ?? parts[1] ?? null,
    office: clean(raw.office) ?? parts[parts.length - 1] ?? null,
    postedAt: posted ? (DateTime.fromISO(posted.replace(" ", "T"), { zone: "utc" }).toISO() ?? null) : null,
    responseDeadlineRaw: deadlineRaw,
    responseDeadlineUtc: parseSamDeadline(deadlineRaw),
    active: raw.active == null ? null : String(raw.active).toLowerCase() === "yes",
    setAsideCode: clean(raw.typeOfSetAside),
    setAside: clean(raw.typeOfSetAsideDescription),
    naics: clean(raw.naicsCode),
    psc: clean(raw.classificationCode),
    placeOfPerformance: raw.placeOfPerformance ?? null,
    officeAddress: raw.officeAddress ?? null,
    pointsOfContact: Array.isArray(raw.pointOfContact) ? raw.pointOfContact : [],
    award: raw.award ?? null,
    uiLink: clean(raw.uiLink),
    descriptionUrl: clean(raw.description),
    resourceLinks: Array.isArray(raw.resourceLinks) ? [...raw.resourceLinks].map(String).sort() : [],
  };
}

/** Stable JSON (sorted keys) so the hash only changes when content changes. */
export function stableStringify(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stableStringify).join(",")}]`;
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stableStringify(o[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(v ?? null);
}

export function contentHash(n: NormalizedOpportunity): string {
  return createHash("sha256").update(stableStringify(n)).digest("hex");
}

const CRITICAL: ReadonlySet<keyof NormalizedOpportunity> = new Set([
  "responseDeadlineRaw",
  "responseDeadlineUtc",
  "resourceLinks",
  "placeOfPerformance",
  "setAsideCode",
  "noticeType",
  "active",
  "naics",
  "psc",
  "solicitationNumber",
  "title",
  "descriptionUrl",
]);

export function diff(before: NormalizedOpportunity, after: NormalizedOpportunity): FieldChange[] {
  const out: FieldChange[] = [];
  for (const key of Object.keys(after) as (keyof NormalizedOpportunity)[]) {
    if (stableStringify(before[key]) !== stableStringify(after[key])) {
      out.push({ field: key, before: before[key], after: after[key], critical: CRITICAL.has(key) });
    }
  }
  return out;
}
