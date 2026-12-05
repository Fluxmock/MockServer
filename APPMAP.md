# MockServer: Application Map

> A detailed map of the `MockServer` repo, the **data plane** of FluxMock. Load this file to get full context without reading the code.
> It describes what the **code** does after the bug-fix pass on branch `features` (base commit `64c046d` "rate-limiting"; fixes in `a5e7bf7` plus uncommitted follow-ups). Section 13 records the outcome of every known issue. The readme was rewritten to match the code; section 14 lists what changed.
> All `file:line` references are relative to `MockServer/`. Sections rewritten in the bug-fix pass cite functions instead of line numbers; the remaining line numbers (sections 4.1, 5) point at code that did not move.

---

## 1. Purpose, role, stack, running

### 1.1 Role in the 3-repo system

| Repo | Role | Relationship to MockServer |
|---|---|---|
| `AppServer` | Express control plane: auth, projects, endpoints, chaos rules, analytics, Socket.IO | Writes the Mongo source of truth (`projects`, `endpoints`, `chaosrulesets`). Invalidates MockServer's Redis cache by bumping version keys and deleting cache keys. Subscribes to MockServer's log pub/sub and forwards logs to browsers over Socket.IO. Persists logs to `requestLogs` by consuming the Redis stream `fluxmock:request-logs` with a consumer group (section 9.3). |
| `MockServer` (this repo) | Express data plane | Serves mock traffic at `/pk_<projectKey>/...`. Reads Mongo through a versioned Redis cache, applies chaos rules, and writes the mock response. Publishes one log event per request to Redis (pub/sub + stream). **Never writes Mongo documents.** |
| `FluxMock` | Next.js 16 dashboard | Talks only to AppServer, through REST and Socket.IO. Users call MockServer URLs directly. |

MockServer:
- has no auth;
- has no routes of its own besides `GET /health`. Every other path goes through a single middleware pipeline.
- runs no Socket.IO server, no workers, no proxying, and no Mongo log persistence. The files for those exist but are empty stubs.

### 1.2 Tech stack

Runtime: Node.js ESM (`"type": "module"`, `package.json:5`). It uses top-level `await` in `server.js` and `node --test`. No `engines` field is set; it was developed on Node 24.

| Dependency | Locked version | Used? | Where |
|---|---|---|---|
| express | 5.2.1 | yes | `app.js` |
| cors | 2.8.6 | yes | `app.js:20` |
| cookie-parser | 1.4.7 | yes, mounted but cookies are never read | `app.js:33` |
| dotenv | 17.4.2 | yes | `config/env.js` |
| mongoose | 9.12.2 | yes | models, `config/mongo.js` |
| ioredis | 6.0.0 | yes | `config/redis.js` |
| path-to-regexp | 8.4.2 | yes (`match`) | `endpointResolution.middleware.js:2` |
| @faker-js/faker | 10.5.0 | yes | `resolveTemplate.js`, `dataSchemaRule.js` |
| socket.io | 4.8.3 | **no** (realtime/* are empty) | none |
| bullmq | 6.0.11 | **no** (workers/* are empty) | none |
| undici | 7.30.2 | **no** (proxy/* are empty) | none |
| winston | 3.19.0 | **no** (`utils/logger.js` is empty; code uses `console.*`) | none |
| luxon | 3.7.2 | **no** | none |
| cloudinary | 2.10.0 | **no** | none |

There are no devDependencies. Tests use the built-in `node:test` runner.

### 1.3 Scripts / how to run

| Script | Command | Notes |
|---|---|---|
| `npm run dev` | `node --watch src/server.js` | |
| `npm start` | `node src/server.js` | |
| `npm test` | `node --test` | Auto-discovers `tests/*.test.js` (helpers in `tests/helpers/` are not run). Needs `npm install` first. Tests need no running Mongo or Redis. |

The server needs MongoDB and Redis to run. Redis is effectively mandatory: if it is down, the admission limiter fails closed and every request gets 503 (see section 8).

### 1.4 Environment variables

The loader is `src/config/env.js`. It loads `MockServer/.env` (`env.js:4-6`, `override:false`, `quiet:true`) and then applies defaults (`env.js:11-13`).

| Name | Default | Required | Read at | Purpose |
|---|---|---|---|---|
| `PORT` | `"9000"` | no | `env.js:11`, `server.js:15` | Listen port |
| `REDIS_URL` | `"redis://localhost:6379"` | required when `NODE_ENV=production` (`env.js:20`) | `env.js:12`, `redis.js:4` | ioredis URL |
| `MONGODB_URI` | none | **always** (`env.js`) | `mongo.js` | Base URI. `buildMongoUri()` (`config/mongo.js`) puts the DB name in the path: a query string is kept after it (`mongodb+srv://h/?retryWrites=true` → `mongodb+srv://h/fluxmock?retryWrites=true`), a trailing `/` is tolerated, and a DB path already in the URI is **replaced** by `fluxmock`. |
| `CORS_ORIGIN` | `"http://localhost:3000"` | required in production (`env.js`) | `app.js` (`parseCorsOrigins`) | Comma-separated list of allowed browser origins, `credentials:true`. An entry `*` allows (reflects) any origin. |
| `NODE_ENV` | none | no | `env.js:19` | `production` switches on the stricter validation |
| `DNS_SERVERS` | none | no | `env.js` | Comma-separated DNS servers for `mongodb+srv` SRV lookups. Without it, public resolvers are used when Node only sees loopback DNS. |
| `TRUSTED_PROXY_IPS` | none | no | `app.js` | Comma-separated list passed to `app.set("trust proxy", [...])`. This makes `req.ip` honor `X-Forwarded-For`, which drives per-client rate limiting. |

`.env` file: it is not committed (it is in `.gitignore`). It currently defines these **names**: `PORT`, `REDIS_URL`, `MONGODB_URI`, `CORS_ORIGIN`, `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET`. The `CLOUDINARY_*` variables are unused by the code.

Constants:
- `src/config/constant.js:1`: `MONGODB_DB_NAME = "fluxmock"`. This is identical to `AppServer/src/config/constant.js`, so both services use the same database.
- `selfRateLimit.middleware.js:4-6`: `RATE_WINDOW_SECONDS=60`, `MAX_REQUESTS_PER_WINDOW=120`, `MAX_IN_FLIGHT_REQUESTS=100`.
- `runtimeCache.service.js:11`: `RUNTIME_CACHE_TTL_SECONDS=300`.
- `emit.js:5-6`: `REQUEST_WINDOW_MS=86_400_000`, `REQUEST_COUNTER_RETENTION_SECONDS=86_460`.

---

## 2. Directory tree

Files marked **[STUB]** are 0 bytes.

```text
MockServer/
├── .env                         local env (names listed in section 1.4); gitignored
├── .gitignore                   node_modules, .env*, logs, coverage, dist, IDE files...
├── package.json                 scripts + deps (section 1.2)
├── package-lock.json            lockfile
├── readme.md                    overview matching the code (section 14)
├── src/
│   ├── server.js                entry: validate env → import app/mongo/redis → await connect Mongo → ping Redis (caught) → listen
│   ├── app.js                   Express app + the whole request pipeline + final mock-response handler + error handler mount; exports parseCorsOrigins
│   ├── config/
│   │   ├── constant.js          MONGODB_DB_NAME = "fluxmock"
│   │   ├── env.js               dotenv load, defaults, validateMockEnvironment()
│   │   ├── mongo.js             buildMongoUri() + connectDB(): mongoose.connect(buildMongoUri(MONGODB_URI)); process.exit(1) on failure
│   │   └── redis.js             single shared ioredis client (lazyConnect, maxRetriesPerRequest 3)
│   ├── middlewares/
│   │   ├── selfRateLimit.middleware.js        admission control: per-process in-flight cap + per-IP fixed window in Redis; sets req.releaseAdmissionSlot
│   │   ├── projectResolution.middleware.js    parses /pk_<key>/..., resolves project via cache → Mongo; sets req.projectId, req.mockPath; logs 403 inactive
│   │   ├── endpointResolution.middleware.js   loads active endpoints via cache → Mongo, most-specific-first path-to-regexp match; sets req.endpoint, req.pathParams; exports matchEndpoint
│   │   ├── chaosRuleResolution.middleware.js  loads/merges chaos rules, runs the engine, skips the mock handler if a rule terminated or the connection is gone
│   │   └── errorHandler.middleware.js         final error handler: JSON {success:false,message}, body-parser 400/413, generic 500, no stack
│   ├── models/                  read mirrors of AppServer models (section 10)
│   │   ├── Project.js           named export `Project` → collection "projects"
│   │   ├── Endpoint.js          default export → collection "endpoints"
│   │   └── ChaosRule.js         default export ChaosRuleSet → collection "chaosrulesets"; also exports RULE_TYPE
│   ├── services/
│   │   └── runtimeCache.service.js   versioned Redis read-through cache (keys, Lua CAS write, Mongo fallback)
│   ├── modules/
│   │   ├── chaosEngine/
│   │   │   ├── engine.js        applyChaosRules(): fixed ordering (circuitBreaker first), probability roll, dispatch, tracks req.appliedChaosRules
│   │   │   ├── chaosWait.js     sleep for chaos latency; releases the admission slot first
│   │   │   ├── redisCounter.js  incrementWithExpiry(): atomic INCR + first-hit EXPIRE (Lua)
│   │   │   ├── resolver.js      loadChaosRules(): project + endpoint rule sets, endpoint-overrides-project by ruleType
│   │   │   ├── scheduleCheck.js [STUB] (no scheduling exists)
│   │   │   └── rules/
│   │   │       ├── delay/delay.rule.js                 latency (fixed/range/jitter/percentage); never terminates
│   │   │       ├── authFail/authRule.js                401/403 auth failure presets
│   │   │       ├── error/errorRule.js                  any integer 400-599 with custom body
│   │   │       ├── network/networkRule.js              timeout / packetLoss / reset (socket destroy or empty 200)
│   │   │       ├── rateLimit/rateLimitRule.js          simulated 429s (per-second, burst, per-endpoint, per-key)
│   │   │       ├── payload/payloadRule.js              malformed / truncated / empty / wrong content-type / oversized
│   │   │       ├── dataSchema/dataSchemaRule.js        nulls / wrong types / missing / extra / stale fields
│   │   │       ├── availability/availabilityRule.js    serviceDown / circuitBreaker / partialOutage
│   │   │       └── consistency/consistencyRule.js      outOfOrder / duplicate / raceCondition
│   │   ├── logging/
│   │   │   ├── buildLogDoc.js   builds the log event object from req/res
│   │   │   ├── emit.js          once per request on res "finish" or "close": Redis MULTI (zset counter, history list, PUBLISH, XADD stream)
│   │   │   └── sanitize.js      [STUB]
│   │   ├── templating/
│   │   │   ├── resolveTemplate.js  {{faker.*}} {{params.*}} {{query.*}} {{headers.*}} {{body.*}}, typed single tokens, recursive
│   │   │   └── endpointResponse.js resolveEndpointBody / getEndpointStatus / applyEndpointHeaders / buildTemplateContext (shared by app.js and rules)
│   │   ├── proxy/forward.js, proxy/recordReplay.js          [STUB] [STUB]
│   │   ├── realtime/socketServer.js, realtime/streamConsumer.js  [STUB] [STUB]
│   │   └── router/cache.js, router/index.js, router/matcher.js   [STUB] [STUB] [STUB]
│   ├── utils/
│   │   ├── ApiError.js          Error subclass {statusCode, data:null, message, success:false, errors}; used only by resolver.js (rendered by errorHandler)
│   │   ├── ApiResponse.js       {statusCode, data, message, success}; unused
│   │   ├── asyncHandler.js      async wrapper → next(err); unused
│   │   └── logger.js            [STUB]
│   └── workers/
│       ├── chaosMonkey.worker.js       [STUB]
│       ├── logRetention.worker.js      [STUB]
│       └── scheduleEnforcer.worker.js  [STUB]
└── tests/                       (section 11)
    ├── helpers/fakeRedis.js     in-memory Redis subset + patchRedisClient() (not a test file)
    ├── chaosEngine.test.js      delay / error / network dispatch
    ├── chaosLogging.test.js     appliedChaosRules accounting + buildLogDoc
    ├── chaosRules.test.js       circuit breaker (ordering, half-open, no unhandled rejection), raceCondition, headers, rateLimit, malformedJson, authFail
    ├── endpointMatcher.test.js  specificity ordering, method, bad percent-encoding, invalid patterns
    ├── errorHandler.test.js     JSON 400/413/500, headers-sent path
    ├── errorRule.test.js        400-599 accepted, others no-op
    ├── mongoUri.test.js         buildMongoUri
    ├── pipeline.test.js         real Express app over HTTP: matching, typing, headers, reset logging, OPTIONS, 403 log, body errors, CORS list
    ├── requestLog.test.js       finish/close logging, aborted/statusCode 0, XADD contract
    ├── runtimeCache.test.js     envelope validation, malformed eviction, version-race CAS
    ├── selfRateLimit.test.js    per-client limit, in-flight reservation, fail-closed, slot release during chaos waits
    └── templating.test.js       typed single tokens, interpolation, request tokens, prototype safety
```

The 14 stub files are: `scheduleCheck.js`, `logging/sanitize.js`, `proxy/forward.js`, `proxy/recordReplay.js`, `realtime/socketServer.js`, `realtime/streamConsumer.js`, `router/cache.js`, `router/index.js`, `router/matcher.js`, `utils/logger.js`, and the three files in `workers/`. That is 11 in `src/modules` and `src/utils`, plus the 3 workers. Nothing imports any of them. (`errorHandler.middleware.js` was a stub and is now implemented and mounted.)

---

## 3. Boot sequence and request pipeline

### 3.1 Boot (`src/server.js`)

1. Imports `validateMockEnvironment` from `config/env.js`. Importing `env.js` runs dotenv, the DNS fallback and the defaults. The validation then throws if `MONGODB_URI` is missing, or, when `NODE_ENV=production`, if `REDIS_URL` or `CORS_ORIGIN` came from defaults.
2. Dynamically imports `app.js`, `config/mongo.js` and `config/redis.js` in parallel. The Redis client is built with `lazyConnect: true` (`redis.js`), so no socket opens until the first command.
3. `await connectDB()`, which calls `mongoose.connect(buildMongoUri(MONGODB_URI))`. On failure it logs and calls `process.exit(1)` (`mongo.js`).
4. `redisClient.ping()` is fired and not awaited. It has a `.catch` that logs the failure, so an unreachable Redis at boot is **not** an unhandled rejection; requests fail closed with 503 until Redis is reachable. This is the first Redis command, so it triggers the connection.
5. `app.listen(PORT)`. A listen error (e.g. `EADDRINUSE`) is logged and exits with code 1.

Mongoose `autoIndex` defaults to true, so on connect MockServer runs `createIndexes` for its three mirror models in the shared DB. Index definitions are identical to AppServer's, so this is harmless, but it is a write-side effect.

### 3.2 Exact middleware order (`src/app.js`)

| # | Middleware | Applies to | Attaches | Short-circuit responses |
|---|---|---|---|---|
| 0 | inline: `req._startTime = Date.now()` | all | `req._startTime` | none. `responseTime` in logs is measured from here, so it includes admission control, body parsing and project resolution. |
| 0b | `trust proxy` setting (only when `TRUSTED_PROXY_IPS` is set) | n/a | affects `req.ip` | none |
| 1 | CORS: `cors({origin: parseCorsOrigins(CORS_ORIGIN), credentials: true})` in two variants | all | CORS headers | A **browser preflight** (`OPTIONS` with an `Access-Control-Request-Method` header) is answered here with **204** and never reaches the pipeline (not rate limited, not logged). Any other `OPTIONS` request gets CORS headers and continues (`preflightContinue:true`), so it can match an `OPTIONS` endpoint like any other method. |
| 2 | `GET /health` | `GET`/`HEAD /health` | none | `200 {"status":"ok","service":"MockServer"}`. Bypasses the rate limiter. |
| 3 | `selfRateLimit` (default instance) | all other requests | `res.once("finish"/"close")` release listeners; `req.releaseAdmissionSlot` | `429 {"success":false,"message":"Server is busy. Please retry shortly."}` + `Retry-After: 1` (in-flight cap); `429 {"success":false,"message":"Too many requests. Please retry later."}` + `Retry-After: <ttl>` (per-IP window); `503 {"success":false,"message":"Mock service temporarily unavailable"}` + `Retry-After: 1` (Redis error) |
| 4 | `express.json({limit:"64kb"})` | all | `req.body` (available to `{{body.*}}` tokens) | Malformed JSON → `400 {"success":false,"message":"Malformed request body"}`; oversize → `413 {"success":false,"message":"Request body too large"}` (both via the error handler, step 12) |
| 5 | `express.urlencoded({extended:true, limit:"64kb"})` | all | `req.body` | 413 the same way |
| 6 | `cookieParser()` | all | `req.cookies` (unused) | none |
| 7 | `projectResolver` | all | `req.mockPath`, `req.projectId` | `400 {"success":false,"message":"Invalid or missing project key in URL"}`; `404 {"success":false,"message":"Project not found"}`; `403 {"success":false,"message":"Project is inactive"}`. The 403 **is logged** (the resolver sets `req.projectId` and calls `emitRequestLog` first); 400/404 are not (no project to attribute them to). |
| 8 | inline: `emitRequestLog(req,res)` then `next()` | requests that resolved a project | `res` `"finish"` and `"close"` listeners (one log per request) | none |
| 9 | `endpointResolver` | resolved projects | `req.endpoint`, `req.pathParams` | `404 {"success":false,"message":"Endpoint not found"}` |
| 10 | `chaosResolutionMiddleware` | matched endpoints | `req.chaosRules`, `req.appliedChaosRules` (set by the engine) | Whatever a terminating chaos rule sends. The pipeline stops when the engine returns `true` (a rule sent a response **or destroyed the socket**), or when the response is already over (`headersSent`, `writableEnded`, `res.destroyed`, `req.socket.destroyed`, e.g. the client hung up during a delay). |
| 11 | final mock-response handler | everything left | none | Defensive `404 "Endpoint not found"` if `!req.endpoint` (normally unreachable because step 9 already returns 404). |
| 12 | `errorHandler` (`middlewares/errorHandler.middleware.js`) | any `next(err)` / thrown error | none | JSON `{success:false, message}`. Status = `err.status`/`err.statusCode` when it is 400-599, else 500. Body-parser errors get fixed messages by `err.type` (400 malformed, 413 too large, ...). Other 4xx keep `err.message`. Every 5xx gets the generic `"Internal server error"`; the real error is only `console.error`ed. No stack traces in any environment. If headers were already sent, the socket is destroyed instead. |

Where things run:
- the engine runs **inside** step 10;
- templating runs inside step 11, and also inside the payload, dataSchema and consistency rules;
- logging is **registered** at step 8 (or in step 7 for a 403) and **fires** once, on `res` `"finish"` or, if the connection closes without finishing, on `"close"`.

### 3.3 The final mock handler (`app.js`)

```js
statusCode   = getEndpointStatus(endpoint)            // integer 200-599, else 200 (+ warning)
bodyTemplate = endpoint.responseBodyTemplate ?? {}
resolvedBody = resolveTemplate(bodyTemplate, req.pathParams || {}, buildTemplateContext(req))
applyEndpointHeaders(res, endpoint)                    // endpoint.responseHeaders; invalid header skipped with a warning
res.status(statusCode).json(resolvedBody)
```

- The response is always JSON-serialized by `res.json`. A string template becomes a JSON string literal; a single typed token (e.g. `"{{faker.number.int}}"`) becomes a JSON number.
- Custom headers are set before `res.json`, so a custom `Content-Type` survives. AppServer's endpoint validation blocks some "managed" headers (`AppServer/src/modules/endpoints/endpoints.validation.js`).
- A 1xx endpoint status (allowed by the schema, 100-599) cannot be a final response, so it is served as 200 with a warning. 204/304 drop the JSON body, as HTTP requires.
- Chaos rules that build a mutated **success** response (payload, dataSchema, consistency) also apply `responseHeaders` through the same helper (`modules/templating/endpointResponse.js`). Injected **errors** (authFail, error, rateLimit 429, availability 503, raceCondition 409) do not.

### 3.4 What ends up on `req`

| Property | Set by | Type / shape |
|---|---|---|
| `req._startTime` | first middleware in `app.js` | `Date.now()` |
| `req.releaseAdmissionSlot` | selfRateLimit (admitted requests) | function; frees the in-flight slot early (idempotent) |
| `req.mockPath` | projectResolution | `"/" + segments after the pk_ segment`, e.g. `/users/42`; `"/"` when nothing follows |
| `req.projectId` | projectResolution | string (ObjectId hex); also set for 403 inactive projects |
| `req._requestLogRegistered`, `req._requestLogPromise` | emit.js | internal: once-guard, and the pending publish (used by tests) |
| `req.endpoint` | endpointResolution | lean Endpoint doc (or its cached JSON copy) with `_id` and `projectId` coerced to strings |
| `req.pathParams` | endpointResolution | `match(...).params` (null-prototype object), e.g. `{ id: "42" }`; a wildcard param is an array |
| `req.chaosRules` | chaosRuleResolution | resolved and enabled rules (normalized, see section 6.2) |
| `req.appliedChaosRules` | engine and delay rule | string[] of rule types **actually injected** |

---

## 4. URL format, project key, path and method matching

### 4.1 Project key URL

- The format is `http(s)://<mock-host>/pk_<projectKey-rest>/<mock path...>`. AppServer generates keys as `"pk_" + crypto.randomBytes(16).toString("hex")` (`AppServer/src/modules/projects/projects.service.js:11`). The `pk_` prefix is **part of the stored `projectKey`**.
- Parsing (`projectResolution.middleware.js:22-29`):
  - `segments = req.path.split("/")`
  - `projectKey = segments[1]`
  - the key must be truthy and must `startsWith("pk_")`, otherwise 400
  - `req.mockPath = "/" + segments.slice(2).join("/")`
- Examples:

  | Path | mockPath |
  |---|---|
  | `/pk_abc` | `/` |
  | `/pk_abc/` | `/` |
  | `/pk_abc/users/` | `/users/` (trailing slash kept) |
  | `/pk_abc/users/42` | `/users/42` |

- The query string is not part of `req.path`. It is logged separately as `query`.
- Lookup: `Project.findOne({ projectKey }, "_id isActive updatedAt").lean()` (`:36-39`), through the cache (section 5).
- Existence and `isActive` are the only checks. `projectType` (`proxy`/`mock`/`tunnel`) is **ignored**, and every project is served as a mock.

### 4.2 Endpoint matching (`endpointResolution.middleware.js`)

1. Loads **active** endpoints for the project: `Endpoint.find({projectId, isActive:true}).lean()`, through the cache key `project:endpoints:<projectId>`. The cache validator only checks `Array.isArray`.
2. `matchEndpoint(endpoints, method, mockPath)` (exported, unit-tested):
   - **Method**: `String(item.method).toUpperCase() === String(req.method).toUpperCase()`. Exact only: no HEAD→GET fallback and no ANY method. Items with `isActive === false` are skipped (redundant with the query).
   - **Specificity order** (`compareEndpointSpecificity`): candidates are sorted before matching, so the result never depends on Mongo's natural order. Patterns are compared segment by segment (split on `/`); per segment, lower rank wins: `0` static (`users`) · `1` static + param (`file.:ext`) · `2` param (`:id`) · `3` contains an optional group (`{/:id}`) · `4` wildcard (`*rest`). The first differing segment decides; on a tie the pattern with **more** segments wins; then the path text and finally `_id` (plain code-unit comparison) break ties. So `/users/me` is always tried before `/users/:id`, and `/*rest` last.
   - **Path**: `match(item.path, { decode: safeDecode })(mockPath || "/")`, using path-to-regexp **v8** defaults: case-insensitive (`sensitive:false`), `end:true`, `trailing:true` (an optional trailing slash). The first candidate that matches wins.
   - v8 syntax supported in `endpoint.path`: named params `:id`, wildcards `*rest` (value is an array of segments), optional groups `{/:id}`. The v6 forms (`:id?`, `(.*)`, `*` without a name) **throw** when compiled; such an endpoint is logged as `[endpoint] invalid route pattern` and skipped. AppServer validates patterns with the same library and version on write.
   - `safeDecode` returns the raw text when `decodeURIComponent` fails, so a malformed percent-encoding in the request (e.g. `%E0%A4%A`) no longer aborts matching; the param simply receives the raw segment.
3. No match → `404 {"success":false,"message":"Endpoint not found"}`. This response **is** logged (projectId is set) with `endpointId:null`, but it is not counted in the 24h counter.
4. Match → `req.endpoint = {...doc, _id:String, projectId:String}` and `req.pathParams = result.params || {}`.

---

## 5. Runtime cache (`src/services/runtimeCache.service.js`)

This is the main contract with AppServer. AppServer has an identical key builder at `AppServer/src/services/runtimeCache.service.js:7-23`.

### 5.1 Model

- A **read-through cache with versioned compare-and-set writes**.
- **MockServer is the only writer** of cache entries. AppServer **never writes cache values**; it only `INCR`s version keys and `DEL`s cache keys.
- **There is no pub/sub for invalidation.** MockServer subscribes to nothing. Invalidation is purely "AppServer deletes the key and bumps the version". The next MockServer read misses, rebuilds from Mongo, and writes back only if the version is unchanged.

### 5.2 Exact keys

`runtimeCache.service.js:13-26`:

| Purpose | Cache key (value = JSON envelope) | Version key (integer string) | Written by MockServer | Invalidated by AppServer |
|---|---|---|---|---|
| Project by key | `project:key:<projectKey>` (e.g. `project:key:pk_ab12…`) | `cache:version:project-key:<projectKey>` | `SET … EX 300` via Lua | `invalidateProjectCache` / `removeProjectRuntimeCaches`: `INCR` version, `EXPIRE` version 300, `DEL` key |
| Active endpoints of a project | `project:endpoints:<projectId>` | `cache:version:endpoints:<projectId>` | `SET … EX 300` | `invalidateEndpointCache`: `MULTI INCR version; DEL key`; project invalidation does the same |
| Project-scope chaos rules | `chaos:rules:project:<projectId>` | `cache:version:chaos:<projectId>` | `SET … EX 300` | `invalidateChaosCache(projectId)`: `INCR version; DEL key; DEL chaos:rules:project:<pid>:all` |
| Endpoint-scope chaos rules | `chaos:rules:project:<projectId>:endpoint:<endpointId>` | `cache:version:chaos:<projectId>:endpoint:<endpointId>` | `SET … EX 300` | `invalidateChaosCache(projectId, endpointId)` |

AppServer also deletes keys that MockServer **never reads or writes**: `chaos:rules:project:<pid>:all` and the legacy `endpoint:<endpointId>`.

### 5.3 Envelope and payloads

The stored value is `JSON.stringify({ version: <int>, data: <payload> })` (`:92`).

| Key | `data` shape | Validator |
|---|---|---|
| project | `{ projectId: "<hex>", isActive: <bool>, updatedAt: "<ISO>"\|null }` (`projectResolution:14-18`) | `isProjectCacheEntry`: object with string `projectId` and boolean `isActive` (`projectResolution:7-12`) |
| endpoints | array of lean Endpoint docs: `_id`, `projectId`, `method`, `path`, `statusCode`, `responseHeaders` (object), `responseBodyTemplate`, `isActive`, `createdAt`, `updatedAt`, `__v`. ObjectIds become strings through JSON. | `Array.isArray` |
| chaos (either scope) | the raw `ruleSet.rules` subdocument array: `[{_id, ruleType, probability, config, isEnabled, createdAt, updatedAt}]`, or `[]` when no rule-set doc exists | `Array.isArray` |

An empty array **is** cached: endpoints `[]` and chaos `[]` count as valid hits (tested). A missing project (`null`) is **not** cached; there is no negative caching (`:116-118`).

### 5.4 Algorithm

`readOrRebuild({cacheKey, versionKey, validate, load})`, `:108-128`:

1. `readCacheEnvelope` (`:43-71`):
   - `GET cacheKey`.
   - If Redis throws → `{hit:false, redisAvailable:false}`, a miss with Mongo fallback.
   - If null → miss.
   - If the value parses, `version` is an integer ≥ 0, and `validate(data)` passes → hit, return `data`.
   - Otherwise (malformed JSON or invalid shape) → `DEL cacheKey` (best effort) → miss.
2. On a miss, it loops at most 2 times:
   - `getVersion(versionKey)` (`:73-82`): `GET`; null → 0; a non-safe-integer → 0; a Redis error → `null`, which means "do not write".
   - `data = await load()`, which is the Mongo query.
   - If `data` is null/undefined → return it uncached.
   - If `version === null` → return the data without caching.
   - Otherwise `writeIfVersionCurrent` runs the Lua script `WRITE_IF_VERSION_CURRENT` (`:28-33`):
     ```lua
     local current = redis.call('GET', KEYS[2]) or '0'
     if current ~= ARGV[1] then return 0 end
     redis.call('SET', KEYS[1], ARGV[2], 'EX', ARGV[3])   -- ARGV[3] = "300"
     return 1
     ```
     It returns `true` on success **or on a Redis error** (`:96-98`: serve uncached). It returns `false` if the version moved; in that case the loop retries.
3. After 2 lost races, it calls `load()` once more and returns the result **without caching** (`:127`).

TTL: every cache entry has `EX 300` seconds. MockServer never sets a TTL on version keys. AppServer sets `EXPIRE 300` only on the `project-key` version keys. Endpoint and chaos version keys live forever, except that `removeProjectRuntimeCaches` deletes them on project deletion.

Fallback: Mongo is always authoritative. In practice a full Redis outage never reaches this fallback, because `selfRateLimit` fails closed with 503 first. The fallback only matters for partial or transient Redis errors. Each Redis command also gets up to `maxRetriesPerRequest: 3` ioredis retries.

Test seam: `__setRuntimeCacheClientForTests(client)` (`:7-9`).

---

## 6. Chaos engine

### 6.1 Middleware glue (`chaosRuleResolution.middleware.js`)

1. `endpointId = req.endpoint?._id ? String(...) : null`.
2. `rules = await loadProjectAndEndpointRules(req.projectId, endpointId)`, then `req.chaosRules = rules`.
3. `terminated = await applyChaosRules(rules, req, res)`.
4. If `terminated === true`, or the response is over (`res.headersSent`, `res.writableEnded`, `res.destroyed`, `req.socket.destroyed`) → return (pipeline ends). This covers network `timeout`/`reset`, which destroy the socket without setting `headersSent`, and clients that disconnect during a delay. Otherwise → `next()`, which goes to the mock handler.
5. Any thrown error → `next(error)` → the JSON error handler (500 `"Internal server error"`). This covers, for example, Redis errors inside the rateLimit, availability and consistency rules. The response is logged with the failed rule removed from `chaosRules`.

### 6.2 Rule selection (`resolver.js`)

- `getRules(projectId, endpointId)`: reads through the cache (section 5). The Mongo query is `ChaosRuleSet.findOne({projectId, endpointId: endpointId ?? null}).lean()`, and it returns `ruleSet?.rules ?? []`. Disabled rules are **kept** at this stage.
- `loadChaosRules`:
  - throws `ApiError(400)` if there is no projectId;
  - loads project-scope (`endpointId=null`) and endpoint-scope sets in parallel;
  - tags each rule with `scope: "project"` or `scope: "endpoint"`;
  - calls `resolveChaosRules([...project, ...endpoint])`.
- `normalizeRule`: `{_id:String, ruleType, probability:Number(p ?? 1), config: config ?? {}, isEnabled: isEnabled !== false, createdAt, updatedAt, scope}`. A rule without a string `ruleType` is dropped.
- `resolveChaosRules`:
  - **dedupes by `ruleType`**, keeping the first one seen;
  - an **endpoint-scope rule replaces a project-scope rule of the same type, even if the endpoint rule is disabled**. This is how a disabled endpoint rule suppresses a project rule.
  - After merging, disabled rules are filtered out.
- What does **not** exist: no `priority` field, no schedule or time windows (`scheduleCheck.js` is empty), no environment, header or method targeting, and no conflict resolution beyond "one rule per type". AppServer also enforces one rule per type per scope, in the ChaosRuleSet `pre('validate')` hook. Everything else is decided by the fixed order below.

### 6.3 Execution (`engine.js`)

- Order (`ruleOrderIndex`): **`availability` with `config.type === "circuitBreaker"` first**, then `RULE_ORDER` = `delay → authFail → error → network → rateLimit → payload → dataSchema → availability (serviceDown/partialOutage) → consistency`. Unknown types sort last (index 99). The sort is stable. The breaker goes first so that an open circuit fails fast and so that its outcome listener is attached before any terminating rule; that way chaos-injected 5xx responses (error, authFail, payload, ...) are counted too.
- For each rule:
  - `!rule.isEnabled` → skip.
  - Probability roll: `Math.random() < Number(probability ?? 1)`. `1` always fires, `0` never fires, and `NaN` never fires.
  - No handler for the type → warn and skip.
  - Accounting: for non-delay rules, the type is pushed to `req.appliedChaosRules` **before** the handler is awaited. That way a `finish` listener that runs synchronously during `res.json` already sees it. If the handler throws, or returns anything other than `true`, the type is popped again. The delay rule pushes `"delay"` itself, and only when it actually waits.
  - If the handler returns `true`, the engine logs and returns `true`. **The first terminating rule ends chaos processing.**
- Result: at most one terminating rule fires per request. Non-terminating effects can stack before it: the circuit-breaker outcome listener, delay, and rateLimit headers below the threshold.
- Chaos latency (delay, network `timeout` `ms`, raceCondition wait) goes through `chaosWait(req, ms)` (`chaosEngine/chaosWait.js`), which first calls `req.releaseAdmissionSlot()` (section 8).

### 6.4 Rules

Each terminating response from these rules is logged with `chaosApplied:true` and `chaosRules` including the type. Network `timeout`/`reset` are logged from the `close` event with `aborted:true` and `statusCode:0` (section 9). Config validation on the AppServer side is in `AppServer/src/modules/chaosRules/chaosRules.validation.js`, and its ranges are noted below where relevant.

Redis counters in chaos rules use `incrementWithExpiry` (`chaosEngine/redisCounter.js`): one Lua script doing `INCR` and, on the first hit, `EXPIRE`, so no counter can be left without a TTL.

#### delay (`rules/delay/delay.rule.js`): never terminates

| Field | Default | Behavior |
|---|---|---|
| `percentage` | unset (always) | `if (Math.random()*100 > percentage) return false`: applied to about `percentage`% of the requests that reach it |
| `min` + `max` | none | Both must be set; then `ms = floor(random*(max-min+1))+min` |
| `ms` | `1000` | Used when min/max are not both set |
| `jitter` | none | `ms += floor(random*jitter*2) - jitter`, a range of `[-jitter, jitter-1]` |

- `ms` is clamped to ≥ 0. If it is not finite or ≤ 0 → return false, a no-op that is **not** recorded.
- Otherwise it pushes `"delay"`, awaits `chaosWait(req, ms)` (releases the admission slot, then sleeps), and returns `false`.
- AppServer caps the total delay at 10 000 ms.

#### authFail (`rules/authFail/authRule.js`): terminates

- `failureType = config.failureType ?? "expiredToken"` (same default as AppServer's zod schema, so legacy rules without the field still inject). It must be one of `expiredToken`, `invalidSignature`, `missingAuthHeader`, `insufficientScope`, `insufficientPermission`; any other value → warn and return false (no-op).
- Status: `403` for `insufficientScope` and `insufficientPermission`; `401` for the rest.
- Body: `config.body` if set, else `{success:false, message:"simulated auth failure: <type>", chaosRule:"authFail", failureType}`.
- No `WWW-Authenticate` header. Endpoint `responseHeaders` are not applied (injected error).

#### error (`rules/error/errorRule.js`): terminates

- `statusCode = Number(config.statusCode ?? 500)`. It must be an **integer from 400 to 599** (`isValidErrorStatus`), exactly what AppServer's validation accepts. Anything else (e.g. 399, 600, 450.5, "abc") → warn and return false (no-op). Numeric strings such as `"503"` are accepted.
- Body: `config.body` if set, else `{success:false, message: config.message ?? "Simulated error", chaosRule:"error"}`.
- Sent as `res.status(code).json(body)`. Endpoint `responseHeaders` are not applied.

#### network (`rules/network/networkRule.js`): dispatches on `config.type`

| `type` | Config | Behavior | Returns |
|---|---|---|---|
| `timeout` | `ms` (default 0) | Optionally waits `ms` (via `chaosWait`, slot released), then `req.socket?.destroy()`. No HTTP response; the client sees a reset or hang-up. | `true` |
| `packetLoss` | `drop` (default true) | `drop` false → no-op (false). Otherwise `res.set("Connection","close").status(200).end()`, an empty 200. | `true` |
| `reset` | none | `req.socket?.destroy()` immediately | `true` |
| anything else or missing | none | warn | `false` |

For `timeout` and `reset`, the chaos middleware stops the pipeline on the `true` return (the mock handler never runs), and the request is logged from `close` with `aborted:true`, `statusCode:0`, `chaosRules:["network", ...]`.

#### rateLimit (`rules/rateLimit/rateLimitRule.js`): conditional terminate

Counters use the atomic `incrementWithExpiry` (Lua). The key format is `ratelimit:<scope>:<scopeId>:<window>`.

| `config.type` (default `requestsPerSecond`) | Limit field (default) | Key | TTL |
|---|---|---|---|
| `requestsPerSecond` | `requestsPerSecond` (10) | `ratelimit:project:<projectId>:<unixSecond>` | 2 s |
| `burstLimit` | `burstLimit` (50), `windowSeconds` (10) | `ratelimit:project-burst:<projectId>:<floor(now/(windowSeconds*1000))>`. A **fixed** window aligned to multiples of `windowSeconds` (the code comment now says so). | `windowSeconds+1` |
| `perEndpoint` | `requestsPerSecond` (5) | `ratelimit:endpoint:<endpointId>:<unixSecond>` | 2 s |
| `perApiKey` | `requestsPerSecond` (20) | `ratelimit:apikey:<pk_…>:<unixSecond>`, with the key from `req.path.split("/")[1]` | 2 s |
| unknown | none | warn → false | none |

- Below the limit, it sets `X-RateLimit-Limit` and `X-RateLimit-Remaining` and returns `false`. This is not recorded as chaos.
- Over the limit, `send429` sets `Retry-After: config.retryAfterSeconds ?? 1`, `X-RateLimit-Limit`, `X-RateLimit-Remaining: 0` and `X-RateLimit-Type`, then sends `429 {success:false, message: config.message ?? "Too many requests — rate limit exceeded", chaosRule:"rateLimit", limitType, limit, current, retryAfter}` and returns `true`.
- The `project` and `project-burst` counters are shared by every endpoint in the project, even when the rule is configured at endpoint scope. This is by design: `perEndpoint` is the per-endpoint variant.

#### payload (`rules/payload/payloadRule.js`): terminates

- The rule resolves the endpoint body with `resolveEndpointBody(req)` (template + path params + request context) and uses `getEndpointStatus(endpoint)`.
- `config.type` must be in `PAYLOAD_TYPES`, otherwise no-op.
- Endpoint `responseHeaders` are applied first (mutated success response). `sendRaw(res, status, contentType, body)` (`res.status().set("Content-Type", ct).end(body)`) sets Content-Type afterwards, so the corruption's content type wins.

| `type` | Config | Output |
|---|---|---|
| `malformedJson` | none | `corruptJson` tries 5 corruptions of `JSON.stringify(body)` in random order (cut to 60%; remove a trailing `}`; unquote the first key; double the first `:`; insert `@@##` at char 5) and returns the first result that **fails** `JSON.parse`; if all leave valid JSON, it appends `@@##`. The output is therefore always invalid JSON, including for `{}` and primitive bodies. Sent as `application/json`. |
| `truncatedBody` | `percentage` (40) | The first `percentage`% of the JSON string, sent as `application/json` |
| `emptyResponse` | none | `res.status(status).end()` with no body |
| `wrongContentType` | `contentType` (random from `text/html`, `text/plain`, `application/xml`, `application/octet-stream`, `multipart/form-data`) | Valid JSON text with the wrong Content-Type |
| `oversizedPayload` | `sizeKb` (500, clamped 1-1024; 500 if not finite) | `res.json({...body, __chaos_padding: "x".repeat(kb*1024)})`. An array or primitive body is wrapped as `{data: body, __chaos_padding}` instead of being spread into index keys. |

#### dataSchema (`rules/dataSchema/dataSchemaRule.js`): terminates (when the type is valid)

The rule resolves the body (`resolveEndpointBody`), transforms it, applies the endpoint `responseHeaders`, and sends `res.status(getEndpointStatus(endpoint)).json(corrupted)`. Unknown type → no-op.

| `type` | Config (default) | Transform |
|---|---|---|
| `nullFields` | `ratio` (0.5) | Recursively sets each primitive leaf to `null` with probability `ratio` |
| `wrongTypes` | `ratio` (0.5) | Recursively, with probability `ratio`: string → random int 0-99998; number → 8-char alphanumeric; boolean → `"true"`/`"false"`; null → uuid |
| `missingFields` | `count` (1) | Deletes up to `count` random **top-level** keys. Objects only; arrays and primitives are unchanged. |
| `extraFields` | `count` (2) | Adds the first `count` of `__debug_id`, `__internal_flag`, `__legacy_ref`, `__chaos_injected`, `__deprecated_field`, `__temp_token`, so at most 6. Objects only. |
| `staleData` | `staleDays` (7) | Recursively sets keys named `createdAt`, `updatedAt`, `timestamp`, `date`, `lastModified`, `modified_at` to `now - staleDays` (ISO). Numeric `version`, `v`, `__v`, `etag` and `revision` are decremented by 1-5 (floor 0). |

The rule is recorded as injected even when the transform changed nothing.

#### availability (`rules/availability/availabilityRule.js`)

| `type` | Config (default) | Behavior | Terminates |
|---|---|---|---|
| `serviceDown` | `message` | `503 {success:false, message: message ?? "Service unavailable — simulated outage", chaosRule:"availability", type:"serviceDown"}` | yes |
| `circuitBreaker` | `failureThreshold` (5), `cooldownSeconds` (30), `triggerOnStatus` (`[500,502,503,504]`); non-positive/invalid numbers fall back to the defaults | See below. Runs **first** in the engine. | when open / half-open busy |
| `partialOutage` | `affectedPaths` (required non-empty array), `message` | If `req.mockPath` equals a listed path or starts with `p + "/"` (case-sensitive) → `503 {…, type:"partialOutage", affectedPath}`. Otherwise no-op. | when matched |
| unknown | none | warn | no |

Circuit breaker (`circuitKeys(rule, req)`): a **project-scope** rule keeps one circuit per project (`<id>` = `<projectId>`, same key names as before); an **endpoint-scope** rule gets its own circuit (`<id>` = `<projectId>:endpoint:<endpointId>`).

| Key | Meaning |
|---|---|
| `circuit:failures:<id>` | failures counted while closed (`incrementWithExpiry`, TTL `cooldownSeconds*2`) |
| `circuit:state:<id>` | `"open"` while tripped, `EX cooldownSeconds` |
| `circuit:half-open:<id>` | set on trip, `EX cooldownSeconds + 300`; after the open key expires, the next request is a trial |
| `circuit:probe:<id>` | `SET NX EX 30`: only one trial request at a time |

1. `MGET state, half-open`. `state == "open"` → `503 {success:false, message:"Circuit breaker open — service is unavailable", chaosRule:"availability", type:"circuitBreaker", retryAfter: ttl>0 ? ttl : cooldownSeconds}` (no Retry-After header), terminating.
2. Half-open → try to claim the probe slot. Lost → `503 {…, message:"Circuit breaker half-open — trial request in progress", type:"circuitBreaker", state:"half-open", retryAfter:1}`, terminating. Won → this request is the trial.
3. Otherwise (closed, or the trial) it returns `false` and listens to `finish` and `close` once:
   - `finish` with a status in `triggerOnStatus`: closed → count a failure; at `failureThreshold` → trip (MULTI: `SET state open EX cooldown`, `SET half-open`, `DEL failures`, `DEL probe`). Trial → trip again immediately.
   - `finish` with any other status: closed → nothing; trial → close the circuit (`DEL half-open, failures, probe`).
   - `close` without `finish` (client abort / network chaos): inconclusive; a trial just frees the probe slot.
   - The bookkeeping promise has a `.catch`, so a Redis failure there is logged and can never become an unhandled rejection.
- Because the breaker runs first, its listener sees whatever response the request ends with, including chaos-injected 5xx from error/authFail/payload/dataSchema/serviceDown.

#### consistency (`rules/consistency/consistencyRule.js`): terminates (when the type is valid)

Every sub-type resolves the body itself (`resolveEndpointBody`) and uses `getEndpointStatus`. Success-shaped responses apply the endpoint `responseHeaders`; the raceCondition 409 does not.

| `type` | Config (default) | Behavior |
|---|---|---|
| `outOfOrder` | `queueSize` (5; non-positive/invalid → 5) | Uses the key `consistency:queue:<projectId>:<endpointId>`. One **MULTI**: `LRANGE 0 queueSize-1`, `RPUSH` the current body, `LTRIM -queueSize -1`, `EXPIRE 300`. If the queue was empty, it sends the real body; otherwise it sends a **random earlier body**. The status is the endpoint's. |
| `duplicate` | none | `res.status(endpoint status)` with headers `X-Chaos-Duplicate: true` and `X-Delivery-Count: 2`, and body `{__chaos_type:"duplicate", __delivery_count:2, responses:[body, body]}` |
| `raceCondition` | `minDelayMs` (50), `maxDelayMs` (300) | Uses the key `consistency:inflight:<projectId>:<endpointId>`. Atomic claim `SET key <uuid> EX 5 NX`. Not claimed → `409 {...body, __chaos_type:"raceCondition", __conflict:true, __message:"Conflict detected — another request was in progress"}` (array/primitive bodies are wrapped as `{data: body, ...}`). Claimed → wait a random delay in [min,max] via `chaosWait`, release the flag with a compare-and-delete Lua script (only if the value is still this request's uuid), and send the real body with the endpoint status. |

---

## 7. Templating (`src/modules/templating/resolveTemplate.js`)

`resolveTemplate(template, pathParams = {}, context = {})` walks the template recursively:
- strings are resolved;
- arrays are mapped;
- for plain objects, values are resolved but keys are not;
- other primitives (numbers, booleans, null) pass through unchanged.

`context` is `{query, headers, body}`; callers build it with `buildTemplateContext(req)` (`modules/templating/endpointResponse.js`). Called without a context (old two-argument form), request tokens are simply left untouched.

### 7.1 Tokens

Canonical syntax is `{{params.<name>}}` and `{{faker.<path>}}`. Token grammar: `{{<source>.<path>}}`, no spaces inside the braces.

| Token | Source | Path rules | Value |
|---|---|---|---|
| `{{faker.<path>}}` | faker v10 instance (default English locale) | letters and dots only, e.g. `person.fullName` | The dotted path is walked from `faker`; a function is called **with no arguments** (unbound, as before). Namespaces (`{{faker.person}}`) and invalid paths are left unresolved. No arguments: `{{faker.number.int(10)}}` stays literal. |
| `{{params.<name>}}` | `req.pathParams` | `[a-zA-Z0-9_]+` | Always a **string**; a wildcard param (array) is comma-joined, as before. |
| `{{query.<path>}}` | `req.query` | dotted, own properties only | string, or an array for a repeated key (Express 5 "simple" query parser) |
| `{{headers.<name>}}` | `req.headers` | case-insensitive (lower-cased), e.g. `{{headers.X-Request-Id}}` | string |
| `{{body.<path>}}` | `req.body` (JSON or urlencoded, 64 kb limit) | dotted, own properties only | any JSON value |

Request sources only follow **own** properties, so `{{body.constructor}}` or `{{query.__proto__}}` stay literal. A missing value (`undefined`/`null`) leaves the token unchanged.

### 7.2 Typing

- **Exactly one token** (the whole string is the token): the raw value is returned. `"{{faker.number.int}}"` → number, `"{{faker.datatype.boolean}}"` → boolean, `"{{body.user}}"` → object. Faker results that are not plain strings/numbers/booleans (Date, bigint, arrays) keep the old `String()` form, so the output is always JSON-serializable. Path params are strings either way.
- **Embedded tokens** (`"id-{{params.id}}"`): string interpolation. Faker and params use `String(value)` (unchanged); request values that are objects/arrays are embedded as `JSON.stringify(value)`.
- Backward compatibility: every template that worked before still resolves; the only visible change is that single faker tokens returning numbers/booleans are now typed, and `{{query.*}}`/`{{headers.*}}`/`{{body.*}}` now resolve instead of staying literal.

Example:

```json
// endpoint.path = "/users/:id", request GET /pk_x/users/42?q=hi
{ "id": "{{params.id}}", "name": "{{faker.person.fullName}}",
  "tags": ["{{faker.word.noun}}", 3], "count": "{{faker.number.int}}",
  "label": "user-{{params.id}}", "bad": "{{faker.nope.x}}", "q": "{{query.q}}" }
// →
{ "id": "42", "name": "Jane Roe",
  "tags": ["ball", 3], "count": 7340162123,
  "label": "user-42", "bad": "{{faker.nope.x}}", "q": "hi" }
```

Templating runs in these places, all through the same context:
- the final handler (`app.js`);
- `payloadRule.js`, `dataSchemaRule.js`, `consistencyRule.js` (via `resolveEndpointBody(req)`).

Each call re-resolves, so faker values differ between calls.

---

## 8. Self rate limit / admission control (`src/middlewares/selfRateLimit.middleware.js`)

`createSelfRateLimit({redis, maxRequests=120, windowSeconds=60, maxInFlight=100})` builds the middleware. The default export is one instance with those defaults.

1. **In-flight cap (per process, global across all clients and projects)**:
   - If `inFlight >= maxInFlight` → `429` with `Retry-After: 1` and `{"success":false,"message":"Server is busy. Please retry shortly."}`.
   - Otherwise it increments the counter **before** awaiting Redis, and releases it once on `res` `"finish"` or `"close"`, or explicitly on rejection.
   - An admitted request gets `req.releaseAdmissionSlot` (the same idempotent release). Chaos latency calls it through `chaosWait` before sleeping (delay, network timeout `ms`, raceCondition wait). A sleeping request does no work, so it no longer holds one of the 100 slots, and one project with slow chaos cannot make every tenant receive "Server is busy". Sleeping requests are still bounded by the per-IP window below (each was charged on admission).
2. **Per-client fixed window**:
   - `clientIp = req.ip || req.socket.remoteAddress || "unknown"`. This uses `X-Forwarded-For` only if `TRUSTED_PROXY_IPS` is configured.
   - Key: `mock:admission:v1:<sha256hex(clientIp)>`.
   - An atomic Lua script `INCREMENT_WITH_EXPIRY` does `INCR`, then `EXPIRE key 60` when the count is 1, and returns `{count, TTL}`.
   - If `count > 120` → `429` with `Retry-After: max(1, ttl || 60)` and `{"success":false,"message":"Too many requests. Please retry later."}`.
3. **Fails closed** on a Redis error: `503` with `Retry-After: 1` and `{"success":false,"message":"Mock service temporarily unavailable"}`.

Other details:
- It sets no `X-RateLimit-*` headers; only the chaos rateLimit rule sets those.
- `/health` and browser CORS preflights are exempt because they are answered earlier.
- Limiter rejections are **not logged**, because there is no projectId yet.
- The limit is per client IP across all projects, not per project or key. The in-flight cap is per process (with several instances, the effective cap is 100 × instances).

---

## 9. Logging

### 9.1 `buildLogDoc(req, res, {aborted})` (`src/modules/logging/buildLogDoc.js`)

| Field | Source | Notes |
|---|---|---|
| `projectId` | `req.projectId ?? null` | string |
| `endpointId` | `req.endpoint?._id ?? null` | string or null (null for 404s and 403 inactive) |
| `method` | `req.method` | |
| `path` | `req.mockPath ?? req.path` | the mock path **without** the `pk_` segment |
| `query` | `req.query ?? {}` | Express 5 parsed query object (not sanitized) |
| `statusCode` | `res.statusCode`, or **`0`** when `aborted` and no headers were sent | `0` = no HTTP response at all (network timeout/reset chaos, or the client hung up before anything was written). An abort after headers went out keeps the sent status. |
| `responseTime` | `Date.now() - req._startTime` | ms, measured from the first app middleware (includes admission control, body parsing and project resolution) to finish/close |
| `aborted` | `true` when logged from `close` without `finish` | **new, additive** boolean; `false` for every complete response |
| `chaosApplied` | `appliedRules.length > 0` | |
| `chaosRules` | `[...new Set(req.appliedChaosRules ?? [])]` | e.g. `["delay","error"]`; only rules actually injected |
| `timestamp` | `new Date().toISOString()` | time of the finish/close event |

`emit.js` adds `id: randomUUID()`. Final payload (same JSON for PUBLISH, LPUSH and XADD):

```json
{ "projectId": "…", "endpointId": "…"|null, "method": "GET", "path": "/users/42",
  "query": {}, "statusCode": 200, "responseTime": 12, "aborted": false,
  "chaosApplied": false, "chaosRules": [], "timestamp": "2026-12-05T10:00:00.000Z",
  "id": "uuid" }
```

### 9.2 `emitRequestLog(req, res)` / `publishRequestLog(req, res, {aborted})` (`src/modules/logging/emit.js`)

`emitRequestLog` is called from `app.js` right after project resolution, and from `projectResolution` itself for a 403 inactive project. It keeps `req._startTime` (or stamps it), guards against double registration, and listens to `res` **`"finish"` and `"close"`**, publishing **exactly once** per request: `finish` → `aborted:false`; `close` first → `aborted: !res.writableFinished` (Node emits `close` after every normal `finish`, which the once-guard ignores).

`publishRequestLog` returns early if `!req.projectId`, builds the payload, and runs **one Redis `MULTI`**:

| Order | Command | Key / channel | Condition |
|---|---|---|---|
| 1 | `ZADD <key> <nowMs> <logDoc.id>` | `project:<projectId>:request-events:24h` | only if `req.endpoint` (matched endpoint) |
| 2 | `ZREMRANGEBYSCORE <key> 0 <now-86_400_000>` | same | only if `req.endpoint` |
| 3 | `EXPIRE <key> 86460` | same | only if `req.endpoint` |
| 4 | `LPUSH <key> <payload>` | `project:<projectId>:request-history` | always |
| 5 | `LTRIM <key> 0 4999` | same (keeps the newest 5000) | always |
| 6 | `EXPIRE <key> 900` | same (15 min idle TTL) | always |
| 7 | `PUBLISH <channel> <payload>` | `project:<projectId>:requests` | always |
| 8 | `XADD fluxmock:request-logs MAXLEN ~ 100000 * log <payload>` | stream `fluxmock:request-logs` | always |

- Per-command errors in the exec results are rethrown and caught. Every error is only `console.error`ed and never affects the response.
- **MockServer does not write logs to Mongo.** There is no `RequestLog` model in this repo.

### 9.3 Stream contract (MockServer → AppServer persistence)

| Item | Value |
|---|---|
| Stream key | `fluxmock:request-logs` (exported as `REQUEST_LOG_STREAM`) |
| Entry ID | `*` (Redis-assigned) |
| Fields | exactly one: `log` = the JSON payload above (identical to the PUBLISHed message, including `id` and `aborted`) |
| Trim | `MAXLEN ~ 100000` on every add (approximate; newest ~100k entries kept) (`REQUEST_LOG_STREAM_MAXLEN`) |
| Atomicity | written in the same `MULTI` as the PUBLISH and history list |
| Consumer | AppServer, via a consumer group (it creates the group and acks entries); MockServer never reads the stream. Requires Redis ≥ 5. |

- Live traffic stays on pub/sub: AppServer `psubscribe("project:*:requests")` → Socket.IO `request:log` to room `project:<projectId>`. AppServer persists from the stream (not from pub/sub), so logs survive AppServer downtime (up to the trim length) and are not duplicated per AppServer instance.
- On `join:project`, AppServer reads `LRANGE project:<pid>:request-history 0 4999`, keeps entries younger than 900 s, and emits `request:history`.
- AppServer's `projects.service.js` reads `project:<pid>:request-events:24h` for the 24-hour request count.

### 9.4 What gets logged

| Response | Logged? |
|---|---|
| Normal mock | logged |
| Endpoint 404 | logged (`endpointId:null`, not counted in the 24h ZSET) |
| Chaos-terminated response | logged |
| `packetLoss` | logged as 200 with `["network"]` |
| `network` timeout/reset | **logged** from `close`: `aborted:true`, `statusCode:0`, `["network"]` |
| Client hung up before the response finished | logged from `close`: `aborted:true`, `statusCode` 0 (or the sent status if headers were out) |
| Error-handler 500 after project resolution | logged |
| 403 inactive project | **logged** (`projectId` known, `endpointId:null`) |
| Plain `OPTIONS` (no `Access-Control-Request-Method`) | logged like any method |
| Browser CORS preflight | not logged (answered by cors before the pipeline) |
| Rate-limiter 429/503 | not logged (no project resolved yet; cannot be attributed) |
| 400 bad key / 404 unknown project | not logged (no project to attribute to) |
| body-parser 400/413 | not logged (body parsing runs before project resolution) |

---

## 10. Models (Mongo mirrors)

All three connect to DB `fluxmock` (`buildMongoUri(MONGODB_URI)`, i.e. `<MONGODB_URI hosts>/fluxmock[?query]`), shared with AppServer. MockServer only reads, with `findOne`/`find` + `.lean()`.

### 10.1 Project: `src/models/Project.js` → collection `projects` (named export `Project`)

| Field | Type | Constraints |
|---|---|---|
| `userId` | ObjectId ref `User` | required |
| `projectName` | String | required, trim |
| `projectType` | String | enum `proxy`/`mock`/`tunnel`, required, default `mock` |
| `isActive` | Boolean | required, default `true` |
| `projectKey` | String | required, unique, index |
| `createdAt`/`updatedAt` | Date | timestamps |

MockServer reads only `_id isActive updatedAt` (`projectResolution:38`).

### 10.2 Endpoint: `src/models/Endpoint.js` → collection `endpoints` (default export)

| Field | Type | Constraints |
|---|---|---|
| `projectId` | ObjectId ref `Project` | required, index |
| `method` | String | required, uppercase, enum `GET`, `POST`, `PUT`, `PATCH`, `DELETE`, `HEAD`, `OPTIONS` |
| `path` | String | required, trim, maxlength 512 |
| `statusCode` | Number | default 200, min 100, max 599 |
| `responseHeaders` | Map of String | default `{}` |
| `responseBodyTemplate` | Mixed | default `{}` |
| `isActive` | Boolean | default true |
| timestamps | | |

Index: unique `{projectId:1, method:1, path:1}`.

### 10.3 ChaosRuleSet: `src/models/ChaosRule.js` → collection `chaosrulesets` (model name `ChaosRuleSet`, default export; also exports `RULE_TYPE`)

Set document:
- `projectId` (ObjectId ref Project, required, index)
- `endpointId` (ObjectId ref Endpoint, default `null`; null means project scope)
- `rules` (array of subdocs, default `[]`)
- timestamps

Unique index `{projectId:1, endpointId:1}`, so there is one set per scope. A `pre('validate')` hook rejects duplicate `ruleType` within a set by **throwing** (Mongoose 9 style, no `next`).

Rule subdoc (with `_id`, timestamps):

| Field | Type | Constraints |
|---|---|---|
| `ruleType` | String | required, enum `delay`, `error`, `rateLimit`, `authFail`, `payload`, `dataSchema`, `network`, `availability`, `consistency` |
| `probability` | Number | default 1.0, min 0, max 1 |
| `config` | Mixed | default `{}` |
| `isEnabled` | Boolean | default true |

### 10.4 Diff vs `AppServer/src/models/`

| Model | Difference |
|---|---|
| `ChaosRule.js` | **Byte-identical, ignoring whitespace**, including the Mongoose 9 hook fix (B23), which both repos apply identically. |
| `Endpoint.js` | **Identical.** |
| `Project.js` | Schema-equivalent. AppServer exports `PROJECT_TYPES` and uses it for the enum; MockServer inlines the same array and adds a "read-only mirror" comment. |
| `RequestLog.js` | AppServer only. Collection `requestLogs`, a time-series collection (`timeField: timestamp`, `metaField: projectId`, granularity `seconds`, `expireAfterSeconds` 30 days). Fields: `projectId`, `endpointId`, `method`, `path`, `statusCode`, `responseTime`, `chaosApplied`, `chaosRules[]`, `timestamp`. AppServer writes it from the `fluxmock:request-logs` stream payload (section 9.3). |
| `User.js` | AppServer only (collection `users`). |
| `index.js` | AppServer only (barrel). |

Neither the readme nor the code define `priority` or `schedule` fields on rules. The ChaosRule `pre('validate')` hook used the callback style `function(next){…}`; on Mongoose 9.12.2 that made **every** `validate()`/`save()` fail with `next is not a function` (verified). It now throws on a duplicate and returns normally otherwise (B23). MockServer never validates or saves, so this mattered for AppServer; the mirror is kept identical.

---

## 11. Tests (`tests/`, run with `npm test` → `node --test`)

No test needs Mongo or Redis. `tests/helpers/fakeRedis.js` provides an in-memory subset of ioredis (strings, `SET NX/EX`, `MGET`, MULTI with list/zset/publish/xadd, and the Lua scripts MockServer uses, recognised by their text) plus `patchRedisClient()`, which shadows the methods of the shared lazy ioredis client so it never connects. The runtime cache uses its own seam, `__setRuntimeCacheClientForTests`. The helper is not matched by `node --test`'s file patterns.

| File | Covers |
|---|---|
| `chaosEngine.test.js` | delay waits; error 503 terminates; network timeout dispatch |
| `chaosLogging.test.js` | `req.appliedChaosRules` accounting + `buildLogDoc` (probability 0, never-reached rules, no-op rules, recorded before `res.json`) |
| `chaosRules.test.js` | circuit breaker: counts chaos-injected 5xx even when listed after `error`, opens, half-open single trial, closes on success; bookkeeping failure is caught (no unhandled rejection); endpoint-scope keys. raceCondition `SET NX` + owner-only release + array wrapping. Endpoint headers on dataSchema/duplicate but not on error. Atomic rateLimit counter TTL. malformedJson always invalid. authFail default `expiredToken` |
| `endpointMatcher.test.js` | static beats param in either insertion order; param beats wildcard; method/inactive filtering; malformed percent-encoding; invalid legacy pattern skipped |
| `errorHandler.test.js` | body-parser 400/413 JSON; generic 500 without internals; 4xx message kept; headers-sent → socket destroyed |
| `errorRule.test.js` | 400-599 accepted (419, 420, 499, 509, 599 …); 399/600/non-integers no-op; `"503"` and the 500 default |
| `mongoUri.test.js` | `buildMongoUri`: bare, trailing slash, query string (srv + replica set), existing DB path replaced, default DB + trim |
| `pipeline.test.js` | the real Express app over HTTP (cache pre-filled, Redis faked): specificity + typed tokens + `{{query.*}}`; endpoint headers; network reset → no mock handler, logged `aborted`/0 + one stream entry; chaos middleware does not call `next()`; plain OPTIONS reaches an OPTIONS endpoint and preflight gets 204 unlogged; 403 inactive logged; malformed/oversized body → JSON 400/413; `parseCorsOrigins` |
| `requestLog.test.js` | one log per request on finish; close-only → `aborted:true`, `statusCode:0`; abort after headers keeps status; double registration; no projectId; exact `XADD fluxmock:request-logs MAXLEN ~ 100000 * log <payload>` |
| `runtimeCache.test.js` | cached `[]` is a hit; malformed JSON → miss + DEL; version bump during rebuild → retry, newest data cached |
| `selfRateLimit.test.js` | per-client limit + Retry-After; in-flight reservation and release on close; fail-closed 503; chaos delay releases the slot (another tenant admitted while it sleeps, no double release) |
| `templating.test.js` | typed single faker tokens; embedded interpolation; params stay strings; unresolved/namespace/args left literal; query/headers/body tokens; prototype safety; no context → literal |

Not covered: `resolver.js` scope merging, cache-miss Mongo paths (no Mongo in tests), the remaining payload/dataSchema sub-types in detail, and anything against a real Redis (e.g. actual `XADD` trimming).

---

## 12. Cross-repo contract summary

| Contract | Detail | Writer | Reader |
|---|---|---|---|
| Mongo DB | `fluxmock`, URI built by `buildMongoUri()` (DB name inserted before any `?query`) | both | both |
| `projects` | Project schema (section 10.1) | AppServer | MockServer (`projectKey` → `_id`, `isActive`, `updatedAt`) |
| `endpoints` | Endpoint schema (section 10.2) | AppServer | MockServer (`{projectId, isActive:true}`) |
| `chaosrulesets` | one doc per `(projectId, endpointId\|null)` | AppServer | MockServer |
| `requestLogs` | time-series log docs | AppServer (from the `fluxmock:request-logs` stream) | AppServer analytics |
| Redis cache values | `project:key:<pk>`, `project:endpoints:<pid>`, `chaos:rules:project:<pid>`, `chaos:rules:project:<pid>:endpoint:<eid>`. Each is a `{"version":n,"data":…}` envelope with `EX 300`. | **MockServer only** | MockServer |
| Redis version keys | `cache:version:project-key:<pk>`, `cache:version:endpoints:<pid>`, `cache:version:chaos:<pid>`, `cache:version:chaos:<pid>:endpoint:<eid>` | AppServer (`INCR`) | MockServer (`GET`, and inside the Lua CAS) |
| Invalidation | AppServer `MULTI INCR version + DEL key`. **No pub/sub invalidation channel.** | AppServer | n/a |
| Log pub/sub (live) | `PUBLISH project:<projectId>:requests <json>` | MockServer | AppServer `psubscribe project:*:requests` → Socket.IO `request:log` |
| Log stream (persistence) | `XADD fluxmock:request-logs MAXLEN ~ 100000 * log <json>` (same MULTI, same payload) | MockServer | AppServer consumer group → `requestLogs` |
| Log history | `LPUSH project:<pid>:request-history` (trimmed to 5000, `EXPIRE 900`) | MockServer | AppServer socket `join:project`. AppServer also DELs it on project invalidation or delete. |
| 24h counter | `ZADD project:<pid>:request-events:24h <ms> <uuid>` (pruned to 24h, `EXPIRE 86460`), matched endpoints only | MockServer | AppServer projects service (and DEL on delete) |
| Log payload | `{projectId, endpointId, method, path, query, statusCode, responseTime, aborted, chaosApplied, chaosRules, timestamp, id}` (`timestamp` ISO; `path` without pk; `aborted` additive boolean; `statusCode` 0 = no HTTP response was sent) | MockServer | AppServer (`request:log` socket event as-is; `RequestLog` persists the schema fields) |
| Chaos config | shapes validated by AppServer zod (`chaosRules.validation.js`); runtime defaults in section 6.4 | AppServer | MockServer |
| Runtime-only Redis keys (MockServer-internal) | `mock:admission:v1:<sha256(ip)>`; `ratelimit:{project\|project-burst\|endpoint\|apikey}:<id>:<window>`; `circuit:{failures\|state\|half-open\|probe}:<pid>[:endpoint:<eid>]`; `consistency:queue:<pid>:<eid>`; `consistency:inflight:<pid>:<eid>` | MockServer | MockServer |

All Redis traffic (cache, limiter, chaos counters, logs) goes through the **one** ioredis client in `config/redis.js`. The `REDIS_URL` must point to the same Redis that AppServer uses (Redis ≥ 5 for the stream).

---

## 13. Known issues, bugs and inconsistencies

Outcome of the bug-fix pass. Each item was re-checked against the code first. Status: **FIXED**, **PARTLY FIXED**, **SKIPPED** (with the reason) or **NOT A BUG**. The original issue text is kept so the history stays readable. SYSTEM_APPMAP §7 cross-references: S3 → B1/B19, S5 → B2/B3/B4, S6 → B6, S7 → B8/B11, S11 → B5/B21.

| ID | Location | Issue | Status |
|---|---|---|---|
| B1 | `networkRule.js` + `chaosRuleResolution.middleware.js` | After `timeout`/`reset` destroyed the socket, `res.headersSent` was false, so `next()` ran the mock handler against a dead socket (the engine's `true` was ignored), and no `"finish"` fired, so these injections never reached logs or analytics. | **FIXED.** The middleware stops on `terminated === true` or when the response/socket is over. `emit.js` listens to `finish` **and** `close` and logs once; a destroyed connection is logged with `aborted:true`, `statusCode:0`, `chaosRules:["network"]` (sections 6.1, 9). |
| B2 | `availabilityRule.js` | The async circuit-breaker `finish` listener did Redis calls with no try/catch: a Redis failure was an unhandled rejection that could crash the process. | **FIXED.** Bookkeeping runs in `recordCircuitOutcome(...).catch(log)`; counters are atomic (Lua) and the trip is one MULTI. Tested. |
| B3 | `server.js` | `redisClient.ping()` had no `.catch` (unhandled rejection if Redis was down at boot); the `.catch` on `connectDB()` was dead code. | **FIXED.** `ping()` has a `.catch` that logs; `connectDB()` is awaited (it exits itself on failure); listen errors are logged and exit 1. |
| B4 | `errorHandler.middleware.js`, `app.js` | No error handler: thrown errors and body-parser errors returned Express's HTML page with a stack trace outside production. | **FIXED.** `errorHandler` is implemented and mounted last: JSON `{success:false, message}`, body-parser 400/413 with fixed messages, other 4xx keep their message, every 5xx is a generic `"Internal server error"`, never a stack; headers-sent → socket destroyed. |
| B5 | `app.js` | `cors()` with `preflightContinue:false` ended **every** `OPTIONS` request with 204, so OPTIONS endpoints were unreachable and never logged. A single `CORS_ORIGIN` blocked other browser origins. | **FIXED.** Only real browser preflights (`OPTIONS` + `Access-Control-Request-Method`) are answered by cors (204, not logged); any other OPTIONS continues to the pipeline and can match an OPTIONS endpoint (404 if none). `CORS_ORIGIN` is a comma-separated list; `*` reflects any origin. A project's OPTIONS endpoint cannot answer a browser preflight (by design: preflights must carry MockServer's CORS headers). |
| B6 | `selfRateLimit.middleware.js` | The per-process in-flight cap (100) was held during chaos delays (delay, network timeout `ms`, raceCondition wait): one slow project could make every tenant get "Server is busy" 429s. | **FIXED.** `req.releaseAdmissionSlot` is exposed; `chaosWait` releases the slot before sleeping. Sleeping requests stay bounded by the per-IP window. The cap remains per process (documented). |
| B7 | `engine.js` vs `availabilityRule.js` | `availability` ran after `error`/`authFail`/`payload`/`dataSchema`, so chaos-injected 5xx never reached the circuit breaker; the circuit was per project even for endpoint rules; "half-open" was not implemented. | **FIXED.** The engine runs `availability:circuitBreaker` first (fail fast; its listener sees every final status). Real half-open: one trial request (SET NX probe), failed trial re-opens, successful trial closes. Endpoint-scope rules get per-endpoint circuits; project-scope keys are unchanged. |
| B8 | `errorRule.js` vs AppServer validation | AppServer accepts any status 400-599; MockServer silently no-op'd codes outside a hard-coded allowlist (419, 420, 499, 509, 520-599 …). | **FIXED.** Any integer 400-599 is injected; anything else is a warned no-op. Tested. |
| B9 | `authRule.js` | Rules with a missing `failureType` were a silent no-op (AppServer's zod default is `expiredToken`). | **FIXED.** Missing → `expiredToken`. An invalid explicit value is still a warned no-op. |
| B10 | `endpointResolution.middleware.js` | Endpoints matched in Mongo natural order, first match wins: `/users/:id` could shadow `/users/me`. | **FIXED.** `compareEndpointSpecificity` sorts static > static+param > param > optional > wildcard per segment, then more segments, then path text and `_id`: deterministic. Tested. |
| B11 | `payloadRule.js`, `dataSchemaRule.js`, `consistencyRule.js` | Rule-generated responses ignored `endpoint.responseHeaders`. | **FIXED** for rules that mutate the success response (payload, dataSchema, consistency outOfOrder/duplicate/raceCondition success) via `applyEndpointHeaders`. Deliberately **not** applied to injected errors (authFail, error, rateLimit 429, availability 503, raceCondition 409). |
| B12 | `rateLimitRule.js` | `INCR` + `EXPIRE` non-atomic; `burstLimit` comment said "rolling"; project counters shared across endpoints for endpoint-scoped rules. | **FIXED** (atomic `incrementWithExpiry` Lua; comment now says fixed window). Shared project counters: **NOT A BUG** (by design; `perEndpoint` is the per-endpoint variant). |
| B13 | `consistencyRule.js` | raceCondition used GET-then-SET (racy) and deleted the flag unconditionally; `{...body}` spread arrays into index keys; outOfOrder's LRANGE/RPUSH/LTRIM/EXPIRE were not atomic. | **FIXED.** `SET key <uuid> EX 5 NX`, compare-and-delete release, array/primitive bodies wrapped as `{data}`, outOfOrder in one MULTI. |
| B14 | `payloadRule.js` | `malformedJson` could emit valid JSON (e.g. for `{}`); `oversizedPayload` spread array/string bodies. | **FIXED.** Strategies are tried until the output fails `JSON.parse` (fallback appends `@@##`); non-object bodies are wrapped as `{data}`. Tested. |
| B15 | `resolveTemplate.js` | Values always stringified; faker without arguments; no request variables; `{{faker.definitions}}` → `"[object Object]"`. | **PARTLY FIXED.** A string that is exactly one token returns the raw value (typed numbers/booleans); `{{query.*}}`, `{{headers.*}}`, `{{body.*}}` added; faker namespaces stay unresolved. **SKIPPED:** faker arguments (`{{faker.number.int(10)}}`) — new syntax, a feature, not a bug. |
| B16 | `endpointResolution.middleware.js` | A malformed percent-encoding made `decodeURIComponent` throw inside `match`, logged as "invalid route pattern" for every endpoint, then 404. | **FIXED.** `safeDecode` falls back to the raw segment; compile errors and match are separated, so the warning only appears for really invalid patterns. |
| B17 | `app.js` | Unreachable 404 branch in the final handler; redundant try/catch wrapper around `endpointResolver`. | **FIXED** (wrapper removed; Express 5 forwards async errors). The 404 branch is kept as a documented defensive guard. |
| B18 | `buildLogDoc.js`, `emit.js` | Stale comments: `_startTime` was not stamped "before middlewares"; emit.js claimed to be called from the final handler. | **FIXED.** `_startTime` is now stamped by the first middleware (so `responseTime` includes admission and project lookup, as the comment said); comments rewritten. |
| B19 | `emit.js` | Rejected requests (limiter 429/503, 400 bad key, 404 unknown project, 403 inactive, body-parser errors) were never logged. | **PARTLY FIXED.** 403 inactive is logged (projectId known). **SKIPPED** for the others: they happen before a project is resolved, so there is no `projectId` to attribute them to (and the Redis keys are per project). Documented in 9.4. |
| B20 | `projectResolution.middleware.js`, `runtimeCache.service.js` | No negative caching: every unknown but well-formed `pk_…` key hits Mongo. | **SKIPPED.** Caching misses would need AppServer to invalidate on project creation (a cross-repo contract change), or newly created projects would 404 for up to the TTL. Mitigated by the 120/min per-IP limiter. |
| B21 | `mongo.js` | DB name appended by string concatenation: a trailing `/`, a path, or a query string (`mongodb+srv://…/?retryWrites=true`) produced a wrong URI. | **FIXED.** `buildMongoUri()` inserts `/fluxmock` before the query string, tolerates a trailing slash and replaces an existing DB path. Tested. (AppServer `config/db.js` is fixed by the AppServer agent.) |
| B22 | `ApiError.js` | `Error.captureStackTrace(this, this,constructor)` typo; comma-chained assignments. | **FIXED.** |
| B23 | `models/ChaosRule.js` | Callback-style `pre('validate', function(next))` under Mongoose 9. | **FIXED** (verified real: on Mongoose 9.12.2 **every** `validate()` failed with `next is not a function`). The hook now throws instead of calling `next`; the same edit is applied in AppServer to keep the mirror identical. |
| B24 | `Endpoint.js` + `app.js` | Endpoint `statusCode` may be 100-199, which `res.status(1xx).json()` cannot send as a final response; 204/304 drop the body. | **FIXED** for 1xx: `getEndpointStatus` serves 200 with a warning. 204/304 dropping the body: **NOT A BUG** (HTTP semantics). |
| B25 | `package.json` | Unused dependencies (socket.io, bullmq, undici, winston, luxon, cloudinary); unused `CLOUDINARY_*` env; `cookie-parser` with no consumer; unused `ApiResponse`/`asyncHandler`. | **SKIPPED.** They belong to the planned stub modules (realtime, workers, proxy, logger); removing them is a product decision, out of scope for a bug-fix pass. Documented in the readme. |
| B26 | `config/redis.js` | One client for cache and chaos with `maxRetriesPerRequest: 3` adds latency during Redis blips before the 503. | **SKIPPED.** Tuning, not a correctness bug; changing retry behaviour affects every Redis path and needs load testing. |
| B27 | `projectResolution.middleware.js` | `projectType` ignored; proxy/tunnel projects are served as plain mocks. | **SKIPPED.** Proxy/tunnel are unbuilt features (`proxy/*` stubs). |

---

## 14. Readme vs reality

`readme.md` was rewritten in the bug-fix pass to describe the code. These are the claims of the **old** readme that were wrong, and how the new readme handles them:

| Old readme claim | Reality (now stated in the readme) |
|---|---|
| "streaming realtime logs through Socket.IO" | MockServer runs no Socket.IO (`realtime/*` are stubs). It publishes logs to Redis (`project:<pid>:requests` + stream `fluxmock:request-logs`); AppServer does the Socket.IO fan-out and Mongo persistence. |
| "chaos rules are loaded from Redis" | Redis is a 300 s versioned read-through cache with a Mongo fallback (section 5). |
| "the route matching layer should identify the endpoint", `modules/router/*` | Implemented in `endpointResolution.middleware.js` (most specific pattern first). `router/*` are stubs. |
| "logs are recorded in src/modules/logging" | Logs go only to Redis; `sanitize.js` is a stub, so the logged `query` is not redacted. |
| Folder tree with `modules/apiKeyResolution/`, `public/temp/`, one model, three middlewares | Tree replaced with the real one (three models, five middlewares, `services/runtimeCache.service.js`, stubs marked). |
| Workers, bullmq, winston, undici, cloudinary as working features | Listed as installed but unused (stubs / planned). |
| Env list of four variables | Also `NODE_ENV`, `TRUSTED_PROXY_IPS`, `DNS_SERVERS`; production requirements; comma-separated `CORS_ORIGIN`; robust `MONGODB_URI` handling. |
| Startup: "Redis connects via redis.js" before listen | Redis is lazy; a non-blocking, caught `ping()` opens it; listen does not wait for Redis. |
| "future runtime routing layer resolves endpoints and chaos logic" | Already implemented. |
| "Module Pattern: routes → controller → service → validation" | Not used in MockServer; the readme now describes the middleware pipeline. |
| "MockServer only reads and serves" | It reads Mongo but **writes Redis** (cache entries, limiter/chaos state, log list/ZSET/stream, PUBLISH). |
| Not mentioned | Admission limiter, 64 kb body limit, `/health`, JSON error handler, template syntax, chaos rule catalog, log payload — all documented now. |
