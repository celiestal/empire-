import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { detectKind, extractPages, filenameFromDisposition, htmlToText } from "@/lib/documents/text";

const file = (n: string) => new Uint8Array(readFileSync(`tests/fixtures/files/${n}`));

describe("document text", () => {
  it("reads PDF text page by page", async () => {
    const bytes = file("sample.pdf");
    expect(detectKind(bytes, "application/octet-stream", null)).toBe("pdf");
    const r = await extractPages(bytes, "pdf");
    expect(r.status).toBe("ok");
    expect(r.pages.length).toBe(2);
    expect(r.pages[0].text).toContain("Quantity: 1,200 CS");
    expect(r.pages[1].text).toContain("Fort Drum");
  });

  it("reads Word documents", async () => {
    const bytes = file("sample.docx");
    expect(detectKind(bytes, null, "Attachment 1.docx")).toBe("docx");
    const r = await extractPages(bytes, "docx");
    expect(r.status).toBe("ok");
    expect(r.pages[0].text).toContain("Paper towels");
  });

  it("reports failures instead of hiding them", async () => {
    const r = await extractPages(new Uint8Array([1, 2, 3]), "pdf");
    expect(r.status).toBe("failed");
    expect(r.error).toBeTruthy();
    expect((await extractPages(new Uint8Array([1]), "unknown")).status).toBe("unsupported");
  });

  it("parses content-disposition filenames and html", () => {
    expect(filenameFromDisposition('attachment; filename="SF1449 Form.pdf"')).toBe("SF1449 Form.pdf");
    expect(filenameFromDisposition("attachment; filename*=UTF-8''Amendment%2001.pdf")).toBe("Amendment 01.pdf");
    expect(htmlToText("<p>Deliver to:<br>Bldg 1 &amp; 2</p><script>x</script>")).toBe("Deliver to:\nBldg 1 & 2");
  });
});
