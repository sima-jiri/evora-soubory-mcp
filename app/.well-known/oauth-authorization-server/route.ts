import { authorizationServerMetadata, json, preflight } from "@/lib/auth/http";

// RFC 8414
export async function GET(_req: Request) {
  return json(authorizationServerMetadata(), 200, { "cache-control": "public, max-age=300" });
}
export const OPTIONS = preflight;
