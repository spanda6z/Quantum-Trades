import type { GuardianRiskLevel, PrismaClient } from "@prisma/client";
import type { RiskAssessment, RiskLevel } from "./policy.js";

export interface RecordScanInput {
  userId: string;
  tokenMint: string;
  tokenSymbol?: string | null;
  tokenName?: string | null;
  assessment: RiskAssessment;
}

export interface RecordScanResult {
  alertId: string;
  previousRiskLevel: RiskLevel | null;
  currentRiskLevel: RiskLevel;
  scanCount: number;
  riskChanged: boolean;
  reasonsChanged: boolean;
  isNew: boolean;
  lastNotifiedAt: Date | null;
}

/**
 * Persist an on-demand or monitored Guardian scan.
 * Deduplicates by (userId, tokenMint). Increments scanCount.
 * Updates lastChangedAt only when risk level or reasons meaningfully change.
 */
export async function recordGuardianScan(
  prisma: PrismaClient,
  input: RecordScanInput
): Promise<RecordScanResult> {
  const { userId, tokenMint, assessment } = input;
  const reasons = assessment.reasons;
  const riskLevel = assessment.level as GuardianRiskLevel;

  const previous = await prisma.guardianAlert.findUnique({
    where: { userId_tokenMint: { userId, tokenMint } }
  });

  const isNew = !previous;
  const riskChanged = !previous || previous.riskLevel !== riskLevel;
  const reasonsChanged =
    !previous || JSON.stringify(previous.reasons) !== JSON.stringify(reasons);
  const changed = riskChanged || reasonsChanged;

  const alert = await prisma.guardianAlert.upsert({
    where: { userId_tokenMint: { userId, tokenMint } },
    create: {
      userId,
      tokenMint,
      tokenSymbol: input.tokenSymbol ?? null,
      tokenName: input.tokenName ?? null,
      riskLevel,
      reasons,
      scanCount: 1,
      firstSeenAt: new Date(),
      lastObservedAt: new Date(),
      lastChangedAt: new Date()
    },
    update: {
      tokenSymbol: input.tokenSymbol ?? null,
      tokenName: input.tokenName ?? null,
      riskLevel,
      reasons,
      scanCount: { increment: 1 },
      lastObservedAt: new Date(),
      ...(changed ? { lastChangedAt: new Date() } : {})
    }
  });

  return {
    alertId: alert.id,
    previousRiskLevel: previous ? (previous.riskLevel as RiskLevel) : null,
    currentRiskLevel: riskLevel as RiskLevel,
    scanCount: alert.scanCount,
    riskChanged,
    reasonsChanged,
    isNew,
    lastNotifiedAt: (alert as { lastNotifiedAt?: Date | null }).lastNotifiedAt ?? null
  };
}

/** Record that a notification was sent for this alert (updates lastNotifiedAt). */
export async function markGuardianAlertNotified(
  prisma: PrismaClient,
  alertId: string,
  at: Date = new Date()
): Promise<void> {
  await prisma.guardianAlert.update({
    where: { id: alertId },
    data: { lastNotifiedAt: at }
  });
}

export interface NotificationDecisionInput {
  riskChanged: boolean;
  reasonsChanged: boolean;
  currentRiskLevel: RiskLevel;
  previousRiskLevel: RiskLevel | null;
  lastNotifiedAt?: Date | null;
  cooldownMs: number;
  now?: Date;
}

/**
 * Decide whether a state-transition notification should be sent.
 * Only notify on meaningful risk elevation or first observation of elevated risk.
 * Respects per-token cooldown to prevent spam.
 */
export function shouldNotifyRiskTransition(
  input: NotificationDecisionInput
): { notify: boolean; reason: string } {
  const now = input.now ?? new Date();
  const cooldownMs = Number.isFinite(input.cooldownMs) && input.cooldownMs >= 0
    ? input.cooldownMs
    : 0;

  if (input.lastNotifiedAt && Number.isFinite(input.lastNotifiedAt.getTime())) {
    const elapsed = now.getTime() - input.lastNotifiedAt.getTime();
    if (elapsed < cooldownMs) {
      return { notify: false, reason: "cooldown_active" };
    }
  }

  // Never notify for pure LOW with no prior elevated state
  if (input.currentRiskLevel === "LOW" && !input.previousRiskLevel) {
    return { notify: false, reason: "initial_low_no_notification" };
  }

  // Notify on first observation of non-LOW
  if (!input.previousRiskLevel && input.currentRiskLevel !== "LOW") {
    return { notify: true, reason: "first_elevated_observation" };
  }

  // Notify on risk level change (including return to LOW from elevated)
  if (input.riskChanged) {
    return { notify: true, reason: "risk_level_changed" };
  }

  // Optional: notify on reasons change while still elevated (e.g. new critical reason)
  if (input.reasonsChanged && input.currentRiskLevel !== "LOW") {
    return { notify: true, reason: "elevated_reasons_changed" };
  }

  return { notify: false, reason: "no_meaningful_transition" };
}

export const DEFAULT_NOTIFICATION_COOLDOWN_MS = 15 * 60 * 1000; // 15 minutes
