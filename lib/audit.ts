import { kv } from "./kv";

/**
 * Auditní log do Redis streamu „audit“, retence 90 dní.
 * Zaznamenává jen: čas (ID záznamu), uživatele, nástroj, povolenou složku (id kořene) / lístek, výsledek a dobu běhu.
 * NIKDY neobsahuje cesty, názvy souborů, obsah ani klíče.
 */
export const AUDIT_STREAM = "audit";
const RETENTION_MS = 90 * 24 * 60 * 60 * 1000;

export interface AuditEntry {
  user: string;
  tool: string;
  itemId?: string;
  result: "ok" | "error" | "rate_limited";
  ms: number;
}

export async function audit(e: AuditEntry): Promise<void> {
  try {
    const fields: Record<string, string> = { user: e.user, tool: e.tool, result: e.result, ms: String(e.ms) };
    if (e.itemId) fields.itemId = e.itemId.slice(0, 400);
    await kv().xadd(AUDIT_STREAM, fields, Date.now() - RETENTION_MS);
  } catch (err) {
    // Selhání auditu nesmí shodit volání nástroje, ale má být vidět v logu.
    console.error("[audit] zápis selhal", err instanceof Error ? err.message : err);
  }
}

/** Z argumentů nástroje vybere jen identifikátory (ne obsah). */
export function auditIds(args: unknown): { itemId?: string } {
  const a = (args ?? {}) as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === "string" && v ? v : undefined);
  const slozka = str(a.slozka);
  return { itemId: str(a.listek) ?? (slozka ? slozka.replace(/[^\w-]/g, "").slice(0, 40) : undefined) };
}
