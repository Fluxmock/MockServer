# MockServer: Application Map

> A detailed map of the `MockServer` repo, the **data plane** of FluxMock. Load this file to get full context without reading the code.
> It describes what the **code** does as of commit `64c046d` ("rate-limiting"). Where the readme disagrees, the code wins; the gaps are listed in section 14.
> All `file:line` references are relative to `MockServer/`.

---

## 1. Purpose, role, stack, running

### 1.1 Role in the 3-repo system

| Repo | Role | Relationship to MockServer |
|---|---|---|
| `AppServer` | Express control plane: auth, projects, endpoints, chaos rules, analytics, Socket.IO | Writes the Mongo source of truth (`projects`, `endpoints`, `chaosrulesets`). Invalidates MockServer's Redis cache by bumping version keys and deleting cache keys. Subscribes to MockServer's log pub/sub, forwards logs to browsers over Socket.IO, and persists them to `requestLogs`. |
| `MockServer` (this repo) | Express data plane | Serves mock traffic at `/pk_<projectKey>/...`. Reads Mongo through a versioned Redis cache, applies chaos rules, and writes the mock response. Publishes one log event per response to Redis. **Never writes Mongo documents.** |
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
| `npm test` | `node --test` | Auto-discovers `tests/*.test.js`. Needs `npm install` first; `node_modules` is not present in this checkout. Tests need no running Mongo or Redis. |

The server needs MongoDB and Redis to run. Redis is effectively mandatory: if it is down, the admission limiter fails closed and every request gets 503 (see section 8).

### 1.4 Environment variables

The loader is `src/config/env.js`. It loads `MockServer/.env` (`env.js:4-6`, `override:false`, `quiet:true`) and then applies defaults (`env.js:11-13`).

| Name | Default | Required | Read at | Purpose |
|---|---|---|---|---|
| `PORT` | `"9000"` | no | `env.js:11`, `server.js:15` | Listen port |
| `REDIS_URL` | `"redis://localhost:6379"` | required when `NODE_ENV=production` (`env.js:20`) | `env.js:12`, `redis.js:4` | ioredis URL |
| `MONGODB_URI` | none | **always** (`env.js:17`) | `mongo.js:7` | Base URI. The DB name is appended: `${MONGODB_URI}/fluxmock` |
| `CORS_ORIGIN` | `"http://localhost:3000"` | required in production (`env.js:21`) | `app.js:21` | A single allowed browser origin, `credentials:true` |
| `NODE_ENV` | none | no | `env.js:19` | `production` switches on the stricter validation |
| `TRUSTED_PROXY_IPS` | none | no | `app.js:16-18` | Comma-separated list passed to `app.set("trust proxy", [...])`. This makes `req.ip` honor `X-Forwarded-For`, which drives per-client rate limiting. |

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
├── readme.md                    partly aspirational overview (gaps in section 14)
├── src/
│   ├── server.js                entry: validate env → import app/mongo/redis → connect Mongo → ping Redis → listen
│   ├── app.js                   Express app + the whole request pipeline + final mock-response handler
│   ├── config/
│   │   ├── constant.js          MONGODB_DB_NAME = "fluxmock"
│   │   ├── env.js               dotenv load, defaults, validateMockEnvironment()
│   │   ├── mongo.js             connectDB(): mongoose.connect(`${MONGODB_URI}/fluxmock`); process.exit(1) on failure
│   │   └── redis.js             single shared ioredis client (lazyConnect, maxRetriesPerRequest 3)
│   ├── middlewares/
│   │   ├── selfRateLimit.middleware.js        admission control: per-process in-flight cap + per-IP fixed window in Redis
│   │   ├── projectResolution.middleware.js    parses /pk_<key>/..., resolves project via cache → Mongo; sets req.projectId, req.mockPath
│   │   ├── endpointResolution.middleware.js   loads active endpoints via cache → Mongo, matches method + path-to-regexp; sets req.endpoint, req.pathParams
│   │   ├── chaosRuleResolution.middleware.js  loads/merges chaos rules, runs the engine, skips the mock handler if a response was sent
│   │   └── errorHandler.middleware.js         [STUB] (no error handler is mounted)
│   ├── models/                  read mirrors of AppServer models (section 10)
│   │   ├── Project.js           named export `Project` → collection "projects"
│   │   ├── Endpoint.js          default export → collection "endpoints"
│   │   └── ChaosRule.js         default export ChaosRuleSet → collection "chaosrulesets"; also exports RULE_TYPE
│   ├── services/
│   │   └── runtimeCache.service.js   versioned Redis read-through cache (keys, Lua CAS write, Mongo fallback)
│   ├── modules/
│   │   ├── chaosEngine/
│   │   │   ├── engine.js        applyChaosRules(): fixed ordering, probability roll, dispatch, tracks req.appliedChaosRules
│   │   │   ├── resolver.js      loadChaosRules(): project + endpoint rule sets, endpoint-overrides-project by ruleType
│   │   │   ├── scheduleCheck.js [STUB] (no scheduling exists)
│   │   │   └── rules/
│   │   │       ├── delay/delay.rule.js                 latency (fixed/range/jitter/percentage); never terminates
│   │   │       ├── authFail/authRule.js                401/403 auth failure presets
│   │   │       ├── error/errorRule.js                  allowlisted 4xx/5xx with custom body
│   │   │       ├── network/networkRule.js              timeout / packetLoss / reset (socket destroy or empty 200)
│   │   │       ├── rateLimit/rateLimitRule.js          simulated 429s (per-second, burst, per-endpoint, per-key)
│   │   │       ├── payload/payloadRule.js              malformed / truncated / empty / wrong content-type / oversized
│   │   │       ├── dataSchema/dataSchemaRule.js        nulls / wrong types / missing / extra / stale fields
│   │   │       ├── availability/availabilityRule.js    serviceDown / circuitBreaker / partialOutage
│   │   │       └── consistency/consistencyRule.js      outOfOrder / duplicate / raceCondition
│   │   ├── logging/
│   │   │   ├── buildLogDoc.js   builds the log event object from req/res
│   │   │   ├── emit.js          on res "finish": Redis MULTI (zset counter, history list, PUBLISH)
│   │   │   └── sanitize.js      [STUB]
│   │   ├── templating/
│   │   │   └── resolveTemplate.js  {{faker.*}} and {{params.*}} substitution, applied recursively
│   │   ├── proxy/forward.js, proxy/recordReplay.js          [STUB] [STUB]
│   │   ├── realtime/socketServer.js, realtime/streamConsumer.js  [STUB] [STUB]
│   │   └── router/cache.js, router/index.js, router/matcher.js   [STUB] [STUB] [STUB]
│   ├── utils/
│   │   ├── ApiError.js          Error subclass {statusCode, data:null, message, success:false, errors}; used only by resolver.js
│   │   ├── ApiResponse.js       {statusCode, data, message, success}; unused
│   │   ├── asyncHandler.js      async wrapper → next(err); unused
│   │   └── logger.js            [STUB]
│   └── workers/
│       ├── chaosMonkey.worker.js       [STUB]
│       ├── logRetention.worker.js      [STUB]
│       └── scheduleEnforcer.worker.js  [STUB]
└── tests/
    ├── chaosEngine.test.js      delay / error / network dispatch
    ├── chaosLogging.test.js     appliedChaosRules accounting + buildLogDoc
    ├── runtimeCache.test.js     envelope validation, malformed eviction, version-race CAS
    └── selfRateLimit.test.js    per-client limit, in-flight reservation, fail-closed
```

The 15 stub files are: `errorHandler.middleware.js`, `scheduleCheck.js`, `logging/sanitize.js`, `proxy/forward.js`, `proxy/recordReplay.js`, `realtime/socketServer.js`, `realtime/streamConsumer.js`, `router/cache.js`, `router/index.js`, `router/matcher.js`, `utils/logger.js`, and the three files in `workers/`. That is 12 in `src/modules`, `src/middlewares` and `src/utils`, plus the 3 workers. Nothing imports any of them.

---

## 3. Boot sequence and request pipeline

### 3.1 Boot (`src/server.js`)

1. `server.js:1-3`: imports `validateMockEnvironment` from `config/env.js`. Importing `env.js` runs dotenv and the defaults. The validation then throws if `MONGODB_URI` is missing, or, when `NODE_ENV=production`, if `REDIS_URL` or `CORS_ORIGIN` came from defaults.
2. `server.js:5-13`: dynamically imports `app.js`, `config/mongo.js` and `config/redis.js` in parallel. The Redis client is built with `lazyConnect: true` (`redis.js:8`), so no socket opens until the first command.
3. `server.js:17`: `connectDB()`, which calls `mongoose.connect(\`${MONGODB_URI}/fluxmock\`)`. On failure it logs and calls `process.exit(1)` (`mongo.js:13-14`). Because of that exit, the `.catch` at `server.js:27` can never run.
4. `server.js:19-21`: `redisClient.ping()` is fired and not awaited, and it has **no `.catch`** (see bug B3). This is the first Redis command, so it triggers the connection.
5. `server.js:23`: `app.listen(PORT)`.

Mongoose `autoIndex` defaults to true, so on connect MockServer runs `createIndexes` for its three mirror models in the shared DB. Index definitions are identical to AppServer's, so this is harmless, but it is a write-side effect.

### 3.2 Exact middleware order (`src/app.js`)

| # | `app.js` line | Middleware | Applies to | Attaches | Short-circuit responses |
|---|---|---|---|---|---|
| 0 | 16-18 | `trust proxy` setting (only when `TRUSTED_PROXY_IPS` is set) | n/a | affects `req.ip` | none |
| 1 | 20-23 | `cors({origin: CORS_ORIGIN, credentials: true})` | all | CORS headers | **Any `OPTIONS` request is answered with 204 and an empty body here** (cors default `preflightContinue:false`). See bug B5. |
| 2 | 25-27 | `GET /health` | `GET`/`HEAD /health` | none | `200 {"status":"ok","service":"MockServer"}`. Bypasses the rate limiter. |
| 3 | 30 | `selfRateLimit` (default instance) | all other requests | `res.once("finish"/"close")` release listeners | `429 {"success":false,"message":"Server is busy. Please retry shortly."}` + `Retry-After: 1` (in-flight cap); `429 {"success":false,"message":"Too many requests. Please retry later."}` + `Retry-After: <ttl>` (per-IP window); `503 {"success":false,"message":"Mock service temporarily unavailable"}` + `Retry-After: 1` (Redis error) |
| 4 | 31 | `express.json({limit:"64kb"})` | all | `req.body` (never used by any handler) | Malformed JSON → 400 and oversize → 413, both through Express's **default HTML** error handler |
| 5 | 32 | `express.urlencoded({extended:true, limit:"64kb"})` | all | `req.body` | 413 the same way |
| 6 | 33 | `cookieParser()` | all | `req.cookies` (unused) | none |
| 7 | 35 | `projectResolver` | all | `req.mockPath`, `req.projectId` | `400 {"success":false,"message":"Invalid or missing project key in URL"}`; `404 {"success":false,"message":"Project not found"}`; `403 {"success":false,"message":"Project is inactive"}` |
| 8 | 41-44 | inline: `emitRequestLog(req,res)` then `next()` | requests that resolved a project | `req._startTime`; a `res.on("finish")` listener | none |
| 9 | 46-52 | inline async wrapper around `endpointResolver` (redundant try/catch) | resolved projects | `req.endpoint`, `req.pathParams` | `404 {"success":false,"message":"Endpoint not found"}` (`endpointResolution.middleware.js:42`) |
| 10 | 54 | `chaosResolutionMiddleware` | matched endpoints | `req.chaosRules`, `req.appliedChaosRules` (set by the engine) | Whatever a terminating chaos rule sends. If `res.headersSent`, the pipeline stops (`chaosRuleResolution.middleware.js:23-26`). |
| 11 | 56-77 | final mock-response handler | everything left | none | `404 "Endpoint not found"` if `!req.endpoint` (`app.js:57-62`). This is unreachable in practice because step 9 already returns 404. |
| n/a | none | **No error-handling middleware** (`errorHandler.middleware.js` is empty) | n/a | n/a | Any `next(err)` falls through to Express 5's default `finalhandler`: an HTML body, status from `err.status`/`err.statusCode` or 500, and the stack trace when `NODE_ENV !== "production"`. |

The task brief described the order as "selfRateLimit → projectResolution → endpointResolution → chaosRuleResolution → engine → template → response → logging". In the code:
- the engine runs **inside** step 10;
- templating runs inside step 11, and also inside the payload, dataSchema and consistency rules;
- logging is **registered** at step 8, before endpoint resolution, and **fires** on `res` `"finish"` after whichever middleware sent the response.

### 3.3 The final mock handler (`app.js:56-77`)

```js
statusCode   = Number(endpoint.statusCode ?? 200)
headers      = endpoint.responseHeaders ?? {}        // plain object (lean() of a Mongoose Map; JSON round-trip from cache)
bodyTemplate = endpoint.responseBodyTemplate ?? {}
resolvedBody = resolveTemplate(bodyTemplate, req.pathParams || {})
for each [k,v] of headers: res.setHeader(k, v)
res.status(statusCode).json(resolvedBody)
```

- The response is always JSON-serialized by `res.json`. A string template becomes a JSON string literal.
- Custom headers are set before `res.json`, so a custom `Content-Type` would survive. AppServer's endpoint validation blocks some "managed" headers (`AppServer/src/modules/endpoints/endpoints.validation.js:67`).
- Chaos rules that build their own response (payload, dataSchema, consistency) **do not** apply `responseHeaders` (bug B11).

### 3.4 What ends up on `req`

| Property | Set by | Type / shape |
|---|---|---|
| `req.mockPath` | projectResolution `:28` | `"/" + segments after the pk_ segment`, e.g. `/users/42`; `"/"` when nothing follows |
| `req.projectId` | projectResolution `:51` | string (ObjectId hex) |
| `req._startTime` | emit.js `:29` | `Date.now()` |
| `req.endpoint` | endpointResolution `:45-49` | lean Endpoint doc (or its cached JSON copy) with `_id` and `projectId` coerced to strings |
| `req.pathParams` | endpointResolution `:50` | `match(...).params`, e.g. `{ id: "42" }`; a wildcard param is an array |
| `req.chaosRules` | chaosRuleResolution `:19` | resolved and enabled rules (normalized, see section 6.2) |
| `req.appliedChaosRules` | engine `:32` and delay rule `:35` | string[] of rule types **actually injected** |

---

## 4. URL format, project key, path and method matching

### 4.1 Project key URL

- The format is `http(s)://<mock-host>/pk_<projectKey-rest>/<mock path...>`. AppServer generates keys as `"pk_" + crypto.randomBytes(16).toString("hex")` (`AppServer/src/modules/projects/projects.service.js:11`). The `pk_` prefix is **part of the stored `projectKey`**.
- Parsing (`projectResolution.middleware.js:21-28`):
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
- Lookup: `Project.findOne({ projectKey }, "_id isActive updatedAt").lean()` (`:35-38`), through the cache (section 5).
- Existence and `isActive` are the only checks. `projectType` (`proxy`/`mock`/`tunnel`) is **ignored**, and every project is served as a mock.

### 4.2 Endpoint matching (`endpointResolution.middleware.js`)

1. Loads **active** endpoints for the project: `Endpoint.find({projectId, isActive:true}).lean()` (`:7-10`), through the cache key `project:endpoints:<projectId>` (`:14-19`). The cache validator only checks `Array.isArray`.
2. Iterates in array order, which is **Mongo natural order** (no sort). The first match wins (`:24-39`).
   - Method: `String(item.method).toUpperCase() === String(req.method).toUpperCase()` (`:25`). Exact only: no HEAD→GET fallback and no ANY method.
   - `if (!item.isActive) continue;` (`:26`). This is redundant with the query filter.
   - Path: `match(item.path, { decode: decodeURIComponent })(req.mockPath || "/")` (`:29`), using path-to-regexp **v8** defaults: case-insensitive (`sensitive:false`), `end:true`, `trailing:true` (an optional trailing slash).
   - v8 syntax supported in `endpoint.path`: named params `:id`, wildcards `*rest` (value is an array of segments), optional groups `{/:id}`. The v6 forms (`:id?`, `(.*)`, `*` without a name) **throw**. Such a throw is caught, logged as `[endpoint] invalid route pattern`, and that endpoint is skipped (`:35-38`). AppServer validates patterns with the same library and version on write (`AppServer/.../endpoints.validation.js:41`).
   - A malformed percent-encoding in the request (for example `%E0%A4%A`) makes `decodeURIComponent` throw inside `match`. That is caught by the same handler and logged misleadingly as "invalid route pattern". The request falls through to 404.
3. No match → `404 {"success":false,"message":"Endpoint not found"}`. This response **is** logged (projectId is set) with `endpointId:null`, but it is not counted in the 24h counter.
4. Match → `req.endpoint = {...doc, _id:String, projectId:String}` and `req.pathParams = result.params || {}`.

Overlapping patterns such as `/users/:id` and `/users/me` are resolved by insertion order, not by specificity (bug B10).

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
| project | `{ projectId: "<hex>", isActive: <bool>, updatedAt: "<ISO>"\|null }` (`projectResolution:13-17`) | `isProjectCacheEntry`: object with string `projectId` and boolean `isActive` (`:6-11`) |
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
3. `await applyChaosRules(rules, req, res)`. The boolean it returns is **ignored**.
4. If `res.headersSent` → return (pipeline ends). Otherwise → `next()`, which goes to the mock handler.
5. Any thrown error → `next(error)` → Express default 500 HTML. This covers, for example, Redis errors inside the rateLimit, availability and consistency rules.

### 6.2 Rule selection (`resolver.js`)

- `getRules(projectId, endpointId)` (`:52-63`): reads through the cache (section 5). The Mongo query is `ChaosRuleSet.findOne({projectId, endpointId: endpointId ?? null}).lean()`, and it returns `ruleSet?.rules ?? []`. Disabled rules are **kept** at this stage.
- `loadChaosRules` (`:65-85`):
  - throws `ApiError(400)` if there is no projectId;
  - loads project-scope (`endpointId=null`) and endpoint-scope sets in parallel;
  - tags each rule with `scope: "project"` or `scope: "endpoint"`;
  - calls `resolveChaosRules([...project, ...endpoint])`.
- `normalizeRule` (`:5-20`): `{_id:String, ruleType, probability:Number(p ?? 1), config: config ?? {}, isEnabled: isEnabled !== false, createdAt, updatedAt, scope}`. A rule without a string `ruleType` is dropped.
- `resolveChaosRules` (`:22-47`):
  - **dedupes by `ruleType`**, keeping the first one seen;
  - an **endpoint-scope rule replaces a project-scope rule of the same type, even if the endpoint rule is disabled**. This is how a disabled endpoint rule suppresses a project rule.
  - After merging, disabled rules are filtered out.
- What does **not** exist: no `priority` field, no schedule or time windows (`scheduleCheck.js` is empty), no environment, header or method targeting, and no conflict resolution beyond "one rule per type". AppServer also enforces one rule per type per scope, in the ChaosRuleSet `pre('validate')` hook. Everything else is decided by the fixed order below.

### 6.3 Execution (`engine.js`)

- `RULE_ORDER` (`:17`) is `delay → authFail → error → network → rateLimit → payload → dataSchema → availability → consistency`. Unknown types sort last (index 99). The sort is stable.
- For each rule (`:40-74`):
  - `!rule.isEnabled` → skip.
  - Probability roll: `Math.random() < Number(probability ?? 1)` (`:11-13`). `1` always fires, `0` never fires, and `NaN` never fires.
  - No handler for the type → warn and skip.
  - Accounting: for non-delay rules, the type is pushed to `req.appliedChaosRules` **before** the handler is awaited. That way a `finish` listener that runs synchronously during `res.json` already sees it. If the handler throws, or returns anything other than `true`, the type is popped again (`:58-67`). The delay rule pushes `"delay"` itself, and only when it actually waits.
  - If the handler returns `true`, the engine logs and returns `true`. **The first terminating rule ends chaos processing.**
- Result: at most one terminating rule fires per request. Non-terminating effects can stack before it: delay, rateLimit headers below the threshold, and the circuit-breaker finish listener. Because of the fixed order, for example, an `error` rule always pre-empts `payload`, `dataSchema`, `availability` and `consistency` when its roll succeeds.

### 6.4 Rules

Each terminating response from these rules is logged with `chaosApplied:true` and `chaosRules` including the type. The only exception is `network` timeout/reset; see bug B1. Config validation on the AppServer side is in `AppServer/src/modules/chaosRules/chaosRules.validation.js:12-30`, and its ranges are noted below where relevant.

#### delay (`rules/delay/delay.rule.js`): never terminates

| Field | Default | Behavior |
|---|---|---|
| `percentage` | unset (always) | `if (Math.random()*100 > percentage) return false` (`:8-12`): applied to about `percentage`% of the requests that reach it |
| `min` + `max` | none | Both must be set; then `ms = floor(random*(max-min+1))+min` (`:16-20`) |
| `ms` | `1000` | Used when min/max are not both set (`:22`) |
| `jitter` | none | `ms += floor(random*jitter*2) - jitter`, a range of `[-jitter, jitter-1]` (`:26-29`) |

- `ms` is clamped to ≥ 0. If it is not finite or ≤ 0 → return false, a no-op that is **not** recorded (`:31-33`).
- Otherwise it pushes `"delay"`, awaits `setTimeout(ms)`, and returns `false`.
- AppServer caps the total delay at 10 000 ms.

#### authFail (`rules/authFail/authRule.js`): terminates

- `config.failureType` must be one of `expiredToken`, `invalidSignature`, `missingAuthHeader`, `insufficientScope`, `insufficientPermission` (`:1-7`). Anything else, including a missing value, → warn and return false (no-op). AppServer's zod default is `expiredToken`.
- Status: `403` for `insufficientScope` and `insufficientPermission`; `401` for the rest (`:28-33`).
- Body: `config.body` if set, else `{success:false, message:"simulated auth failure: <type>", chaosRule:"authFail", failureType}`.
- No `WWW-Authenticate` header.

#### error (`rules/error/errorRule.js`): terminates

- `statusCode = Number(config.statusCode ?? 500)`. It must be in the hard-coded allowlist `ALLOWED_ERROR_CODES` (`:2-43`):
  - 400-418, 421-426, 428, 429, 431, 451
  - 500-508, 510, 511
- Codes outside the list → warn and return false (no-op). AppServer accepts any integer from 400 to 599, so for example 419, 420, 499 and 599 are silently ignored at runtime (bug B8).
- Body: `config.body` if set, else `{success:false, message: config.message ?? "Simulated error", chaosRule:"error"}`.
- Sent as `res.status(code).json(body)`.

#### network (`rules/network/networkRule.js`): dispatches on `config.type`

| `type` | Config | Behavior | Returns |
|---|---|---|---|
| `timeout` | `ms` (default 0) | Optionally waits `ms`, then `req.socket?.destroy()`. No HTTP response; the client sees a reset or hang-up. | `true` |
| `packetLoss` | `drop` (default true) | `drop` false → no-op (false). Otherwise `res.set("Connection","close").status(200).end()`, an empty 200. | `true` |
| `reset` | none | `req.socket?.destroy()` immediately | `true` |
| anything else or missing | none | warn | `false` |

For `timeout` and `reset`, `res.headersSent` stays false, so the middleware calls `next()` and the mock handler tries to write to a destroyed socket. No `"finish"` event is expected, which means **no log is emitted** for these injections (bug B1).

#### rateLimit (`rules/rateLimit/rateLimitRule.js`): conditional terminate

Counters use non-atomic `INCR` and then `EXPIRE` on the first increment (`:16-23`). The key format is `ratelimit:<scope>:<scopeId>:<window>`.

| `config.type` (default `requestsPerSecond`) | Limit field (default) | Key | TTL |
|---|---|---|---|
| `requestsPerSecond` | `requestsPerSecond` (10) | `ratelimit:project:<projectId>:<unixSecond>` | 2 s |
| `burstLimit` | `burstLimit` (50), `windowSeconds` (10) | `ratelimit:project-burst:<projectId>:<floor(now/(windowSeconds*1000))>`. This is a **fixed** window, not the "rolling" window the comment describes. | `windowSeconds+1` |
| `perEndpoint` | `requestsPerSecond` (5) | `ratelimit:endpoint:<endpointId>:<unixSecond>` | 2 s |
| `perApiKey` | `requestsPerSecond` (20) | `ratelimit:apikey:<pk_…>:<unixSecond>`, with the key from `req.path.split("/")[1]` | 2 s |
| unknown | none | warn → false | none |

- Below the limit, it sets `X-RateLimit-Limit` and `X-RateLimit-Remaining` and returns `false`. This is not recorded as chaos.
- Over the limit, `send429` (`:25-45`) sets these headers:
  - `Retry-After: config.retryAfterSeconds ?? 1`
  - `X-RateLimit-Limit`
  - `X-RateLimit-Remaining: 0`
  - `X-RateLimit-Type`

  It then sends `429 {success:false, message: config.message ?? "Too many requests — rate limit exceeded", chaosRule:"rateLimit", limitType, limit, current, retryAfter}` and returns `true`.
- The `project` and `project-burst` counters are shared by every endpoint in the project, even when the rule is configured at endpoint scope.

#### payload (`rules/payload/payloadRule.js`): terminates

- The rule first resolves the endpoint template with `resolveTemplate(endpoint.responseBodyTemplate, pathParams)` and uses `statusCode = endpoint.statusCode ?? 200`.
- `config.type` must be in `PAYLOAD_TYPES`, otherwise no-op.
- `sendRaw(res, status, contentType, body)` is `res.status().set("Content-Type", ct).end(body)`.

| `type` | Config | Output |
|---|---|---|
| `malformedJson` | none | Picks one of 5 random corruptions of `JSON.stringify(body)` (`:18-34`): cut to 60%; remove a trailing `}`; unquote the first key; double the first `:`; insert `@@##` at char 5. Sent as `application/json`. For `{}` or primitive bodies some strategies leave the JSON **valid** (bug B14). |
| `truncatedBody` | `percentage` (40) | The first `percentage`% of the JSON string, sent as `application/json` |
| `emptyResponse` | none | `res.status(status).end()` with no body |
| `wrongContentType` | `contentType` (random from `text/html`, `text/plain`, `application/xml`, `application/octet-stream`, `multipart/form-data`) | Valid JSON text with the wrong Content-Type |
| `oversizedPayload` | `sizeKb` (500, clamped 1-1024; 500 if not finite) | `res.json({...body, __chaos_padding: "x".repeat(kb*1024)})`. An array or string body gets spread into index keys. |

#### dataSchema (`rules/dataSchema/dataSchemaRule.js`): terminates (when the type is valid)

The rule resolves the template, transforms it, and sends `res.status(endpoint.statusCode ?? 200).json(corrupted)`. Unknown type → no-op.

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
| `circuitBreaker` | `failureThreshold` (5), `cooldownSeconds` (30), `triggerOnStatus` (`[500,502,503,504]`) | If `GET circuit:state:<projectId>` is `"open"` → `503 {success:false, message:"Circuit breaker open — service is unavailable", chaosRule:"availability", type:"circuitBreaker", retryAfter: ttl>0 ? ttl : cooldownSeconds}` (no Retry-After header), terminating. Otherwise it attaches `res.once("finish")`: if the final status is in `triggerOnStatus`, then `INCR circuit:failures:<projectId>` (with `EXPIRE cooldown*2` on the first failure). When the count reaches the threshold, `SET circuit:state:<projectId> open EX cooldownSeconds` and `DEL` the failures key. Returns false, so the request continues. There is no real half-open state; the circuit closes when the key expires. | only when open |
| `partialOutage` | `affectedPaths` (required non-empty array), `message` | If `req.mockPath` equals a listed path or starts with `p + "/"` (case-sensitive) → `503 {…, type:"partialOutage", affectedPath}`. Otherwise no-op. | when matched |
| unknown | none | warn | no |

Circuit state is **per project**, not per endpoint. Because `error`, `payload` and similar rules run before `availability`, chaos-injected 5xx responses never reach the breaker. In practice the breaker only counts the endpoint's own configured status code (bug B7). The async finish listener has no try/catch (bug B2).

#### consistency (`rules/consistency/consistencyRule.js`): terminates (when the type is valid)

Every sub-type resolves the template itself.

| `type` | Config (default) | Behavior |
|---|---|---|
| `outOfOrder` | `queueSize` (5) | Uses the key `consistency:queue:<projectId>:<endpointId>`. It runs `LRANGE 0 queueSize-1`, then `RPUSH` the current body, `LTRIM -queueSize -1` and `EXPIRE 300`. If the queue was empty, it sends the real body; otherwise it sends a **random earlier body**. The status is the endpoint's. The Redis steps are not atomic. |
| `duplicate` | none | `res.status(endpoint status)` with headers `X-Chaos-Duplicate: true` and `X-Delivery-Count: 2`, and body `{__chaos_type:"duplicate", __delivery_count:2, responses:[body, body]}` |
| `raceCondition` | `minDelayMs` (50), `maxDelayMs` (300) | Uses the key `consistency:inflight:<projectId>:<endpointId>`. If `GET` is truthy → `409 {...body, __chaos_type:"raceCondition", __conflict:true, __message:"Conflict detected — another request was in progress"}`. Otherwise `SET key 1 EX 5`, wait a random delay in [min,max], `DEL key`, and send the real body with the endpoint status. The check is `GET`-then-`SET` rather than `SET NX`, so it is racy (bug B13). |

---

## 7. Templating (`src/modules/templating/resolveTemplate.js`)

`resolveTemplate(template, pathParams = {})` walks the template recursively:
- strings are resolved;
- arrays are mapped;
- for plain objects, values are resolved but keys are not;
- other primitives (numbers, booleans, null) pass through unchanged.

String resolution (`resolveString`, `:33-64`) works in two passes.

1. **Faker tokens**, regex `/\{\{faker\.([a-zA-Z.]+)\}\}/g`:
   - The dotted path is walked from the `faker` instance (v10, default English locale).
   - If the target is a function, it is called **with no arguments** and the result is stringified. A non-function is stringified directly.
   - On an exception or an undefined value, the original token is left in place.
   - Digits, arguments and brackets are not supported, for example `{{faker.number.int(10)}}` or `{{faker.string.alphanumeric(8)}}`.
   - The call is unbound (`value()`). That relies on faker binding module methods to their instance, which it has done since faker v8.
2. **Path params**, regex `/\{\{params\.([a-zA-Z0-9_]+)\}\}/g`: replaced with `String(pathParams[name])`, or left as is if absent. Wildcard params are arrays, so they become comma-joined.

The result is **always a string**. A value that is only a token, such as `"{{faker.number.int}}"`, becomes `"4821"` (a string), not a number. There is no request-context templating: query, body, headers, cookies, method and timestamp are not available. There are no helpers (repeat, conditionals) or array generators.

Example:

```json
// endpoint.path = "/users/:id", request GET /pk_x/users/42
{ "id": "{{params.id}}", "name": "{{faker.person.fullName}}",
  "email": "{{faker.internet.email}}", "uuid": "{{faker.string.uuid}}",
  "tags": ["{{faker.word.noun}}", 3], "count": "{{faker.number.int}}",
  "bad": "{{faker.nope.x}}", "q": "{{query.x}}" }
// →
{ "id": "42", "name": "Jane Roe", "email": "Jane.Roe@hotmail.com",
  "uuid": "6f1c…", "tags": ["ball", 3], "count": "7340162123", 
  "bad": "{{faker.nope.x}}", "q": "{{query.x}}" }
```

Templating runs in these places:
- the final handler (`app.js:70`);
- `payloadRule.js:55`;
- `dataSchemaRule.js:193`;
- `consistencyRule.js:22`.

Each call re-resolves, so faker values differ between calls.

---

## 8. Self rate limit / admission control (`src/middlewares/selfRateLimit.middleware.js`)

`createSelfRateLimit({redis, maxRequests=120, windowSeconds=60, maxInFlight=100})` builds the middleware. The default export is one instance with those defaults (`:69`).

1. **In-flight cap (per process, global across all clients and projects)** (`:22-40`):
   - If `inFlight >= maxInFlight` → `429` with `Retry-After: 1` and `{"success":false,"message":"Server is busy. Please retry shortly."}`.
   - Otherwise it increments the counter **before** awaiting Redis, and releases it once on `res` `"finish"` or `"close"`, or explicitly on rejection.
   - The slot is held for the whole request, including chaos delays of up to about 10 s (bug B6).
2. **Per-client fixed window** (`:44-63`):
   - `clientIp = req.ip || req.socket.remoteAddress || "unknown"`. This uses `X-Forwarded-For` only if `TRUSTED_PROXY_IPS` is configured.
   - Key: `mock:admission:v1:<sha256hex(clientIp)>`.
   - An atomic Lua script `INCREMENT_WITH_EXPIRY` (`:10-14`) does `INCR`, then `EXPIRE key 60` when the count is 1, and returns `{count, TTL}`.
   - If `count > 120` → `429` with `Retry-After: max(1, ttl || 60)` and `{"success":false,"message":"Too many requests. Please retry later."}`.
3. **Fails closed** on a Redis error: `503` with `Retry-After: 1` and `{"success":false,"message":"Mock service temporarily unavailable"}` (`:52-57`).

Other details:
- It sets no `X-RateLimit-*` headers; only the chaos rateLimit rule sets those.
- `/health` is exempt because it is registered earlier.
- Limiter rejections are **not logged**, because there is no projectId yet.
- The limit is per client IP across all projects, not per project or key.

---

## 9. Logging

### 9.1 `buildLogDoc(req, res)` (`src/modules/logging/buildLogDoc.js`)

| Field | Source | Notes |
|---|---|---|
| `projectId` | `req.projectId ?? null` | string |
| `endpointId` | `req.endpoint?._id ?? null` | string or null (null for 404s) |
| `method` | `req.method` | |
| `path` | `req.mockPath ?? req.path` | the mock path **without** the `pk_` segment |
| `query` | `req.query ?? {}` | Express 5 parsed query object |
| `statusCode` | `res.statusCode` | final status at `"finish"` |
| `responseTime` | `Date.now() - req._startTime` | ms, measured from after project resolution (so rate-limit and project lookup time are excluded) |
| `chaosApplied` | `appliedRules.length > 0` | |
| `chaosRules` | `[...new Set(req.appliedChaosRules ?? [])]` | e.g. `["delay","error"]`; only rules actually injected |
| `timestamp` | `new Date().toISOString()` | time of the finish event |

`emit.js:37` adds `id: randomUUID()`.

### 9.2 `emitRequestLog(req, res)` (`src/modules/logging/emit.js`)

It is called from `app.js:41-44` right after project resolution. It sets `req._startTime` and registers `res.on("finish", async …)`. In that listener:
- it returns early if `!req.projectId`, which cannot happen at this point;
- it builds `logDoc = {...buildLogDoc(req,res), id}` and `payload = JSON.stringify(logDoc)`;
- it runs **one Redis `MULTI`** (`:44-62`):

| Order | Command | Key / channel | Condition |
|---|---|---|---|
| 1 | `ZADD <key> <nowMs> <logDoc.id>` | `project:<projectId>:request-events:24h` | only if `req.endpoint` (matched endpoint) |
| 2 | `ZREMRANGEBYSCORE <key> 0 <now-86_400_000>` | same | only if `req.endpoint` |
| 3 | `EXPIRE <key> 86460` | same | only if `req.endpoint` |
| 4 | `LPUSH <key> <payload>` | `project:<projectId>:request-history` | always |
| 5 | `LTRIM <key> 0 4999` | same (keeps the newest 5000) | always |
| 6 | `EXPIRE <key> 900` | same (15 min idle TTL) | always |
| 7 | `PUBLISH <channel> <payload>` | `project:<projectId>:requests` | always |

- Per-command errors in the exec results are rethrown and caught. Every error is only `console.error`ed and never affects the response.
- **MockServer does not write logs to Mongo.** There is no `RequestLog` model in this repo.
- Consumers in AppServer:
  - `AppServer/src/config/socket.js:105` runs `psubscribe("project:*:requests")`. On each message it emits `request:log` with the parsed payload to the Socket.IO room `project:<projectId>`, and calls `RequestLog.create({projectId, endpointId, method, path, statusCode, responseTime, chaosApplied, chaosRules, timestamp})` into the `requestLogs` time-series collection. That persistence drops `query` and `id`.
  - On `join:project`, AppServer reads `LRANGE project:<pid>:request-history 0 4999`, keeps entries younger than 900 s, and emits `request:history`.
  - AppServer's `projects.service.js` reads `project:<pid>:request-events:24h` for the 24-hour request count.

What gets logged:

| Response | Logged? |
|---|---|
| Endpoint 404 | logged |
| Normal mock | logged |
| Chaos-terminated response | logged |
| `packetLoss` | logged as 200 with `["network"]` |
| `network` timeout/reset | **not logged** (no finish event) |
| Client-aborted requests | not logged |
| Rate-limiter rejections | not logged |
| 400 bad key / 404 project not found / 403 inactive | not logged |
| body-parser errors | not logged |

---

## 10. Models (Mongo mirrors)

All three connect to DB `fluxmock` (`${MONGODB_URI}/fluxmock`), shared with AppServer. MockServer only reads, with `findOne`/`find` + `.lean()`.

### 10.1 Project: `src/models/Project.js` → collection `projects` (named export `Project`)

| Field | Type | Constraints |
|---|---|---|
| `userId` | ObjectId ref `User` | required |
| `projectName` | String | required, trim |
| `projectType` | String | enum `proxy`/`mock`/`tunnel`, required, default `mock` |
| `isActive` | Boolean | required, default `true` |
| `projectKey` | String | required, unique, index |
| `createdAt`/`updatedAt` | Date | timestamps |

MockServer reads only `_id isActive updatedAt` (`projectResolution:37`).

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

Unique index `{projectId:1, endpointId:1}`, so there is one set per scope. A `pre('validate')` hook rejects duplicate `ruleType` within a set.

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
| `ChaosRule.js` | **Byte-identical, ignoring whitespace.** |
| `Endpoint.js` | **Identical.** |
| `Project.js` | Schema-equivalent. AppServer exports `PROJECT_TYPES` and uses it for the enum; MockServer inlines the same array and adds a "read-only mirror" comment. |
| `RequestLog.js` | AppServer only. Collection `requestLogs`, a time-series collection (`timeField: timestamp`, `metaField: projectId`, granularity `seconds`, `expireAfterSeconds` 30 days). Fields: `projectId`, `endpointId`, `method`, `path`, `statusCode`, `responseTime`, `chaosApplied`, `chaosRules[]`, `timestamp`. AppServer writes it from MockServer's pub/sub payload. |
| `User.js` | AppServer only (collection `users`). |
| `index.js` | AppServer only (barrel). |

Neither the readme nor the code define `priority` or `schedule` fields on rules. Both copies of the ChaosRule hook use the callback style `pre('validate', function(next){…})`. Mongoose 9 dropped `next` from pre middleware, so this needs checking. It is irrelevant in MockServer, which never validates or saves, but it may break rule-set saves in AppServer.

---

## 11. Tests (`tests/`, run with `npm test` → `node --test`)

No test needs Mongo or Redis. Redis-backed rules are not exercised; `lazyConnect` means importing the client opens no socket.

| File | Cases | Covers |
|---|---|---|
| `chaosEngine.test.js` | (1) delay `{ms:5}` waits at least 5 ms and returns false; (2) error `{statusCode:503}` sets 503 and returns true; (3) network `{type:"timeout", ms:0}` returns true | engine dispatch and the terminate flag |
| `chaosLogging.test.js` | (1) a probability-0 rule is not counted; (2) `[delay, error, payload]` → `chaosRules == ["delay","error"]` (payload never reached); (3) delay `ms:0` and a non-matching partialOutage → `chaosApplied:false`; (4) the terminal rule is already recorded when `res.json` runs | `req.appliedChaosRules` accounting + `buildLogDoc` |
| `runtimeCache.test.js` | (1) a cached `[]` is a hit; (2) malformed JSON → miss + DEL; (3) a version bump during rebuild → retry, and the final cache holds the new data (`loadCount==2`) | `readCacheEnvelope` and the `readOrRebuild` CAS loop, using a FakeRedis whose `eval` emulates the Lua script |
| `selfRateLimit.test.js` | (1) `maxRequests:2`, the third request → 429 with `Retry-After` from TTL "45"; (2) `maxInFlight:1` reserves before the async check, and is released on `close`; (3) a Redis throw → 503 with `Retry-After: 1` | admission limiter |

Not covered:
- project and endpoint resolution, path matching, the `app.js` integration;
- templating;
- the authFail, payload, dataSchema, rateLimit, availability and consistency rules;
- `emit.js` (Redis MULTI);
- `resolver.js` scope merging.

---

## 12. Cross-repo contract summary

| Contract | Detail | Writer | Reader |
|---|---|---|---|
| Mongo DB | `fluxmock` at `${MONGODB_URI}/fluxmock` | both | both |
| `projects` | Project schema (section 10.1) | AppServer | MockServer (`projectKey` → `_id`, `isActive`, `updatedAt`) |
| `endpoints` | Endpoint schema (section 10.2) | AppServer | MockServer (`{projectId, isActive:true}`) |
| `chaosrulesets` | one doc per `(projectId, endpointId\|null)` | AppServer | MockServer |
| `requestLogs` | time-series log docs | AppServer (from pub/sub) | AppServer analytics |
| Redis cache values | `project:key:<pk>`, `project:endpoints:<pid>`, `chaos:rules:project:<pid>`, `chaos:rules:project:<pid>:endpoint:<eid>`. Each is a `{"version":n,"data":…}` envelope with `EX 300`. | **MockServer only** | MockServer |
| Redis version keys | `cache:version:project-key:<pk>`, `cache:version:endpoints:<pid>`, `cache:version:chaos:<pid>`, `cache:version:chaos:<pid>:endpoint:<eid>` | AppServer (`INCR`) | MockServer (`GET`, and inside the Lua CAS) |
| Invalidation | AppServer `MULTI INCR version + DEL key`. **No pub/sub invalidation channel.** | AppServer | n/a |
| Log pub/sub | `PUBLISH project:<projectId>:requests <json>` | MockServer | AppServer `psubscribe project:*:requests` |
| Log history | `LPUSH project:<pid>:request-history` (trimmed to 5000, `EXPIRE 900`) | MockServer | AppServer socket `join:project`. AppServer also DELs it on project invalidation or delete. |
| 24h counter | `ZADD project:<pid>:request-events:24h <ms> <uuid>` (pruned to 24h, `EXPIRE 86460`), matched endpoints only | MockServer | AppServer projects service (and DEL on delete) |
| Log payload | `{projectId, endpointId, method, path, query, statusCode, responseTime, chaosApplied, chaosRules, timestamp, id}` (all strings/numbers/bools; `timestamp` ISO; `path` without pk) | MockServer | AppServer (`request:log` socket event as-is; `RequestLog` without `query` and `id`) |
| Chaos config | shapes validated by AppServer zod (`chaosRules.validation.js`); runtime defaults in section 6.4 | AppServer | MockServer |
| Runtime-only Redis keys (MockServer-internal) | `mock:admission:v1:<sha256(ip)>`; `ratelimit:{project\|project-burst\|endpoint\|apikey}:<id>:<window>`; `circuit:failures:<pid>`; `circuit:state:<pid>`; `consistency:queue:<pid>:<eid>`; `consistency:inflight:<pid>:<eid>` | MockServer | MockServer |

All Redis traffic (cache, limiter, chaos counters, logs) goes through the **one** ioredis client in `config/redis.js`. The `REDIS_URL` must point to the same Redis that AppServer uses.

---

## 13. Known issues, bugs and inconsistencies

The highest-impact items are listed first.

| ID | Location | Issue |
|---|---|---|
| B1 | `networkRule.js:13,32` + `chaosRuleResolution.middleware.js:23` | After `timeout`/`reset` destroys the socket, `res.headersSent` is false, so `next()` runs the mock handler against a dead socket. The engine's `true` return value is ignored. No `"finish"` fires, so these injections **never reach logs or analytics**. The selfRateLimit slot is still released on `"close"`. |
| B2 | `availabilityRule.js:74-93` | The async `res.once("finish")` listener does Redis calls with no try/catch. A Redis failure there is an **unhandled promise rejection**, which crashes the process under Node's default `--unhandled-rejections=throw`. |
| B3 | `server.js:19-21` | `redisClient.ping().then(...)` has no `.catch`. If Redis is unreachable at boot, the rejected ping is unhandled and can crash the process. `server.js:27` `.catch` is dead code because `connectDB` calls `process.exit(1)` itself (`mongo.js:14`). |
| B4 | `errorHandler.middleware.js` (empty), `app.js` | There is no error handler. Thrown errors (Mongo or Redis failures in resolvers, Redis errors in the rateLimit, availability and consistency rules, body-parser errors) return Express's default **HTML** error page, including the stack trace outside production. That is inconsistent with the JSON elsewhere. |
| B5 | `app.js:20-23` | `cors()` with default `preflightContinue:false` ends **every `OPTIONS` request with 204** before the pipeline. OPTIONS endpoints (allowed by the Endpoint enum) are unreachable and OPTIONS calls are never logged. A single `CORS_ORIGIN` also means browser apps on other origins cannot call their mocks. |
| B6 | `selfRateLimit.middleware.js:22-40` | The in-flight cap (100) is global per process and held during chaos delays (up to 10 s delay, plus network timeout `ms`, plus raceCondition waits). One project with slow chaos can make the whole server return "Server is busy" 429s for every tenant. |
| B7 | `engine.js:17` vs `availabilityRule.js:44-97` | `availability` runs after `error`, `authFail`, `payload` and `dataSchema`, so chaos-injected 5xx responses never reach the circuit breaker, which only attaches its listener when it is reached. The breaker effectively counts only the endpoint's configured status code. The circuit is per project, not per endpoint. "Half-open" from the comment is not implemented. |
| B8 | `errorRule.js:2-43,50` vs `AppServer chaosRules.validation.js:20` | AppServer accepts any status from 400 to 599. MockServer silently no-ops codes outside its allowlist (e.g. 419, 420, 430, 440, 499, 509, 520-599). |
| B9 | `authRule.js:14` | Legacy rules with a missing or invalid `failureType` are a silent no-op. The runtime has no default, unlike AppServer's zod default `expiredToken`. |
| B10 | `endpointResolution.middleware.js:7-10,24` | Endpoints are matched in Mongo natural order with first match winning. There is no specificity ordering (static before params), so `/users/:id` can shadow `/users/me`. |
| B11 | `payloadRule.js`, `dataSchemaRule.js:198`, `consistencyRule.js` | Rule-generated responses ignore `endpoint.responseHeaders`. Only the final handler (`app.js:72-74`) applies them. |
| B12 | `rateLimitRule.js:16-23` | `INCR` + `EXPIRE` are separate, non-atomic commands. A crash between them leaves a key without a TTL, although keys are per-second or per-window so the impact is small. The selfRateLimit uses Lua for exactly this reason. `burstLimit` is a fixed window, though the comment says rolling (`:70`). Project-scope counters are shared across endpoints even for endpoint-scoped rules. |
| B13 | `consistencyRule.js:115-139` | raceCondition uses `GET` then `SET` instead of `SET NX`, so concurrent requests can both pass. The flag is deleted unconditionally. For array or primitive bodies, `{...currentBody}` produces index keys. outOfOrder's LRANGE/RPUSH/LTRIM/EXPIRE are not atomic. |
| B14 | `payloadRule.js:18-34` | `malformedJson` can emit valid JSON. For the default `{}` template, three of the five strategies leave `"{}"` unchanged. `oversizedPayload` and `raceCondition` spread array or string bodies into objects. |
| B15 | `resolveTemplate.js:39,52,60` | Values are always stringified, so numeric and boolean faker output becomes strings. Faker functions are called without arguments; the regex excludes digits and parentheses. There are no request variables (query/body/headers). A non-function path such as `{{faker.definitions}}` yields `"[object Object]"`. |
| B16 | `endpointResolution.middleware.js:29,35-38` | A malformed percent-encoding in the request URL makes `decodeURIComponent` throw inside `match`. It is logged as "invalid route pattern" for every endpoint, and the request ends in a 404. |
| B17 | `app.js:57-62` | The 404 branch in the final handler is unreachable, because endpointResolver already returns 404. The `app.js:46-52` wrapper duplicates endpointResolver's own try/catch. |
| B18 | `buildLogDoc.js:12`, `emit.js:11-13` | Stale comments. `_startTime` is stamped after rate limiting, body parsing and project resolution, not "before middlewares", so `responseTime` excludes them. emit.js says it is called "at the TOP of the final handler", but it is registered right after projectResolver. |
| B19 | `emit.js:31-35` | No log is produced for rejected requests: limiter 429/503, 400 bad key, 404 unknown project, 403 inactive project, body-parser errors. They are invisible to analytics. |
| B20 | `projectResolution.middleware.js:30-41`, `runtimeCache.service.js:116-118` | There is no negative caching. Every request with an unknown but well-formed `pk_…` key hits Mongo. This is mitigated only by the per-IP 120/min limiter. |
| B21 | `mongo.js:7` | The DB name is appended by string concatenation. A `MONGODB_URI` with a trailing `/`, a path, or a query string (common with `mongodb+srv://…/?retryWrites=true`) produces an invalid or incorrect URI. The same pattern exists in AppServer `config/db.js:6`. |
| B22 | `ApiError.js:19` | Typo: `Error.captureStackTrace(this, this,constructor)`, where a comma replaced a dot, so the constructor is never passed. `ApiError.js:10-14` also uses comma-chained assignments. It is harmless but sloppy. |
| B23 | `models/ChaosRule.js:71-80` | A callback-style `pre('validate', function(next))` under Mongoose 9, which removed `next` from pre hooks (verify). Never executed in MockServer, but the file is identical in AppServer, where saves run. |
| B24 | `Endpoint.js:23-28` + `app.js:76` | Endpoint `statusCode` may be 100-199. `res.status(1xx).json()` is not a valid final response. 204/304 silently drop the JSON body. |
| B25 | `package.json:15-30` | Unused dependencies: socket.io, bullmq, undici, winston, luxon, cloudinary. `.env` carries unused `CLOUDINARY_*` secrets. `cookie-parser` is mounted with no consumer. `ApiResponse` and `asyncHandler` are unused. |
| B26 | `config/redis.js` | A single client is used for both cache and chaos, with `maxRetriesPerRequest: 3`. During a Redis blip each command can stall through its retries before the fail-closed 503, which adds latency to every request. |
| B27 | `projectResolution.middleware.js` | `projectType` is ignored, so proxy/tunnel projects are served as plain mocks. `proxy/*` is empty. |

---

## 14. Readme vs reality

| Readme claim (`readme.md` line) | Reality |
|---|---|
| "streaming realtime logs through Socket.IO" (`:21`, `:48`) | MockServer runs no Socket.IO. `realtime/socketServer.js` and `streamConsumer.js` are empty. Logs are published to Redis (`project:<pid>:requests`) and AppServer does the Socket.IO fan-out. |
| "chaos rules are loaded from Redis" (`:45`) | They are read from Redis **with a Mongo fallback** and a versioned rebuild (section 5). Redis holds only a 300 s cache. |
| "the route matching layer should identify the endpoint" (`:44`), `modules/router/*` | Implemented in `endpointResolution.middleware.js`. `router/cache.js`, `index.js` and `matcher.js` are empty. |
| "logs are recorded in src/modules/logging" (`:47`), "log is created and emitted" | Logs only go to Redis (list, zset, publish). Mongo persistence is done by AppServer. `sanitize.js` is empty, so there is no redaction (the logged `query` is unsanitized). |
| Folder tree lists `modules/apiKeyResolution/`, `public/temp/` (`:72-73`, `:89`) | Neither exists. |
| Folder tree lists only `models/Project.js` and 3 middlewares (`:82-88`) | Three models (Project, Endpoint, ChaosRule) and five middleware files (one empty). Also `services/runtimeCache.service.js`, which is not in the readme. |
| Workers (`chaosMonkey`, `logRetention`, `scheduleEnforcer`), bullmq "background job processing" (`:147`) | All empty and unused. There is no scheduling; `scheduleCheck.js` is empty. |
| winston "structured logging" (`:152`), `utils/logger.js` | `console.*` only. `logger.js` is empty. |
| undici "HTTP client", proxy forward/record-replay | Unused; `proxy/*` is empty. |
| cloudinary "optional asset-related support" | Unused. |
| Env list: `PORT`, `REDIS_URL`, `MONGODB_URI`, `CORS_ORIGIN` (`:190-210`) | Also reads `NODE_ENV` and `TRUSTED_PROXY_IPS`. In production `REDIS_URL` and `CORS_ORIGIN` are required. `MONGODB_URI` is always required. |
| Startup: "Redis connects via redis.js" before listen (`:256`) | Redis is lazy: the first command is an un-awaited `ping()` after Mongo connects. `listen` does not wait for Redis. |
| "future runtime routing layer resolves endpoints and chaos logic" (`:259`) | Already implemented. |
| "Module Pattern: routes → controller → service → validation, index.js per module" (`:303-309`) | Not followed in MockServer. There are no controllers, routes or validation modules, and no module `index.js`. Middlewares call models and services directly. |
| "MockServer only reads and serves" (`:57`) | It reads Mongo, but it **writes Redis**: cache entries, rate-limit and circuit/consistency state, log history, the counter zset, and publishes. Mongoose `autoIndex` may also create indexes on boot. |
| Not mentioned in the readme | The self admission limiter (120 req/min per IP, 100 in-flight), the 64 kb body limit, `/health`, the cache versioning contract, and the full chaos rule catalog. |
