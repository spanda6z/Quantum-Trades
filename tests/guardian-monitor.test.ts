import test from "node:test";
import assert from "node:assert/strict";
import {
  isGuardianMonitoringEnabled,
  DEFAULT_MONITOR_CONFIG,
  runGuardianMonitorCycle
} from "../apps/workers/src/guardian-monitor.js";
import type { RiskAssessment } from "../packages/guardian/src/policy.js";

test("monitoring is disabled by default", () => {
  assert.equal(isGuardianMonitoringEnabled({}), false);
  assert.equal(isGuardianMonitoringEnabled({ GUARDIAN_MONITOR_ENABLED: "false" }), false);
  assert.equal(isGuardianMonitoringEnabled({ GUARDIAN_MONITOR_ENABLED: "true" }), true);
  assert.equal(DEFAULT_MONITOR_CONFIG.enabled, false);
});

test("disabled cycle returns stoppedReason without scanning", async () => {
  const prismaStub = {
    guardianAlert: {
      findMany: async () => {
        throw new Error("should not query when disabled");
      }
    }
  } as any;

  const result = await runGuardianMonitorCycle(
    prismaStub,
    { ...DEFAULT_MONITOR_CONFIG, enabled: false },
    {
      assessMint: async () => null
    }
  );
  assert.equal(result.scanned, 0);
  assert.equal(result.stoppedReason, "monitoring_disabled");
});

test("invalid config fails closed", async () => {
  const prismaStub = { guardianAlert: { findMany: async () => [] } } as any;
  const result = await runGuardianMonitorCycle(
    prismaStub,
    { enabled: true, pollIntervalMs: 1000, maxTokensPerCycle: 0, notificationCooldownMs: 0 },
    { assessMint: async () => null }
  );
  assert.equal(result.stoppedReason, "invalid_monitor_config");
});

test("cycle processes candidates and records via assessMint", async () => {
  const assessments: RiskAssessment[] = [];
  const recorded: any[] = [];

  const prismaStub = {
    guardianAlert: {
      findMany: async () => [
        {
          id: "a1",
          userId: "u1",
          tokenMint: "Mint111111111111111111111111111111111111111",
          tokenSymbol: "TEST",
          tokenName: "Test Token",
          riskLevel: "MEDIUM",
          lastObservedAt: new Date()
        }
      ],
      findUnique: async () => null,
      upsert: async ({ create }: any) => {
        recorded.push(create);
        return { id: "new", scanCount: 1, ...create };
      }
    }
  } as any;

  const healthy: RiskAssessment = {
    level: "LOW",
    reasons: [],
    checkedAt: new Date(),
    dataComplete: true
  };

  const result = await runGuardianMonitorCycle(
    prismaStub,
    {
      enabled: true,
      pollIntervalMs: 60_000,
      maxTokensPerCycle: 10,
      notificationCooldownMs: 0
    },
    {
      assessMint: async (mint) => {
        assessments.push(healthy);
        assert.ok(mint.length > 30);
        return healthy;
      }
    }
  );

  assert.equal(result.scanned, 1);
  assert.equal(result.errors, 0);
  assert.equal(assessments.length, 1);
  assert.equal(recorded.length, 1);
  assert.equal(recorded[0].riskLevel, "LOW");
});
