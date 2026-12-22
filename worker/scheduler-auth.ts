const SESSION_COOKIE = "ss_session";
const OAUTH_COOKIE = "ss_oauth";
const SESSION_TTL = 14 * 24 * 60 * 60;
const OAUTH_TTL = 10 * 60;

export interface SchedulerUser {
  id: string;
  email: string;
  name: string;
  picture: string | null;
  color: string | null;
}

interface SchedulerSecrets {
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
}

function bytesToBase64Url(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function randomToken(bytes = 32): string {
  const buf = new Uint8Array(bytes);
  crypto.getRandomValues(buf);
  return bytesToBase64Url(buf.buffer);
}

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function pkceChallenge(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return bytesToBase64Url(digest);
}

function readCookie(header: string | null, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(";")) {
    const trimmed = part.trim();
    const eq = trimmed.indexOf("=");
    if (eq === -1) continue;
    if (trimmed.slice(0, eq) === name) return trimmed.slice(eq + 1);
  }
  return null;
}

function cookie(name: string, value: string, request: Request, maxAge: number): string {
  const secure = new URL(request.url).protocol === "https:";
  const parts = [
    `${name}=${value}`,
    "HttpOnly",
    "SameSite=Lax",
    "Path=/",
    `Max-Age=${maxAge}`,
  ];
  if (secure) parts.push("Secure");
  return parts.join("; ");
}

export function schedulerSecrets(env: Env): SchedulerSecrets {
  return env as Env & SchedulerSecrets;
}

export function googleConfigured(env: Env): boolean {
  const secrets = schedulerSecrets(env);
  return Boolean(secrets.GOOGLE_CLIENT_ID && secrets.GOOGLE_CLIENT_SECRET);
}

export function allowedOrigin(url: URL): boolean {
  const host = url.hostname;
  return (
    host === "localhost" ||
    host === "127.0.0.1" ||
    host === "minervasharp.com" ||
    host === "www.minervasharp.com"
  );
}

export function safeNext(value: string | null): string {
  if (!value) return "/pick-a-time";
  if (!value.startsWith("/pick-a-time") && !value.startsWith("/stellar-scheduler")) {
    return "/pick-a-time";
  }
  if (value.includes("://") || value.includes("\\") || value.includes("\n")) {
    return "/pick-a-time";
  }
  return value.replace(/^\/stellar-scheduler/, "/pick-a-time");
}

export async function currentUser(
  request: Request,
  db: D1Database,
): Promise<SchedulerUser | null> {
  const token = readCookie(request.headers.get("cookie"), SESSION_COOKIE);
  if (!token || token.length < 20 || token.length > 200) return null;
  const hash = await sha256Hex(token);
  const now = Math.floor(Date.now() / 1000);
  const row = await db
    .prepare(
      `SELECT u.id, u.email, u.name, u.picture, u.color
       FROM ss_sessions s
       JOIN ss_users u ON u.id = s.user_id
       WHERE s.token_hash = ? AND s.expires_at > ?`,
    )
    .bind(hash, now)
    .first<SchedulerUser>();
  return row ?? null;
}

export async function startGoogleLogin(
  request: Request,
  env: Env,
  url: URL,
): Promise<Response> {
  const secrets = schedulerSecrets(env);
  if (!secrets.GOOGLE_CLIENT_ID || !secrets.GOOGLE_CLIENT_SECRET) {
    return Response.redirect(new URL("/pick-a-time?auth=unconfigured", url).href, 302);
  }
  if (!allowedOrigin(url)) {
    return new Response("Invalid origin", { status: 400 });
  }

  const state = randomToken(24);
  const verifier = randomToken(48);
  const next = safeNext(url.searchParams.get("next"));
  const challenge = await pkceChallenge(verifier);
  const redirectUri = `${url.origin}/api/pick-a-time/auth/callback`;
  const params = new URLSearchParams({
    client_id: secrets.GOOGLE_CLIENT_ID,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: "openid email profile",
    state,
    code_challenge: challenge,
    code_challenge_method: "S256",
    access_type: "online",
    prompt: "select_account",
  });

  const headers = new Headers({
    location: `https://accounts.google.com/o/oauth2/v2/auth?${params}`,
  });
  const packedBytes = new TextEncoder().encode(JSON.stringify({ state, verifier, next }));
  const packedCopy = new Uint8Array(packedBytes.byteLength);
  packedCopy.set(packedBytes);
  const packed = bytesToBase64Url(packedCopy.buffer);
  headers.append("set-cookie", cookie(OAUTH_COOKIE, packed, request, OAUTH_TTL));
  return new Response(null, { status: 302, headers });
}

export async function finishGoogleLogin(
  request: Request,
  env: Env,
  url: URL,
): Promise<Response> {
  const secrets = schedulerSecrets(env);
  const fail = (reason: string) =>
    Response.redirect(new URL(`/pick-a-time?auth=${reason}`, url).href, 302);

  if (!secrets.GOOGLE_CLIENT_ID || !secrets.GOOGLE_CLIENT_SECRET) return fail("unconfigured");
  if (!allowedOrigin(url)) return fail("origin");

  const code = url.searchParams.get("code") ?? "";
  const state = url.searchParams.get("state") ?? "";
  const packed = readCookie(request.headers.get("cookie"), OAUTH_COOKIE) ?? "";
  let expectedState = "";
  let verifier = "";
  let nextStored = "/pick-a-time";
  try {
    const padded = packed.replace(/-/g, "+").replace(/_/g, "/");
    const pad = padded.length % 4 === 0 ? "" : "=".repeat(4 - (padded.length % 4));
    const json = JSON.parse(atob(padded + pad)) as {
      state?: unknown;
      verifier?: unknown;
      next?: unknown;
    };
    expectedState = typeof json.state === "string" ? json.state : "";
    verifier = typeof json.verifier === "string" ? json.verifier : "";
    nextStored = typeof json.next === "string" ? json.next : "/pick-a-time";
  } catch {
    return fail("state");
  }
  if (!code || !state || !expectedState || !verifier || state !== expectedState) {
    return fail("state");
  }

  const redirectUri = `${url.origin}/api/pick-a-time/auth/callback`;
  let tokenJson: { access_token?: string };
  try {
    const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        code,
        client_id: secrets.GOOGLE_CLIENT_ID,
        client_secret: secrets.GOOGLE_CLIENT_SECRET,
        redirect_uri: redirectUri,
        grant_type: "authorization_code",
        code_verifier: verifier,
      }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!tokenRes.ok) return fail("token");
    tokenJson = (await tokenRes.json()) as { access_token?: string };
  } catch {
    return fail("token");
  }
  if (!tokenJson.access_token) return fail("token");

  let profile: { sub?: string; email?: string; name?: string; picture?: string; email_verified?: boolean };
  try {
    const profileRes = await fetch("https://openidconnect.googleapis.com/v1/userinfo", {
      headers: { authorization: `Bearer ${tokenJson.access_token}` },
      signal: AbortSignal.timeout(10_000),
    });
    if (!profileRes.ok) return fail("profile");
    profile = (await profileRes.json()) as typeof profile;
  } catch {
    return fail("profile");
  }

  const id = typeof profile.sub === "string" ? profile.sub : "";
  const email = typeof profile.email === "string" ? profile.email : "";
  const name = typeof profile.name === "string" && profile.name.trim() ? profile.name.trim() : email;
  const picture = typeof profile.picture === "string" ? profile.picture : null;
  if (!id || !email) return fail("profile");

  await env.DB.prepare(
    `INSERT INTO ss_users (id, email, name, picture, picture_custom)
     VALUES (?, ?, ?, ?, 0)
     ON CONFLICT(id) DO UPDATE SET
       email = excluded.email,
       name = excluded.name,
       picture = CASE WHEN ss_users.picture_custom = 1 THEN ss_users.picture ELSE excluded.picture END`,
  )
    .bind(id, email, name.slice(0, 120), picture)
    .run();

  const token = randomToken(32);
  const hash = await sha256Hex(token);
  const exp = Math.floor(Date.now() / 1000) + SESSION_TTL;
  await env.DB.prepare("DELETE FROM ss_sessions WHERE expires_at <= ?")
    .bind(Math.floor(Date.now() / 1000))
    .run();
  await env.DB.prepare(
    "INSERT INTO ss_sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)",
  )
    .bind(hash, id, exp)
    .run();

  const next = safeNext(nextStored);
  const headers = new Headers({ location: new URL(next, url).href });
  headers.append("set-cookie", cookie(SESSION_COOKIE, token, request, SESSION_TTL));
  headers.append("set-cookie", cookie(OAUTH_COOKIE, "", request, 0));
  return new Response(null, { status: 302, headers });
}

export async function startLocalLogin(
  request: Request,
  env: Env,
  url: URL,
): Promise<Response> {
  if (url.hostname !== "localhost" && url.hostname !== "127.0.0.1") {
    return new Response("Not found", { status: 404 });
  }
  const id = "local-dev";
  await env.DB.prepare(
    `INSERT INTO ss_users (id, email, name, picture)
     VALUES (?, ?, ?, NULL)
     ON CONFLICT(id) DO UPDATE SET name = excluded.name`,
  )
    .bind(id, "local@localhost", "Local Dev")
    .run();

  const token = randomToken(32);
  const hash = await sha256Hex(token);
  const exp = Math.floor(Date.now() / 1000) + SESSION_TTL;
  await env.DB.prepare(
    "INSERT INTO ss_sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)",
  )
    .bind(hash, id, exp)
    .run();

  const next = safeNext(url.searchParams.get("next"));
  const headers = new Headers({ location: new URL(next, url).href });
  headers.append("set-cookie", cookie(SESSION_COOKIE, token, request, SESSION_TTL));
  return new Response(null, { status: 302, headers });
}

export async function logout(request: Request, db: D1Database): Promise<Response> {
  const token = readCookie(request.headers.get("cookie"), SESSION_COOKIE);
  if (token) {
    const hash = await sha256Hex(token);
    await db.prepare("DELETE FROM ss_sessions WHERE token_hash = ?").bind(hash).run();
  }
  return new Response(JSON.stringify({ ok: true }), {
    status: 200,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "set-cookie": cookie(SESSION_COOKIE, "", request, 0),
    },
  });
}
