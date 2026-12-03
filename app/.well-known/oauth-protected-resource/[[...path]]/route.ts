import { json, preflight, protectedResourceMetadata } from "@/lib/auth/http";

// RFC 9728: /.well-known/oauth-protected-resource i /.well-known/oauth-protected-resource/api/mcp
export async function GET(_req: Request) {
  return json(protectedResourceMetadata(), 200, { "cache-control": "public, max-age=300" });
}
export const OPTIONS = preflight;
