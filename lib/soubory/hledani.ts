import { pripona } from "./cesta";

/**
 * Chytré hledání (funkce z analýzy složek 3. 12. 2026): projekt podle čísla v jakémkoli tvaru nebo jména,
 * dokument v projektu podle druhu a známek podpisu, kontrola projektu. Čisté funkce bez volání služby.
 */

export const bezDiakritiky = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase();

export interface CisloProjektu {
  rok: string;
  poradi: string;
}

/** Čísla projektů z dotazu: ECZ-26-110, PRO-14-192, 26-110, 14192. */
export function rozeberDotaz(dotaz: string): { cisla: CisloProjektu[]; slova: string[] } {
  let zbytek = ` ${bezDiakritiky(dotaz)} `;
  const cisla: CisloProjektu[] = [];
  const vzory = [/(?:ecz|pro|ede|esm|etr)[\s-]?(\d{2})[\s-]?(\d{3})(?!\d)/g, /(?<![\d-])(\d{2})-(\d{3})(?![\d-])/g, /(?<![\d-])(\d{2})(\d{3})(?![\d-])/g];
  for (const v of vzory) {
    zbytek = zbytek.replace(v, (_m, r: string, n: string) => {
      if (!cisla.some((c) => c.rok === r && c.poradi === n)) cisla.push({ rok: r, poradi: n });
      return " ";
    });
  }
  const slova = zbytek
    .split(/[\s,;_.()-]+/)
    .filter((w) => w.length >= 2 && !["rd", "projekt", "zakazka", "akce"].includes(w));
  return { cisla, slova };
}

/** Skóre shody názvu složky s dotazem (0 = neodpovídá). */
export function skoreProjektu(nazev: string, d: { cisla: CisloProjektu[]; slova: string[] }): number {
  const n = bezDiakritiky(nazev);
  let s = 0;
  if (d.cisla.length) {
    const cislo = d.cisla.some((c) => new RegExp(`(^|\\D)${c.rok}-?${c.poradi}(\\D|$)`).test(n));
    if (!cislo) return 0;
    s += 10;
  }
  if (d.slova.length) {
    const shod = d.slova.filter((w) => n.includes(w)).length;
    if (!d.cisla.length && shod < d.slova.length) return 0;
    s += shod * 2;
  }
  return s;
}

export type DruhDokumentu = "smlouva" | "nabidka" | "objednavka" | "faktura" | "predani" | "vykres" | "zprava";

const KLICE: Record<DruhDokumentu, RegExp> = {
  smlouva: /smlouv|(^|[^a-z])sod([^a-z]|$)|dodat(ek|ku)|(^|[^a-z])so ?d([^a-z]|$)/,
  nabidka: /nabid|cenov|kalkulac|rozpoc/,
  objednavka: /objedn|(^|[^a-z])obj([^a-z]|$)/,
  faktura: /faktur|(^|[^a-z])fa([^a-z]|$)|zalohov|danovy doklad/,
  predani: /predav|predani|protokol|reviz/,
  vykres: /vykres|pudorys|schema|(^|[^a-z])rez([^a-z]|$)|dwg/,
  zprava: /technick|(^|[^a-z])tz([^a-z]|$)|zprava/,
};
const VZOR = /vzor|sablon|template/;
const PODPIS = /podeps|podpis|signed|sken|scan|(^|[^a-z])pod?p([^a-z]|$)/;

export interface Kandidat {
  cesta: string;
  velikost: number;
  zmeneno?: string;
  skore: number;
  znamky: string[];
}

/** Soubory projektu seřazené podle shody s druhem dokumentu (vzory vynechané). */
export function kandidatiDokumentu(soubory: { cesta: string; velikost: number; zmeneno?: string }[], druh: DruhDokumentu, podepsana: boolean, slova: string[] = []): Kandidat[] {
  const out: Kandidat[] = [];
  for (const f of soubory) {
    const casti = f.cesta.split("\\");
    const nazev = bezDiakritiky(casti.at(-1)!);
    const slozky = bezDiakritiky(casti.slice(0, -1).join("\\"));
    if (VZOR.test(nazev) || VZOR.test(slozky)) continue;
    const p = pripona(nazev);
    const znamky: string[] = [];
    let s = 0;
    if (KLICE[druh].test(nazev)) {
      s += 6;
      znamky.push("název");
    } else if (KLICE[druh].test(slozky)) {
      s += 3;
      znamky.push("složka");
    } else continue;
    if (druh === "vykres" ? [".dwg", ".pdf"].includes(p) : p === ".pdf") s += 1;
    if (slova.length && slova.every((w) => nazev.includes(w))) s += 3;
    if (PODPIS.test(nazev)) {
      s += podepsana ? 5 : 1;
      znamky.push("podpis v názvu");
    }
    if (podepsana && [".docx", ".doc", ".xlsx"].includes(p)) s -= 3;
    out.push({ cesta: f.cesta, velikost: f.velikost, zmeneno: f.zmeneno, skore: s, znamky });
  }
  return out.sort((a, b) => b.skore - a.skore || (b.zmeneno ?? "").localeCompare(a.zmeneno ?? ""));
}

const SABLONA_NAZVY = ["01 poptavka", "01 projekt", "02 nabidky", "03 objednavka", "04 nakup", "05 predani realizaci", "06 fakturace", "07 reklamace", "08 projekt"];

export interface Kontrola {
  souboru: number;
  prazdne: string[];
  volneVKoreni: string[];
  vnorenaSablona: string[];
  vzory: string[];
  maSmlouvu: boolean;
  maPodepsanouSmlouvu: boolean;
}

/** Kontrola jednoho projektu z úplného seznamu jeho souborů a složek. `rok` = ročník projektu (ze složky). */
export function zkontrolujProjekt(seznam: { slozky: string[]; soubory: { cesta: string; zmeneno?: string }[] }, rok?: number): Kontrola {
  const plne = new Set<string>();
  for (const f of seznam.soubory) {
    const c = f.cesta.split("\\");
    for (let i = 1; i < c.length; i++) plne.add(c.slice(0, i).join("\\").toLowerCase());
  }
  const prazdne = seznam.slozky.filter((d) => !plne.has(d.toLowerCase()));
  // Jen nejvyšší prázdné (podsložky prázdné složky nevypisovat zvlášť).
  const prazdneHorni = prazdne.filter((d) => !prazdne.some((x) => x !== d && d.toLowerCase().startsWith(x.toLowerCase() + "\\")));
  const vnorenaSablona = seznam.slozky.filter((d) => {
    const c = d.split("\\");
    return c.length >= 2 && SABLONA_NAZVY.some((t) => bezDiakritiky(c.at(-1)!).startsWith(t)) && SABLONA_NAZVY.some((t) => bezDiakritiky(c[0]).startsWith(t));
  });
  const vzory = seznam.soubory
    .filter((f) => {
      const n = bezDiakritiky(f.cesta);
      const rokSouboru = Number(f.zmeneno?.slice(0, 4));
      return VZOR.test(n) || (!!rok && rokSouboru > 1990 && rokSouboru < rok - 2);
    })
    .map((f) => f.cesta);
  const smlouvy = kandidatiDokumentu(
    seznam.soubory.map((f) => ({ ...f, velikost: 0 })),
    "smlouva",
    true,
  );
  return {
    souboru: seznam.soubory.length,
    prazdne: prazdneHorni,
    volneVKoreni: seznam.soubory.filter((f) => !f.cesta.includes("\\")).map((f) => f.cesta),
    vnorenaSablona,
    vzory,
    maSmlouvu: smlouvy.length > 0,
    maPodepsanouSmlouvu: smlouvy.some((k) => k.znamky.includes("podpis v názvu")),
  };
}

/** Ročník projektu z cesty („2026\\ECZ-26-110 …“) nebo z čísla. */
export function rokProjektu(cesta: string): number | undefined {
  const r = /(?:^|\\)(20\d\d)(?:\\|$)/.exec(cesta)?.[1];
  if (r) return Number(r);
  const c = rozeberDotaz(cesta.split("\\").at(-1) ?? "").cisla[0];
  return c ? 2000 + Number(c.rok) : undefined;
}
