// End-to-end through the real Express app over HTTP, with Redis faked and the
// runtime cache pre-filled so MongoDB is never touched.
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import redisClient from "../src/config/redis.js";
import { __setRuntimeCacheClientForTests } from "../src/services/runtimeCache.service.js";
import { FakeRedis, patchRedisClient } from "./helpers/fakeRedis.js";

const fake = new FakeRedis();
patchRedisClient(redisClient, fake);
__setRuntimeCacheClientForTests(fake);
console.log = () => {};
console.warn = () => {};

const { default: app, parseCorsOrigins } = await import("../src/app.js");
const { default: chaosResolutionMiddleware } = await import("../src/middlewares/chaosRuleResolution.middleware.js");

const envelope = (data) => JSON.stringify({ version: 0, data });
const endpoint = (id, method, path, extra = {}) => ({
  _id: id, projectId: "p1", method, path, statusCode: 200, isActive: true,
  responseHeaders: {}, responseBodyTemplate: { endpoint: id }, ...extra,
});
const endpoints = [
  endpoint("e-param", "GET", "/users/:id", {
    responseBodyTemplate: { id: "{{params.id}}", n: "{{faker.number.int}}", q: "{{query.q}}", tag: "u-{{params.id}}" },
  }),
  endpoint("e-me", "GET", "/users/me"),
  endpoint("e-options", "OPTIONS", "/opts", { statusCode: 200 }),
  endpoint("e-reset", "GET", "/reset"),
  endpoint("e-headers", "GET", "/hdr", { responseHeaders: { "X-Mock": "1" } }),
];

fake.values.set("project:key:pk_active", envelope({ projectId: "p1", isActive: true, updatedAt: null }));
fake.values.set("project:key:pk_off", envelope({ projectId: "p2", isActive: false, updatedAt: null }));
fake.values.set("project:endpoints:p1", envelope(endpoints));
fake.values.set("chaos:rules:project:p1", envelope([]));
for (const { _id } of endpoints) fake.values.set(`chaos:rules:project:p1:endpoint:${_id}`, envelope([]));
fake.values.set("chaos:rules:project:p1:endpoint:e-reset", envelope([
  { _id: "r1", ruleType: "network", probability: 1, isEnabled: true, config: { type: "reset" } },
]));

let server;
let base;
before(async () => {
  server = app.listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => {
  server.closeAllConnections();
  server.close();
});

const logs = () => fake.published.map(({ message }) => JSON.parse(message));
const waitForLogs = async (count) => {
  for (let i = 0; i < 100 && fake.published.length < count; i++) await new Promise((r) => setTimeout(r, 10));
  return logs();
};
const resetLogs = () => { fake.published.length = 0; fake.streams.clear(); };

test("static segments win over params and single tokens keep their type", async () => {
  const me = await fetch(`${base}/pk_active/users/me`);
  assert.deepEqual(await me.json(), { endpoint: "e-me" });

  const user = await (await fetch(`${base}/pk_active/users/42?q=hi`)).json();
  assert.equal(user.id, "42");
  assert.equal(typeof user.n, "number");
  assert.equal(user.q, "hi");
  assert.equal(user.tag, "u-42");
});

test("endpoint responseHeaders are applied to the mock response", async () => {
  const res = await fetch(`${base}/pk_active/hdr`);
  assert.equal(res.headers.get("x-mock"), "1");
});

test("network reset destroys the socket, skips the mock handler and is still logged", async () => {
  resetLogs();
  await assert.rejects(fetch(`${base}/pk_active/reset`));
  const [log] = await waitForLogs(1);
  assert.equal(log.endpointId, "e-reset");
  assert.equal(log.aborted, true);
  assert.equal(log.statusCode, 0);
  assert.deepEqual(log.chaosRules, ["network"]);
  assert.equal(fake.streams.get("fluxmock:request-logs").length, 1);
});

test("the chaos middleware does not call next() after a socket-destroying rule", async () => {
  let destroyed = false;
  const req = { projectId: "p1", endpoint: { _id: "e-reset" }, socket: { destroy() { destroyed = true; this.destroyed = true; } } };
  const res = { headersSent: false };
  await chaosResolutionMiddleware(req, res, () => assert.fail("mock handler must not run"));
  assert.equal(destroyed, true);
});

test("plain OPTIONS reaches an OPTIONS endpoint; browser preflights get 204 from cors", async () => {
  resetLogs();
  const plain = await fetch(`${base}/pk_active/opts`, { method: "OPTIONS" });
  assert.equal(plain.status, 200);
  assert.deepEqual(await plain.json(), { endpoint: "e-options" });

  const preflight = await fetch(`${base}/pk_active/users/1`, {
    method: "OPTIONS",
    headers: { Origin: "http://example.test", "Access-Control-Request-Method": "GET" },
  });
  assert.equal(preflight.status, 204);
  const logged = await waitForLogs(1);
  assert.equal(logged.length, 1, "only the plain OPTIONS request is logged");
});

test("403 for an inactive project is logged with its projectId", async () => {
  resetLogs();
  const res = await fetch(`${base}/pk_off/anything`);
  assert.equal(res.status, 403);
  assert.deepEqual(await res.json(), { success: false, message: "Project is inactive" });
  const [log] = await waitForLogs(1);
  assert.equal(log.projectId, "p2");
  assert.equal(log.statusCode, 403);
  assert.equal(log.endpointId, null);
});

test("body-parser failures come back as JSON 400/413", async () => {
  const bad = await fetch(`${base}/pk_active/users/1`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: "{\"a\":",
  });
  assert.equal(bad.status, 400);
  assert.deepEqual(await bad.json(), { success: false, message: "Malformed request body" });

  const big = await fetch(`${base}/pk_active/users/1`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ x: "y".repeat(70 * 1024) }),
  });
  assert.equal(big.status, 413);
  assert.deepEqual(await big.json(), { success: false, message: "Request body too large" });
});

test("CORS_ORIGIN accepts a comma-separated list and '*'", () => {
  assert.equal(parseCorsOrigins("http://a.test"), "http://a.test");
  assert.deepEqual(parseCorsOrigins("http://a.test, http://b.test ,"), ["http://a.test", "http://b.test"]);
  assert.equal(parseCorsOrigins("http://a.test,*"), true);
});
