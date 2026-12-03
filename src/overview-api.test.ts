import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createStorage } from "./storage";
import { RawHoldingRecord } from "./types";

function tokenHolding(snapshotId: number, entityId: number): RawHoldingRecord {
  return {
    snapshotId,
    entityId,
    tokenKey: "8453:0xfav",
    tokenSymbol: "FAV",
    tokenName: "Favorite Token",
    tokenAddress: "0xfav",
    networkName: "Base",
    chainId: 8453,
    balance: "1000",
    balanceRaw: "1000",
    balanceUsd: 1000,
    price: null,
    marketCap: 5_000_000,
    liquidityUsd: 100000,
    volume24h: 5000,
    txns24h: 25,
    tokenAgeHours: 24 * 40,
    fetchedAt: new Date().toISOString(),
  };
}

function request(
  server: http.Server,
  requestPath: string,
  options: { method?: string; headers?: Record<string, string>; body?: string } = {},
): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
  const address = server.address();
  assert(address && typeof address !== "string");

  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: "127.0.0.1",
        port: address.port,
        path: requestPath,
        method: options.method || "GET",
        headers: options.headers,
      },
      (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => {
          body += chunk;
        });
        res.on("end", () => resolve({ status: res.statusCode || 0, headers: res.headers, body }));
      },
    );
    req.on("error", reject);
    if (options.body) req.write(options.body);
    req.end();
  });
}

function closeServer(server: http.Server): Promise<void> {
  return new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
}

function getSessionCookie(header: string | string[] | undefined): string {
  const cookies = Array.isArray(header) ? header : header ? [header] : [];
  const sessionCookie = cookies.find((cookie) => cookie.startsWith("dex_dashboard_session="));
  assert(sessionCookie);
  return sessionCookie.split(";")[0];
}

test("overview and score history preserve scoring across token identities", async () => {
  const originalCwd = process.cwd();
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "dex-overview-api-test-"));
  const previousDatabaseUrl = process.env.DATABASE_URL;
  delete process.env.DATABASE_URL;
  process.chdir(cwd);

  try {
    const storage = createStorage(cwd);
    await storage.replaceEntities([
      {
        entityName: "Crypto Andrew",
        sourceUrl: "https://app.cielo.finance/bundles/101/portfolio",
        resolvedLabel: "andrew",
        linkType: "bundle",
        walletAddresses: ["0xandrew"],
      },
    ]);
    const [entity] = await storage.getEntities();
    const snapshotId = await storage.createSnapshot(1, null);
    await storage.insertRawHoldingsForEntity(snapshotId, entity.id, [tokenHolding(snapshotId, entity.id)]);
    await storage.updateSnapshot({
      id: snapshotId,
      status: "success",
      entitiesCompleted: 1,
      entitiesFailed: 0,
      totalRows: 1,
      finishedAt: new Date().toISOString(),
    });
    const aeroAddress = "0x940181a94a35a4569e4529a3cdfb74e38fd98631";
    const aeroBase = `8453:${aeroAddress}`;
    const aeroLegacy = `na:${aeroAddress}`;
    const aeroSnapshots: number[] = [];
    const ambiguousAddress = "0x2222222222222222222222222222222222222222";
    const ambiguousChains = [1, null, 8453];
    const namedNetworkAddress = "0x3333333333333333333333333333333333333333";
    const solanaAddress = "Abcdefghijkmnpqrstuvwxyz123456789ABC";
    const solanaChains = [1151111081, null, 1151111081];
    for (const [tokenKey, chainId, networkName, balanceUsd] of [
      [aeroBase, 8453, "Base", 1000],
      [aeroLegacy, null, "Unknown", 2000],
      [aeroBase, 8453, "Base", 3000],
    ] as const) {
      const id = await storage.createSnapshot(1, null);
      aeroSnapshots.push(id);
      const fixtureIndex = aeroSnapshots.length - 1;
      const ambiguousChain = ambiguousChains[fixtureIndex];
      const solanaChain = solanaChains[fixtureIndex];
      const ambiguousHolding = {
        ...tokenHolding(id, entity.id),
        tokenKey: `${ambiguousChain ?? "na"}:${ambiguousAddress}`,
        chainId: ambiguousChain,
        tokenAddress: ambiguousAddress,
      };
      const solanaHolding = {
        ...tokenHolding(id, entity.id),
        tokenKey: `${solanaChain ?? "na"}:${solanaAddress.toLowerCase()}`,
        chainId: solanaChain,
        tokenAddress: solanaAddress,
        networkName: solanaChain ? "Solana" : "Unknown",
      };
      const namedNetworkHolding = {
        ...tokenHolding(id, entity.id),
        tokenKey: `${chainId ?? "na"}:${namedNetworkAddress}`,
        chainId,
        tokenAddress: namedNetworkAddress,
        networkName: chainId ? "Base" : "Robinhood",
      };
      await storage.insertRawHoldingsForEntity(id, entity.id, [ambiguousHolding, solanaHolding, namedNetworkHolding, {
        ...tokenHolding(id, entity.id),
        tokenKey, chainId, networkName, balanceUsd,
        tokenSymbol: "AERO", tokenName: "Aerodrome", tokenAddress: aeroAddress,
      }]);
      await storage.updateSnapshot({
        id, status: "success", entitiesCompleted: 1, entitiesFailed: 0,
        totalRows: 4, finishedAt: new Date().toISOString(),
      });
    }
    await storage.addFavoriteEntity("Crypto Andrew");
    await storage.close();

    // Resolve the TypeScript source under ts-node and the compiled JavaScript
    // under dist/ without relying on a source-side .js file being present.
    const { createApp } = require(path.join(__dirname, "app")) as typeof import("./app");
    const server = await new Promise<http.Server>((resolve) => {
      const listening = createApp().listen(0, "127.0.0.1", () => resolve(listening));
    });
    try {
      const loginBody = new URLSearchParams({ username: "admin", password: "112233" }).toString();
      const login = await request(server, "/login", {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          "content-length": String(Buffer.byteLength(loginBody)),
        },
        body: loginBody,
      });
      const sessionCookie = getSessionCookie(login.headers["set-cookie"]);
      const response = await request(
        server,
        `/api/overview?snapshotId=${snapshotId}&minBalanceUsd=111&minSmwIn=1&minLiquidityUsd=11111`,
        { headers: { cookie: sessionCookie } },
      );
      assert.equal(response.status, 200);
      const payload = JSON.parse(response.body);
      assert.equal(payload.rows.length, 1);
      assert.equal(payload.rows[0].tokenSymbol, "FAV");
      assert.equal(payload.rows[0].favoriteEntityCount, 1);
      assert.deepEqual(payload.rows[0].favoriteEntityNames, ["Crypto Andrew"]);
      assert.equal(payload.rows[0].favoriteScoreMultiplier, 1.35);
      assert.ok(payload.rows[0].score >= payload.rows[0].baseScore);
      assert.ok(Number.isFinite(payload.rows[0].score));
      assert.equal(payload.rows[0].scoreVersion, "v4.1");
      const invalidContract = await request(server, "/api/market-cap?chainId=1&tokenAddress=not-a-contract", { headers: { cookie: sessionCookie } });
      assert.equal(invalidContract.status, 400);
      const protectedQuote = await request(server, "/api/market-cap?chainId=1&tokenAddress=not-a-contract");
      assert.equal(protectedQuote.status, 401);
      const history = await request(server, `/api/token-score-history?tokenKey=8453%3A0xfav&snapshotId=${snapshotId}&limit=1`, { headers: { cookie: sessionCookie } });
      const point = JSON.parse(history.body).rows[0];
      assert.equal(point.score, payload.rows[0].score);
      assert.equal(point.trajectory.direction, "insufficient");


      for (const [tokenKey, asOf, limit, expected] of [
        [aeroBase, aeroSnapshots[2], 2, aeroSnapshots.slice(1)],
        [aeroLegacy, aeroSnapshots[1], 2, aeroSnapshots.slice(0, 2)],
        [aeroBase, aeroSnapshots[2], 1, aeroSnapshots.slice(2)],
        [`8453:${ambiguousAddress}`, aeroSnapshots[2], 10, aeroSnapshots.slice(2)],
        [`8453:${namedNetworkAddress}`, aeroSnapshots[2], 10, [aeroSnapshots[0], aeroSnapshots[2]]],
        [`1151111081:${solanaAddress.toLowerCase()}`, aeroSnapshots[2], 10, aeroSnapshots],
      ] as const) {
        const query = new URLSearchParams({ tokenKey, snapshotId: String(asOf), limit: String(limit) });
        const response = await request(server, `/api/token-score-history?${query}`, { headers: { cookie: sessionCookie } });
        assert.equal(response.status, 200);
        const rows = JSON.parse(response.body).rows;
        assert.deepEqual(rows.map((row: { snapshotId: number }) => row.snapshotId), expected);
      }

      const oldClientOverride = await request(
        server,
        `/api/overview?snapshotId=${snapshotId}&favoriteEntities=${encodeURIComponent(JSON.stringify([]))}`,
        { headers: { cookie: sessionCookie } },
      );
      assert.equal(JSON.parse(oldClientOverride.body).rows[0].favoriteEntityCount, 1);
    } finally {
      await closeServer(server);
    }
  } finally {
    process.chdir(originalCwd);
    if (previousDatabaseUrl == null) {
      delete process.env.DATABASE_URL;
    } else {
      process.env.DATABASE_URL = previousDatabaseUrl;
    }
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});
