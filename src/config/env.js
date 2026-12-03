import dotenv from "dotenv";
import { fileURLToPath } from "node:url";

const envPath = fileURLToPath(new URL("../../.env", import.meta.url));

dotenv.config({ path: envPath, override: false, quiet: true });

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
