import { ClientError, clientHasRedirect, getClient } from "@/lib/auth/clients";
import { buildAuthorizeUrl } from "@/lib/auth/entra";
import { htmlPage } from "@/lib/auth/http";
import { savePending } from "@/lib/auth/oauthStore";
import { challengeFor, createVerifier } from "@/lib/auth/pkce";
import { config, MCP_SCOPE } from "@/lib/config";

/**
 * Autorizační endpoint. Ověří klienta a redirect URI, uloží požadavek
 * a přesměruje uživatele na přihlášení do Entra ID (s vlastním PKCE).
 */
export async function GET(req: Request) {
  const p = new URL(req.url).searchParams;
  const clientId = p.get("client_id");
  const redirectUri = p.get("redirect_uri");

  // Dokud neověříme redirect URI, chyby ukazujeme v prohlížeči (nikam nepřesměrováváme).
  let client;
  try {
    client = await getClient(clientId);
  } catch (e) {
    if (e instanceof ClientError) return htmlPage("Neplatný klient", e.message);
    throw e;
  }
  if (!redirectUri || !clientHasRedirect(client, redirectUri)) {
    return htmlPage("Neplatné redirect URI", "Adresa pro návrat není u tohoto klienta povolená.");
  }

  const back = (error: string, description: string) => {
    const u = new URL(redirectUri);
    u.searchParams.set("error", error);
    u.searchParams.set("error_description", description);
    const st = p.get("state");
    if (st) u.searchParams.set("state", st);
    u.searchParams.set("iss", config.baseUrl);
    return Response.redirect(u.toString(), 302);
  };

  if (p.get("response_type") !== "code") return back("unsupported_response_type", "Podporován je jen response_type=code");
  const codeChallenge = p.get("code_challenge");
  if (!codeChallenge || p.get("code_challenge_method") !== "S256") {
    return back("invalid_request", "Je vyžadováno PKCE s metodou S256");
  }
  const resource = p.get("resource") ?? undefined;
  if (resource && resource.replace(/\/+$/, "") !== config.resourceUrl) {
    return back("invalid_target", `Neznámý resource ${resource}`);
  }
  const requested = (p.get("scope") ?? "").split(" ").filter(Boolean);
  if (requested.some((s) => s !== MCP_SCOPE)) {
    // Neznámé scopy ignorujeme a vydáme jen "mcp" (RFC 6749 §3.3 to dovoluje).
  }

  const entraVerifier = createVerifier();
  const state = await savePending({
    clientId: client.client_id,
    redirectUri,
    codeChallenge,
    clientState: p.get("state") ?? undefined,
    scope: MCP_SCOPE,
    resource,
    entraVerifier,
  });
  return Response.redirect(buildAuthorizeUrl({ state, codeChallenge: challengeFor(entraVerifier) }), 302);
}
