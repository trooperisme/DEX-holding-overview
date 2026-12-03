import { scoreFromComponents } from "./scoring";
import type { StorageAdapter } from "./storage-types";
import type { TokenScorePoint } from "./types";
export type ScoreTrajectory = {
  direction: "rising" | "falling" | "flat" | "insufficient";
  phase: string;
  ratePointsPerDay: number | null;
  accelerationPointsPerDay2: number | null;
  drivers: Array<{ label: string; points: number }>;
  dataChanged: boolean;
};
const GROUPS: Array<[string, string[]]> = [
  ["Holding size", ["capital", "attentionFloor"]],
  ["Entity convergence", ["breadth", "evidenceCap"]],
  ["Favorite convergence", ["favorites"]],
  ["Relative conviction", ["conviction"]],
  ["Market cap / source confidence", ["marketCap"]],
  ["Holdings / market-cap footprint", ["footprint"]],
  ["Pool age", ["age"]],
  ["Liquidity", ["liquidity"]],
  ["Volume", ["volume"]],
  ["Observed holder momentum", ["momentumMultiplier"]],
];
function time(p: TokenScorePoint): number {
  return Date.parse(p.snapshotFinishedAt || p.snapshotCreatedAt);
}
export async function loadScoreHistory(
  storage: StorageAdapter,
  tokenKey: string,
  minBalanceUsd: number,
  favorites: string[],
  limit: number | null,
  asOfSnapshotId: number | null,
): Promise<TokenScorePoint[]> {
  const load = (key: string, count = limit) =>
    storage.getTokenScoreHistory(key, minBalanceUsd, favorites, count, asOfSnapshotId);
  const [chain, address] = tokenKey.split(":");
  const evm = /^0x[0-9a-f]{40}$/.test(address);
  const solana = /^[1-9a-z]{32,44}$/.test(address);
  if ((!evm && !solana) || /^0x0{40}$/.test(address) || !/^(na|[0-9]+)$/.test(chain)) {
    return load(tokenKey);
  }

  const legacyKey = `na:${address}`;
  const candidates = await storage.getScoreHistoryContractKeys(address);
  const knownKeys = new Set(candidates
    .filter(row => /^[0-9]+:/.test(row.tokenKey))
    .map(row => row.tokenKey));
  const [knownKey] = knownKeys;
  // Solana addresses are case-sensitive, even though earlier token keys were lowercased.
  const addressVariants = new Set(candidates.map(row => row.tokenAddress));
  const networkName = (row: { networkName: string }) => row.networkName.trim().toLowerCase();
  const knownNetworks = new Set(candidates.filter(row => row.tokenKey === knownKey).map(networkName));
  const legacyNetworkConflict = candidates.some(row => {
    const network = networkName(row);
    return row.tokenKey === legacyKey && network !== "" && network !== "unknown" && !knownNetworks.has(network);
  });
  if (knownKeys.size !== 1 || legacyNetworkConflict || (!evm && addressVariants.size !== 1) ||
      (tokenKey !== legacyKey && tokenKey !== knownKey)) return load(tokenKey);

  const alternateKey = tokenKey === legacyKey ? knownKey : legacyKey;
  const [primary, alternate] = await Promise.all([load(tokenKey), load(alternateKey)]);
  // Keep one reported score per snapshot, favoring the key selected in the overview.
  const bySnapshot = new Map(alternate.map(point => [point.snapshotId, point]));
  for (const point of primary) bySnapshot.set(point.snapshotId, point);
  const points = [...bySnapshot.values()].sort((a, b) => a.snapshotId - b.snapshotId);
  return limit == null ? points : points.slice(-limit);
}

export function withScoreTrajectories<T extends TokenScorePoint>(
  points: T[],
): T[] {
  return points.map((p, i) => {
    const trajectory: ScoreTrajectory = {
      direction: "insufficient",
      phase: "More completed observations needed",
      ratePointsPerDay: null,
      accelerationPointsPerDay2: null,
      drivers: [],
      dataChanged: false,
    };
    const a = points[i - 1],
      b = points[i - 2];
    const days = a ? (time(p) - time(a)) / 86400000 : NaN;
    if (
      a &&
      a.snapshotStatus === "success" &&
      p.snapshotStatus === "success" &&
      days > 0 &&
      a.scoreVersion === p.scoreVersion
    ) {
      const rate = (p.score - a.score) / days;
      trajectory.ratePointsPerDay = rate;
      trajectory.direction =
        p.score === a.score ? "flat" : rate > 0 ? "rising" : "falling";
      const beforeDays = b ? (time(a) - time(b)) / 86400000 : NaN;
      if (
        b?.snapshotStatus === "success" &&
        beforeDays > 0 &&
        b.scoreVersion === p.scoreVersion
      )
        trajectory.accelerationPointsPerDay2 =
          (rate - (a.score - b.score) / beforeDays) / ((days + beforeDays) / 2);
      const accel = trajectory.accelerationPointsPerDay2;
      trajectory.phase =
        trajectory.direction === "flat"
          ? "Flat"
          : accel == null
            ? rate > 0
              ? "Rising"
              : "Falling"
            : rate > 0
              ? accel > 0
                ? "Rising faster"
                : accel < 0
                  ? "Rising, losing pace"
                  : "Rising steadily"
              : accel < 0
                ? "Falling faster"
                : accel > 0
                  ? "Decline easing"
                  : "Falling steadily";
      trajectory.dataChanged =
        a.tokenKey !== p.tokenKey ||
        Boolean(p.holdingDynamics?.coverageChanged) ||
        a.marketCapEvidence?.status !== p.marketCapEvidence?.status ||
        a.marketCapEvidence?.source !== p.marketCapEvidence?.source ||
        p.marketCapEvidence?.poolAge?.oldestPoolChanged === true ||
        a.marketCapEvidence?.poolAge?.marketKey !== p.marketCapEvidence?.poolAge?.marketKey ||
        a.marketCapEvidence?.poolAge?.poolId !== p.marketCapEvidence?.poolAge?.poolId;
      if (a.scoreComponents && p.scoreComponents) {
        const current = { ...a.scoreComponents };
        let last = scoreFromComponents(current);
        for (const [label, keys] of GROUPS) {
          for (const key of keys) current[key] = p.scoreComponents[key];
          const next = scoreFromComponents(current);
          if (next !== last)
            trajectory.drivers.push({ label, points: next - last });
          last = next;
        }
        trajectory.drivers.sort(
          (x, y) => Math.abs(y.points) - Math.abs(x.points),
        );
      }
    }
    return { ...p, trajectory };
  });
}
