/**
 * Quantum Guardian monitoring worker (skeleton).
 *
 * Safety rules enforced by this module:
 * - Monitoring is OFF by default. It must be explicitly enabled via env.
 * - Polling is bounded and rate-limited.
 * - No trade execution or signing occurs here.
 * - Emergency stop and Auto-Protect are evaluated only when a future
 *   execution path is connected; this worker only records scans and
 *   may enqueue notifications.
 * - Graceful shutdown and single-instance intent are required before
 *   continuous monitoring is considered active.
 *
 * This file is intentionally non-running until the remaining safety
 * and reliability requirements in the master prompt are verified.
 */

import type { PrismaClient } from "@prisma/client";
import type { RiskAssessment } from "../../../packages/guardian/src/policy.js";
import {
  recordGuardianScan,
  shouldNotifyRiskTransition,
  DEFAULT_NOTIFICATION_COOLDOWN_MS
} from "../../../packages/guardian/src/alerts.js";

export interface GuardianMonitorConfig {
  enabled: boolean;
  pollIntervalMs: number;
  maxTokensPerCycle: number;
  notificationCooldownMs: number;
}

export const DEFAULT_MONITOR_CONFIG: GuardianMonitorConfig = {
  enabled: false, // fail-closed: must be opted in
  pollIntervalMs: 60_000,
  maxTokensPerCycle: 25,
  notificationCooldownMs: DEFAULT_NOTIFICATION_COOLDOWN_MS
};

export interface MonitorCycleResult {
  scanned: number;
  notificationsQueued: number;
  errors: number;
  stoppedReason?: string;
}

/**
 * One bounded monitoring cycle.
 * Does not start a continuous loop. Caller is responsible for scheduling
 * and for ensuring emergency-stop / rate-limit awareness.
 */
export async function runGuardianMonitorCycle(
  prisma: PrismaClient,
  config: GuardianMonitorConfig,
  options: {
    /** Fetch a risk assessment for a mint. Must fail closed on missing data. */
    assessMint: (mint: string) => Promise<RiskAssessment | null>;
    /** Optional notification sink. Never throws into the cycle. */
    notifyUser?: (userId: string, payload: {
      tokenMint: string;
      previousLevel: string | null;
      currentLevel: string;
      reasons: string[];
    }) => Promise<void>;
    /** Abort signal for graceful stop. */
    signal?: AbortSignal;
  }
): Promise<MonitorCycleResult> {
  if (!config.enabled) {
    return { scanned: 0, notificationsQueued: 0, errors: 0, stoppedReason: "monitoring_disabled" };
  }
  if (config.pollIntervalMs < 15_000 || config.maxTokensPerCycle < 1) {
    return { scanned: 0, notificationsQueued: 0, errors: 0, stoppedReason: "invalid_monitor_config" };
  }

  const result: MonitorCycleResult = { scanned: 0, notificationsQueued: 0, errors: 0 };

  // Select recent elevated or unknown alerts that may need re-check.
  // Limit hard to avoid unbounded work.
  const candidates = await prisma.guardianAlert.findMany({
    where: {
      riskLevel: { in: ["MEDIUM", "HIGH", "UNKNOWN"] }
    },
    orderBy: { lastObservedAt: "asc" },
    take: config.maxTokensPerCycle,
    select: {
      id: true,
      userId: true,
      tokenMint: true,
      tokenSymbol: true,
      tokenName: true,
      riskLevel: true,
      lastObservedAt: true,
      lastNotifiedAt: true
    }
  });

  for (const alert of candidates) {
    if (options.signal?.aborted) {
      result.stoppedReason = "aborted";
      break;
    }
    try {
      const assessment = await options.assessMint(alert.tokenMint);
      if (!assessment) {
        result.errors += 1;
        continue;
      }
      const recorded = await recordGuardianScan(prisma, {
        userId: alert.userId,
        tokenMint: alert.tokenMint,
        tokenSymbol: alert.tokenSymbol,
        tokenName: alert.tokenName,
        assessment
      });
      result.scanned += 1;

      const notifyDecision = shouldNotifyRiskTransition({
        riskChanged: recorded.riskChanged,
        reasonsChanged: recorded.reasonsChanged,
        currentRiskLevel: recorded.currentRiskLevel,
        previousRiskLevel: recorded.previousRiskLevel,
        lastNotifiedAt: (alert as { lastNotifiedAt?: Date | null }).lastNotifiedAt ?? recorded.lastNotifiedAt,
        cooldownMs: config.notificationCooldownMs
      });

      if (notifyDecision.notify && options.notifyUser) {
        try {
          await options.notifyUser(alert.userId, {
            tokenMint: alert.tokenMint,
            previousLevel: recorded.previousRiskLevel,
            currentLevel: recorded.currentRiskLevel,
            reasons: assessment.reasons
          });
          // Persist notification timestamp so cooldowns survive restarts
          await prisma.guardianAlert.update({
            where: { id: recorded.alertId },
            data: { lastNotifiedAt: new Date() }
          });
          result.notificationsQueued += 1;
        } catch {
          result.errors += 1;
        }
      }
    } catch {
      result.errors += 1;
    }
  }

  return result;
}

/**
 * Entry point placeholder. Does not auto-start continuous monitoring.
 * Wire this only after:
 * - Provider rate limits are enforced
 * - lastNotifiedAt is stored
 * - Emergency stop is checked before any future automated action
 * - Health and shutdown handling are verified
 */
export function isGuardianMonitoringEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.GUARDIAN_MONITOR_ENABLED === "true" || env.GUARDIAN_MONITOR_ENABLED === "1";
}
