import dns from "node:dns";
import dotenv from "dotenv";
import { fileURLToPath } from "node:url";

const envPath = fileURLToPath(new URL("../../.env", import.meta.url));

dotenv.config({ path: envPath, override: false, quiet: true });

// mongodb+srv:// URIs need an SRV DNS lookup. On some Windows setups Node's
// resolver picks up 127.0.0.1 as its only DNS server, which refuses the query
// (querySrv ECONNREFUSED). DNS_SERVERS (comma-separated) overrides explicitly;
// otherwise fall back to public resolvers when only loopback is configured.
const configuredDns = process.env.DNS_SERVERS?.split(",").map((s) => s.trim()).filter(Boolean);
if (configuredDns?.length) {
  dns.setServers(configuredDns);
} else if (dns.getServers().every((s) => s === "::1" || s.startsWith("127."))) {
  dns.setServers(["1.1.1.1", "8.8.8.8"]);
}

const usedRedisDefault = !process.env.REDIS_URL;
const usedCorsDefault = !process.env.CORS_ORIGIN;

process.env.PORT ||= "9000";
process.env.REDIS_URL ||= "redis://localhost:6379";
process.env.CORS_ORIGIN ||= "http://localhost:3000";

export function validateMockEnvironment() {
  const missing = [];
  if (!process.env.MONGODB_URI?.trim()) missing.push("MONGODB_URI");

  if (process.env.NODE_ENV === "production") {
    if (usedRedisDefault) missing.push("REDIS_URL");
    if (usedCorsDefault) missing.push("CORS_ORIGIN");
  }

  if (missing.length > 0) {
    throw new Error(`Missing required MockServer environment variables: ${missing.join(", ")}`);
  }
}
