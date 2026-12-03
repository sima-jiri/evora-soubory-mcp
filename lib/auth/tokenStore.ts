import { config } from "../config";
import { kv } from "../kv";
import { encrypt } from "./crypto";

/**
 * Uživatelé a jejich Entra tokeny. Refresh token je v Redisu jen šifrovaně (AES-256-GCM).
 * Klíče: user:{oid} – záznam uživatele. Refresh token se zatím jen uchovává (do Graphu se nevolá);
 * záznam slouží k okamžitému odvolání přístupu.
 */

export interface UserRecord {
  oid: string;
  upn: string;
  name?: string;
  rt: string; // šifrovaný Entra refresh token
  updatedAt: number;
}

export class ReauthRequiredError extends Error {
  constructor() {
    super(
      "Přihlášení vypršelo nebo bylo odvoláno. V Claude odpoj a znovu připoj konektor Evora Soubory.",
    );
  }
}

export async function saveUser(u: { oid: string; upn: string; name?: string; refreshToken: string }) {
  const rec: UserRecord = {
    oid: u.oid,
    upn: u.upn,
    name: u.name,
    rt: encrypt(u.refreshToken),
    updatedAt: Math.floor(Date.now() / 1000),
  };
  await kv().set(`user:${u.oid}`, rec);
}

export function getUser(oid: string) {
  return kv().get<UserRecord>(`user:${oid}`);
}

/** Odvolání přístupu: smaže Entra tokeny i všechny naše refresh tokeny uživatele. */
export async function revokeUser(oid: string) {
  await kv().del(`user:${oid}`);
  await kv().delPrefix(`rtu:${oid}:`);
}

export function isAllowedUser(upn: string) {
  return config.allowedUsers.includes(upn.toLowerCase());
}

/** SOUBORY_READ_ONLY=true vypne zápis všem (první testy, výpadek). Výchozí: zapnuto, dokud zápis není hotový. */
export function readOnlyMode() {
  return process.env.SOUBORY_READ_ONLY !== "false";
}

export function canWrite(upn: string) {
  if (readOnlyMode()) return false;
  const u = upn.toLowerCase();
  return isAllowedUser(u) && config.writeUsers.includes(u);
}
