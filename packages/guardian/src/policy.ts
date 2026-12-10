export type RiskLevel = "LOW" | "MEDIUM" | "HIGH" | "UNKNOWN";

export interface TokenRiskSnapshot {
  mintAuthorityRevoked?: boolean;
  freezeAuthorityRevoked?: boolean;
  liquidityUsd?: number;
  tokenAgeHours?: number;
  topHoldersPercentage?: number;
  devHoldingsPercentage?: number;
  suspiciousActivity?: boolean;
  observedAt?: Date;
}

export interface GuardianThresholds {
  minimumLiquidityUsd: number;
  minimumTokenAgeHours: number;
  maximumTopHoldersPercentage: number;
  maximumDevHoldingsPercentage: number;
  maximumDataAgeMs: number;
}

export interface RiskAssessment {
  level: RiskLevel;
  reasons: string[];
  checkedAt: Date;
  dataComplete: boolean;
}

const finiteNonNegative = (value: number | undefined): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0;

export function assessTokenRisk(
  snapshot: TokenRiskSnapshot,
  thresholds: GuardianThresholds,
  now = new Date()
): RiskAssessment {
  const validThresholds =
    finiteNonNegative(thresholds.minimumLiquidityUsd) &&
    finiteNonNegative(thresholds.minimumTokenAgeHours) &&
    finiteNonNegative(thresholds.maximumTopHoldersPercentage) &&
    thresholds.maximumTopHoldersPercentage <= 100 &&
    finiteNonNegative(thresholds.maximumDevHoldingsPercentage) &&
    thresholds.maximumDevHoldingsPercentage <= 100 &&
    finiteNonNegative(thresholds.maximumDataAgeMs) &&
    thresholds.maximumDataAgeMs > 0;
  if (!validThresholds || !(now instanceof Date) || !Number.isFinite(now.getTime())) {
    return {
      level: "UNKNOWN",
      reasons: [!validThresholds ? "invalid_guardian_thresholds" : "invalid_assessment_time"],
      checkedAt: now instanceof Date && Number.isFinite(now.getTime()) ? now : new Date(0),
      dataComplete: false
    };
  }

  const required: Array<keyof TokenRiskSnapshot> = [
    "mintAuthorityRevoked",
    "freezeAuthorityRevoked",
    "liquidityUsd",
    "tokenAgeHours",
    "topHoldersPercentage",
    "devHoldingsPercentage",
    "suspiciousActivity",
    "observedAt"
  ];
  const missing = required.filter((key) => snapshot[key] === undefined);
  const reasons: string[] = [];
  const invalid: string[] = [];
  const percentageFields: Array<keyof TokenRiskSnapshot> = ["topHoldersPercentage", "devHoldingsPercentage"];
  for (const key of ["liquidityUsd", "tokenAgeHours"] as const) {
    const value = snapshot[key];
    if (value !== undefined && !finiteNonNegative(value)) invalid.push(key);
  }
  for (const key of percentageFields) {
    const value = snapshot[key];
    if (value !== undefined && (!finiteNonNegative(value) || value > 100)) invalid.push(key);
  }
  if (snapshot.observedAt !== undefined &&
      (!(snapshot.observedAt instanceof Date) || !Number.isFinite(snapshot.observedAt.getTime()) ||
       snapshot.observedAt.getTime() > now.getTime())) {
    invalid.push("observedAt");
  } else if (snapshot.observedAt && now.getTime() - snapshot.observedAt.getTime() > thresholds.maximumDataAgeMs) {
    reasons.push("security_data_stale");
  }
  if (invalid.length) reasons.push("invalid_security_data:" + invalid.join(","));
  if (snapshot.mintAuthorityRevoked === false) reasons.push("mint_authority_active");
  if (snapshot.freezeAuthorityRevoked === false) reasons.push("freeze_authority_active");
  if (snapshot.suspiciousActivity === true) reasons.push("suspicious_activity_detected");
  if (finiteNonNegative(snapshot.liquidityUsd) && snapshot.liquidityUsd < thresholds.minimumLiquidityUsd) {
    reasons.push("liquidity_below_minimum");
  }
  if (finiteNonNegative(snapshot.tokenAgeHours) && snapshot.tokenAgeHours < thresholds.minimumTokenAgeHours) {
    reasons.push("token_age_below_minimum");
  }
  if (finiteNonNegative(snapshot.topHoldersPercentage) && snapshot.topHoldersPercentage > thresholds.maximumTopHoldersPercentage) {
    reasons.push("holder_concentration_above_maximum");
  }
  if (finiteNonNegative(snapshot.devHoldingsPercentage) && snapshot.devHoldingsPercentage > thresholds.maximumDevHoldingsPercentage) {
    reasons.push("developer_holdings_above_maximum");
  }

  const stale = reasons.includes("security_data_stale") || invalid.length > 0;
  const critical = reasons.some((reason) =>
    ["mint_authority_active", "freeze_authority_active", "suspicious_activity_detected"].includes(reason)
  );
  const elevated = reasons.length > 0;

  return {
    level: missing.length > 0 || stale ? "UNKNOWN" : critical ? "HIGH" : elevated ? "MEDIUM" : "LOW",
    reasons: [...(missing.length ? ["missing_security_data:" + missing.join(",")] : []), ...reasons],
    checkedAt: now,
    dataComplete: missing.length === 0 && !stale
  };
}

export interface TradeProtectionInput {
  emergencyStop: boolean;
  autoProtectEnabled: boolean;
  maximumSlippageBps: number;
  maximumPriceImpactPercent: number;
  minimumLiquidityUsd: number;
  quoteSlippageBps: number;
  quotePriceImpactPercent: number;
  observedLiquidityUsd?: number;
  riskLevel: RiskLevel;
}

export type ProtectionDecision =
  | { allowed: true; reasons: string[] }
  | { allowed: false; reasons: string[] };

export function evaluateTradeProtection(input: TradeProtectionInput): ProtectionDecision {
  const reasons: string[] = [];
  if (input.emergencyStop) reasons.push("emergency_stop_engaged");

  if (input.autoProtectEnabled) {
    if (input.riskLevel === "UNKNOWN") reasons.push("token_risk_unknown");
    if (input.riskLevel === "HIGH") reasons.push("token_high_risk");
    if (input.riskLevel === "MEDIUM") reasons.push("token_elevated_risk");
    if (!finiteNonNegative(input.maximumSlippageBps) || !finiteNonNegative(input.quoteSlippageBps)) {
      reasons.push("slippage_data_invalid");
    } else if (input.quoteSlippageBps > input.maximumSlippageBps) reasons.push("slippage_limit_exceeded");
    if (!finiteNonNegative(input.maximumPriceImpactPercent) || !finiteNonNegative(input.quotePriceImpactPercent)) {
      reasons.push("price_impact_data_invalid");
    } else if (input.quotePriceImpactPercent > input.maximumPriceImpactPercent) reasons.push("price_impact_limit_exceeded");
    if (!finiteNonNegative(input.minimumLiquidityUsd)) reasons.push("liquidity_threshold_invalid");
    if (!finiteNonNegative(input.observedLiquidityUsd)) reasons.push("liquidity_data_unavailable");
    else if (input.observedLiquidityUsd < input.minimumLiquidityUsd) reasons.push("liquidity_below_minimum");
  }

  return reasons.length ? { allowed: false, reasons } : { allowed: true, reasons: [] };
}

/**
 * Build a TradeProtectionInput from user settings + quote + risk assessment.
 * Call this immediately before any signing or submission.
 * Fail closed on missing or invalid values.
 */
export function buildTradeProtectionInput(params: {
  emergencyStop: boolean;
  autoProtectEnabled: boolean;
  maximumSlippageBps: number;
  maximumPriceImpactPercent: number;
  minimumLiquidityUsd: number;
  quoteSlippageBps: number;
  quotePriceImpactPercent: number;
  observedLiquidityUsd?: number;
  riskLevel: RiskLevel;
}): TradeProtectionInput {
  return {
    emergencyStop: Boolean(params.emergencyStop),
    autoProtectEnabled: Boolean(params.autoProtectEnabled),
    maximumSlippageBps: params.maximumSlippageBps,
    maximumPriceImpactPercent: params.maximumPriceImpactPercent,
    minimumLiquidityUsd: params.minimumLiquidityUsd,
    quoteSlippageBps: params.quoteSlippageBps,
    quotePriceImpactPercent: params.quotePriceImpactPercent,
    observedLiquidityUsd: params.observedLiquidityUsd,
    riskLevel: params.riskLevel
  };
}

/**
 * Final gate before signing. Always evaluates the live quote + current risk.
 * Returns the protection decision; caller must not sign when allowed is false.
 */
export function gateTradeBeforeSigning(
  input: TradeProtectionInput
): ProtectionDecision {
  return evaluateTradeProtection(input);
}
