import { z } from "zod";
import { config } from "../config";
import { nazevZCesty, pripona } from "../soubory/cesta";
import { type Hledani, type Info, type Strom, type UzelStromu, volej, volejJson, type Vypis } from "../soubory/client";
import { korenyUzivatele, type Koren } from "../soubory/koreny";
import { STAZENI_TTL, vytvorListekStazeni } from "../soubory/listky";
import { MAX_STRAN_NAJEDNOU, strankyJakoObrazky } from "../soubory/sken";
import { CITELNE, MAX_CTENI, OBRAZKY, precti } from "../soubory/text";
import { datum, urciUmisteni, velikost, zobrazCestu } from "../soubory/umisteni";
import { canWrite } from "../auth/tokenStore";
import { errorResult, getUserFromCtx, textResult } from "./context";
import type { ToolModule } from "./types";

const slozkaPole = z
  .string()
  .max(80)
  .optional()
  .describe("Allowed top folder: its name or part of it, e.g. '100-Obchod' or 'obchod' (see soubory_slozky). May be omitted when 'cesta' starts with it.");
const cestaPole = z
  .string()
  .max(400)
  .optional()
  .describe("Path inside that folder, e.g. 'Novák Brno\\\\01 POPTÁVKA'. Also accepts a full path the user pastes ('V:\\\\100-Obchod\\\\…'). Empty = the folder itself.");

/** Strom jako řádky s odsazením – krátké a čitelné i nahlas. */
function radkyStromu(u: UzelStromu, hloubka = 0, out: string[] = []): string[] {
  const odsazeni = "  ".repeat(hloubka);
  const prazdna = u.souboruCelkem === 0;
  const popis = u.nepristupna
    ? "bez přístupu"
    : prazdna
    ? "prázdná"
    : `${u.souboruCelkem} ${u.souboruCelkem === 1 ? "soubor" : u.souboruCelkem < 5 ? "soubory" : "souborů"}${u.souboru !== u.souboruCelkem ? ` (přímo zde ${u.souboru})` : ""}, ${velikost(u.velikostCelkem)}${u.posledniZmena ? `, naposledy ${datum(u.posledniZmena)}` : ""}`;
  out.push(`${odsazeni}${hloubka ? "" : "▸ "}${u.nazev} – ${popis}${u.dalsiSlozek ? ` · ${u.dalsiSlozek} podsložek hlouběji` : ""}`);
  for (const s of u.slozky ?? []) radkyStromu(s, hloubka + 1, out);
  return out;
}

function prazdneSlozky(u: UzelStromu, cesta: string[] = [], out: string[] = []): string[] {
  for (const s of u.slozky ?? []) {
    const c = [...cesta, s.nazev];
    if (s.souboruCelkem === 0 && !s.nepristupna) out.push(c.join("\\"));
    else prazdneSlozky(s, c, out);
  }
  return out;
}

const pravo = (k: Koren, upn: string) => (k.zapis && canWrite(upn) ? "čtení i zápis" : k.zapis ? "čtení (zápis zatím vypnutý)" : "jen čtení");

export const registerSouboryTools: ToolModule = (server) => {
  server.registerTool(
    "soubory_slozky",
    {
      title: "Soubory – povolené složky",
      description:
        "List the top folders on the Evora company file server (share 'Evora CZ', drive V:) that this connector may open, with what each is for and whether you can write there. Nothing outside these folders is reachable. Use it when the user does not say which folder, or to find where projects are created.",
      inputSchema: z.object({}),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (_args, ctx) => {
      try {
        const user = getUserFromCtx(ctx);
        return textResult({
          slozky: korenyUzivatele(user.upn).map((k) => ({ nazev: k.nazev, popis: k.popis, pravo: pravo(k, user.upn), projektyZdeZakladat: k.projekty || undefined })),
          sdileni: korenyUzivatele(user.upn)[0]?.sdileni,
        });
      } catch (e) {
        return errorResult(e);
      }
    },
  );

  server.registerTool(
    "soubory_vypis",
    {
      title: "Soubory – obsah složky",
      description:
        "List one folder: subfolders and files with size and date changed (newest first unless the user wants names). Long folders are paged with 'od'. For a quick picture of a whole project with file counts and empty folders, use soubory_prehled instead.",
      inputSchema: z.object({
        slozka: slozkaPole,
        cesta: cestaPole,
        razeni: z.enum(["datum", "nazev"]).optional().describe("Sort: 'datum' newest first (default) or 'nazev' A–Z."),
        od: z.number().int().min(0).optional().describe("Paging: index of the first item (from 'dalsi' in the previous answer)."),
      }),
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ slozka, cesta, razeni, od }, ctx) => {
      try {
        const user = getUserFromCtx(ctx);
        const u = urciUmisteni(slozka, cesta, user.upn);
        const v = await volejJson<Vypis>("vypis", { koren: u.koren.id, cesta: u.cesta, razeni: razeni ?? "datum", od: od ?? 0, pocet: 100 });
        return textResult({
          slozka: zobrazCestu(u),
          podslozky: v.slozky.map((s) => s.nazev),
          soubory: v.soubory.map((s) => ({ nazev: s.nazev, velikost: velikost(s.velikost), zmeneno: datum(s.zmeneno) })),
          celkem: v.celkem,
          dalsi: v.dalsi,
        });
      } catch (e) {
        return errorResult(e);
      }
    },
  );

  server.registerTool(
    "soubory_prehled",
    {
      title: "Soubory – přehled projektu",
      description:
        "Overview of a folder tree (typically one project folder in 100-Obchod): every subfolder with how many files it holds (including deeper levels), total size and the date of the newest change, and which folders are empty. Answers 'what is in this project', 'where is something', 'which folders are empty' without clicking through. Depth 1–4 (default 2).",
      inputSchema: z.object({
        slozka: slozkaPole,
        cesta: cestaPole,
        hloubka: z.number().int().min(1).max(4).optional().describe("How many levels of subfolders to show (1–4, default 2). Counts always include everything below."),
      }),
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ slozka, cesta, hloubka }, ctx) => {
      try {
        const user = getUserFromCtx(ctx);
        const u = urciUmisteni(slozka, cesta, user.upn);
        const s = await volejJson<Strom>("strom", { koren: u.koren.id, cesta: u.cesta, hloubka: hloubka ?? 2 });
        s.koren.nazev = zobrazCestu(u);
        const prazdne = prazdneSlozky(s.koren);
        return textResult(
          [
            ...radkyStromu(s.koren),
            prazdne.length ? `\nPrázdné složky (${prazdne.length}): ${prazdne.join(", ")}` : "",
            s.zkraceno ? "\n[Složka je moc velká, počty jsou neúplné. Zvol užší cestu.]" : "",
            s.index ? `\n[Podle nočního indexu z ${datum(s.index)}; novější změny v počtech nejsou.]` : "",
          ]
            .filter(Boolean)
            .join("\n"),
        );
      } catch (e) {
        return errorResult(e);
      }
    },
  );

  server.registerTool(
    "soubory_hledat",
    {
      title: "Soubory – hledat",
      description:
        "Find files and folders by name (part of the name, case and accents ignored; several words must all appear). Searches one allowed folder (optionally a subpath), or all of them when 'slozka' and 'cesta' are empty. Returns paths relative to the drive (e.g. '100-Obchod\\\\Novák\\\\02 NABÍDKY\\\\nabídka.pdf'), at most 50 hits. Searches names only, not file contents.",
      inputSchema: z.object({
        dotaz: z.string().min(2).max(100).describe("Part of the name to find, e.g. a customer, job number or 'nabídka'."),
        slozka: slozkaPole,
        cesta: cestaPole,
        typ: z.enum(["soubor", "slozka"]).optional().describe("Only files or only folders."),
      }),
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ dotaz, slozka, cesta, typ }, ctx) => {
      try {
        const user = getUserFromCtx(ctx);
        const cile = slozka?.trim() || cesta?.trim() ? [urciUmisteni(slozka, cesta, user.upn)] : korenyUzivatele(user.upn).map((koren) => ({ koren, cesta: "" }));
        const vysledky: { cesta: string; typ: string; velikost?: string; zmeneno?: string }[] = [];
        let zkraceno = false;
        const konec = Date.now() + 45_000;
        for (const u of cile) {
          if (vysledky.length >= 50 || Date.now() > konec) {
            zkraceno = true;
            break;
          }
          const h = await volejJson<Hledani>("hledat", { koren: u.koren.id, cesta: u.cesta, dotaz, typ, max: 50 - vysledky.length });
          for (const n of h.vysledky) vysledky.push({ cesta: zobrazCestu(u, n.cesta), typ: n.typ, velikost: velikost(n.velikost), zmeneno: datum(n.zmeneno) });
          zkraceno ||= !!h.zkraceno;
        }
        return textResult({ nalezeno: vysledky.length, vysledky, zkraceno: zkraceno || undefined, tip: zkraceno ? "Výsledků je víc nebo hledání nedoběhlo, zúž dotaz nebo složku." : undefined });
      } catch (e) {
        return errorResult(e);
      }
    },
  );

  server.registerTool(
    "soubory_precist",
    {
      title: "Soubory – přečíst soubor",
      description:
        "Read the content of one file: text of PDF, Word (DOCX), Excel (XLSX, values per sheet) and text files (TXT, CSV, …); images (PNG, JPG, GIF, WEBP) are returned as an image. A scanned PDF (no text layer) comes back as page images (up to 5 pages per call, continue with 'odStrany') – read them yourself, including signatures and stamps. Drawings and models (DWG, RVT, IFC), old DOC/XLS and anything larger than 15 MB are not read; give the user soubory_odkaz instead.",
      inputSchema: z.object({
        slozka: slozkaPole,
        cesta: z.string().min(1).max(400).describe("Path of the file inside the folder (or full path from V:)."),
        maxZnaku: z.number().int().min(1000).max(50_000).optional().describe("Max characters of text to return (default 20000)."),
        odStrany: z.number().int().min(1).max(2000).optional().describe("Scanned PDF: first page to return as an image (default 1)."),
        jakoObrazky: z.boolean().optional().describe("Return PDF pages as images even when the PDF has text (e.g. to check a signature or stamp)."),
      }),
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ slozka, cesta, maxZnaku, odStrany, jakoObrazky }, ctx) => {
      try {
        const user = getUserFromCtx(ctx);
        const u = urciUmisteni(slozka, cesta, user.upn);
        const p = pripona(u.cesta);
        if (!CITELNE.includes(p)) return textResult({ soubor: zobrazCestu(u), precteno: false, duvod: `Soubor ${p || "bez přípony"} neumím přečíst. Nabídni odkaz ke stažení (soubory_odkaz).` });
        const info = await volejJson<Info>("info", { koren: u.koren.id, cesta: u.cesta });
        if (info.typ !== "soubor") return textResult({ soubor: zobrazCestu(u), precteno: false, duvod: "To je složka, použij soubory_vypis." });
        if ((info.velikost ?? 0) > MAX_CTENI) return textResult({ soubor: zobrazCestu(u), precteno: false, velikost: velikost(info.velikost), duvod: "Soubor je větší než 15 MB, nabídni odkaz ke stažení." });
        const res = await volej("soubor", { koren: u.koren.id, cesta: u.cesta });
        const data = new Uint8Array(await res.arrayBuffer());
        const o = jakoObrazky && p === ".pdf" ? ({ druh: "text", text: "", zkraceno: false, sken: true } as const) : await precti(p, data, maxZnaku ?? 20_000);
        if (o.druh === "text" && o.sken) {
          const od = odStrany ?? 1;
          const s = await strankyJakoObrazky(data, od, MAX_STRAN_NAJEDNOU);
          const dalsi = od + MAX_STRAN_NAJEDNOU <= s.stran ? od + MAX_STRAN_NAJEDNOU : undefined;
          const info = {
            soubor: zobrazCestu(u),
            sken: true,
            stran: s.stran,
            strany: s.obrazky.map((x) => x.strana),
            bezObrazku: s.bezObrazku.length ? s.bezObrazku : undefined,
            dalsiOdStrany: dalsi,
            pokyn: s.obrazky.length ? "Stránky jsou jako obrázky níže, přečti je sám (text, podpis, razítko)." : "Na stránkách není sken ani text, nabídni odkaz ke stažení.",
          };
          return { content: [{ type: "text" as const, text: JSON.stringify(info) }, ...s.obrazky.map((x) => ({ type: "image" as const, data: x.data, mimeType: "image/png" }))] };
        }
        if (o.druh === "obrazek") {
          return { content: [{ type: "text" as const, text: JSON.stringify({ soubor: zobrazCestu(u), velikost: velikost(data.length), zmeneno: datum(info.zmeneno) }) }, { type: "image" as const, data: o.data, mimeType: o.mimeType }] };
        }
        return textResult({ soubor: zobrazCestu(u), velikost: velikost(data.length), zmeneno: datum(info.zmeneno), stran: o.stran, listu: o.listu, zkraceno: o.zkraceno || undefined, text: o.text });
      } catch (e) {
        return errorResult(e);
      }
    },
  );

  server.registerTool(
    "soubory_odkaz",
    {
      title: "Soubory – odkaz ke stažení",
      description:
        "Create a one-time download link for one file, valid 15 minutes, for the signed-in user to open in a browser. PDF and common images open in the browser; everything else (DWG, ZIP, DOCX, …) downloads. Use it for files soubory_precist cannot read, or when the user wants the file itself.",
      inputSchema: z.object({
        slozka: slozkaPole,
        cesta: z.string().min(1).max(400).describe("Path of the file inside the folder (or full path from V:)."),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ slozka, cesta }, ctx) => {
      try {
        const user = getUserFromCtx(ctx);
        const u = urciUmisteni(slozka, cesta, user.upn);
        const info = await volejJson<Info>("info", { koren: u.koren.id, cesta: u.cesta });
        if (info.typ !== "soubor") return textResult({ soubor: zobrazCestu(u), chyba: "To je složka, odkaz jde jen na soubor." });
        const t = await vytvorListekStazeni({ kdo: user.upn, koren: u.koren.id, cesta: u.cesta });
        return textResult({ soubor: nazevZCesty(u.cesta), velikost: velikost(info.velikost), odkaz: `${config.baseUrl}/api/soubor/${t}`, platnostMinut: STAZENI_TTL / 60, obrazek: !!OBRAZKY[pripona(u.cesta)] || undefined });
      } catch (e) {
        return errorResult(e);
      }
    },
  );
};
