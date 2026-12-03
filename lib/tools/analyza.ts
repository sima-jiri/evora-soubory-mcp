import { z } from "zod";
import { type Info, type Nove, type Slozky, type SouboryPod, volej, volejJson } from "../soubory/client";
import { pripona } from "../soubory/cesta";
import { bezDiakritiky, type DruhDokumentu, kandidatiDokumentu, rokProjektu, rozeberDotaz, skoreProjektu, zkontrolujProjekt } from "../soubory/hledani";
import { type Koren, korenyUzivatele } from "../soubory/koreny";
import { MAX_STRAN_NAJEDNOU, strankyJakoObrazky } from "../soubory/sken";
import { MAX_CTENI, precti } from "../soubory/text";
import { datum, urciUmisteni, velikost, zobrazCestu, type Umisteni } from "../soubory/umisteni";
import { errorResult, getUserFromCtx, textResult, ToolInputError } from "./context";
import type { ToolModule } from "./types";

/** Kde se hledají projekty: kořen a hloubka složek projektů (ročník\projekt). */
const MISTA_PROJEKTU: { id: string; hloubka: number }[] = [
  { id: "ecz-obchod", hloubka: 2 },
  { id: "ecz-realizace", hloubka: 2 },
  { id: "ecz-servis", hloubka: 2 },
];

interface NalezProjektu {
  misto: Umisteni;
  skore: number;
  zmeneno?: string;
}

/** Projekty podle čísla v jakémkoli tvaru nebo jména a obce, ve všech místech projektů, které uživatel vidí. */
async function najdiProjekty(dotaz: string, upn: string): Promise<NalezProjektu[]> {
  const d = rozeberDotaz(dotaz);
  if (!d.cisla.length && !d.slova.length) throw new ToolInputError("Řekni číslo projektu nebo jméno zákazníka či obec.");
  const moje = new Map(korenyUzivatele(upn).map((k) => [k.id, k] as const));
  const out: NalezProjektu[] = [];
  await Promise.all(
    MISTA_PROJEKTU.filter((m) => moje.has(m.id)).map(async (m) => {
      const koren = moje.get(m.id) as Koren;
      const s = await volejJson<Slozky>("slozky", { koren: koren.id, cesta: "", hloubka: m.hloubka });
      for (const f of s.slozky) {
        const nazev = f.cesta.split("\\").at(-1)!;
        if (/^(19|20)\d\d$/.test(nazev)) continue;
        const sk = skoreProjektu(nazev, d);
        if (sk > 0) out.push({ misto: { koren, cesta: f.cesta }, skore: sk, zmeneno: f.zmeneno });
      }
    }),
  );
  // Složka uvnitř nalezeného projektu (např. „…\\Smlouva“) se nevypisuje zvlášť.
  const vysledek = out.filter((n) => !out.some((o) => o !== n && o.misto.koren.id === n.misto.koren.id && n.misto.cesta.toLowerCase().startsWith(o.misto.cesta.toLowerCase() + "\\")));
  return vysledek.sort((a, b) => b.skore - a.skore || (b.zmeneno ?? "").localeCompare(a.zmeneno ?? ""));
}

const DRUHY: Record<DruhDokumentu, string> = {
  smlouva: "smlouva / SoD / dodatek",
  nabidka: "nabídka / kalkulace / rozpočet",
  objednavka: "objednávka",
  faktura: "faktura",
  predani: "předávací protokol / revize",
  vykres: "výkres",
  zprava: "technická zpráva",
};

export const registerAnalyzaTools: ToolModule = (server) => {
  server.registerTool(
    "soubory_najdi_projekt",
    {
      title: "Soubory – najdi projekt",
      description:
        "Find a project's folders by its number in any form (ECZ-26-110, PRO-14-192, 26-110, 14192) and/or customer name and town – in 100-Obchod, 300-Realizace and 400-Servis at once. Fast: looks only at project folder names (year\\\\project). Returns every place the project has, best match first. Use it before reading or searching inside a project; for customers and job numbers you can also use the INTRANET Evora connector (hledat_zakazky).",
      inputSchema: z.object({ dotaz: z.string().min(2).max(120).describe("Project number and/or name, e.g. 'Procházka Svitávka', '26-110', 'PRO-14-192'.") }),
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ dotaz }, ctx) => {
      try {
        const user = getUserFromCtx(ctx);
        const n = await najdiProjekty(dotaz, user.upn);
        return textResult({
          nalezeno: n.length,
          projekty: n.slice(0, 15).map((x) => ({ cesta: zobrazCestu(x.misto), zmeneno: datum(x.zmeneno) })),
          tip: n.length > 15 ? "Shod je víc, upřesni číslo nebo obec." : n.length ? undefined : "Nic nenalezeno. Zkus jen příjmení, obec nebo číslo, případně soubory_hledat.",
        });
      } catch (e) {
        return errorResult(e);
      }
    },
  );

  server.registerTool(
    "soubory_najdi_dokument",
    {
      title: "Soubory – najdi dokument v projektu",
      description:
        "Find a document of a given kind in a project: contract (smlouva, SoD, dodatek), offer, order, invoice, handover protocol, drawing or technical report. Finds the project first (number or name, all its places), then ranks files by name and folder, skipping templates (vzor). With podepsana=true (signed contract) it checks the best PDFs: a scan without text is likely the signed paper – those pages come back as images so you can see the signature and stamp yourself. If several different projects match, it lists them – ask the user which one.",
      inputSchema: z.object({
        projekt: z.string().max(120).optional().describe("Project number or name, e.g. 'Polák Bukovina' or 'ECZ-26-104'."),
        slozka: z.string().max(80).optional().describe("Or the exact project folder: top folder…"),
        cesta: z.string().max(400).optional().describe("…and path, or a pasted 'V:\\\\…' path."),
        druh: z.enum(["smlouva", "nabidka", "objednavka", "faktura", "predani", "vykres", "zprava"]).describe("Kind of document."),
        podepsana: z.boolean().optional().describe("Looking for the signed version (contract, order, protocol)."),
        slova: z.string().max(80).optional().describe("Extra words that should be in the file name, e.g. 'VZT' or 'dodatek 2'."),
      }),
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ projekt, slozka, cesta, druh, podepsana, slova }, ctx) => {
      try {
        const user = getUserFromCtx(ctx);
        let mista: Umisteni[];
        if (slozka?.trim() || cesta?.trim()) mista = [urciUmisteni(slozka, cesta, user.upn)];
        else {
          if (!projekt?.trim()) throw new ToolInputError("Řekni, ke kterému projektu (číslo nebo jméno).");
          const n = await najdiProjekty(projekt, user.upn);
          if (!n.length) return textResult({ nalezeno: 0, tip: "Projekt jsem nenašel. Zkus jiný tvar jména nebo čísla." });
          const nej = n.filter((x) => x.skore === n[0].skore);
          // Různé projekty se stejným skóre = zeptat se. Stejný projekt v Obchodu i Realizaci = prohledat oba.
          const klic = (x: NalezProjektu) => rozeberDotaz(x.misto.cesta.split("\\").at(-1)!).cisla.map((c) => c.rok + c.poradi).join() || bezDiakritiky(x.misto.cesta.split("\\").at(-1)!);
          const ruzne = new Set(nej.map(klic));
          if (ruzne.size > 1) return textResult({ vicProjektu: true, projekty: nej.slice(0, 10).map((x) => zobrazCestu(x.misto)), pokyn: "Zeptej se uživatele, který projekt myslí, a pak hledej s 'cesta'." });
          mista = nej.slice(0, 4).map((x) => x.misto);
        }
        const slovaH = slova ? rozeberDotaz(slova).slova : [];
        const vsechny: { misto: Umisteni; k: ReturnType<typeof kandidatiDokumentu>[number] }[] = [];
        let zkraceno = false;
        for (const m of mista) {
          const s = await volejJson<SouboryPod>("soubory", { koren: m.koren.id, cesta: m.cesta, max: 3000 });
          zkraceno ||= !!s.zkraceno;
          for (const k of kandidatiDokumentu(s.soubory, druh, !!podepsana, slovaH)) vsechny.push({ misto: m, k });
        }
        vsechny.sort((a, b) => b.k.skore - a.k.skore || (b.k.zmeneno ?? "").localeCompare(a.k.zmeneno ?? ""));
        const top = vsechny.slice(0, 10);
        // Podepsaná: u nejlepších PDF ověřit, jestli jde o sken (pravděpodobně podepsaný papír).
        const obrazky: { type: "image"; data: string; mimeType: string }[] = [];
        let ukazano: string | undefined;
        if (podepsana) {
          for (const t of top.filter((x) => pripona(x.k.cesta) === ".pdf").slice(0, 3)) {
            const rel = [t.misto.cesta, t.k.cesta].filter(Boolean).join("\\");
            if (t.k.velikost > MAX_CTENI) continue;
            try {
              const data = new Uint8Array(await (await volej("soubor", { koren: t.misto.koren.id, cesta: rel })).arrayBuffer());
              const o = await precti(".pdf", data, 2000);
              if (o.druh === "text" && o.sken) {
                t.k.znamky.push("sken");
                t.k.skore += 4;
                if (!ukazano) {
                  const s = await strankyJakoObrazky(data, 1, MAX_STRAN_NAJEDNOU);
                  obrazky.push(...s.obrazky.map((x) => ({ type: "image" as const, data: x.data, mimeType: "image/png" })));
                  ukazano = zobrazCestu(t.misto, t.k.cesta);
                }
              } else if (o.druh === "text" && /podeps|podpis/i.test(bezDiakritiky(o.text))) t.k.znamky.push("text zmiňuje podpis");
            } catch {
              /* soubor nejde přečíst – zůstává jen podle názvu */
            }
          }
          top.sort((a, b) => b.k.skore - a.k.skore);
        }
        const info = {
          druh: DRUHY[druh],
          projekt: mista.map((m) => zobrazCestu(m)),
          nalezeno: vsechny.length,
          kandidati: top.map((x) => ({ cesta: zobrazCestu(x.misto, x.k.cesta), zmeneno: datum(x.k.zmeneno), velikost: velikost(x.k.velikost), znamky: x.k.znamky.join(", ") })),
          zkraceno: zkraceno || undefined,
          skenNize: ukazano,
          pokyn: !vsechny.length
            ? "V projektu jsem nic takového nenašel (podle názvů souborů a složek). Nabídni soubory_prehled projektu."
            : podepsana
            ? "Podepsaná verze se pozná jistě až na stránce: u skenu níže zkontroluj podpis a razítko. Kandidát s textem bez známek podpisu je spíš nepodepsaný návrh."
            : undefined,
        };
        return { content: [{ type: "text" as const, text: JSON.stringify(info) }, ...obrazky] };
      } catch (e) {
        return errorResult(e);
      }
    },
  );

  server.registerTool(
    "soubory_co_je_noveho",
    {
      title: "Soubory – co je nového",
      description:
        "Newest files in a folder over the last N days (default 7), grouped by project (for 100-Obchod, 300-Realizace and 400-Servis). Default folder: 100-Obchod. Uses the nightly index plus what changed since.",
      inputSchema: z.object({
        slozka: z.string().max(80).optional().describe("Top folder (default 100-Obchod)."),
        cesta: z.string().max(400).optional().describe("Path inside it, e.g. a year or a project."),
        dni: z.number().int().min(1).max(365).optional().describe("How many days back (default 7)."),
      }),
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ slozka, cesta, dni }, ctx) => {
      try {
        const user = getUserFromCtx(ctx);
        const u = urciUmisteni(slozka?.trim() || cesta?.trim() ? slozka : "ecz-obchod", cesta, user.upn);
        const n = await volejJson<Nove>("nove", { koren: u.koren.id, cesta: u.cesta, dni: dni ?? 7, max: 200 });
        const projektove = MISTA_PROJEKTU.some((m) => m.id === u.koren.id);
        const hloubka = projektove ? Math.max(0, 2 - (u.cesta ? u.cesta.split("\\").length : 0)) : 1;
        const skupiny = new Map<string, { posledni?: string; souboru: number; soubory: string[] }>();
        for (const f of n.soubory) {
          const c = f.cesta.split("\\");
          const klic = c.length > hloubka ? c.slice(0, hloubka).join("\\") : "";
          const g = skupiny.get(klic) ?? { souboru: 0, soubory: [] };
          g.souboru++;
          g.posledni ??= f.zmeneno;
          if (g.soubory.length < 5) g.soubory.push(c.slice(hloubka).join("\\"));
          skupiny.set(klic, g);
        }
        return textResult({
          slozka: zobrazCestu(u),
          dni: dni ?? 7,
          souboru: n.celkem,
          skupiny: [...skupiny.entries()].slice(0, 30).map(([k, g]) => ({ kde: zobrazCestu(u, k), souboru: g.souboru, naposledy: datum(g.posledni), napr: g.soubory })),
          zkraceno: n.zkraceno || n.celkem > 200 || undefined,
          index: n.index ? `noční index z ${datum(n.index)}` : "bez indexu (prošel jsem disk)",
        });
      } catch (e) {
        return errorResult(e);
      }
    },
  );

  server.registerTool(
    "soubory_kontrola_projektu",
    {
      title: "Soubory – kontrola projektu",
      description:
        "Check one project folder for order: empty folders, files loose in the project root, a template copy nested inside a subfolder by mistake, template/sample files (vzor, or files much older than the project), and whether a contract and a signed contract are there. Read-only; suggests a clean-up, which is done only through soubory_pripravit_presun / soubory_pripravit_smazani with the user's yes.",
      inputSchema: z.object({
        projekt: z.string().max(120).optional().describe("Project number or name (when the folder is not known)."),
        slozka: z.string().max(80).optional(),
        cesta: z.string().max(400).optional().describe("Project folder, e.g. '2018\\\\PRO-18-125 RD Polák_Bukovina' or a pasted V:\\\\ path."),
      }),
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ projekt, slozka, cesta }, ctx) => {
      try {
        const user = getUserFromCtx(ctx);
        let u: Umisteni;
        if (slozka?.trim() || cesta?.trim()) u = urciUmisteni(slozka, cesta, user.upn);
        else {
          if (!projekt?.trim()) throw new ToolInputError("Řekni, který projekt.");
          const n = await najdiProjekty(projekt, user.upn);
          const obchod = n.filter((x) => x.skore === n[0]?.skore);
          if (obchod.length !== 1) return textResult({ vicProjektu: obchod.length > 1, projekty: obchod.slice(0, 10).map((x) => zobrazCestu(x.misto)), pokyn: obchod.length ? "Zeptej se, který projekt (nebo kterou jeho složku) zkontrolovat." : "Projekt jsem nenašel." });
          u = obchod[0].misto;
        }
        if (!u.cesta) throw new ToolInputError("Zadej složku projektu, ne celou povolenou složku.");
        const i = await volejJson<Info>("info", { koren: u.koren.id, cesta: u.cesta });
        if (i.typ !== "slozka") throw new ToolInputError("To je soubor, ne složka projektu.");
        const s = await volejJson<SouboryPod>("soubory", { koren: u.koren.id, cesta: u.cesta, max: 5000 });
        const k = zkontrolujProjekt(s, rokProjektu(u.cesta));
        const omez = (a: string[]) => (a.length > 25 ? [...a.slice(0, 25), `… a dalších ${a.length - 25}`] : a);
        return textResult({
          projekt: zobrazCestu(u),
          souboru: k.souboru,
          prazdneSlozky: omez(k.prazdne),
          volneVKoreni: omez(k.volneVKoreni),
          vnorenaSablona: omez(k.vnorenaSablona),
          vzoryNeboStare: omez(k.vzory),
          smlouva: k.maPodepsanouSmlouvu ? "je, i podle názvu podepsaná" : k.maSmlouvu ? "je, podepsaná podle názvu ne (ověř soubory_najdi_dokument s podepsana)" : "nenašel jsem",
          zkraceno: s.zkraceno || undefined,
          pokyn: "Navrhni uživateli úklid (přesunout volné soubory do správné podsložky, vnořenou šablonu a vzory do koše). Nic neměň bez jeho souhlasu: každý krok přes soubory_pripravit_* a potvrzení.",
        });
      } catch (e) {
        return errorResult(e);
      }
    },
  );
};
