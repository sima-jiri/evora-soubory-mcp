import { poProdleve } from "./setup-env";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { strToU8, zipSync } from "fflate";

const m365 = vi.hoisted(() => ({ zdroj: { typ: "posta", zpravaId: "m1", prilohaId: "p1", nazev: "vypisy.zip", velikost: 300 }, data: new Uint8Array() }));
vi.mock("@/lib/soubory/m365", async (orig) => ({
  ...(await orig<typeof import("@/lib/soubory/m365")>()),
  zjistiZdroj: vi.fn(async () => m365.zdroj),
  stahniZdroj: vi.fn(async () => m365.data),
}));

import { registerZapisTools } from "@/lib/tools/zapis";
import { rozbalZip, ZapisError } from "@/lib/soubory/zapis";

const JA = "sima@evora.cz";
type Cb = (args: unknown, ctx: unknown) => Promise<{ isError?: boolean; content: { type: string; text?: string }[] }>;
const nastroje = new Map<string, Cb>();
registerZapisTools({ registerTool: (n: string, _c: unknown, cb: Cb) => nastroje.set(n, cb) } as never);
const ctx = { http: { authInfo: { extra: { oid: "oid-1", upn: JA } } } };
const zavolej = async (n: string, args: Record<string, unknown>) => {
  const r = await nastroje.get(n)!(args, ctx);
  const t = r.content[0].text ?? "";
  return { r, t, j: (() => { try { return JSON.parse(t); } catch { return undefined; } })() };
};
const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json" } });

const SLOZKA = "BANKY\\RB\\DATOVÉ VÝPISY";
let pozadavky: { metoda: string; akce: string; q: URLSearchParams; telo?: Uint8Array }[] = [];
function sluzba(existuje: Record<string, "slozka" | "soubor">) {
  pozadavky = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const u = new URL(String(input));
    const akce = u.pathname.slice(1);
    pozadavky.push({ metoda: init?.method ?? "GET", akce, q: u.searchParams, telo: init?.body ? new Uint8Array(init.body as ArrayBuffer) : undefined });
    if (akce === "info") {
      const typ = existuje[`${u.searchParams.get("koren")}:${u.searchParams.get("cesta")}`];
      return typ ? json({ typ, velikost: 10 }) : json({ chyba: "neexistuje" }, 404);
    }
    if (akce === "nahrat") return json({ ok: true }, 201);
    return json({ chyba: "?" }, 404);
  });
}
const nahrane = () => pozadavky.filter((p) => p.metoda === "POST").map((p) => p.q.get("cesta"));

describe("výpisy RB v ZIPu", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    process.env.SOUBORY_READ_ONLY = "false";
    process.env.SOUBORY_OMEZENE_USERS = JA;
    m365.data = zipSync({ "vypisy/2026_001.gpc": strToU8("A"), "2026_002.gpc": strToU8("B"), "info.pdf": strToU8("%PDF") });
  });
  afterEach(() => {
    delete process.env.SOUBORY_READ_ONLY;
    delete process.env.SOUBORY_OMEZENE_USERS;
  });

  it("rozbalí ZIP, nahraje jen .gpc a vynechá načtené", async () => {
    sluzba({ [`ecz-uctarna:${SLOZKA}`]: "slozka", [`ecz-uctarna:${SLOZKA}\\Načtené\\2026_001.gpc`]: "soubor" });
    const { j } = await zavolej("soubory_pripravit_nahrani", { cesta: `V:\\040-Uctarna\\${SLOZKA}`, zpravaId: "m1" });
    expect(j.nahled.akce).toContain("rozbalit");
    expect(j.nahled.nahraje).toEqual(["2026_002.gpc (1 B)"]);
    expect(j.nahled.preskoci[0]).toContain("2026_001.gpc");
    expect(j.nahled.vynechanoZeZipu).toEqual(["info.pdf"]);
    expect(nahrane()).toEqual([]);
    poProdleve();
    const ok = await zavolej("soubory_potvrdit_zapis", { listek: j.listek });
    expect(ok.j).toMatchObject({ provedeno: true, nahrano: ["2026_002.gpc"] });
    expect(nahrane()).toEqual([`${SLOZKA}\\2026_002.gpc`]);
  });

  it("když se ZIP od náhledu změní, změněný soubor nenahraje", async () => {
    sluzba({ [`ecz-uctarna:${SLOZKA}`]: "slozka" });
    const { j } = await zavolej("soubory_pripravit_nahrani", { cesta: `V:\\040-Uctarna\\${SLOZKA}`, zpravaId: "m1" });
    expect(j.nahled.nahraje).toHaveLength(2);
    m365.data = zipSync({ "2026_001.gpc": strToU8("A"), "2026_002.gpc": strToU8("JINÝ") });
    poProdleve();
    const ok = await zavolej("soubory_potvrdit_zapis", { listek: j.listek });
    expect(ok.j.nahrano).toEqual(["2026_001.gpc"]);
    expect(ok.j.preskoceno[0].nazev).toBe("2026_002.gpc");
  });

  it("všechno už načtené = chyba, nic se nepřipraví", async () => {
    sluzba({ [`ecz-uctarna:${SLOZKA}`]: "slozka", [`ecz-uctarna:${SLOZKA}\\Načtené\\2026_001.gpc`]: "soubor", [`ecz-uctarna:${SLOZKA}\\2026_002.gpc`]: "soubor" });
    const { r, t } = await zavolej("soubory_pripravit_nahrani", { cesta: `V:\\040-Uctarna\\${SLOZKA}`, zpravaId: "m1" });
    expect(r.isError).toBe(true);
    expect(t).toContain("Nenahrávám nic");
  });

  it("ZIP mimo výpisy RB se nahraje jako soubor", async () => {
    sluzba({ "ecz-obchod:2026\\P": "slozka" });
    const { j } = await zavolej("soubory_pripravit_nahrani", { slozka: "obchod", cesta: "2026\\P", zpravaId: "m1" });
    expect(j.nahled.kam).toBe("100-Obchod\\2026\\P\\vypisy.zip");
  });

  it("rozbalZip hlídá počet souborů a poškozený archiv", () => {
    const mnoho = Object.fromEntries(Array.from({ length: 51 }, (_, i) => [`${i}.gpc`, strToU8("x")]));
    expect(() => rozbalZip(zipSync(mnoho), [".gpc"])).toThrow(ZapisError);
    expect(() => rozbalZip(strToU8("není zip"), [".gpc"])).toThrow("nejde otevřít");
  });
});
