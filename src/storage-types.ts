import type { MarketCapEvidence, PoolAgeEvidence } from "./market-cap-types";
import {
  EntityFetchRunRecord,
  EntityRecord,
  EntityWalletRecord,
  ImportedEntity,
  RawHoldingRecord,
  SnapshotRecord,
  SnapshotStatus,
  TrenchIndexSnapshot,
  TokenBlacklistRecord,
  TokenHolderRow,
  TokenOverviewRow,
  TokenScorePoint,
} from "./types";

export type SnapshotTokenForEnrichment = {
  tokenKey: string;
  tokenSymbol: string;
  tokenName: string;
  tokenAddress: string | null;
  networkName: string;
  chainId: number | null;
  smwIn: number;
  holdingsUsd: number;
};

export type SnapshotUpdate = {
  id: number;
  status?: SnapshotStatus;
  entitiesCompleted?: number;
  entitiesFailed?: number;
  totalRows?: number;
  errorMessage?: string | null;
  finishedAt?: string | null;
};

export type StorageResult<T> = T | Promise<T>;

export type StorageAdapter = {
  close(): StorageResult<void>;
  getFavoriteEntityNames(): StorageResult<string[]>;
  addFavoriteEntity(name: string): StorageResult<string[]>;
  removeFavoriteEntity(name: string): StorageResult<string[]>;
  mergeFavoriteEntities(names: string[]): StorageResult<string[]>;
  replaceEntities(entities: ImportedEntity[]): StorageResult<void>;
  getEntities(): StorageResult<Array<EntityRecord & { wallets: EntityWalletRecord[] }>>;
  getEntitiesByLinks(sourceUrls: string[]): StorageResult<Array<EntityRecord & { wallets: EntityWalletRecord[] }>>;
  createSnapshot(totalEntities: number, providerLabel: string | null): StorageResult<number>;
  updateSnapshot(update: SnapshotUpdate): StorageResult<void>;
  insertEntityFetchRun(run: EntityFetchRunRecord): StorageResult<number>;
  updateEntityFetchRun(id: number, update: Partial<EntityFetchRunRecord>): StorageResult<void>;
  insertRawHoldingsForEntity(snapshotId: number, entityId: number, rows: RawHoldingRecord[]): StorageResult<void>;
  updateSnapshotTokenMarketData(snapshotId: number, tokenKey: string, marketData: {
    marketCap: number | null;
    marketCapEvidence?: MarketCapEvidence;
    liquidityUsd: number | null;
    volume24h: number | null;
    txns24h: number | null;
    tokenAgeHours: number | null;
  }): StorageResult<void>;
  getPriorPoolAgeEvidence(snapshotId: number): StorageResult<Map<string, PoolAgeEvidence>>;
  getSnapshotSummaries(): StorageResult<SnapshotRecord[]>;
  getLatestSnapshot(): StorageResult<SnapshotRecord | null>;
  getLatestTrenchIndex(): StorageResult<TrenchIndexSnapshot | null>;
  upsertTrenchIndex(snapshot: Omit<TrenchIndexSnapshot, "id">): StorageResult<TrenchIndexSnapshot>;
  getSnapshotTokensForEnrichment(snapshotId: number, minBalanceUsd?: number, minSmwIn?: number): StorageResult<SnapshotTokenForEnrichment[]>;
  getOverview(
    snapshotId: number,
    minBalanceUsd?: number,
    minSmwIn?: number,
    minLiquidityUsd?: number,
    maxMarketCapUsd?: number | null,
    favoriteEntityNames?: string[],
  ): StorageResult<TokenOverviewRow[]>;
  getTokenHolders(snapshotId: number, tokenKey: string, minBalanceUsd?: number): StorageResult<TokenHolderRow[]>;
  getScoreHistoryContractKeys(address: string): StorageResult<Array<{ tokenKey: string; tokenAddress: string; networkName: string }>>;
  getTokenScoreHistory(
    tokenKey: string,
    minBalanceUsd?: number,
    favoriteEntityNames?: string[],
    limit?: number | null,
    asOfSnapshotId?: number | null,
  ): StorageResult<TokenScorePoint[]>;
  upsertBlacklist(input: {
    tokenKey: string;
    tokenSymbol: string;
    tokenName: string;
    networkName: string;
    chainId: number | null;
    tokenAddress: string | null;
    reason: string | null;
  }): StorageResult<void>;
  restoreBlacklist(id: number): StorageResult<void>;
  getBlacklist(): StorageResult<TokenBlacklistRecord[]>;
};
