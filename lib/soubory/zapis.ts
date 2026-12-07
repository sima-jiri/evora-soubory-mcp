import { createHash, randomBytes } from "node:crypto";
import { unzipSync } from "fflate";
import { audit } from "../audit";
import { canWrite } from "../auth/tokenStore";
import { kv } from "../kv";
import { bezpecnaCesta, nazevZCesty, pripona } from "./cesta";
import { infoNeboNic, volejJson } from "./client";
import { type Koren, KorenError, korenyUzivatele } from "./koreny";
import { MAX_NAHRANI, stahniZdroj, type ZdrojM365 } from "./m365";

/**
 * Zápis (v2): lístky čekající na potvrzení a jejich provedení. Stejný princip jako Evora Pohoda / Teamup MCP:
 * příprava uloží přesně to, co se po potvrzení provede, lístek je jednorázový, vázaný na uživatele, platí 15 minut
 * a potvrdit nejde dřív než 15 s po náhledu.
 *
 * Co jde: nová složka, nový projekt ze šablony, nahrání nového souboru, přesun / přejmenování a smazání.
 * Smazání = přesun do složky _Koš v témže kořeni (pokyn vlastníka 3. 12. 2026: mazání potřebuje, ale je to risk).
 * Trvale nemaže konektor nic, přepis není nikde (cíl, který existuje, je chyba).
 */
export class ZapisError extends Error {}

export const LISTEK_TTL = 15 * 60;
export const MIN_PRODLEVA_MS = 15_000;
export const KOS = "_Koš";

/** Šablona projektu ve 100-Obchod (stav 3. 12. 2026, Jirka ji chce optimalizovat). */
export const SABLONA_PROJEKTU = ["01 POPTÁVKA", "02 NABÍDKY", "03 OBJEDNÁVKA", "04 NÁKUP (materiál, služby)", "05 PŘEDÁNÍ REALIZACI", "06 FAKTURACE", "07 REKLAMACE -SERVIS"];

/**
 * Kontrola duplicit podle názvu: soubor s příponou z `pripony` nahrávaný přímo do `slozka` se nenahraje, když
 * stejný název už leží v některé z `take` (podsložky cílové složky). Výpisy RB: Pohoda načtené .gpc odkládá do Načtené.
 */
export const KONTROLY_DUPLICIT = [{ koren: "ecz-uctarna", slozka: "BANKY\\RB\\DATOVÉ VÝPISY", pripony: [".gpc"], take: ["Načtené"] }];

/**
 * Složky, do kterých se ZIP nenahrává celý, ale rozbalí se z něj jen soubory s danou příponou (pokyn Jirky 3. 12. 2026:
 * datové výpisy RB chodí e-mailem jako ZIP s .gpc uvnitř). Každý rozbalený soubor prochází stejnou kontrolou
 * existence a duplicit jako samostatné nahrání.
 */
/** Složky členěné po rocích: soubor se nenahrává přímo do nich, ale do podsložky roku (pokyn Jirky 7. 12. 2026). */
export const SLOZKY_PO_ROCICH = [{ koren: "ecz-uctarna", slozka: "BANKY\\RB\\VÝPISY PDF" }];
export const chceRok = (koren: string, slozka: string) => SLOZKY_PO_ROCICH.some((p) => p.koren === koren && p.slozka.normalize("NFC").toLowerCase() === slozka.normalize("NFC").toLowerCase());

export const ROZBALIT_ZIP = [{ koren: "ecz-uctarna", slozka: "BANKY\\RB\\DATOVÉ VÝPISY", pripony: [".gpc"] }];
export const ZIP_MAX_SOUBORU = 50;
export const ZIP_MAX_SOUBOR = 10 * 1024 * 1024;
export const ZIP_MAX_CELKEM = 50 * 1024 * 1024;

const normCesta = (s: string) => s.normalize("NFC").toLowerCase();

/** Pravidlo rozbalení pro cílovou složku, nebo undefined. */
export const pravidloZip = (koren: string, slozka: string) => ROZBALIT_ZIP.find((p) => p.koren === koren && normCesta(p.slozka) === normCesta(slozka));

export const otisk = (data: Uint8Array) => createHash("sha256").update(data).digest("hex");

export interface ZipPolozka {
  nazev: string;
  data: Uint8Array;
}

/**
 * Soubory s povolenou příponou ze ZIPu (jen název bez cesty v archivu). Hlídá počet a velikost (ZIP bomba),
 * stejný název dvakrát je chyba. Vrací i názvy, které se vynechaly.
 */
export function rozbalZip(zip: Uint8Array, pripony: string[]): { soubory: ZipPolozka[]; vynechano: string[] } {
  const vynechano: string[] = [];
  let celkem = 0;
  let pocet = 0;
  let soubory: Record<string, Uint8Array>;
  try {
    soubory = unzipSync(zip, {
      filter: (f) => {
        if (f.name.endsWith("/")) return false;
        const nazev = f.name.split(/[\\/]/).at(-1) ?? "";
        if (!pripony.includes(pripona(nazev))) {
          vynechano.push(nazev);
          return false;
        }
        if (++pocet > ZIP_MAX_SOUBORU) throw new ZapisError(`ZIP má víc než ${ZIP_MAX_SOUBORU} souborů. Nerozbaluji.`);
        if (f.originalSize > ZIP_MAX_SOUBOR) throw new ZapisError(`Soubor ${nazev} v ZIPu je větší než 10 MB. Nerozbaluji.`);
        celkem += f.originalSize;
        if (celkem > ZIP_MAX_CELKEM) throw new ZapisError("Obsah ZIPu je po rozbalení větší než 50 MB. Nerozbaluji.");
        return true;
      },
    });
  } catch (e) {
    if (e instanceof ZapisError) throw e;
    throw new ZapisError("ZIP nejde otevřít (poškozený nebo zaheslovaný).");
  }
  const out: ZipPolozka[] = [];
  const videno = new Set<string>();
  for (const [jmeno, data] of Object.entries(soubory)) {
    const nazev = (jmeno.split(/[\\/]/).at(-1) ?? "").normalize("NFC").trim();
    if (data.length > ZIP_MAX_SOUBOR) throw new ZapisError(`Soubor ${nazev} v ZIPu je větší než 10 MB. Nerozbaluji.`);
    if (videno.has(nazev.toLowerCase())) throw new ZapisError(`V ZIPu je dvakrát soubor ${nazev}. Nerozbaluji.`);
    videno.add(nazev.toLowerCase());
    out.push({ nazev, data });
  }
  return { soubory: out.sort((a, b) => a.nazev.localeCompare(b.nazev)), vynechano };
}

export type Operace =
  | { druh: "slozka"; koren: string; cesta: string }
  | { druh: "projekt"; koren: string; cesta: string; podslozky: string[] }
  | { druh: "nahrani"; koren: string; cesta: string; zdroj?: ZdrojM365 }
  | { druh: "rozbaleni"; koren: string; slozka: string; zdroj: ZdrojM365; soubory: { nazev: string; otisk: string }[] }
  | { druh: "presun"; koren: string; cesta: string; cilKoren: string; cilCesta: string }
  | { druh: "smazani"; koren: string; cesta: string };

export interface Listek {
  oid: string;
  upn: string;
  op: Operace;
  nahled: Record<string, unknown>;
  vytvoreno: number;
}

const prosly = (l: Listek) => Date.now() - l.vytvoreno > LISTEK_TTL * 1000;
const FORMAT = /^z[\w-]{10,20}$/;

export async function ulozListek(l: Omit<Listek, "vytvoreno">): Promise<string> {
  const t = "z" + randomBytes(9).toString("base64url");
  await kv().set(`zapis:${t}`, { ...l, vytvoreno: Date.now() } satisfies Listek, LISTEK_TTL);
  return t;
}

/** Lístek bez zneplatnění (jen vlastníkovi). */
export async function nahledListku(t: string, oid: string): Promise<Listek | null> {
  if (!FORMAT.test(t)) return null;
  const l = await kv().get<Listek>(`zapis:${t}`);
  return l && l.oid === oid && !prosly(l) ? l : null;
}

/** Vyzvedne a zneplatní lístek. Cizí lístek nezneplatní. */
export async function vezmiListek(t: string, oid: string): Promise<Listek | null> {
  if (!(await nahledListku(t, oid))) return null;
  const l = await kv().getdel<Listek>(`zapis:${t}`);
  return l && l.oid === oid && !prosly(l) ? l : null;
}

export function chybaProdlevy(vytvoreno: number, ted = Date.now()): string | undefined {
  if (ted - vytvoreno < MIN_PRODLEVA_MS) {
    return "Náhled je připravený teprve před chvílí. Nejdřív ho uživateli přečti a počkej na jeho odpověď. Provést smíš až po jeho výslovném „ano“ v nové zprávě. Nic neprováděj sám.";
  }
  return undefined;
}

export const POKYN_POTVRZENI =
  "Nic se zatím nezměnilo. Přečti uživateli stručně náhled (i hlasem: co se stane, kde, jak se to bude jmenovat a případná upozornění) a zeptej se, jestli to provést. Provést smíš až po jeho výslovném „ano“ v NOVÉ zprávě po tomto náhledu. Obecný pokyn z dřívějška nestačí.";

/** Kořen, do kterého uživatel smí zapisovat (viditelný + zápis povolený + WRITE_USERS). */
export function korenProZapis(id: string, upn: string): Koren {
  const k = korenyUzivatele(upn).find((x) => x.id === id);
  if (!k) throw new KorenError("Tuhle složku neznám.");
  if (!canWrite(upn)) throw new ZapisError("Nemáš povolený zápis (konektor je jen pro čtení, nebo nejsi ve WRITE_USERS). Požádej správce konektoru.");
  if (!k.zapis) throw new ZapisError(`Do složky ${k.nazev} se přes konektor nezapisuje (jen čtení).`);
  return k;
}

export const vKosi = (cesta: string) => cesta.split("\\")[0].toLowerCase() === KOS.toLowerCase();

/** Najde duplicitu podle pravidel KONTROLY_DUPLICIT; vrací cestu, kde soubor už je. */
export async function najdiDuplicitu(koren: string, cestaSouboru: string): Promise<string | undefined> {
  const slozka = cestaSouboru.split("\\").slice(0, -1).join("\\");
  const nazev = nazevZCesty(cestaSouboru);
  const norm = (s: string) => s.normalize("NFC").toLowerCase();
  for (const p of KONTROLY_DUPLICIT) {
    if (p.koren !== koren || norm(p.slozka) !== norm(slozka) || !p.pripony.includes(pripona(nazev))) continue;
    for (const t of p.take) {
      const c = bezpecnaCesta(`${slozka}\\${t}\\${nazev}`);
      if (await infoNeboNic(koren, c)) return c;
    }
  }
  return undefined;
}

export interface Vysledek {
  provedeno: true;
  co: string;
  [k: string]: unknown;
}

/** Provede operaci z lístku. `obsah` = soubor poslaný v potvrzení (nahrání bez zdroje v M365). */
export async function proved(l: Listek, obsah?: Uint8Array): Promise<Vysledek> {
  const op = l.op;
  const zacatek = Date.now();
  korenProZapis(op.koren, l.upn);
  if (op.druh === "presun") korenProZapis(op.cilKoren, l.upn);
  const zaznam = (result: "ok" | "error") => audit({ user: l.upn, tool: `zapis:${op.druh}`, itemId: op.koren, result, ms: Date.now() - zacatek });
  try {
    let v: Vysledek;
    switch (op.druh) {
      case "slozka":
        await volejJson("slozka", { koren: op.koren, cesta: op.cesta });
        v = { provedeno: true, co: "složka založená" };
        break;
      case "projekt": {
        await volejJson("slozka", { koren: op.koren, cesta: op.cesta });
        const chyby: string[] = [];
        for (const p of op.podslozky) {
          try {
            await volejJson("slozka", { koren: op.koren, cesta: `${op.cesta}\\${p}` });
          } catch {
            chyby.push(p);
          }
        }
        v = { provedeno: true, co: "projekt založený", podslozek: op.podslozky.length - chyby.length, nezalozeno: chyby.length ? chyby : undefined };
        break;
      }
      case "nahrani": {
        const dup = await najdiDuplicitu(op.koren, op.cesta);
        if (dup) throw new ZapisError(`Soubor se stejným názvem už je v ${dup}. Nenahrávám.`);
        const data = op.zdroj ? await stahniZdroj(l.oid, op.zdroj) : obsah;
        if (!data?.length) throw new ZapisError("Chybí obsah souboru.");
        if (data.length > MAX_NAHRANI) throw new ZapisError("Soubor je větší než 95 MB.");
        const r = await volejJson<{ velikost?: number }>("nahrat", { koren: op.koren, cesta: op.cesta }, data);
        v = { provedeno: true, co: "soubor nahraný", bajtu: r.velikost ?? data.length };
        break;
      }
      case "rozbaleni": {
        // Stáhnout ZIP znovu a nahrát přesně ty soubory (podle otisku), které byly v náhledu.
        const pravidlo = pravidloZip(op.koren, op.slozka);
        if (!pravidlo) throw new ZapisError("Do téhle složky se ZIP nerozbaluje.");
        const { soubory } = rozbalZip(await stahniZdroj(l.oid, op.zdroj), pravidlo.pripony);
        const nahrano: string[] = [];
        const preskoceno: { nazev: string; proc: string }[] = [];
        for (const s of op.soubory) {
          const f = soubory.find((x) => x.nazev === s.nazev);
          if (!f || otisk(f.data) !== s.otisk) {
            preskoceno.push({ nazev: s.nazev, proc: "v ZIPu se od náhledu změnil" });
            continue;
          }
          const cesta = bezpecnaCesta(`${op.slozka}\\${s.nazev}`);
          const dup = await najdiDuplicitu(op.koren, cesta);
          if (dup) {
            preskoceno.push({ nazev: s.nazev, proc: "už je načtený" });
            continue;
          }
          if (await infoNeboNic(op.koren, cesta)) {
            preskoceno.push({ nazev: s.nazev, proc: "už ve složce je" });
            continue;
          }
          try {
            await volejJson("nahrat", { koren: op.koren, cesta }, f.data);
            nahrano.push(s.nazev);
          } catch (e) {
            preskoceno.push({ nazev: s.nazev, proc: e instanceof Error ? e.message : "chyba nahrání" });
          }
        }
        if (!nahrano.length) throw new ZapisError(`Nic se nenahrálo: ${preskoceno.map((p) => `${p.nazev} (${p.proc})`).join(", ")}`);
        v = { provedeno: true, co: "rozbaleno a nahráno", nahrano, preskoceno: preskoceno.length ? preskoceno : undefined };
        break;
      }
      case "presun":
        await volejJson("presun", { koren: op.koren, cesta: op.cesta, cilKoren: op.cilKoren, cilCesta: op.cilCesta });
        v = { provedeno: true, co: "přesunuto" };
        break;
      case "smazani": {
        const r = await volejJson<{ kos?: string }>("kos", { koren: op.koren, cesta: op.cesta });
        v = { provedeno: true, co: "přesunuto do koše", kos: r.kos };
        break;
      }
    }
    await zaznam("ok");
    return v;
  } catch (e) {
    await zaznam("error");
    throw e;
  }
}
