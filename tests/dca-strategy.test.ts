import test from "node:test";
import assert from "node:assert/strict";
import { parseSolAmount, validateDcaInput } from "../packages/dca/src/strategy.js";

const mint = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";

test("parseSolAmount converts decimal SOL exactly to lamports", () => {
  assert.equal(parseSolAmount("1"), 1_000_000_000n);
  assert.equal(parseSolAmount("0.000000001"), 1n);
  assert.equal(parseSolAmount("12.340000001"), 12_340_000_001n);
});

test("parseSolAmount rejects zero, negatives, scientific notation and excess precision", () => {
  for (const value of ["0", "-1", "1e-3", "0.0000000001", "1."]) {
    assert.throws(() => parseSolAmount(value));
  }
});

test("validates an affordable DCA plan and derives max purchases", () => {
  const result = validateDcaInput({
    tokenMint: mint,
    budgetLamports: 1_000_000_000n,
    intervalSeconds: 3600,
    perBuyLamports: 200_000_000n
  });
  assert.equal(result.maxPurchases, 5);
});

test("rejects DCA plans that exceed their budget or violate interval bounds", () => {
  assert.throws(() => validateDcaInput({
    tokenMint: mint, budgetLamports: 100n, intervalSeconds: 300,
    perBuyLamports: 60n, maxPurchases: 2
  }), /exceeds the total budget/);
  assert.throws(() => validateDcaInput({
    tokenMint: mint, budgetLamports: 100n, intervalSeconds: 299,
    perBuyLamports: 10n
  }), /Interval/);
});
