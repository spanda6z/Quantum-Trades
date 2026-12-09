import Fastify from "fastify";
import { config } from "../../../packages/config/src/index.js";
import { prisma } from "../../../packages/database/src/index.js";

const app = Fastify({
  logger: { level: config.LOG_LEVEL, redact: ["req.headers.authorization", "req.headers.cookie"] }
});

app.get("/health", async () => ({
  status: "ok",
  service: "quantum-trades-api",
  timestamp: new Date().toISOString()
}));

app.get("/ready", async (_request, reply) => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    return reply.code(200).send({ status: "ready", dependencies: { database: "connected" } });
  } catch {
    return reply.code(503).send({ status: "not_ready", dependencies: { database: "unavailable" } });
  }
});

app.setErrorHandler((error, _request, reply) => {
  app.log.error({ err: error instanceof Error ? error.message : "Unknown error" }, "Unhandled API error");
  void reply.code(500).send({ error: "internal_server_error" });
});

try {
  await prisma.$connect();
  await app.listen({ host: config.API_HOST, port: config.API_PORT });
} catch (error) {
  app.log.error(error);
  await prisma.$disconnect();
  process.exit(1);
}

const shutdown = async () => {
  await app.close();
  await prisma.$disconnect();
  process.exit(0);
};
process.once("SIGINT", () => void shutdown());
process.once("SIGTERM", () => void shutdown());
