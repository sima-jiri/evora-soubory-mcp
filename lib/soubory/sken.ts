import { zlibSync } from "fflate";
import { extractImages, getDocumentProxy } from "unpdf";

/**
 * Naskenované PDF (bez textové vrstvy): stránky jako obrázky, které Claude přečte sám (text, podpis, razítko).
 * Bez OCR na serveru a bez ukládání. Ze stránky se vezme největší vložený obrázek (sken), zmenší se na nejvýš
 * MAX_STRANA px na delší straně a převede do odstínů šedi (PNG je pak typicky 150–500 kB).
 */
export const MAX_STRAN_NAJEDNOU = 5;
const MAX_STRANA = 1600;

export interface StranaObrazek {
  strana: number;
  data: string; // base64 PNG
  sirka: number;
  vyska: number;
}

const CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(b: Uint8Array): number {
  let c = 0xffffffff;
  for (const x of b) c = CRC[(c ^ x) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(typ: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = typ.charCodeAt(i);
  out.set(data, 8);
  dv.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

/** PNG v odstínech šedi (8 bitů) z pole jasů. */
export function pngSeda(sirka: number, vyska: number, jas: Uint8Array): Uint8Array {
  const radky = new Uint8Array((sirka + 1) * vyska);
  for (let y = 0; y < vyska; y++) radky.set(jas.subarray(y * sirka, (y + 1) * sirka), y * (sirka + 1) + 1);
  const ihdr = new Uint8Array(13);
  const dv = new DataView(ihdr.buffer);
  dv.setUint32(0, sirka);
  dv.setUint32(4, vyska);
  ihdr.set([8, 0, 0, 0, 0], 8);
  const casti = [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", zlibSync(radky, { level: 6 })), chunk("IEND", new Uint8Array())];
  const out = new Uint8Array(casti.reduce((s, c) => s + c.length, 0));
  let o = 0;
  for (const c of casti) {
    out.set(c, o);
    o += c.length;
  }
  return out;
}

/** RGBA → jas, zmenšení průměrováním bloků na nejvýš `max` px na delší straně. */
export function zmensiNaSedou(rgba: Uint8Array, w: number, h: number, max = MAX_STRANA): { sirka: number; vyska: number; jas: Uint8Array } {
  const k = Math.max(1, Math.ceil(Math.max(w, h) / max));
  const sw = Math.floor(w / k) || 1;
  const sh = Math.floor(h / k) || 1;
  const jas = new Uint8Array(sw * sh);
  for (let y = 0; y < sh; y++) {
    for (let x = 0; x < sw; x++) {
      let s = 0;
      let n = 0;
      for (let dy = 0; dy < k; dy++) {
        const row = (y * k + dy) * w;
        for (let dx = 0; dx < k; dx++) {
          const i = (row + x * k + dx) * 4;
          const a = rgba[i + 3] / 255;
          // průhledné = bílý papír
          s += (0.299 * rgba[i] + 0.587 * rgba[i + 1] + 0.114 * rgba[i + 2]) * a + 255 * (1 - a);
          n++;
        }
      }
      jas[y * sw + x] = Math.round(s / n);
    }
  }
  return { sirka: sw, vyska: sh, jas };
}

/** Stránky od..od+pocet-1 jako obrázky. Stránka bez vloženého obrázku se přeskočí. */
export async function strankyJakoObrazky(data: Uint8Array, od = 1, pocet = MAX_STRAN_NAJEDNOU): Promise<{ stran: number; obrazky: StranaObrazek[]; bezObrazku: number[] }> {
  const doc = await getDocumentProxy(new Uint8Array(data));
  const stran = doc.numPages;
  const obrazky: StranaObrazek[] = [];
  const bezObrazku: number[] = [];
  for (let p = Math.max(1, od); p <= Math.min(stran, od + Math.min(pocet, MAX_STRAN_NAJEDNOU) - 1); p++) {
    const imgs = await extractImages(doc, p);
    const img = imgs.sort((a, b) => b.width * b.height - a.width * a.height)[0];
    if (!img || img.width * img.height < 200 * 200) {
      bezObrazku.push(p);
      continue;
    }
    const z = zmensiNaSedou(img.data, img.width, img.height);
    obrazky.push({ strana: p, data: Buffer.from(pngSeda(z.sirka, z.vyska, z.jas)).toString("base64"), sirka: z.sirka, vyska: z.vyska });
  }
  return { stran, obrazky, bezObrazku };
}
