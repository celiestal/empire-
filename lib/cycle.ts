import { analyzeOpportunity } from "@/lib/analyze";
import { fireDueAlerts } from "@/lib/alerts";
import { ensureMigrated } from "@/lib/db";
import { fetchDocuments } from "@/lib/documents/fetch";
import { enqueue, runJobs } from "@/lib/jobs";
import { logActivity, recordError } from "@/lib/log";
import { getSettings } from "@/lib/repo/settings";
import { SamBudgetExhausted } from "@/lib/sam/client";
import { samApiKey, samDeps } from "@/lib/sam/budget";
import { runDiscovery } from "@/lib/sam/discover";

/**
 * The scheduled cycle: discovery (at most every `sweepEveryHours`), alerts, then queued work.
 * Each step's errors are recorded; one failing step doesn't stop the others.
 */
export async function runCycle(opts: { forceDiscovery?: boolean; timeBudgetMs?: number; sweepEveryHours?: number } = {}) {
  await ensureMigrated();
  const settings = await getSettings();
  const report: Record<string, unknown> = {};
  if (settings.killSwitch) {
    await logActivity("system", "Cycle skipped: kill switch is on");
    return { skipped: "kill switch" };
  }
  const key = samApiKey();
  const deps = key ? samDeps(key) : null;

  const last = settings.searchProfile.lastSweepAt ? Date.parse(settings.searchProfile.lastSweepAt) : 0;
  const due = Date.now() - last > (opts.sweepEveryHours ?? 20) * 3_600_000;
  if (!deps) {
    report.discovery = "SAM_API_KEY not set";
  } else if (opts.forceDiscovery || due) {
    try {
      report.discovery = await runDiscovery(deps);
    } catch (e) {
      report.discovery = e instanceof SamBudgetExhausted ? "budget used up" : `failed: ${e instanceof Error ? e.message : e}`;
      if (!(e instanceof SamBudgetExhausted)) await recordError("discovery", e);
    }
  }

  try {
    report.alerts = (await fireDueAlerts()).length;
  } catch (e) {
    await recordError("alerts", e);
  }

  try {
    report.jobs = await runJobs(
      {
        fetch_documents: async (id) => {
          await fetchDocuments(id, { sam: deps });
          await enqueue("analyze", id);
        },
        analyze: async (id) => {
          await analyzeOpportunity(id);
        },
      },
      { timeBudgetMs: opts.timeBudgetMs ?? 240_000 },
    );
  } catch (e) {
    await recordError("jobs", e);
  }
  return report;
}
