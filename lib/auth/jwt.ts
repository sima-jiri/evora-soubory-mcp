import { SignJWT, jwtVerify } from "jose";
import { config, MCP_SCOPE, TTL } from "../config";
import { randomToken } from "./crypto";

/** Vlastní access token pro Claude (HS256). Entra tokeny se Claudovi nikdy nedávají. */
export interface AccessClaims {
  sub: string; // Entra oid uživatele
  upn: string;
  client_id: string;
  scope: string;
}

export async function signAccessToken(c: AccessClaims): Promise<{ token: string; expiresIn: number }> {
  const token = await new SignJWT({ upn: c.upn, client_id: c.client_id, scope: c.scope || MCP_SCOPE })
    .setProtectedHeader({ alg: "HS256", typ: "at+jwt" })
    .setIssuer(config.baseUrl)
    .setAudience(config.resourceUrl)
    .setSubject(c.sub)
    .setIssuedAt()
    .setJti(randomToken(12))
    .setExpirationTime(`${TTL.accessToken}s`)
    .sign(config.jwtSigningKey);
  return { token, expiresIn: TTL.accessToken };
}

export async function verifyAccessToken(token: string) {
  const { payload } = await jwtVerify(token, config.jwtSigningKey, {
    issuer: config.baseUrl,
    audience: config.resourceUrl,
    algorithms: ["HS256"],
    typ: "at+jwt",
  });
  return payload as typeof payload & { sub: string; upn: string; client_id: string; scope: string; exp: number };
}
