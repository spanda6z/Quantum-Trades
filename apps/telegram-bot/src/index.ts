import Fastify from "fastify";
import { Bot } from "grammy";
import { config } from "../../../packages/config/src/index.js";
import { prisma } from "../../../packages/database/src/index.js";
import { JupiterClient } from "../../../packages/jupiter/src/client.js";
import { SolanaRpcClient } from "../../../packages/solana/src/rpc.js";
import { JupiterTokenScanner } from "../../../packages/jupiter/src/token-scanner.js";
import { parseSolAmount, validateDcaInput } from "../../../packages/dca/src/strategy.js";
import { dashboardText, escapeHtml, mainMenu, moduleLabels } from "./menu.js";

const solana = new SolanaRpcClient({ endpoint: config.SOLANA_RPC_URL });
const jupiter = new JupiterClient({ baseUrl: config.JUPITER_BASE_URL, ...(config.JUPITER_API_KEY ? { apiKey: config.JUPITER_API_KEY } : {}) });
const tokenScanner = new JupiterTokenScanner({ baseUrl: config.JUPITER_BASE_URL, ...(config.JUPITER_API_KEY ? { apiKey: config.JUPITER_API_KEY } : {}) });

function parseUnits(value: string, decimals: number): bigint {
  if (!/^\d+(?:\.\d+)?$/.test(value)) throw new Error("Enter a positive decimal amount.");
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

async function ensureTelegramUser(from: { id: number; username?: string; language_code?: string }) {
  return prisma.user.upsert({
    where: { telegramId: String(from.id) },
    create: {
      telegramId: String(from.id),
      username: from.username ?? null,
      language: from.language_code ?? "en"
    },
    update: {
      username: from.username ?? null,
      language: from.language_code ?? "en"
    }
  });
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

  bot.command("wallets", async (ctx) => {
    if (!ctx.from) return;
    try {
      const user = await ensureTelegramUser(ctx.from);
      const wallets = await prisma.wallet.findMany({
        where: { userId: user.id },
        orderBy: [{ isDefault: "desc" }, { createdAt: "asc" }]
      });
      if (wallets.length === 0) {
        await ctx.reply("No wallets linked yet. Add a watch-only wallet with <code>/wallet add ADDRESS [LABEL]</code>.", { parse_mode: "HTML" });
        return;
      }
      const lines = await Promise.all(wallets.map(async (wallet) => {
        const balance = await solana.getBalance(wallet.publicKey);
        return `<b>${escapeHtml(wallet.label)}</b> — <code>${formatUnits(balance.toString(), 9)} SOL</code>\n<code>${wallet.publicKey}</code>`;
      }));
      await ctx.reply("<b>LINKED WALLETS</b>\n\n" + lines.join("\n\n") + "\n\n<i>Watch-only. No signing keys are stored or used.</i>", { parse_mode: "HTML" });
    } catch {
      await ctx.reply("Unable to load linked wallets right now. Please try again.");
    }
  });

  bot.command("wallet", async (ctx) => {
    if (!ctx.from) return;
    const parts = ctx.message?.text?.trim().split(/\s+/).slice(1) ?? [];
    if (parts[0] !== "add" || !parts[1]) {
      await ctx.reply("Usage: <code>/wallet add ADDRESS [LABEL]</code>\nThis adds a watch-only public address. It does not import a private key.", { parse_mode: "HTML" });
      return;
    }
    const address = parts[1];
    if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(address)) {
      await ctx.reply("That does not look like a valid Solana address.");
      return;
    }
    const label = (parts.slice(2).join(" ") || "Watch wallet").slice(0, 32);
    try {
      const user = await ensureTelegramUser(ctx.from);
      const existing = await prisma.wallet.findFirst({ where: { userId: user.id, publicKey: address, network: config.SOLANA_NETWORK } });
      if (existing) {
        await ctx.reply("That address is already linked to your account.");
        return;
      }
      const balance = await solana.getBalance(address);
      const existingCount = await prisma.wallet.count({ where: { userId: user.id } });
      await prisma.wallet.create({
        data: {
          userId: user.id,
          label,
          publicKey: address,
          kind: "EXTERNAL",
          isDefault: existingCount === 0,
          network: config.SOLANA_NETWORK
        }
      });
      await ctx.reply(
        `<b>WATCH-ONLY WALLET LINKED</b>\nName: <b>${escapeHtml(label)}</b>\nAddress: <code>${address}</code>\nBalance: <code>${formatUnits(balance.toString(), 9)} SOL</code>\n\n<i>No private key was requested or stored. This wallet cannot trade through the bot.</i>`,
        { parse_mode: "HTML" }
      );
    } catch {
      await ctx.reply("Could not link this address. It may already be linked, or the Solana RPC is temporarily unavailable.");
    }
  });

  bot.command("quote", async (ctx) => {
    const parts = ctx.message?.text?.trim().split(/\s+/).slice(1) ?? [];
    if (parts.length < 3 || parts.length > 4) {
      await ctx.reply(
        "<b>READ-ONLY QUOTE</b>\nUsage: <code>/quote INPUT_MINT OUTPUT_MINT AMOUNT [SLIPPAGE_BPS]</code>\nExample: <code>/quote So11111111111111111111111111111111111111112 EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v 0.1 100</code>\nAmount is in the input token's normal units. No transaction is submitted.",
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
        "<b>JUPITER QUOTE — READ ONLY</b>\n" +
        `You pay: <code>${formatUnits(quote.inAmount, inputDecimals)}</code>\n` +
        `Estimated receive: <code>${formatUnits(quote.outAmount, outputDecimals)}</code>\n` +
        `Minimum receive: <code>${formatUnits(quote.otherAmountThreshold, outputDecimals)}</code>\n` +
        `Price impact: <code>${impactText}</code>\n` +
        `Slippage: <code>${(slippageBps / 100).toFixed(2)}%</code>\n\n` +
        "<i>Indicative quote only. Prices and routes can change. No wallet was accessed and no transaction was submitted.</i>",
        { parse_mode: "HTML" }
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : "Quote unavailable.";
      await ctx.reply(`Quote unavailable: ${message.replace(/[<>&]/g, "")}`);
    }
  });




  bot.command("dca", async (ctx) => {
    if (!ctx.from) return;
    const user = await ensureTelegramUser(ctx.from);
    const parts = ctx.message?.text?.trim().split(/\\s+/).slice(1) ?? [];
    const action = parts[0]?.toLowerCase();

    if (!action || action === "help") {
      await ctx.reply(
        "<b>DCA ENGINE — STRATEGY SETUP</b>\\n" +
        "<code>/dca create TOKEN_MINT TOTAL_SOL INTERVAL_MIN PER_BUY_SOL [MAX_BUYS]</code>\\n" +
        "<code>/dca list</code>\\n<code>/dca pause STRATEGY_ID</code>\\n" +
        "<code>/dca resume STRATEGY_ID</code>\\n<code>/dca cancel STRATEGY_ID</code>\\n\\n" +
        "<i>Strategies are saved as drafts. Scheduling and trade execution are not enabled; no funds are moved.</i>",
        { parse_mode: "HTML" }
      );
      return;
    }

    if (action === "create") {
      if (parts.length < 5 || parts.length > 6) {
        await ctx.reply("Usage: <code>/dca create TOKEN_MINT TOTAL_SOL INTERVAL_MIN PER_BUY_SOL [MAX_BUYS]</code>", { parse_mode: "HTML" });
        return;
      }
      try {
        const tokenMint = parts[1] ?? "";
        const budgetLamports = parseSolAmount(parts[2] ?? "");
        const intervalMinutes = Number(parts[3]);
        const perBuyLamports = parseSolAmount(parts[4] ?? "");
        const maxPurchases = parts[5] === undefined ? undefined : Number(parts[5]);
        const validated = validateDcaInput({
          tokenMint,
          budgetLamports,
          intervalSeconds: intervalMinutes * 60,
          perBuyLamports,
          ...(maxPurchases === undefined ? {} : { maxPurchases })
        });
        const strategy = await prisma.dcaStrategy.create({
          data: {
            userId: user.id,
            name: `DCA ${tokenMint.slice(0, 5)}…`,
            status: "DRAFT",
            tokenMint: validated.tokenMint,
            budgetLamports: validated.budgetLamports,
            intervalSeconds: validated.intervalSeconds,
            perBuyLamports: validated.perBuyLamports,
            maxPurchases: validated.maxPurchases,
            maxDailyLamports: null,
            nextRunAt: null,
            config: {
              fundingAsset: "SOL",
              executionEnabled: false,
              schedulerEnabled: false,
              createdVia: "telegram"
            }
          }
        });
        await ctx.reply(
          "<b>DCA DRAFT CREATED</b>\\n" +
          `ID: <code>${strategy.id}</code>\\n` +
          `Token: <code>${validated.tokenMint}</code>\\n` +
          `Total budget: <code>${formatUnits(validated.budgetLamports.toString(), 9)} SOL</code>\\n` +
          `Per buy: <code>${formatUnits(validated.perBuyLamports.toString(), 9)} SOL</code>\\n` +
          `Interval: <code>${intervalMinutes} minutes</code>\\n` +
          `Maximum buys: <code>${validated.maxPurchases}</code>\\n` +
          "Status: <code>DRAFT — NOT RUNNING</code>\\n\\n" +
          "<i>This is a saved plan only. No schedule is active, no wallet is authorized, and no transaction will be submitted.</i>",
          { parse_mode: "HTML", reply_markup: mainMenu }
        );
      } catch (error) {
        const message = error instanceof Error ? error.message : "Could not create DCA draft.";
        await ctx.reply(escapeHtml(message), { parse_mode: "HTML" });
      }
      return;
    }

    if (action === "list") {
      const strategies = await prisma.dcaStrategy.findMany({
        where: { userId: user.id },
        orderBy: { createdAt: "desc" },
        take: 10
      });
      if (strategies.length === 0) {
        await ctx.reply("No DCA strategies saved yet. Use <code>/dca help</code> to create one.", { parse_mode: "HTML" });
        return;
      }
      const lines = strategies.map((strategy) =>
        `<b>${escapeHtml(strategy.name)}</b> · <code>${strategy.status}</code>\\n` +
        `ID: <code>${strategy.id}</code>\\n` +
        `Budget: <code>${formatUnits(strategy.budgetLamports.toString(), 9)} SOL</code> · ` +
        `Buy: <code>${formatUnits(strategy.perBuyLamports.toString(), 9)} SOL</code>\\n` +
        `Every: <code>${Math.round(strategy.intervalSeconds / 60)} min</code> · Max buys: <code>${strategy.maxPurchases ?? "n/a"}</code>`
      );
      await ctx.reply("<b>SAVED DCA STRATEGIES</b>\\n\\n" + lines.join("\\n\\n") +
        "\\n\\n<i>DRAFT means configured only. No strategy is currently executing.</i>", { parse_mode: "HTML", reply_markup: mainMenu });
      return;
    }

    if (["pause", "resume", "cancel"].includes(action)) {
      const id = parts[1];
      if (!id) {
        await ctx.reply(`Usage: <code>/dca ${action} STRATEGY_ID</code>`, { parse_mode: "HTML" });
        return;
      }
      const existing = await prisma.dcaStrategy.findFirst({ where: { id, userId: user.id } });
      if (!existing) {
        await ctx.reply("DCA strategy not found in your account.");
        return;
      }
      if (existing.status === "CANCELLED" || existing.status === "COMPLETED") {
        await ctx.reply(`This strategy is already ${existing.status.toLowerCase()} and cannot be changed.`);
        return;
      }
      const nextStatus = action === "pause" ? "PAUSED" : action === "cancel" ? "CANCELLED" : "DRAFT";
      await prisma.dcaStrategy.update({ where: { id: existing.id }, data: { status: nextStatus, nextRunAt: null } });
      const detail = action === "resume"
        ? "Returned to DRAFT. Resuming does not start a scheduler or place trades."
        : action === "pause"
          ? "Paused. No scheduler or trade execution is active."
          : "Cancelled. The saved plan remains in history.";
      await ctx.reply(`DCA strategy <code>${existing.id}</code> status: <code>${nextStatus}</code>.\\n${detail}`, { parse_mode: "HTML" });
      return;
    }

    await ctx.reply("Unknown DCA action. Use <code>/dca help</code>.", { parse_mode: "HTML" });
  });

  bot.command("positions", async (ctx) => {
    if (!ctx.from) return;
    try {
      const user = await ensureTelegramUser(ctx.from);
      const wallets = await prisma.wallet.findMany({
        where: { userId: user.id },
        orderBy: [{ isDefault: "desc" }, { createdAt: "asc" }]
      });
      if (wallets.length === 0) {
        await ctx.reply("No linked wallets yet. Add a watch-only address with <code>/wallet add ADDRESS [LABEL]</code>.", { parse_mode: "HTML" });
        return;
      }
      const snapshots = await Promise.all(wallets.map(async (wallet) => ({
        wallet,
        sol: await solana.getBalance(wallet.publicKey),
        tokens: await solana.getTokenBalances(wallet.publicKey)
      })));
      const lines: string[] = ["<b>ON-CHAIN POSITIONS</b>", "<i>Live balances from linked public addresses; market value and P&amp;L are not included.</i>", ""];
      let shown = 0;
      for (const snapshot of snapshots) {
        lines.push(`<b>${escapeHtml(snapshot.wallet.label)}</b> · SOL <code>${formatUnits(snapshot.sol.toString(), 9)}</code>`);
        if (snapshot.tokens.length === 0) {
          lines.push("<i>No SPL token balances detected.</i>");
        } else {
          for (const token of snapshot.tokens.slice(0, 5)) {
            if (shown >= 20) break;
            lines.push(`<code>${formatUnits(token.amount, token.decimals)}</code> · <code>${token.mint}</code>`);
            shown += 1;
          }
          if (snapshot.tokens.length > 5) lines.push(`<i>+${snapshot.tokens.length - 5} additional token balances</i>`);
        }
        lines.push("");
      }
      await ctx.reply(lines.join("\n"), { parse_mode: "HTML", reply_markup: mainMenu });
    } catch {
      await ctx.reply("Unable to load on-chain positions right now. Please try again.");
    }
  });

  bot.command("scan", async (ctx) => {
    const query = ctx.message?.text?.trim().split(/\s+/).slice(1).join(" ") ?? "";
    if (!query || query.length > 64) {
      await ctx.reply(
        "<b>TOKEN SCANNER</b>\nUsage: <code>/scan TOKEN_MINT</code>\nProvide a Solana token mint address. Symbol/name search is supported, but may return multiple matches.",
        { parse_mode: "HTML" }
      );
      return;
    }
    if (query.includes(" ") && !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(query)) {
      await ctx.reply("For an unambiguous scan, use the token's mint address: <code>/scan TOKEN_MINT</code>.", { parse_mode: "HTML" });
      return;
    }
    try {
      const matches = await tokenScanner.search(query);
      if (matches.length === 0) {
        await ctx.reply("No matching token was returned by the market-data provider. Check the mint address and try again.");
        return;
      }
      const exact = matches.find((token) => token.id === query);
      const token = exact ?? (matches.length === 1 ? matches[0] : null);
      if (!token) {
        const choices = matches.slice(0, 5).map((item) =>
          `• <b>${escapeHtml(item.symbol ?? item.name ?? "Unknown")}</b> — <code>${item.id}</code>`
        );
        await ctx.reply("<b>MULTIPLE TOKENS FOUND</b>\nUse the exact mint address:\n\n" + choices.join("\n"), { parse_mode: "HTML" });
        return;
      }
      const money = (value: number | undefined) => value === undefined ? "n/a" :
        value >= 1 ? `$${value.toLocaleString("en-US", { maximumFractionDigits: 2 })}` :
        `$${value.toPrecision(4)}`;
      const percent = (value: number | undefined) => value === undefined ? "n/a" : `${value.toFixed(2)}%`;
      const audit = token.audit;
      const riskLines = [
        audit?.mintAuthority !== undefined ? `Mint authority: <code>${audit.mintAuthority === null ? "revoked" : "active"}</code>` : "Mint authority: n/a",
        audit?.freezeAuthority !== undefined ? `Freeze authority: <code>${audit.freezeAuthority === null ? "revoked" : "active"}</code>` : "Freeze authority: n/a",
        audit?.topHoldersPercentage !== undefined ? `Top holders: <code>${percent(audit.topHoldersPercentage)}</code>` : "Top holders: n/a",
        audit?.devBalancePercentage !== undefined ? `Developer balance: <code>${percent(audit.devBalancePercentage)}</code>` : "Developer balance: n/a",
        audit?.isSus !== undefined ? `Provider suspicion flag: <code>${audit.isSus ? "flagged" : "not flagged"}</code>` : "Provider suspicion flag: n/a"
      ];
      const stats = token.stats24h;
      const change = stats?.priceChange;
      const flow = stats?.buyVolume !== undefined || stats?.sellVolume !== undefined
        ? `24h buy/sell volume: <code>${money(stats.buyVolume)} / ${money(stats.sellVolume)}</code>`
        : "24h buy/sell volume: n/a";
      await ctx.reply(
        `<b>TOKEN SCAN — MARKET DATA</b>\n` +
        `<b>${escapeHtml(token.name ?? "Unknown token")} (${escapeHtml(token.symbol ?? "N/A")})</b>` +
        `\nPrice: <code>${money(token.usdPrice)}</code>` +
        `\nMarket cap: <code>${money(token.mcap)}</code>` +
        `\nLiquidity: <code>${money(token.liquidity)}</code>` +
        `\nHolders: <code>${token.holderCount?.toLocaleString("en-US") ?? "n/a"}</code>` +
        `\n24h price change: <code>${percent(change)}</code>` +
        `\n${flow}\n\n<b>RISK INDICATORS</b>\n${riskLines.join("\n")}` +
        `\n\nMint: <code>${token.id}</code>` +
        "\n\n<i>Provider data can be incomplete or delayed. These indicators are not an audit, do not establish token safety, and cannot guarantee protection from scams or losses. Read-only scan; no trade is placed.</i>",
        { parse_mode: "HTML", reply_markup: mainMenu }
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : "Token scan unavailable.";
      await ctx.reply(`Token scan unavailable: ${message.replace(/[<>&]/g, "")}`);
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
    if (key === "wallets") {
      await ctx.reply("<b>WALLET MANAGER</b>\nAdd a public address: <code>/wallet add ADDRESS [LABEL]</code>\nView linked balances: <code>/wallets</code>\n\n<i>Watch-only mode. Key import and transaction signing are not enabled.</i>", { parse_mode: "HTML", reply_markup: mainMenu });
      return;
    }
    if (key === "dca") {
      await ctx.reply("<b>DCA ENGINE</b>\\nCreate a saved strategy with <code>/dca create TOKEN_MINT TOTAL_SOL INTERVAL_MIN PER_BUY_SOL [MAX_BUYS]</code>.\\nView and manage drafts with <code>/dca list</code> and <code>/dca help</code>.\\n\\nScheduling and execution are not enabled.", { parse_mode: "HTML", reply_markup: mainMenu });
      return;
    }
    if (key === "positions") {
      await ctx.reply("<b>POSITIONS</b>\nView live SOL and SPL token balances across linked wallets with <code>/positions</code>.\n\nThis is a balance view only; market valuation and P&amp;L are not yet included.", { parse_mode: "HTML", reply_markup: mainMenu });
      return;
    }
    if (key === "scanner") {
      await ctx.reply("<b>TOKEN SCANNER</b>\nScan a Solana token using <code>/scan TOKEN_MINT</code>.\n\nThe scanner displays available market data and provider risk indicators. They are not a safety guarantee. Scanning is read-only.", { parse_mode: "HTML", reply_markup: mainMenu });
      return;
    }
    if (key === "trade") {
      await ctx.reply("<b>TRADE TERMINAL — QUOTE ONLY</b>\nUse <code>/quote INPUT_MINT OUTPUT_MINT AMOUNT [SLIPPAGE_BPS]</code>.\n\n<i>Quotes are indicative. No transaction is built or submitted.</i>", { parse_mode: "HTML", reply_markup: mainMenu });
      return;
    }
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
