import { MCP_SCOPE, TTL } from "../config";
import { kv } from "../kv";
import { randomToken, sha256 } from "./crypto";

/**
 * Krátkodobé OAuth záznamy v Redisu. Kódy a refresh tokeny ukládáme jen jako hash.
 *  authreq:{state}   – rozpracovaný /oauth/authorize (čeká na návrat z Entra)
 *  code:{hash}       – náš autorizační kód (jednorázový, 5 min)
 *  rt:{hash}         – náš refresh token (rotující, 30 dní)
 *  rtu:{oid}:{hash}  – index refresh tokenů uživatele (pro odvolání)
 */

export interface PendingAuthorize {
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  clientState?: string;
  scope: string;
  resource?: string;
  entraVerifier: string;
}

export async function savePending(p: PendingAuthorize): Promise<string> {
  const state = randomToken(24);
  await kv().set(`authreq:${state}`, p, TTL.pendingAuthorize);
  return state;
}

export function takePending(state: string) {
  return kv().getdel<PendingAuthorize>(`authreq:${state}`);
}

export interface CodeGrant {
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  scope: string;
  resource?: string;
  oid: string;
  upn: string;
}

export async function issueCode(g: CodeGrant): Promise<string> {
  const code = randomToken(32);
  await kv().set(`code:${sha256(code)}`, g, TTL.authCode);
  return code;
}

export function takeCode(code: string) {
  return kv().getdel<CodeGrant>(`code:${sha256(code)}`);
}

export interface RefreshGrant {
  clientId: string;
  scope: string;
  resource?: string;
  oid: string;
  upn: string;
  /** Absolutní konec platnosti řetězce refresh tokenů (unix s). */
  expiresAt: number;
}

export async function issueRefreshToken(g: Omit<RefreshGrant, "expiresAt"> & { expiresAt?: number }) {
  const token = randomToken(32);
  const h = sha256(token);
  const expiresAt = g.expiresAt ?? Math.floor(Date.now() / 1000) + TTL.refreshToken;
  const ttl = Math.max(1, expiresAt - Math.floor(Date.now() / 1000));
  const grant: RefreshGrant = { ...g, scope: g.scope || MCP_SCOPE, expiresAt };
  await kv().set(`rt:${h}`, grant, ttl);
  await kv().set(`rtu:${g.oid}:${h}`, 1, ttl);
  return token;
}

/** Jednorázové použití – rotace. */
export async function takeRefreshToken(token: string) {
  const h = sha256(token);
  const g = await kv().getdel<RefreshGrant>(`rt:${h}`);
  if (g) await kv().del(`rtu:${g.oid}:${h}`);
  return g;
}

export async function revokeRefreshToken(token: string) {
  await takeRefreshToken(token);
}
