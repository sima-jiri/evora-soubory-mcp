import { ClientError, registerClient } from "@/lib/auth/clients";
import { json, oauthError, preflight } from "@/lib/auth/http";

// Dynamic Client Registration (RFC 7591)
export async function POST(req: Request) {
  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return oauthError("invalid_client_metadata", "Tělo musí být JSON");
  }
  try {
    return json(await registerClient(body), 201);
  } catch (e) {
    if (e instanceof ClientError) return oauthError(e.code, e.message);
    throw e;
  }
}
export const OPTIONS = preflight;
