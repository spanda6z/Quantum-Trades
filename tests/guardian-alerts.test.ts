import test from "node:test";
import assert from "node:assert/strict";
import {
  shouldNotifyRiskTransition,
  DEFAULT_NOTIFICATION_COOLDOWN_MS
} from "../packages/guardian/src/alerts.js";

test("first elevated observation triggers notification", () => {
  const decision = shouldNotifyRiskTransition({
    riskChanged: true,
    reasonsChanged: true,
    currentRiskLevel: "HIGH",
    previousRiskLevel: null,
    cooldownMs: DEFAULT_NOTIFICATION_COOLDOWN_MS
  });
  assert.equal(decision.notify, true);
  assert.equal(decision.reason, "first_elevated_observation");
});

test("initial LOW does not notify", () => {
  const decision = shouldNotifyRiskTransition({
    riskChanged: true,
    reasonsChanged: true,
    currentRiskLevel: "LOW",
    previousRiskLevel: null,
    cooldownMs: DEFAULT_NOTIFICATION_COOLDOWN_MS
  });
  assert.equal(decision.notify, false);
  assert.equal(decision.reason, "initial_low_no_notification");
});

test("risk level change notifies", () => {
  const decision = shouldNotifyRiskTransition({
    riskChanged: true,
    reasonsChanged: false,
    currentRiskLevel: "MEDIUM",
    previousRiskLevel: "LOW",
    cooldownMs: DEFAULT_NOTIFICATION_COOLDOWN_MS
  });
  assert.equal(decision.notify, true);
  assert.equal(decision.reason, "risk_level_changed");
});

test("return to LOW from elevated notifies", () => {
  const decision = shouldNotifyRiskTransition({
    riskChanged: true,
    reasonsChanged: false,
    currentRiskLevel: "LOW",
    previousRiskLevel: "HIGH",
    cooldownMs: DEFAULT_NOTIFICATION_COOLDOWN_MS
  });
  assert.equal(decision.notify, true);
  assert.equal(decision.reason, "risk_level_changed");
});

test("cooldown suppresses repeated notifications", () => {
  const now = new Date();
  const recent = new Date(now.getTime() - 60_000); // 1 minute ago
  const decision = shouldNotifyRiskTransition({
    riskChanged: true,
    reasonsChanged: true,
    currentRiskLevel: "HIGH",
    previousRiskLevel: "MEDIUM",
    lastNotifiedAt: recent,
    cooldownMs: 15 * 60 * 1000,
    now
  });
  assert.equal(decision.notify, false);
  assert.equal(decision.reason, "cooldown_active");
});

test("cooldown expiry allows notification", () => {
  const now = new Date();
  const old = new Date(now.getTime() - 20 * 60 * 1000);
  const decision = shouldNotifyRiskTransition({
    riskChanged: true,
    reasonsChanged: false,
    currentRiskLevel: "HIGH",
    previousRiskLevel: "LOW",
    lastNotifiedAt: old,
    cooldownMs: 15 * 60 * 1000,
    now
  });
  assert.equal(decision.notify, true);
  assert.equal(decision.reason, "risk_level_changed");
});

test("elevated reasons change can notify without level change", () => {
  const decision = shouldNotifyRiskTransition({
    riskChanged: false,
    reasonsChanged: true,
    currentRiskLevel: "MEDIUM",
    previousRiskLevel: "MEDIUM",
    cooldownMs: 0
  });
  assert.equal(decision.notify, true);
  assert.equal(decision.reason, "elevated_reasons_changed");
});

test("no meaningful transition does not notify", () => {
  const decision = shouldNotifyRiskTransition({
    riskChanged: false,
    reasonsChanged: false,
    currentRiskLevel: "LOW",
    previousRiskLevel: "LOW",
    cooldownMs: 0
  });
  assert.equal(decision.notify, false);
  assert.equal(decision.reason, "no_meaningful_transition");
});
