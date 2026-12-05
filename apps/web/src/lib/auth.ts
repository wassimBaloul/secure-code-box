import { createHash, createHmac, timingSafeEqual } from "node:crypto";

export const SESSION_COOKIE = "scb_session";
export const MIN_KEY_LENGTH = 16;

const digest = (value: string) => createHash("sha256").update(value).digest();

export function safeEqual(a: string, b: string): boolean {
  return timingSafeEqual(digest(a), digest(b));
}

/** The cookie never contains the key itself. Changing the key ends all sessions. */
export function sessionToken(apiKey: string): string {
  return createHmac("sha256", apiKey).update("securecodebox-session-v1").digest("base64url");
}

function readCookie(request: Request, name: string): string | undefined {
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

export function isAuthenticated(request: Request, apiKey: string): boolean {
  const bearer = /^Bearer (.+)$/.exec(request.headers.get("authorization") ?? "")?.[1];
  if (bearer) return safeEqual(bearer, apiKey);
  const cookie = readCookie(request, SESSION_COOKIE);
  return cookie !== undefined && safeEqual(cookie, sessionToken(apiKey));
}
