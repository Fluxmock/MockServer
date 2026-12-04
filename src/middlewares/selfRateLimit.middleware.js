import { createHash } from "node:crypto";
import redisClient from "../config/redis.js";

export const RATE_WINDOW_SECONDS = 60;
export const MAX_REQUESTS_PER_WINDOW = 120;
export const MAX_IN_FLIGHT_REQUESTS = 100;

// INCR and the expiry must be atomic, or a crash between commands can leave
// a key without an expiry and permanently block a client.
const INCREMENT_WITH_EXPIRY = `
  local count = redis.call('INCR', KEYS[1])
  if count == 1 then redis.call('EXPIRE', KEYS[1], ARGV[1]) end
  return {count, redis.call('TTL', KEYS[1])}
`;

export function createSelfRateLimit({
  redis = redisClient,
  maxRequests = MAX_REQUESTS_PER_WINDOW,
  windowSeconds = RATE_WINDOW_SECONDS,
  maxInFlight = MAX_IN_FLIGHT_REQUESTS,
} = {}) {
  let inFlight = 0;

  return async function selfRateLimit(req, res, next) {
    if (inFlight >= maxInFlight) {
      res.setHeader("Retry-After", "1");
      return res.status(429).json({ success: false, message: "Server is busy. Please retry shortly." });
    }

    // Reserve the slot before awaiting Redis so simultaneous requests cannot
    // all pass the cap while their rate checks are pending.
    inFlight += 1;
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      inFlight -= 1;
    };
    res.once("finish", release);
    res.once("close", release);

    // Express does not trust proxy headers by default. Only enable trust proxy
    // at deployment when the known ingress address is configured explicitly.
    const clientIp = req.ip || req.socket?.remoteAddress || "unknown";
    const clientHash = createHash("sha256").update(clientIp).digest("hex");
    const key = `mock:admission:v1:${clientHash}`;

    let count;
    let ttl;
    try {
      [count, ttl] = await redis.eval(INCREMENT_WITH_EXPIRY, 1, key, windowSeconds);
    } catch (error) {
      console.error("[rateLimit] Redis unavailable:", error);
      release();
      res.setHeader("Retry-After", "1");
      return res.status(503).json({ success: false, message: "Mock service temporarily unavailable" });
    }

    if (Number(count) > maxRequests) {
      release();
      res.setHeader("Retry-After", String(Math.max(1, Number(ttl) || windowSeconds)));
      return res.status(429).json({ success: false, message: "Too many requests. Please retry later." });
    }

    return next();
  };
}

export default createSelfRateLimit();
