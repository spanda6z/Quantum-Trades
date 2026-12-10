import "dotenv/config";
import { isIP } from "node:net";
import { z } from "zod";

function isPrivateIpv4(host: string): boolean {
  const parts = host.split(".").map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return false;
  const [a = 0, b = 0] = parts;
  return a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
}

function isPrivateIpv6(host: string): boolean {
  const value = host.toLowerCase().replace(/^\[|\]$/g, "");
  return value === "::" || value === "::1" || value.startsWith("fc") ||
    value.startsWith("fd") || /^fe[89ab]/.test(value) ||
    value.startsWith("::ffff:127.") || value.startsWith("::ffff:10.") ||
    value.startsWith("::ffff:192.168.");
}

function validateOutboundEndpoint(value: string, production: boolean): boolean {
  try {
    const url = new URL(value);
    if (url.username || url.password) return false;
    if (production && url.protocol !== "https:") return false;
    if (!["https:", "http:"].includes(url.protocol)) return false;
    const host = url.hostname.toLowerCase();
    if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local")) return false;
    const ipVersion = isIP(host.replace(/^\[|\]$/g, ""));
    if (ipVersion === 4 && isPrivateIpv4(host)) return false;
    if (ipVersion === 6 && isPrivateIpv6(host)) return false;
    return true;
  } catch {
    return false;
  }
}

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
}).superRefine((value, context) => {
  const production = value.NODE_ENV === "production";
  if (!validateOutboundEndpoint(value.SOLANA_RPC_URL, production)) {
    context.addIssue({ code: "custom", path: ["SOLANA_RPC_URL"], message: "RPC endpoint must be a public HTTP(S) URL without credentials; production requires HTTPS." });
  }
  if (!validateOutboundEndpoint(value.JUPITER_BASE_URL, production)) {
    context.addIssue({ code: "custom", path: ["JUPITER_BASE_URL"], message: "Jupiter endpoint must be a public HTTP(S) URL without credentials; production requires HTTPS." });
  }
});

export const config = envSchema.parse(process.env);
export type AppConfig = typeof config;
