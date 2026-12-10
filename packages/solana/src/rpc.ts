export interface SolanaRpcConfig {
  endpoint: string;
  commitment?: "processed" | "confirmed" | "finalized";
}

interface RpcEnvelope<T> {
  jsonrpc: "2.0";
  id: number;
  result?: T;
  error?: { code: number; message: string; data?: unknown };
}

export class SolanaRpcClient {
  private requestId = 0;
  private readonly endpoint: URL;

  constructor(private readonly config: SolanaRpcConfig) {
    this.endpoint = new URL(config.endpoint);
    if (!["http:", "https:"].includes(this.endpoint.protocol)) {
      throw new Error("Solana RPC endpoint must use HTTP or HTTPS.");
    }
  }

  private async call<T>(method: string, params: unknown[] = []): Promise<T> {
    const response = await fetch(this.endpoint, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: ++this.requestId,
        method,
        params
      }),
      signal: AbortSignal.timeout(12_000)
    });

    if (!response.ok) throw new Error(`Solana RPC HTTP error: ${response.status}`);
    const body = await response.json() as RpcEnvelope<T>;
    if (body.error) throw new Error(`Solana RPC ${body.error.code}: ${body.error.message}`);
    if (body.result === undefined) throw new Error("Solana RPC returned no result.");
    return body.result;
  }

  async getBalance(publicKey: string): Promise<bigint> {
    const result = await this.call<{ value: number }>("getBalance", [
      publicKey,
      { commitment: this.config.commitment ?? "confirmed" }
    ]);
    return BigInt(result.value);
  }

  async getTokenDecimals(mint: string): Promise<number> {
    const result = await this.call<{ value: { decimals: number } }>("getTokenSupply", [
      mint,
      { commitment: this.config.commitment ?? "confirmed" }
    ]);
    const decimals = result.value.decimals;
    if (!Number.isInteger(decimals) || decimals < 0 || decimals > 18) {
      throw new Error("RPC returned invalid token decimals.");
    }
    return decimals;
  }

  async getLatestBlockhash(): Promise<{ blockhash: string; lastValidBlockHeight: number }> {
    const result = await this.call<{
      value: { blockhash: string; lastValidBlockHeight: number };
    }>("getLatestBlockhash", [{ commitment: this.config.commitment ?? "confirmed" }]);
    return result.value;
  }

  async getRecentSignatures(owner: string, limit = 5): Promise<Array<{ signature: string; blockTime: number | null; err: unknown; confirmationStatus: string | null }>> {
    const safeLimit = Math.max(1, Math.min(20, Math.floor(limit)));
    return this.call<Array<{ signature: string; blockTime: number | null; err: unknown; confirmationStatus: string | null }>>("getSignaturesForAddress", [
      owner,
      { limit: safeLimit, commitment: this.config.commitment ?? "confirmed" }
    ]);
  }

  async getSignatureStatus(signature: string): Promise<unknown> {
    const result = await this.call<{ value: unknown[] }>("getSignatureStatuses", [
      [signature],
      { searchTransactionHistory: true }
    ]);
    return result.value[0] ?? null;
  }
  async getTokenBalances(owner: string): Promise<Array<{ mint: string; amount: string; decimals: number }>> {
    const programs = [
      "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
      "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"
    ];
    const results = await Promise.all(programs.map((programId) => this.call<{
      value: Array<{
        account: {
          data: {
            parsed?: {
              info?: {
                mint?: string;
                tokenAmount?: { amount?: string; decimals?: number };
              };
            };
          };
        };
      }>;
    }>("getTokenAccountsByOwner", [
      owner,
      { programId },
      { encoding: "jsonParsed", commitment: this.config.commitment ?? "confirmed" }
    ])));
    const balances = new Map<string, { mint: string; amount: bigint; decimals: number }>();
    for (const result of results) {
      for (const entry of result.value) {
        const info = entry.account.data.parsed?.info;
        const mint = info?.mint;
        const rawAmount = info?.tokenAmount?.amount;
        const decimals = info?.tokenAmount?.decimals;
        if (!mint || !rawAmount || !Number.isInteger(decimals) || decimals === undefined) continue;
        let amount: bigint;
        try {
          amount = BigInt(rawAmount);
        } catch {
          continue;
        }
        const current = balances.get(mint);
        if (current) current.amount += amount;
        else balances.set(mint, { mint, amount, decimals });
      }
    }
    return [...balances.values()]
      .filter((balance) => balance.amount > 0n)
      .map((balance) => ({ mint: balance.mint, amount: balance.amount.toString(), decimals: balance.decimals }));
  }

}
