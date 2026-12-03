/**
 * Konfigurace z env proměnných. Čte se líně (při prvním použití), aby build
 * na Vercelu nepadal na chybějících proměnných a testy mohly env měnit.
 */

/** Entra slouží jen k ověření identity – do Microsoft Graphu konektor nesahá. */
const DEFAULT_ENTRA_SCOPES = ["openid", "profile", "email", "offline_access", "User.Read"];

const DEFAULT_REDIRECT_URIS = [
  "https://claude.ai/api/mcp/auth_callback",
  "https://claude.com/api/mcp/auth_callback",
];

function list(value: string | undefined): string[] {
  return (value ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

function required(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`Chybí env proměnná ${name}`);
  return v;
}

export const config = {
  get tenantId() {
    return required("ENTRA_TENANT_ID");
  },
  get clientId() {
    return required("ENTRA_CLIENT_ID");
  },
  get clientSecret() {
    return required("ENTRA_CLIENT_SECRET");
  },
  /** Veřejná adresa serveru bez koncového lomítka, např. https://mcp.evora.cz */
  get baseUrl() {
    return required("PUBLIC_BASE_URL").replace(/\/+$/, "");
  },
  /** Identifikátor chráněného zdroje (RFC 8707/9728) = URL MCP endpointu. */
  get resourceUrl() {
    return `${this.baseUrl}/api/mcp`;
  },
  get jwtSigningKey() {
    const k = required("JWT_SIGNING_KEY");
    if (Buffer.byteLength(k) < 32) throw new Error("JWT_SIGNING_KEY musí mít aspoň 32 bajtů");
    return new TextEncoder().encode(k);
  },
  get tokenEncKey() {
    const k = Buffer.from(required("TOKEN_ENC_KEY"), "base64");
    if (k.length !== 32) throw new Error("TOKEN_ENC_KEY musí být 32 bajtů v base64");
    return k;
  },
  get allowedUsers() {
    return list(process.env.ALLOWED_USERS).map((u) => u.toLowerCase());
  },
  /** Uživatelé, kteří smí zapisovat do složek na serveru (podmnožina ALLOWED_USERS). Ostatní jen čtou. */
  get writeUsers() {
    return list(process.env.WRITE_USERS).map((u) => u.toLowerCase());
  },
  get allowedRedirectUris() {
    const fromEnv = list(process.env.ALLOWED_REDIRECT_URIS);
    return fromEnv.length ? fromEnv : DEFAULT_REDIRECT_URIS;
  },
  /** Povolit loopback redirecty (http://localhost:*, 127.0.0.1) pro Claude Code a MCP Inspector. */
  get allowLoopbackRedirects() {
    return (process.env.ALLOW_LOOPBACK_REDIRECTS ?? "true") !== "false";
  },
  get entraScopes() {
    return DEFAULT_ENTRA_SCOPES;
  },
};

/** Životnosti (v sekundách). */
export const TTL = {
  accessToken: 60 * 60, // 1 h
  refreshToken: 30 * 24 * 60 * 60, // 30 dní
  authCode: 5 * 60, // 5 min
  pendingAuthorize: 10 * 60, // 10 min na přihlášení v Entra
  dcrClient: 365 * 24 * 60 * 60,
  cimdCache: 60 * 60,
};

/** Scope, který vydáváme Claudovi (vlastní, nesouvisí s Entra scopy). */
export const MCP_SCOPE = "mcp";
