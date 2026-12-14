import { newId, q, q1 } from "@/lib/db";
import { recordError } from "@/lib/log";
import { SamBudgetExhausted } from "@/lib/sam/client";

export type JobKind = "fetch_documents" | "analyze";

export async function enqueue(kind: JobKind, opportunityId: string, payload: Record<string, unknown> = {}, runAfter = new Date()) {
  // One pending job per kind and opportunity is enough.
  const existing = await q1("select id from jobs where kind = $1 and opportunity_id = $2 and status in ('queued','running')", [kind, opportunityId]);
  if (existing) return;
  await q("insert into jobs (id, kind, opportunity_id, payload, run_after) values ($1,$2,$3,$4,$5)", [
    newId("job"),
    kind,
    opportunityId,
    JSON.stringify(payload),
    runAfter,
  ]);
}

type Handler = (opportunityId: string, payload: Record<string, unknown>) => Promise<void>;

const MAX_ATTEMPTS = 5;

/** Runs ready jobs until the time budget is used. Failures are retried with backoff and recorded. */
export async function runJobs(handlers: Record<JobKind, Handler>, opts: { timeBudgetMs?: number; now?: () => Date } = {}) {
  const now = opts.now ?? (() => new Date());
  const deadline = Date.now() + (opts.timeBudgetMs ?? 240_000);
  let ran = 0;
  while (Date.now() < deadline) {
    const job = await q1<{ id: string; kind: JobKind; opportunity_id: string; payload: Record<string, unknown>; attempts: number }>(
      `update jobs set status = 'running', attempts = attempts + 1
        where id = (select id from jobs where status = 'queued' and run_after <= $1 order by run_after limit 1 for update skip locked)
        returning id, kind, opportunity_id, payload, attempts`,
      [now()],
    );
    if (!job) break;
    ran++;
    try {
      await handlers[job.kind](job.opportunity_id, job.payload);
      await q("update jobs set status = 'done', finished_at = now(), last_error = null where id = $1", [job.id]);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (e instanceof SamBudgetExhausted) {
        // Not a failure: wait for tomorrow's quota and don't count the attempt.
        const tomorrow = new Date(now());
        tomorrow.setUTCHours(24, 5, 0, 0);
        await q("update jobs set status = 'queued', attempts = attempts - 1, run_after = $2, last_error = $3 where id = $1", [job.id, tomorrow, msg]);
        continue;
      }
      await recordError(`job:${job.kind}`, e, { jobId: job.id, opportunityId: job.opportunity_id });
      if (job.attempts >= MAX_ATTEMPTS) {
        await q("update jobs set status = 'failed', finished_at = now(), last_error = $2 where id = $1", [job.id, msg]);
      } else {
        const retryAt = new Date(now().getTime() + 60_000 * 5 ** job.attempts);
        await q("update jobs set status = 'queued', run_after = $2, last_error = $3 where id = $1", [job.id, retryAt, msg]);
      }
    }
  }
  return ran;
}
