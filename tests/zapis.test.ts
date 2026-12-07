import { poProdleve } from "./setup-env";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { registerZapisTools } from "@/lib/tools/zapis";
import { kv } from "@/lib/kv";

const JA = "sima@evora.cz";
type Cb = (args: unknown, ctx: unknown) => Promise<{ isError?: boolean; content: { type: string; text?: string }[] }>;
const nastroje = new Map<string, Cb>();
registerZapisTools({ registerTool: (n: string, _c: unknown, cb: Cb) => nastroje.set(n, cb) } as never);
const ctx = (upn = JA, oid = "oid-1") => ({ http: { authInfo: { extra: { oid, upn } } } });
const zavolej = async (n: string, args: Record<string, unknown> = {}, c = ctx()) => {
  const r = await nastroje.get(n)!(args, c);
  const t = r.content[0].text ?? "";
  return { r, t, j: (() => { try { return JSON.parse(t); } catch { return undefined; } })() };
};
const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json" } });

/** Mock služby: existující cesty podle kořene, zaznamená požadavky. */
let pozadavky: { metoda: string; akce: string; q: URLSearchParams; telo?: Uint8Array }[] = [];
function sluzba(existuje: Record<string, "slozka" | "soubor">, extra: Record<string, (q: URLSearchParams) => Response> = {}) {
  pozadavky = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const u = new URL(String(input));
    const akce = u.pathname.slice(1);
    const telo = init?.body ? new Uint8Array(init.body as ArrayBuffer) : undefined;
    pozadavky.push({ metoda: init?.method ?? "GET", akce, q: u.searchParams, telo });
    if (extra[akce]) return extra[akce](u.searchParams);
    if (akce === "info") {
      const typ = existuje[`${u.searchParams.get("koren")}:${u.searchParams.get("cesta")}`];
      return typ ? json({ typ, velikost: 10 }) : json({ chyba: "Soubor ani složka neexistuje." }, 404);
    }
    if (akce === "hledat") return json({ vysledky: [], prohledano: 0 });
    if (akce === "strom") return json({ koren: { nazev: "x", souboru: 2, souboruCelkem: 5, velikostCelkem: 2048 } });
    if (["slozka", "nahrat"].includes(akce)) return json({ ok: true, velikost: telo?.length }, 201);
    if (akce === "kos") return json({ ok: true, kos: "_Koš\\2026-12-03 120000\\x" });
    if (akce === "presun") return json({ ok: true });
    return json({ chyba: "?" }, 404);
  });
}
const zapisy = () => pozadavky.filter((p) => p.metoda === "POST");

describe("zápis", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    process.env.SOUBORY_READ_ONLY = "false";
    process.env.SOUBORY_OMEZENE_USERS = JA;
  });
  afterEach(() => {
    delete process.env.SOUBORY_READ_ONLY;
    delete process.env.SOUBORY_OMEZENE_USERS;
  });

  it("bez SOUBORY_READ_ONLY=false nejde nic připravit", async () => {
    delete process.env.SOUBORY_READ_ONLY;
    sluzba({});
    const { r, t } = await zavolej("soubory_pripravit_slozku", { slozka: "obchod", cesta: "Nová" });
    expect(r.isError).toBe(true);
    expect(t).toContain("Nemáš povolený zápis");
    expect(pozadavky).toHaveLength(0);
  });

  it("do složky jen pro čtení se nezapisuje", async () => {
    sluzba({});
    const { t } = await zavolej("soubory_pripravit_slozku", { slozka: "verejne", cesta: "Nová" });
    expect(t).toContain("jen čtení");
  });

  it("uživatel mimo WRITE_USERS nezapíše", async () => {
    process.env.ALLOWED_USERS = `${JA},jiny@evora.cz`;
    sluzba({});
    const { t } = await zavolej("soubory_pripravit_slozku", { slozka: "obchod", cesta: "Nová" }, ctx("jiny@evora.cz", "oid-2"));
    expect(t).toContain("Nemáš povolený zápis");
    process.env.ALLOWED_USERS = JA;
  });

  it("náhled nic nezmění, potvrzení až po prodlevě, lístek jen jednou", async () => {
    sluzba({});
    const { j } = await zavolej("soubory_pripravit_slozku", { cesta: "V:\\300-Realizace\\Akce X" });
    expect(j.provedeno).toBe(false);
    expect(j.nahled).toMatchObject({ akce: "nová složka", kde: "300-Realizace\\Akce X" });
    expect(zapisy()).toHaveLength(0);
    const brzy = await zavolej("soubory_potvrdit_zapis", { listek: j.listek });
    expect(brzy.t).toContain("teprve před chvílí");
    expect(zapisy()).toHaveLength(0);
    poProdleve();
    const ok = await zavolej("soubory_potvrdit_zapis", { listek: j.listek });
    expect(ok.j).toMatchObject({ provedeno: true, co: "složka založená" });
    expect(zapisy().map((p) => [p.akce, p.q.get("koren"), p.q.get("cesta")])).toEqual([["slozka", "ecz-realizace", "Akce X"]]);
    const znovu = await zavolej("soubory_potvrdit_zapis", { listek: j.listek });
    expect(znovu.t).toContain("neplatí");
    vi.restoreAllMocks();
  });

  it("cizí lístek nejde použít", async () => {
    sluzba({});
    const { j } = await zavolej("soubory_pripravit_slozku", { slozka: "obchod", cesta: "Nová" });
    poProdleve();
    const cizi = await zavolej("soubory_potvrdit_zapis", { listek: j.listek }, ctx(JA, "oid-cizi"));
    expect(cizi.t).toContain("neplatí");
    expect(await kv().get(`zapis:${j.listek}`)).not.toBeNull();
  });

  it("existující složku nepřepíše", async () => {
    sluzba({ "ecz-obchod:Nová": "slozka" });
    const { t } = await zavolej("soubory_pripravit_slozku", { slozka: "obchod", cesta: "Nová" });
    expect(t).toContain("už existuje");
  });

  it("projekt ze šablony do roku ve 100-Obchod", async () => {
    sluzba({ "ecz-obchod:2026": "slozka" });
    const { j } = await zavolej("soubory_pripravit_projekt", { nazev: "ECZ-26-110 Novák Jan, RD Brno", rok: 2026 });
    expect(j.nahled.kde).toBe("100-Obchod\\2026\\ECZ-26-110 Novák Jan, RD Brno");
    expect(j.nahled.podslozky).toHaveLength(7);
    poProdleve();
    const ok = await zavolej("soubory_potvrdit_zapis", { listek: j.listek });
    expect(ok.j.podslozek).toBe(7);
    expect(zapisy().map((p) => p.q.get("cesta"))).toEqual(["2026\\ECZ-26-110 Novák Jan, RD Brno", ...["01 POPTÁVKA", "02 NABÍDKY", "03 OBJEDNÁVKA", "04 NÁKUP (materiál, služby)", "05 PŘEDÁNÍ REALIZACI", "06 FAKTURACE", "07 REKLAMACE -SERVIS"].map((p) => `2026\\ECZ-26-110 Novák Jan, RD Brno\\${p}`)]);
    vi.restoreAllMocks();
  });

  it("název projektu s lomítkem nebo .. odmítne", async () => {
    sluzba({ "ecz-obchod:2026": "slozka" });
    expect((await zavolej("soubory_pripravit_projekt", { nazev: "..\\..\\Windows" })).r.isError).toBe(true);
    expect((await zavolej("soubory_pripravit_projekt", { nazev: "a/b" })).t).toContain("lomítko");
  });

  it("nahrání base64: obsah jde na službu POSTem", async () => {
    sluzba({ "ecz-obchod:2026\\P": "slozka" });
    const { j } = await zavolej("soubory_pripravit_nahrani", { slozka: "obchod", cesta: "2026\\P", nazev: "nabidka.pdf" });
    expect(j.nahled.kam).toBe("100-Obchod\\2026\\P\\nabidka.pdf");
    poProdleve();
    const bez = await zavolej("soubory_potvrdit_zapis", { listek: j.listek });
    expect(bez.j.chyba).toContain("Chybí obsah");
    const { j: j2 } = await zavolej("soubory_pripravit_nahrani", { slozka: "obchod", cesta: "2026\\P", nazev: "nabidka.pdf" });
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 40_000);
    const ok = await zavolej("soubory_potvrdit_zapis", { listek: j2.listek, obsahBase64: Buffer.from("%PDF-1.7").toString("base64") });
    expect(ok.j).toMatchObject({ provedeno: true, co: "soubor nahraný" });
    const n = zapisy().find((p) => p.akce === "nahrat")!;
    expect(new TextDecoder().decode(n.telo)).toBe("%PDF-1.7");
    expect(n.q.get("cesta")).toBe("2026\\P\\nabidka.pdf");
    vi.restoreAllMocks();
  });

  it("výpis RB .gpc: když už je v Načtené, nenahraje (podle názvu)", async () => {
    const slozka = "BANKY\\RB\\DATOVÉ VÝPISY";
    sluzba({ [`ecz-uctarna:${slozka}`]: "slozka", [`ecz-uctarna:${slozka}\\Načtené\\vypis_123.gpc`]: "soubor" });
    const { r, t } = await zavolej("soubory_pripravit_nahrani", { cesta: `V:\\040-Uctarna\\${slozka}`, nazev: "vypis_123.gpc" });
    expect(r.isError).toBe(true);
    expect(t).toContain("Načtené");
    const jiny = await zavolej("soubory_pripravit_nahrani", { cesta: `V:\\040-Uctarna\\${slozka}`, nazev: "vypis_124.gpc" });
    expect(jiny.j.nahled.kam).toBe(`040-Uctarna\\${slozka}\\vypis_124.gpc`);
  });

  it("Účtárnu nevidí ani nezapíše uživatel mimo SOUBORY_OMEZENE_USERS", async () => {
    delete process.env.SOUBORY_OMEZENE_USERS;
    sluzba({});
    const { r } = await zavolej("soubory_pripravit_nahrani", { cesta: "V:\\040-Uctarna\\BANKY", nazev: "x.pdf" });
    expect(r.isError).toBe(true);
    expect(pozadavky).toHaveLength(0);
  });

  it("smazání = přesun do koše, náhled ukáže obsah složky", async () => {
    sluzba({ "ecz-obchod:2026\\Stará": "slozka" });
    const { j } = await zavolej("soubory_pripravit_smazani", { slozka: "obchod", cesta: "2026\\Stará" });
    expect(j.nahled.akce).toContain("koše");
    expect(j.nahled.obsah).toContain("5 souborů");
    poProdleve();
    const ok = await zavolej("soubory_potvrdit_zapis", { listek: j.listek });
    expect(ok.j).toMatchObject({ provedeno: true, co: "přesunuto do koše" });
    expect(zapisy().map((p) => p.akce)).toEqual(["kos"]);
    vi.restoreAllMocks();
  });

  it("kořen ani koš smazat nejde", async () => {
    sluzba({});
    expect((await zavolej("soubory_pripravit_smazani", { slozka: "obchod", cesta: "" })).r.isError).toBe(true);
    expect((await zavolej("soubory_pripravit_smazani", { slozka: "obchod", cesta: "_Koš\\x" })).t).toContain("v koši");
  });

  it("přesun: cíl nesmí existovat, z/do Účtárny mezi složkami ne", async () => {
    sluzba({ "ecz-obchod:2026": "slozka", "ecz-obchod:2026\\a.pdf": "soubor", "ecz-realizace:Akce": "slozka", "ecz-realizace:Akce\\a.pdf": "soubor", "ecz-uctarna:": "slozka" });
    expect((await zavolej("soubory_pripravit_presun", { slozka: "obchod", cesta: "2026\\a.pdf", cilSlozka: "realizace", cilCesta: "Akce" })).t).toContain("už existuje");
    expect((await zavolej("soubory_pripravit_presun", { slozka: "obchod", cesta: "2026\\a.pdf", cilSlozka: "uctarna" })).t).toContain("Účtárny");
    const { j } = await zavolej("soubory_pripravit_presun", { slozka: "obchod", cesta: "2026\\a.pdf", novyNazev: "b.pdf" });
    expect(j.nahled).toMatchObject({ akce: "přejmenovat", kam: "100-Obchod\\2026\\b.pdf" });
    poProdleve();
    await zavolej("soubory_potvrdit_zapis", { listek: j.listek });
    const p = zapisy()[0];
    expect([p.akce, p.q.get("cesta"), p.q.get("cilKoren"), p.q.get("cilCesta")]).toEqual(["presun", "2026\\a.pdf", "ecz-obchod", "2026\\b.pdf"]);
    vi.restoreAllMocks();
  });

  it("složku nejde přesunout do sebe", async () => {
    sluzba({ "ecz-obchod:P": "slozka", "ecz-obchod:P\\Sub": "slozka" });
    expect((await zavolej("soubory_pripravit_presun", { slozka: "obchod", cesta: "P", cilCesta: "P\\Sub" })).t).toContain("do ní samotné");
  });
});

describe("výpisy PDF po rocích", () => {
  it("přímo do VÝPISY PDF nenahraje, do roku ano", async () => {
    process.env.SOUBORY_READ_ONLY = "false";
    process.env.SOUBORY_OMEZENE_USERS = JA;
    const s = "BANKY\\RB\\VÝPISY PDF";
    sluzba({ [`ecz-uctarna:${s}`]: "slozka", [`ecz-uctarna:${s}\\2026`]: "slozka" });
    const { r, t } = await zavolej("soubory_pripravit_nahrani", { cesta: `V:\\040-Uctarna\\${s}`, nazev: "vypis.pdf" });
    expect(r.isError).toBe(true);
    expect(t).toContain("podle roku");
    const ok = await zavolej("soubory_pripravit_nahrani", { cesta: `V:\\040-Uctarna\\${s}\\2026`, nazev: "vypis.pdf" });
    expect(ok.j.nahled.kam).toBe(`040-Uctarna\\${s}\\2026\\vypis.pdf`);
    vi.restoreAllMocks();
    delete process.env.SOUBORY_READ_ONLY;
    delete process.env.SOUBORY_OMEZENE_USERS;
  });
});
