import { Bot } from "grammy";
import { config } from "../../../packages/config/src/index.js";
import { prisma } from "../../../packages/database/src/index.js";
import { dashboardText, mainMenu, moduleLabels } from "./menu.js";

if (!config.BOT_TOKEN) {
  throw new Error("BOT_TOKEN is required. Set it in the Railway service variables before starting the bot.");
}

const bot = new Bot(config.BOT_TOKEN);
let stopping = false;

bot.command("start", async (ctx) => {
  if (!ctx.from) return;
  const user = await prisma.user.upsert({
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

  const displayName = ctx.from.first_name ?? "Trader";
  await ctx.reply(dashboardText(displayName), {
    parse_mode: "HTML",
    reply_markup: mainMenu
  });
  // Keep the DB write explicit; no wallet secrets or Telegram message contents are persisted.
  void user.id;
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
  // Avoid logging update payloads, user content, wallet data, or credentials.
  console.error("Telegram bot handler failed:", error.error instanceof Error
    ? error.error.message
    : "Unknown handler error");
});

async function shutdown(signal: string): Promise<void> {
  if (stopping) return;
  stopping = true;
  console.info(`Received ${signal}; stopping Telegram polling.`);
  bot.stop();
  await prisma.$disconnect();
  process.exit(0);
}

process.once("SIGINT", () => void shutdown("SIGINT"));
process.once("SIGTERM", () => void shutdown("SIGTERM"));

await prisma.$connect();
console.info("Database connection established.");
await bot.start({
  onStart: (botInfo) => console.info(`Telegram bot @${botInfo.username} started.`)
});
