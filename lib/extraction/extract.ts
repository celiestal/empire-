import Anthropic from "@anthropic-ai/sdk";
import { Extraction } from "./schema";
import { EXTRACTION_SYSTEM } from "./prompt";
import type { DocText } from "./verify";

export const EXTRACTION_MODEL = process.env.EXTRACTION_MODEL || "claude-opus-5-5";

/** About 600k tokens of text; beyond this the request is refused rather than silently truncated. */
const MAX_TEXT_CHARS = 2_400_000;

export interface InputDoc extends DocText {
  /** Raw PDF bytes, sent to the model directly when the PDF has no text layer. */
  pdfBytes?: Uint8Array;
}

export function aiConfigured(): boolean {
  return !!(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN);
}

export function buildContent(notice: string, docs: InputDoc[]): Anthropic.Beta.BetaContentBlockParam[] {
  const blocks: Anthropic.Beta.BetaContentBlockParam[] = [];
  for (const d of docs.filter((d) => d.scanned && d.pdfBytes)) {
    blocks.push({
      type: "document",
      title: d.name,
      source: { type: "base64", media_type: "application/pdf", data: Buffer.from(d.pdfBytes!).toString("base64") },
    });
  }
  const textDocs = docs
    .filter((d) => !d.scanned)
    .map(
      (d) =>
        `<document name="${d.name}">\n${d.pages.map((p) => `<page n="${p.page}">\n${p.text}\n</page>`).join("\n")}\n</document>`,
    )
    .join("\n\n");
  const scannedNote = docs.some((d) => d.scanned)
    ? `\n\nThe attached PDF document(s) ${docs.filter((d) => d.scanned).map((d) => `"${d.name}"`).join(", ")} have no text layer; read them from the images and cite their PDF page numbers.`
    : "";
  blocks.push({
    type: "text",
    text: `SAM.gov notice data:\n${notice}\n\nSolicitation documents:\n${textDocs || "(none with a text layer)"}${scannedNote}\n\nExtract the procurement requirements as instructed. Reply with the JSON object only.`,
  });
  return blocks;
}

function parseJsonObject(text: string): unknown {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("The model did not return a JSON object.");
  return JSON.parse(text.slice(start, end + 1));
}

export interface ExtractionRun {
  model: string;
  extraction: Extraction;
}

/** One extraction call, plus one repair attempt if the JSON doesn't match the schema. */
export async function runExtraction(notice: string, docs: InputDoc[], client = new Anthropic()): Promise<ExtractionRun> {
  const size = docs.reduce((s, d) => s + d.pages.reduce((t, p) => t + p.text.length, 0), 0);
  if (size > MAX_TEXT_CHARS) {
    throw new Error(`Documents are too large to read in one pass (${size.toLocaleString()} characters). Needs splitting; not truncated.`);
  }
  const messages: Anthropic.Beta.BetaMessageParam[] = [{ role: "user", content: buildContent(notice, docs) }];

  for (let attempt = 0; attempt < 2; attempt++) {
    const stream = client.beta.messages.stream({
      model: EXTRACTION_MODEL,
      max_tokens: 64000,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      thinking: { type: "adaptive" },
      output_config: { effort: "high" },
      system: EXTRACTION_SYSTEM,
      messages,
    });
    const msg = await stream.finalMessage();
    if (msg.stop_reason === "refusal") throw new Error("The model declined to read these documents.");
    if (msg.stop_reason === "max_tokens") throw new Error("The extraction ran past the output limit (very large solicitation). Needs splitting.");
    const text = msg.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("");
    let problem: string;
    try {
      const parsed = Extraction.safeParse(parseJsonObject(text));
      if (parsed.success) return { model: msg.model, extraction: parsed.data };
      problem = parsed.error.issues.slice(0, 20).map((i) => `${i.path.join(".")}: ${i.message}`).join("\n");
    } catch (e) {
      problem = e instanceof Error ? e.message : String(e);
    }
    messages.push({ role: "assistant", content: msg.content });
    messages.push({ role: "user", content: `That output did not match the required JSON shape:\n${problem}\nReply with the corrected, complete JSON object only.` });
  }
  throw new Error("The model's output did not match the required shape after a retry.");
}
