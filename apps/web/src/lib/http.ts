import { Store, loadConfig } from "@securecodebox/shared";
import { SESSION_COOKIE, hashPassword, isSameOrigin, readCookie, readSession } from "./auth";

export const MAX_BODY_BYTES = 512 * 1024;

let cached: { store: Store; secret: string; engines: string[] } | undefined;
let seeding: Promise<void> | undefined;

export function context() {
  if (!cached) {
    const { dbPath, engines } = loadConfig();
    const store = new Store(dbPath);
    cached = { store, secret: store.sessionSecret(), engines };
  }
  return cached;
}

/** Creates the first account (admin by default) when the database has no user yet. */
export function ensureAdmin(): Promise<void> {
  seeding ??= (async () => {
    const { store } = context();
    if (store.countUsers() > 0) return;
    const { adminUser, adminPassword } = loadConfig();
    store.createUser(adminUser, await hashPassword(adminPassword), "admin");
    store.adoptLegacyExecutions(adminUser);
  })();
  return seeding;
}

export function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store", ...headers } });
}

export const error = (status: number, message: string) => json({ error: message }, status);

/** Returns the signed-in user, or an error response when the request may not proceed. */
export function authorize(request: Request): { user: string } | { response: Response } {
  if (!isSameOrigin(request)) return { response: error(403, "Cross-origin request refused") };
  const { store, secret } = context();
  const user = readSession(secret, readCookie(request, SESSION_COOKIE));
  if (!user || !store.getUser(user)) return { response: error(401, "Authentication required") };
  return { user };
}

/** Reads a JSON body while never buffering more than MAX_BODY_BYTES. */
export async function readJson(request: Request): Promise<{ data: unknown } | { response: Response }> {
  if (!request.headers.get("content-type")?.startsWith("application/json")) {
    return { response: error(415, "Content-Type must be application/json") };
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = request.body?.getReader();
  while (reader) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > MAX_BODY_BYTES) {
      await reader.cancel();
      return { response: error(413, "Request body too large") };
    }
    chunks.push(value);
  }
  try {
    return { data: JSON.parse(Buffer.concat(chunks).toString("utf8")) };
  } catch {
    return { response: error(400, "Invalid JSON") };
  }
}
