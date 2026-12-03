import { config, TTL } from "../config";
import { kv } from "../kv";
import { randomToken, safeEqual, sha256 } from "./crypto";

/**
 * OAuth klienti (Claude, Claude Code, MCP Inspector).
 *  - DCR (RFC 7591): klient se registruje přes POST /oauth/register, ukládáme do Redisu.
 *  - CIMD (MCP 2026-07-28): client_id je HTTPS URL s metadaty klienta; stahujeme a cachujeme.
 * V obou případech povolujeme jen redirect URI z allowlistu (+ loopback).
 */

export type AuthMethod = "none" | "client_secret_post" | "client_secret_basic";

export interface OAuthClient {
  client_id: string;
  client_name?: string;
  redirect_uris: string[];
  token_endpoint_auth_method: AuthMethod;
  client_secret_hash?: string;
  kind: "dcr" | "cimd";
  created_at: number;
}

export class ClientError extends Error {
  constructor(
    public code: "invalid_client_metadata" | "invalid_redirect_uri" | "invalid_client",
    message: string,
  ) {
    super(message);
  }
}

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

function isLoopback(u: URL) {
  return u.protocol === "http:" && LOOPBACK_HOSTS.has(u.hostname);
}

/** Je redirect URI povolené konfigurací serveru? */
export function isAllowedRedirect(uri: string): boolean {
  let u: URL;
  try {
    u = new URL(uri);
  } catch {
    return false;
  }
  if (u.hash) return false;
  if (config.allowedRedirectUris.includes(uri)) return true;
  return config.allowLoopbackRedirects && isLoopback(u);
}

/**
 * Patří redirect URI k registraci klienta? U loopbacku se ignoruje port (RFC 8252 §7.3),
 * protože Claude Code a Inspector si port volí při spuštění.
 */
export function clientHasRedirect(client: OAuthClient, uri: string): boolean {
  if (client.redirect_uris.includes(uri)) return true;
  let u: URL;
  try {
    u = new URL(uri);
  } catch {
    return false;
  }
  if (!isLoopback(u)) return false;
  return client.redirect_uris.some((r) => {
    try {
      const ru = new URL(r);
      return isLoopback(ru) && ru.hostname === u.hostname && ru.pathname === u.pathname;
    } catch {
      return false;
    }
  });
}

function validateRedirects(uris: unknown): string[] {
  if (!Array.isArray(uris) || uris.length === 0 || uris.some((u) => typeof u !== "string")) {
    throw new ClientError("invalid_redirect_uri", "redirect_uris musí být neprázdné pole URL");
  }
  const bad = (uris as string[]).filter((u) => !isAllowedRedirect(u));
  if (bad.length) {
    throw new ClientError("invalid_redirect_uri", `Nepovolené redirect URI: ${bad.join(", ")}`);
  }
  return uris as string[];
}

/** DCR – RFC 7591. Vrací odpověď pro klienta (včetně client_secret, pokud o něj požádal). */
export async function registerClient(body: Record<string, unknown>) {
  const redirect_uris = validateRedirects(body.redirect_uris);
  const method = (body.token_endpoint_auth_method as string | undefined) ?? "none";
  if (!["none", "client_secret_post", "client_secret_basic"].includes(method)) {
    throw new ClientError("invalid_client_metadata", `Nepodporovaná token_endpoint_auth_method: ${method}`);
  }
  const grantTypes = (body.grant_types as string[] | undefined) ?? ["authorization_code", "refresh_token"];
  if (grantTypes.some((g) => !["authorization_code", "refresh_token"].includes(g))) {
    throw new ClientError("invalid_client_metadata", "Podporované grant_types: authorization_code, refresh_token");
  }
  const responseTypes = (body.response_types as string[] | undefined) ?? ["code"];
  if (responseTypes.some((r) => r !== "code")) {
    throw new ClientError("invalid_client_metadata", "Podporovaný response_type je jen code");
  }

  const client_id = `dcr_${randomToken(16)}`;
  const secret = method === "none" ? undefined : randomToken(32);
  const client: OAuthClient = {
    client_id,
    client_name: typeof body.client_name === "string" ? body.client_name.slice(0, 200) : undefined,
    redirect_uris,
    token_endpoint_auth_method: method as AuthMethod,
    client_secret_hash: secret ? sha256(secret) : undefined,
    kind: "dcr",
    created_at: Math.floor(Date.now() / 1000),
  };
  await kv().set(`client:${client_id}`, client, TTL.dcrClient);

  return {
    client_id,
    ...(secret ? { client_secret: secret, client_secret_expires_at: 0 } : {}),
    client_id_issued_at: client.created_at,
    client_name: client.client_name,
    redirect_uris,
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: method,
  };
}

/** Je client_id URL dokumentu s metadaty (CIMD)? */
export function isCimdClientId(clientId: string) {
  return clientId.startsWith("https://");
}

function assertSafeCimdUrl(raw: string): URL {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new ClientError("invalid_client", "client_id není platná URL");
  }
  const host = u.hostname;
  const isIp = /^[\d.]+$/.test(host) || host.includes(":") || host.startsWith("[");
  if (u.protocol !== "https:" || u.pathname === "/" || u.hash || u.username || u.password) {
    throw new ClientError("invalid_client", "client_id musí být HTTPS URL s cestou");
  }
  if (isIp || host === "localhost" || host.endsWith(".local") || host.endsWith(".internal")) {
    throw new ClientError("invalid_client", "client_id nesmí mířit na IP adresu ani interní host");
  }
  return u;
}

async function fetchCimd(clientId: string): Promise<OAuthClient> {
  const url = assertSafeCimdUrl(clientId);
  const res = await fetch(url, {
    redirect: "error",
    headers: { accept: "application/json" },
    signal: AbortSignal.timeout(5000),
  }).catch(() => {
    throw new ClientError("invalid_client", "Metadata klienta (client_id URL) nejdou stáhnout");
  });
  if (!res.ok) throw new ClientError("invalid_client", `Metadata klienta vrátila HTTP ${res.status}`);
  const text = await res.text();
  if (text.length > 64 * 1024) throw new ClientError("invalid_client", "Metadata klienta jsou příliš velká");
  let doc: Record<string, unknown>;
  try {
    doc = JSON.parse(text);
  } catch {
    throw new ClientError("invalid_client", "Metadata klienta nejsou JSON");
  }
  if (doc.client_id !== clientId) {
    throw new ClientError("invalid_client", "client_id v metadatech neodpovídá URL");
  }
  const method = (doc.token_endpoint_auth_method as string | undefined) ?? "none";
  if (method !== "none") {
    throw new ClientError("invalid_client", `CIMD klient s metodou ${method} není podporovaný`);
  }
  // Ponecháme jen redirect URI, které povoluje naše konfigurace.
  const all = Array.isArray(doc.redirect_uris) ? (doc.redirect_uris as unknown[]).filter((x) => typeof x === "string") : [];
  const redirect_uris = (all as string[]).filter(isAllowedRedirect);
  if (!redirect_uris.length) {
    throw new ClientError("invalid_redirect_uri", "Klient nemá žádné povolené redirect URI");
  }
  return {
    client_id: clientId,
    client_name: typeof doc.client_name === "string" ? doc.client_name.slice(0, 200) : undefined,
    redirect_uris,
    token_endpoint_auth_method: "none",
    kind: "cimd",
    created_at: Math.floor(Date.now() / 1000),
  };
}

export async function getClient(clientId: string | null | undefined): Promise<OAuthClient> {
  if (!clientId) throw new ClientError("invalid_client", "Chybí client_id");
  if (isCimdClientId(clientId)) {
    const key = `cimd:${sha256(clientId)}`;
    const cached = await kv().get<OAuthClient>(key);
    if (cached) return cached;
    const client = await fetchCimd(clientId);
    await kv().set(key, client, TTL.cimdCache);
    return client;
  }
  const client = await kv().get<OAuthClient>(`client:${clientId}`);
  if (!client) throw new ClientError("invalid_client", "Neznámý klient – zaregistruj konektor znovu");
  return client;
}

/** Ověření klienta na token endpointu. */
export function authenticateClient(
  client: OAuthClient,
  presented: { secret?: string | null; method: AuthMethod },
): boolean {
  if (client.token_endpoint_auth_method === "none") return true;
  if (!presented.secret || !client.client_secret_hash) return false;
  return safeEqual(sha256(presented.secret), client.client_secret_hash);
}
