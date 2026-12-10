import test from "node:test";
import assert from "node:assert/strict";
import {
  assessTokenRisk,
  evaluateTradeProtection,
  gateTradeBeforeSigning,
  buildTradeProtectionInput,
  type GuardianThresholds
} from "../packages/guardian/src/policy.js";

const thresholds: GuardianThresholds = {
  minimumLiquidityUsd: 25_000,
  minimumTokenAgeHours: 24,
  maximumTopHoldersPercentage: 45,
  maximumDevHoldingsPercentage: 5,
  maximumDataAgeMs: 60_000
};

const healthySnapshot = () => ({
  mintAuthorityRevoked: true,
  freezeAuthorityRevoked: true,
  liquidityUsd: 100_000,
  tokenAgeHours: 72,
  topHoldersPercentage: 25,
  devHoldingsPercentage: 1,
  suspiciousActivity: false,
  observedAt: new Date()
});

test("complete healthy token data is classified LOW", () => {
  assert.equal(assessTokenRisk(healthySnapshot(), thresholds).level, "LOW");
});

test("missing security data is UNKNOWN, never LOW", () => {
  const { freezeAuthorityRevoked: _missing, ...incompleteSnapshot } = healthySnapshot();
  const assessment = assessTokenRisk(incompleteSnapshot, thresholds);
  assert.equal(assessment.level, "UNKNOWN");
  assert.equal(assessment.dataComplete, false);
});

test("active mint authority is HIGH risk", () => {
  const assessment = assessTokenRisk({ ...healthySnapshot(), mintAuthorityRevoked: false }, thresholds);
  assert.equal(assessment.level, "HIGH");
  assert.ok(assessment.reasons.includes("mint_authority_active"));
});

test("stale security data is UNKNOWN", () => {
  const old = new Date(Date.now() - 120_000);
  assert.equal(assessTokenRisk({ ...healthySnapshot(), observedAt: old }, thresholds).level, "UNKNOWN");
});

test("emergency stop blocks regardless of Auto-Protect setting", () => {
  const decision = evaluateTradeProtection({
    emergencyStop: true, autoProtectEnabled: false, maximumSlippageBps: 100,
    maximumPriceImpactPercent: 2, minimumLiquidityUsd: 25_000,
    quoteSlippageBps: 50, quotePriceImpactPercent: 0.5,
    observedLiquidityUsd: 100_000, riskLevel: "LOW"
  });
  assert.equal(decision.allowed, false);
  assert.ok(decision.reasons.includes("emergency_stop_engaged"));
});

test("Auto-Protect blocks unknown risk and unavailable liquidity", () => {
  const decision = evaluateTradeProtection({
    emergencyStop: false, autoProtectEnabled: true, maximumSlippageBps: 100,
    maximumPriceImpactPercent: 2, minimumLiquidityUsd: 25_000,
    quoteSlippageBps: 50, quotePriceImpactPercent: 0.5,
    riskLevel: "UNKNOWN"
  });
  assert.equal(decision.allowed, false);
  assert.ok(decision.reasons.includes("token_risk_unknown"));
  assert.ok(decision.reasons.includes("liquidity_data_unavailable"));
});

test("Auto-Protect blocks quotes exceeding configured limits", () => {
  const decision = evaluateTradeProtection({
    emergencyStop: false, autoProtectEnabled: true, maximumSlippageBps: 100,
    maximumPriceImpactPercent: 2, minimumLiquidityUsd: 25_000,
    quoteSlippageBps: 150, quotePriceImpactPercent: 3,
    observedLiquidityUsd: 100_000, riskLevel: "LOW"
  });
  assert.equal(decision.allowed, false);
  assert.ok(decision.reasons.includes("slippage_limit_exceeded"));
  assert.ok(decision.reasons.includes("price_impact_limit_exceeded"));
});

test("invalid numeric security data is UNKNOWN rather than LOW", () => {
  const assessment = assessTokenRisk({ ...healthySnapshot(), liquidityUsd: Number.NaN }, thresholds);
  assert.equal(assessment.level, "UNKNOWN");
  assert.equal(assessment.dataComplete, false);
  assert.ok(assessment.reasons.some((reason) => reason.includes("invalid_security_data")));
});

test("future-dated or invalid timestamps are UNKNOWN", () => {
  const future = new Date(Date.now() + 60_000);
  assert.equal(assessTokenRisk({ ...healthySnapshot(), observedAt: future }, thresholds).level, "UNKNOWN");
  assert.equal(assessTokenRisk({ ...healthySnapshot(), observedAt: new Date("invalid") }, thresholds).level, "UNKNOWN");
});

test("percentage values outside 0–100 are invalid", () => {
  const assessment = assessTokenRisk({ ...healthySnapshot(), topHoldersPercentage: 120 }, thresholds);
  assert.equal(assessment.level, "UNKNOWN");
});

test("Auto-Protect blocks malformed quote values", () => {
  const decision = evaluateTradeProtection({
    emergencyStop: false, autoProtectEnabled: true, maximumSlippageBps: 100,
    maximumPriceImpactPercent: 2, minimumLiquidityUsd: 25_000,
    quoteSlippageBps: Number.NaN, quotePriceImpactPercent: 0.5,
    observedLiquidityUsd: 100_000, riskLevel: "LOW"
  });
  assert.equal(decision.allowed, false);
  assert.ok(decision.reasons.includes("slippage_data_invalid"));
});

test("Auto-Protect blocks elevated medium-risk tokens", () => {
  const decision = evaluateTradeProtection({
    emergencyStop: false, autoProtectEnabled: true, maximumSlippageBps: 100,
    maximumPriceImpactPercent: 2, minimumLiquidityUsd: 25_000,
    quoteSlippageBps: 50, quotePriceImpactPercent: 0.5,
    observedLiquidityUsd: 100_000, riskLevel: "MEDIUM"
  });
  assert.equal(decision.allowed, false);
  assert.ok(decision.reasons.includes("token_elevated_risk"));
});

test("invalid Guardian thresholds fail closed as UNKNOWN", () => {
  const invalidLiquidity = assessTokenRisk(healthySnapshot(), {
    ...thresholds,
    minimumLiquidityUsd: Number.NaN
  });
  assert.equal(invalidLiquidity.level, "UNKNOWN");
  assert.ok(invalidLiquidity.reasons.includes("invalid_guardian_thresholds"));

  const invalidPercentage = assessTokenRisk(healthySnapshot(), {
    ...thresholds,
    maximumTopHoldersPercentage: 101
  });
  assert.equal(invalidPercentage.level, "UNKNOWN");

  const invalidFreshness = assessTokenRisk(healthySnapshot(), {
    ...thresholds,
    maximumDataAgeMs: 0
  });
  assert.equal(invalidFreshness.level, "UNKNOWN");
});

test("invalid assessment clock fails closed as UNKNOWN", () => {
  const assessment = assessTokenRisk(healthySnapshot(), thresholds, new Date("invalid"));
  assert.equal(assessment.level, "UNKNOWN");
  assert.equal(assessment.dataComplete, false);
  assert.ok(assessment.reasons.includes("invalid_assessment_time"));
});

test("gateTradeBeforeSigning and buildTradeProtectionInput fail closed on emergency stop", () => {
  const input = buildTradeProtectionInput({
    emergencyStop: true,
    autoProtectEnabled: false,
    maximumSlippageBps: 100,
    maximumPriceImpactPercent: 2,
    minimumLiquidityUsd: 25_000,
    quoteSlippageBps: 50,
    quotePriceImpactPercent: 0.5,
    observedLiquidityUsd: 100_000,
    riskLevel: "LOW"
  });
  const decision = gateTradeBeforeSigning(input);
  assert.equal(decision.allowed, false);
  assert.ok(decision.reasons.includes("emergency_stop_engaged"));
});

test("gateTradeBeforeSigning allows clean LOW risk trade when Auto-Protect is on", () => {
  const input = buildTradeProtectionInput({
    emergencyStop: false,
    autoProtectEnabled: true,
    maximumSlippageBps: 100,
    maximumPriceImpactPercent: 2,
    minimumLiquidityUsd: 25_000,
    quoteSlippageBps: 50,
    quotePriceImpactPercent: 0.5,
    observedLiquidityUsd: 100_000,
    riskLevel: "LOW"
  });
  const decision = gateTradeBeforeSigning(input);
  assert.equal(decision.allowed, true);
});
