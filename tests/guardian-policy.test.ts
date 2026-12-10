import test from "node:test";
import assert from "node:assert/strict";
import { assessTokenRisk, evaluateTradeProtection, type GuardianThresholds } from "../packages/guardian/src/policy.js";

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
