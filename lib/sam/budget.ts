import { q } from "@/lib/db";
import { getSettings, samCallsToday } from "@/lib/repo/settings";
import type { CallRecord, SamClientDeps } from "./client";

export function samApiKey(): string | null {
  return process.env.SAM_API_KEY?.trim() || null;
}

/**
 * Budgeted access to SAM.gov. Each call is counted in sam_api_calls; the daily budget
 * (Settings) keeps us under the account's quota.
 */
export function samDeps(apiKey: string): SamClientDeps {
  let reservedThisRun = 0;
  return {
    apiKey,
    reserveCall: async () => {
      const [{ samDailyCallBudget }, used] = await Promise.all([getSettings(), samCallsToday()]);
      if (used + reservedThisRun >= samDailyCallBudget) return false;
      // The call itself is recorded right after it returns; count in-flight ones too.
      reservedThisRun = 1;
      return true;
    },
    recordCall: async (c: CallRecord) => {
      reservedThisRun = 0;
      await q(
        "insert into sam_api_calls (endpoint, params, http_status, total_records, returned, error) values ($1,$2,$3,$4,$5,$6)",
        [c.endpoint, JSON.stringify(c.params), c.httpStatus, c.totalRecords, c.returned, c.error],
      );
    },
  };
}
