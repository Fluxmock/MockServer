import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createSelfRateLimit } from "../src/middlewares/selfRateLimit.middleware.js";

function response() {
  const res = new EventEmitter();
  res.headers = {};
  res.setHeader = (name, value) => { res.headers[name] = value; };
  res.status = (code) => { res.statusCode = code; return res; };
  res.json = (body) => { res.body = body; res.emit("finish"); return res; };
  return res;
}

test("limits requests per client and returns the Redis retry interval", async () => {
  let count = 0;
  const middleware = createSelfRateLimit({
    redis: { eval: async () => [++count, 45] }, maxRequests: 2,
  });
  const req = { ip: "192.0.2.1" };
  for (let i = 0; i < 2; i++) {
    const res = response();
    let admitted = false;
    await middleware(req, res, () => { admitted = true; });
    assert.equal(admitted, true);
    res.emit("finish");
  }
  const rejected = response();
  await middleware(req, rejected, () => assert.fail("request should be rejected"));
  assert.equal(rejected.statusCode, 429);
  assert.equal(rejected.headers["Retry-After"], "45");
});

test("reserves concurrency before the asynchronous rate check and releases on disconnect", async () => {
  let resolveCheck;
  const middleware = createSelfRateLimit({
    redis: { eval: () => new Promise((resolve) => { resolveCheck = resolve; }) },
    maxInFlight: 1,
  });
  const first = response();
  const pending = middleware({ ip: "192.0.2.1" }, first, () => {});
  const second = response();
  await middleware({ ip: "192.0.2.2" }, second, () => assert.fail("request should be rejected"));
  assert.equal(second.statusCode, 429);
  resolveCheck([1, 59]);
  await pending;
  first.emit("close");
  const third = response();
  const admitted = middleware({ ip: "192.0.2.3" }, third, () => {});
  resolveCheck([1, 59]);
  await admitted;
  third.emit("finish");
});

test("fails closed when Redis is unavailable", async () => {
  const middleware = createSelfRateLimit({ redis: { eval: async () => { throw new Error("offline"); } } });
  const res = response();
  const originalError = console.error;
  console.error = () => {};
  try {
    await middleware({ ip: "192.0.2.1" }, res, () => assert.fail("request should be rejected"));
  } finally {
    console.error = originalError;
  }
  assert.equal(res.statusCode, 503);
  assert.equal(res.headers["Retry-After"], "1");
});

test("chaos delays give back the in-flight slot so slow chaos cannot starve other tenants", async () => {
  const { applyDelayRule } = await import("../src/modules/chaosEngine/rules/delay/delay.rule.js");
  const middleware = createSelfRateLimit({ redis: { eval: async () => [1, 59] }, maxInFlight: 1 });
  const slowReq = { ip: "192.0.2.1" };
  const slowRes = response();
  await middleware(slowReq, slowRes, () => {});
  assert.equal(typeof slowReq.releaseAdmissionSlot, "function");

  const log = console.log;
  console.log = () => {};
  const delayed = applyDelayRule({ config: { ms: 30 } }, slowReq, slowRes);
  try {
    let admitted = false;
    await middleware({ ip: "192.0.2.2" }, response(), () => { admitted = true; });
    assert.equal(admitted, true, "another tenant is admitted while the first request sleeps");
  } finally {
    await delayed;
    console.log = log;
  }
  slowRes.emit("finish"); // releasing again must not underflow the counter
  const third = response();
  await middleware({ ip: "192.0.2.3" }, third, () => assert.fail("slot is held by the second request"));
  assert.equal(third.statusCode, 429);
});
