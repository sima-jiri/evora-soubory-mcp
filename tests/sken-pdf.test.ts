import { deflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { strankyJakoObrazky } from "@/lib/soubory/sken";
import { precti } from "@/lib/soubory/text";

/** Minimální PDF: jedna stránka, jen obrázek (jako sken), bez textu. */
function pdfSeSkenem(w = 300, h = 300): Uint8Array {
  const img = Buffer.alloc(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) img[y * w + x] = ((x >> 4) + (y >> 4)) % 2 ? 255 : 0;
  const data = deflateSync(img);
  const obsah = "q 595 0 0 842 0 0 cm /Im1 Do Q";
  const objs: Buffer[] = [
    Buffer.from("<< /Type /Catalog /Pages 2 0 R >>"),
    Buffer.from("<< /Type /Pages /Kids [3 0 R] /Count 1 >>"),
    Buffer.from("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /XObject << /Im1 4 0 R >> >> /Contents 5 0 R >>"),
    Buffer.concat([Buffer.from(`<< /Type /XObject /Subtype /Image /Width ${w} /Height ${h} /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode /Length ${data.length} >>\nstream\n`), data, Buffer.from("\nendstream")]),
    Buffer.from(`<< /Length ${obsah.length} >>\nstream\n${obsah}\nendstream`),
  ];
  let out = Buffer.from("%PDF-1.4\n");
  const offs: number[] = [];
  objs.forEach((o, i) => {
    offs.push(out.length);
    out = Buffer.concat([out, Buffer.from(`${i + 1} 0 obj\n`), o, Buffer.from("\nendobj\n")]);
  });
  const xref = out.length;
  const tab = offs.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("");
  out = Buffer.concat([out, Buffer.from(`xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${tab}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`)]);
  return new Uint8Array(out);
}

describe("naskenované PDF", () => {
  it("bez textu → sken, stránka jako PNG", async () => {
    const data = pdfSeSkenem();
    expect(await precti(".pdf", data, 1000)).toMatchObject({ druh: "text", sken: true });
    const s = await strankyJakoObrazky(data);
    expect(s.stran).toBe(1);
    expect(s.obrazky).toHaveLength(1);
    expect([s.obrazky[0].sirka, s.obrazky[0].vyska]).toEqual([300, 300]);
    expect(Buffer.from(s.obrazky[0].data, "base64").subarray(1, 4).toString()).toBe("PNG");
  });
  it("velký sken se zmenší na 1600 px", async () => {
    const s = await strankyJakoObrazky(pdfSeSkenem(2480, 3508));
    expect(Math.max(s.obrazky[0].sirka, s.obrazky[0].vyska)).toBeLessThanOrEqual(1600);
  });
});
