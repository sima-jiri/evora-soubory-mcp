import type { McpServer, ServerContext } from "@modelcontextprotocol/server";
import { audit, auditIds } from "../audit";
import { checkRateLimit } from "../rateLimit";
import { registerSouboryTools } from "./soubory";
import { registerSystemTools } from "./system";
import type { ToolModule } from "./types";
import { registerZapisTools } from "./zapis";
import { registerAnalyzaTools } from "./analyza";

/**
 * Seznam modulů nástrojů. Další moduly se přidávají sem.
 */
const modules: ToolModule[] = [registerSystemTools, registerSouboryTools, registerAnalyzaTools, registerZapisTools];

type ToolResult = { isError?: boolean; content: ({ type: "text"; text: string } | { type: "image"; data: string; mimeType: string })[] };
type AnyCallback = (args: unknown, ctx: ServerContext) => Promise<ToolResult> | ToolResult;

/**
 * Každý nástroj se při registraci obalí: rate limit na uživatele a auditní záznam
 * (uživatel, nástroj, id kořene, výsledek – bez názvů souborů a obsahu).
 */
function withAuditAndRateLimit(name: string, cb: AnyCallback): AnyCallback {
  return async (args, ctx) => {
    const extra = ctx.http?.authInfo?.extra as { oid?: string; upn?: string } | undefined;
    const started = Date.now();
    const base = { user: extra?.upn ?? "?", tool: name, ...auditIds(args) };
    if (extra?.oid && !(await checkRateLimit(extra.oid))) {
      await audit({ ...base, result: "rate_limited", ms: 0 });
      return { isError: true, content: [{ type: "text", text: "Příliš mnoho požadavků za minutu. Zkus to za chvíli." }] };
    }
    const result = await cb(args, ctx);
    await audit({ ...base, result: result.isError ? "error" : "ok", ms: Date.now() - started });
    return result;
  };
}

export function registerAllTools(server: McpServer) {
  const original = server.registerTool.bind(server) as (name: string, config: unknown, cb: AnyCallback) => unknown;
  (server as unknown as { registerTool: unknown }).registerTool = (name: string, config: unknown, cb: AnyCallback) =>
    original(name, config, withAuditAndRateLimit(name, cb));
  for (const register of modules) register(server);
}
