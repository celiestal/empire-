import { DateTime } from "luxon";
import type { SamRawOpportunity, SamSearchResponse } from "./types";

export const SAM_SEARCH_URL = "https://api.sam.gov/opportunities/v2/search";

export interface SamSearchParams {
  postedFrom: Date;
  postedTo: Date;
  ptype?: string[];
  ncode?: string;
  ccode?: string;
  typeOfSetAside?: string;
  rdlfrom?: Date;
  rdlto?: Date;
  limit?: number;
}

export interface CallRecord {
  endpoint: string;
  params: Record<string, string>;
  httpStatus: number | null;
  totalRecords: number | null;
  returned: number | null;
  error: string | null;
}

export interface SamClientDeps {
  apiKey: string;
  fetchImpl?: typeof fetch;
  /** Returns false when the daily call budget is used up. Called before every request. */
  reserveCall: () => Promise<boolean>;
  recordCall: (c: CallRecord) => Promise<void>;
  sleep?: (ms: number) => Promise<void>;
}

export class SamBudgetExhausted extends Error {
  constructor() {
    super("SAM.gov daily API call budget is used up; the rest waits for tomorrow.");
  }
}

export class SamApiError extends Error {
  constructor(message: string, public status: number | null) {
    super(message);
  }
}

const fmtDate = (d: Date) => DateTime.fromJSDate(d, { zone: "utc" }).toFormat("MM/dd/yyyy");

export function buildSearchQuery(p: SamSearchParams, offset: number): Record<string, string> {
  const days = (p.postedTo.getTime() - p.postedFrom.getTime()) / 86_400_000;
  if (days < 0) throw new Error("postedFrom is after postedTo");
  if (days > 364) throw new Error("SAM.gov allows at most a 1-year posted-date range");
  const out: Record<string, string> = {
    postedFrom: fmtDate(p.postedFrom),
    postedTo: fmtDate(p.postedTo),
    limit: String(Math.min(1000, Math.max(1, p.limit ?? 1000))),
    offset: String(offset),
  };
  if (p.ptype?.length) out.ptype = p.ptype.join(",");
  if (p.ncode) out.ncode = p.ncode;
  if (p.ccode) out.ccode = p.ccode;
  if (p.typeOfSetAside) out.typeOfSetAside = p.typeOfSetAside;
  if (p.rdlfrom) out.rdlfrom = fmtDate(p.rdlfrom);
  if (p.rdlto) out.rdlto = fmtDate(p.rdlto);
  return out;
}

/** Calls SAM with retries on 429/5xx and network errors. Never logs the API key. */
async function getJson(deps: SamClientDeps, url: string, params: Record<string, string>): Promise<SamSearchResponse> {
  const f = deps.fetchImpl ?? fetch;
  const sleep = deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  let lastErr: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (!(await deps.reserveCall())) throw new SamBudgetExhausted();
    const qs = new URLSearchParams({ ...params, api_key: deps.apiKey });
    let status: number | null = null;
    try {
      const res = await f(`${url}?${qs}`, { headers: { accept: "application/json" } });
      status = res.status;
      if (res.ok) {
        const body = (await res.json()) as SamSearchResponse;
        await deps.recordCall({
          endpoint: url,
          params,
          httpStatus: status,
          totalRecords: body.totalRecords ?? null,
          returned: body.opportunitiesData?.length ?? 0,
          error: null,
        });
        return body;
      }
      const text = (await res.text()).slice(0, 500);
      await deps.recordCall({ endpoint: url, params, httpStatus: status, totalRecords: null, returned: null, error: text });
      lastErr = new SamApiError(`SAM.gov returned ${status}: ${text}`, status);
      if (status !== 429 && status < 500) throw lastErr;
    } catch (e) {
      if (e instanceof SamApiError && e.status !== null && e.status !== 429 && e.status < 500) throw e;
      if (!(e instanceof SamApiError)) {
        await deps.recordCall({ endpoint: url, params, httpStatus: status, totalRecords: null, returned: null, error: String(e) });
      }
      lastErr = e;
    }
    await sleep(2000 * 2 ** attempt);
  }
  throw lastErr;
}

/**
 * Pages through every result for the query, de-duplicated by notice ID.
 * GSA's docs call `offset` a page index, but some clients treat it as a record offset.
 * We start with page-index semantics and switch if the second page mostly repeats the first.
 */
export async function searchAll(deps: SamClientDeps, p: SamSearchParams): Promise<SamRawOpportunity[]> {
  const byId = new Map<string, SamRawOpportunity>();
  let offset = 0;
  let mode: "page" | "record" = "page";
  let total = Infinity;
  for (let calls = 0; calls < 60; calls++) {
    const body = await getJson(deps, SAM_SEARCH_URL, buildSearchQuery(p, offset));
    total = body.totalRecords ?? 0;
    const page = body.opportunitiesData ?? [];
    const before = byId.size;
    for (const r of page) byId.set(String(r.noticeId), r);
    const added = byId.size - before;
    if (page.length === 0 || byId.size >= total) break;
    if (calls === 1 && mode === "page" && added < page.length) mode = "record";
    offset = mode === "page" ? offset + 1 : offset + page.length;
  }
  return [...byId.values()];
}

/** Adds the API key to sam.gov download links (descriptions and attachments need it). */
export function withApiKey(url: string, apiKey: string): string {
  try {
    const u = new URL(url);
    if (/(^|\.)sam\.gov$/.test(u.hostname) && !u.searchParams.has("api_key")) u.searchParams.set("api_key", apiKey);
    return u.toString();
  } catch {
    return url;
  }
}
