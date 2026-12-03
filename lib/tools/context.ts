import type { ServerContext } from "@modelcontextprotocol/server";
import { ReauthRequiredError } from "../auth/tokenStore";
import { CestaError } from "../soubory/cesta";
import { SluzbaError } from "../soubory/client";
import { KorenError } from "../soubory/koreny";
import { M365Error } from "../soubory/m365";
import { CteniError } from "../soubory/text";
import { ZapisError } from "../soubory/zapis";

/** Přihlášený uživatel z ověřeného tokenu (nastavuje withMcpAuth). */
export interface ToolUser {
  oid: string;
  upn: string;
}

/** Chyba zadání – hláška jde uživateli tak, jak je. */
export class ToolInputError extends Error {}

export function getUserFromCtx(ctx: ServerContext): ToolUser {
  const extra = ctx.http?.authInfo?.extra as { oid?: string; upn?: string } | undefined;
  if (!extra?.oid || !extra.upn) throw new ReauthRequiredError();
  return { oid: extra.oid, upn: extra.upn };
}

/** Strop délky výstupu nástroje (hlasový režim, kontext Clauda). */
export const MAX_VYSTUP = 60_000;

export function textResult(data: unknown) {
  let text = typeof data === "string" ? data : JSON.stringify(data);
  if (text.length > MAX_VYSTUP) text = text.slice(0, MAX_VYSTUP) + `… [zkráceno z ${text.length} znaků – zúž dotaz, filtr nebo stránku]`;
  return { content: [{ type: "text" as const, text }] };
}

/** Srozumitelná česká chybová hláška místo výjimky. */
export function errorResult(e: unknown) {
  let msg: string;
  if (e instanceof ReauthRequiredError || e instanceof ToolInputError || e instanceof SluzbaError || e instanceof KorenError || e instanceof CestaError || e instanceof CteniError || e instanceof ZapisError || e instanceof M365Error) {
    msg = e.message;
  } else {
    console.error("[tool] neočekávaná chyba", e);
    msg = "Neočekávaná chyba serveru.";
  }
  return { isError: true, content: [{ type: "text" as const, text: msg }] };
}
