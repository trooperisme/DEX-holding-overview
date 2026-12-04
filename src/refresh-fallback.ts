import { createHash, timingSafeEqual } from "node:crypto";
import type { RequestHandler } from "express";
import type { BackgroundJob } from "./background-refresh";
import { completedTodayInVietnam } from "./snapshot-freshness";

export function hasBearerToken(authorization: string | undefined, secret: string | undefined): boolean {
  const expected = secret?.trim();
  const provided = authorization?.startsWith("Bearer ") ? authorization.slice(7).trim() : "";
  if (!expected || !provided) return false;
  return timingSafeEqual(createHash("sha256").update(expected).digest(), createHash("sha256").update(provided).digest());
}

export function createRefreshFallback(deps: {
  latestSuccessfulSnapshot(): Promise<{ id: string; completedAt: Date } | null>;
  startBackgroundRefresh(): Promise<Pick<BackgroundJob, "jobId" | "workerUrl">>;
  now?: () => Date;
}): RequestHandler {
  return async (req, res) => {
    res.set("Cache-Control", "no-store");
    if (!hasBearerToken(req.get("authorization"), process.env.CRON_SECRET)) {
      res.status(401).json({ error: "Authentication required" });
      return;
    }

    try {
      const snapshot = await deps.latestSuccessfulSnapshot();
      if (snapshot && completedTodayInVietnam(snapshot.completedAt, deps.now?.())) {
        console.log(`[dex-refresh-fallback] Snapshot #${snapshot.id} is fresh.`);
        res.json({ state: "fresh", snapshotId: snapshot.id });
        return;
      }

      const job = await deps.startBackgroundRefresh();
      console.log(`[dex-refresh-fallback] Background worker ${job.jobId}.`);
      res.status(202).json({ state: "worker-requested", jobId: job.jobId, workerUrl: job.workerUrl });
    } catch (error) {
      console.error("[dex-refresh-fallback] Scheduling failed:", error instanceof Error ? error.message : error);
      res.status(503).json({ error: "Unable to check or request a DEX refresh" });
    }
  };
}
