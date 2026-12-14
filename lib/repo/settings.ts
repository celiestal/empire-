import { q, q1 } from "@/lib/db";
import { DEFAULT_ALERT_OFFSETS_HOURS } from "@/lib/deadlines/schedule";
import { DEFAULT_KEYWORDS, DEFAULT_PTYPES } from "@/lib/sam/relevance";
import type { BusinessProfile } from "@/lib/scoring/score";

export interface SearchProfile {
  ptypes: string[];
  /** Extra title keywords on top of the built-in list. */
  extraKeywords: string[];
  /** How far back the first sweep looks. */
  initialDaysBack: number;
  /** Only keep notices whose response deadline is at least this many days away (0 = today). */
  minDaysToDeadline: number;
  lastSweepAt: string | null;
}

export interface Settings {
  businessProfile: BusinessProfile;
  alertOffsetsHours: number[];
  searchProfile: SearchProfile;
  samDailyCallBudget: number;
  killSwitch: boolean;
}

export const DEFAULT_SEARCH: SearchProfile = {
  ptypes: DEFAULT_PTYPES,
  extraKeywords: [],
  initialDaysBack: 14,
  minDaysToDeadline: 0,
  lastSweepAt: null,
};

/**
 * Starting business profile. Matches the owner's status as of December 2026 (UEI validation pending,
 * no CAGE code yet); the owner edits it on the Settings page.
 */
export const DEFAULT_PROFILE: BusinessProfile = {
  legalName: "",
  samRegistered: false,
  uei: null,
  cageCode: null,
  smallBusiness: true,
  certifications: ["small"],
  naics: ["424120", "424130", "423850", "424490"],
  maxUpfrontCents: 800_000,
  hasPieeAccess: false,
};

interface Row {
  business_profile: BusinessProfile;
  alert_offsets_hours: number[];
  search_profile: Partial<SearchProfile>;
  sam_daily_call_budget: number;
  kill_switch: boolean;
}

export async function getSettings(): Promise<Settings> {
  const r = await q1<Row>("select * from settings where id = 1");
  return {
    businessProfile: { ...DEFAULT_PROFILE, ...(r?.business_profile ?? {}) },
    alertOffsetsHours: r?.alert_offsets_hours?.length ? r.alert_offsets_hours : DEFAULT_ALERT_OFFSETS_HOURS,
    searchProfile: { ...DEFAULT_SEARCH, ...(r?.search_profile ?? {}) },
    samDailyCallBudget: r?.sam_daily_call_budget ?? 8,
    killSwitch: r?.kill_switch ?? false,
  };
}

export async function saveSettings(s: Partial<Settings>) {
  const cur = await getSettings();
  const next = { ...cur, ...s };
  await q(
    `update settings set business_profile = $1, alert_offsets_hours = $2, search_profile = $3,
       sam_daily_call_budget = $4, kill_switch = $5, updated_at = now() where id = 1`,
    [JSON.stringify(next.businessProfile), next.alertOffsetsHours, JSON.stringify(next.searchProfile), next.samDailyCallBudget, next.killSwitch],
  );
}

/** SAM.gov calls made since midnight UTC (the API's quota resets daily). */
export async function samCallsToday(): Promise<number> {
  const r = await q1<{ n: string }>("select count(*) as n from sam_api_calls where at >= date_trunc('day', now() at time zone 'utc') at time zone 'utc'");
  return Number(r?.n ?? 0);
}
