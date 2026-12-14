import { q } from "@/lib/db";

export type Actor = "owner" | "system" | "ai";

/** Every action, human or automatic, goes to the activity log. */
export async function logActivity(actor: Actor, action: string, opportunityId: string | null = null, detail: Record<string, unknown> = {}) {
  await q("insert into activity_log (actor, action, opportunity_id, detail) values ($1, $2, $3, $4)", [
    actor,
    action,
    opportunityId,
    JSON.stringify(detail),
  ]);
}

/** Errors are stored and shown on the dashboard, never silently dropped. */
export async function recordError(module: string, err: unknown, context: Record<string, unknown> = {}) {
  const message = err instanceof Error ? err.message : String(err);
  console.error(`[${module}]`, message, context);
  try {
    await q("insert into errors (module, message, context) values ($1, $2, $3)", [module, redact(message), JSON.stringify(context)]);
  } catch (e) {
    console.error("[log] could not store error", e);
  }
}

/** Removes API keys from anything that might be logged or stored. */
export function redact(s: string): string {
  return s.replace(/(api_key=)[^&\s"']+/gi, "$1***");
}
