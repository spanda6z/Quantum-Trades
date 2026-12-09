# Quantum Trades

A Solana-focused Telegram trading platform. The initial repository establishes the application foundation; trading execution and delegated signing are intentionally not enabled yet.

## Current foundation

- TypeScript project configuration
- grammY Telegram bot with the approved 13-module inline menu
- Fastify health/readiness API
- PostgreSQL data model through Prisma
- Local PostgreSQL and Redis services
- Validated environment configuration
- Solana Mainnet as the configured initial network
- Manual approval as the default execution policy, with schema support for delegated authorization

## Requirements

- Node.js 22+
- pnpm 9+
- Docker with Compose

## Local setup

1. Install dependencies:

   ```bash
   pnpm install
   ```

2. Create your local environment file:

   ```bash
   cp .env.example .env
   ```

3. Set `BOT_TOKEN` from BotFather. Keep it private.

4. Start PostgreSQL and Redis:

   ```bash
   docker compose up -d
   ```

5. Generate the Prisma client and apply the initial schema:

   ```bash
   pnpm db:generate
   pnpm db:push
   ```

6. Start the API and Telegram bot in separate terminals:

   ```bash
   pnpm dev:api
   pnpm dev:bot
   ```

The API health endpoint is `http://127.0.0.1:3000/health`.

## Security boundaries

- Never commit `.env`, bot tokens, RPC credentials, seed phrases, private keys, or encryption keys.
- The database schema stores wallet public keys and authorization policy metadata only. It does not store plaintext private keys.
- A generated-wallet flow must not reveal a secret in logs or ordinary database records. A Telegram message deletion timer is best-effort and is not a secure backup or protection against screenshots, notifications, or copies.
- Manual wallet approval is the default. Delegated automation must use a separately constrained signer or audited delegated-authority mechanism; encryption alone does not make a server-held signing key non-custodial.
- Enforce per-trade and daily limits, allowed programs/instructions and assets, expiry, revocation, replay protection, atomic budget reservations, and emergency-stop checks before any automated signing.
- Emergency stop can block new automated actions; it cannot reverse a submitted on-chain transaction.
- Token risk checks are signals, not guarantees of safety.

## Mainnet rollout policy

Mainnet is the target network, but the initial implementation is deliberately read-only and non-executing. Build and validate quote generation, transaction construction, simulation, state reconciliation, and manual wallet approval before enabling any live swap. Delegated DCA/copy execution requires a separate security review and limited funded testing.

## Planned modules

Wallets, Trade, DCA Engine, Copy Trading, Signal Wallets, Active Orders, Positions, Token Scanner, Analytics, Quantum Guardian, Referrals, Settings, and Help & Support.

## Development status

This is a starter foundation, not a production-ready trading bot. Several Telegram menu destinations are placeholders. No live swap execution, private-key import/generation, persistent order runner, DCA scheduler, or copy-trading signer is active yet. Implement each behind tests and explicit authorization gates.


## Railway test deployment

The first Railway deployment is for Telegram menu testing only. It does not enable swaps, wallet signing, DCA execution, or copy trading.

1. In Railway, create a project and add a service from the GitHub repository `spanda6z/Quantum-Trades`.
2. Add a Railway PostgreSQL service. Set the bot service's `DATABASE_URL` to the PostgreSQL service's `DATABASE_URL` reference.
3. In the bot service variables, set:
   - `BOT_TOKEN`: your Telegram bot token from BotFather (secret; never commit it).
   - `NODE_ENV`: `production`.
   - `DATABASE_URL`: reference the Railway PostgreSQL `DATABASE_URL`.
   - `SOLANA_RPC_URL`: `https://api.mainnet-beta.solana.com` (or your trusted RPC provider URL).
   - `SOLANA_NETWORK`: `mainnet-beta`.
   - `REDIS_URL`: add a Railway Redis service and reference its connection URL if/when Redis-backed features are enabled. The current menu bot does not use Redis.
4. Configure the bot service:
   - Builder: Railpack (default).
   - Build command: `pnpm install --no-frozen-lockfile && pnpm build`.
   - Start command: `pnpm start:bot`.
   - Keep the repository root as the root directory; shared code is compiled from the repository root.
5. Deploy. Open the bot in Telegram and send `/start`.

To run the API as a second Railway service from the same repository, use the same build command and set the start command to `pnpm start:api`. Set `API_HOST=0.0.0.0` and `API_PORT=$PORT` on that service, then configure a Railway health check path of `/health`.

Do not paste bot tokens, database URLs, or RPC-provider secrets into chat or commit them to GitHub. Use Railway's Variables panel and reference variables between services. A successful menu deployment is not evidence that the trading system is production-ready: the current module actions remain placeholders and no live transaction signing is implemented.
