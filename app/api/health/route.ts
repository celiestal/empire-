export const dynamic = "force-dynamic";

/** Liveness check for the host. Reveals nothing about configuration. */
export function GET() {
  return Response.json({ ok: true });
}
