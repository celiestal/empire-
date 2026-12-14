import ExcelJS from "exceljs";

export type DocKind = "pdf" | "docx" | "xlsx" | "text" | "html" | "unknown";

export interface PageText {
  /** 1-based page number (sheet number for spreadsheets, 1 for Word files, which have no fixed pages). */
  page: number;
  label: string;
  text: string;
}

export interface TextResult {
  kind: DocKind;
  /** ok: text found. no_text: scanned or image-only, needs the PDF sent to the AI directly. */
  status: "ok" | "no_text" | "unsupported" | "failed";
  pages: PageText[];
  error?: string;
}

export function detectKind(bytes: Uint8Array, contentType: string | null, filename: string | null): DocKind {
  const name = (filename ?? "").toLowerCase();
  const ct = (contentType ?? "").toLowerCase();
  const head = Buffer.from(bytes.slice(0, 8)).toString("latin1");
  // Magic bytes beat names and headers: servers often send application/octet-stream.
  if (head.startsWith("%PDF")) return "pdf";
  const isZip = head.startsWith("PK");
  if (isZip && (name.endsWith(".docx") || ct.includes("wordprocessingml"))) return "docx";
  if (isZip && (name.endsWith(".xlsx") || ct.includes("spreadsheetml"))) return "xlsx";
  if (ct.includes("html")) return "html";
  if (ct.startsWith("text/")) return "text";
  if (ct.includes("pdf") || name.endsWith(".pdf")) return "pdf";
  if (name.endsWith(".html") || name.endsWith(".htm")) return "html";
  if (name.endsWith(".txt") || name.endsWith(".csv")) return "text";
  return "unknown";
}

/** Filename from a Content-Disposition header, if any. */
export function filenameFromDisposition(header: string | null): string | null {
  if (!header) return null;
  const star = /filename\*\s*=\s*(?:UTF-8'')?([^;]+)/i.exec(header);
  if (star) return decodeURIComponent(star[1].trim().replace(/^"|"$/g, ""));
  const plain = /filename\s*=\s*"?([^";]+)"?/i.exec(header);
  return plain ? plain[1].trim() : null;
}

export function htmlToText(html: string): string {
  return html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|tr|h\d)>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, " ")
    .replace(/\n\s*\n+/g, "\n\n")
    .trim();
}

const meaningful = (s: string) => s.replace(/\s+/g, "").length >= 20;

export async function extractPages(bytes: Uint8Array, kind: DocKind): Promise<TextResult> {
  try {
    if (kind === "pdf") {
      const { extractText } = await import("unpdf");
      const { text } = await extractText(new Uint8Array(bytes), { mergePages: false });
      const pages = text.map((t, i) => ({ page: i + 1, label: `page ${i + 1}`, text: t }));
      const status = pages.some((p) => meaningful(p.text)) ? "ok" : "no_text";
      return { kind, status, pages };
    }
    if (kind === "docx") {
      const mammoth = (await import("mammoth")).default;
      const { value } = await mammoth.extractRawText({ buffer: Buffer.from(bytes) });
      return { kind, status: meaningful(value) ? "ok" : "no_text", pages: [{ page: 1, label: "Word document (no fixed pages)", text: value }] };
    }
    if (kind === "xlsx") {
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(Buffer.from(bytes) as unknown as ArrayBuffer);
      const pages: PageText[] = [];
      wb.eachSheet((ws, idx) => {
        const lines: string[] = [];
        ws.eachRow({ includeEmpty: false }, (row, r) => {
          const vals = (row.values as unknown[]).slice(1).map((v) => cellText(v));
          lines.push(`Row ${r}: ${vals.join(" | ")}`);
        });
        pages.push({ page: idx, label: `sheet "${ws.name}"`, text: lines.join("\n") });
      });
      return { kind, status: pages.some((p) => meaningful(p.text)) ? "ok" : "no_text", pages };
    }
    if (kind === "html" || kind === "text") {
      const raw = Buffer.from(bytes).toString("utf8");
      const text = kind === "html" ? htmlToText(raw) : raw;
      return { kind, status: meaningful(text) ? "ok" : "no_text", pages: [{ page: 1, label: "page 1", text }] };
    }
    return { kind, status: "unsupported", pages: [], error: "File type not supported for text extraction." };
  } catch (e) {
    return { kind, status: "failed", pages: [], error: e instanceof Error ? e.message : String(e) };
  }
}

function cellText(v: unknown): string {
  if (v === null || v === undefined) return "";
  if (typeof v === "object") {
    const o = v as Record<string, unknown>;
    if ("result" in o) return String(o.result ?? "");
    if ("text" in o) return String(o.text ?? "");
    if ("richText" in o && Array.isArray(o.richText)) return (o.richText as { text: string }[]).map((r) => r.text).join("");
    if (v instanceof Date) return v.toISOString().slice(0, 10);
    return JSON.stringify(v);
  }
  return String(v);
}
