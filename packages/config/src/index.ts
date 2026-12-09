import "dotenv/config";
import { z } from "zod";

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
  BOT_TOKEN: z.string().optional().default(""),
  API_HOST: z.string().default(process.env.PORT ? "0.0.0.0" : "127.0.0.1"),
  API_PORT: z.coerce.number().int().min(1).max(65535).default(Number(process.env.PORT ?? 3000)),
  DATABASE_URL: z.string().url(),
  REDIS_URL: z.string().url().default("redis://localhost:6379"),
  SOLANA_NETWORK: z.enum(["mainnet-beta", "devnet", "testnet"]).default("mainnet-beta"),
  SOLANA_RPC_URL: z.string().url(),
  SOLANA_WS_URL: z.string().url().optional(),
  JUPITER_BASE_URL: z.string().url().default("https://api.jup.ag"),
  JUPITER_API_KEY: z.string().optional()
});

export const config = envSchema.parse(process.env);
export type AppConfig = typeof config;
