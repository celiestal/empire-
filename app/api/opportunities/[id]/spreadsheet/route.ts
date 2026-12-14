import { q1 } from "@/lib/db";
import { logActivity } from "@/lib/log";
import { currentUser } from "@/lib/session";
import { loadSheetData } from "@/lib/spreadsheet/load";
import { workbookBuffer } from "@/lib/spreadsheet/generate";

export const dynamic = "force-dynamic";

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!(await currentUser())) return new Response("Sign in first", { status: 401 });
  const { id } = await params;
  const o = await q1<{ solicitation_number: string | null; notice_id: string }>("select solicitation_number, notice_id from opportunities where id = $1", [id]);
  if (!o) return new Response("Not found", { status: 404 });
  const buf = await workbookBuffer(await loadSheetData(id));
  await logActivity("owner", "Downloaded spreadsheet", id);
  const name = `${(o.solicitation_number ?? o.notice_id).replace(/[^\w.-]+/g, "_")}.xlsx`;
  return new Response(new Uint8Array(buf), {
    headers: {
      "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "content-disposition": `attachment; filename="${name}"`,
      "cache-control": "no-store",
    },
  });
}
