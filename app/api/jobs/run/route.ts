import { timingSafeEqual } from "node:crypto";
import { runCycle } from "@/lib/cycle";
import { recordError } from "@/lib/log";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

function authorized(req: Request): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  const got = Buffer.from(req.headers.get("authorization") ?? "");
  const want = Buffer.from(`Bearer ${secret}`);
  return got.length === want.length && timingSafeEqual(got, want);
}

/** Called by the scheduler (Railway cron) every 15-60 minutes. */
async function handle(req: Request) {
  if (!authorized(req)) return Response.json({ error: "unauthorized" }, { status: 401 });
  try {
    const report = await runCycle({ timeBudgetMs: 240_000 });
    return Response.json(report);
  } catch (e) {
    await recordError("cycle", e);
    return Response.json({ error: "cycle failed; see Activity page" }, { status: 500 });
  }
}

export const GET = handle;
export const POST = handle;
