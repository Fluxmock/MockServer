# MockServer

MockServer is the runtime data plane of FluxMock. It receives project-scoped mock traffic, resolves the project key from the URL, matches the request to one of the project's mock endpoints, applies chaos rules, and returns the templated mock response. Every request after project resolution is logged to Redis.

AppServer (the control plane) owns users, projects, endpoints and chaos rule definitions in MongoDB. MockServer reads that configuration through a versioned Redis cache and never writes Mongo documents. For the full map of this repo see [APPMAP.md](APPMAP.md); for the whole system see [../SYSTEM_APPMAP.md](../SYSTEM_APPMAP.md).

---

## What this service does

- serves `http://<host>/pk_<projectKey>/<mock path>` (the `pk_` prefix is part of the stored key)
- resolves and validates the project (unknown → 404, inactive → 403, malformed key → 400)
- matches method + path against the project's active endpoints, most specific pattern first (`/users/me` beats `/users/:id`)
- loads project- and endpoint-scope chaos rules (an endpoint rule overrides the project rule of the same type)
- applies chaos: delay, authFail, error, network, rateLimit, payload, dataSchema, availability, consistency
- returns the endpoint's status, headers and templated JSON body
- publishes one log event per request to Redis (live pub/sub + a durable stream that AppServer persists)

It does **not** run Socket.IO, background workers, proxying/record-replay, chaos scheduling or rule priorities. The files for those exist as empty stubs (see "Not implemented" below).

---

## Request pipeline (`src/app.js`)

1. stamp `req._startTime`
2. CORS: browser preflights (`OPTIONS` + `Access-Control-Request-Method`) are answered with 204 here; any other `OPTIONS` continues and can match an `OPTIONS` endpoint
3. `GET /health` → `{"status":"ok","service":"MockServer"}` (no rate limit)
4. admission control (`selfRateLimit`): 120 requests / 60 s per client IP (Redis), at most 100 in-flight requests per process; 503 if Redis is down
5. body parsing: JSON and urlencoded, 64 kb limit
6. project resolution (`projectResolution.middleware.js`)
7. request-log listeners registered (`modules/logging/emit.js`)
8. endpoint matching (`endpointResolution.middleware.js`)
9. chaos rules (`chaosRuleResolution.middleware.js` → `modules/chaosEngine`)
10. mock response: status, `responseHeaders`, templated body
11. JSON error handler (`errorHandler.middleware.js`): every error is `{ "success": false, "message": "..." }`; malformed body → 400, body too large → 413, anything unexpected → 500 without internals or stack traces

### Templates

Endpoint body templates are JSON with tokens inside string values:

| Token | Value |
|---|---|
| `{{params.<name>}}` | path parameter from the endpoint pattern (always a string) |
| `{{faker.<path>}}` | a faker v10 value, e.g. `{{faker.person.fullName}}`, `{{faker.number.int}}` (functions are called without arguments) |
| `{{query.<path>}}` | request query value |
| `{{headers.<name>}}` | request header (case-insensitive) |
| `{{body.<path>}}` | value from the parsed request body |

A string that is exactly one token keeps the value's type (`"{{faker.number.int}}"` → a number). Tokens inside a longer string are interpolated as text. Unknown tokens are left as written.

### Chaos rules

Rules run in a fixed order: circuit breaker first, then delay → authFail → error → network → rateLimit → payload → dataSchema → availability → consistency. Each rule rolls its `probability`; the first rule that ends the request wins. The error rule accepts any status from 400 to 599. Rules that mutate the success response (payload, dataSchema, consistency) keep the endpoint's `responseHeaders`; injected errors do not. Chaos delays release the request's in-flight slot so slow chaos does not block other tenants. Details: [APPMAP.md §6](APPMAP.md).

### Logging

For every request after project resolution (including 404 endpoint misses, chaos responses, error-handler 500s, 403 inactive projects, and connections destroyed by network chaos), one Redis `MULTI` writes:

- `PUBLISH project:<projectId>:requests <log>` (live traffic; AppServer forwards it over Socket.IO)
- `XADD fluxmock:request-logs MAXLEN ~ 100000 * log <log>` (AppServer persists it to Mongo via a consumer group)
- `LPUSH project:<projectId>:request-history` (last 5000, 15 min TTL) and, for matched endpoints, the 24 h counter ZSET

Log payload: `{ id, projectId, endpointId, method, path, query, statusCode, responseTime, aborted, chaosApplied, chaosRules, timestamp }`. `aborted: true` with `statusCode: 0` means the connection closed without any HTTP response (network timeout/reset chaos, or the client hung up). Rate-limiter rejections, bad/unknown project keys and body-parser errors happen before a project is known and are not logged. Query strings are logged unredacted (`sanitize.js` is a stub).

---

## Folder structure

```text
MockServer/
├── package.json, package-lock.json, readme.md, APPMAP.md
├── src/
│   ├── server.js                 entry: validate env → connect Mongo → ping Redis → listen
│   ├── app.js                    Express app and the whole pipeline
│   ├── config/                   constant.js (DB name), env.js, mongo.js (buildMongoUri), redis.js
│   ├── middlewares/              selfRateLimit, projectResolution, endpointResolution,
│   │                             chaosRuleResolution, errorHandler
│   ├── models/                   Project, Endpoint, ChaosRule (read mirrors of AppServer's models)
│   ├── services/                 runtimeCache.service.js (versioned Redis read-through cache)
│   ├── modules/
│   │   ├── chaosEngine/          engine.js, resolver.js, chaosWait.js, redisCounter.js, rules/<type>/
│   │   ├── logging/              buildLogDoc.js, emit.js
│   │   ├── templating/           resolveTemplate.js, endpointResponse.js
│   │   ├── proxy/, realtime/, router/   empty stubs
│   ├── utils/                    ApiError.js (used), ApiResponse.js / asyncHandler.js (unused), logger.js (stub)
│   └── workers/                  empty stubs
└── tests/                        node:test suites + helpers/fakeRedis.js
```

Empty stub files: `chaosEngine/scheduleCheck.js`, `logging/sanitize.js`, `proxy/forward.js`, `proxy/recordReplay.js`, `realtime/socketServer.js`, `realtime/streamConsumer.js`, `router/cache.js`, `router/index.js`, `router/matcher.js`, `utils/logger.js`, and the three `workers/*.worker.js`.

---

## Runtime dependencies

Used: express, cors, cookie-parser (mounted, cookies unused), dotenv, mongoose, ioredis, path-to-regexp, @faker-js/faker.

Installed but unused (reserved for the stub modules): socket.io, bullmq, undici, winston, luxon, cloudinary.

---

## Installation and running

```bash
cd MockServer
npm install
npm run dev      # node --watch src/server.js
npm start        # node src/server.js
npm test         # node --test (no Mongo or Redis needed)
```

MongoDB and Redis (≥ 5, for streams) must be reachable. Redis is effectively mandatory: if it is down, admission control fails closed and every request gets 503.

---

## Environment variables

Create `MockServer/.env`:

```env
PORT=9000
REDIS_URL=redis://localhost:6379
MONGODB_URI=mongodb://localhost:27017
CORS_ORIGIN=http://localhost:3000
```

| Variable | Default | Notes |
|---|---|---|
| `PORT` | `9000` | listen port |
| `REDIS_URL` | `redis://localhost:6379` | required when `NODE_ENV=production`; must be the same Redis AppServer uses |
| `MONGODB_URI` | none, **always required** | base URI; the database `fluxmock` is inserted into the path, before any query string (`mongodb+srv://host/?retryWrites=true` → `mongodb+srv://host/fluxmock?retryWrites=true`); an existing DB path is replaced |
| `CORS_ORIGIN` | `http://localhost:3000` | required in production; comma-separated list of allowed origins; `*` allows any origin |
| `NODE_ENV` | none | `production` enables the stricter checks above |
| `TRUSTED_PROXY_IPS` | none | comma-separated proxy IPs/CIDRs for `trust proxy`, so per-client limits use `X-Forwarded-For` |
| `DNS_SERVERS` | none | comma-separated DNS servers for `mongodb+srv` SRV lookups |

---

## Startup sequence

1. `config/env.js` loads `.env`, applies defaults and validates required variables
2. MongoDB connects (`config/mongo.js`); on failure the process exits
3. a non-blocking `ping()` opens the lazy Redis connection (a failure is logged, not fatal)
4. the Express app listens on `PORT`

---

## Local development

Run MongoDB, Redis, AppServer, MockServer and the FluxMock dashboard. Create a project and an endpoint in the dashboard, for example `GET /users/:id` with body `{"id":"{{params.id}}","name":"{{faker.person.fullName}}"}`, then:

```bash
curl http://localhost:9000/pk_<your_project_key>/users/42
```

---

## Notes for contributors

- keep the request pipeline stateless; shared state lives in Redis
- MockServer never writes source-of-truth config; AppServer owns MongoDB writes and invalidates the cache by bumping version keys
- the models in `src/models` are byte-for-byte mirrors of AppServer's; change both together
- the log payload and the `fluxmock:request-logs` stream are a contract with AppServer; only add fields
- middlewares call services and models directly; there are no routes/controllers in this service

### Not implemented

Socket.IO in MockServer, background workers, proxy/tunnel project types and record/replay, chaos scheduling and rule priorities, log redaction (`sanitize.js`), structured logging (`utils/logger.js`).
