export type AuthorizationMode = "MANUAL" | "DELEGATED";

export interface AuthorizationGrant {
  mode: AuthorizationMode;
  active: boolean;
  expiresAt: Date | null;
  maxPerTradeLamports: bigint | null;
  dailyLimitLamports: bigint | null;
  alreadySpentTodayLamports: bigint;
  allowedMints: ReadonlySet<string>;
  allowedProgramIds: ReadonlySet<string>;
}

export interface SigningIntent {
  inputMint: string;
  amountLamports: bigint;
  programIds: readonly string[];
  requestedAt: Date;
}

export type PolicyDecision =
  | { allowed: true; requiresUserApproval: boolean }
  | { allowed: false; reason: string };

export function evaluateSigningIntent(
  grant: AuthorizationGrant,
  intent: SigningIntent
): PolicyDecision {
  if (!grant.active) return { allowed: false, reason: "authorization_inactive" };
  if (grant.expiresAt && intent.requestedAt >= grant.expiresAt) {
    return { allowed: false, reason: "authorization_expired" };
  }
  if (intent.amountLamports <= 0n) {
    return { allowed: false, reason: "invalid_amount" };
  }
  if (grant.mode === "MANUAL") {
    return { allowed: true, requiresUserApproval: true };
  }
  if (!grant.maxPerTradeLamports || intent.amountLamports > grant.maxPerTradeLamports) {
    return { allowed: false, reason: "per_trade_limit_exceeded" };
  }
  if (!grant.dailyLimitLamports) {
    return { allowed: false, reason: "daily_limit_not_configured" };
  }
  if (grant.alreadySpentTodayLamports + intent.amountLamports > grant.dailyLimitLamports) {
    return { allowed: false, reason: "daily_limit_exceeded" };
  }
  if (!grant.allowedMints.has(intent.inputMint)) {
    return { allowed: false, reason: "asset_not_allowed" };
  }
  if (intent.programIds.length === 0 || intent.programIds.some((id) => !grant.allowedProgramIds.has(id))) {
    return { allowed: false, reason: "program_not_allowed" };
  }
  return { allowed: true, requiresUserApproval: false };
}
