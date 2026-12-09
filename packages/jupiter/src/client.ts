export interface JupiterClientConfig {
  baseUrl: string;
  apiKey?: string;
}

export interface JupiterQuote {
  inputMint: string;
  outputMint: string;
  inAmount: string;
  outAmount: string;
  otherAmountThreshold: string;
  priceImpactPct: string;
  routePlan: unknown[];
  contextSlot?: number;
  timeTaken?: number;
}

export class JupiterClient {
  private readonly baseUrl: URL;

  constructor(private readonly config: JupiterClientConfig) {
    this.baseUrl = new URL(config.baseUrl);
    if (this.baseUrl.protocol !== "https:" && this.baseUrl.hostname !== "localhost") {
      throw new Error("Jupiter API must use HTTPS outside localhost.");
    }
  }

  async getQuote(input: {
    inputMint: string;
    outputMint: string;
    amount: bigint;
    slippageBps: number;
  }): Promise<JupiterQuote> {
    if (input.amount <= 0n) throw new Error("Quote amount must be positive.");
    if (!Number.isInteger(input.slippageBps) || input.slippageBps < 1 || input.slippageBps > 5_000) {
      throw new Error("Slippage must be between 1 and 5000 basis points.");
    }

    const url = new URL("/swap/v1/quote", this.baseUrl);
    url.search = new URLSearchParams({
      inputMint: input.inputMint,
      outputMint: input.outputMint,
      amount: input.amount.toString(),
      slippageBps: String(input.slippageBps)
    }).toString();

    const headers: Record<string, string> = { accept: "application/json" };
    if (this.config.apiKey) headers["x-api-key"] = this.config.apiKey;

    const response = await fetch(url, { headers, signal: AbortSignal.timeout(12_000) });
    if (!response.ok) {
      throw new Error(`Jupiter quote request failed: HTTP ${response.status}`);
    }

    const quote = await response.json() as JupiterQuote;
    if (
      quote.inputMint !== input.inputMint ||
      quote.outputMint !== input.outputMint ||
      quote.inAmount !== input.amount.toString() ||
      !quote.outAmount ||
      !Array.isArray(quote.routePlan)
    ) {
      throw new Error("Jupiter returned an invalid or mismatched quote.");
    }
    return quote;
  }
}
