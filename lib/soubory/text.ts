import { strFromU8, unzipSync } from "fflate";
import { extractText, getDocumentProxy } from "unpdf";

/**
 * Čtení obsahu souborů pro Claude: text z PDF, DOCX, XLSX a textových souborů, obrázky jako obrázek.
 * Naskenované PDF (bez textu) vrátí `sken: true`; stránky jako obrázky dá `sken.ts`. Výkresy (DWG, RVT, IFC) se nečtou, jen odkazem.
 */
export const MAX_CTENI = 15 * 1024 * 1024;
export const MAX_OBRAZEK = 4 * 1024 * 1024;

export const TEXTOVE = [".txt", ".csv", ".md", ".json", ".xml", ".log", ".ini", ".html", ".htm"];
export const OBRAZKY: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp" };
export const CITELNE = [".pdf", ".docx", ".xlsx", ...TEXTOVE, ...Object.keys(OBRAZKY)];

export type Obsah = { druh: "text"; text: string; stran?: number; listu?: number; zkraceno: boolean; /** PDF bez textové vrstvy (sken). */ sken?: boolean } | { druh: "obrazek"; data: string; mimeType: string };

export class CteniError extends Error {}

export async function precti(pripona: string, data: Uint8Array, maxZnaku: number): Promise<Obsah> {
  if (OBRAZKY[pripona]) {
    if (data.length > MAX_OBRAZEK) throw new CteniError("Obrázek je větší než 4 MB, dám jen odkaz ke stažení.");
    return { druh: "obrazek", data: Buffer.from(data).toString("base64"), mimeType: OBRAZKY[pripona] };
  }
  let text: string;
  let stran: number | undefined;
  let listu: number | undefined;
  if (pripona === ".pdf") {
    const doc = await getDocumentProxy(new Uint8Array(data));
    const r = await extractText(doc, { mergePages: false });
    stran = r.totalPages;
    text = (r.text as string[]).map((t, i) => `--- strana ${i + 1} ---\n${t.trim()}`).join("\n\n");
    if (!text.replace(/--- strana \d+ ---/g, "").trim()) return { druh: "text", text: "", stran, zkraceno: false, sken: true };
  } else if (pripona === ".docx") {
    text = textDocx(data);
  } else if (pripona === ".xlsx") {
    const r = textXlsx(data);
    text = r.text;
    listu = r.listu;
  } else if (TEXTOVE.includes(pripona)) {
    text = dekoduj(data);
  } else {
    throw new CteniError("Tenhle typ souboru neumím přečíst, dám odkaz ke stažení.");
  }
  return { druh: "text", text: text.slice(0, maxZnaku), stran, listu, zkraceno: text.length > maxZnaku };
}

/** UTF-8 (s BOM i bez); když to UTF-8 není, Windows-1250 (starší české soubory). */
export function dekoduj(data: Uint8Array): string {
  if (data[0] === 0xff && data[1] === 0xfe) return new TextDecoder("utf-16le").decode(data.subarray(2));
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(data);
  } catch {
    return new TextDecoder("windows-1250").decode(data);
  }
}

function rozbal(data: Uint8Array, filtr: (nazev: string) => boolean): Record<string, Uint8Array> {
  try {
    return unzipSync(data, { filter: (f) => filtr(f.name) && f.originalSize < 50 * 1024 * 1024 });
  } catch {
    throw new CteniError("Soubor je poškozený nebo to není dokument Office.");
  }
}

const entity = (s: string) =>
  s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&amp;/g, "&");

/** Text dokumentu Word: odstavce, tabulky po řádcích (buňky oddělené tabulátorem). */
export function textDocx(data: Uint8Array): string {
  const f = rozbal(data, (n) => n === "word/document.xml");
  const xml = f["word/document.xml"];
  if (!xml) throw new CteniError("V souboru DOCX chybí dokument.");
  return entity(
    strFromU8(xml)
      .replace(/<w:tab\/>/g, "\t")
      .replace(/<w:br[^>]*\/>/g, "\n")
      .replace(/<\/w:tc>/g, "\t")
      .replace(/<\/w:p>/g, "\n")
      .replace(/<[^>]+>/g, ""),
  )
    .replace(/\t\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Excel: každý list jako řádky s buňkami oddělenými tabulátorem (hodnoty, ne vzorce). */
export function textXlsx(data: Uint8Array): { text: string; listu: number } {
  const f = rozbal(data, (n) => n === "xl/sharedStrings.xml" || n === "xl/workbook.xml" || /^xl\/worksheets\/sheet\d+\.xml$/.test(n));
  const sdilene: string[] = [];
  const ss = f["xl/sharedStrings.xml"] ? strFromU8(f["xl/sharedStrings.xml"]) : "";
  for (const si of ss.match(/<si>[\s\S]*?<\/si>/g) ?? []) sdilene.push(entity((si.match(/<t[^>]*>([\s\S]*?)<\/t>/g) ?? []).map((t) => t.replace(/<[^>]+>/g, "")).join("")));
  const wb = f["xl/workbook.xml"] ? strFromU8(f["xl/workbook.xml"]) : "";
  const jmena = [...wb.matchAll(/<sheet [^>]*name="([^"]*)"/g)].map((m) => entity(m[1]));
  const listy = Object.keys(f)
    .filter((n) => n.startsWith("xl/worksheets/"))
    .sort((a, b) => Number(/\d+/.exec(a)![0]) - Number(/\d+/.exec(b)![0]));
  const vystup: string[] = [];
  listy.forEach((n, i) => {
    const xml = strFromU8(f[n]);
    const radky: string[] = [];
    for (const row of xml.match(/<row[\s\S]*?<\/row>/g) ?? []) {
      const bunky: string[] = [];
      for (const c of row.match(/<c [^>]*?(?:\/>|>[\s\S]*?<\/c>)/g) ?? []) {
        const typ = /\bt="([^"]+)"/.exec(c)?.[1];
        const v = /<v>([\s\S]*?)<\/v>/.exec(c)?.[1];
        const inline = /<is>([\s\S]*?)<\/is>/.exec(c)?.[1];
        if (typ === "s" && v !== undefined) bunky.push(sdilene[Number(v)] ?? "");
        else if (inline) bunky.push(entity(inline.replace(/<[^>]+>/g, "")));
        else bunky.push(v !== undefined ? entity(v) : "");
      }
      if (bunky.some((b) => b.trim())) radky.push(bunky.join("\t").replace(/\t+$/, ""));
    }
    vystup.push(`--- list ${jmena[i] ?? i + 1} ---\n${radky.join("\n")}`);
  });
  return { text: vystup.join("\n\n"), listu: listy.length };
}
