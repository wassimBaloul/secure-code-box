import assert from "node:assert/strict";
import { test } from "node:test";
import { MAX_PENDING, cancel, detail, login, results, submit } from "../src/lib/handlers";

const KEY = "test-key-0123456789abcdef";
process.env.SCB_API_KEY = KEY;
process.env.SCB_DB_PATH = ":memory:";

const request = (body?: unknown, headers: Record<string, string> = {}) =>
  new Request("http://localhost:3000/api", {
    method: body === undefined ? "GET" : "POST",
    headers: {
      host: "localhost:3000",
      authorization: `Bearer ${KEY}`,
      "content-type": "application/json",
      ...headers,
    },
    body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
  });
const valid = { language: "python", engine: "mock", sourceCode: "print(1)" };

test("authentication and origin are enforced", async () => {
  assert.equal((await submit(request(valid, { authorization: "" }))).status, 401);
  assert.equal((await submit(request(valid, { authorization: "Bearer wrong" }))).status, 401);
  assert.equal((await submit(request(valid, { origin: "http://evil.example" }))).status, 403);
});

test("login sets a cookie that authenticates and does not contain the key", async () => {
  assert.equal((await login(request({ key: "nope" }))).status, 401);
  const response = await login(request({ key: KEY }));
  const cookie = response.headers.get("set-cookie")!;
  assert.match(cookie, /HttpOnly; SameSite=Strict/);
  assert.equal(cookie.includes(KEY), false);
  const ok = await submit(request(valid, { authorization: "", cookie: cookie.split(";")[0]! }));
  assert.equal(ok.status, 202);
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
