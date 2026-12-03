import { randomToken, safeEqual, sha256 } from "./crypto";

/** PKCE (RFC 7636) – podporujeme jen S256. */
export function createVerifier(): string {
  return randomToken(48); // 64 znaků base64url
}

export function challengeFor(verifier: string): string {
  return sha256(verifier);
}

const VERIFIER_RE = /^[A-Za-z0-9\-._~]{43,128}$/;

export function verifyPkce(verifier: string | null | undefined, challenge: string): boolean {
  if (!verifier || !VERIFIER_RE.test(verifier)) return false;
  return safeEqual(challengeFor(verifier), challenge);
}
