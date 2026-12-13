import { Store, loadConfig } from "@securecodebox/shared";
import { MIN_KEY_LENGTH, isAuthenticated, isSameOrigin } from "./auth";

/** Single-user MVP: every execution belongs to the holder of the access key. */
export const OWNER = "local";
export const MAX_BODY_BYTES = 512 * 1024;

let cached: { store: Store; apiKey: string | undefined; engines: string[] } | undefined;

export function context() {
  if (!cached) {
    const { dbPath, apiKey, engines } = loadConfig();
    cached = { store: new Store(dbPath), apiKey, engines };
  }
  return cached;
}

export function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store", ...headers } });
}

export const error = (status: number, message: string) => json({ error: message }, status);

export function configuredKey(): string | undefined {
  const { apiKey } = context();
  return apiKey && apiKey.length >= MIN_KEY_LENGTH ? apiKey : undefined;
}

/** Returns an error response, or undefined when the request may proceed. */
export function guard(request: Request): Response | undefined {
  const key = configuredKey();
  if (!key) return error(503, "SCB_API_KEY is missing or too short. Run: npm run setup");
  if (!isSameOrigin(request)) return error(403, "Cross-origin request refused");
  if (!isAuthenticated(request, key)) return error(401, "Authentication required");
  return undefined;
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
