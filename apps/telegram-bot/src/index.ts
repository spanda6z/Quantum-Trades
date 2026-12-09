import { Bot } from "grammy";
import { config } from "../../../packages/config/src/index.js";
import { dashboardText, mainMenu, moduleLabels } from "./menu.js";

if (!config.BOT_TOKEN) {
  throw new Error("BOT_TOKEN is required to start the Telegram bot.");
}

const bot = new Bot(config.BOT_TOKEN);

bot.command("start", async (ctx) => {
  const displayName = ctx.from?.first_name ?? "Trader";
  await ctx.reply(dashboardText(displayName), {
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
    `<b>⚡ QUANTUM TRADES</b>\n━━━━━━━━━━━━━━━━━━\n<b>${label.toUpperCase()}</b>\n\nThis module is being initialized. No live trades can be executed from this screen yet.`,
    { parse_mode: "HTML", reply_markup: mainMenu }
  );
});

bot.catch((error) => {
  // Do not log update payloads or wallet-related user content.
  console.error("Telegram bot handler failed:", error.error);
});

await bot.start();
