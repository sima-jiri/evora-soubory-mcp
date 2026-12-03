import "./setup-env";
import { inflateSync, unzlibSync } from "fflate";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { kandidatiDokumentu, rokProjektu, rozeberDotaz, skoreProjektu, zkontrolujProjekt } from "@/lib/soubory/hledani";
import { pngSeda, zmensiNaSedou } from "@/lib/soubory/sken";
import { registerAnalyzaTools } from "@/lib/tools/analyza";

describe("čísla a jména projektů", () => {
  it.each([
    ["ECZ-26-110", [{ rok: "26", poradi: "110" }], []],
    ["pro 14 192 Procházka", [{ rok: "14", poradi: "192" }], ["prochazka"]],
    ["14192", [{ rok: "14", poradi: "192" }], []],
    ["26-110 Novák Brno", [{ rok: "26", poradi: "110" }], ["novak", "brno"]],
    ["Polák Bukovina", [], ["polak", "bukovina"]],
  ])("%s", (q, cisla, slova) => {
    const d = rozeberDotaz(q);
    expect(d.cisla).toEqual(cisla);
    expect(d.slova).toEqual(slova);
  });
  it("číslo najde všechny tvary názvu, jiné číslo ne", () => {
    const d = rozeberDotaz("14192");
    expect(skoreProjektu("14192 Pavel Procházka RD Svitávka", d)).toBeGreaterThan(0);
    expect(skoreProjektu("PRO-14-192 Pavel Procházka RD Svitávka", d)).toBeGreaterThan(0);
    expect(skoreProjektu("23SR001 - Novák-PRO-14-192", d)).toBeGreaterThan(0);
    expect(skoreProjektu("PRO-14-1920 X", d)).toBe(0);
    expect(skoreProjektu("PRO-14-193 Pavel Procházka", d)).toBe(0);
  });
  it("jméno: všechna slova bez diakritiky", () => {
    const d = rozeberDotaz("polak bukovina");
    expect(skoreProjektu("PRO-18-125 RD Polák_Bukovina", d)).toBeGreaterThan(0);
    expect(skoreProjektu("PRO-18-126 RD Polák_Brno", d)).toBe(0);
  });
  it("ročník z cesty nebo čísla", () => {
    expect(rokProjektu("2018\\PRO-18-125 RD Polák")).toBe(2018);
    expect(rokProjektu("ECZ-26-110 Novák")).toBe(2026);
  });
});

describe("dokumenty v projektu", () => {
  const soubory = [
    { cesta: "06 FAKTURACE\\01 SMLOUVY\\VZT\\SoD VZT podepsaná.pdf", velikost: 1, zmeneno: "2018-05-01T10:00:00" },
    { cesta: "06 FAKTURACE\\01 SMLOUVY\\VZT\\SoD VZT.docx", velikost: 1, zmeneno: "2018-04-01T10:00:00" },
    { cesta: "SoD_vzor_UT.pdf", velikost: 1 },
    { cesta: "02 NABÍDKY\\nabídka VZT.pdf", velikost: 1 },
    { cesta: "06 FAKTURACE\\01 SMLOUVY\\ZTI\\scan_001.pdf", velikost: 1, zmeneno: "2018-06-01T10:00:00" },
  ];
  it("podepsaná smlouva první, vzor vynechaný, sken ve složce smluv mezi kandidáty", () => {
    const k = kandidatiDokumentu(soubory, "smlouva", true);
    expect(k[0].cesta).toContain("podepsaná");
    expect(k.map((x) => x.cesta)).not.toContain("SoD_vzor_UT.pdf");
    expect(k.map((x) => x.cesta)).toContain("06 FAKTURACE\\01 SMLOUVY\\ZTI\\scan_001.pdf");
    expect(k.at(-1)!.cesta).toContain(".docx");
  });
  it("nabídka podle názvu", () => {
    expect(kandidatiDokumentu(soubory, "nabidka", false).map((x) => x.cesta)).toEqual(["02 NABÍDKY\\nabídka VZT.pdf"]);
  });
});

describe("kontrola projektu", () => {
  it("prázdné, volné, vnořená šablona, staré vzory, smlouva", () => {
    const k = zkontrolujProjekt(
      {
        slozky: ["01 POPTÁVKA", "03 OBJEDNÁVKA", "03 OBJEDNÁVKA\\01 POPTÁVKA", "03 OBJEDNÁVKA\\02 NABÍDKY", "05 PŘEDÁNÍ REALIZACI", "05 PŘEDÁNÍ REALIZACI\\02 SMLOUVA O DÍLO_OBJEDNÁVKA", "06 FAKTURACE"],
        soubory: [
          { cesta: "poznámky.txt", zmeneno: "2026-03-01T10:00:00" },
          { cesta: "03 OBJEDNÁVKA\\objednávka.xlsx", zmeneno: "2017-02-23T10:00:00" },
          { cesta: "06 FAKTURACE\\SoD podepsaná.pdf", zmeneno: "2026-04-01T10:00:00" },
        ],
      },
      2026,
    );
    expect(k.prazdne).toEqual(["01 POPTÁVKA", "03 OBJEDNÁVKA\\01 POPTÁVKA", "03 OBJEDNÁVKA\\02 NABÍDKY", "05 PŘEDÁNÍ REALIZACI"]);
    expect(k.volneVKoreni).toEqual(["poznámky.txt"]);
    expect(k.vnorenaSablona).toEqual(["03 OBJEDNÁVKA\\01 POPTÁVKA", "03 OBJEDNÁVKA\\02 NABÍDKY"]);
    expect(k.vzory).toEqual(["03 OBJEDNÁVKA\\objednávka.xlsx"]);
    expect(k.maPodepsanouSmlouvu).toBe(true);
  });
});

describe("sken jako obrázek", () => {
  it("PNG v odstínech šedi se dá rozbalit a má správné rozměry", () => {
    const rgba = new Uint8Array(4 * 4 * 4).fill(255);
    rgba.set([0, 0, 0, 255], 0);
    const z = zmensiNaSedou(rgba, 4, 4, 2);
    expect([z.sirka, z.vyska]).toEqual([2, 2]);
    expect(z.jas[0]).toBe(Math.round((0 + 255 * 3) / 4));
    const png = pngSeda(z.sirka, z.vyska, z.jas);
    expect([...png.subarray(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
    const dv = new DataView(png.buffer);
    expect([dv.getUint32(16), dv.getUint32(20)]).toEqual([2, 2]);
    const idatLen = dv.getUint32(33);
    const raw = unzlibSync(png.subarray(41, 41 + idatLen));
    expect(raw.length).toBe((2 + 1) * 2);
    void inflateSync;
  });
});

/* ---------- nástroje proti mockované službě ---------- */
type Cb = (args: unknown, ctx: unknown) => Promise<{ isError?: boolean; content: { type: string; text?: string }[] }>;
const nastroje = new Map<string, Cb>();
registerAnalyzaTools({ registerTool: (n: string, _c: unknown, cb: Cb) => nastroje.set(n, cb) } as never);
const ctx = { http: { authInfo: { extra: { oid: "oid-1", upn: "sima@evora.cz" } } } };
const zavolej = async (n: string, a: Record<string, unknown>) => {
  const r = await nastroje.get(n)!(a, ctx);
  return { r, j: JSON.parse(r.content[0].text!) };
};
const json = (o: unknown) => new Response(JSON.stringify(o), { headers: { "content-type": "application/json" } });
let dotazy: URL[] = [];
function sluzba(f: (u: URL) => Response) {
  dotazy = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (i, init) => {
    const u = new URL(String(i));
    dotazy.push(u);
    expect(init?.method).toBe("GET");
    return f(u);
  });
}

describe("nástroje analýzy", () => {
  beforeEach(() => vi.restoreAllMocks());

  it("najdi projekt: Obchod i Realizace, bez ročníků a podsložek", async () => {
    sluzba((u) => {
      const k = u.searchParams.get("koren");
      if (k === "ecz-obchod") return json({ slozky: [{ cesta: "2014" }, { cesta: "2014\\14192 Pavel Procházka RD Svitávka" }, { cesta: "2014\\PRO-14-192 Pavel Procházka RD Svitávka" }, { cesta: "2014\\PRO-14-193 Jiný" }] });
      if (k === "ecz-realizace") return json({ slozky: [{ cesta: "2014\\PRO-14-192 Procházka" }] });
      return json({ slozky: [] });
    });
    const { j } = await zavolej("soubory_najdi_projekt", { dotaz: "PRO-14-192" });
    expect(j.projekty.map((p: { cesta: string }) => p.cesta).sort()).toEqual(["100-Obchod\\2014\\14192 Pavel Procházka RD Svitávka", "100-Obchod\\2014\\PRO-14-192 Pavel Procházka RD Svitávka", "300-Realizace\\2014\\PRO-14-192 Procházka"]);
    expect(dotazy.every((u) => u.pathname === "/slozky" && u.searchParams.get("hloubka") === "2")).toBe(true);
  });

  it("najdi dokument: víc různých projektů = otázka", async () => {
    sluzba((u) => json({ slozky: u.searchParams.get("koren") !== "ecz-obchod" ? [] : [{ cesta: "2026\\ECZ-26-101 Novák Jan, RD Brno" }, { cesta: "2026\\ECZ-26-120 Novák Petr, RD Brno" }] }));
    const { j } = await zavolej("soubory_najdi_dokument", { projekt: "Novák Brno", druh: "smlouva" });
    expect(j.vicProjektu).toBe(true);
    expect(j.projekty).toHaveLength(2);
  });

  it("najdi dokument v zadané složce projektu", async () => {
    sluzba((u) =>
      u.pathname === "/soubory"
        ? json({ slozky: [], soubory: [{ cesta: "06 FAKTURACE\\SoD.docx", velikost: 10, zmeneno: "2026-01-01T00:00:00" }, { cesta: "06 FAKTURACE\\SoD podepsana.pdf", velikost: 10, zmeneno: "2026-01-02T00:00:00" }] })
        : json({}),
    );
    const { j } = await zavolej("soubory_najdi_dokument", { cesta: "V:\\100-Obchod\\2026\\ECZ-26-110 Novák", druh: "smlouva" });
    expect(j.kandidati[0].cesta).toBe("100-Obchod\\2026\\ECZ-26-110 Novák\\06 FAKTURACE\\SoD podepsana.pdf");
    expect(dotazy[0].searchParams.get("cesta")).toBe("2026\\ECZ-26-110 Novák");
  });

  it("co je nového: seskupené po projektech", async () => {
    sluzba(() => json({ soubory: [{ cesta: "2026\\ECZ-26-110 Novák\\02 NABÍDKY\\n.pdf", velikost: 1, zmeneno: "2026-12-02T10:00:00" }, { cesta: "2026\\ECZ-26-110 Novák\\x.pdf", velikost: 1, zmeneno: "2026-12-01T10:00:00" }, { cesta: "2026\\ECZ-26-111 Dvořák\\y.pdf", velikost: 1, zmeneno: "2026-11-30T10:00:00" }], celkem: 3, index: "2026-12-03T02:31:00" }));
    const { j } = await zavolej("soubory_co_je_noveho", {});
    expect(dotazy[0].searchParams.get("koren")).toBe("ecz-obchod");
    expect(j.skupiny[0]).toMatchObject({ kde: "100-Obchod\\2026\\ECZ-26-110 Novák", souboru: 2, naposledy: "2. 12. 2026" });
    expect(j.index).toContain("3. 12. 2026");
  });
});
