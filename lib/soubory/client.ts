/**
 * Klient služby „soubory“ na EVORASERVERu (server/soubory/soubory-sluzba.ps1).
 *
 * Služba poslouchá jen pro localhost a ven je dostupná výhradně přes Cloudflare Tunnel s Access
 * (servisní token, stejný jako u mServerů Pohody) a navíc chce sdílený klíč v hlavičce X-Soubory-Klic.
 * Konektor posílá vždy jen id kořene + relativní cestu; absolutní cestu na disku zná jen služba.
 *
 * Konfigurace (Vercel):
 *   SOUBORY_SLUZBA_URL    např. https://soubory.evora-api.app
 *   SOUBORY_SLUZBA_KLIC   sdílený klíč služby (Sensitive, ≥ 32 znaků; na serveru v klic.txt)
 *   CF_ACCESS_CLIENT_ID / CF_ACCESS_CLIENT_SECRET   servisní token Cloudflare Access (Sensitive)
 *
 * Čtení jde přes GET, zápis (v2) jen přes POST na čtyři akce: nová složka, nahrání nového souboru, přesun a koš.
 * Trvalé mazání ani přepis služba neumí a konektor je nikdy nepošle; „smazat“ = přesun do _Koš v témže kořeni.
 */
export class SluzbaError extends Error {
  constructor(
    message: string,
    public status = 502,
  ) {
    super(message);
  }
}

const CTENI = ["zdravi", "vypis", "strom", "hledat", "info", "soubor", "slozky", "soubory", "nove"] as const;
const ZAPIS = ["slozka", "nahrat", "presun", "kos"] as const;
const POVOLENE_AKCE: readonly string[] = [...CTENI, ...ZAPIS];
export type AkceCteni = (typeof CTENI)[number];
export type AkceZapisu = (typeof ZAPIS)[number];
export type Akce = AkceCteni | AkceZapisu;
const jeZapis = (a: Akce): a is AkceZapisu => (ZAPIS as readonly string[]).includes(a);

function sluzba(): { url: string; klic: string } {
  const url = process.env.SOUBORY_SLUZBA_URL?.replace(/\/+$/, "");
  const klic = process.env.SOUBORY_SLUZBA_KLIC;
  if (!url || !klic) throw new SluzbaError("Služba na serveru zatím není nastavená (SOUBORY_SLUZBA_URL, SOUBORY_SLUZBA_KLIC).", 503);
  if (klic.length < 32) throw new SluzbaError("Klíč služby je kratší než 32 znaků.", 503);
  if (!url.startsWith("https://") && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(url)) throw new SluzbaError("SOUBORY_SLUZBA_URL musí být https.", 503);
  return { url, klic };
}

export function sluzbaNastavena(): boolean {
  return !!process.env.SOUBORY_SLUZBA_URL && !!process.env.SOUBORY_SLUZBA_KLIC;
}

/** Hledání po disku může trvat; služba sama končí po 12 s (strom/složky/soubory po 6 s přejdou na index) a vrátí, co našla. */
const TIMEOUT: Record<Akce, number> = { zdravi: 10_000, vypis: 20_000, strom: 30_000, hledat: 30_000, info: 10_000, soubor: 280_000, slozky: 30_000, soubory: 30_000, nove: 45_000, slozka: 15_000, nahrat: 280_000, presun: 60_000, kos: 60_000 };

export async function volej(akce: Akce, parametry: Record<string, string | number | undefined>, telo?: Uint8Array): Promise<Response> {
  if (!POVOLENE_AKCE.includes(akce)) throw new SluzbaError("Nepovolená operace.", 400);
  const { url, klic } = sluzba();
  const u = new URL(`${url}/${akce}`);
  for (const [k, v] of Object.entries(parametry)) if (v !== undefined && v !== "") u.searchParams.set(k, String(v));
  const h: Record<string, string> = { "x-soubory-klic": klic };
  if (process.env.CF_ACCESS_CLIENT_ID && process.env.CF_ACCESS_CLIENT_SECRET) {
    h["cf-access-client-id"] = process.env.CF_ACCESS_CLIENT_ID;
    h["cf-access-client-secret"] = process.env.CF_ACCESS_CLIENT_SECRET;
  }
  let res: Response;
  try {
    if (telo && akce !== "nahrat") throw new SluzbaError("Nepovolená operace.", 400);
    if (telo) h["content-type"] = "application/octet-stream";
    res = await fetch(u, { method: jeZapis(akce) ? "POST" : "GET", headers: h, body: telo as BodyInit | undefined, redirect: "manual", signal: AbortSignal.timeout(TIMEOUT[akce]) });
  } catch (e) {
    if (e instanceof SluzbaError) throw e;
    const timeout = e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError");
    throw new SluzbaError(timeout ? "Služba na serveru neodpověděla včas. Vyřizuje dotazy po jednom, takže čeká na jiný dlouhý dotaz nebo zrovna běží indexace. Zkus to za chvíli, nebo užší složku." : "Služba na serveru neodpovídá (server, tunel nebo úloha v Plánovači).", 504);
  }
  if (res.status === 403 && (res.headers.get("cf-access-domain") || res.headers.get("cf-mitigated"))) {
    throw new SluzbaError("Cloudflare Access odmítl přístup ke službě (zkontroluj CF_ACCESS_CLIENT_ID a CF_ACCESS_CLIENT_SECRET).", 502);
  }
  if (res.status >= 300 && res.status < 400) throw new SluzbaError("Služba přesměrovává – pravděpodobně přihlášení Cloudflare Access. Zkontroluj servisní token.", 502);
  if (!res.ok) {
    let zprava = `Služba vrátila chybu ${res.status}.`;
    try {
      const j = (await res.json()) as { chyba?: string };
      if (typeof j.chyba === "string" && j.chyba) zprava = j.chyba;
    } catch {
      /* tělo není JSON */
    }
    throw new SluzbaError(zprava, res.status === 401 ? 502 : res.status);
  }
  return res;
}

export async function volejJson<T>(akce: Exclude<Akce, "soubor">, parametry: Record<string, string | number | undefined>, telo?: Uint8Array): Promise<T> {
  const res = await volej(akce, parametry, telo);
  try {
    return (await res.json()) as T;
  } catch {
    throw new SluzbaError("Služba vrátila neplatnou odpověď.", 502);
  }
}

/* ---------- Tvary odpovědí služby ---------- */

export interface Polozka {
  nazev: string;
  velikost?: number;
  zmeneno?: string;
}
export interface Vypis {
  slozky: Polozka[];
  soubory: Polozka[];
  celkem: number;
  dalsi?: number;
}
export interface UzelStromu {
  nazev: string;
  /** Souborů přímo v této složce. */
  souboru: number;
  /** Souborů v celé větvi (i hlouběji, než strom ukazuje). */
  souboruCelkem: number;
  velikostCelkem: number;
  posledniZmena?: string;
  slozky?: UzelStromu[];
  /** Služba do složky nemá přístup (počty jsou 0). */
  nepristupna?: boolean;
  /** Podsložky existují, ale jsou pod zvolenou hloubkou. */
  dalsiSlozek?: number;
}
export interface Strom {
  koren: UzelStromu;
  zkraceno?: boolean;
  /** Spočítané z nočního indexu z tohoto času. */
  index?: string;
}
export interface Nalez {
  cesta: string;
  typ: "slozka" | "soubor";
  velikost?: number;
  zmeneno?: string;
}
export interface Hledani {
  vysledky: Nalez[];
  zkraceno?: boolean;
  prohledano: number;
  /** Hledalo se v nočním indexu z tohoto času (jinak přímo na disku). */
  index?: string;
}
export interface Slozky {
  slozky: { cesta: string; zmeneno?: string }[];
  zkraceno?: boolean;
  index?: string;
}
export interface SouboryPod {
  slozky: string[];
  soubory: { cesta: string; velikost: number; zmeneno?: string }[];
  zkraceno?: boolean;
  index?: string;
}
export interface Nove {
  soubory: { cesta: string; velikost: number; zmeneno?: string }[];
  celkem: number;
  index?: string;
  zkraceno?: boolean;
}
export interface Info {
  typ: "slozka" | "soubor";
  velikost?: number;
  zmeneno?: string;
}
export interface Zdravi {
  ok: boolean;
  verze: string;
  koreny: { id: string; existuje: boolean; index?: string; indexBajtu?: number }[];
  /** Poslední běh indexu (beh.json): začátek, hotové složky s počtem položek, konec. */
  indexBeh?: { zacatek?: string; konec?: string; hotovo?: boolean; koreny?: Record<string, { polozek: number; sekund: number }> };
  /** 2 = index s názvy bez diakritiky (rychlé hledání), 1 = starý formát. */
  indexFormat?: string;
}

/** Info, nebo null když položka neexistuje (404). */
export async function infoNeboNic(koren: string, cesta: string): Promise<Info | null> {
  try {
    return await volejJson<Info>("info", { koren, cesta });
  } catch (e) {
    if (e instanceof SluzbaError && e.status === 404) return null;
    throw e;
  }
}
