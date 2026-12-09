import Fastify from "fastify";
import { config } from "../../../packages/config/src/index.js";

const app = Fastify({
  logger: { level: config.LOG_LEVEL, redact: ["req.headers.authorization", "req.headers.cookie"] }
});

app.get("/health", async () => ({
  status: "ok",
  service: "quantum-trades-api",
  timestamp: new Date().toISOString()
}));

app.get("/ready", async (_request, reply) => {
  // Add database and queue connectivity checks before enabling production traffic.
  return reply.code(200).send({ status: "ready", dependencies: { database: "not_checked", redis: "not_checked" } });
});

app.setErrorHandler((error, _request, reply) => {
  app.log.error({ err: error }, "Unhandled API error");
  void reply.code(500).send({ error: "internal_server_error" });
});

try {
  await app.listen({ host: config.API_HOST, port: config.API_PORT });
} catch (error) {
  app.log.error(error);
  process.exit(1);
}
