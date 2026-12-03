import "./setup-env";
import { describe, expect, it } from "vitest";
import { decrypt, encrypt } from "@/lib/auth/crypto";
import { challengeFor, createVerifier, verifyPkce } from "@/lib/auth/pkce";

describe("crypto", () => {
  it("šifruje a dešifruje", () => {
    const enc = encrypt("tajny-refresh-token");
    expect(enc).not.toContain("tajny");
    expect(decrypt(enc)).toBe("tajny-refresh-token");
  });
  it("odhalí změněný ciphertext", () => {
    const enc = encrypt("abc").split(".");
    enc[3] = Buffer.from("xyz").toString("base64url");
    expect(() => decrypt(enc.join("."))).toThrow();
  });
  it("PKCE S256 (vektor z RFC 7636)", () => {
    expect(challengeFor("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk")).toBe("E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
    const v = createVerifier();
    expect(verifyPkce(v, challengeFor(v))).toBe(true);
    expect(verifyPkce("short", challengeFor(v))).toBe(false);
  });
});
