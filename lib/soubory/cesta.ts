/**
 * Relativní cesta uvnitř kořene. Stejná pravidla kontroluje znovu i služba na serveru (dvě nezávislé vrstvy).
 * Odmítne: „..“, „.“, disk („C:“), UNC, alternativní datové proudy („:“), znaky Windows < > " | ? *,
 * řídicí znaky, koncovou tečku nebo mezeru a rezervované názvy (CON, NUL, COM1 …).
 * Vrací cestu s oddělovačem „\“ bez úvodního a koncového lomítka; prázdný řetězec = kořen sám.
 */
export class CestaError extends Error {}

export const MAX_DELKA_CESTY = 400;
const REZERVOVANE = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(\..*)?$/i;

export function overCastNazvu(c: string): void {
  if (c === "." || c === "..") throw new CestaError("Cesta nesmí obsahovat „.“ ani „..“.");
  if (/[<>:"|?*\x00-\x1f]/.test(c)) throw new CestaError("Cesta obsahuje nepovolený znak (< > : \" | ? * nebo řídicí znak).");
  if (c.endsWith(".") || c.endsWith(" ")) throw new CestaError("Název složky ani souboru nesmí končit tečkou nebo mezerou.");
  if (REZERVOVANE.test(c)) throw new CestaError(`Název „${c}“ Windows nepovolí.`);
  if (c.length > 200) throw new CestaError("Název je delší než 200 znaků.");
}

export function bezpecnaCesta(vstup: string | undefined | null): string {
  const s = (vstup ?? "").normalize("NFC").trim();
  if (!s) return "";
  if (/^[a-z]:/i.test(s) || s.startsWith("\\\\") || s.startsWith("//")) throw new CestaError("Zadej cestu uvnitř povolené složky, ne celou cestu na disku.");
  const casti = s.split(/[\\/]+/).filter((c) => c !== "");
  casti.forEach(overCastNazvu);
  const out = casti.join("\\");
  if (out.length > MAX_DELKA_CESTY) throw new CestaError("Cesta je moc dlouhá.");
  return out;
}

/** Spojí relativní cesty (obě už ověřené nebo k ověření). */
export function spoj(...casti: (string | undefined)[]): string {
  return bezpecnaCesta(casti.filter(Boolean).join("\\"));
}

export const nazevZCesty = (rel: string) => rel.split("\\").at(-1) ?? "";
export const pripona = (nazev: string) => (/\.[^.\\]+$/.exec(nazev)?.[0] ?? "").toLowerCase();
