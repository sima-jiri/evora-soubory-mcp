import { authenticateClient, ClientError, getClient, type OAuthClient } from "@/lib/auth/clients";
import { json, oauthError, preflight } from "@/lib/auth/http";
import { signAccessToken } from "@/lib/auth/jwt";
import { issueRefreshToken, takeCode, takeRefreshToken } from "@/lib/auth/oauthStore";
import { verifyPkce } from "@/lib/auth/pkce";
import { getUser, isAllowedUser } from "@/lib/auth/tokenStore";
import { config } from "@/lib/config";

/** Token endpoint: authorization_code (s PKCE) a refresh_token (rotující). */
export async function POST(req: Request) {
  const form = new URLSearchParams(await req.text());

  // Klient: client_secret_basic (hlavička) nebo client_id/client_secret ve formuláři.
  let clientId = form.get("client_id");
  let secret = form.get("client_secret");
  let method: "none" | "client_secret_post" | "client_secret_basic" = secret ? "client_secret_post" : "none";
  const basic = req.headers.get("authorization");
  if (basic?.toLowerCase().startsWith("basic ")) {
    const [id, s] = Buffer.from(basic.slice(6), "base64").toString().split(":");
    clientId = decodeURIComponent(id ?? "");
    secret = decodeURIComponent(s ?? "");
    method = "client_secret_basic";
  }

  let client: OAuthClient;
  try {
    client = await getClient(clientId);
  } catch (e) {
    if (e instanceof ClientError) return oauthError("invalid_client", e.message, 401);
    throw e;
  }
  if (!authenticateClient(client, { secret, method })) {
    return oauthError("invalid_client", "Neplatné přihlašovací údaje klienta", 401);
  }

  const grantType = form.get("grant_type");

  if (grantType === "authorization_code") {
    const code = form.get("code");
    const grant = code ? await takeCode(code) : null;
    if (!grant) return oauthError("invalid_grant", "Kód je neplatný, vypršel nebo už byl použit");
    if (grant.clientId !== client.client_id) return oauthError("invalid_grant", "Kód patří jinému klientovi");
    if (form.get("redirect_uri") && form.get("redirect_uri") !== grant.redirectUri) {
      return oauthError("invalid_grant", "redirect_uri neodpovídá");
    }
    if (!verifyPkce(form.get("code_verifier"), grant.codeChallenge)) {
      return oauthError("invalid_grant", "PKCE ověření selhalo");
    }
    return issueTokens(client.client_id, grant);
  }

  if (grantType === "refresh_token") {
    const rt = form.get("refresh_token");
    const grant = rt ? await takeRefreshToken(rt) : null;
    if (!grant) return oauthError("invalid_grant", "Refresh token je neplatný nebo vypršel");
    if (grant.clientId !== client.client_id) return oauthError("invalid_grant", "Refresh token patří jinému klientovi");
    // Uživatel mohl být mezitím odvolán nebo vyřazen z allowlistu.
    if (!isAllowedUser(grant.upn) || !(await getUser(grant.oid))) {
      return oauthError("invalid_grant", "Přístup byl odvolán – připoj konektor znovu");
    }
    return issueTokens(client.client_id, grant);
  }

  return oauthError("unsupported_grant_type", "Podporováno: authorization_code, refresh_token");
}

async function issueTokens(clientId: string, g: { oid: string; upn: string; scope: string; resource?: string }) {
  const { token, expiresIn } = await signAccessToken({ sub: g.oid, upn: g.upn, client_id: clientId, scope: g.scope });
  const refresh = await issueRefreshToken({ clientId, oid: g.oid, upn: g.upn, scope: g.scope, resource: g.resource });
  return json({
    access_token: token,
    token_type: "Bearer",
    expires_in: expiresIn,
    refresh_token: refresh,
    scope: g.scope,
    resource: config.resourceUrl,
  });
}

export const OPTIONS = preflight;
