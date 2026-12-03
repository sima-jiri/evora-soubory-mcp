import "./setup-env";
import { strToU8, zipSync } from "fflate";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bezpecnaCesta, CestaError } from "@/lib/soubory/cesta";
import { korenyUzivatele, najdiKoren, KorenError } from "@/lib/soubory/koreny";
import { textDocx, textXlsx, dekoduj } from "@/lib/soubory/text";
import { urciUmisteni } from "@/lib/soubory/umisteni";
import { registerSouboryTools } from "@/lib/tools/soubory";
import { registerSystemTools } from "@/lib/tools/system";
import { GET as stahni } from "@/app/api/soubor/[listek]/route";

const JA = "sima@evora.cz";

describe("cesty", () => {
  it("normalizuje oddělovače a prázdné části", () => {
    expect(bezpecnaCesta("Novák/01 POPTÁVKA\\\\nabídka.pdf")).toBe("Novák\\01 POPTÁVKA\\nabídka.pdf");
    expect(bezpecnaCesta("")).toBe("");
    expect(bezpecnaCesta("  ")).toBe("");
  });
  it.each([
    ["..\\Windows", "„..“"],
    ["a\\..\\..\\b", "„..“"],
    ["C:\\Windows", "uvnitř povolené"],
    ["\\\\server\\c$", "uvnitř povolené"],
    ["soubor.pdf:skryty", "nepovolený znak"],
    ["a\\b?.pdf", "nepovolený znak"],
    ["a\\CON", "Windows nepovolí"],
    ["a\\nul.txt", "Windows nepovolí"],
    ["slozka.\\x", "tečkou"],
    ["a\u0000b", "nepovolený znak"],
  ])("odmítne %s", (c, hlaska) => {
    expect(() => bezpecnaCesta(c)).toThrow(CestaError);
    expect(() => bezpecnaCesta(c)).toThrow(hlaska);
  });
});

describe("kořeny", () => {
  afterEach(() => {
    delete process.env.SOUBORY_OMEZENE_USERS;
    delete process.env.SOUBORY_KORENY;
  });
  it("najde složku podle názvu, části i bez diakritiky", () => {
    expect(najdiKoren("100-Obchod", JA).id).toBe("ecz-obchod");
    expect(najdiKoren("obchod", JA).id).toBe("ecz-obchod");
    expect(najdiKoren("studijni materialy", JA).id).toBe("ecz-studijni");
    expect(najdiKoren("ecz-servis", JA).id).toBe("ecz-servis");
  });
  it("neznámá a nejednoznačná složka je chyba s nabídkou", () => {
    expect(() => najdiKoren("Windows", JA)).toThrow(KorenError);
    expect(() => najdiKoren("0", JA)).toThrow("víc složkám");
  });
  it("Účtárnu vidí jen uživatelé z SOUBORY_OMEZENE_USERS", () => {
    expect(korenyUzivatele(JA).map((k) => k.nazev)).not.toContain("040-Uctarna");
    expect(() => najdiKoren("uctarna", JA)).toThrow(KorenError);
    process.env.SOUBORY_OMEZENE_USERS = "sima@evora.cz";
    expect(najdiKoren("uctarna", JA).id).toBe("ecz-uctarna");
  });
  it("uživatel mimo ALLOWED_USERS nevidí nic", () => {
    expect(korenyUzivatele("cizi@evora.cz")).toEqual([]);
  });
  it("seznam jde přepsat přes SOUBORY_KORENY", () => {
    process.env.SOUBORY_KORENY = JSON.stringify([{ id: "test-a", nazev: "A-Test" }]);
    expect(korenyUzivatele(JA).map((k) => k.id)).toEqual(["test-a"]);
    process.env.SOUBORY_KORENY = JSON.stringify([{ id: "../x", nazev: "x" }]);
    expect(() => korenyUzivatele(JA)).toThrow("SOUBORY_KORENY");
  });
});

describe("umístění z toho, co řekne uživatel", () => {
  it.each([
    [{ slozka: "obchod", cesta: "Novák\\01 POPTÁVKA" }, "ecz-obchod", "Novák\\01 POPTÁVKA"],
    [{ cesta: "100-Obchod\\Novák" }, "ecz-obchod", "Novák"],
    [{ cesta: "V:\\100-Obchod\\Novák" }, "ecz-obchod", "Novák"],
    [{ cesta: "Y:\\Evora CZ\\300-Realizace\\Akce" }, "ecz-realizace", "Akce"],
    [{ cesta: "\\\\evoraserver.evora.local\\Evora CZ\\400-Servis" }, "ecz-servis", ""],
    [{ cesta: "V:/500-Dodavatele/Ceníky" }, "ecz-dodavatele", "Ceníky"],
  ] as [{ slozka?: string; cesta: string }, string, string][])("%o", (vstup, koren, cesta) => {
    const u = urciUmisteni(vstup.slozka, vstup.cesta, JA);
    expect(u.koren.id).toBe(koren);
    expect(u.cesta).toBe(cesta);
  });
  it("cizí sdílení a disk odmítne", () => {
    expect(() => urciUmisteni(undefined, "\\\\evoraserver\\Pohoda_SQL\\x", JA)).toThrow();
    expect(() => urciUmisteni(undefined, "V:\\..\\Windows", JA)).toThrow();
    expect(() => urciUmisteni(undefined, "C:\\Windows\\System32", JA)).toThrow(KorenError);
  });
});

describe("čtení dokumentů", () => {
  it("DOCX: odstavce a tabulka", () => {
    const xml = `<w:document><w:body><w:p><w:r><w:t>Nabídka &amp; cena</w:t></w:r></w:p><w:tbl><w:tr><w:tc><w:p><w:r><w:t>Položka</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Kč</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body></w:document>`;
    const t = textDocx(zipSync({ "word/document.xml": strToU8(xml) }));
    expect(t).toContain("Nabídka & cena");
    expect(t).toContain("Položka");
    expect(t).toContain("Kč");
  });
  it("XLSX: sdílené řetězce, čísla a názvy listů", () => {
    const zip = zipSync({
      "xl/workbook.xml": strToU8(`<workbook><sheets><sheet name="Rozpočet" sheetId="1"/></sheets></workbook>`),
      "xl/sharedStrings.xml": strToU8(`<sst><si><t>VZT jednotka</t></si></sst>`),
      "xl/worksheets/sheet1.xml": strToU8(`<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1"><v>125000</v></c></row></sheetData></worksheet>`),
    });
    const r = textXlsx(zip);
    expect(r.listu).toBe(1);
    expect(r.text).toContain("--- list Rozpočet ---");
    expect(r.text).toContain("VZT jednotka\t125000");
  });
  it("text: UTF-8 i Windows-1250", () => {
    expect(dekoduj(strToU8("Žluťoučký"))).toBe("Žluťoučký");
    expect(dekoduj(new Uint8Array([0x8e, 0x6c, 0x75, 0x9d]))).toBe("Žluť");
  });
});

/* ---------- Nástroje proti mockované službě ---------- */

type Cb = (args: unknown, ctx: unknown) => Promise<{ isError?: boolean; content: { type: string; text?: string; data?: string }[] }>;
const nastroje = new Map<string, Cb>();
const fake = { registerTool: (name: string, _c: unknown, cb: Cb) => nastroje.set(name, cb) };
registerSouboryTools(fake as never);
registerSystemTools(fake as never);
const ctx = { http: { authInfo: { extra: { oid: "oid-1", upn: JA } } } };
const zavolej = async (n: string, args: Record<string, unknown> = {}) => {
  const r = await nastroje.get(n)!(args, ctx);
  const t = r.content[0].text ?? "";
  return { r, t, j: (() => { try { return JSON.parse(t); } catch { return undefined; } })() };
};

let pozadavky: URL[] = [];
let hlavicky: Headers[] = [];
function sluzba(odpovedi: Record<string, (u: URL) => Response>) {
  pozadavky = [];
  hlavicky = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const u = new URL(String(input));
    pozadavky.push(u);
    hlavicky.push(new Headers(init?.headers));
    expect(init?.method).toBe("GET");
    const akce = u.pathname.slice(1);
    const f = odpovedi[akce];
    return f ? f(u) : new Response(JSON.stringify({ chyba: "neznámá akce" }), { status: 404 });
  });
}
const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json" } });

describe("nástroje", () => {
  beforeEach(() => vi.restoreAllMocks());

  it("soubory_slozky: jen povolené, s právy (zápis zatím vypnutý)", async () => {
    const { j } = await zavolej("soubory_slozky");
    expect(j.slozky.map((s: { nazev: string }) => s.nazev)).toContain("100-Obchod");
    expect(j.slozky.find((s: { nazev: string }) => s.nazev === "100-Obchod")).toMatchObject({ pravo: "čtení (zápis zatím vypnutý)", projektyZdeZakladat: true });
    expect(j.slozky.find((s: { nazev: string }) => s.nazev === "900-Verejne").pravo).toBe("jen čtení");
  });

  it("soubory_vypis posílá kořen, relativní cestu, klíč a token Access", async () => {
    process.env.CF_ACCESS_CLIENT_ID = "cf-id";
    process.env.CF_ACCESS_CLIENT_SECRET = "cf-secret";
    sluzba({ vypis: () => json({ slozky: [{ nazev: "01 POPTÁVKA" }], soubory: [{ nazev: "a.pdf", velikost: 2048, zmeneno: "2026-09-07T11:22:00" }], celkem: 2 }) });
    const { j } = await zavolej("soubory_vypis", { cesta: "V:\\100-Obchod\\Novák" });
    expect(pozadavky[0].searchParams.get("koren")).toBe("ecz-obchod");
    expect(pozadavky[0].searchParams.get("cesta")).toBe("Novák");
    expect(hlavicky[0].get("x-soubory-klic")).toBe("k".repeat(40));
    expect(hlavicky[0].get("cf-access-client-id")).toBe("cf-id");
    expect(j).toMatchObject({ slozka: "100-Obchod\\Novák", podslozky: ["01 POPTÁVKA"], soubory: [{ nazev: "a.pdf", velikost: "2 kB", zmeneno: "7. 9. 2026" }] });
  });

  it("soubory_vypis: path traversal se na server vůbec nepošle", async () => {
    sluzba({});
    const { r } = await zavolej("soubory_vypis", { slozka: "obchod", cesta: "..\\..\\Windows" });
    expect(r.isError).toBe(true);
    expect(pozadavky).toHaveLength(0);
  });

  it("soubory_prehled: strom s počty a prázdnými složkami", async () => {
    sluzba({
      strom: () =>
        json({
          koren: {
            nazev: "Novák",
            souboru: 0,
            souboruCelkem: 3,
            velikostCelkem: 3 * 1024 * 1024,
            posledniZmena: "2026-11-02T10:00:00",
            slozky: [
              { nazev: "01 POPTÁVKA", souboru: 3, souboruCelkem: 3, velikostCelkem: 3 * 1024 * 1024, posledniZmena: "2026-11-02T10:00:00" },
              { nazev: "02 NABÍDKY", souboru: 0, souboruCelkem: 0, velikostCelkem: 0 },
              { nazev: "06 FAKTURACE", souboru: 0, souboruCelkem: 0, velikostCelkem: 0 },
            ],
          },
        }),
    });
    const { t } = await zavolej("soubory_prehled", { slozka: "obchod", cesta: "Novák" });
    expect(pozadavky[0].searchParams.get("hloubka")).toBe("2");
    expect(t).toContain("▸ 100-Obchod\\Novák – 3 soubory");
    expect(t).toContain("  01 POPTÁVKA – 3 soubory, 3,0 MB, naposledy 2. 11. 2026");
    expect(t).toContain("  02 NABÍDKY – prázdná");
    expect(t).toContain("Prázdné složky (2): 02 NABÍDKY, 06 FAKTURACE");
  });

  it("soubory_hledat bez složky projde všechny povolené kořeny (ne Účtárnu)", async () => {
    sluzba({ hledat: (u) => json({ vysledky: u.searchParams.get("koren") === "ecz-obchod" ? [{ cesta: "Novák\\02 NABÍDKY\\nabidka.pdf", typ: "soubor", velikost: 100 }] : [], prohledano: 10 }) });
    const { j } = await zavolej("soubory_hledat", { dotaz: "nabidka" });
    expect(pozadavky.map((u) => u.searchParams.get("koren"))).not.toContain("ecz-uctarna");
    expect(pozadavky).toHaveLength(9);
    expect(j.vysledky).toEqual([{ cesta: "100-Obchod\\Novák\\02 NABÍDKY\\nabidka.pdf", typ: "soubor", velikost: "100 B" }]);
  });

  it("soubory_precist: DOCX přečte, DWG odmítne bez stahování", async () => {
    const docx = zipSync({ "word/document.xml": strToU8("<w:document><w:p><w:r><w:t>Technická zpráva</w:t></w:r></w:p></w:document>") });
    sluzba({ info: () => json({ typ: "soubor", velikost: docx.length }), soubor: () => new Response(docx) });
    const { j } = await zavolej("soubory_precist", { slozka: "obchod", cesta: "Novák\\zprava.docx" });
    expect(j.text).toContain("Technická zpráva");
    const dwg = await zavolej("soubory_precist", { slozka: "obchod", cesta: "Novák\\vykres.dwg" });
    expect(dwg.j.precteno).toBe(false);
    expect(pozadavky.map((u) => u.pathname)).toEqual(["/info", "/soubor"]);
  });

  it("soubory_precist: velký soubor nestahuje", async () => {
    sluzba({ info: () => json({ typ: "soubor", velikost: 40 * 1024 * 1024 }) });
    const { j } = await zavolej("soubory_precist", { slozka: "obchod", cesta: "Novák\\velky.pdf" });
    expect(j.precteno).toBe(false);
    expect(pozadavky.map((u) => u.pathname)).toEqual(["/info"]);
  });

  it("soubory_odkaz → jednorázové stažení přes konektor", async () => {
    sluzba({ info: () => json({ typ: "soubor", velikost: 5 }), soubor: () => new Response("%PDF-", { headers: { "content-length": "5" } }) });
    const { j } = await zavolej("soubory_odkaz", { cesta: "100-Obchod\\Novák\\výkres.pdf" });
    expect(j.odkaz).toMatch(/^https:\/\/mcp\.test\.evora\.cz\/api\/soubor\/s[\w-]+$/);
    expect(j.odkaz).not.toContain("evora-api");
    const listek = j.odkaz.split("/").at(-1);
    const res = await stahni(new Request(j.odkaz), { params: Promise.resolve({ listek }) } as never);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/pdf");
    expect(res.headers.get("content-disposition")).toContain("inline");
    expect(await res.text()).toBe("%PDF-");
    expect(pozadavky.at(-1)!.searchParams.get("cesta")).toBe("Novák\\výkres.pdf");
  });

  it("stažení HTML nikdy nezobrazí v prohlížeči", async () => {
    sluzba({ info: () => json({ typ: "soubor", velikost: 5 }), soubor: () => new Response("<script>") });
    const { j } = await zavolej("soubory_odkaz", { cesta: "100-Obchod\\x.html" });
    const res = await stahni(new Request(j.odkaz), { params: Promise.resolve({ listek: j.odkaz.split("/").at(-1) }) } as never);
    expect(res.headers.get("content-type")).toBe("application/octet-stream");
    expect(res.headers.get("content-disposition")).toContain("attachment");
  });

  it("neplatný lístek = 404", async () => {
    const res = await stahni(new Request("https://x/api/soubor/sNEPLATNY"), { params: Promise.resolve({ listek: "s" + "x".repeat(24) }) } as never);
    expect(res.status).toBe(404);
  });

  it("chyba služby se předá česky, Access odmítnutí srozumitelně", async () => {
    sluzba({ vypis: () => json({ chyba: "Složka neexistuje." }, 404) });
    expect((await zavolej("soubory_vypis", { slozka: "obchod", cesta: "Neni" })).t).toBe("Složka neexistuje.");
    sluzba({ vypis: () => new Response("denied", { status: 403, headers: { "cf-access-domain": "x" } }) });
    expect((await zavolej("soubory_vypis", { slozka: "obchod" })).t).toContain("Cloudflare Access");
  });

  it("soubory_stav ukáže chybějící složky na serveru", async () => {
    sluzba({ zdravi: () => json({ ok: true, verze: "1.0.0", koreny: [{ id: "ecz-obchod", existuje: true }, { id: "ecz-sklad", existuje: false }] }) });
    const { j } = await zavolej("soubory_stav");
    expect(j.sluzba).toBe("v pořádku");
    expect(j.slozky.find((s: { nazev: string }) => s.nazev === "100-Obchod").naServeru).toBe("ok");
    expect(j.slozky.find((s: { nazev: string }) => s.nazev === "210-Sklad").naServeru).toBe("složka neexistuje");
    expect(j.slozky.find((s: { nazev: string }) => s.nazev === "900-Verejne").naServeru).toContain("nezná");
  });
});
