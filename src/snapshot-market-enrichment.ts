import {
  fetchGeckoTerminalMarketData,
  fetchGeckoTerminalPlatforms,
  findGeckoTerminalNetwork,
  toGeckoTerminalNetworkId,
  type GeckoTerminalMarketData,
} from "./geckoterminal";
import {
  canonicalAddress,
  coinGeckoPlatform,
  fetchSnapshotMarketCaps,
  marketCapTokenKey,
  selectMarketCap,
  type MarketCapQuote,
} from "./market-cap";
import type { MarketCapEvidence, PoolAgeEvidence } from "./market-cap-types";
import { throwIfAborted } from "./refresh-support";
import type { SnapshotTokenForEnrichment, StorageAdapter } from "./storage-types";

type ContractToken = SnapshotTokenForEnrichment & { tokenAddress: string };
type LookupStatus = NonNullable<MarketCapEvidence["poolLookupStatus"]>;

const DISCOVERY_BUDGET_MS = 180_000;

function marketKey(network: string, address: string): string {
  return `${network}:${canonicalAddress(address.trim())}`;
}

export function resolvePoolNetwork(
  token: ContractToken,
  evidence: MarketCapEvidence | undefined,
  prior: PoolAgeEvidence | undefined,
): string | null {
  const known = toGeckoTerminalNetworkId(token.chainId, token.networkName);
  if (known) return known;
  const canInfer = token.chainId == null && ["", "unknown"].includes(token.networkName.trim().toLowerCase());
  if (!canInfer || evidence?.identityMatch === "ambiguous" || evidence?.poolNetworkAmbiguous) return null;
  if (evidence?.resolvedPlatform)
    return toGeckoTerminalNetworkId(null, evidence.resolvedPlatform);
  const previousNetwork = prior?.marketKey.split(":")[0];
  return previousNetwork && prior?.marketKey === marketKey(previousNetwork, token.tokenAddress)
    ? previousNetwork
    : null;
}

export function combineMarketEvidence(options: {
  key: string | null;
  external?: MarketCapQuote;
  market?: GeckoTerminalMarketData;
  prior?: PoolAgeEvidence;
  lookupStatus: LookupStatus;
  now: number;
}) {
  const { key, external, market, prior, lookupStatus, now } = options;
  const current = market?.agePool ?? null;
  const previous = key && prior?.marketKey === key ? prior : undefined;
  const anchor = current && (!previous || Date.parse(current.createdAt) < Date.parse(previous.createdAt))
    ? current
    : previous;
  const poolAge: PoolAgeEvidence | undefined = key && anchor ? {
    poolId: anchor.poolId,
    createdAt: anchor.createdAt,
    observedAt: anchor.observedAt,
    marketKey: key,
    source: "geckoterminal",
    currentPool: current,
    oldestPoolChanged: Boolean(current && previous && current.poolId !== (previous.currentPool || previous).poolId),
  } : undefined;
  const quote = external && (external.marketCap != null || external.marketCapEvidence.status === "conflict")
    ? external
    : selectMarketCap(null, null, new Date(now).toISOString(), market?.marketCap);
  return {
    marketCap: quote.marketCap,
    marketCapEvidence: {
      ...quote.marketCapEvidence,
      resolvedPlatform: external?.marketCapEvidence.resolvedPlatform,
      ...(poolAge ? { poolAge } : {}),
      ...(market?.indexed && key ? { poolNetwork: key.split(":")[0] } : {}),
      poolLookupStatus: lookupStatus,
    },
    tokenAgeHours: poolAge ? (now - Date.parse(poolAge.createdAt)) / 3_600_000 : null,
    liquidityUsd: market?.liquidityUsd ?? null,
    volume24h: market?.volume24h ?? null,
    txns24h: market?.txns24h ?? null,
  };
}

export async function enrichSnapshotMarketData(options: {
  storage: StorageAdapter;
  snapshotId: number;
  totalEntities: number;
  signal?: AbortSignal;
  onWarning?: (message: string) => void;
}) {
  const { storage, snapshotId, signal, onWarning } = options;
  const allTokens = await storage.getSnapshotTokensForEnrichment(snapshotId, 111, 1);
  const tokens = allTokens.filter((token): token is ContractToken => Boolean(token.tokenAddress))
    .slice(0, options.totalEntities <= 1 ? 25 : undefined);
  const [quotes, prior] = await Promise.all([
    fetchSnapshotMarketCaps(tokens, {
      onLookupError: (source, endpoint, reason) => onWarning?.(`${source} ${endpoint}: ${reason}`),
    }),
    storage.getPriorPoolAgeEvidence(snapshotId),
  ]);
  throwIfAborted(signal);

  const pendingPlatforms = new Set<string>();
  const routes = tokens.map((token): {
    token: ContractToken; external?: MarketCapQuote; history?: PoolAgeEvidence;
    network: string | null; platform: string | undefined; status: LookupStatus;
  } => {
    const external = quotes.get(marketCapTokenKey(token));
    const history = prior.get(token.tokenKey);
    const network = resolvePoolNetwork(token, external?.marketCapEvidence, history);
    const status: LookupStatus = external?.marketCapEvidence.identityMatch === "ambiguous" || external?.marketCapEvidence.poolNetworkAmbiguous
      ? "ambiguous" : "unresolved-network";
    const platform = coinGeckoPlatform(token) || (status !== "ambiguous" ? external?.marketCapEvidence.resolvedPlatform : undefined);
    if (!network && platform) pendingPlatforms.add(platform);
    return { token, external, history, network, platform, status };
  });

  if (pendingPlatforms.size) {
    let catalogFailed = false;
    const catalog = await fetchGeckoTerminalPlatforms(pendingPlatforms, (reason) => {
      catalogFailed = true;
      onWarning?.(`GeckoTerminal network catalog: ${reason}`);
    });
    for (const route of routes) {
      if (route.network || !route.platform) continue;
      route.network = catalog.get(route.platform) ?? null;
      if (!route.network) route.status = catalogFailed ? "request-failed" : "unsupported-network";
    }
  }

  // Indexed contracts are always batched. Rotate the optional per-contract search
  // window so long-tail discovery cannot monopolize the scheduled scan.
  const unresolved = routes.filter(({ token, platform, network, status }) =>
    !network && status === "unresolved-network" && !platform &&
    token.chainId == null && ["", "unknown"].includes(token.networkName.trim().toLowerCase()) &&
    /^(0x[0-9a-f]{40}|[1-9A-HJ-NP-Za-km-z]{32,44})$/i.test(token.tokenAddress)
  );
  // A stable candidate list is visited from every starting slot over time.
  let stride = Math.min(unresolved.length || 1, 23);
  const gcd = (a: number, b: number): number => b === 0 ? a : gcd(b, a % b);
  while (stride > 1 && gcd(unresolved.length, stride) !== 1) stride--;
  const start = unresolved.length ? (snapshotId * stride) % unresolved.length : 0;
  const deadline = Date.now() + DISCOVERY_BUDGET_MS;
  const discovered = new Map<string, Awaited<ReturnType<typeof findGeckoTerminalNetwork>>>();
  for (const route of [...unresolved.slice(start), ...unresolved.slice(0, start)]) {
    throwIfAborted(signal);
    const address = canonicalAddress(route.token.tokenAddress.trim());
    let result = discovered.get(address);
    if (!result && Date.now() < deadline) {
      result = await findGeckoTerminalNetwork(address);
      discovered.set(address, result);
    }
    if (result?.status === "found") route.network = result.network;
    else route.status = result?.status ?? "deferred";
  }

  const marketData = await fetchGeckoTerminalMarketData(
    routes.flatMap(({ token, network }) => network ? [{ ...token, geckoNetworkId: network }] : []),
    (network, count, reason) => onWarning?.(`GeckoTerminal ${network}, ${count} contracts: ${reason}`),
  );

  let enriched = 0;
  let marketCapsFound = 0;
  let poolAgesFound = 0;
  const statuses: Partial<Record<LookupStatus, number>> = {};
  for (const { token, external, history, network, status } of routes) {
    throwIfAborted(signal);
    const key = network ? marketKey(network, token.tokenAddress) : null;
    const market = key ? marketData.get(key) : undefined;
    const lookupStatus = !key ? status : !market ? "request-failed" :
      !market.indexed ? "not-indexed" : !market.agePool ? "no-pool" : "found";
    const data = combineMarketEvidence({ key, external, market, prior: history, lookupStatus, now: Date.now() });
    await storage.updateSnapshotTokenMarketData(snapshotId, token.tokenKey, data);
    statuses[lookupStatus] = (statuses[lookupStatus] || 0) + 1;
    if (market?.indexed || data.marketCap != null || data.tokenAgeHours != null) enriched++;
    if (data.marketCap != null) marketCapsFound++;
    if (data.tokenAgeHours != null) poolAgesFound++;
  }
  return {
    attempted: tokens.length,
    enriched,
    failed: tokens.length - enriched,
    marketCapsFound,
    poolAgesFound,
    noContract: allTokens.length - allTokens.filter((token) => token.tokenAddress).length,
    statuses,
  };
}
