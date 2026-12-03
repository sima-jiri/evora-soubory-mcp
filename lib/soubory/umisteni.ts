import { bezpecnaCesta, CestaError } from "./cesta";
import { type Koren, KorenError, najdiKoren } from "./koreny";

/**
 * Z toho, co řekne uživatel, udělá kořen + relativní cestu. Přijme:
 *   slozka „100-Obchod“ + cesta „Projekt X\01 POPTÁVKA“,
 *   nebo jen cestu „100-Obchod\Projekt X“, „V:\100-Obchod\Projekt X“, „Y:\Evora CZ\100-Obchod\…“,
 *   „\\evoraserver.evora.local\Evora CZ\100-Obchod\…“.
 * Absolutní cesta se jen rozloží – na server jde vždy id kořene a relativní cesta.
 */
export interface Umisteni {
  koren: Koren;
  cesta: string;
}

const PREFIXY = [/^\\\\evoraserver(\.evora\.local)?\\evora cz\\/i, /^[a-z]:\\evora cz\\/i, /^[a-z]:\\/i];

export function urciUmisteni(slozka: string | undefined, cesta: string | undefined, upn: string): Umisteni {
  if (slozka?.trim()) return { koren: najdiKoren(slozka.trim(), upn), cesta: bezpecnaCesta(cesta) };
  let s = (cesta ?? "").normalize("NFC").trim().replace(/\//g, "\\");
  if (!s) throw new KorenError("Řekni, ve které složce (např. 100-Obchod).");
  for (const p of PREFIXY) {
    if (p.test(s)) {
      s = s.replace(p, "");
      break;
    }
  }
  if (/^[a-z]:/i.test(s) || s.startsWith("\\\\")) throw new CestaError("Tahle cesta nevede do žádné povolené složky.");
  const [prvni, ...zbytek] = s.split(/\\+/).filter(Boolean);
  return { koren: najdiKoren(prvni, upn), cesta: bezpecnaCesta(zbytek.join("\\")) };
}

/** Cesta pro zobrazení uživateli, jak ji zná z disku V:. */
export const zobrazCestu = (u: Umisteni, dalsi?: string) => [u.koren.nazev, u.cesta, dalsi].filter(Boolean).join("\\");

export function velikost(b: number | undefined): string | undefined {
  if (b === undefined) return undefined;
  if (b < 1024) return `${b} B`;
  if (b < 1024 * 1024) return `${Math.round(b / 1024)} kB`;
  if (b < 1024 * 1024 * 1024) return `${(b / 1024 / 1024).toFixed(1).replace(".", ",")} MB`;
  return `${(b / 1024 / 1024 / 1024).toFixed(1).replace(".", ",")} GB`;
}

/** „2026-09-07T11:22:00“ → „7. 9. 2026“ (datum stačí, čas jen u dnešních změn). */
export function datum(iso: string | undefined): string | undefined {
  if (!iso) return undefined;
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(iso);
  if (!m) return iso;
  return `${Number(m[3])}. ${Number(m[2])}. ${m[1]}`;
}
