import { createMcpHandler, withMcpAuth } from "mcp-handler";
import type { AuthInfo } from "@modelcontextprotocol/server";
import { verifyAccessToken } from "@/lib/auth/jwt";
import { getUser, isAllowedUser } from "@/lib/auth/tokenStore";
import { config } from "@/lib/config";
import { SERVER_INSTRUCTIONS } from "@/lib/instructions";
import { registerAllTools } from "@/lib/tools";

const handler = createMcpHandler(
  (server) => {
    registerAllTools(server);
  },
  {
    serverInfo: { name: "evora-soubory", version: "0.1.0" },
    instructions: SERVER_INSTRUCTIONS,
  },
);

/** Ověření našeho JWT. Jiné tokeny od Claude nepřijímáme (žádný passthrough). */
async function verifyToken(_req: Request, bearer?: string): Promise<AuthInfo | undefined> {
  if (!bearer) return undefined;
  let claims;
  try {
    claims = await verifyAccessToken(bearer);
  } catch {
    return undefined; // withMcpAuth vrátí 401 s WWW-Authenticate
  }
  // Okamžité odvolání: uživatel smazaný z Redisu nebo vyřazený z allowlistu.
  if (!isAllowedUser(claims.upn) || !(await getUser(claims.sub))) return undefined;
  return {
    token: bearer,
    clientId: claims.client_id,
    scopes: claims.scope.split(" "),
    expiresAt: claims.exp,
    resource: new URL(config.resourceUrl),
    extra: { oid: claims.sub, upn: claims.upn },
  };
}

const authed = (req: Request) =>
  withMcpAuth(handler, verifyToken, {
    required: true,
    resourceUrl: config.baseUrl,
    resourceMetadataPath: "/.well-known/oauth-protected-resource/api/mcp",
  })(req);

// Služba na serveru: klient má vlastní timeout na jeden požadavek (hledání až 25 s).
/** Nahrání velkého souboru z M365 na server (až 95 MB) může trvat déle. */
export const maxDuration = 300;

export { authed as GET, authed as POST, authed as DELETE };
