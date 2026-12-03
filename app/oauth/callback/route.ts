import { EntraError, exchangeCode, parseIdToken } from "@/lib/auth/entra";
import { htmlPage } from "@/lib/auth/http";
import { issueCode, takePending } from "@/lib/auth/oauthStore";
import { isAllowedUser, saveUser } from "@/lib/auth/tokenStore";
import { config } from "@/lib/config";

/**
 * Návrat z Entra ID: výměna kódu za Entra tokeny, kontrola tenantu a allowlistu,
 * uložení šifrovaného refresh tokenu a vydání našeho autorizačního kódu pro Claude.
 */
export async function GET(req: Request) {
  const p = new URL(req.url).searchParams;
  const state = p.get("state");
  const pending = state ? await takePending(state) : null;
  if (!pending) {
    return htmlPage("Přihlášení vypršelo", "Požadavek na přihlášení už neplatí. Zkus konektor v Claude připojit znovu.");
  }

  const back = (params: Record<string, string>) => {
    const u = new URL(pending.redirectUri);
    for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
    if (pending.clientState) u.searchParams.set("state", pending.clientState);
    u.searchParams.set("iss", config.baseUrl);
    return Response.redirect(u.toString(), 302);
  };

  const entraError = p.get("error");
  if (entraError) {
    return back({ error: "access_denied", error_description: `Přihlášení účtem Evora se nepovedlo (${entraError}).` });
  }
  const code = p.get("code");
  if (!code) return back({ error: "invalid_request", error_description: "Entra nevrátila kód" });

  try {
    const tokens = await exchangeCode(code, pending.entraVerifier);
    const id = parseIdToken(tokens.id_token);
    if (!isAllowedUser(id.upn)) {
      console.warn(`[auth] odmítnut uživatel mimo allowlist: ${id.upn}`);
      return htmlPage(
        "Přístup nepovolen",
        `Účet ${id.upn} nemá povolený přístup ke konektoru Evora Soubory. Požádej správce o přidání.`,
        403,
      );
    }
    if (!tokens.refresh_token) {
      return htmlPage("Chybí oprávnění", "Entra nevrátila refresh token (oprávnění offline_access). Zkontroluj registraci aplikace.", 500);
    }
    await saveUser({ oid: id.oid, upn: id.upn, name: id.name, refreshToken: tokens.refresh_token });
    console.info(`[auth] přihlášen ${id.upn}`);

    const ourCode = await issueCode({
      clientId: pending.clientId,
      redirectUri: pending.redirectUri,
      codeChallenge: pending.codeChallenge,
      scope: pending.scope,
      resource: pending.resource,
      oid: id.oid,
      upn: id.upn,
    });
    return back({ code: ourCode });
  } catch (e) {
    if (e instanceof EntraError) {
      console.warn(`[auth] chyba Entra: ${e.code}`);
      if (e.code === "wrong_tenant") {
        return htmlPage("Přístup nepovolen", "Přihlas se pracovním účtem Evora.", 403);
      }
      return htmlPage("Přihlášení se nepovedlo", e.message, 502);
    }
    throw e;
  }
}
