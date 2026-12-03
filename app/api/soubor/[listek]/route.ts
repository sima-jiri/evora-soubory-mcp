import { audit } from "@/lib/audit";
import { nazevZCesty, pripona } from "@/lib/soubory/cesta";
import { SluzbaError, volej } from "@/lib/soubory/client";
import { vsechnyKoreny, smiCist } from "@/lib/soubory/koreny";
import { listekStazeni, ZOBRAZIT } from "@/lib/soubory/listky";

/**
 * Jednorázové odkazy na soubory ze serveru (z nástroje soubory_odkaz), platí 15 minut.
 * Soubor se streamuje ze služby přes tunel; adresa služby ani klíč se ven nedostanou.
 * Práva se ověří znovu (uživatel mohl mezitím přijít o přístup ke složce).
 * Do auditu jde jen uživatel, kořen a výsledek, ne název ani obsah.
 */
const reply = (status: number, body: Record<string, unknown>) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });

export async function GET(_req: Request, ctx: RouteContext<"/api/soubor/[listek]">) {
  const { listek } = await ctx.params;
  const started = Date.now();
  const l = await listekStazeni(listek);
  if (!l) return reply(404, { chyba: "Odkaz neplatí nebo vypršel. Vyžádej si nový." });
  const zaznam = (result: "ok" | "error") => audit({ user: l.kdo, tool: "soubor:stazeni", itemId: l.koren, result, ms: Date.now() - started });
  try {
    const koren = vsechnyKoreny().find((k) => k.id === l.koren);
    if (!koren || !smiCist(koren, l.kdo)) throw new SluzbaError("K téhle složce už nemáš přístup.", 403);
    const res = await volej("soubor", { koren: l.koren, cesta: l.cesta });
    await zaznam("ok");
    const nazev = nazevZCesty(l.cesta);
    const typ = ZOBRAZIT[pripona(nazev)];
    const headers: Record<string, string> = {
      "content-type": typ ?? "application/octet-stream",
      "content-disposition": `${typ ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(nazev)}`,
      "cache-control": "private, no-store",
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
      "content-security-policy": "sandbox; default-src 'none'; img-src 'self'; object-src 'self'",
    };
    const len = res.headers.get("content-encoding") ? null : res.headers.get("content-length");
    if (len) headers["content-length"] = len;
    return new Response(res.body, { status: 200, headers });
  } catch (e) {
    await zaznam("error");
    const znama = e instanceof SluzbaError;
    if (!znama) console.error("[soubor] neočekávaná chyba", e instanceof Error ? e.name : e);
    return reply(znama ? (e as SluzbaError).status : 502, { chyba: znama ? (e as Error).message : "Stažení selhalo." });
  }
}

// Velké soubory se streamují; Vercel funkci drží jen po dobu přenosu.
export const maxDuration = 300;
