/** Runs one full cycle from the command line: discovery (if due), alerts, downloads and analysis. */
import { runCycle } from "@/lib/cycle";
import { ensureMigrated, getPool } from "@/lib/db";

(async () => {
  await ensureMigrated();
  const report = await runCycle({ forceDiscovery: process.argv.includes("--force"), timeBudgetMs: 10 * 60_000 });
  console.log(JSON.stringify(report, null, 2));
})()
  .catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => getPool().end());
