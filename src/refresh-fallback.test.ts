import assert from "node:assert/strict";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import test from "node:test";
import express from "express";
import { createRefreshFallback } from "./refresh-fallback";

test("fallback requires its own secret and uses the Vietnam date to decide whether to dispatch", async () => {
  const previousSecret = process.env.CRON_SECRET;
  process.env.CRON_SECRET = "test-cron-secret";
  let reads = 0;
  let dispatches = 0;
  let completedAt = new Date("2026-12-03T17:00:00Z");
  const app = express();
  app.get("/api/cron/dex-refresh", createRefreshFallback({
    now: () => new Date("2026-12-03T22:00:00Z"),
    latestSuccessfulSnapshot: async () => {
      reads++;
      return { id: "174", completedAt };
    },
    startBackgroundRefresh: async () => {
      dispatches++;
      return { jobId: "test-worker" };
    },
  }));
  const server = app.listen(0, "127.0.0.1");
  try {
    await once(server, "listening");
    const { port } = server.address() as AddressInfo;
    const url = `http://127.0.0.1:${port}/api/cron/dex-refresh`;
    const headers = { authorization: "Bearer test-cron-secret" };

    assert.equal((await fetch(url)).status, 401);
    assert.equal((await fetch(url, { headers: { authorization: "Bearer wrong" } })).status, 401);
    assert.equal(reads, 0);

    const fresh = await fetch(url, { headers });
    assert.equal(fresh.status, 200);
    assert.deepEqual(await fresh.json(), { state: "fresh", snapshotId: "174" });
    assert.equal(dispatches, 0);

    completedAt = new Date("2026-12-03T16:59:59Z");
    const stale = await fetch(url, { headers });
    assert.equal(stale.status, 202);
    assert.deepEqual(await stale.json(), { state: "worker-requested", jobId: "test-worker" });
    assert.equal(dispatches, 1);
  } finally {
    if (previousSecret === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = previousSecret;
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});
