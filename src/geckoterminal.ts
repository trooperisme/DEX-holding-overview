import { canonicalAddress } from "./market-cap";
import type { PoolObservation } from "./market-cap-types";
export type GeckoTerminalMarketData = {
  marketCap: number | null;
  liquidityUsd: number | null;
  volume24h: number | null;
  txns24h: number | null;
  tokenAgeHours: number | null;
  agePool?: PoolObservation;
  indexed?: boolean;
};

type JsonRecord = Record<string, unknown>;

const GECKO_TERMINAL_BASE_URL = "https://api.geckoterminal.com/api/v2";
const GECKO_TERMINAL_BATCH_LIMIT = 30;
const GECKO_TERMINAL_REQUEST_INTERVAL_MS = 6_100;
const GECKO_TERMINAL_MAX_ATTEMPTS = 3;
let nextRequestAt = 0;

function chunk<T>(items: T[], size: number): T[][] {
  const output: T[][] = [];
  for (let index = 0; index < items.length; index += size)
    output.push(items.slice(index, index + size));
  return output;
}

function asRecord(value: unknown): JsonRecord | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as JsonRecord)
    : null;
}

function asNumber(value: unknown): number | null {
  if (value == null || value === "") return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function nestedNumber(value: unknown, key: string): number | null {
  return asNumber(asRecord(value)?.[key]);
}

function normalizeAddress(value: string): string {
  return canonicalAddress(value);
}

export function toGeckoTerminalNetworkId(
  chainId: number | null,
  networkName: string,
): string | null {
  if (chainId != null && CHAIN_ID_MAP[chainId]) return CHAIN_ID_MAP[chainId];
  return NETWORK_NAME_MAP[networkName.trim().toLowerCase()] || null;
}

function emptyMarketData(): GeckoTerminalMarketData {
  return {
    marketCap: null,
    liquidityUsd: null,
    volume24h: null,
    txns24h: null,
    tokenAgeHours: null,
  };
}

function getH24Transactions(poolAttributes: JsonRecord): number | null {
  const h24 = asRecord(asRecord(poolAttributes.transactions)?.h24);
  if (!h24) return null;
  const buys = asNumber(h24.buys) ?? 0;
  const sells = asNumber(h24.sells) ?? 0;
  return buys + sells;
}

export function marketDataFromToken(
  token: JsonRecord,
  includedById: Map<string, JsonRecord>,
  now = Date.now(),
): GeckoTerminalMarketData {
  const attributes = asRecord(token.attributes) || {};
  const relationship = asRecord(asRecord(token.relationships)?.top_pools);
  const poolReferences = Array.isArray(relationship?.data)
    ? relationship.data
    : [];
  const pools = poolReferences.flatMap((reference) => {
    const poolId = asRecord(reference)?.id;
    if (typeof poolId !== "string") return [];
    const pool = includedById.get(poolId);
    return pool ? [{ poolId, attributes: asRecord(pool.attributes) || {} }] : [];
  });
  const bestPool = [...pools].sort((left, right) =>
    (asNumber(right.attributes.reserve_in_usd) ?? 0) -
    (asNumber(left.attributes.reserve_in_usd) ?? 0),
  )[0];
  const oldest = pools.flatMap(({ poolId, attributes }) => {
    const createdAt = attributes.pool_created_at;
    const timestamp = typeof createdAt === "string" ? Date.parse(createdAt) : NaN;
    return Number.isFinite(timestamp) && timestamp <= now ? [{ poolId, timestamp }] : [];
  }).sort((a, b) => a.timestamp - b.timestamp || a.poolId.localeCompare(b.poolId))[0];
  const poolAttributes = asRecord(bestPool?.attributes) || {};

  return {
    // GeckoTerminal's market_cap_usd is intentionally used as-is. FDV is not a substitute.
    marketCap: asNumber(attributes.market_cap_usd),
    liquidityUsd: asNumber(poolAttributes.reserve_in_usd),
    volume24h: nestedNumber(poolAttributes.volume_usd, "h24"),
    txns24h: getH24Transactions(poolAttributes),
    // This is the oldest returned pool, not a token launch timestamp.
    tokenAgeHours: oldest ? (now - oldest.timestamp) / 3_600_000 : null,
    agePool: oldest ? {
      poolId: oldest.poolId,
      createdAt: new Date(oldest.timestamp).toISOString(),
      observedAt: new Date(now).toISOString(),
    } : undefined,
    indexed: true,
  };
}

function wait(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

async function waitForRequestSlot(): Promise<void> {
  const now = Date.now();
  const scheduledAt = Math.max(now, nextRequestAt);
  nextRequestAt = scheduledAt + GECKO_TERMINAL_REQUEST_INTERVAL_MS;
  if (scheduledAt > now) await wait(scheduledAt - now);
}

async function fetchBatch(
  networkId: string,
  addresses: string[],
): Promise<unknown> {
  const path = `/networks/${encodeURIComponent(networkId)}/tokens/multi/${addresses.map(encodeURIComponent).join(",")}`;
  const url = new URL(`${GECKO_TERMINAL_BASE_URL}${path}`);
  url.searchParams.set("include", "top_pools");
  return fetchGeckoJson(url);
}

async function fetchGeckoJson(url: URL, attempts = GECKO_TERMINAL_MAX_ATTEMPTS): Promise<unknown> {
  let lastError: unknown = new Error("GeckoTerminal request failed");

  for (let attempt = 0; attempt < attempts; attempt += 1) {
    await waitForRequestSlot();
    let response: Response;
    try {
      response = await fetch(url, {
        headers: { accept: "application/json;version=20230203" },
        signal: AbortSignal.timeout(15_000),
      });
    } catch (error) {
      lastError = error;
      if (attempt < attempts - 1)
        await wait(2_000 * 2 ** attempt);
      continue;
    }

    if (!response.ok) {
      lastError = new Error(
        `GeckoTerminal request failed with ${response.status}`,
      );
      if (![429, 500, 502, 503, 504].includes(response.status)) break;
      const retryAfter = asNumber(response.headers.get("retry-after"));
      const delay =
        retryAfter != null && retryAfter > 0
          ? Math.min(30_000, retryAfter * 1_000)
          : 6_000 * 2 ** attempt;
      if (attempt < attempts - 1) await wait(delay);
      continue;
    }

    return response.json() as Promise<unknown>;
  }
  throw lastError;
}

export async function fetchGeckoTerminalMarketData(
  tokens: Array<{
    tokenAddress: string;
    chainId: number | null;
    networkName: string;
    geckoNetworkId?: string;
  }>,
  onBatchError?: (networkId: string, count: number, reason: string) => void,
): Promise<Map<string, GeckoTerminalMarketData>> {
  const grouped = new Map<string, Set<string>>();
  for (const token of tokens) {
    const networkId = token.geckoNetworkId || toGeckoTerminalNetworkId(
      token.chainId,
      token.networkName,
    );
    if (!networkId || !token.tokenAddress.trim()) continue;
    if (!grouped.has(networkId)) grouped.set(networkId, new Set());
    grouped.get(networkId)!.add(normalizeAddress(token.tokenAddress.trim()));
  }

  const results = new Map<string, GeckoTerminalMarketData>();
  for (const [networkId, addressSet] of grouped) {
    const addresses = [...addressSet];
    for (const addressBatch of chunk(addresses, GECKO_TERMINAL_BATCH_LIMIT)) {
      let payload: JsonRecord | null;
      try {
        payload = asRecord(await fetchBatch(networkId, addressBatch));
        if (!Array.isArray(payload?.data)) throw new Error("Invalid GeckoTerminal response");
      } catch (error) {
        onBatchError?.(networkId, addressBatch.length, error instanceof Error ? error.message : "Request failed");
        // One failed or unsupported batch must not discard data from other networks.
        continue;
      }
      const data = Array.isArray(payload?.data) ? payload.data : [];
      const included = Array.isArray(payload?.included) ? payload.included : [];
      const includedById = new Map<string, JsonRecord>();
      for (const item of included) {
        const record = asRecord(item);
        if (typeof record?.id === "string") includedById.set(record.id, record);
      }

      // Mark every address in a successful batch as resolved, even if Gecko has
      // no token/pool attributes. A missing Map entry then means request failure.
      for (const address of addressBatch)
        results.set(`${networkId}:${address}`, emptyMarketData());

      const addressSetForBatch = new Set(addressBatch);
      for (const item of data) {
        const token = asRecord(item);
        const attributes = asRecord(token?.attributes);
        const address =
          typeof attributes?.address === "string"
            ? normalizeAddress(attributes.address)
            : "";
        if (!token || !addressSetForBatch.has(address)) continue;
        results.set(
          `${networkId}:${address}`,
          marketDataFromToken(token, includedById),
        );
      }
    }
  }
  return results;
}

export async function fetchGeckoTerminalPlatforms(
  platforms: Set<string>,
  onError?: (reason: string) => void,
): Promise<Map<string, string>> {
  const matches = new Map<string, Set<string>>();
  try {
    // The catalog is paged. Use the provider's endpoint and a bounded page count.
    for (let page = 1; page <= 5; page++) {
      const url = new URL(`${GECKO_TERMINAL_BASE_URL}/networks`);
      url.searchParams.set("page", String(page));
      const payload = asRecord(await fetchGeckoJson(url, 1));
      if (!Array.isArray(payload?.data)) throw new Error("Invalid GeckoTerminal network catalog");
      for (const row of payload.data) {
        const network = asRecord(row);
        const platform = asRecord(network?.attributes)?.coingecko_asset_platform_id;
        if (typeof platform !== "string" || !platforms.has(platform) ||
          typeof network?.id !== "string" || !/^[a-z0-9_-]+$/.test(network.id)) continue;
        if (!matches.has(platform)) matches.set(platform, new Set());
        matches.get(platform)!.add(network.id);
      }
      if (!asRecord(payload.links)?.next) {
        return new Map([...matches].flatMap(([platform, networks]) =>
          networks.size === 1 ? [[platform, [...networks][0]]] : [],
        ));
      }
    }
    throw new Error("GeckoTerminal network catalog exceeded the page budget");
  } catch (error) {
    onError?.(error instanceof Error ? error.message : "Request failed");
    return new Map();
  }
}

// A search hit may suggest a network only when the pool explicitly references
// the exact contract. An address appearing on multiple networks stays unresolved.
export async function findGeckoTerminalNetwork(tokenAddress: string): Promise<
  { status: "found"; network: string } | { status: "not-indexed" | "ambiguous" | "request-failed" }
> {
  const url = new URL(`${GECKO_TERMINAL_BASE_URL}/search/pools`);
  url.searchParams.set("query", tokenAddress);
  try {
    const payload = asRecord(await fetchGeckoJson(url, 1));
    if (!Array.isArray(payload?.data)) return { status: "request-failed" };
    const suffix = `_${normalizeAddress(tokenAddress)}`;
    const networks = new Set<string>();
    for (const row of payload.data) {
      const relationships = asRecord(asRecord(row)?.relationships);
      for (const side of ["base_token", "quote_token"]) {
        const token = asRecord(asRecord(relationships?.[side])?.data);
        if (typeof token?.id !== "string" || token.type !== "token") continue;
        const network = token.id.slice(0, -suffix.length);
        if (/^[a-z0-9_-]+$/.test(network) && token.id.endsWith(suffix))
          networks.add(network);
      }
    }
    if (!networks.size) return { status: "not-indexed" };
    if (networks.size > 1) return { status: "ambiguous" };
    return { status: "found", network: [...networks][0] };
  } catch {
    return { status: "request-failed" };
  }
}

const CHAIN_ID_MAP: Record<number, string> = {
  1: "eth",
  10: "optimism",
  56: "bsc",
  100: "xdai",
  130: "unichain",
  137: "polygon_pos",
  146: "sonic",
  324: "zksync",
  8453: "base",
  42161: "arbitrum",
  43114: "avax",
  59144: "linea",
  81457: "blast",
  34443: "mode",
  999: "hyperevm",
  99901: "elysium",
  1151111081: "solana",
};

const NETWORK_NAME_MAP: Record<string, string> = {
  arbitrum: "arbitrum",
  avalanche: "avax",
  base: "base",
  bnb: "bsc",
  "bnb chain": "bsc",
  ethereum: "eth",
  gnosis: "xdai",
  hyperevm: "hyperevm",
  "hyper evm": "hyperevm",
  "hyperliquid evm": "hyperevm",
  elysium: "elysium",
  "elysium-kinetiq": "elysium",
  "arbitrum-one": "arbitrum",
  "optimistic-ethereum": "optimism",
  "binance-smart-chain": "bsc",
  "polygon-pos": "polygon_pos",
  xdai: "xdai",
  linea: "linea",
  mode: "mode",
  optimism: "optimism",
  polygon: "polygon_pos",
  robinhood: "robinhood",
  solana: "solana",
  sonic: "sonic",
  unichain: "unichain",
  zksync: "zksync",
};
