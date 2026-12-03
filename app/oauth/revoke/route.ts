import { preflight } from "@/lib/auth/http";
import { revokeRefreshToken } from "@/lib/auth/oauthStore";

// RFC 7009 – odvolání našeho refresh tokenu (např. při odpojení konektoru). Vždy 200.
export async function POST(req: Request) {
  const form = new URLSearchParams(await req.text());
  const token = form.get("token");
  if (token) await revokeRefreshToken(token);
  return new Response(null, { status: 200, headers: { "access-control-allow-origin": "*" } });
}
export const OPTIONS = preflight;
