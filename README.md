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
