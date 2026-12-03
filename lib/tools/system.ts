import { z } from "zod";
import { canWrite, readOnlyMode } from "../auth/tokenStore";
import { SluzbaError, sluzbaNastavena, volejJson, type Zdravi } from "../soubory/client";
import { korenyUzivatele, vsechnyKoreny } from "../soubory/koreny";
import { errorResult, getUserFromCtx, textResult } from "./context";
import type { ToolModule } from "./types";

/** Systémové nástroje – diagnostika konektoru a služby na serveru. */
export const registerSystemTools: ToolModule = (server) => {
  server.registerTool(
    "ping",
    {
      title: "Ping",
      description: "Check that the Evora Soubory connector is reachable. Returns 'pong' and server time.",
      inputSchema: z.object({
        echo: z.string().max(200).optional().describe("Optional text to echo back."),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ echo }) => textResult({ pong: true, time: new Date().toISOString(), echo: echo ?? null }),
  );

  server.registerTool(
    "whoami",
    {
      title: "Who am I",
      description: "Show which Evora account the connector is signed in as, which server folders it can see and whether it may write.",
      inputSchema: z.object({}),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (_args, ctx) => {
      try {
        const user = getUserFromCtx(ctx);
        return textResult({ email: user.upn, zapis: canWrite(user.upn), jenCteni: readOnlyMode(), slozek: korenyUzivatele(user.upn).length });
      } catch (e) {
        return errorResult(e);
      }
    },
  );

  server.registerTool(
    "soubory_stav",
    {
      title: "Soubory – stav připojení",
      description:
        "Check the connection to the file service on the company server (EVORASERVER) through the Cloudflare tunnel: whether it answers, its version, and whether each allowed folder exists on the server. Use it first when something fails.",
      inputSchema: z.object({}),
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async () => {
      try {
        if (!sluzbaNastavena()) return textResult({ sluzba: "není nastavená – chybí SOUBORY_SLUZBA_URL nebo SOUBORY_SLUZBA_KLIC ve Vercelu (návod docs/NASTAVENI.md)" });
        let z: Zdravi;
        try {
          z = await volejJson<Zdravi>("zdravi", {});
        } catch (e) {
          if (e instanceof SluzbaError) return textResult({ sluzba: `neodpovídá: ${e.message}` });
          throw e;
        }
        const naServeru = new Map(z.koreny.map((k) => [k.id, k.existuje]));
        return textResult({
          sluzba: "v pořádku",
          verze: z.verze,
          zapisVKonektoru: readOnlyMode() ? "vypnutý (SOUBORY_READ_ONLY)" : "povolený uživatelům z WRITE_USERS",
          slozky: vsechnyKoreny().map((k) => ({
            nazev: k.nazev,
            naServeru: naServeru.get(k.id) === true ? "ok" : naServeru.has(k.id) ? "složka neexistuje" : "služba ji nezná – doplň do nastaveni.json",
          })),
        });
      } catch (e) {
        return errorResult(e);
      }
    },
  );
};
