import Fastify from "fastify";
import { generateKeyPairSync, randomBytes } from "node:crypto";
import { Bot, InlineKeyboard } from "grammy";
import { config } from "../../../packages/config/src/index.js";
import { prisma } from "../../../packages/database/src/index.js";
import { JupiterClient } from "../../../packages/jupiter/src/client.js";
import { SolanaRpcClient } from "../../../packages/solana/src/rpc.js";
import { JupiterTokenScanner } from "../../../packages/jupiter/src/token-scanner.js";
import { parseSolAmount, validateDcaInput } from "../../../packages/dca/src/strategy.js";
import { backupDoneKeyboard, escapeHtml, guardianKeyboard, introText, languageKeyboard, mainMenu, moduleLabels, walletChoiceKeyboard, walletMenu, walletChoiceText } from "./menu.js";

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
      username: from.username ?? null
    }
  });
}



function encodeBase58(bytes: Uint8Array): string {
  const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  let value = BigInt("0x" + Buffer.from(bytes).toString("hex"));
  let encoded = "";
  while (value > 0n) {
    const remainder = Number(value % 58n);
    encoded = alphabet[remainder] + encoded;
    value /= 58n;
  }
  for (const byte of bytes) {
    if (byte !== 0) break;
    encoded = "1" + encoded;
  }
  return encoded || "1";
}

async function createGeneratedWallet(userId: string, label = "Quantum Wallet") {
  const pair = generateKeyPairSync("ed25519");
  const privateDer = pair.privateKey.export({ format: "der", type: "pkcs8" }) as Buffer;
  const publicDer = pair.publicKey.export({ format: "der", type: "spki" }) as Buffer;
  const seed = privateDer.subarray(privateDer.length - 32);
  const publicBytes = publicDer.subarray(publicDer.length - 32);
  const secretKey = Buffer.concat([seed, publicBytes]);
  const publicKey = encodeBase58(publicBytes);
  const privateKey = encodeBase58(secretKey);
  const existingCount = await prisma.wallet.count({ where: { userId } });
  await prisma.wallet.create({
    data: { userId, label, publicKey, kind: "GENERATED", isDefault: existingCount === 0, network: config.SOLANA_NETWORK }
  });
  return { publicKey, privateKey };
}

async function renderDashboard(userId: string, displayName: string): Promise<string> {
  const wallet = await prisma.wallet.findFirst({
    where: { userId, isDefault: true },
    orderBy: { createdAt: "asc" }
  }) ?? await prisma.wallet.findFirst({ where: { userId }, orderBy: { createdAt: "asc" } });

  const lines = [
    "<b>⚡ QUANTUM TRADES</b>",
    "━━━━━━━━━━━━━━━━━━",
    "👛 <b>WALLET MANAGEMENT</b>",
    wallet ? "Wallet: <b>" + escapeHtml(wallet.label) + "</b>" : "Wallet: <b>Not connected</b>",
    wallet ? "Address: <code>" + wallet.publicKey.slice(0, 6) + "..." + wallet.publicKey.slice(-4) + "</code>" : "Address: —",
    ""
  ];

  if (wallet) {
    try {
      const [lamports, tokenBalances] = await Promise.all([
        solana.getBalance(wallet.publicKey),
        solana.getTokenBalances(wallet.publicKey)
      ]);
      const holdings = tokenBalances.filter((token) => BigInt(token.amount) > 0n).length;
      lines.push(
        "◎ SOL BALANCE: <b>" + formatUnits(lamports.toString(), 9) + " SOL</b>",
        "💵 USD VALUE: Not available",
        "🪙 TOKEN HOLDINGS: " + holdings,
        "📊 OPEN POSITIONS: Not calculated",
        "",
        "━━━━━━━━━━━━━━━━━━",
        "🔐 <b>WALLET SECURITY</b>",
        "Status: " + (wallet.kind === "EXTERNAL" ? "Watch-only" : "Generated key shown once; not stored"),
        "Network: " + escapeHtml(wallet.network),
        "Wallet Type: " + (wallet.kind === "EXTERNAL" ? "Watch-only" : "Non-custodial key export"),
        "Signing: Disabled"
      );
    } catch {
      lines.push("◎ SOL BALANCE: Temporarily unavailable", "💵 USD VALUE: Not available", "🪙 TOKEN HOLDINGS: Not available", "", "🔐 Wallet data could not be refreshed from Solana RPC.");
    }
  } else {
    lines.push(
      "◎ SOL BALANCE: —",
      "💵 USD VALUE: —",
      "🪙 TOKEN HOLDINGS: —",
      "📊 OPEN POSITIONS: —",
      "",
      "━━━━━━━━━━━━━━━━━━",
      "🔐 <b>WALLET SECURITY</b>",
      "Status: No wallet connected",
      "Network: Solana Mainnet",
      "Wallet Type: —"
    );
  }
  lines.push("", "Welcome, " + escapeHtml(displayName) + ".", "", "Select a module below.");
  return lines.join("\n");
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
    let user = await prisma.user.upsert({
      where: { telegramId: String(ctx.from.id) },
      create: {
        telegramId: String(ctx.from.id),
        username: ctx.from.username ?? null,
        language: ctx.from.language_code ?? "en"
      },
      update: { username: ctx.from.username ?? null }
    });
    if (!user.referralCode) {
      await prisma.user.updateMany({
        where: { id: user.id, referralCode: null },
        data: { referralCode: randomBytes(6).toString("hex") }
      });
      user = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    }
    const startPayload = ctx.message?.text?.trim().split(/\s+/)[1] ?? "";
    if (startPayload.startsWith("ref_")) {
      const referralCode = startPayload.slice(4).toLowerCase();
      const owner = await prisma.user.findFirst({ where: { referralCode } });
      if (owner && owner.id !== user.id) {
        await prisma.referralLedger.createMany({
          data: [{ ownerUserId: owner.id, referredUserId: user.id }],
          skipDuplicates: true
        });
      }
    }

    if (!user.onboardingCompleted) {
      await ctx.reply(introText(user.language, ctx.from.first_name ?? "Trader"), {
        parse_mode: "HTML",
        reply_markup: languageKeyboard
      });
      return;
    }
    await ctx.reply(await renderDashboard(user.id, ctx.from.first_name ?? "Trader"), {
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
        return `<b>${escapeHtml(wallet.label)}</b> · <code>${formatUnits(balance.toString(), 9)} SOL</code>\nID: <code>${wallet.id}</code>\n<code>${wallet.publicKey}</code>${wallet.isDefault ? " · DEFAULT" : ""}`;
      }));
      await ctx.reply("<b>LINKED WALLETS</b>\n\n" + lines.join("\n\n") + "\n\n<i>Watch-only. No signing keys are stored or used.</i>", { parse_mode: "HTML" });
    } catch {
      await ctx.reply("Unable to load linked wallets right now. Please try again.");
    }
  });

  bot.command("wallet", async (ctx) => {
    if (!ctx.from) return;
    const user = await ensureTelegramUser(ctx.from);
    const parts = ctx.message?.text?.trim().split(/\s+/).slice(1) ?? [];
    const action = parts[0]?.toLowerCase();

    if (action === "generate") {
      try {
        const created = await createGeneratedWallet(user.id, parts.slice(1).join(" ") || "Quantum Wallet");
        const keyMessage = await ctx.reply(
          "<b>NEW SOLANA WALLET CREATED</b>\nPublic address:\n<code>" + created.publicKey + "</code>\n\n" +
          "<b>RECOVERY KEY — SHOWN ONCE</b>\n<code>" + created.privateKey + "</code>\n\n" +
          "<b>Important:</b> Save this key offline. Anyone with it can control the wallet. Quantum Trades does not store it. This Telegram message is not a secure backup and may be visible in notifications or linked devices. Do not share it.",
          { parse_mode: "HTML", protect_content: true }
        );
        const chatId = ctx.chat?.id;
        if (chatId !== undefined) setTimeout(() => { void ctx.api.deleteMessage(chatId, keyMessage.message_id).catch(() => undefined); }, 5 * 60 * 1000);
      } catch {
        await ctx.reply("Wallet creation failed. No recovery key was saved. Please try again.");
      }
      return;
    }

    if (action === "add") {
      const address = parts[1] ?? "";
      if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(address)) {
        await ctx.reply("Usage: <code>/wallet add ADDRESS [LABEL]</code>", { parse_mode: "HTML" });
        return;
      }
      const label = (parts.slice(2).join(" ") || "Watch wallet").slice(0, 32);
      try {
        const existing = await prisma.wallet.findFirst({
          where: { userId: user.id, publicKey: address, network: config.SOLANA_NETWORK }
        });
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
          "<b>WATCH-ONLY WALLET LINKED</b>\nName: <b>" + escapeHtml(label) + "</b>\n" +
          "Address: <code>" + address + "</code>\nBalance: <code>" +
          formatUnits(balance.toString(), 9) + " SOL</code>\n\n" +
          "<i>No private key was requested or stored. This wallet cannot sign transactions.</i>",
          { parse_mode: "HTML" }
        );
      } catch {
        await ctx.reply("Could not link this address. It may already be linked, or the Solana RPC is temporarily unavailable.");
      }
      return;
    }

    if (action === "default") {
      const walletId = parts[1];
      if (!walletId) {
        await ctx.reply("Usage: <code>/wallet default WALLET_ID</code>. Find IDs with <code>/wallets</code>.", { parse_mode: "HTML" });
        return;
      }
      const wallet = await prisma.wallet.findFirst({ where: { id: walletId, userId: user.id } });
      if (!wallet) {
        await ctx.reply("Wallet not found in your account.");
        return;
      }
      await prisma.$transaction([
        prisma.wallet.updateMany({ where: { userId: user.id, isDefault: true }, data: { isDefault: false } }),
        prisma.wallet.update({ where: { id: wallet.id }, data: { isDefault: true } })
      ]);
      await ctx.reply("<b>DEFAULT WALLET UPDATED</b>\n" + escapeHtml(wallet.label) +
        " is now your selected default watch-only wallet.", { parse_mode: "HTML" });
      return;
    }

    if (action === "rename") {
      const walletId = parts[1];
      const label = parts.slice(2).join(" ").trim().slice(0, 32);
      if (!walletId || !label) {
        await ctx.reply("Usage: <code>/wallet rename WALLET_ID NEW_LABEL</code>. Find IDs with <code>/wallets</code>.", { parse_mode: "HTML" });
        return;
      }
      const wallet = await prisma.wallet.findFirst({ where: { id: walletId, userId: user.id } });
      if (!wallet) {
        await ctx.reply("Wallet not found in your account.");
        return;
      }
      await prisma.wallet.update({ where: { id: wallet.id }, data: { label } });
      await ctx.reply("<b>WALLET RENAMED</b>\n" + escapeHtml(label), { parse_mode: "HTML" });
      return;
    }

    if (action === "remove") {
      const walletId = parts[1];
      if (!walletId) {
        await ctx.reply("Usage: <code>/wallet remove WALLET_ID</code>. Find IDs with <code>/wallets</code>.", { parse_mode: "HTML" });
        return;
      }
      const wallet = await prisma.wallet.findFirst({ where: { id: walletId, userId: user.id } });
      if (!wallet) {
        await ctx.reply("Wallet not found in your account.");
        return;
      }
      const [authorizationCount, orderCount] = await Promise.all([
        prisma.walletAuthorization.count({ where: { walletId: wallet.id } }),
        prisma.tradingOrder.count({ where: { walletId: wallet.id, status: { in: ["PENDING", "TRIGGERED", "SUBMITTED"] } } })
      ]);
      if (authorizationCount > 0 || orderCount > 0) {
        await ctx.reply("This wallet has authorization or non-terminal order records. Revoke/cancel those records before unlinking it.");
        return;
      }
      await prisma.$transaction(async (tx) => {
        await tx.wallet.delete({ where: { id: wallet.id } });
        if (wallet.isDefault) {
          const next = await tx.wallet.findFirst({
            where: { userId: user.id },
            orderBy: { createdAt: "asc" }
          });
          if (next) await tx.wallet.update({ where: { id: next.id }, data: { isDefault: true } });
        }
      });
      await ctx.reply("Wallet unlinked from this account. No on-chain assets were moved or changed.");
      return;
    }

    await ctx.reply(
      "<b>WALLET MANAGER</b>\n" +
      "<code>/wallet add ADDRESS [LABEL]</code>\n" +
      "<code>/wallet default WALLET_ID</code>\n" +
      "<code>/wallet remove WALLET_ID</code>\n" +
      "<code>/wallets</code>\n\n" +
      "<i>All linked wallets are watch-only. Never send a seed phrase or private key to the bot.</i>",
      { parse_mode: "HTML" }
    );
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
    const parts = ctx.message?.text?.trim().split(/\s+/).slice(1) ?? [];
    const action = parts[0]?.toLowerCase();

    if (!action || action === "help") {
      await ctx.reply(
        "<b>DCA ENGINE — STRATEGY SETUP</b>\n" +
        "<code>/dca create TOKEN_MINT TOTAL_SOL INTERVAL_MIN PER_BUY_SOL [MAX_BUYS]</code>\n" +
        "<code>/dca list</code>\n<code>/dca pause STRATEGY_ID</code>\n" +
        "<code>/dca resume STRATEGY_ID</code>\n<code>/dca cancel STRATEGY_ID</code>\n\n" +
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
          "<b>DCA DRAFT CREATED</b>\n" +
          `ID: <code>${strategy.id}</code>\n` +
          `Token: <code>${validated.tokenMint}</code>\n` +
          `Total budget: <code>${formatUnits(validated.budgetLamports.toString(), 9)} SOL</code>\n` +
          `Per buy: <code>${formatUnits(validated.perBuyLamports.toString(), 9)} SOL</code>\n` +
          `Interval: <code>${intervalMinutes} minutes</code>\n` +
          `Maximum buys: <code>${validated.maxPurchases}</code>\n` +
          "Status: <code>DRAFT — NOT RUNNING</code>\n\n" +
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
        `<b>${escapeHtml(strategy.name)}</b> · <code>${strategy.status}</code>\n` +
        `ID: <code>${strategy.id}</code>\n` +
        `Budget: <code>${formatUnits(strategy.budgetLamports.toString(), 9)} SOL</code> · ` +
        `Buy: <code>${formatUnits(strategy.perBuyLamports.toString(), 9)} SOL</code>\n` +
        `Every: <code>${Math.round(strategy.intervalSeconds / 60)} min</code> · Max buys: <code>${strategy.maxPurchases ?? "n/a"}</code>`
      );
      await ctx.reply("<b>SAVED DCA STRATEGIES</b>\n\n" + lines.join("\n\n") +
        "\n\n<i>DRAFT means configured only. No strategy is currently executing.</i>", { parse_mode: "HTML", reply_markup: mainMenu });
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
      await ctx.reply(`DCA strategy <code>${existing.id}</code> status: <code>${nextStatus}</code>.\n${detail}`, { parse_mode: "HTML" });
      return;
    }

    await ctx.reply("Unknown DCA action. Use <code>/dca help</code>.", { parse_mode: "HTML" });
  });

  bot.command("track", async (ctx) => {
    if (!ctx.from) return;
    const user = await ensureTelegramUser(ctx.from);
    const parts = ctx.message?.text?.trim().split(/\s+/).slice(1) ?? [];
    const action = parts[0]?.toLowerCase();

    if (!action || action === "help") {
      await ctx.reply(
        "<b>SIGNAL WALLETS</b>\n" +
        "<code>/track add WALLET_ADDRESS</code>\n" +
        "<code>/track list</code>\n" +
        "<code>/track remove WALLET_ADDRESS</code>\n\n" +
        "<i>Tracking is read-only. Adding a wallet does not copy trades or authorize spending.</i>",
        { parse_mode: "HTML" }
      );
      return;
    }

    if (action === "add") {
      const address = parts[1] ?? "";
      if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(address)) {
        await ctx.reply("Provide a valid Solana public wallet address: <code>/track add WALLET_ADDRESS</code>", { parse_mode: "HTML" });
        return;
      }
      try {
        await solana.getBalance(address);
        const existing = await prisma.trackedWallet.findUnique({
          where: { userId_address: { userId: user.id, address } }
        });
        if (existing) {
          await ctx.reply("That wallet is already in your Signal Wallets list.");
          return;
        }
        await prisma.trackedWallet.create({
          data: { userId: user.id, address, category: "SMART_MONEY", alerts: { buys: true, sells: true }, isActive: true }
        });
        await ctx.reply(
          "<b>SIGNAL WALLET ADDED</b>\n" +
          "Address: <code>" + address + "</code>\n" +
          "Category: <code>SMART_MONEY</code>\n" +
          "Monitoring: <code>ACTIVE · READ ONLY</code>\n\n" +
          "<i>No trades will be copied automatically.</i>",
          { parse_mode: "HTML", reply_markup: mainMenu }
        );
      } catch {
        await ctx.reply("Could not add this wallet. Check the address and try again.");
      }
      return;
    }

    if (action === "list") {
      const wallets = await prisma.trackedWallet.findMany({
        where: { userId: user.id },
        orderBy: { createdAt: "desc" },
        take: 20
      });
      if (wallets.length === 0) {
        await ctx.reply("No Signal Wallets tracked. Use <code>/track add WALLET_ADDRESS</code>.", { parse_mode: "HTML" });
        return;
      }
      const lines = wallets.map((wallet) =>
        "<code>" + wallet.address + "</code>\nCategory: <code>" + escapeHtml(wallet.category) +
        "</code> · Status: <code>" + (wallet.isActive ? "ACTIVE" : "INACTIVE") + "</code>"
      );
      await ctx.reply("<b>TRACKED SIGNAL WALLETS</b>\n\n" + lines.join("\n\n"), { parse_mode: "HTML", reply_markup: mainMenu });
      return;
    }

    if (action === "remove") {
      const address = parts[1] ?? "";
      if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(address)) {
        await ctx.reply("Usage: <code>/track remove WALLET_ADDRESS</code>", { parse_mode: "HTML" });
        return;
      }
      const removed = await prisma.trackedWallet.deleteMany({ where: { userId: user.id, address } });
      await ctx.reply(removed.count ? "Signal wallet removed from your tracking list." : "That address was not in your tracking list.");
      return;
    }

    await ctx.reply("Unknown action. Use <code>/track help</code>.", { parse_mode: "HTML" });
  });

  bot.command("copy", async (ctx) => {
    if (!ctx.from) return;
    const user = await ensureTelegramUser(ctx.from);
    const parts = ctx.message?.text?.trim().split(/\s+/).slice(1) ?? [];
    const action = parts[0]?.toLowerCase();

    if (!action || action === "help") {
      await ctx.reply(
        "<b>COPY TRADING — CONFIGURATION</b>\n" +
        "<code>/copy create SOURCE_WALLET MAX_TRADE_SOL DAILY_BUDGET_SOL [FIXED_BUY_SOL]</code>\n" +
        "<code>/copy list</code>\n<code>/copy pause STRATEGY_ID</code>\n" +
        "<code>/copy resume STRATEGY_ID</code>\n<code>/copy cancel STRATEGY_ID</code>\n\n" +
        "<i>Create a Signal Wallet first with /track add. Strategies are saved as drafts only; no trades are copied and no funds are moved.</i>",
        { parse_mode: "HTML" }
      );
      return;
    }

    if (action === "create") {
      if (parts.length < 4 || parts.length > 5) {
        await ctx.reply("Usage: <code>/copy create SOURCE_WALLET MAX_TRADE_SOL DAILY_BUDGET_SOL [FIXED_BUY_SOL]</code>", { parse_mode: "HTML" });
        return;
      }
      try {
        const sourceWallet = parts[1] ?? "";
        if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(sourceWallet)) {
          throw new Error("Source wallet must be a valid Solana address.");
        }
        const maxTradeLamports = parseSolAmount(parts[2] ?? "");
        const dailyBudgetLamports = parseSolAmount(parts[3] ?? "");
        const fixedBuyLamports = parts[4] === undefined ? null : parseSolAmount(parts[4]);
        if (maxTradeLamports > dailyBudgetLamports) {
          throw new Error("Maximum trade size cannot exceed the daily budget.");
        }
        if (fixedBuyLamports !== null && fixedBuyLamports > maxTradeLamports) {
          throw new Error("Fixed buy size cannot exceed the maximum trade size.");
        }
        const tracked = await prisma.trackedWallet.findUnique({
          where: { userId_address: { userId: user.id, address: sourceWallet } }
        });
        if (!tracked || !tracked.isActive) {
          throw new Error("Track this source wallet first with /track add WALLET_ADDRESS.");
        }
        const strategy = await prisma.copyStrategy.create({
          data: {
            userId: user.id,
            sourceWallet,
            status: "DRAFT",
            fixedBuyLamports,
            maxTradeLamports,
            dailyBudgetLamports,
            maxSlippageBps: 100,
            config: {
              executionEnabled: false,
              schedulerEnabled: false,
              copyBuys: true,
              copySells: false,
              minLiquidityUsd: 10000,
              maxPriceImpactBps: 300,
              requireManualApproval: true,
              createdVia: "telegram"
            }
          }
        });
        const sizing = fixedBuyLamports === null
          ? "Proportional / capped"
          : formatUnits(fixedBuyLamports.toString(), 9) + " SOL fixed";
        await ctx.reply(
          "<b>COPY STRATEGY DRAFT CREATED</b>\n" +
          "ID: <code>" + strategy.id + "</code>\n" +
          "Source: <code>" + sourceWallet + "</code>\n" +
          "Max trade: <code>" + formatUnits(maxTradeLamports.toString(), 9) + " SOL</code>\n" +
          "Daily budget: <code>" + formatUnits(dailyBudgetLamports.toString(), 9) + " SOL</code>\n" +
          "Buy sizing: <code>" + sizing + "</code>\n" +
          "Status: <code>DRAFT — NOT RUNNING</code>\n\n" +
          "<i>Copying is disabled. No signer, scheduler, or transaction execution is connected.</i>",
          { parse_mode: "HTML", reply_markup: mainMenu }
        );
      } catch (error) {
        const message = error instanceof Error ? error.message : "Could not create copy strategy.";
        await ctx.reply(escapeHtml(message), { parse_mode: "HTML" });
      }
      return;
    }

    if (action === "list") {
      const strategies = await prisma.copyStrategy.findMany({
        where: { userId: user.id },
        orderBy: { createdAt: "desc" },
        take: 10
      });
      if (strategies.length === 0) {
        await ctx.reply("No copy strategies saved. Use <code>/copy help</code>.", { parse_mode: "HTML" });
        return;
      }
      const lines = strategies.map((strategy) =>
        "<b>Copy " + strategy.sourceWallet.slice(0, 6) + "…</b> · <code>" + strategy.status + "</code>\n" +
        "ID: <code>" + strategy.id + "</code>\n" +
        "Max trade: <code>" + formatUnits(strategy.maxTradeLamports.toString(), 9) + " SOL</code> · " +
        "Daily: <code>" + formatUnits(strategy.dailyBudgetLamports.toString(), 9) + " SOL</code>"
      );
      await ctx.reply("<b>COPY STRATEGIES</b>\n\n" + lines.join("\n\n") +
        "\n\n<i>Drafts are configuration records only. No source-wallet trades are being copied.</i>",
        { parse_mode: "HTML", reply_markup: mainMenu });
      return;
    }

    if (["pause", "resume", "cancel"].includes(action)) {
      const id = parts[1];
      if (!id) {
        await ctx.reply("Usage: <code>/copy " + action + " STRATEGY_ID</code>", { parse_mode: "HTML" });
        return;
      }
      const existing = await prisma.copyStrategy.findFirst({ where: { id, userId: user.id } });
      if (!existing) {
        await ctx.reply("Copy strategy not found in your account.");
        return;
      }
      if (existing.status === "CANCELLED" || existing.status === "COMPLETED") {
        await ctx.reply("This strategy is already " + existing.status.toLowerCase() + " and cannot be changed.");
        return;
      }
      const nextStatus = action === "pause" ? "PAUSED" : action === "cancel" ? "CANCELLED" : "DRAFT";
      await prisma.copyStrategy.update({ where: { id: existing.id }, data: { status: nextStatus } });
      const detail = action === "resume"
        ? "Returned to DRAFT. Copy execution remains disabled."
        : action === "pause"
          ? "Paused. No copy monitor or execution is active."
          : "Cancelled. The strategy remains in history.";
      await ctx.reply("Copy strategy <code>" + existing.id + "</code> status: <code>" + nextStatus + "</code>.\n" + detail, { parse_mode: "HTML" });
      return;
    }

    await ctx.reply("Unknown action. Use <code>/copy help</code>.", { parse_mode: "HTML" });
  });

  bot.command("order", async (ctx) => {
    if (!ctx.from) return;
    const user = await ensureTelegramUser(ctx.from);
    const parts = ctx.message?.text?.trim().split(/\s+/).slice(1) ?? [];
    const action = parts[0]?.toLowerCase();

    if (!action || action === "help") {
      await ctx.reply(
        "<b>ACTIVE ORDERS — LIMIT ORDER DRAFTS</b>\n" +
        "<code>/order create WALLET_ID TOKEN_MINT BUY|SELL TRIGGER_PRICE AMOUNT [EXPIRY_HOURS]</code>\n" +
        "<code>/order list</code>\n<code>/order cancel ORDER_ID</code>\n\n" +
        "<i>Trigger price is USD per token. BUY amount is a SOL budget; SELL amount is token units. Orders are saved as drafts only; no price monitor or execution is active.</i>",
        { parse_mode: "HTML" }
      );
      return;
    }

    if (action === "create") {
      if (parts.length < 6 || parts.length > 7) {
        await ctx.reply("Usage: <code>/order create WALLET_ID TOKEN_MINT BUY|SELL TRIGGER_PRICE AMOUNT [EXPIRY_HOURS]</code>", { parse_mode: "HTML" });
        return;
      }
      try {
        const walletId = parts[1] ?? "";
        const tokenMint = parts[2] ?? "";
        const side = (parts[3] ?? "").toUpperCase();
        const triggerPrice = parts[4] ?? "";
        const amount = parts[5] ?? "";
        const expiryHours = parts[6] === undefined ? 24 : Number(parts[6]);
        if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(tokenMint)) {
          throw new Error("Token mint must be a valid Solana address.");
        }
        if (side !== "BUY" && side !== "SELL") {
          throw new Error("Side must be BUY or SELL.");
        }
        if (!/^(?:\d+\.?\d*|\.\d+)$/.test(triggerPrice) || !Number.isFinite(Number(triggerPrice)) || Number(triggerPrice) <= 0) {
          throw new Error("Trigger price must be a positive USD number.");
        }
        if (!/^(?:\d+\.?\d*|\.\d+)$/.test(amount) || !Number.isFinite(Number(amount)) || Number(amount) <= 0) {
          throw new Error("Amount must be a positive number.");
        }
        if (!Number.isInteger(expiryHours) || expiryHours < 1 || expiryHours > 720) {
          throw new Error("Expiry must be between 1 and 720 hours.");
        }
        const wallet = await prisma.wallet.findFirst({ where: { id: walletId, userId: user.id } });
        if (!wallet) {
          throw new Error("Wallet ID not found in your linked wallets. Use /wallets to view your wallet IDs.");
        }
        const expiresAt = new Date(Date.now() + expiryHours * 60 * 60 * 1000);
        const order = await prisma.tradingOrder.create({
          data: {
            userId: user.id,
            walletId: wallet.id,
            tokenMint,
            side,
            orderType: "LIMIT",
            triggerPrice,
            amount,
            status: "PENDING",
            expiresAt,
            lastCheckedAt: null,
            config: {
              quoteCurrency: "USD",
              buyAmountUnit: "SOL",
              sellAmountUnit: "TOKEN",
              monitoringEnabled: false,
              executionEnabled: false,
              createdVia: "telegram"
            }
          }
        });
        await ctx.reply(
          "<b>LIMIT ORDER DRAFT SAVED</b>\n" +
          "ID: <code>" + order.id + "</code>\n" +
          "Wallet: <code>" + escapeHtml(wallet.label) + "</code>\n" +
          "Side: <code>" + side + "</code>\n" +
          "Token: <code>" + tokenMint + "</code>\n" +
          "Trigger: <code>$" + triggerPrice + "</code>\n" +
          "Amount: <code>" + amount + (side === "BUY" ? " SOL budget" : " token units") + "</code>\n" +
          "Expires: <code>" + expiresAt.toISOString() + "</code>\n" +
          "Status: <code>PENDING · NOT MONITORED</code>\n\n" +
          "<i>This is a saved order definition. It will not trigger or submit a transaction.</i>",
          { parse_mode: "HTML", reply_markup: mainMenu }
        );
      } catch (error) {
        const message = error instanceof Error ? error.message : "Could not save order draft.";
        await ctx.reply(escapeHtml(message), { parse_mode: "HTML" });
      }
      return;
    }

    if (action === "list") {
      const orders = await prisma.tradingOrder.findMany({
        where: { userId: user.id },
        orderBy: { createdAt: "desc" },
        take: 15
      });
      if (orders.length === 0) {
        await ctx.reply("No order drafts saved. Use <code>/order help</code>.", { parse_mode: "HTML" });
        return;
      }
      const lines = orders.map((order) =>
        "<b>" + order.side + " " + order.orderType + "</b> · <code>" + order.status + "</code>\n" +
        "ID: <code>" + order.id + "</code>\n" +
        "Token: <code>" + order.tokenMint + "</code>\n" +
        "Trigger: <code>$" + escapeHtml(order.triggerPrice) + "</code> · Amount: <code>" + escapeHtml(order.amount) + "</code>"
      );
      await ctx.reply("<b>ACTIVE ORDERS</b>\n\n" + lines.join("\n\n") +
        "\n\n<i>PENDING orders are saved definitions only. Monitoring and execution are disabled.</i>",
        { parse_mode: "HTML", reply_markup: mainMenu });
      return;
    }

    if (action === "cancel") {
      const id = parts[1];
      if (!id) {
        await ctx.reply("Usage: <code>/order cancel ORDER_ID</code>", { parse_mode: "HTML" });
        return;
      }
      const existing = await prisma.tradingOrder.findFirst({ where: { id, userId: user.id } });
      if (!existing) {
        await ctx.reply("Order not found in your account.");
        return;
      }
      if (existing.status === "CANCELLED" || existing.status === "CONFIRMED" || existing.status === "FAILED") {
        await ctx.reply("This order is already terminal: " + existing.status + ".");
        return;
      }
      await prisma.tradingOrder.update({ where: { id: existing.id }, data: { status: "CANCELLED" } });
      await ctx.reply("Order <code>" + existing.id + "</code> cancelled. No on-chain transaction was involved.", { parse_mode: "HTML" });
      return;
    }

    await ctx.reply("Unknown action. Use <code>/order help</code>.", { parse_mode: "HTML" });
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
  bot.command("settings", async (ctx) => {
    if (!ctx.from) return;
    const user = await ensureTelegramUser(ctx.from);
    const parts = ctx.message?.text?.trim().split(/\s+/).slice(1) ?? [];
    const setting = parts[0]?.toLowerCase();
    const current = await prisma.userSetting.upsert({
      where: { userId: user.id },
      create: { userId: user.id },
      update: {}
    });

    if (!setting || setting === "show") {
      await ctx.reply(
        "<b>TRADING SETTINGS</b>\n" +
        "Default slippage: <code>" + current.defaultSlippageBps + " bps</code>\n" +
        "Priority fee: <code>" + current.priorityFeeLamports.toString() + " lamports</code>\n" +
        "MEV protection preference: <code>" + (current.mevProtection ? "ON" : "OFF") + "</code>\n" +
        "Auto-Protect preference: <code>" + (current.autoProtect ? "ON" : "OFF") + "</code>\n" +
        "Emergency stop: <code>" + (current.emergencyStop ? "ENGAGED" : "CLEAR") + "</code>\n\n" +
        "<code>/settings slippage 100</code>\n<code>/settings priorityfee 5000</code>\n" +
        "<code>/settings mev on|off</code>\n<code>/settings autoprotect on|off</code>\n\n" +
        "<i>Preferences do not activate trading or guarantee execution protection.</i>",
        { parse_mode: "HTML", reply_markup: mainMenu }
      );
      return;
    }

    const value = parts[1]?.toLowerCase() ?? "";
    try {
      if (setting === "slippage") {
        const bps = Number(value);
        if (!Number.isInteger(bps) || bps < 1 || bps > 5000) throw new Error("Slippage must be 1–5000 basis points.");
        await prisma.userSetting.update({ where: { userId: user.id }, data: { defaultSlippageBps: bps } });
        await ctx.reply("Default slippage updated to <code>" + bps + " bps</code>.", { parse_mode: "HTML" });
        return;
      }
      if (setting === "priorityfee") {
        const lamports = Number(value);
        if (!Number.isSafeInteger(lamports) || lamports < 0 || lamports > 1000000000) {
          throw new Error("Priority fee must be an integer from 0 to 1,000,000,000 lamports.");
        }
        await prisma.userSetting.update({ where: { userId: user.id }, data: { priorityFeeLamports: BigInt(lamports) } });
        await ctx.reply("Priority fee preference updated to <code>" + lamports + " lamports</code>.", { parse_mode: "HTML" });
        return;
      }
      if (setting === "mev" || setting === "autoprotect") {
        if (value !== "on" && value !== "off") throw new Error("Choose on or off.");
        const enabled = value === "on";
        const data = setting === "mev" ? { mevProtection: enabled } : { autoProtect: enabled };
        await prisma.userSetting.update({ where: { userId: user.id }, data });
        await ctx.reply(setting.toUpperCase() + " preference set to <code>" + (enabled ? "ON" : "OFF") + "</code>.", { parse_mode: "HTML" });
        return;
      }
      throw new Error("Unknown setting. Use /settings to view supported options.");
    } catch (error) {
      const message = error instanceof Error ? error.message : "Could not update setting.";
      await ctx.reply(escapeHtml(message), { parse_mode: "HTML" });
    }
  });

  bot.command("guardian", async (ctx) => {
    if (!ctx.from) return;
    const user = await ensureTelegramUser(ctx.from);
    const parts = ctx.message?.text?.trim().split(/\s+/).slice(1) ?? [];
    const action = parts[0]?.toLowerCase() ?? "status";
    const settings = await prisma.userSetting.upsert({
      where: { userId: user.id },
      create: { userId: user.id },
      update: {}
    });

    if (action === "status") {
      const [dcaCount, copyCount, pendingOrders] = await Promise.all([
        prisma.dcaStrategy.count({ where: { userId: user.id, status: "ACTIVE" } }),
        prisma.copyStrategy.count({ where: { userId: user.id, status: "ACTIVE" } }),
        prisma.tradingOrder.count({ where: { userId: user.id, status: { in: ["PENDING", "TRIGGERED"] } } })
      ]);
      await ctx.reply(
        "<b>QUANTUM GUARDIAN</b>\n" +
        "Emergency stop: <code>" + (settings.emergencyStop ? "ENGAGED" : "CLEAR") + "</code>\n" +
        "Auto-Protect preference: <code>" + (settings.autoProtect ? "ON" : "OFF") + "</code>\n" +
        "Active DCA strategies: <code>" + dcaCount + "</code>\n" +
        "Active copy strategies: <code>" + copyCount + "</code>\n" +
        "Pending order definitions: <code>" + pendingOrders + "</code>\n\n" +
        "<i>Risk indicators are informational. Guardian controls cannot reverse an on-chain transaction already submitted.</i>\n" +
        "<code>/guardian stop</code> · <code>/guardian resume</code>",
        { parse_mode: "HTML", reply_markup: mainMenu }
      );
      return;
    }

    if (action === "stop") {
      await prisma.$transaction([
        prisma.userSetting.update({ where: { userId: user.id }, data: { emergencyStop: true } }),
        prisma.dcaStrategy.updateMany({ where: { userId: user.id, status: "ACTIVE" }, data: { status: "PAUSED", nextRunAt: null } }),
        prisma.copyStrategy.updateMany({ where: { userId: user.id, status: "ACTIVE" }, data: { status: "PAUSED" } }),
        prisma.tradingOrder.updateMany({ where: { userId: user.id, status: { in: ["PENDING", "TRIGGERED"] } }, data: { status: "CANCELLED" } })
      ]);
      await ctx.reply(
        "<b>EMERGENCY STOP ENGAGED</b>\n" +
        "New automated activity is blocked by the account stop flag. Active strategy records were paused and pending order definitions cancelled.\n\n" +
        "<i>No live execution worker is currently enabled. This cannot reverse or cancel a transaction already submitted on-chain.</i>",
        { parse_mode: "HTML", reply_markup: mainMenu }
      );
      return;
    }

    if (action === "resume") {
      await prisma.userSetting.update({ where: { userId: user.id }, data: { emergencyStop: false } });
      await ctx.reply(
        "<b>EMERGENCY STOP CLEARED</b>\n" +
        "Previously paused strategies remain paused and cancelled orders remain cancelled. Nothing has been reactivated or scheduled.",
        { parse_mode: "HTML", reply_markup: mainMenu }
      );
      return;
    }

    if (action === "scan" && parts[1]) {
      await ctx.reply("Use <code>/scan " + escapeHtml(parts[1]) + "</code> for the read-only token risk indicators.", { parse_mode: "HTML" });
      return;
    }

    await ctx.reply("Usage: <code>/guardian status</code>, <code>/guardian stop</code>, <code>/guardian resume</code>, or <code>/guardian scan TOKEN_MINT</code>.", { parse_mode: "HTML" });
  });

  bot.command("referrals", async (ctx) => {
    if (!ctx.from) return;
    try {
      let user = await ensureTelegramUser(ctx.from);
      if (!user.referralCode) {
        await prisma.user.updateMany({
          where: { id: user.id, referralCode: null },
          data: { referralCode: randomBytes(6).toString("hex") }
        });
        user = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
      }
      const [referredCount, totals] = await Promise.all([
        prisma.referralLedger.count({ where: { ownerUserId: user.id } }),
        prisma.referralLedger.aggregate({
          where: { ownerUserId: user.id },
          _sum: { eligibleFeeLamports: true, commissionLamports: true }
        })
      ]);
      const me = await ctx.api.getMe();
      const link = `https://t.me/${me.username}?start=ref_${user.referralCode}`;
      await ctx.reply(
        "<b>QUANTUM REFERRALS</b>\n" +
        "Your invite link:\n<code>" + link + "</code>\n\n" +
        "Referred accounts: <code>" + referredCount + "</code>\n" +
        "Eligible trading fees: <code>" + (totals._sum.eligibleFeeLamports ?? 0n).toString() + " lamports</code>\n" +
        "Commission ledger: <code>" + (totals._sum.commissionLamports ?? 0n).toString() + " lamports</code>\n\n" +
        "<i>Referral attribution is recorded, but commissions are not yet credited. Fee measurement, commission rate, settlement, and payout controls must be implemented before rewards become payable. No rate is currently promised.</i>",
        { parse_mode: "HTML", reply_markup: mainMenu }
      );
    } catch {
      await ctx.reply("Unable to load referral details right now. Please try again.");
    }
  });

  bot.command("analytics", async (ctx) => {
    if (!ctx.from) return;
    const user = await ensureTelegramUser(ctx.from);
    const [
      walletCount, trackedCount, dcaDrafts, copyDrafts, pendingOrders,
      swapCount, confirmedSwaps, failedSwaps
    ] = await Promise.all([
      prisma.wallet.count({ where: { userId: user.id } }),
      prisma.trackedWallet.count({ where: { userId: user.id, isActive: true } }),
      prisma.dcaStrategy.count({ where: { userId: user.id, status: "DRAFT" } }),
      prisma.copyStrategy.count({ where: { userId: user.id, status: "DRAFT" } }),
      prisma.tradingOrder.count({ where: { userId: user.id, status: "PENDING" } }),
      prisma.swapTransaction.count({ where: { userId: user.id } }),
      prisma.swapTransaction.count({ where: { userId: user.id, status: "CONFIRMED" } }),
      prisma.swapTransaction.count({ where: { userId: user.id, status: "FAILED" } })
    ]);
    await ctx.reply(
      "<b>PORTFOLIO & ACTIVITY ANALYTICS</b>\n" +
      "<b>Connected assets</b>\n" +
      "Linked wallets: <code>" + walletCount + "</code>\n" +
      "Tracked signal wallets: <code>" + trackedCount + "</code>\n\n" +
      "<b>Strategy workspace</b>\n" +
      "DCA drafts: <code>" + dcaDrafts + "</code>\n" +
      "Copy trading drafts: <code>" + copyDrafts + "</code>\n" +
      "Pending order definitions: <code>" + pendingOrders + "</code>\n\n" +
      "<b>Swap ledger</b>\n" +
      "Recorded swaps: <code>" + swapCount + "</code>\n" +
      "Confirmed: <code>" + confirmedSwaps + "</code> · Failed: <code>" + failedSwaps + "</code>\n\n" +
      "<i>Live market valuation, realized/unrealized P&amp;L, ROI, win rate, and fee analytics are unavailable until trade execution and cost-basis accounting are implemented. No performance is inferred from wallet balances.</i>",
      { parse_mode: "HTML", reply_markup: mainMenu }
    );
  });

  bot.command("menu", async (ctx) => {
    await ctx.reply("<b>QUANTUM TRADES</b>\nSelect a module.", {
      parse_mode: "HTML",
      reply_markup: mainMenu
    });
  });

  bot.callbackQuery(/^onboard:lang:(en|fr|es|pt|zh)$/, async (ctx) => {
    if (!ctx.from) return;
    const language = ctx.match[1] ?? "en";
    const user = await ensureTelegramUser(ctx.from);
    await prisma.user.update({ where: { id: user.id }, data: { language } });
    await ctx.answerCallbackQuery();
    await ctx.editMessageText(walletChoiceText(language), {
      parse_mode: "HTML",
      reply_markup: walletChoiceKeyboard
    });
  });

  bot.callbackQuery("onboard:create_wallet", async (ctx) => {
    if (!ctx.from) return;
    const user = await ensureTelegramUser(ctx.from);
    await ctx.answerCallbackQuery({ text: "Generating your Solana wallet…" });
    try {
      const { publicKey, privateKey } = await createGeneratedWallet(user.id, "Quantum Wallet");
      await prisma.user.update({ where: { id: user.id }, data: { onboardingCompleted: true } });
      const keyMessage = await ctx.reply(
        "<b>NEW SOLANA WALLET CREATED</b>\n" +
        "Public address:\n<code>" + publicKey + "</code>\n\n" +
        "<b>RECOVERY KEY — SHOWN ONCE</b>\n<code>" + privateKey + "</code>\n\n" +
        "<b>Important:</b> Save this recovery key offline in a secure password manager or hardware-backed vault. Anyone with it can control the wallet. Quantum Trades does not store this key. This Telegram message is not a secure backup and may be visible in Telegram notifications or on linked devices. Do not share it.",
        { parse_mode: "HTML", protect_content: true, reply_markup: backupDoneKeyboard }
      );
      const chatId = ctx.chat?.id;
      if (chatId !== undefined) {
        setTimeout(() => {
          void ctx.api.deleteMessage(chatId, keyMessage.message_id).catch(() => undefined);
        }, 5 * 60 * 1000);
      }
    } catch (error) {
      console.error("Wallet generation failed:", error instanceof Error ? error.message : "unknown error");
      await ctx.reply("Wallet creation failed. No recovery key was saved. Please try again.");
    }
  });

  bot.callbackQuery("onboard:backup_done", async (ctx) => {
    if (!ctx.from) return;
    const user = await ensureTelegramUser(ctx.from);
    await ctx.answerCallbackQuery({ text: "Wallet setup complete." });
    await ctx.editMessageText("<b>Recovery key acknowledgement received.</b> Your key message will be deleted automatically.", { parse_mode: "HTML" });
    await ctx.reply(await renderDashboard(user.id, ctx.from?.first_name ?? "Trader"), {
      parse_mode: "HTML",
      reply_markup: mainMenu
    });
  });

  bot.callbackQuery("onboard:link_wallet", async (ctx) => {
    if (!ctx.from) return;
    const user = await ensureTelegramUser(ctx.from);
    await prisma.user.update({ where: { id: user.id }, data: { onboardingCompleted: true } });
    await ctx.answerCallbackQuery();
    await ctx.editMessageText(
      "<b>LINK AN EXISTING WALLET</b>\nSend <code>/wallet add ADDRESS [LABEL]</code> to connect a public address in watch-only mode. No private key is required.",
      { parse_mode: "HTML", reply_markup: mainMenu }
    );
  });

  bot.callbackQuery("onboard:skip", async (ctx) => {
    if (!ctx.from) return;
    const user = await ensureTelegramUser(ctx.from);
    await prisma.user.update({ where: { id: user.id }, data: { onboardingCompleted: true } });
    await ctx.answerCallbackQuery();
    await ctx.editMessageText(await renderDashboard(user.id, ctx.from.first_name ?? "Trader"), {
      parse_mode: "HTML",
      reply_markup: mainMenu
    });
  });

    bot.callbackQuery(/^wallet:select:(.+)$/, async (ctx) => {
    if (!ctx.from) return;
    const user = await ensureTelegramUser(ctx.from);
    const walletId = ctx.match[1] ?? "";
    const wallet = await prisma.wallet.findFirst({ where: { id: walletId, userId: user.id } });
    await ctx.answerCallbackQuery();
    if (!wallet) {
      await ctx.editMessageText("Wallet not found in your account.", { reply_markup: walletMenu });
      return;
    }
    await prisma.$transaction([
      prisma.wallet.updateMany({ where: { userId: user.id, isDefault: true }, data: { isDefault: false } }),
      prisma.wallet.update({ where: { id: wallet.id }, data: { isDefault: true } })
    ]);
    await ctx.editMessageText("<b>DEFAULT WALLET UPDATED</b>\n" + escapeHtml(wallet.label) + " is now selected.", { parse_mode: "HTML", reply_markup: walletMenu });
  });

bot.callbackQuery(/^wallet:(.+)$/, async (ctx) => {
    const action = ctx.match[1] ?? "";
    await ctx.answerCallbackQuery();
    if (!ctx.from) return;
    const user = await ensureTelegramUser(ctx.from);
    const wallet = await prisma.wallet.findFirst({ where: { userId: user.id, isDefault: true } }) ??
      await prisma.wallet.findFirst({ where: { userId: user.id }, orderBy: { createdAt: "asc" } });
    if (action === "generate") {
      try {
        const created = await createGeneratedWallet(user.id);
        await ctx.editMessageText("<b>NEW WALLET CREATED</b>\nAddress: <code>" + created.publicKey + "</code>\nThe one-time recovery key has been sent in a separate protected message.", { parse_mode: "HTML", reply_markup: walletMenu });
        const keyMessage = await ctx.reply(
          "<b>RECOVERY KEY — SHOWN ONCE</b>\n<code>" + created.privateKey + "</code>\n\nSave this key offline. Anyone with it can control the wallet. It is not stored by Quantum Trades. This Telegram message is not a secure backup and may be visible in notifications or linked devices. Do not share it.",
          { parse_mode: "HTML", protect_content: true }
        );
        const chatId = ctx.chat?.id;
        if (chatId !== undefined) setTimeout(() => { void ctx.api.deleteMessage(chatId, keyMessage.message_id).catch(() => undefined); }, 5 * 60 * 1000);
      } catch {
        await ctx.editMessageText("Wallet creation failed. No recovery key was saved. Please try again.", { reply_markup: walletMenu });
      }
    } else if (action === "import") {
      await ctx.editMessageText("<b>IMPORT WALLET</b>\nPrivate-key import is not enabled. Link a public address in watch-only mode with <code>/wallet add ADDRESS [LABEL]</code>. Never send a seed phrase or private key to the bot.", { parse_mode: "HTML", reply_markup: walletMenu });
    } else if (action === "switch") {
      const wallets = await prisma.wallet.findMany({ where: { userId: user.id }, orderBy: [{ isDefault: "desc" }, { createdAt: "asc" }] });
      if (wallets.length === 0) {
        await ctx.editMessageText("No wallets are linked yet.", { reply_markup: walletMenu });
        return;
      }
      const keyboard = new InlineKeyboard();
      for (const item of wallets) keyboard.text((item.isDefault ? "✓ " : "") + item.label, "wallet:select:" + item.id).row();
      keyboard.text("⬅ BACK", "menu:wallets");
      await ctx.editMessageText("<b>SWITCH WALLET</b>\nChoose the wallet to make active.", { parse_mode: "HTML", reply_markup: keyboard });
    } else if (!wallet) {
      await ctx.editMessageText("No wallet is linked yet. Create one with /start or link a public address with /wallet add.", { reply_markup: walletMenu });
    } else if (action === "transactions") {
      try {
        const recent = await solana.getRecentSignatures(wallet.publicKey, 5);
        const lines = recent.map((item, index) => {
          const date = item.blockTime ? new Date(item.blockTime * 1000).toISOString().replace("T", " ").slice(0, 19) + " UTC" : "Time unavailable";
          const status = item.err ? "Failed" : item.confirmationStatus ?? "Unknown";
          return `${index + 1}. <a href="https://explorer.solana.com/tx/${item.signature}?cluster=${encodeURIComponent(config.SOLANA_NETWORK)}">${item.signature.slice(0, 8)}…${item.signature.slice(-8)}</a> · ${escapeHtml(status)}\n${date}`;
        });
        const message = lines.length ? "<b>RECENT TRANSACTIONS</b>\n" + lines.join("\n\n") : "<b>RECENT TRANSACTIONS</b>\nNo recent transactions found for this wallet.";
        await ctx.editMessageText(message, { parse_mode: "HTML", reply_markup: walletMenu });
      } catch {
        await ctx.editMessageText("Transaction history is temporarily unavailable from the Solana RPC.", { reply_markup: walletMenu });
      }
    } else if (["balances", "receive", "copy", "security"].includes(action)) {
      const lamports = await solana.getBalance(wallet.publicKey);
      const tokens = await solana.getTokenBalances(wallet.publicKey);
      const positiveTokens = tokens.filter((t) => BigInt(t.amount) > 0n);
      let message = "";
      if (action === "balances") {
        const tokenLines = positiveTokens.slice(0, 5).map((token) =>
          "<code>" + token.mint.slice(0, 6) + "…" + token.mint.slice(-4) + "</code> · " +
          formatUnits(token.amount, token.decimals)
        );
        message = [
          "<b>WALLET BALANCES</b>",
          "SOL: <code>" + formatUnits(lamports.toString(), 9) + "</code>",
          "SPL token mints: <code>" + positiveTokens.length + "</code>",
          ...(tokenLines.length ? tokenLines : ["No SPL token balances."]),
          ...(positiveTokens.length > 5 ? ["Showing first 5 mints."] : [])
        ].join("\n");
      }
      if (action === "receive" || action === "copy") message = "<b>RECEIVE / WALLET ADDRESS</b>\n<code>" + wallet.publicKey + "</code>\nSend only assets on Solana to this address.";
      if (action === "security") message = "<b>WALLET SECURITY</b>\nType: " + (wallet.kind === "EXTERNAL" ? "Watch-only" : "Generated; recovery key not stored") + "\nNetwork: " + wallet.network + "\nSigning: Disabled.";
      await ctx.editMessageText(message, { parse_mode: "HTML", reply_markup: walletMenu });
    } else {
      const actions: Record<string,string> = {
        send: "SOL transfers are not enabled; no transaction can be submitted.",
        
        rename: "Rename with <code>/wallet rename WALLET_ID NEW_LABEL</code>. Find the ID with <code>/wallets</code>.",
        remove: "Use /wallets to find the wallet ID, then /wallet remove WALLET_ID. Assets are not moved."
      };
      await ctx.editMessageText("<b>WALLET MANAGEMENT</b>\n" + (actions[action] ?? "This action is unavailable."), { parse_mode: "HTML", reply_markup: walletMenu });
    }
  });

  bot.callbackQuery(/^guardian:(.+)$/, async (ctx) => {
    const action = ctx.match[1] ?? "";
    await ctx.answerCallbackQuery();
    if (!ctx.from) return;
    if (action === "stop") {
      const user = await ensureTelegramUser(ctx.from);
      await prisma.$transaction([
        prisma.userSetting.upsert({ where: { userId: user.id }, create: { userId: user.id, emergencyStop: true }, update: { emergencyStop: true } }),
        prisma.dcaStrategy.updateMany({ where: { userId: user.id, status: "ACTIVE" }, data: { status: "PAUSED", nextRunAt: null } }),
        prisma.copyStrategy.updateMany({ where: { userId: user.id, status: "ACTIVE" }, data: { status: "PAUSED" } }),
        prisma.tradingOrder.updateMany({ where: { userId: user.id, status: { in: ["PENDING", "TRIGGERED"] } }, data: { status: "CANCELLED" } })
      ]);
      await ctx.editMessageText("<b>⛔ EMERGENCY STOP ENGAGED</b>\nStrategy records paused and pending order definitions cancelled.\n\n<i>No live execution worker is currently enabled. This cannot reverse a transaction already submitted on-chain.</i>", { parse_mode: "HTML", reply_markup: guardianKeyboard });
      return;
    }
    if (action === "auto" || action === "settings") {
      await ctx.editMessageText("<b>AUTO-PROTECT SETTINGS</b>\nConfigure the preference with <code>/settings autoprotect on</code> or <code>/settings autoprotect off</code>.\n\n<i>This stores a preference only; no automated protection worker is running.</i>", { parse_mode: "HTML", reply_markup: guardianKeyboard });
      return;
    }
    const details: Record<string,string> = {
      dashboard: "Refresh the Guardian dashboard by selecting Quantum Guardian from the main menu.",
      token: "Token Security: use <code>/scan TOKEN_MINT</code> for on-demand token indicators. These are not an audit or safety guarantee.",
      liquidity: "Liquidity Guard monitoring is not running yet. No continuous liquidity alerts are generated.",
      whales: "Whale Activity Monitor is not running yet. Tracked wallets are saved, but activity monitoring and alerts are not active.",
      price: "Price Protection is not running yet. Price triggers and protective execution are not active.",
      slippage: "Slippage preference: configure with <code>/settings slippage BPS</code>. Automatic enforcement is not active.",
      transactions: "Suspicious transaction monitoring is not running yet. No live transaction alert feed is connected.",
      alerts: "Alert History is empty because Guardian alert collection has not been implemented.",
      report: "Risk Report: live risk scoring and historical alert aggregation are not implemented yet."
    };
    await ctx.editMessageText( "<b>QUANTUM GUARDIAN</b>\n" + (details[action] ?? "This Guardian category is not available yet."), { parse_mode: "HTML", reply_markup: guardianKeyboard });
  });

  bot.callbackQuery(/^menu:(.+)$/, async (ctx) => {
    if (!ctx.from) return;
    const user = await ensureTelegramUser(ctx.from);
    const key = ctx.match[1] ?? "";
    if (key === "home") {
      await ctx.answerCallbackQuery();
      await ctx.editMessageText(await renderDashboard(user.id, ctx.from?.first_name ?? "Trader"), { parse_mode: "HTML", reply_markup: mainMenu });
      return;
    }
    const label = moduleLabels[key];
    if (!label) {
      await ctx.answerCallbackQuery({ text: "Unknown module." });
      return;
    }
    await ctx.answerCallbackQuery();
    if (key === "wallets") {
      await ctx.editMessageText("<b>⚡ QUANTUM TRADES</b>\n━━━━━━━━━━━━━━━━━━\n👛 <b>WALLET MANAGEMENT</b>\nCreate a wallet during first-run setup or link a public address with <code>/wallet add ADDRESS [LABEL]</code>.\n\n<i>Recovery keys are never stored by the bot. Transaction signing is not enabled.</i>", { parse_mode: "HTML", reply_markup: walletMenu });
      return;
    }
    if (key === "dca") {
      await ctx.editMessageText("<b>DCA ENGINE</b>\nCreate a saved strategy with <code>/dca create TOKEN_MINT TOTAL_SOL INTERVAL_MIN PER_BUY_SOL [MAX_BUYS]</code>.\nView and manage drafts with <code>/dca list</code> and <code>/dca help</code>.\n\nScheduling and execution are not enabled.", { parse_mode: "HTML", reply_markup: mainMenu });
      return;
    }
    if (key === "copy") {
      await ctx.editMessageText("<b>COPY TRADING</b>\nTrack a source wallet with <code>/track add WALLET_ADDRESS</code>.\nCreate and manage a draft with <code>/copy help</code>.\n\nCopy execution is disabled; no trades are mirrored.", { parse_mode: "HTML", reply_markup: mainMenu });
      return;
    }
    if (key === "signals") {
      await ctx.editMessageText("<b>SIGNAL WALLETS</b>\nAdd, list, and remove tracked wallets with <code>/track help</code>.\n\nMonitoring is read-only. No automatic copying is enabled.", { parse_mode: "HTML", reply_markup: mainMenu });
      return;
    }
    if (key === "orders") {
      await ctx.editMessageText("<b>ACTIVE ORDERS</b>\nCreate, list, and cancel saved limit-order definitions with <code>/order help</code>.\n\nPrice monitoring and transaction execution are not enabled.", { parse_mode: "HTML", reply_markup: mainMenu });
      return;
    }
    if (key === "settings") {
      await ctx.editMessageText("<b>SETTINGS</b>\nView and update trading preferences with <code>/settings</code>.\n\nThese preferences do not enable execution.", { parse_mode: "HTML", reply_markup: mainMenu });
      return;
    }
    if (key === "guardian") {
      if (!ctx.from) return;
      const user = await ensureTelegramUser(ctx.from);
      const settings = await prisma.userSetting.upsert({ where: { userId: user.id }, create: { userId: user.id }, update: {} });
      const [walletCount, trackedCount, pendingOrders, activeDca, activeCopy] = await Promise.all([
        prisma.wallet.count({ where: { userId: user.id } }),
        prisma.trackedWallet.count({ where: { userId: user.id, isActive: true } }),
        prisma.tradingOrder.count({ where: { userId: user.id, status: { in: ["PENDING", "TRIGGERED"] } } }),
        prisma.dcaStrategy.count({ where: { userId: user.id, status: "ACTIVE" } }),
        prisma.copyStrategy.count({ where: { userId: user.id, status: "ACTIVE" } })
      ]);
      const screen = [
        "<b>⚡ QUANTUM TRADES</b>", "━━━━━━━━━━━━━━━━━━", "🛡 <b>QUANTUM GUARDIAN</b>",
        "Your trading protection center.", "",
        "SYSTEM STATUS: " + (settings.emergencyStop ? "🔴 EMERGENCY STOP ENGAGED" : "🟠 CONFIGURED · MONITORING WORKERS OFFLINE"), "",
        "🔍 <b>SECURITY MONITORING</b>", "Token Scanner: On-demand", "Liquidity Monitor: Not running",
        "Wallet Monitor: Not running", "Transaction Monitor: Not running", "",
        "━━━━━━━━━━━━━━━━━━", "⚠️ <b>RISK OVERVIEW</b>", "High / Medium / Low alerts: No live alert feed",
        "Tracked wallets: " + trackedCount, "Linked wallets: " + walletCount, "Pending order definitions: " + pendingOrders, "",
        "🛡 <b>PROTECTION CONFIGURATION</b>", "Slippage preference: " + settings.defaultSlippageBps + " bps",
        "MEV preference: " + (settings.mevProtection ? "ON" : "OFF"), "Auto-Protect preference: " + (settings.autoProtect ? "ON" : "OFF"),
        "Active DCA / Copy strategies: " + activeDca + " / " + activeCopy, "", "━━━━━━━━━━━━━━━━━━",
        "<b>RECENT ALERTS</b>", "No alert history is currently being collected.", "",
        "<i>Risk checks are informational, not guarantees. Automated monitoring and transaction execution are not enabled.</i>", "",
        "Select a protection category."
      ].join("\n");
      await ctx.editMessageText(screen, { parse_mode: "HTML", reply_markup: guardianKeyboard });
      return;
    }
    if (key === "referrals") {
      await ctx.editMessageText("Use <code>/referrals</code> to get your invite link and view attributed accounts. Commission payouts are not enabled.", { parse_mode: "HTML", reply_markup: mainMenu });
      return;
    }
    if (key === "analytics") {
      await ctx.editMessageText("Use <code>/analytics</code> for your wallet, strategy, order, and swap-ledger activity summary. P&amp;L and ROI are not available until execution and cost-basis accounting are implemented.", { parse_mode: "HTML", reply_markup: mainMenu });
      return;
    }
    if (key === "help") {
      await ctx.editMessageText("<b>QUANTUM TRADES — HELP</b>\nWallets: <code>/wallet add ADDRESS [LABEL]</code> · <code>/wallets</code> · <code>/wallet default WALLET_ID</code> · <code>/wallet rename WALLET_ID LABEL</code> · <code>/wallet remove WALLET_ID</code>\nQuotes: <code>/quote INPUT_MINT OUTPUT_MINT AMOUNT [SLIPPAGE_BPS]</code>\nScanner: <code>/scan TOKEN_MINT</code>\nPositions: <code>/positions</code>\nDCA: <code>/dca help</code>\nSignal wallets: <code>/track help</code>\nCopy trading: <code>/copy help</code>\nOrders: <code>/order help</code>\nSettings: <code>/settings</code>\nGuardian: <code>/guardian status</code>\nAnalytics: <code>/analytics</code>\n\n<i>Never send seed phrases or private keys to support. Current trading workflows are read-only or saved drafts; automated execution is disabled.</i>", { parse_mode: "HTML", reply_markup: mainMenu });
      return;
    }
    if (key === "positions") {
      await ctx.editMessageText("<b>POSITIONS</b>\nView live SOL and SPL token balances across linked wallets with <code>/positions</code>.\n\nThis is a balance view only; market valuation and P&amp;L are not yet included.", { parse_mode: "HTML", reply_markup: mainMenu });
      return;
    }
    if (key === "scanner") {
      await ctx.editMessageText("<b>TOKEN SCANNER</b>\nScan a Solana token using <code>/scan TOKEN_MINT</code>.\n\nThe scanner displays available market data and provider risk indicators. They are not a safety guarantee. Scanning is read-only.", { parse_mode: "HTML", reply_markup: mainMenu });
      return;
    }
    if (key === "trade") {
      await ctx.editMessageText("<b>TRADE TERMINAL — QUOTE ONLY</b>\nUse <code>/quote INPUT_MINT OUTPUT_MINT AMOUNT [SLIPPAGE_BPS]</code>.\n\n<i>Quotes are indicative. No transaction is built or submitted.</i>", { parse_mode: "HTML", reply_markup: mainMenu });
      return;
    }
    await ctx.editMessageText(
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
