import { createHash } from "node:crypto";
import { newId, q, q1 } from "@/lib/db";
import { logActivity, recordError, redact } from "@/lib/log";
import { SamBudgetExhausted, withApiKey, type SamClientDeps } from "@/lib/sam/client";
import { detectKind, extractPages, filenameFromDisposition, htmlToText, type TextResult } from "./text";

const MAX_BYTES = 30 * 1024 * 1024;

export interface FetchDeps {
  sam: SamClientDeps | null;
  fetchImpl?: typeof fetch;
}

interface DocRow {
  id: string;
  url: string;
  sha256: string | null;
  state: string;
}

const isApiHost = (url: string) => {
  try {
    return new URL(url).hostname === "api.sam.gov";
  } catch {
    return false;
  }
};

async function download(deps: FetchDeps, url: string): Promise<{ bytes: Uint8Array; contentType: string | null; filename: string | null }> {
  const f = deps.fetchImpl ?? fetch;
  // api.sam.gov calls count against the daily quota; file downloads from sam.gov are counted too to stay safe.
  if (deps.sam && /sam\.gov/.test(new URL(url).hostname)) {
    if (!(await deps.sam.reserveCall())) throw new SamBudgetExhausted();
  }
  const signed = deps.sam ? withApiKey(url, deps.sam.apiKey) : url;
  let status: number | null = null;
  try {
    const res = await f(signed, { redirect: "follow" });
    status = res.status;
    if (!res.ok) throw new Error(`Download failed with HTTP ${res.status}`);
    const len = Number(res.headers.get("content-length") ?? 0);
    if (len > MAX_BYTES) throw new Error(`File is ${Math.round(len / 1e6)} MB, above the 30 MB limit.`);
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (bytes.length > MAX_BYTES) throw new Error("File is above the 30 MB limit.");
    return { bytes, contentType: res.headers.get("content-type"), filename: filenameFromDisposition(res.headers.get("content-disposition")) };
  } finally {
    if (deps.sam && /sam\.gov/.test(new URL(url).hostname)) {
      await deps.sam.recordCall({ endpoint: url.split("?")[0], params: {}, httpStatus: status, totalRecords: null, returned: null, error: null });
    }
  }
}

/** The description endpoint returns JSON ({ description: "<html>" }) or HTML. */
function descriptionText(bytes: Uint8Array, contentType: string | null): string {
  const raw = Buffer.from(bytes).toString("utf8");
  if ((contentType ?? "").includes("json") || raw.trim().startsWith("{")) {
    try {
      const j = JSON.parse(raw) as { description?: string };
      return htmlToText(j.description ?? "");
    } catch {
      /* fall through */
    }
  }
  return htmlToText(raw);
}

/**
 * Downloads the notice description and every attachment. A changed attachment keeps its
 * old copy (state = superseded) so earlier requirements can be compared.
 * Returns true if any document is new or changed.
 */
export async function fetchDocuments(opportunityId: string, deps: FetchDeps): Promise<boolean> {
  const opp = await q1<{ description_url: string | null; resource_links: string[] }>(
    "select description_url, resource_links from opportunities where id = $1",
    [opportunityId],
  );
  if (!opp) throw new Error(`Opportunity ${opportunityId} not found`);
  const existing = await q<DocRow>("select id, url, sha256, state from documents where opportunity_id = $1", [opportunityId]);
  let changed = false;

  const targets: { url: string; isDescription: boolean }[] = [
    ...(opp.description_url && isApiHost(opp.description_url) ? [{ url: opp.description_url, isDescription: true }] : []),
    ...opp.resource_links.map((url) => ({ url, isDescription: false })),
  ];

  for (const t of targets) {
    try {
      const d = await download(deps, t.url);
      const sha = createHash("sha256").update(d.bytes).digest("hex");
      const current = existing.find((e) => e.url === t.url && e.state === "current");
      if (current?.sha256 === sha) continue;
      let text: TextResult;
      let filename = d.filename;
      if (t.isDescription) {
        filename = "SAM.gov notice description";
        const s = descriptionText(d.bytes, d.contentType);
        text = { kind: "html", status: s.length > 0 ? "ok" : "no_text", pages: [{ page: 1, label: "description", text: s }] };
      } else {
        text = await extractPages(d.bytes, detectKind(d.bytes, d.contentType, d.filename));
      }
      if (current && current.sha256 === null) {
        // An earlier download failed; replace the placeholder.
        await q("delete from documents where id = $1", [current.id]);
      } else if (current) {
        await q("update documents set state = 'superseded' where id = $1", [current.id]);
        await logActivity("system", "Attachment changed", opportunityId, { filename, url: redact(t.url) });
        await q("update opportunities set unacknowledged_changes = true where id = $1", [opportunityId]);
      }
      await q(
        `insert into documents (id, opportunity_id, url, filename, content_type, sha256, size_bytes, bytes, text_status, pages, error)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        [
          newId("doc"),
          opportunityId,
          t.url,
          filename ?? t.url.split("/").slice(-2, -1)[0] ?? "attachment",
          d.contentType,
          sha,
          d.bytes.length,
          Buffer.from(d.bytes),
          text.status,
          JSON.stringify(text.pages),
          text.error ?? null,
        ],
      );
      if (text.status === "failed" || text.status === "unsupported") {
        await recordError("documents", new Error(`Could not read ${filename}: ${text.error}`), { opportunityId });
      }
      changed = true;
    } catch (e) {
      if (e instanceof SamBudgetExhausted) throw e;
      await recordError("documents", e, { opportunityId, url: redact(t.url) });
      // Keep a visible placeholder so the analysis knows this document is missing.
      const current = existing.find((x) => x.url === t.url && x.state === "current");
      if (!current) {
        await q(
          `insert into documents (id, opportunity_id, url, filename, text_status, error) values ($1,$2,$3,$4,'download_failed',$5)`,
          [newId("doc"), opportunityId, t.url, t.isDescription ? "SAM.gov notice description" : t.url.split("/").slice(-2, -1)[0], redact(e instanceof Error ? e.message : String(e))],
        );
        changed = true;
      }
    }
  }
  return changed || existing.length === 0;
}
