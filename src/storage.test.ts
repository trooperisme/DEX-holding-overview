import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { resolveWorkspacePaths } from "./runtime-paths";
import { createStorage } from "./storage";
import { RawHoldingRecord } from "./types";

function rawHolding(snapshotId: number, entityId: number): RawHoldingRecord {
  return {
    snapshotId,
    entityId,
    tokenKey: "8453:0xnoctest",
    tokenSymbol: "NOCK",
    tokenName: "Nock",
    tokenAddress: "0xnoctest",
    networkName: "Base",
    chainId: 8453,
    balance: "1",
    balanceRaw: "1",
    balanceUsd: 111,
    price: null,
    marketCap: null,
    liquidityUsd: null,
    volume24h: null,
    txns24h: null,
    tokenAgeHours: null,
    fetchedAt: new Date().toISOString(),
  };
}

test("legacy address blacklist follows one chain assignment and leaves ambiguous matches visible", async () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "dex-blacklist-test-"));
  const previousDatabaseUrl = process.env.DATABASE_URL;
  delete process.env.DATABASE_URL;
  const storage = createStorage(cwd);
  try {
    const address = "0xfaba6f8e4a5e8ab82f62fe7c39859fa577269be3";
    const legacy = `na:${address}`;
    const ethereum = `1:${address}`;
    const base = `8453:${address}`;
    await storage.replaceEntities([{
      entityName: "Test entity",
      sourceUrl: "https://app.cielo.finance/bundles/101/portfolio",
      resolvedLabel: "Test entity",
      linkType: "bundle",
      walletAddresses: [],
    }]);
    const [entity] = await storage.getEntities();
    await storage.upsertBlacklist({
      tokenKey: legacy, tokenSymbol: "ONDO", tokenName: "Ondo", networkName: "Unknown",
      chainId: null, tokenAddress: address, reason: null,
    });
    const first = await storage.createSnapshot(1, "Cielo");
    await storage.insertRawHoldingsForEntity(first, entity.id, [tokenHolding(first, entity.id)]);
    assert.deepEqual(await storage.getOverview(first), []);

    const second = await storage.createSnapshot(1, "Cielo");
    await storage.insertRawHoldingsForEntity(second, entity.id, [
      tokenHolding(second, entity.id),
      tokenHolding(second, entity.id, { tokenKey: base, chainId: 8453, networkName: "Base" }),
    ]);
    assert.deepEqual(new Set((await storage.getOverview(second)).map(r => r.tokenKey)), new Set([ethereum, base]));

    const [entry] = await storage.getBlacklist();
    await storage.restoreBlacklist(entry.id);
    assert.deepEqual((await storage.getOverview(first)).map(r => r.tokenKey), [ethereum]);
  } finally {
    await storage.close();
    if (previousDatabaseUrl == null) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previousDatabaseUrl;
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

function tokenHolding(snapshotId: number, entityId: number, input: Partial<RawHoldingRecord> = {}): RawHoldingRecord {
  return {
    snapshotId,
    entityId,
    tokenKey: "1:0xfaba6f8e4a5e8ab82f62fe7c39859fa577269be3",
    tokenSymbol: "ONDO",
    tokenName: "Ondo",
    tokenAddress: "0xfaba6f8e4a5e8ab82f62fe7c39859fa577269be3",
    networkName: "Ethereum",
    chainId: 1,
    balance: "1000",
    balanceRaw: "1000",
    balanceUsd: 160980.3054685639,
    price: null,
    marketCap: 1730000000,
    liquidityUsd: 100000,
    volume24h: 5000,
    txns24h: 25,
    tokenAgeHours: 1000,
    fetchedAt: new Date().toISOString(),
    ...input,
  };
}

test("token aggregations collapse duplicate database rows for the same logical entity", async () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "dex-storage-test-"));
  const previousDatabaseUrl = process.env.DATABASE_URL;
  delete process.env.DATABASE_URL;

  let storage = createStorage(cwd);
  await storage.close();

  const Database = require("better-sqlite3") as typeof import("better-sqlite3");
  const db = new Database(resolveWorkspacePaths(cwd).dbFile);
  const now = new Date().toISOString();
  const insertEntity = db.prepare(`
    INSERT INTO entities (entity_name, source_url, resolved_label, link_type, created_at, updated_at)
    VALUES (?, ?, ?, 'bundle', ?, ?)
  `);
  const firstId = Number(
    insertEntity.run("JoshuaDeuk", "https://app.cielo.finance/bundles/0xfirst?label=JoshuaDeuk", "JoshuaDeuk", now, now)
      .lastInsertRowid,
  );
  const duplicateId = Number(
    insertEntity.run("JoshuaDeuk", "https://app.cielo.finance/bundles/0xduplicate?label=JoshuaDeuk", "JoshuaDeuk", now, now)
      .lastInsertRowid,
  );
  db.close();

  storage = createStorage(cwd);
  try {
    const snapshot = await storage.createSnapshot(2, null);
    await storage.insertRawHoldingsForEntity(snapshot, firstId, [tokenHolding(snapshot, firstId)]);
    await storage.insertRawHoldingsForEntity(snapshot, duplicateId, [tokenHolding(snapshot, duplicateId)]);
    await storage.updateSnapshot({
      id: snapshot,
      status: "partial",
      totalRows: 2,
      entitiesCompleted: 2,
      entitiesFailed: 0,
      finishedAt: new Date().toISOString(),
    });

    const [overview] = await storage.getOverview(snapshot, 111, 1, 11111, null);
    assert.equal(overview?.tokenSymbol, "ONDO");
    assert.equal(overview?.smwIn, 1);
    assert.equal(overview?.holdingsUsd, 160980.31);

    const holders = await storage.getTokenHolders(snapshot, "1:0xfaba6f8e4a5e8ab82f62fe7c39859fa577269be3", 111);
    assert.equal(holders.length, 1);
    assert.equal(holders[0].entityName, "JoshuaDeuk");
    assert.equal(holders[0].balanceUsd, 160980.3054685639);

    const [history] = await storage.getTokenScoreHistory("1:0xfaba6f8e4a5e8ab82f62fe7c39859fa577269be3", 111);
    assert.equal(history?.smwIn, 1);
    assert.equal(history?.holdingsUsd, 160980.31);
    assert.equal(history?.tokenAmount, 1000);

    const nextSnapshot = await storage.createSnapshot(1, null);
    await storage.insertRawHoldingsForEntity(nextSnapshot, firstId, [
      tokenHolding(nextSnapshot, firstId, { balance: "1500", balanceUsd: 160980.3054685639 }),
    ]);
    const poolKey = "1:0xfaba6f8e4a5e8ab82f62fe7c39859fa577269be3";
    const pool = {
      poolId: "eth_test-pool",
      createdAt: "2026-01-01T00:00:00Z",
      observedAt: "2026-01-02T00:00:00Z",
    };
    const poolAge = {
      ...pool, source: "geckoterminal" as const,
      marketKey: "eth:0xfaba6f8e4a5e8ab82f62fe7c39859fa577269be3",
      currentPool: pool, oldestPoolChanged: false,
    };
    await storage.updateSnapshotTokenMarketData(nextSnapshot, poolKey, {
      marketCap: null,
      marketCapEvidence: {
        status: "missing", source: "none", observedAt: null, differencePct: null,
        coingecko: null, coinmarketcap: null, poolAge, poolLookupStatus: "found",
      },
      liquidityUsd: null,
      volume24h: null,
      txns24h: null,
      tokenAgeHours: 24,
    });
    await storage.updateSnapshot({
      id: nextSnapshot,
      status: "success",
      totalRows: 1,
      entitiesCompleted: 1,
      entitiesFailed: 0,
      finishedAt: new Date().toISOString(),
    });

    const historyPoints = await storage.getTokenScoreHistory("1:0xfaba6f8e4a5e8ab82f62fe7c39859fa577269be3", 111);
    assert.deepEqual(historyPoints.map((point) => point.tokenAmount), [1000, 1500]);
    assert.equal(historyPoints[0].holdingsUsd, historyPoints[1].holdingsUsd);
    const limitedHistory = await storage.getTokenScoreHistory("1:0xfaba6f8e4a5e8ab82f62fe7c39859fa577269be3", 111, [], 1);
    assert.deepEqual(limitedHistory.map((point) => point.tokenAmount), [1500]);
    const [latestOverview] = await storage.getOverview(nextSnapshot, 111, 1, 11111, null);
    assert.equal(latestOverview?.marketCap, 1730000000);
    assert.deepEqual(latestOverview?.marketCapEvidence?.poolAge, poolAge);

    const subsequentSnapshot = await storage.createSnapshot(1, null);
    await storage.insertRawHoldingsForEntity(subsequentSnapshot, firstId, [
      tokenHolding(subsequentSnapshot, firstId),
    ]);
    await storage.close();
    storage = createStorage(cwd);
    assert.deepEqual((await storage.getPriorPoolAgeEvidence(subsequentSnapshot)).get(poolKey), poolAge);
    assert.equal((await storage.getPriorPoolAgeEvidence(snapshot)).size, 0);


    const [enrichmentToken] = await storage.getSnapshotTokensForEnrichment(snapshot, 111, 1);
    assert.equal(enrichmentToken?.smwIn, 1);
    assert.equal(enrichmentToken?.holdingsUsd, 160980.31);
  } finally {
    await storage.close();
    if (previousDatabaseUrl == null) {
      delete process.env.DATABASE_URL;
    } else {
      process.env.DATABASE_URL = previousDatabaseUrl;
    }
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("score history agrees with overview when a token skips a successful snapshot", async () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "dex-score-history-test-"));
  const previousDatabaseUrl = process.env.DATABASE_URL;
  delete process.env.DATABASE_URL;
  const storage = createStorage(cwd);
  try {
    await storage.replaceEntities([{
      entityName: "holder",
      sourceUrl: "https://app.cielo.finance/bundles/holder/portfolio",
      resolvedLabel: "holder",
      linkType: "bundle",
      walletAddresses: ["0xholder"],
    }]);
    const [entity] = await storage.getEntities();
    const first = await storage.createSnapshot(1, null);
    await storage.insertRawHoldingsForEntity(first, entity.id, [tokenHolding(first, entity.id, { balance: "1000", balanceUsd: 20_000 })]);
    await storage.updateSnapshot({ id: first, status: "success", totalRows: 1, entitiesCompleted: 1, entitiesFailed: 0, finishedAt: "2026-11-14T00:00:00.000Z" });
    for (let day = 15; day <= 17; day += 1) {
      const middle = await storage.createSnapshot(1, null);
      await storage.insertRawHoldingsForEntity(middle, entity.id, [day === 17
        ? tokenHolding(middle, entity.id, { balance: "7540000", balanceUsd: 31_925 })
        : tokenHolding(middle, entity.id, { tokenKey: "other", tokenSymbol: "OTHER" })]);
      await storage.updateSnapshot({ id: middle, status: day === 17 ? "partial" : "success", totalRows: 1, entitiesCompleted: 1, entitiesFailed: 0, finishedAt: day === 17 ? "2026-11-19T00:00:00.000Z" : `2026-11-${day}T00:00:00.000Z` });
    }
    const latest = await storage.createSnapshot(1, null);
    await storage.insertRawHoldingsForEntity(latest, entity.id, [tokenHolding(latest, entity.id, { balance: "2000", balanceUsd: 40_000 })]);
    await storage.updateSnapshot({ id: latest, status: "success", totalRows: 1, entitiesCompleted: 1, entitiesFailed: 0, finishedAt: "2026-11-18T00:00:00.000Z" });

    const [overview] = await storage.getOverview(latest, 111, 1, 11111, null);
    const history = await storage.getTokenScoreHistory(overview.tokenKey, 111, [], 10);
    assert.equal(history.at(-1)?.snapshotId, latest);
    assert.equal(history.at(-1)?.score, overview.score);
    const earlierHistory = await storage.getTokenScoreHistory(overview.tokenKey, 111, [], 10, first);
    assert.deepEqual(earlierHistory.map((point) => point.snapshotId), [first]);
  } finally {
    await storage.close();
    if (previousDatabaseUrl == null) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previousDatabaseUrl;
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("insertRawHoldingsForEntity normalizes Solana token names before storage", async () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "dex-storage-test-"));
  const previousDatabaseUrl = process.env.DATABASE_URL;
  delete process.env.DATABASE_URL;

  const storage = createStorage(cwd);
  try {
    await storage.replaceEntities([
      {
        entityName: "solana-tester",
        sourceUrl: "https://app.cielo.finance/bundles/8eebNyWyrqBGbNwhwWM7yAoFxgUrgpg4UNGS4A33RQ6g",
        resolvedLabel: "solana-tester",
        linkType: "account",
        walletAddresses: ["8eebNyWyrqBGbNwhwWM7yAoFxgUrgpg4UNGS4A33RQ6g"],
      },
    ]);
    const [entity] = await storage.getEntities();
    const snapshot = await storage.createSnapshot(1, null);
    const tokenAddress = "9cRCn9rGT8V2imeM2BaKs13yhMEais3ruM3rPvTGpump";

    await storage.insertRawHoldingsForEntity(snapshot, entity.id, [
      tokenHolding(snapshot, entity.id, {
        tokenKey: `1151111081:${tokenAddress.toLowerCase()}`,
        tokenSymbol: "ANSEM",
        tokenName: `The Black Bull${tokenAddress}`,
        tokenAddress,
        networkName: "Solana",
        chainId: 1151111081,
      }),
    ]);

    const [overview] = await storage.getOverview(snapshot, 111, 1, 11111, null);
    assert.equal(overview?.tokenName, "The Black Bull");
  } finally {
    await storage.close();
    if (previousDatabaseUrl == null) {
      delete process.env.DATABASE_URL;
    } else {
      process.env.DATABASE_URL = previousDatabaseUrl;
    }
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("getSnapshotSummaries includes Solana and non-Solana row coverage", async () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "dex-storage-test-"));
  const previousDatabaseUrl = process.env.DATABASE_URL;
  delete process.env.DATABASE_URL;

  const storage = createStorage(cwd);
  try {
    await storage.replaceEntities([
      {
        entityName: "coverage-tester",
        sourceUrl: "https://app.cielo.finance/bundles/0xabc,So11111111111111111111111111111111111111112?label=coverage",
        resolvedLabel: "coverage-tester",
        linkType: "bundle",
        walletAddresses: ["0xabc", "So11111111111111111111111111111111111111112"],
      },
    ]);
    const [entity] = await storage.getEntities();
    const snapshot = await storage.createSnapshot(1, null);
    const solanaAddress = "9cRCn9rGT8V2imeM2BaKs13yhMEais3ruM3rPvTGpump";

    await storage.insertRawHoldingsForEntity(snapshot, entity.id, [
      tokenHolding(snapshot, entity.id),
      tokenHolding(snapshot, entity.id, {
        tokenKey: `1151111081:${solanaAddress.toLowerCase()}`,
        tokenSymbol: "ANSEM",
        tokenName: "The Black Bull",
        tokenAddress: solanaAddress,
        networkName: "Solana",
        chainId: 1151111081,
      }),
    ]);

    const [summary] = await storage.getSnapshotSummaries();
    assert.equal(summary.id, snapshot);
    assert.equal(summary.solanaRows, 1);
    assert.equal(summary.nonSolanaRows, 1);
  } finally {
    await storage.close();
    if (previousDatabaseUrl == null) {
      delete process.env.DATABASE_URL;
    } else {
      process.env.DATABASE_URL = previousDatabaseUrl;
    }
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("replaceEntities updates an existing named entity when its source link changes", async () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "dex-storage-test-"));
  const previousDatabaseUrl = process.env.DATABASE_URL;
  delete process.env.DATABASE_URL;

  const storage = createStorage(cwd);
  try {
    await storage.replaceEntities([
      {
        entityName: "0xUnihaxor",
        sourceUrl: "https://app.cielo.finance/bundles/0xold?label=0xunihaxor",
        resolvedLabel: "0xunihaxor",
        linkType: "bundle",
        walletAddresses: ["0xold"],
      },
    ]);
    await storage.replaceEntities([
      {
        entityName: "0xUnihaxor",
        sourceUrl: "https://app.cielo.finance/bundles/0xnew,So11111111111111111111111111111111111111112?label=0xunihaxor",
        resolvedLabel: "0xunihaxor",
        linkType: "bundle",
        walletAddresses: ["0xnew", "So11111111111111111111111111111111111111112"],
      },
    ]);

    const entities = await storage.getEntities();
    const matches = entities.filter((entity) => entity.entityName === "0xUnihaxor");
    assert.equal(matches.length, 1);
    assert.equal(matches[0].sourceUrl.includes("0xnew"), true);
    assert.deepEqual(
      matches[0].wallets.map((wallet) => wallet.walletAddress),
      ["0xnew", "So11111111111111111111111111111111111111112"],
    );
  } finally {
    await storage.close();
    if (previousDatabaseUrl == null) {
      delete process.env.DATABASE_URL;
    } else {
      process.env.DATABASE_URL = previousDatabaseUrl;
    }
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("replaceEntities normalizes stale duplicate entity wallet lists", async () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "dex-storage-test-"));
  const previousDatabaseUrl = process.env.DATABASE_URL;
  delete process.env.DATABASE_URL;

  const currentWallets = [
    "0x1289894a932ae5b4679b236f96eae4236f4ee9c4",
    "0x8774e69e6fab8fae50cc27a82a224dd9d84a427c",
    "0xa71835dd5179cccb89167a9b1016b5c9043b8f94",
    "0x2fb8a5b21aaa9b77e462e72bbf4980a6ac7df6c5",
    "0x73c8e23e3f2feffcfa7ffa96e44660ed16c92061",
    "7nzGxho8yxAm9qV2rabcCZ8GppC93TZhGNZ69x6UxZiS",
    "AVHjrEs5my3mf6tersAAbYwLXUJqKybsjyzSkdBdqxq4",
    "2GHgLubjWvLtuw6Zxq6KqmaWvPduokpWeukdb9yGTNEi",
    "ACi7K9E5LZFNzW2w134tb1eRmBA7Rp6cwyZCPCyk761t",
    "H5fStxz4scwWuXN4n7wo3GgpYud3t1Mz1fKMkcwaH9XW",
    "FhsHDuhHbhw2HTkz7eWKJn33HSgq4E4MYNBocrk3ya1W",
    "GFiW4FE7QCjW2zgKUyHTZU8hikhGjXR7sgg4oSDo5mPc",
    "2hRepUfb8NNCX43n3ffDEHtMKGt95qBVsEj8AKuMGU6M",
    "oJEyy4MkksJzjNbVCXSctRKC7fq4SCYQ9PJDBM4BYzm",
    "6Y3UN9AnivpDUN5DREHuUSYHPiaXmmNSpCU8aXdXiNAL",
  ];

  let storage = createStorage(cwd);
  await storage.close();

  const Database = require("better-sqlite3") as typeof import("better-sqlite3");
  const db = new Database(resolveWorkspacePaths(cwd).dbFile);
  const now = new Date().toISOString();
  const insertEntity = db.prepare(`
    INSERT INTO entities (entity_name, source_url, resolved_label, link_type, created_at, updated_at)
    VALUES (?, ?, ?, 'bundle', ?, ?)
  `);
  const insertWallet = db.prepare(`
    INSERT INTO entity_wallets (entity_id, wallet_address, wallet_index, created_at)
    VALUES (?, ?, ?, ?)
  `);
  const staleId = Number(insertEntity.run("0xUnihaxor", "https://app.cielo.finance/bundles/0xold?label=0xunihaxor", "0xunihaxor", now, now).lastInsertRowid);
  const oversizeId = Number(insertEntity.run("0xUnihaxor", "https://app.cielo.finance/bundles/0xoversize?label=0xunihaxor", "0xunihaxor", now, now).lastInsertRowid);
  for (let index = 0; index < 22; index += 1) {
    insertWallet.run(oversizeId, `stale-wallet-${index}`, index, now);
  }
  insertWallet.run(staleId, "0xold", 0, now);
  db.close();

  storage = createStorage(cwd);
  try {
    await storage.replaceEntities([
      {
        entityName: "0xUnihaxor",
        sourceUrl: `https://app.cielo.finance/bundles/${currentWallets.join(",")}?label=0xunihaxor`,
        resolvedLabel: "0xunihaxor",
        linkType: "bundle",
        walletAddresses: currentWallets,
      },
    ]);
    const entities = await storage.getEntities();
    const active = entities.find((entity) => entity.entityName === "0xUnihaxor");
    assert.ok(active);
    assert.deepEqual(active.wallets.map((wallet) => wallet.walletAddress), currentWallets);
  } finally {
    await storage.close();
  }

  const verifyDb = new Database(resolveWorkspacePaths(cwd).dbFile);
  try {
    const duplicateWalletCounts = verifyDb
      .prepare(
        `SELECT e.id, COUNT(w.wallet_address) as walletCount
         FROM entities e
         LEFT JOIN entity_wallets w ON w.entity_id = e.id
         WHERE lower(e.entity_name) = lower('0xUnihaxor')
         GROUP BY e.id
         ORDER BY e.id`,
      )
      .all() as Array<{ id: number; walletCount: number }>;
    assert.ok(duplicateWalletCounts.length >= 2);
    assert.deepEqual(
      duplicateWalletCounts.map((row) => Number(row.walletCount)),
      duplicateWalletCounts.map(() => currentWallets.length),
    );
  } finally {
    verifyDb.close();
    if (previousDatabaseUrl == null) {
      delete process.env.DATABASE_URL;
    } else {
      process.env.DATABASE_URL = previousDatabaseUrl;
    }
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});
