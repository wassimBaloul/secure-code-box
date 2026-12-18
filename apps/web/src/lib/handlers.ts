import { getProfile, listProfiles, submissionSchema, type Execution } from "@securecodebox/shared";
import {
  SESSION_COOKIE,
  SESSION_SECONDS,
  createSession,
  hashPassword,
  isSameOrigin,
  verifyPassword,
} from "./auth";
import { authorize, context, ensureAdmin, error, json, readJson } from "./http";

export const MAX_PENDING = 20;
const MAX_LOGIN_FAILURES = 10;
const LOGIN_WINDOW_MS = 60_000;
let failures: number[] = [];

const summary = ({ sourceCode: _source, ownerId: _owner, ...rest }: Execution) => rest;

// A hash checked when the user does not exist, so that both cases take about the same time.
const DUMMY_HASH = hashPassword("not-a-real-password");

export async function login(request: Request): Promise<Response> {
  if (!isSameOrigin(request)) return error(403, "Cross-origin request refused");
  await ensureAdmin();
  const now = Date.now();
  failures = failures.filter((t) => now - t < LOGIN_WINDOW_MS);
  if (failures.length >= MAX_LOGIN_FAILURES) return error(429, "Too many attempts, retry later");
  const body = await readJson(request);
  if ("response" in body) return body.response;
  const { username, password } = (body.data ?? {}) as { username?: unknown; password?: unknown };
  if (typeof username !== "string" || typeof password !== "string" || username.length > 100 || password.length > 200) {
    return error(400, "Username and password are required");
  }
  const { store, secret } = context();
  const user = store.getUser(username);
  const valid = await verifyPassword(password, user?.passwordHash ?? (await DUMMY_HASH));
  if (!user || !valid) {
    failures.push(now);
    return error(401, "Invalid username or password");
  }
  // No Secure flag: the MVP is served over HTTP on 127.0.0.1 only.
  return json({ ok: true, user: user.username }, 200, {
    "Set-Cookie": `${SESSION_COOKIE}=${createSession(secret, user.username)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${SESSION_SECONDS}`,
  });
}

export function logout(request: Request): Response {
  if (!isSameOrigin(request)) return error(403, "Cross-origin request refused");
  return json({ ok: true }, 200, {
    "Set-Cookie": `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0`,
  });
}

export function meta(request: Request): Response {
  const auth = authorize(request);
  if ("response" in auth) return auth.response;
  return json({ user: auth.user, profiles: listProfiles(), engines: context().engines });
}

export async function submit(request: Request): Promise<Response> {
  const auth = authorize(request);
  if ("response" in auth) return auth.response;
  const body = await readJson(request);
  if ("response" in body) return body.response;
  const parsed = submissionSchema.safeParse(body.data);
  if (!parsed.success) {
    return json(
      {
        error: "Invalid submission",
        issues: parsed.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
      },
      400,
    );
  }
  const { store, engines } = context();
  if (!engines.includes(parsed.data.engine)) return error(400, "This engine is not enabled");
  if (store.countPending(auth.user) >= MAX_PENDING) return error(429, "Too many pending executions");
  const job = store.enqueue(auth.user, parsed.data);
  return json(summary(job), 202);
}

export function list(request: Request): Response {
  const auth = authorize(request);
  if ("response" in auth) return auth.response;
  return json({ executions: context().store.list(auth.user).map(summary) });
}

function withExecution(
  request: Request,
  id: string,
  handle: (job: Execution, user: string) => Response,
): Response {
  const auth = authorize(request);
  if ("response" in auth) return auth.response;
  const job = context().store.get(id, auth.user);
  return job ? handle(job, auth.user) : error(404, "Execution not found");
}

export const detail = (request: Request, id: string) =>
  withExecution(request, id, ({ ownerId: _owner, ...job }) => json(job));

export const results = (request: Request, id: string) =>
  withExecution(request, id, (_job, user) => {
    const result = context().store.getResult(id, user);
    return result ? json(result) : error(409, "No result available yet");
  });

export const metrics = (request: Request, id: string) =>
  withExecution(request, id, (job, user) => {
    const result = context().store.getResult(id, user);
    if (!result) return error(409, "No metrics available yet");
    const { durationMs, startupMs, cpuMs, peakMemoryKb } = result;
    return json({
      durationMs,
      startupMs,
      cpuMs,
      peakMemoryKb,
      queueMs: job.startedAt === null ? null : job.startedAt - job.createdAt,
      limits: getProfile(job.profile) ?? null,
    });
  });

export const cancel = (request: Request, id: string) =>
  withExecution(request, id, (_job, user) =>
    context().store.requestCancel(id, user)
      ? json({ ok: true }, 202)
      : error(409, "This execution is already finished"),
  );

export function securityEvents(request: Request): Response {
  const auth = authorize(request);
  if ("response" in auth) return auth.response;
  return json({ events: context().store.listSecurityEvents(auth.user) });
}
