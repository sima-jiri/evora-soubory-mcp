import { config } from "../config";

/**
 * Povolené kořeny (allowlist). Konektor smí jen sem – nic jiného na serveru nevidí.
 *
 * Služba na EVORASERVERu zná ke každému `id` skutečnou složku (nastaveni.json, instalátor ji odvodí
 * ze sdílení „Evora CZ“). Konektor posílá vždy jen dvojici id + relativní cesta, nikdy absolutní cestu.
 *
 * Seznam složek dodal Jirka 3. 12. 2026. Práva jsou výchozí návrh:
 *  - `zapis` – smí se zakládat, nahrávat, přesouvat a mazat do koše (jen WRITE_USERS a SOUBORY_READ_ONLY=false),
 *  - `omezeno` – vidí jen uživatelé z SOUBORY_OMEZENE_USERS (Účtárna).
 * Přepsat jde celé JSONem v SOUBORY_KORENY (stejný tvar jako VYCHOZI).
 */
export interface Koren {
  id: string;
  /** Jak ho zná uživatel (shoda se složkou na disku V:). */
  nazev: string;
  /** Sdílení na serveru, pro zobrazení. */
  sdileni: string;
  popis: string;
  zapis: boolean;
  omezeno?: boolean;
  /** Tady se zakládají nové projekty. */
  projekty?: boolean;
}

const SDILENI = "\\\\evoraserver.evora.local\\Evora CZ";

const VYCHOZI: Koren[] = [
  { id: "ecz-uctarna", nazev: "040-Uctarna", sdileni: SDILENI, popis: "Účtárna Evora CZ (výpisy, doklady)", zapis: true, omezeno: true },
  { id: "ecz-obchod", nazev: "100-Obchod", sdileni: SDILENI, popis: "Obchod – projekty (poptávka, nabídky, objednávka, nákup, předání, fakturace, reklamace)", zapis: true, projekty: true },
  { id: "ecz-logistika", nazev: "200-Logistika", sdileni: SDILENI, popis: "Logistika", zapis: false },
  { id: "ecz-sklad", nazev: "210-Sklad", sdileni: SDILENI, popis: "Sklad", zapis: false },
  { id: "ecz-realizace", nazev: "300-Realizace", sdileni: SDILENI, popis: "Realizace", zapis: true },
  { id: "ecz-servis", nazev: "400-Servis", sdileni: SDILENI, popis: "Servis", zapis: true },
  { id: "ecz-dodavatele", nazev: "500-Dodavatele", sdileni: SDILENI, popis: "Dodavatelé – podklady, ceníky, katalogy", zapis: true },
  { id: "ecz-marketing", nazev: "600-Marketing", sdileni: SDILENI, popis: "Marketing", zapis: false },
  { id: "ecz-studijni", nazev: "800-Studijni Materialy", sdileni: SDILENI, popis: "Studijní materiály", zapis: false },
  { id: "ecz-verejne", nazev: "900-Verejne", sdileni: SDILENI, popis: "Veřejné", zapis: false },
];

export const ID_KORENE = /^[a-z0-9][a-z0-9-]{1,39}$/;

export function vsechnyKoreny(): Koren[] {
  const env = process.env.SOUBORY_KORENY;
  if (!env) return VYCHOZI;
  let data: unknown;
  try {
    data = JSON.parse(env);
  } catch {
    throw new Error("SOUBORY_KORENY není platný JSON.");
  }
  if (!Array.isArray(data)) throw new Error("SOUBORY_KORENY musí být pole.");
  return data.map((k) => {
    const r = k as Partial<Koren>;
    if (typeof r.id !== "string" || !ID_KORENE.test(r.id) || typeof r.nazev !== "string") throw new Error("SOUBORY_KORENY: každý kořen potřebuje id (a-z, 0-9, -) a nazev.");
    return { id: r.id, nazev: r.nazev, sdileni: r.sdileni ?? SDILENI, popis: r.popis ?? r.nazev, zapis: r.zapis === true, omezeno: r.omezeno === true || undefined, projekty: r.projekty === true || undefined };
  });
}

const omezeniUzivatele = () =>
  (process.env.SOUBORY_OMEZENE_USERS ?? "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);

export function smiCist(k: Koren, upn: string): boolean {
  const u = upn.toLowerCase();
  if (!config.allowedUsers.includes(u)) return false;
  return !k.omezeno || omezeniUzivatele().includes(u);
}

/** Kořeny, které uživatel vidí. */
export function korenyUzivatele(upn: string): Koren[] {
  return vsechnyKoreny().filter((k) => smiCist(k, upn));
}

export class KorenError extends Error {}

/**
 * Kořen podle id nebo názvu složky („100-Obchod“, „obchod“, „Obchod“). Nejednoznačné nebo neznámé = chyba
 * s nabídkou. Kořen, který uživatel nevidí, se chová jako neexistující.
 */
export function najdiKoren(dotaz: string, upn: string): Koren {
  const moje = korenyUzivatele(upn);
  const q = norm(dotaz);
  const presne = moje.filter((k) => norm(k.id) === q || norm(k.nazev) === q);
  if (presne.length === 1) return presne[0];
  const castecne = moje.filter((k) => norm(k.nazev).includes(q) || norm(k.id).includes(q));
  if (castecne.length === 1) return castecne[0];
  const nabidka = (castecne.length ? castecne : moje).map((k) => k.nazev).join(", ");
  throw new KorenError(castecne.length ? `„${dotaz}“ odpovídá víc složkám: ${nabidka}. Upřesni.` : `Složku „${dotaz}“ neznám. Povolené jsou: ${nabidka}.`);
}

function norm(s: string) {
  return s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[\s_]+/g, "-")
    .trim();
}
