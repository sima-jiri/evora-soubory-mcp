import { decrypt } from "../auth/crypto";
import { EntraError, graphTokenZRefresh } from "../auth/entra";
import { getUser, ReauthRequiredError, saveUser } from "../auth/tokenStore";

/**
 * Převzetí souboru z Microsoft 365 (server ↔ Graph), aby soubor nešel přes chat. Převzato z Evora Pohoda MCP.
 * Delegovaně za přihlášeného uživatele: konektor vidí jen soubory a poštu, ke kterým má přístup on sám.
 * Jen čtení – v M365 se nic nemění.
 *
 * Zdroje: odkaz na soubor na SharePointu/OneDrivu a příloha e-mailu (vlastní nebo sdílená schránka).
 * Při náhledu se zjistí jen název a velikost, obsah se stáhne až po potvrzení.
 */
export class M365Error extends Error {}

export const GRAPH_SCOPES = ["https://graph.microsoft.com/Files.Read.All", "https://graph.microsoft.com/Mail.Read.Shared"];
const GRAPH = "https://graph.microsoft.com/v1.0";
/** Cloudflare pustí v jednom požadavku nejvýš 100 MB; necháme rezervu. */
export const MAX_NAHRANI = 95 * 1024 * 1024;

export type ZdrojM365 =
  | { typ: "odkaz"; odkaz: string; nazev: string; velikost: number }
  | { typ: "posta"; zpravaId: string; schranka?: string; prilohaId: string; nazev: string; velikost: number };

const SOUHLAS =
  "Konektor zatím nemá oprávnění číst soubory a poštu v Microsoft 365. Správce musí v Entra u aplikace Evora Soubory MCP přidat delegovaná oprávnění Files.Read.All a Mail.Read.Shared a udělit souhlas za organizaci.";

async function graphToken(oid: string): Promise<string> {
  const u = await getUser(oid);
  if (!u) throw new ReauthRequiredError();
  try {
    const t = await graphTokenZRefresh(decrypt(u.rt), GRAPH_SCOPES);
    if (t.refresh_token) await saveUser({ oid: u.oid, upn: u.upn, name: u.name, refreshToken: t.refresh_token });
    return t.access_token;
  } catch (e) {
    if (e instanceof EntraError && e.code === "consent_required") throw new M365Error(SOUHLAS);
    if (e instanceof EntraError && e.reauth) throw new ReauthRequiredError();
    throw e;
  }
}

export const sdilenyOdkazId = (url: string) => `u!${Buffer.from(url, "utf8").toString("base64url")}`;

export function overOdkaz(odkaz: string): string {
  let u: URL;
  try {
    u = new URL(odkaz.trim());
  } catch {
    throw new M365Error("Odkaz na soubor není platná adresa.");
  }
  if (u.protocol !== "https:" || !/\.sharepoint\.com$/i.test(u.hostname)) throw new M365Error("Umím převzít jen soubor ze SharePointu nebo OneDrivu firmy (adresa …sharepoint.com).");
  return u.toString();
}

async function graph(token: string, cesta: string, timeout = 30_000): Promise<Response> {
  const res = await fetch(`${GRAPH}${cesta}`, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(timeout) });
  if (res.status === 401 || res.status === 403) throw new M365Error("K souboru nebo schránce nemáš v Microsoft 365 přístup.");
  if (res.status === 404) throw new M365Error("Soubor, zpráva nebo příloha v Microsoft 365 neexistuje (nebo k ní nemáš přístup).");
  if (!res.ok) throw new M365Error(`Microsoft 365 vrátil chybu ${res.status}.`);
  return res;
}

const prilisVelky = () => new M365Error("Soubor je větší než 95 MB, přes konektor ho nenahraju.");

interface PrilohaGraph {
  "@odata.type"?: string;
  id: string;
  name?: string;
  size?: number;
  isInline?: boolean;
}

/** Náhled zdroje: název a velikost, bez stahování obsahu. */
export async function zjistiZdroj(oid: string, z: { odkaz?: string; zpravaId?: string; schranka?: string; priloha?: string }): Promise<ZdrojM365> {
  const token = await graphToken(oid);
  if (z.odkaz) {
    const odkaz = overOdkaz(z.odkaz);
    const item = (await (await graph(token, `/shares/${sdilenyOdkazId(odkaz)}/driveItem?$select=name,size,file,folder`)).json()) as { name?: string; size?: number; folder?: unknown };
    if (item.folder) throw new M365Error("Odkaz vede na složku, potřebuju konkrétní soubor.");
    if ((item.size ?? 0) > MAX_NAHRANI) throw prilisVelky();
    return { typ: "odkaz", odkaz, nazev: item.name ?? "soubor", velikost: item.size ?? 0 };
  }
  const schranka = z.schranka?.trim() || undefined;
  if (schranka && !/^[^\s@/]+@[^\s@/]+\.[a-z]{2,}$/i.test(schranka)) throw new M365Error("Schránka musí být e-mailová adresa.");
  const zpravaId = z.zpravaId!.trim();
  const zakl = `${schranka ? `/users/${encodeURIComponent(schranka)}` : "/me"}/messages/${encodeURIComponent(zpravaId)}/attachments`;
  const seznam = ((await (await graph(token, `${zakl}?$select=id,name,size,isInline`)).json()) as { value?: PrilohaGraph[] }).value ?? [];
  const soubory = seznam.filter((p) => (p["@odata.type"] ?? "#microsoft.graph.fileAttachment") === "#microsoft.graph.fileAttachment" && !p.isInline);
  const hledej = z.priloha?.trim();
  let p: PrilohaGraph | undefined;
  if (hledej) {
    p = soubory.find((x) => x.id === hledej) ?? soubory.find((x) => x.name?.toLowerCase() === hledej.toLowerCase());
    if (!p) throw new M365Error(`Příloha „${hledej}“ ve zprávě není. Přílohy: ${soubory.map((x) => x.name).join(", ") || "žádné"}.`);
  } else {
    if (soubory.length !== 1) throw new M365Error(soubory.length ? `Zpráva má víc příloh, řekni kterou (každá je samostatné nahrání): ${soubory.map((x) => x.name).join(", ")}.` : "Zpráva nemá žádnou přílohu.");
    p = soubory[0];
  }
  // Velikost přílohy v Graphu zahrnuje obálku MIME, skutečný obsah je o něco menší.
  if ((p.size ?? 0) > MAX_NAHRANI * 1.4) throw prilisVelky();
  return { typ: "posta", zpravaId, schranka, prilohaId: p.id, nazev: p.name ?? "priloha", velikost: p.size ?? 0 };
}

/** Obsah zdroje (až po potvrzení). */
export async function stahniZdroj(oid: string, z: ZdrojM365): Promise<Uint8Array> {
  const token = await graphToken(oid);
  const res =
    z.typ === "odkaz"
      ? await graph(token, `/shares/${sdilenyOdkazId(z.odkaz)}/driveItem/content`, 240_000)
      : await graph(token, `${z.schranka ? `/users/${encodeURIComponent(z.schranka)}` : "/me"}/messages/${encodeURIComponent(z.zpravaId)}/attachments/${encodeURIComponent(z.prilohaId)}/$value`, 240_000);
  if (Number(res.headers.get("content-length") ?? 0) > MAX_NAHRANI) {
    await res.body?.cancel();
    throw prilisVelky();
  }
  const data = new Uint8Array(await res.arrayBuffer());
  if (data.length > MAX_NAHRANI) throw prilisVelky();
  return data;
}
