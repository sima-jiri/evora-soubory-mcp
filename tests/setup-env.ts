import { randomBytes } from "node:crypto";

export const TENANT = "11111111-2222-3333-4444-555555555555";
export const CLIENT = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
export const BASE = "https://mcp.test.evora.cz";

Object.assign(process.env, {
  ENTRA_TENANT_ID: TENANT,
  ENTRA_CLIENT_ID: CLIENT,
  ENTRA_CLIENT_SECRET: "test-secret",
  PUBLIC_BASE_URL: BASE,
  JWT_SIGNING_KEY: randomBytes(48).toString("base64"),
  TOKEN_ENC_KEY: randomBytes(32).toString("base64"),
  ALLOWED_USERS: "sima@evora.cz",
  WRITE_USERS: "sima@evora.cz",
  SOUBORY_SLUZBA_URL: "https://soubory.test.evora-api.app",
  SOUBORY_SLUZBA_KLIC: "k".repeat(40),
});
delete process.env.SOUBORY_READ_ONLY;
delete process.env.SOUBORY_KORENY;
delete process.env.SOUBORY_OMEZENE_USERS;
delete process.env.UPSTASH_REDIS_REST_URL;
delete process.env.KV_REST_API_URL;

/** Posune hodiny za minimální prodlevu mezi náhledem a potvrzením (prodlevaPotvrzeni.ts). */
import { vi } from "vitest";
export function poProdleve() {
  const t = Date.now() + 20_000;
  vi.spyOn(Date, "now").mockReturnValue(t);
}
