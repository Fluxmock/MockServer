import "./config/env.js";
import express from "express";
import cors from "cors";
import cookieParser from "cookie-parser";
import projectResolver from "./middlewares/projectResolution.middleware.js";
import endpointResolver from "./middlewares/endpointResolution.middleware.js";
import chaosResolutionMiddleware from "./middlewares/chaosRuleResolution.middleware.js";
import resolveTemplate from "./modules/templating/resolveTemplate.js";
import { emitRequestLog } from "./modules/logging/emit.js";
import selfRateLimit from "./middlewares/selfRateLimit.middleware.js";

const app = express();

// Set this only to the actual ingress IP/CIDR ranges. Express will then use
// X-Forwarded-For from those proxies for per-client limits.
if (process.env.TRUSTED_PROXY_IPS?.trim()) {
  app.set("trust proxy", process.env.TRUSTED_PROXY_IPS.split(",").map((ip) => ip.trim()));
}

app.use(cors({
  origin: process.env.CORS_ORIGIN,
  credentials: true,
}));

app.get("/health", (req, res) => {
  res.status(200).json({ status: "ok", service: "MockServer" });
});

// Admit public traffic before parsing bodies or resolving projects/rules.
app.use(selfRateLimit);
app.use(express.json({ limit: "64kb" }));
app.use(express.urlencoded({ extended: true, limit: "64kb" }));
app.use(cookieParser());

app.use(projectResolver);

// Register the finish listener immediately after projectId is set.
// This way every response — normal mock, chaos-injected, or 404 —
// gets logged. emitRequestLog only stamps req._startTime and attaches
// res.on("finish"), so it adds zero latency to the request path.
app.use((req, res, next) => {
  emitRequestLog(req, res);
  next();
});

app.use(async (req, res, next) => {
  try {
    await endpointResolver(req, res, next);
  } catch (error) {
    next(error);
  }
});

app.use(chaosResolutionMiddleware);

app.use((req, res) => {
  if (!req.endpoint) {
    return res.status(404).json({
      success: false,
      message: "Endpoint not found",
    });
  }

  const endpoint = req.endpoint;
  const statusCode = Number(endpoint.statusCode ?? 200);
  const headers = endpoint.responseHeaders ?? {};
  const bodyTemplate = endpoint.responseBodyTemplate ?? {};

  // Resolve faker tokens and path params in the response body
  const resolvedBody = resolveTemplate(bodyTemplate, req.pathParams || {});

  Object.entries(headers).forEach(([key, value]) => {
    res.setHeader(key, value);
  });

  return res.status(statusCode).json(resolvedBody);
});

export default app;
