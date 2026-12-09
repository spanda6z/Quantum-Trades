# Quantum Trades

Solana-focused Telegram trading assistant. The current deployment is a test foundation: Telegram onboarding, PostgreSQL persistence, health checks, Solana RPC configuration, and Jupiter quote client. **Live swaps, private-key custody, and automated signing are not enabled.**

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

## Security and release gates

- Never store plaintext wallet private keys or seed phrases in PostgreSQL, logs, or Telegram messages.
- Keep mainnet interactions read-only until transaction construction, simulation, approval, and signer policies are reviewed.
- Automated signing requires a constrained delegated authority or a separate automation wallet with spend limits, expiry, permitted assets/actions, and revocation.
- Token risk checks are indicators, not guarantees.
- No live trading is enabled by the current bot menu.
