import { decodeJwt } from "jose";
import { config } from "../config";

/** Přihlášení přes Microsoft Entra ID (v2.0 endpointy, single-tenant, důvěrný klient). */

const authority = () => `https://login.microsoftonline.com/${config.tenantId}/oauth2/v2.0`;
export const entraRedirectUri = () => `${config.baseUrl}/oauth/callback`;

export interface EntraTokens {
  access_token: string;
  refresh_token?: string;
  id_token?: string;
  expires_in: number;
  scope?: string;
}

export class EntraError extends Error {
  constructor(
    public code: string,
    message: string,
    /** true = refresh token je neplatný, uživatel se musí přihlásit znovu */
    public reauth = false,
  ) {
    super(message);
  }
}

export function buildAuthorizeUrl(p: { state: string; codeChallenge: string }) {
  const u = new URL(`${authority()}/authorize`);
  u.search = new URLSearchParams({
    client_id: config.clientId,
    response_type: "code",
    redirect_uri: entraRedirectUri(),
    response_mode: "query",
    scope: config.entraScopes.join(" "),
    state: p.state,
    code_challenge: p.codeChallenge,
    code_challenge_method: "S256",
    prompt: "select_account",
  }).toString();
  return u.toString();
}

async function tokenRequest(params: Record<string, string>): Promise<EntraTokens> {
  const res = await fetch(`${authority()}/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: config.clientId,
      client_secret: config.clientSecret,
      ...params,
    }),
    signal: AbortSignal.timeout(15000),
  });
  const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    const code = String(json.error ?? `http_${res.status}`);
    // Do logu jen kód chyby (AADSTS…), nikdy tokeny.
    const aadsts = String(json.error_description ?? "").match(/AADSTS\d+/)?.[0] ?? "";
    const souhlas = aadsts === "AADSTS65001" || code === "consent_required";
    throw new EntraError(souhlas ? "consent_required" : code, `Entra ID: ${code} ${aadsts}`.trim(), !souhlas && (code === "invalid_grant" || code === "interaction_required"));
  }
  return json as unknown as EntraTokens;
}

export function exchangeCode(code: string, codeVerifier: string) {
  return tokenRequest({
    grant_type: "authorization_code",
    code,
    redirect_uri: entraRedirectUri(),
    code_verifier: codeVerifier,
    scope: config.entraScopes.join(" "),
  });
}

/**
 * Delegovaný token pro Microsoft Graph z uloženého refresh tokenu (stejná aplikace, jiné scopes).
 * Funguje jen se souhlasem správce pro tato oprávnění v Entra (jinak AADSTS65001).
 */
export function graphTokenZRefresh(refreshToken: string, scopes: string[]) {
  return tokenRequest({ grant_type: "refresh_token", refresh_token: refreshToken, scope: [...scopes, "offline_access"].join(" ") });
}

export function refreshEntraToken(refreshToken: string) {
  return tokenRequest({
    grant_type: "refresh_token",
    refresh_token: refreshToken,
    scope: config.entraScopes.join(" "),
  });
}

export interface EntraIdentity {
  oid: string;
  tid: string;
  upn: string;
  name?: string;
}

/**
 * Claims z id_tokenu. Token přišel přímo z token endpointu Entra přes TLS s naším
 * client secretem, takže podpis není nutné ověřovat (OIDC Core 3.1.3.7, bod 6);
 * ověřujeme vydavatele, publikum, tenant a expiraci.
 */
export function parseIdToken(idToken: string | undefined): EntraIdentity {
  if (!idToken) throw new EntraError("no_id_token", "Entra nevrátila id_token");
  const c = decodeJwt(idToken) as Record<string, unknown>;
  const tid = String(c.tid ?? "");
  if (tid !== config.tenantId) throw new EntraError("wrong_tenant", "Účet nepatří do tenantu Evora");
  if (c.iss !== `https://login.microsoftonline.com/${tid}/v2.0`) throw new EntraError("bad_iss", "Neplatný vydavatel tokenu");
  if (c.aud !== config.clientId) throw new EntraError("bad_aud", "Token není určený pro tuto aplikaci");
  if (typeof c.exp === "number" && c.exp * 1000 < Date.now() - 60_000) throw new EntraError("expired", "id_token vypršel");
  const upn = String(c.preferred_username ?? c.upn ?? c.email ?? "").toLowerCase();
  if (!c.oid || !upn) throw new EntraError("no_identity", "V tokenu chybí identita uživatele");
  return { oid: String(c.oid), tid, upn, name: typeof c.name === "string" ? c.name : undefined };
}
