export type MarketCapStatus =
  | "cross-checked"
  | "single-source"
  | "conflict"
  | "missing"
  | "legacy";
export type PoolObservation = {
  poolId: string;
  createdAt: string;
  observedAt: string;
};
export type PoolAgeEvidence = PoolObservation & {
  source: "geckoterminal";
  marketKey: string;
  currentPool: PoolObservation | null;
  oldestPoolChanged: boolean;
};

export type MarketCapEvidence = {
  status: MarketCapStatus;
  source: "coingecko" | "coinmarketcap" | "geckoterminal" | "none";
  observedAt: string | null;
  coingecko: number | null;
  coinmarketcap: number | null;
  differencePct: number | null;
  note?: string;
  resolvedPlatform?: string;
  poolNetworkAmbiguous?: boolean;
  poolAge?: PoolAgeEvidence;
  poolNetwork?: string;
  poolLookupStatus?: "found" | "not-indexed" | "no-pool" | "request-failed" | "unresolved-network" | "unsupported-network" | "deferred" | "ambiguous";
  identityMatch?: "chain-contract" | "unique-contract" | "ambiguous";
};

export function legacyMarketCapEvidence(
  value: number | null,
): MarketCapEvidence {
  return {
    status: value != null && value > 0 ? "legacy" : "missing",
    source: "none",
    observedAt: null,
    coingecko: null,
    coinmarketcap: null,
    differencePct: null,
  };
}
