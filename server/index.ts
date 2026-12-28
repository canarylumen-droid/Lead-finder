import "dotenv/config";
import express, { type Request, Response, NextFunction } from "express";
import { createServer } from "http";
import { ensureSchema, closeDatabase } from "./db.js";
import { router } from "./routes.js";
import { smtpRouter } from "./smtp-routes.js";
import { mailcowRouter } from "./mailcow-routes.js";
import { dnsRouter } from "./dns-routes.js";
import { analyticsRouter } from "./analytics-routes.js";
import { settingsRouter } from "./settings-routes.js";
import { setupWebSocketServer } from "./websocket.js";
import { startRelayServer } from "./smtp-relay/index.js";

// A malformed remote HTTP response can make undici's parser throw an internal
// AssertionError on the socket thread. That used to kill the whole scraper.
// Keep the process alive for that known transport bug; log everything else.
process.on("uncaughtException", (err: any) => {
  const stack = String(err?.stack || err || "");
  if (err?.name === "AssertionError" && /undici|Parser\.finish|httpSocketEnd/i.test(stack)) {
    console.error("[server] ignored undici parser assertion:", String(err?.message || err).split("\n")[0]);
    return;
  }
  console.error("[server] uncaughtException:", err);
});
process.on("unhandledRejection", (err: any) => {
  const stack = String(err?.stack || err || "");
  if (/undici|Parser\.finish|httpSocketEnd/i.test(stack)) {
    console.error("[server] ignored undici rejection:", String(err?.message || err).split("\n")[0]);
    return;
  }
  console.error("[server] unhandledRejection:", err);
});

const app = express();
const httpServer = createServer(app);

app.use(express.json({ limit: "2mb" }));
app.use(express.urlencoded({ extended: false }));

export function log(message: string, source = "express") {
  const t = new Date().toLocaleTimeString("en-US", {
    hour: "numeric", minute: "2-digit", second: "2-digit", hour12: true,
  });
  console.log(`${t} [${source}] ${message}`);
}

app.use((req, _res, next) => {
  const start = Date.now();
  _res.on("finish", () => {
    if (req.path.startsWith("/api")) {
      log(`${req.method} ${req.path} ${_res.statusCode} in ${Date.now() - start}ms`);
    }
  });
  next();
});

app.use(router);
app.use(smtpRouter);
app.use(mailcowRouter);
app.use(dnsRouter);
app.use(analyticsRouter);
app.use(settingsRouter);

app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  const e = err as { status?: number; message?: string };
  const status = e.status || 500;
  res.status(status).json({ message: e.message || "Internal Server Error" });
});

(async () => {
  await ensureSchema();
  setupWebSocketServer(httpServer);

  // Start SMTP relay multiplexer on port 2525
  try {
    startRelayServer();
  } catch (err: unknown) {
    console.error("[relay] Failed to start:", (err as Error).message);
  }

  if (process.env.NODE_ENV === "production") {
    const { serveStatic } = await import("./static.js");
    serveStatic(app);
  } else {
    const { setupVite } = await import("./vite.js");
    await setupVite(httpServer, app);
  }

  const port = parseInt(process.env.PORT || "5000", 10);
  httpServer.listen({ port, host: "0.0.0.0" }, () => {
    log(`serving on port ${port}`);
  });

  // Graceful shutdown so embedded PGlite flushes cleanly instead of corrupting.
  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[server] ${signal} received — closing database…`);
    try { httpServer.close(); } catch {}
    try { await closeDatabase(); } catch (err: unknown) {
      console.error("[server] closeDatabase failed:", (err as Error).message);
    }
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
})();
