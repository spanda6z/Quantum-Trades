import Fastify from "fastify";
import { Bot } from "grammy";
import { config } from "../../../packages/config/src/index.js";
import { prisma } from "../../../packages/database/src/index.js";
import { JupiterClient } from "../../../packages/jupiter/src/client.js";
import { SolanaRpcClient } from "../../../packages/solana/src/rpc.js";
import { dashboardText, mainMenu, moduleLabels } from "./menu.js";

const solana = new SolanaRpcClient({ endpoint: config.SOLANA_RPC_URL });
const jupiter = new JupiterClient({ baseUrl: config.JUPITER_BASE_URL, ...(config.JUPITER_API_KEY ? { apiKey: config.JUPITER_API_KEY } : {}) });

function parseUnits(value: string, decimals: number): bigint {
  if (!/^\\d+(?:\\.\\d+)?$/.test(value)) throw new Error("Enter a positive decimal amount.");
  const [whole = "0", fraction = ""] = value.split(".");
  if (fraction.length > decimals) throw new Error(`This token supports at most ${decimals} decimal places.`);
  const amount = BigInt(whole) * (10n ** BigInt(decimals)) +
    BigInt((fraction + "0".repeat(decimals)).slice(0, decimals) || "0");
  if (amount <= 0n) throw new Error("Amount must be greater than zero.");
  return amount;
}

function formatUnits(value: string, decimals: number): string {
  const raw = BigInt(value);
  const scale = 10n ** BigInt(decimals);
  const whole = raw / scale;
  const fraction = (raw % scale).toString().padStart(decimals, "0").replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : whole.toString();
}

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

  bot.command("quote", async (ctx) => {
    const parts = ctx.message?.text?.trim().split(/\\s+/).slice(1) ?? [];
    if (parts.length < 3 || parts.length > 4) {
      await ctx.reply(
        "<b>READ-ONLY QUOTE</b>\\nUsage: <code>/quote INPUT_MINT OUTPUT_MINT AMOUNT [SLIPPAGE_BPS]</code>\\nExample: <code>/quote So11111111111111111111111111111111111111112 EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v 0.1 100</code>\\nAmount is in the input token's normal units. No transaction is submitted.",
        { parse_mode: "HTML" }
      );
      return;
    }

    const [inputMint, outputMint, amountText, slippageText = "100"] = parts;
    const validMint = (mint: string) => /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(mint);
    if (!inputMint || !outputMint || !amountText || !validMint(inputMint) || !validMint(outputMint) || inputMint === outputMint) {
      await ctx.reply("Invalid token mint address. Check both Solana mint addresses and try again.");
      return;
    }
    const slippageBps = Number(slippageText);
    if (!Number.isInteger(slippageBps) || slippageBps < 1 || slippageBps > 5000) {
      await ctx.reply("Slippage must be an integer between 1 and 5000 basis points.");
      return;
    }

    try {
      const [inputDecimals, outputDecimals] = await Promise.all([
        solana.getTokenDecimals(inputMint),
        solana.getTokenDecimals(outputMint)
      ]);
      const amount = parseUnits(amountText, inputDecimals);
      const quote = await jupiter.getQuote({ inputMint, outputMint, amount, slippageBps });
      const impact = Number(quote.priceImpactPct);
      const impactText = Number.isFinite(impact) ? `${(impact * 100).toFixed(4)}%` : "Unavailable";
      await ctx.reply(
        "<b>JUPITER QUOTE — READ ONLY</b>\\n" +
        `You pay: <code>${formatUnits(quote.inAmount, inputDecimals)}</code>\\n` +
        `Estimated receive: <code>${formatUnits(quote.outAmount, outputDecimals)}</code>\\n` +
        `Minimum receive: <code>${formatUnits(quote.otherAmountThreshold, outputDecimals)}</code>\\n` +
        `Price impact: <code>${impactText}</code>\\n` +
        `Slippage: <code>${(slippageBps / 100).toFixed(2)}%</code>\\n\\n` +
        "<i>Indicative quote only. Prices and routes can change. No wallet was accessed and no transaction was submitted.</i>",
        { parse_mode: "HTML" }
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : "Quote unavailable.";
      await ctx.reply(`Quote unavailable: ${message.replace(/[<>&]/g, "")}`);
    }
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
