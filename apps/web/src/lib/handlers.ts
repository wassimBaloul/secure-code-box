import { getProfile, listProfiles, submissionSchema, type Execution } from "@securecodebox/shared";
import { SESSION_COOKIE, safeEqual, sessionToken, isSameOrigin } from "./auth";
import { OWNER, configuredKey, context, error, guard, json, readJson } from "./http";

export const MAX_PENDING = 20;
const MAX_LOGIN_FAILURES = 10;
const LOGIN_WINDOW_MS = 60_000;
let failures: number[] = [];

const summary = ({ sourceCode: _source, ownerId: _owner, ...rest }: Execution) => rest;

export async function login(request: Request): Promise<Response> {
  const key = configuredKey();
  if (!key) return error(503, "SCB_API_KEY is missing or too short. Run: npm run setup");
  if (!isSameOrigin(request)) return error(403, "Cross-origin request refused");
  const now = Date.now();
  failures = failures.filter((t) => now - t < LOGIN_WINDOW_MS);
  if (failures.length >= MAX_LOGIN_FAILURES) return error(429, "Too many attempts, retry later");
  const body = await readJson(request);
  if ("response" in body) return body.response;
  const given = (body.data as { key?: unknown } | null)?.key;
  if (typeof given !== "string" || !safeEqual(given, key)) {
    failures.push(now);
    return error(401, "Invalid access key");
  }
  // No Secure flag: the MVP is served over HTTP on 127.0.0.1 only.
  return json({ ok: true }, 200, {
    "Set-Cookie": `${SESSION_COOKIE}=${sessionToken(key)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=28800`,
  });
}

export function logout(request: Request): Response {
  if (!isSameOrigin(request)) return error(403, "Cross-origin request refused");
  return json({ ok: true }, 200, {
    "Set-Cookie": `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0`,
  });
}

export function meta(request: Request): Response {
  return guard(request) ?? json({ profiles: listProfiles(), engines: context().engines });
}

export async function submit(request: Request): Promise<Response> {
  const denied = guard(request);
  if (denied) return denied;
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
  if (store.countPending(OWNER) >= MAX_PENDING) return error(429, "Too many pending executions");
  const job = store.enqueue(OWNER, parsed.data);
  return json(summary(job), 202);
}

export function list(request: Request): Response {
  return guard(request) ?? json({ executions: context().store.list(OWNER).map(summary) });
}

function withExecution(request: Request, id: string, handle: (job: Execution) => Response): Response {
  const denied = guard(request);
  if (denied) return denied;
  const job = context().store.get(id, OWNER);
  return job ? handle(job) : error(404, "Execution not found");
}

export const detail = (request: Request, id: string) =>
  withExecution(request, id, ({ ownerId: _owner, ...job }) => json(job));

export const results = (request: Request, id: string) =>
  withExecution(request, id, () => {
    const result = context().store.getResult(id, OWNER);
    return result ? json(result) : error(409, "No result available yet");
  });

export const metrics = (request: Request, id: string) =>
  withExecution(request, id, (job) => {
    const result = context().store.getResult(id, OWNER);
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
  withExecution(request, id, () =>
    context().store.requestCancel(id, OWNER)
      ? json({ ok: true }, 202)
      : error(409, "This execution is already finished"),
  );

export function securityEvents(request: Request): Response {
  return guard(request) ?? json({ events: context().store.listSecurityEvents(OWNER) });
}
