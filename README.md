# Quantum Trades

Solana-focused Telegram trading assistant. The current deployment includes Telegram onboarding, watch-only wallets, read-only Solana balances and Jupiter quotes, token scan indicators, saved DCA/copy/order drafts, account activity summaries, referral attribution, PostgreSQL persistence, and health checks. **Live swaps, private-key custody, automated scheduling, and automated signing are not enabled.**

## Stack

- Node.js 22 + TypeScript
- grammY Telegram bot
- Fastify health/API server
- PostgreSQL + Prisma
- Solana RPC client
- Jupiter quote client
- Railway deployment

## Local setup

1. Install dependencies with pnpm.
2. Copy `.env.example` to `.env` and configure `BOT_TOKEN`, `DATABASE_URL`, and `SOLANA_RPC_URL`.
3. Run `pnpm db:generate`.
4. Run `pnpm db:push` to initialize the local schema.
5. Run `pnpm dev:bot`.

## Railway test deployment

The Railway project is **Quantum Trades** with a PostgreSQL service and a **Quantum Trades Bot** service.

Configure these variables on the bot service:

- `BOT_TOKEN`: Telegram bot token from BotFather. Add it as a Railway secret; do not commit it or send it in chat.
- `DATABASE_URL`: reference `${{Postgres.DATABASE_URL}}`.
- `NODE_ENV=production`
- `SOLANA_NETWORK=mainnet-beta`
- `SOLANA_RPC_URL`: your chosen Solana Mainnet RPC endpoint.
- `LOG_LEVEL=info`

The bot service uses Railpack, runs `pnpm install --no-frozen-lockfile && pnpm build`, then `pnpm start`. The start script applies the initial Prisma schema with `prisma db push` before starting. Health endpoints are `/health` and `/ready`; readiness checks PostgreSQL connectivity.

If `BOT_TOKEN` is not set yet, the service stays in setup mode: database connectivity and HTTP health checks remain available, but Telegram polling is disabled.

## Current bot commands\n\n- `/start`, `/menu`, `/help` via the Help menu\n- `/wallet add ADDRESS [LABEL]`, `/wallets`, `/wallet default WALLET_ID`, `/wallet remove WALLET_ID`\n- `/quote INPUT_MINT OUTPUT_MINT AMOUNT [SLIPPAGE_BPS]` and `/scan TOKEN_MINT`\n- `/positions`, `/analytics`, `/settings`, `/guardian status|stop|resume`\n- `/dca help`, `/track help`, `/copy help`, `/order help`\n- `/referrals` creates or displays an invite link and counts referred accounts. Attribution is recorded once per referred account. Referral commission rates, fee measurement, settlement, and payouts are not implemented; no rewards are promised or payable.\n\n## Development tests\n\nRun `pnpm test` to compile the TypeScript project and execute the Node.js test suite for DCA validation and signing policy boundaries.\n\n## Security and release gates

- Never store plaintext wallet private keys or seed phrases in PostgreSQL, logs, or Telegram messages.
- Keep mainnet interactions read-only until transaction construction, simulation, approval, and signer policies are reviewed.
- Automated signing requires a constrained delegated authority or a separate automation wallet with spend limits, expiry, permitted assets/actions, and revocation.
- Token risk checks are indicators, not guarantees.
- No live trading is enabled by the current bot menu.
