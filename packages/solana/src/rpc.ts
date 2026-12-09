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

  async getSignatureStatus(signature: string): Promise<unknown> {
    const result = await this.call<{ value: unknown[] }>("getSignatureStatuses", [
      [signature],
      { searchTransactionHistory: true }
    ]);
    return result.value[0] ?? null;
  }
}
