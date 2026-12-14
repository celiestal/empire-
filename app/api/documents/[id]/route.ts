import { q1 } from "@/lib/db";
import { currentUser } from "@/lib/session";

export const dynamic = "force-dynamic";

/** Serves the copy we downloaded, so the owner sees exactly what was analyzed. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!(await currentUser())) return new Response("Sign in first", { status: 401 });
  const { id } = await params;
  const d = await q1<{ filename: string | null; content_type: string | null; bytes: Buffer | null; url: string }>(
    "select filename, content_type, bytes, url from documents where id = $1",
    [id],
  );
  if (!d) return new Response("Not found", { status: 404 });
  if (!d.bytes) return new Response(`This file was not downloaded. Original link: ${d.url.replace(/api_key=[^&]+/g, "api_key=***")}`, { status: 404 });
  const name = (d.filename ?? "document").replace(/[^\w.-]+/g, "_");
  return new Response(new Uint8Array(d.bytes), {
    headers: {
      "content-type": d.content_type ?? "application/octet-stream",
      "content-disposition": `attachment; filename="${name}"`,
      "x-content-type-options": "nosniff",
      "cache-control": "no-store",
    },
  });
}
