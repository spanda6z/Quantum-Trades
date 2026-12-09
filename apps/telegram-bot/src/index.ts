import Fastify from "fastify";
import { Bot } from "grammy";
import { config } from "../../../packages/config/src/index.js";
import { prisma } from "../../../packages/database/src/index.js";
import { dashboardText, mainMenu, moduleLabels } from "./menu.js";

const health = Fastify({ logger: false });
let databaseReady = false;

health.get("/health", async () => ({ status: "ok", service: "quantum-trades-bot" }));
health.get("/ready", async (_request, reply) => {
  if (!databaseReady) return reply.code(503).send({ status: "not_ready", database: "unavailable" });
  return { status: "ready", database: "connected", telegram: config.BOT_TOKEN ? "configured" : "awaiting_token" };
});

const bot = config.BOT_TOKEN ? new Bot(config.BOT_TOKEN) : null;

if (bot) {
  bot.command("start", async (ctx) => {
    if (!ctx.from) return;
    await prisma.user.upsert({
      where: { telegramId: String(ctx.from.id) },
      create: {
        telegramId: String(ctx.from.id),
        username: ctx.from.username ?? null,
        language: ctx.from.language_code ?? "en"
      },
      update: {
        username: ctx.from.username ?? null,
        language: ctx.from.language_code ?? "en"
      }
    });

    await ctx.reply(dashboardText(ctx.from.first_name ?? "Trader"), {
      parse_mode: "HTML",
      reply_markup: mainMenu
    });
  });

  bot.command("menu", async (ctx) => {
    await ctx.reply("<b>QUANTUM TRADES</b>\nSelect a module.", {
      parse_mode: "HTML",
      reply_markup: mainMenu
    });
  });

  bot.callbackQuery(/^menu:(.+)$/, async (ctx) => {
    const key = ctx.match[1] ?? "";
    const label = moduleLabels[key];
    if (!label) {
      await ctx.answerCallbackQuery({ text: "Unknown module." });
      return;
    }
    await ctx.answerCallbackQuery();
    await ctx.reply(
      `<b>QUANTUM TRADES</b>\n━━━━━━━━━━━━━━━━━━\n<b>${label.toUpperCase()}</b>\n\nThis module is being initialized. Live trading and automated signing are disabled.`,
      { parse_mode: "HTML", reply_markup: mainMenu }
    );
  });

  bot.catch((error) => {
    console.error("Telegram bot handler failed:", error.error instanceof Error
      ? error.error.message
      : "Unknown handler error");
  });
} else {
  console.warn("BOT_TOKEN is not configured; HTTP health checks are active and Telegram polling is disabled.");
}

let stopping = false;
async function shutdown(signal: string): Promise<void> {
  if (stopping) return;
  stopping = true;
  console.info(`Received ${signal}; shutting down.`);
  bot?.stop();
  await health.close();
  await prisma.$disconnect();
  process.exit(0);
}
process.once("SIGINT", () => void shutdown("SIGINT"));
process.once("SIGTERM", () => void shutdown("SIGTERM"));

await prisma.$connect();
databaseReady = true;
await health.listen({ host: config.API_HOST, port: config.API_PORT });
console.info("Database connected; health server listening.");

if (bot) {
  await bot.start({ onStart: (info) => console.info(`Telegram bot @${info.username} started.`) });
}
