export interface TokenAudit {
  mintAuthority?: string | null | undefined;
  freezeAuthority?: string | null | undefined;
  topHoldersPercentage?: number | undefined;
  devBalancePercentage?: number | undefined;
  devMigrations?: number | undefined;
  organicScore?: number | undefined;
  isSus?: boolean | undefined;
}

export interface TokenMarketStats {
  priceChange?: number | undefined;
  buyVolume?: number | undefined;
  sellVolume?: number | undefined;
  numBuys?: number | undefined;
  numSells?: number | undefined;
}

export interface ScannedToken {
  id: string;
  name?: string | undefined;
  symbol?: string | undefined;
  decimals?: number | undefined;
  icon?: string | undefined;
  isVerified?: boolean | undefined;
  holderCount?: number | undefined;
  liquidity?: number | undefined;
  mcap?: number | undefined;
  fdv?: number | undefined;
  usdPrice?: number | undefined;
  price?: number | undefined;
  audit?: TokenAudit | undefined;
  stats5m?: TokenMarketStats | undefined;
  stats1h?: TokenMarketStats | undefined;
  stats24h?: TokenMarketStats | undefined;
}

function asNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function parseToken(value: unknown): ScannedToken | null {
  if (!value || typeof value !== "object") return null;
  const item = value as Record<string, unknown>;
  if (typeof item.id !== "string" || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(item.id)) return null;
  const auditRaw = item.audit && typeof item.audit === "object" ? item.audit as Record<string, unknown> : {};
  const stats = (key: string): TokenMarketStats | undefined => {
    const raw = item[key];
    if (!raw || typeof raw !== "object") return undefined;
    const s = raw as Record<string, unknown>;
    return {
      priceChange: asNumber(s.priceChange),
      buyVolume: asNumber(s.buyVolume),
      sellVolume: asNumber(s.sellVolume),
      numBuys: asNumber(s.numBuys),
      numSells: asNumber(s.numSells)
    };
  };
  return {
    id: item.id,
    name: typeof item.name === "string" ? item.name : undefined,
    symbol: typeof item.symbol === "string" ? item.symbol : undefined,
    decimals: asNumber(item.decimals),
    icon: typeof item.icon === "string" ? item.icon : undefined,
    isVerified: typeof item.isVerified === "boolean" ? item.isVerified : undefined,
    holderCount: asNumber(item.holderCount),
    liquidity: asNumber(item.liquidity),
    mcap: asNumber(item.mcap),
    fdv: asNumber(item.fdv),
    usdPrice: asNumber(item.usdPrice) ?? asNumber(item.price),
    price: asNumber(item.price),
    audit: {
      mintAuthority: typeof auditRaw.mintAuthority === "string" ? auditRaw.mintAuthority : auditRaw.mintAuthority === null ? null : undefined,
      freezeAuthority: typeof auditRaw.freezeAuthority === "string" ? auditRaw.freezeAuthority : auditRaw.freezeAuthority === null ? null : undefined,
      topHoldersPercentage: asNumber(auditRaw.topHoldersPercentage),
      devBalancePercentage: asNumber(auditRaw.devBalancePercentage),
      devMigrations: asNumber(auditRaw.devMigrations),
      organicScore: asNumber(auditRaw.organicScore),
      isSus: typeof auditRaw.isSus === "boolean" ? auditRaw.isSus : undefined
    },
    stats5m: stats("stats5m"),
    stats1h: stats("stats1h"),
    stats24h: stats("stats24h")
  };
}

export class JupiterTokenScanner {
  private readonly baseUrl: URL;

  constructor(config: { baseUrl: string; apiKey?: string }) {
    this.baseUrl = new URL(config.baseUrl);
    if (this.baseUrl.protocol !== "https:" && this.baseUrl.hostname !== "localhost") {
      throw new Error("Token data API must use HTTPS outside localhost.");
    }
    this.apiKey = config.apiKey;
  }

  private readonly apiKey: string | undefined;

  async search(query: string): Promise<ScannedToken[]> {
    const url = new URL("/tokens/v2/search", this.baseUrl);
    url.searchParams.set("query", query);
    const headers: Record<string, string> = { accept: "application/json" };
    if (this.apiKey) headers["x-api-key"] = this.apiKey;
    const response = await fetch(url, { headers, signal: AbortSignal.timeout(12_000) });
    if (!response.ok) throw new Error(`Token search failed: HTTP ${response.status}`);
    const payload: unknown = await response.json();
    if (!Array.isArray(payload)) throw new Error("Token search returned an unexpected response.");
    return payload.map(parseToken).filter((token): token is ScannedToken => token !== null);
  }
}
