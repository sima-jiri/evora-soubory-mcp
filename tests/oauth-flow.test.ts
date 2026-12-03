import { BASE, CLIENT, TENANT } from "./setup-env";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryKV, setKV } from "@/lib/kv";
import { challengeFor, createVerifier } from "@/lib/auth/pkce";
import { revokeUser } from "@/lib/auth/tokenStore";
import * as prm from "@/app/.well-known/oauth-protected-resource/[[...path]]/route";
import * as asMeta from "@/app/.well-known/oauth-authorization-server/route";
import * as register from "@/app/oauth/register/route";
import * as authorize from "@/app/oauth/authorize/route";
import * as callback from "@/app/oauth/callback/route";
import * as token from "@/app/oauth/token/route";
import * as mcp from "@/app/api/mcp/route";

const CLAUDE_CB = "https://claude.ai/api/mcp/auth_callback";
const OID = "user-oid-1";

function b64(o: unknown) {
  return Buffer.from(JSON.stringify(o)).toString("base64url");
}
function fakeIdToken(over: Record<string, unknown> = {}) {
  const claims = {
    iss: `https://login.microsoftonline.com/${TENANT}/v2.0`,
    aud: CLIENT,
    tid: TENANT,
    oid: OID,
    preferred_username: "Sima@evora.cz",
    name: "Jiří Šíma",
    exp: Math.floor(Date.now() / 1000) + 3600,
    ...over,
  };
  return `${b64({ alg: "none" })}.${b64(claims)}.`;
}

let idTokenClaims: Record<string, unknown> = {};

beforeEach(() => {
  setKV(new MemoryKV());
  idTokenClaims = {};
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith(`https://login.microsoftonline.com/${TENANT}/oauth2/v2.0/token`)) {
        const body = new URLSearchParams(String(init?.body));
        if (body.get("grant_type") === "authorization_code") {
          expect(body.get("code_verifier")).toBeTruthy();
          if (body.get("code") !== "entra-code") return Response.json({ error: "invalid_grant" }, { status: 400 });
        }
        return Response.json({
          access_token: "entra-at-" + body.get("grant_type"),
          refresh_token: "entra-rt",
          id_token: fakeIdToken(idTokenClaims),
          expires_in: 3600,
        });
      }
      throw new Error("Neočekávaný fetch " + url);
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

const get = (path: string) => new Request(BASE + path);
const form = (path: string, data: Record<string, string>) =>
  new Request(BASE + path, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(data),
  });

async function registerClient(redirect = CLAUDE_CB) {
  const res = await register.POST(
    new Request(BASE + "/oauth/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ client_name: "Claude", redirect_uris: [redirect] }),
    }),
  );
  return { res, body: await res.json() };
}

/** Projde celý tok až po vlastní access/refresh token. */
async function fullLogin() {
  const { body: client } = await registerClient();
  const verifier = createVerifier();
  const authRes = await authorize.GET(
    get(
      "/oauth/authorize?" +
        new URLSearchParams({
          response_type: "code",
          client_id: client.client_id,
          redirect_uri: CLAUDE_CB,
          code_challenge: challengeFor(verifier),
          code_challenge_method: "S256",
          state: "claude-state",
          scope: "mcp",
          resource: `${BASE}/api/mcp`,
        }),
    ),
  );
  expect(authRes.status).toBe(302);
  const entraUrl = new URL(authRes.headers.get("location")!);
  expect(entraUrl.origin + entraUrl.pathname).toBe(`https://login.microsoftonline.com/${TENANT}/oauth2/v2.0/authorize`);
  expect(entraUrl.searchParams.get("code_challenge_method")).toBe("S256");
  expect(entraUrl.searchParams.get("scope")).toBe("openid profile email offline_access User.Read");

  const cbRes = await callback.GET(get(`/oauth/callback?code=entra-code&state=${entraUrl.searchParams.get("state")}`));
  return { client, verifier, cbRes };
}

async function exchange(client: { client_id: string }, code: string, verifier: string) {
  const res = await token.POST(
    form("/oauth/token", {
      grant_type: "authorization_code",
      code,
      code_verifier: verifier,
      client_id: client.client_id,
      redirect_uri: CLAUDE_CB,
    }),
  );
  return { res, body: await res.json() };
}

function mcpCall(bearer: string | undefined, body: unknown) {
  return mcp.POST(
    new Request(BASE + "/api/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2025-06-18",
        ...(bearer ? { authorization: `Bearer ${bearer}` } : {}),
      },
      body: JSON.stringify(body),
    }),
  );
}
async function mcpResult(res: Response) {
  const text = await res.text();
  const line = text.split("\n").find((l) => l.startsWith("data: "));
  return JSON.parse(line ? line.slice(6) : text);
}

describe("metadata", () => {
  it("protected resource a authorization server", async () => {
    const r = await (await prm.GET(get("/.well-known/oauth-protected-resource/api/mcp"))).json();
    expect(r.resource).toBe(`${BASE}/api/mcp`);
    expect(r.authorization_servers).toEqual([BASE]);
    const a = await (await asMeta.GET(get("/.well-known/oauth-authorization-server"))).json();
    expect(a.issuer).toBe(BASE);
    expect(a.code_challenge_methods_supported).toEqual(["S256"]);
    expect(a.client_id_metadata_document_supported).toBe(true);
  });
});

describe("DCR", () => {
  it("povolí Claude callback a loopback", async () => {
    expect((await registerClient()).res.status).toBe(201);
    expect((await registerClient("http://localhost:6274/oauth/callback")).res.status).toBe(201);
  });
  it("odmítne cizí redirect URI", async () => {
    const { res, body } = await registerClient("https://evil.example.com/cb");
    expect(res.status).toBe(400);
    expect(body.error).toBe("invalid_redirect_uri");
  });
});

describe("celý OAuth tok", () => {
  it("přihlášení → token → whoami", async () => {
    const { client, verifier, cbRes } = await fullLogin();
    expect(cbRes.status).toBe(302);
    const back = new URL(cbRes.headers.get("location")!);
    expect(back.origin + back.pathname).toBe(CLAUDE_CB);
    expect(back.searchParams.get("state")).toBe("claude-state");
    expect(back.searchParams.get("iss")).toBe(BASE);
    const code = back.searchParams.get("code")!;

    const { res, body } = await exchange(client, code, verifier);
    expect(res.status).toBe(200);
    expect(body.token_type).toBe("Bearer");
    expect(body.expires_in).toBe(3600);
    expect(body.access_token).not.toContain("entra-at"); // žádný passthrough Entra tokenu

    // Kód je jednorázový
    expect((await exchange(client, code, verifier)).body.error).toBe("invalid_grant");

    const r = await mcpResult(
      await mcpCall(body.access_token, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "whoami", arguments: {} } }),
    );
    expect(JSON.parse(r.result.content[0].text)).toMatchObject({ email: "sima@evora.cz", zapis: false, jenCteni: true });
  });

  it("špatný PKCE verifier selže", async () => {
    const { client, cbRes } = await fullLogin();
    const code = new URL(cbRes.headers.get("location")!).searchParams.get("code")!;
    expect((await exchange(client, code, createVerifier())).body.error).toBe("invalid_grant");
  });

  it("refresh token rotuje a starý nejde použít znovu", async () => {
    const { client, verifier, cbRes } = await fullLogin();
    const code = new URL(cbRes.headers.get("location")!).searchParams.get("code")!;
    const first = (await exchange(client, code, verifier)).body;
    const r1 = await token.POST(form("/oauth/token", { grant_type: "refresh_token", refresh_token: first.refresh_token, client_id: client.client_id }));
    const second = await r1.json();
    expect(r1.status).toBe(200);
    expect(second.refresh_token).not.toBe(first.refresh_token);
    const r2 = await token.POST(form("/oauth/token", { grant_type: "refresh_token", refresh_token: first.refresh_token, client_id: client.client_id }));
    expect((await r2.json()).error).toBe("invalid_grant");
  });

  it("uživatel mimo allowlist dostane 403", async () => {
    idTokenClaims = { preferred_username: "cizi@evora.cz", oid: "other" };
    const { cbRes } = await fullLogin();
    expect(cbRes.status).toBe(403);
    expect(await cbRes.text()).toContain("cizi@evora.cz");
  });

  it("jiný tenant je odmítnut", async () => {
    idTokenClaims = { tid: "99999999-0000-0000-0000-000000000000", iss: "https://login.microsoftonline.com/99999999-0000-0000-0000-000000000000/v2.0" };
    const { cbRes } = await fullLogin();
    expect(cbRes.status).toBe(403);
  });

  it("MCP bez tokenu vrátí 401 s odkazem na metadata", async () => {
    const res = await mcpCall(undefined, { jsonrpc: "2.0", id: 1, method: "tools/list" });
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toContain(`${BASE}/.well-known/oauth-protected-resource/api/mcp`);
  });

  it("po odvolání uživatele token přestane platit", async () => {
    const { client, verifier, cbRes } = await fullLogin();
    const code = new URL(cbRes.headers.get("location")!).searchParams.get("code")!;
    const { body } = await exchange(client, code, verifier);
    await revokeUser(OID);
    const res = await mcpCall(body.access_token, { jsonrpc: "2.0", id: 1, method: "tools/list" });
    expect(res.status).toBe(401);
    const r = await token.POST(form("/oauth/token", { grant_type: "refresh_token", refresh_token: body.refresh_token, client_id: client.client_id }));
    expect((await r.json()).error).toBe("invalid_grant");
  });
});
