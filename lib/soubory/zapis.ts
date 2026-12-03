import { randomBytes } from "node:crypto";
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

export type Operace =
  | { druh: "slozka"; koren: string; cesta: string }
  | { druh: "projekt"; koren: string; cesta: string; podslozky: string[] }
  | { druh: "nahrani"; koren: string; cesta: string; zdroj?: ZdrojM365 }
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
