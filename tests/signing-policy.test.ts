import test from "node:test";
import assert from "node:assert/strict";
import { evaluateSigningIntent, type AuthorizationGrant } from "../packages/signing/src/policy.js";

const now = new Date("2026-01-01T00:00:00.000Z");
const grant: AuthorizationGrant = {
  mode: "DELEGATED",
  active: true,
  expiresAt: new Date("2027-01-01T00:00:00.000Z"),
  maxPerTradeLamports: 500n,
  dailyLimitLamports: 1_000n,
  alreadySpentTodayLamports: 400n,
  allowedMints: new Set(["mint-a"]),
  allowedProgramIds: new Set(["program-a"])
};
const intent = {
  inputMint: "mint-a",
  amountLamports: 300n,
  programIds: ["program-a"],
  requestedAt: now
};

test("permits delegated intent within every configured policy boundary", () => {
  assert.deepEqual(evaluateSigningIntent(grant, intent), {
    allowed: true, requiresUserApproval: false
  });
});

test("blocks daily-limit, mint and program violations", () => {
  assert.deepEqual(evaluateSigningIntent(grant, { ...intent, amountLamports: 601n }), {
    allowed: false, reason: "per_trade_limit_exceeded"
  });
  assert.deepEqual(evaluateSigningIntent({ ...grant, alreadySpentTodayLamports: 600n }, { ...intent, amountLamports: 500n }), {
    allowed: false, reason: "daily_limit_exceeded"
  });
  assert.deepEqual(evaluateSigningIntent(grant, { ...intent, inputMint: "mint-b" }), {
    allowed: false, reason: "asset_not_allowed"
  });
  assert.deepEqual(evaluateSigningIntent(grant, { ...intent, programIds: ["program-b"] }), {
    allowed: false, reason: "program_not_allowed"
  });
});

test("manual authorization always requires explicit user approval", () => {
  assert.deepEqual(evaluateSigningIntent({ ...grant, mode: "MANUAL" }, intent), {
    allowed: true, requiresUserApproval: true
  });
});

test("blocks inactive and expired authorizations", () => {
  assert.deepEqual(evaluateSigningIntent({ ...grant, active: false }, intent), {
    allowed: false, reason: "authorization_inactive"
  });
  assert.deepEqual(evaluateSigningIntent(grant, {
    ...intent, requestedAt: new Date("2027-01-01T00:00:00.000Z")
  }), { allowed: false, reason: "authorization_expired" });
});
