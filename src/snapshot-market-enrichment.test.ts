import assert from "node:assert/strict";
import test from "node:test";
import { marketDataFromToken } from "./geckoterminal";
import { fetchSnapshotMarketCaps, marketCapTokenKey } from "./market-cap";
import { combineMarketEvidence, enrichSnapshotMarketData, resolvePoolNetwork } from "./snapshot-market-enrichment";
import type { SnapshotTokenForEnrichment, StorageAdapter } from "./storage-types";

const address = "0x063f7cc5339f92a5fd7baf3d22233044fda1f327";
const token = {
  tokenAddress: address, tokenKey: `na:${address}`, chainId: null, networkName: "Unknown",
  tokenSymbol: "MONTRA", tokenName: "Montra", holdingsUsd: 828359.84, smwIn: 4,
};
const now = Date.parse("2026-11-30T02:00:00Z");

test("bulk market-cap resolution carries Elysium identity through provider aliases", async () => {
  const listing = { id: 42931, slug: "montra", platform: { slug: "kinetiq", token_address: address } };
  const quotes = await fetchSnapshotMarketCaps([token], {
    coingeckoKey: "fixture", coinmarketcapKey: "fixture", now: () => now,
    fetcher: async (input) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("/coins/list"))
        return Response.json([{ id: "montra", platforms: { "elysium-kinetiq": address } }]);
      if (url.pathname.endsWith("/map")) return Response.json({ data: [listing] });
      if (url.pathname.endsWith("/info")) return Response.json({ data: { 42931: listing } });
      if (url.pathname.endsWith("/markets"))
        return Response.json([{ id: "montra", market_cap: 21519678, last_updated: new Date(now).toISOString() }]);
      if (url.pathname.endsWith("/latest"))
        return Response.json({ data: { 42931: { id: 42931, quote: { USD: { market_cap: 0, last_updated: new Date(now).toISOString() } } } } });
      throw new Error(`Unexpected fixture request: ${url.pathname}`);
    },
  });
  const quote = quotes.get(marketCapTokenKey(token))!;
  assert.equal(quote.marketCap, 21519678);
  assert.equal(quote.marketCapEvidence.status, "single-source");
  assert.equal(resolvePoolNetwork(token, quote.marketCapEvidence, undefined), "elysium");
  assert.equal(resolvePoolNetwork({ ...token, chainId: 999 }, quote.marketCapEvidence, undefined), "hyperevm");
  assert.equal(resolvePoolNetwork(token, { ...quote.marketCapEvidence, identityMatch: "ambiguous" }, undefined), null);
});

test("a different set of top pools cannot make a known contract younger", () => {
  const marketKey = `elysium:${address}`;
  const data = (id: string, date: string, at: number) => marketDataFromToken(
    { attributes: { market_cap_usd: null, fdv_usd: 2_800_000 }, relationships: { top_pools: { data: [{ id }] } } },
    new Map([[id, { attributes: { pool_created_at: date, reserve_in_usd: 100_000 } }]]),
    at,
  );
  const first = combineMarketEvidence({
    key: marketKey, market: data("old", "2026-11-10T00:00:00Z", now),
    lookupStatus: "found", now,
  });
  const tomorrow = now + 86_400_000;
  const next = combineMarketEvidence({
    key: marketKey, market: data("new", "2026-11-30T00:00:00Z", tomorrow),
    prior: first.marketCapEvidence.poolAge, lookupStatus: "found", now: tomorrow,
  });
  assert.equal(next.tokenAgeHours, first.tokenAgeHours! + 24);
  assert.equal(next.marketCap, null);
  assert.equal(next.marketCapEvidence.poolAge?.poolId, "old");
  assert.equal(next.marketCapEvidence.poolAge?.currentPool?.poolId, "new");
  assert.equal(next.marketCapEvidence.poolAge?.oldestPoolChanged, true);
  const outage = combineMarketEvidence({
    key: marketKey, prior: next.marketCapEvidence.poolAge, lookupStatus: "request-failed", now: tomorrow,
  });
  assert.equal(outage.tokenAgeHours, next.tokenAgeHours);
  assert.equal(outage.liquidityUsd, null);
  assert.equal(combineMarketEvidence({
    key: `base:${address}`, prior: next.marketCapEvidence.poolAge, lookupStatus: "not-indexed", now: tomorrow,
  }).tokenAgeHours, null);
});

test("refresh batches all eligible contracts, including those beyond the top 20", async (t) => {
  const tokens = Array.from({ length: 30 }, (_, i) => {
    const tokenAddress = `0x${i.toString(16).padStart(40, "0")}`;
    return { ...token, tokenAddress, tokenKey: `8453:${tokenAddress}`, chainId: 8453, networkName: "Base" };
  });
  const writes = new Map<string, Parameters<StorageAdapter["updateSnapshotTokenMarketData"]>[2]>();
  const storage = {
    getSnapshotTokensForEnrichment: (): SnapshotTokenForEnrichment[] => tokens,
    getPriorPoolAgeEvidence: () => new Map(),
    updateSnapshotTokenMarketData: (_: number, key: string, data: Parameters<StorageAdapter["updateSnapshotTokenMarketData"]>[2]) => { writes.set(key, data); },
  } as unknown as StorageAdapter;
  const keys = ["COINGECKO_API_KEY", "COINMARKETCAP_API_KEY"] as const;
  const env = keys.map((key) => process.env[key]);
  keys.forEach((key) => delete process.env[key]);
  t.after(() => keys.forEach((key, i) => {
    if (env[i] == null) delete process.env[key];
    else process.env[key] = env[i];
  }));
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    assert.match(url.pathname, /^\/api\/v2\/networks\/base\/tokens\/multi\//);
    const addresses = url.pathname.split("/").at(-1)!.split(",");
    assert.deepEqual(addresses, tokens.map(({ tokenAddress }) => tokenAddress));
    return Response.json({ data: addresses.map((address) => ({
      id: `base_${address}`, attributes: { address, market_cap_usd: "1000000" },
    })) });
  });
  const result = await enrichSnapshotMarketData({ storage, snapshotId: 171, totalEntities: 83 });
  assert.equal(result.attempted, 30);
  assert.equal(writes.size, 30);
  assert.equal(writes.get(tokens[29].tokenKey)?.marketCap, 1_000_000);
  assert.equal(writes.get(tokens[29].tokenKey)?.marketCapEvidence?.poolLookupStatus, "no-pool");
});
