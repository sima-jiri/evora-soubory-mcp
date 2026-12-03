import { randomBytes } from "node:crypto";
import { kv } from "../kv";

/**
 * Odkazy ke stažení: lístek drží jen uživatele, id kořene a relativní cestu, platí 15 minut.
 * Odkaz vede na adresu konektoru (/api/soubor/{lístek}); adresa služby ani klíč se ven nedostanou.
 */
export const STAZENI_TTL = 15 * 60;

export interface ListekStazeni {
  kdo: string;
  koren: string;
  cesta: string;
}

export async function vytvorListekStazeni(l: ListekStazeni): Promise<string> {
  const t = "s" + randomBytes(18).toString("base64url");
  await kv().set(`stazeni:${t}`, l, STAZENI_TTL);
  return t;
}

export async function listekStazeni(t: string): Promise<ListekStazeni | null> {
  if (!/^s[\w-]{20,30}$/.test(t)) return null;
  return kv().get<ListekStazeni>(`stazeni:${t}`);
}

/** Typy, které prohlížeč smí zobrazit přímo; vše ostatní (HTML, SVG, …) se jen stáhne. */
export const ZOBRAZIT: Record<string, string> = {
  ".pdf": "application/pdf",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".txt": "text/plain; charset=utf-8",
};
