import assert from "node:assert/strict";
import { test } from "node:test";
import { createSession, hashPassword, readSession, verifyPassword } from "../src/lib/auth";
import { context } from "../src/lib/http";
import { MAX_PENDING, cancel, detail, list, login, meta, results, submit } from "../src/lib/handlers";

process.env.SCB_DB_PATH = ":memory:";
process.env.SCB_ADMIN_USER = "admin";
process.env.SCB_ADMIN_PASSWORD = "password123";

// Every test starts from a real login: the cookie comes from the login handler.
let cookie = "";
const ready = (async () => {
  const response = await login(
    new Request("http://localhost:3000/api/session", {
      method: "POST",
      headers: { host: "localhost:3000", "content-type": "application/json" },
      body: JSON.stringify({ username: "admin", password: "password123" }),
    }),
  );
  cookie = response.headers.get("set-cookie")!.split(";")[0]!;
})();

const request = (body?: unknown, headers: Record<string, string> = {}) =>
  new Request("http://localhost:3000/api", {
    method: body === undefined ? "GET" : "POST",
    headers: {
      host: "localhost:3000",
      cookie,
      "content-type": "application/json",
      ...headers,
    },
    body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
  });
const valid = { language: "python", engine: "mock", sourceCode: "print(1)" };

test("authentication and origin are enforced", async () => {
  await ready;
  assert.equal((await submit(request(valid, { cookie: "" }))).status, 401);
  assert.equal((await submit(request(valid, { cookie: "scb_session=forged.1.abc" }))).status, 401);
  assert.equal((await submit(request(valid, { origin: "http://evil.example" }))).status, 403);
  assert.equal(meta(request()).status, 200);
  assert.equal(meta(request(undefined, { cookie: "" })).status, 401);
});

test("login needs the right username and password", async () => {
  await ready;
  const attempt = (body: unknown) =>
    login(new Request("http://localhost:3000/api/session", {
      method: "POST",
      headers: { host: "localhost:3000", "content-type": "application/json" },
      body: JSON.stringify(body),
    }));
  assert.equal((await attempt({ username: "admin", password: "wrong" })).status, 401);
  assert.equal((await attempt({ username: "nobody", password: "password123" })).status, 401);
  assert.equal((await attempt({ username: "admin" })).status, 400);
  const ok = await attempt({ username: "admin", password: "password123" });
  assert.equal(ok.status, 200);
  const header = ok.headers.get("set-cookie")!;
  assert.match(header, /HttpOnly; SameSite=Strict/);
  assert.equal(header.includes("password123"), false);
});

test("passwords are stored hashed and sessions are signed and expire", async () => {
  await ready;
  const stored = context().store.getUser("admin")!.passwordHash;
  assert.match(stored, /^scrypt\$/);
  assert.equal(stored.includes("password123"), false);
  assert.equal(await verifyPassword("password123", stored), true);
  assert.equal(await verifyPassword("password124", stored), false);
  assert.notEqual(await hashPassword("x"), await hashPassword("x")); // random salt
  const secret = context().secret;
  const token = createSession(secret, "admin", 1_000_000);
  assert.equal(readSession(secret, token, 1_000_000), "admin");
  assert.equal(readSession(secret, token, 1_000_000 + 9 * 3600 * 1000), undefined); // expired
  assert.equal(readSession("another-secret", token, 1_000_000), undefined);
  assert.equal(readSession(secret, token.replace(/^[^.]+/, "bm9ib2R5"), 1_000_000), undefined); // user swapped
});

test("each user only sees their own executions", async () => {
  await ready;
  context().store.createUser("alice", await hashPassword("alice-password"), "user");
  const job = await (await submit(request(valid))).json();
  const alice = request(undefined, { cookie: `scb_session=${createSession(context().secret, "alice")}` });
  assert.equal(detail(alice, job.id).status, 404);
  assert.deepEqual((await list(alice).json()).executions, []);
});

test("invalid, oversized and non-JSON bodies are refused", async () => {
  assert.equal((await submit(request({ ...valid, timeoutMs: 1e9 }))).status, 400);
  assert.equal((await submit(request("{"))).status, 400);
  assert.equal((await submit(request("x".repeat(600 * 1024)))).status, 413);
  assert.equal((await submit(request(valid, { "content-type": "text/plain" }))).status, 415);
});

test("life cycle of a queued execution", async () => {
  const { id } = await (await submit(request(valid))).json();
  assert.equal((await detail(request(), id).json()).status, "queued");
  assert.equal(results(request(), id).status, 409);
  assert.equal(cancel(request({}), id).status, 202);
  assert.equal(cancel(request({}), id).status, 409);
  assert.equal(detail(request(), "unknown").status, 404);
});

test("the number of pending executions is limited", async () => {
  let last = 202;
  for (let i = 0; i <= MAX_PENDING && last === 202; i++) last = (await submit(request(valid))).status;
  assert.equal(last, 429);
});
