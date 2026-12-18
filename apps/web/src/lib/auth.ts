import { createHash, createHmac, randomBytes, scrypt as scryptCallback, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";

const scrypt = promisify(scryptCallback) as (password: string, salt: Buffer, keylen: number) => Promise<Buffer>;

export const SESSION_COOKIE = "scb_session";
export const SESSION_SECONDS = 8 * 3600;

const digest = (value: string) => createHash("sha256").update(value).digest();

export function safeEqual(a: string, b: string): boolean {
  return timingSafeEqual(digest(a), digest(b));
}

// ---- passwords: scrypt with a random salt, stored as "scrypt$<salt>$<hash>" ----

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const hash = await scrypt(password, salt, 32);
  return `scrypt$${salt.toString("base64url")}$${hash.toString("base64url")}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [scheme, salt, hash] = stored.split("$");
  if (scheme !== "scrypt" || !salt || !hash) return false;
  const expected = Buffer.from(hash, "base64url");
  const actual = await scrypt(password, Buffer.from(salt, "base64url"), expected.length);
  return timingSafeEqual(actual, expected);
}

// ---- sessions: "<user>.<expiry>.<hmac>"; the signature covers user and expiry ----

const sign = (secret: string, payload: string) =>
  createHmac("sha256", secret).update(`securecodebox-session-v2:${payload}`).digest("base64url");

export function createSession(secret: string, username: string, now = Date.now()): string {
  const payload = `${Buffer.from(username).toString("base64url")}.${Math.floor(now / 1000) + SESSION_SECONDS}`;
  return `${payload}.${sign(secret, payload)}`;
}

/** Returns the user name when the token is genuine and not expired. */
export function readSession(secret: string, token: string | undefined, now = Date.now()): string | undefined {
  if (!token) return undefined;
  const [user, expiry, signature] = token.split(".");
  if (!user || !expiry || !signature) return undefined;
  if (!safeEqual(signature, sign(secret, `${user}.${expiry}`))) return undefined;
  if (Number(expiry) * 1000 < now) return undefined;
  return Buffer.from(user, "base64url").toString("utf8");
}

export function readCookie(request: Request, name: string): string | undefined {
  for (const part of (request.headers.get("cookie") ?? "").split(";")) {
    const [key, ...value] = part.trim().split("=");
    if (key === name) return value.join("=");
  }
  return undefined;
}

/** Rejects requests sent by a page of another origin. */
export function isSameOrigin(request: Request): boolean {
  const origin = request.headers.get("origin");
  if (!origin) return true; // non-browser clients send no Origin header
  try {
    return new URL(origin).host === request.headers.get("host");
  } catch {
    return false;
  }
}
