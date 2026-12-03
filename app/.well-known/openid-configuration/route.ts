import { authorizationServerMetadata, json, preflight } from "@/lib/auth/http";

// Někteří klienti zkoušejí OIDC discovery – vracíme stejná metadata autorizačního serveru.
export async function GET(_req: Request) {
  return json(authorizationServerMetadata(), 200, { "cache-control": "public, max-age=300" });
}
export const OPTIONS = preflight;
