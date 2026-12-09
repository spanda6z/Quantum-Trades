export interface DcaInput {
  tokenMint: string;
  budgetLamports: bigint;
  intervalSeconds: number;
  perBuyLamports: bigint;
  maxPurchases?: number;
}

export interface ValidatedDcaInput extends DcaInput {
  maxPurchases: number;
}

const SOL_MINT = "So11111111111111111111111111111111111111112";

export function parseSolAmount(value: string): bigint {
  if (!/^\d+(?:\.\d{1,9})?$/.test(value)) {
    throw new Error("SOL amounts must be positive decimals with at most 9 decimal places.");
  }
  const [whole = "0", fraction = ""] = value.split(".");
  const amount = BigInt(whole) * 1_000_000_000n +
    BigInt((fraction + "000000000").slice(0, 9));
  if (amount <= 0n) throw new Error("SOL amount must be greater than zero.");
  return amount;
}

export function validateDcaInput(input: DcaInput): ValidatedDcaInput {
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(input.tokenMint)) {
    throw new Error("Token mint must be a valid Solana address.");
  }
  if (input.tokenMint === SOL_MINT) {
    throw new Error("Choose a token other than wrapped SOL as the DCA target.");
  }
  if (input.budgetLamports <= 0n || input.perBuyLamports <= 0n) {
    throw new Error("Budget and per-buy amount must be greater than zero.");
  }
  if (input.perBuyLamports > input.budgetLamports) {
    throw new Error("Per-buy amount cannot exceed the total budget.");
  }
  if (!Number.isInteger(input.intervalSeconds) || input.intervalSeconds < 300 || input.intervalSeconds > 2_592_000) {
    throw new Error("Interval must be between 5 minutes and 30 days.");
  }
  const affordableBuys = Number(input.budgetLamports / input.perBuyLamports);
  const maxPurchases = input.maxPurchases ?? affordableBuys;
  if (!Number.isSafeInteger(maxPurchases) || maxPurchases < 1 || maxPurchases > 10_000) {
    throw new Error("Maximum buys must be an integer from 1 to 10,000.");
  }
  if (BigInt(maxPurchases) * input.perBuyLamports > input.budgetLamports) {
    throw new Error("Maximum buys multiplied by the per-buy amount exceeds the total budget.");
  }
  return { ...input, maxPurchases };
}
