const els = {
  initialLoadingScreen: document.getElementById("initial-loading-screen"),
  initialLoadingTitle: document.getElementById("initial-loading-title"),
  initialLoadingCopy: document.getElementById("initial-loading-copy"),
  initialLoadingIndicator: document.querySelector(".initial-loading-indicator"),
  initialLoadingSteps: document.getElementById("initial-loading-steps"),
  initialLoadingRetry: document.getElementById("initial-loading-retry"),
  heroMeta: document.getElementById("hero-meta"),
  marketRegimePanel: document.getElementById("market-regime-panel"),
  favoriteEntityInput: document.getElementById("favorite-entity-input"),
  addFavoriteEntityButton: document.getElementById("add-favorite-entity-button"),
  favoriteEntityList: document.getElementById("favorite-entity-list"),
  favoriteEntityHelp: document.getElementById("favorite-entity-help"),
  refreshButton: document.getElementById("refresh-button"),
  cancelButton: document.getElementById("cancel-button"),
  themeToggle: document.getElementById("theme-toggle"),
  snapshotSelect: document.getElementById("snapshot-select"),
  snapshotFocus: document.getElementById("snapshot-focus"),
  minBalanceInput: document.getElementById("min-balance-input"),
  minSmwInput: document.getElementById("min-smw-input"),
  maxMarketCapInput: document.getElementById("max-market-cap-input"),
  applyMarketCapButton: document.getElementById("apply-market-cap-button"),
  resetMarketCapButton: document.getElementById("reset-market-cap-button"),
  summaryStatus: document.getElementById("summary-status"),
  summaryEntities: document.getElementById("summary-entities"),
  summaryRows: document.getElementById("summary-rows"),
  statusBanner: document.getElementById("status-banner"),
  tableBody: document.getElementById("table-body"),
  tableStatus: document.getElementById("table-status"),
  tableSubtitle: document.getElementById("table-subtitle"),
  tableDetailRail: document.getElementById("table-detail-rail"),
  jobStatus: document.getElementById("job-status"),
  activitySubtitle: document.getElementById("activity-subtitle"),
  jobProgressLabel: document.getElementById("job-progress-label"),
  jobProgressCount: document.getElementById("job-progress-count"),
  jobProgressFill: document.getElementById("job-progress-fill"),
  logStream: document.getElementById("log-stream"),
  chartTooltip: document.getElementById("chart-tooltip"),
  sortButtons: Array.from(document.querySelectorAll("[data-sort-key]")),
};

const state = {
  snapshots: [],
  selectedSnapshotId: null,
  rows: [],
  openTokenKey: null,
  activeDrilldownTab: "holders",
  holders: new Map(),
  scoreHistory: new Map(),
  scoreHistoryLimits: new Map(),
  holderErrors: new Map(),
  scoreHistoryErrors: new Map(),
  loadingHolders: new Set(),
  loadingScoreHistory: new Set(),
  pendingBlacklistKeys: new Set(),
  overviewRequestId: 0,
  overviewAbortController: null,
  overviewAction: null,
  trendWindow: 10,
  trendScale: "log",
  sortKey: "score",
  sortDir: "desc",
  maxMarketCapUsd: null,
  favoriteEntities: [],
  savingFavorites: false,
  refreshJob: null,
  refreshPollTimer: null,
  refreshStatusPromise: null,
  refreshStarting: false,
  refreshError: "",
  marketRegime: null,
};

const scanDialog = window.createFullScanDialog({
  onViewSnapshot: async (snapshotId) => {
    await loadSnapshots();
    state.selectedSnapshotId = Number(snapshotId);
    clearOpenRows();
    renderSnapshots();
    updateSummary(state.snapshots.find(item => item.id === state.selectedSnapshotId));
    if (!await loadOverview()) throw new Error("Could not load the new snapshot. Please retry.");
  },
});

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

const FAVORITES_CACHE_KEY = "dex.favoriteEntities";
const FAVORITES_MIGRATED_KEY = "dex.favoriteEntitiesServerSyncedV1";
const THEME_CACHE_KEY = "dex.dashboardTheme";

function applyDashboardTheme(theme, persist = false) {
  const normalizedTheme = theme === "dark" ? "dark" : "light";
  document.documentElement.dataset.theme = normalizedTheme;
  document.documentElement.style.colorScheme = normalizedTheme;
  if (els.themeToggle) {
    const isDark = normalizedTheme === "dark";
    els.themeToggle.textContent = isDark ? "Light mode" : "Dark mode";
    els.themeToggle.setAttribute("aria-pressed", String(isDark));
  }
  if (persist) {
    try {
      localStorage.setItem(THEME_CACHE_KEY, normalizedTheme);
    } catch { /* Theme still applies for the current page. */ }
  }
}

function initialiseDashboardTheme() {
  let savedTheme = document.documentElement.dataset.theme;
  if (savedTheme !== "light" && savedTheme !== "dark") {
    savedTheme = window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  }
  applyDashboardTheme(savedTheme);
}

function normalizeFavoriteNames(names) {
  const unique = new Map();
  for (const rawName of Array.isArray(names) ? names : []) {
    const name = String(rawName || "").trim();
    if (name && name.length <= 160 && !unique.has(name.toLowerCase())) unique.set(name.toLowerCase(), name);
  }
  return [...unique.values()];
}

function cacheFavoriteEntities(names) {
  try {
    localStorage.setItem(FAVORITES_MIGRATED_KEY, "1");
    localStorage.setItem(FAVORITES_CACHE_KEY, JSON.stringify(names));
  } catch { /* Server storage remains the source of truth. */ }
}

function applyFavoriteEntities(names) {
  state.favoriteEntities = normalizeFavoriteNames(names);
  cacheFavoriteEntities(state.favoriteEntities);
  state.scoreHistory.clear();
  state.scoreHistoryLimits.clear();
  state.scoreHistoryErrors.clear();
  renderFavoriteEntities();
}

function renderFavoriteEntities() {
  els.favoriteEntityList.innerHTML = state.favoriteEntities.length
    ? state.favoriteEntities.map((name) => `
        <span class="favorite-entity-chip">
          <span title="${escapeHtml(name)}">${escapeHtml(name)}</span>
          <button type="button" data-remove-favorite="${escapeHtml(name)}" aria-label="Remove ${escapeHtml(name)} from favorites">×</button>
        </span>
      `).join("")
    : '<span class="favorite-entity-empty">No favorites yet</span>';
}

async function syncFavoriteEntities() {
  let cachedNames = [];
  let alreadyMigrated = false;
  try {
    cachedNames = normalizeFavoriteNames(JSON.parse(localStorage.getItem(FAVORITES_CACHE_KEY) || "[]"));
    alreadyMigrated = localStorage.getItem(FAVORITES_MIGRATED_KEY) === "1";
  } catch { /* A fresh browser has no favorites to migrate. */ }

  const payload = !alreadyMigrated && cachedNames.length
    ? await fetchJson("/api/favorite-entities/merge", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ favoriteEntities: cachedNames }),
      })
    : await fetchJson("/api/favorite-entities");
  applyFavoriteEntities(payload.favoriteEntities);
  els.favoriteEntityHelp.textContent = "Favorites sync across your devices and affect token scores.";
}

async function setFavoriteEntities(names) {
  if (state.savingFavorites) return false;
  const nextNames = normalizeFavoriteNames(names);
  const currentKeys = new Set(state.favoriteEntities.map((name) => name.toLowerCase()));
  const nextKeys = new Set(nextNames.map((name) => name.toLowerCase()));
  const added = nextNames.filter((name) => !currentKeys.has(name.toLowerCase()));
  const removed = state.favoriteEntities.filter((name) => !nextKeys.has(name.toLowerCase()));
  if (!added.length && !removed.length) return true;
  if (added.length + removed.length !== 1) return false;

  const openTokenKey = state.openTokenKey;
  state.savingFavorites = true;
  els.addFavoriteEntityButton.disabled = true;
  els.favoriteEntityInput.disabled = true;
  els.favoriteEntityHelp.textContent = "Saving favorites…";
  try {
    const payload = await fetchJson("/api/favorite-entities", {
      method: added.length ? "POST" : "DELETE",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: added[0] || removed[0] }),
    });
    applyFavoriteEntities(payload.favoriteEntities);
    renderTable();
    await loadOverview();
    if (openTokenKey && state.activeDrilldownTab === "trend") {
      void loadScoreHistory(openTokenKey);
    }
    els.favoriteEntityHelp.textContent = "Favorites synced across your devices.";
    return true;
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not save favorites.";
    els.favoriteEntityHelp.textContent = "Could not sync favorites. Try again.";
    setBanner(message, "danger");
    return false;
  } finally {
    state.savingFavorites = false;
    els.addFavoriteEntityButton.disabled = false;
    els.favoriteEntityInput.disabled = false;
  }
}

async function addFavoriteEntityFromInput() {
  const name = els.favoriteEntityInput.value.trim();
  if (!name) return;
  if (name.length > 160) {
    els.favoriteEntityHelp.textContent = "Entity names must be 160 characters or fewer.";
    return;
  }
  if (await setFavoriteEntities([...state.favoriteEntities, name])) {
    els.favoriteEntityInput.value = "";
  }
}

function getDisplayTokenName(row) {
  const rawName = String(row?.tokenName || "").trim();
  const fallback = String(row?.tokenSymbol || "Unknown token").trim() || "Unknown token";
  const tokenKeyAddress = String(row?.tokenKey || "").split(":").pop() || "";
  const tokenAddressCandidates = [
    String(row?.tokenAddress || "").trim(),
    tokenKeyAddress.trim(),
  ].filter(Boolean);

  if (!rawName) return fallback;

  for (const tokenAddress of tokenAddressCandidates) {
    if (rawName.toLowerCase().endsWith(tokenAddress.toLowerCase())) {
      const stripped = rawName.slice(0, -tokenAddress.length).trim();
      return stripped || fallback;
    }
  }

  const pumpMintSuffix = rawName.match(/[1-9A-HJ-NP-Za-km-z]{32,44}pump$/);
  if (pumpMintSuffix && pumpMintSuffix.index && pumpMintSuffix.index > 0) {
    const stripped = rawName.slice(0, pumpMintSuffix.index).trim();
    return stripped || fallback;
  }

  const symbol = String(row?.tokenSymbol || "").trim();
  if (symbol && rawName.includes(symbol)) {
    const suffixAfterSymbol = rawName.slice(rawName.lastIndexOf(symbol) + symbol.length);
    if (/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(suffixAfterSymbol)) {
      return rawName.slice(0, rawName.length - suffixAfterSymbol.length).trim() || fallback;
    }
  }

  return rawName;
}

function fmtUsd(value) {
  const numeric = Number(value || 0);
  if (!Number.isFinite(numeric)) return "$0.00";
  return numeric.toLocaleString("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 2,
  });
}

function fmtUsdOrDash(value) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric) || numeric <= 0) return "—";
  return fmtUsd(numeric);
}

function fmtTokenAmount(value) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return "—";
  return numeric.toLocaleString("en-US", { maximumSignificantDigits: 5 });
}

function fmtScore(value, includeUnits = true) {
  const numeric = Number(value || 0);
  if (!Number.isFinite(numeric) || numeric <= 0) return "—";
  const formatted = numeric >= 1_000_000 ? `${(numeric / 1_000_000).toFixed(1)}M`
    : numeric >= 1_000 ? `${(numeric / 1_000).toFixed(1)}k`
      : Math.round(numeric).toLocaleString("en-US");
  return includeUnits ? `${formatted} pts` : formatted;
}

function fmtSignedPoints(value) {
  if (!Number.isFinite(Number(value))) return "—";
  if (Number(value) === 0) return "0";
  return `${Number(value) < 0 ? "−" : "+"}${fmtScore(Math.abs(Number(value)), false)}`;
}

function getMetricMax(rows, key) {
  return rows.reduce((max, row) => {
    const numeric = Number(row?.[key]);
    return Number.isFinite(numeric) && numeric > max ? numeric : max;
  }, 0);
}

function buildMetricCell(value, max, formatter) {
  const numeric = Number(value);
  const width = Number.isFinite(numeric) && numeric > 0 && max > 0
    ? Math.min(100, (numeric / max) * 100)
    : 0;
  const bar = width > 0
    ? `<span class="metric-cell__bar" style="width: ${width.toFixed(3)}%" aria-hidden="true"></span>`
    : "";

  return `${bar}<span class="metric-cell__value">${escapeHtml(formatter(value))}</span>`;
}

function parseMarketCapFilterInput() {
  const numeric = Number(els.maxMarketCapInput.value || 0);
  return Number.isFinite(numeric) && numeric > 0 ? numeric : null;
}

function getMarketCapFilterMessage(value) {
  return value
    ? `Market cap filter applied: < ${fmtUsd(value)}; unknown market cap included.`
    : "Market cap filter cleared. Showing tokens without a market cap constraint.";
}

function clearOpenRows() {
  state.openTokenKey = null;
  state.activeDrilldownTab = "holders";
  state.holders.clear();
  state.scoreHistory.clear();
  state.scoreHistoryLimits.clear();
  state.holderErrors.clear();
  state.scoreHistoryErrors.clear();
}

function fmtDate(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Unknown";
  return date.toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

function fmtDateShort(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Unknown";
  return date.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
  });
}

function fmtTokenAge(value) {
  if (value == null || !Number.isFinite(Number(value))) return "NA";
  const numeric = Number(value);
  if (numeric < 24) return `${numeric.toFixed(1)}h`;
  return `${(numeric / 24).toFixed(1)}d`;
}

const MARKET_NETWORK_LABELS = {
  eth: "Ethereum", ethereum: "Ethereum", base: "Base",
  hyperevm: "HyperEVM", elysium: "Elysium", "elysium-kinetiq": "Elysium",
  bsc: "BNB Chain", "binance-smart-chain": "BNB Chain",
  "arbitrum-one": "Arbitrum", "optimistic-ethereum": "Optimism",
  polygon_pos: "Polygon", "polygon-pos": "Polygon",
};

function getMarketNetwork(row) {
  const holdingNetwork = String(row.networkName || "").trim();
  if (holdingNetwork && holdingNetwork.toLowerCase() !== "unknown") {
    return { label: holdingNetwork, inferred: false };
  }
  const evidence = row.marketCapEvidence;
  const resolved = evidence?.poolNetwork || evidence?.poolAge?.marketKey.split(":")[0] || evidence?.resolvedPlatform;
  return resolved
    ? { label: Object.hasOwn(MARKET_NETWORK_LABELS, resolved) ? MARKET_NETWORK_LABELS[resolved] : resolved, inferred: true }
    : null;
}

function marketCapLabel(row) {
  if (row.marketCapEvidence?.status === "conflict") return "Conflicting sources";
  return Number(row.marketCap) > 0 ? fmtUsd(row.marketCap) : "NA";
}

function poolAgeTitle(row) {
  const age = row.marketCapEvidence?.poolAge;
  if (age) {
    return `Oldest observed pool created ${fmtDate(age.createdAt)} · ${age.poolId} · GeckoTerminal`;
  }
  const status = row.marketCapEvidence?.poolLookupStatus;
  if (status === "deferred") return "Pool lookup deferred to a later scan.";
  if (status === "request-failed") return "Pool provider request failed during the scan.";
  if (Number.isFinite(row.tokenAgeHours)) return "Age of the oldest pool returned for this snapshot.";
  return "Pool age was unavailable in this snapshot.";
}

function scoreMetadataGaps(row) {
  const gaps = [];
  if (!(Number(row.marketCap) > 0) || ["legacy", "conflict", "missing"].includes(row.marketCapEvidence?.status)) gaps.push("usable market cap");
  if (row.tokenAgeHours == null) gaps.push("pool age");
  if (row.liquidityUsd == null) gaps.push("liquidity");
  if (row.volume24h == null) gaps.push("volume");
  return gaps;
}

function fmtDeltaPct(value) {
  if (value == null) return "—";
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return "—";
  const sign = numeric > 0 ? "+" : "";
  return `${sign}${numeric.toFixed(1)}%`;
}

function safeNumber(value, fallback = 0) {
  if (value == null || value === "") return fallback;
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : fallback;
}

function factorRows(prev, current) {
  if (!prev) return [];
  const rows = [
    {
      label: "Tokens held",
      before: fmtTokenAmount(prev.tokenAmount),
      after: fmtTokenAmount(current.tokenAmount),
      beforeValue: safeNumber(prev.tokenAmount, 0),
      afterValue: safeNumber(current.tokenAmount, 0),
    },
    {
      label: "Holdings (USD)",
      before: fmtUsd(prev.holdingsUsd),
      after: fmtUsd(current.holdingsUsd),
      beforeValue: safeNumber(prev.holdingsUsd, 0),
      afterValue: safeNumber(current.holdingsUsd, 0),
    },
    {
      label: "Holders",
      before: String(safeNumber(prev.smwIn, 0)),
      after: String(safeNumber(current.smwIn, 0)),
      beforeValue: safeNumber(prev.smwIn, 0),
      afterValue: safeNumber(current.smwIn, 0),
    },
    {
      label: "Favorite holders",
      before: String(safeNumber(prev.favoriteEntityCount, 0)),
      after: String(safeNumber(current.favoriteEntityCount, 0)),
      beforeValue: safeNumber(prev.favoriteEntityCount, 0),
      afterValue: safeNumber(current.favoriteEntityCount, 0),
    },
    {
      label: "Market cap (USD)",
      before: fmtUsdOrDash(prev.marketCap),
      after: fmtUsdOrDash(current.marketCap),
      beforeValue: prev.marketCap == null ? null : safeNumber(prev.marketCap, 0),
      afterValue: current.marketCap == null ? null : safeNumber(current.marketCap, 0),
    },
  ];

  return rows
    .map((row) => {
      const deltaPct = row.beforeValue == null || row.afterValue == null || row.beforeValue === 0
        ? null
        : ((row.afterValue / row.beforeValue) - 1) * 100;
      return {
        ...row,
        deltaPct,
        direction: deltaPct == null ? "" : deltaPct > 0 ? "positive" : deltaPct < 0 ? "negative" : "",
      };
    })
    .sort((a, b) => (b.deltaPct == null ? -1 : Math.abs(b.deltaPct)) - (a.deltaPct == null ? -1 : Math.abs(a.deltaPct)));
}

function setBanner(message, tone = "warning") {
  if (!message) {
    els.statusBanner.hidden = true;
    els.statusBanner.textContent = "";
    return;
  }
  els.statusBanner.hidden = false;
  els.statusBanner.textContent = message;
  els.statusBanner.dataset.tone = tone;
}

async function fetchJson(url, options) {
  let response;
  try {
    response = await fetch(url, options);
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") throw error;
    const message = String(error instanceof Error ? error.message : error || "");
    if (/failed to fetch|networkerror|load failed|fetch failed/i.test(message)) {
      throw new Error("API doesn't respond, you might need to insert a new API.");
    }
    throw error;
  }
  const redirectedToLogin = response.redirected && new URL(response.url, window.location.href).pathname.startsWith("/login");
  if (redirectedToLogin) {
    const nextPath = `${window.location.pathname}${window.location.search}`;
    window.location.assign(`/login?next=${encodeURIComponent(nextPath)}`);
    throw new Error("Authentication required");
  }
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    if (response.status === 401) {
      const nextPath = `${window.location.pathname}${window.location.search}`;
      window.location.assign(`/login?next=${encodeURIComponent(nextPath)}`);
      throw new Error("Authentication required");
    }
    const message = payload.error || `${response.status} ${response.statusText}`;
    if (/fetch failed|network|timed out|timeout|doesn't respond|does not respond/i.test(message)) {
      throw new Error("API doesn't respond, you might need to insert a new API.");
    }
    throw new Error(message);
  }
  return payload;
}

function buildGaugeSegment(start, end) {
  const point = (angle) => {
    const radians = (angle * Math.PI) / 180;
    return [120 + 88 * Math.cos(radians), 116 + 88 * Math.sin(radians)];
  };
  const [x1, y1] = point(start);
  const [x2, y2] = point(end);
  return `M ${x1.toFixed(2)} ${y1.toFixed(2)} A 88 88 0 0 1 ${x2.toFixed(2)} ${y2.toFixed(2)}`;
}

function renderMarketRegime() {
  const regime = state.marketRegime;
  if (!regime) {
    els.marketRegimePanel.innerHTML = `
      <div class="market-regime-panel__unavailable">
        <div><p class="eyebrow">Market regime</p><h2 id="market-regime-title">Signal unavailable</h2></div>
        <p>Holdings data is ready. TehcScreener’s public index could not be reached right now.</p>
      </div>`;
    els.marketRegimePanel.setAttribute("aria-busy", "false");
    return;
  }

  const score = Math.max(0, Math.min(100, Number(regime.score || 0)));
  const needleAngle = 180 + score * 1.8;
  const radians = (needleAngle * Math.PI) / 180;
  const needleX = 120 + 67 * Math.cos(radians);
  const needleY = 116 + 67 * Math.sin(radians);
  const segments = Array.from({ length: 5 }, (_, index) => buildGaugeSegment(182 + index * 35.5, 212 + index * 35.5));
  const band = String(regime.band || "cold").toLowerCase();
  const regimeScale = [
    ["ded", "0–19"],
    ["cold", "20–39"],
    ["active", "40–59"],
    ["hot", "60–79"],
    ["euphoric", "80–100"],
  ];
  els.marketRegimePanel.className = `market-regime-panel market-regime-panel--${escapeHtml(band)}`;
  els.marketRegimePanel.innerHTML = `
    <div class="market-regime-copy">
      <p class="eyebrow" id="market-regime-title">Market Regime</p>
      <p>90D + 1Y onchain activity</p>
    </div>
    <div class="trench-gauge" role="img" aria-label="Market regime ${score}, ${escapeHtml(band)}">
      <svg viewBox="0 0 240 138" aria-hidden="true">
        ${segments.map((path, index) => `<path class="trench-gauge__segment trench-gauge__segment--${index}" d="${path}"/>`).join("")}
        <line class="trench-gauge__needle" x1="120" y1="116" x2="${needleX.toFixed(2)}" y2="${needleY.toFixed(2)}" />
        <circle class="trench-gauge__hub" cx="120" cy="116" r="7" />
      </svg>
      <div class="trench-gauge__reading"><strong>${Math.round(score)}</strong><span>${escapeHtml(band)}</span></div>
    </div>
    <div class="market-regime-scale" aria-label="Market regime scale">
      ${regimeScale.map(([key, range]) => `<div class="market-regime-scale__row ${key === band ? "is-current" : ""}"><span>${escapeHtml(key)}</span><strong>${range}</strong></div>`).join("")}
    </div>`;
  els.marketRegimePanel.setAttribute("aria-busy", "false");
}

async function loadMarketRegime() {
  try {
    const payload = await fetchJson("/api/market-regime");
    state.marketRegime = payload.regime ? { ...payload.regime, stale: Boolean(payload.stale) } : null;
  } catch {
    state.marketRegime = null;
  }
  renderMarketRegime();
}

function setOverviewAction(action) {
  state.overviewAction = action;
  const loading = Boolean(action);
  els.applyMarketCapButton.textContent = action === "filter" ? "Applying…" : "Filter Market Cap";
  els.resetMarketCapButton.textContent = action === "reset" ? "Resetting…" : "Reset Market Cap";
  for (const button of [els.applyMarketCapButton, els.resetMarketCapButton]) {
    button.classList.toggle("is-loading", loading);
    button.setAttribute("aria-busy", loading ? "true" : "false");
  }
}

function getJobStatusTone(status) {
  if (status === "success") return "success";
  if (status === "partial" || status === "running") return "warning";
  if (status === "failed" || status === "canceled") return "danger";
  return "idle";
}

function stopRefreshPolling() {
  if (state.refreshPollTimer) {
    window.clearTimeout(state.refreshPollTimer);
    state.refreshPollTimer = null;
  }
}

function startRefreshPolling() {
  if (state.refreshPollTimer) return;
  state.refreshPollTimer = window.setTimeout(() => {
    state.refreshPollTimer = null;
    if (document.hidden) { startRefreshPolling(); return; }
    void syncRefreshStatus({ silent: true }).catch(() => {});
  }, state.refreshJob?.running ? 5000 : 30000);
}

function renderRefreshActivity() {
  const job = state.refreshJob;
  scanDialog.render(job, { starting: state.refreshStarting, error: state.refreshError });
  const status = job?.progress?.status || "idle";
  const running = Boolean(job?.running);
  const tone = getJobStatusTone(status);
  const total = Number(job?.progress?.totalEntities || 0);
  const completed = Number(job?.progress?.entitiesCompleted || 0);
  const failed = Number(job?.progress?.entitiesFailed || 0);
  const totalRows = Number(job?.progress?.totalRows || 0);
  const percent = total > 0 ? Math.min(100, Math.max(0, (completed / total) * 100)) : 0;
  const currentLabel = job?.progress?.currentEntity
    ? `${job.progress.currentEntity} (${Number(job.progress.currentEntityIndex || 0)}/${total || "?"})`
    : running
      ? "Preparing refresh..."
      : "No refresh running.";

  els.jobStatus.textContent = running ? "RUNNING" : status.toUpperCase();
  els.jobStatus.className = "pill";
  if (tone === "success") els.jobStatus.classList.add("is-success");
  if (tone === "warning") els.jobStatus.classList.add("is-warning");
  if (tone === "danger") els.jobStatus.classList.add("is-danger");

  els.jobProgressLabel.textContent = running ? currentLabel : job ? `Last run: ${status.toUpperCase()}` : "No refresh running.";
  els.jobProgressCount.textContent = total ? `${completed}/${total} entities · ${failed} failed · ${totalRows} holdings` : "0/0 entities";
  els.jobProgressFill.style.width = `${percent}%`;
  // Full Scan always stays available to reopen progress. Closing the dialog is
  // deliberately independent of cancellation; scheduled workers run elsewhere.
  els.cancelButton.hidden = true;
  els.cancelButton.disabled = true;

  if (!job) {
    els.activitySubtitle.textContent = "Run the refresh and watch live progress here.";
    els.logStream.innerHTML = '<div class="empty-note">No refresh logs yet.</div>';
    return;
  }

  const summary =
    running && currentLabel
      ? `Processing ${currentLabel}.`
      : status === "success"
        ? `Snapshot #${job.progress.snapshotId || "?"} finished successfully.`
        : status === "partial"
          ? `Snapshot #${job.progress.snapshotId || "?"} finished with partial failures.`
          : status === "canceled"
            ? "Refresh canceled."
            : job.progress.errorMessage || "Refresh failed.";
  els.activitySubtitle.textContent = summary;

  const logs = Array.isArray(job.logs) ? job.logs.slice(-80) : [];
  els.logStream.innerHTML = logs.length
    ? logs
        .map(
          (entry) => `
            <div class="log-entry log-entry--${escapeHtml(entry.tone)}">
              <span class="log-entry__time">${escapeHtml(fmtDate(entry.at))}</span>
              <span class="log-entry__message">${escapeHtml(entry.message)}</span>
            </div>
          `,
        )
        .join("")
    : '<div class="empty-note">No refresh logs yet.</div>';

  if (running) {
    els.logStream.scrollTop = els.logStream.scrollHeight;
  }
}

function syncRefreshStatus(options = {}) {
  if (state.refreshStatusPromise) return state.refreshStatusPromise;
  state.refreshStatusPromise = readRefreshStatus(options).catch(error => {
    state.refreshError = error.message || "Could not read scan progress.";
    renderRefreshActivity();
    throw error;
  }).finally(() => {
    state.refreshStatusPromise = null;
    startRefreshPolling();
  });
  return state.refreshStatusPromise;
}

async function readRefreshStatus(options = {}) {
  const payload = await fetchJson("/api/refresh/status");
  const nextJob = payload.currentJob || payload.job || payload.latestJob || null;
  const wasRunning = Boolean(state.refreshJob?.running);
  state.refreshJob = nextJob;
  state.refreshError = "";
  renderRefreshActivity();

  if (wasRunning && !nextJob?.running) {
    // Update the choices, but keep the historical snapshot the user is reading.
    await loadSnapshots();
    setBanner(
      nextJob?.progress?.status === "success"
        ? `Refresh complete. Snapshot #${nextJob.progress.snapshotId} is ready.`
        : nextJob?.progress?.status === "partial"
          ? `Refresh complete with partial failures. Snapshot #${nextJob.progress.snapshotId} is ready.`
          : nextJob?.progress?.status === "canceled"
            ? "Refresh canceled."
            : nextJob?.progress?.status === "failed" && Number(nextJob?.progress?.entitiesCompleted || 0) === 0
              ? "API doesn't respond, you might need to insert a new API."
              : nextJob?.progress?.errorMessage || "Refresh failed.",
      nextJob?.progress?.status === "success" ? "success" : nextJob?.progress?.status === "partial" ? "warning" : "danger",
    );
  }

  return nextJob;
}

function compareString(a, b, key) {
  return String(a?.[key] || "").localeCompare(String(b?.[key] || ""), undefined, {
    sensitivity: "base",
  });
}

function compareNumber(a, b, key) {
  return Number(a?.[key] || 0) - Number(b?.[key] || 0);
}

function getSortedRows(rows) {
  const direction = state.sortDir === "asc" ? 1 : -1;
  return [...rows].sort((a, b) => {
    const primary = compareNumber(a, b, state.sortKey);
    if (primary !== 0) return primary * direction;

    const holdingsFallback = compareNumber(a, b, "holdingsUsd");
    if (holdingsFallback !== 0) return holdingsFallback * -1;

    const smwFallback = compareNumber(a, b, "smwIn");
    if (smwFallback !== 0) return smwFallback * -1;

    return compareString(a, b, "tokenSymbol");
  });
}

function updateSortButtons() {
  for (const button of els.sortButtons) {
    const isActive = button.dataset.sortKey === state.sortKey;
    button.classList.toggle("is-active", isActive);
    const indicator = button.querySelector(".sort-indicator");
    if (indicator) {
      indicator.textContent = isActive ? (state.sortDir === "asc" ? "↑" : "↓") : "-";
    }
  }
}

function updateSummary(snapshot) {
  const status = snapshot?.status || "idle";
  els.summaryStatus.textContent = status.toUpperCase();
  els.summaryStatus.className = "pill";
  if (status === "success") els.summaryStatus.classList.add("is-success");
  if (status === "partial" || status === "running") els.summaryStatus.classList.add("is-warning");
  if (status === "failed" || status === "canceled") els.summaryStatus.classList.add("is-danger");

  els.summaryEntities.textContent = `${Number(snapshot?.entitiesCompleted || 0)}/${Number(snapshot?.totalEntities || 0)} entities`;
  els.summaryRows.textContent = `${Number(snapshot?.totalRows || 0)} holdings`;

  if (!snapshot) {
    els.heroMeta.textContent = "No snapshot yet. Run your first portfolio analysis.";
    if (els.snapshotFocus) els.snapshotFocus.textContent = "No completed snapshot selected.";
    return;
  }

  const suffix =
    snapshot.status === "failed"
      ? snapshot.errorMessage || "Refresh failed"
      : snapshot.status === "partial"
        ? `${snapshot.entitiesFailed} entity fetches failed`
        : snapshot.status === "canceled"
          ? "Refresh canceled"
        : "Ready";

  els.heroMeta.textContent = `${fmtDate(snapshot.finishedAt || snapshot.createdAt)} · ${suffix}`;
  if (els.snapshotFocus) {
    els.snapshotFocus.textContent = `Snapshot #${snapshot.id} · ${fmtDate(snapshot.finishedAt || snapshot.createdAt)} · ${suffix}`;
  }
}

function renderSnapshots() {
  els.snapshotSelect.innerHTML = state.snapshots
    .map(
      (snapshot) => `
        <option value="${snapshot.id}" ${snapshot.id === state.selectedSnapshotId ? "selected" : ""}>
          #${snapshot.id} · ${fmtDate(snapshot.finishedAt || snapshot.createdAt)} · ${snapshot.status}
        </option>
      `,
    )
    .join("");
}

function getPointTime(point) {
  // Place snapshots by collection start, so delayed completion cannot reverse the line.
  return point.snapshotCreatedAt || point.snapshotFinishedAt;
}

function getVisibleTrendPoints(points) {
  return state.trendWindow === "all" ? points : points.slice(-Number(state.trendWindow || 10));
}

function getScoreDeltaPct(previous, current) {
  const previousScore = Number(previous?.score || 0);
  if (!previousScore) return null;
  return ((Number(current?.score || 0) - previousScore) / previousScore) * 100;
}

function buildScoreChart(points, tokenKey) {
  points = [...points].filter(p => Number.isFinite(Date.parse(getPointTime(p))) && Number.isFinite(Number(p.score)))
    .sort((a, b) => Date.parse(getPointTime(a)) - Date.parse(getPointTime(b)) || a.snapshotId - b.snapshotId);
  if (!points.length) return `<p class="empty-note">No dated score observations.</p>`;
  const width = Math.min(760, Math.max(280, (document.documentElement?.clientWidth || 840) - 80));
  const height = 230;
  const padding = { top: 24, right: 26, bottom: 38, left: 68 };
  const chartWidth = width - padding.left - padding.right;
  const chartHeight = height - padding.top - padding.bottom;
  const scores = points.map((point) => Math.max(1, Number(point.score || 0))).filter((score) => Number.isFinite(score));
  const transform = state.trendScale === "log" ? (score) => Math.log10(Math.max(1, score)) : (score) => score;
  const inverse = state.trendScale === "log" ? (value) => 10 ** value : (value) => value;
  const transformedScores = scores.map(transform);
  const rawMin = Math.min(...transformedScores);
  const rawMax = Math.max(...transformedScores);
  const rawSpread = rawMax - rawMin;
  const paddingValue = rawSpread > 0 ? rawSpread * 0.12 : Math.max(1, Math.abs(rawMax) * 0.08);
  const minScore = rawMin - paddingValue;
  const maxScore = rawMax + paddingValue;
  const spread = Math.max(0.0001, maxScore - minScore);
  const timestamps = points.map(point => Date.parse(getPointTime(point)));
  const firstTime = Math.min(...timestamps), lastTime = Math.max(...timestamps);
  const timeSpan = lastTime - firstTime;
  const xFor = (index) => padding.left + (points.length <= 1 || !(timeSpan > 0) ? chartWidth / 2 : ((timestamps[index] - firstTime) / timeSpan) * chartWidth);
  const yFor = (score) => padding.top + chartHeight - ((transform(Number(score || 0)) - minScore) / spread) * chartHeight;
  const pathPoints = points.map((point, index) => `${xFor(index).toFixed(2)},${yFor(point.score).toFixed(2)}`).join(" ");

  const yTicks = [maxScore, minScore + spread / 2, minScore].map(inverse);
  const labelWidth = (point) => (`#${point.snapshotId} · ${fmtDateShort(getPointTime(point))}`).length * 7;
  const xLabels = [points[0]];
  if (points.length > 1) {
    const lastIndex = points.length - 1;
    const lastLabelLeft = xFor(lastIndex) - labelWidth(points[lastIndex]);
    let previousLabelRight = xFor(0) + labelWidth(points[0]);
    // Reserve endpoint labels, then fit other labels by their actual time position.
    if (width >= 480) {
      for (let index = 1; index < lastIndex; index++) {
        const halfWidth = labelWidth(points[index]) / 2;
        const left = xFor(index) - halfWidth;
        const right = xFor(index) + halfWidth;
        if (left >= previousLabelRight + 16 && right <= lastLabelLeft - 16) {
          xLabels.push(points[index]);
          previousLabelRight = right;
        }
      }
    }
    xLabels.push(points[lastIndex]);
  }

  return `
    <svg class="score-chart" viewBox="0 0 ${width} ${height}" role="img" aria-label="Score trend by snapshot start time using ${escapeHtml(state.trendScale)} scale">
      <line class="score-chart__axis" x1="${padding.left}" y1="${padding.top + chartHeight}" x2="${padding.left + chartWidth}" y2="${padding.top + chartHeight}"></line>
      ${yTicks
        .map((tick) => {
          const y = yFor(tick);
          return `
            <line class="score-chart__grid" x1="${padding.left}" y1="${y.toFixed(2)}" x2="${padding.left + chartWidth}" y2="${y.toFixed(2)}"></line>
            <text class="score-chart__label" x="${padding.left - 14}" y="${(y + 4).toFixed(2)}" text-anchor="end">${escapeHtml(fmtScore(tick, false))}</text>
          `;
        })
        .join("")}
      <polyline class="score-chart__line" points="${pathPoints}"></polyline>
      ${points
        .map((point, index) => {
          const x = xFor(index);
          const y = yFor(point.score);
          return `
            <circle
              class="score-chart__dot"
              cx="${x.toFixed(2)}"
              cy="${y.toFixed(2)}"
              r="5"
              tabindex="0"
              data-chart-token-key="${escapeHtml(tokenKey)}"
              data-chart-snapshot-id="${escapeHtml(point.snapshotId)}"
            >
              <title>Snapshot #${escapeHtml(point.snapshotId)}${point.snapshotStatus && point.snapshotStatus !== "success" ? ` (${escapeHtml(point.snapshotStatus)})` : ""} · ${escapeHtml(fmtDate(getPointTime(point)))} · ${escapeHtml(fmtScore(point.score))}</title>
            </circle>
          `;
        })
        .join("")}
      ${xLabels
        .map((point, index) => {
          const originalIndex = points.indexOf(point);
          const x = xFor(originalIndex);
          return `
            <text class="score-chart__label" x="${x.toFixed(2)}" y="${height - 11}" text-anchor="${index === 0 ? "start" : index === xLabels.length - 1 ? "end" : "middle"}">
              #${escapeHtml(point.snapshotId)} · ${escapeHtml(fmtDateShort(getPointTime(point)))}
            </text>
          `;
        })
        .join("")}
    </svg>
  `;
}

function buildDriverExplanation(previous, latest) {
  if (!previous) return `<section class="trend-explain"><p>At least two snapshots are required to explain the latest score change.</p></section>`;
  const contributions = new Map((latest.trajectory?.drivers || []).map(d => [d.label, d.points]));
  const comparable = latest.trajectory?.direction && latest.trajectory.direction !== "insufficient";
  const signedPercent = value => {
    const tone = value > 0 ? "is-positive" : value < 0 ? "is-negative" : "is-neutral";
    return `<strong class="trend-factor-delta ${tone}">${escapeHtml(fmtDeltaPct(value))}</strong>`;
  };
  const change = (before, after, format = String) => {
    if (before == null || after == null) return "—";
    const pct = Number(before) === 0 ? null : (Number(after) / Number(before) - 1) * 100;
    return `<div class="trend-factor-change"><span>${escapeHtml(format(before))} → ${escapeHtml(format(after))}</span>${signedPercent(pct)}</div>`;
  };
  const ratio = p => p.marketCap > 0 ? 100 * p.holdingsUsd / p.marketCap : null;
  const factorChange = key => change(previous.scoreComponents?.[key], latest.scoreComponents?.[key], v => `${Number(v).toFixed(3)}×`);
  const rows = [
    ["Holdings (USD)", change(previous.holdingsUsd, latest.holdingsUsd, fmtUsd), "Holding size"],
    ["Holders", change(previous.smwIn, latest.smwIn), "Entity convergence"],
    ["Favorite holders", change(previous.favoriteEntityCount, latest.favoriteEntityCount), "Favorite convergence"],
    ["Relative conviction", factorChange("conviction"), "Relative conviction"],
    ["Market cap / source confidence", `${change(previous.marketCap, latest.marketCap, fmtUsd)} · ${escapeHtml(previous.marketCapEvidence?.status || "unknown")} → ${escapeHtml(latest.marketCapEvidence?.status || "unknown")}`, "Market cap / source confidence"],
    ["Holdings / market cap", change(ratio(previous), ratio(latest), v => `${Number(v).toFixed(3)}%`), "Holdings / market-cap footprint"],
    ["Pool age", change(previous.tokenAgeHours, latest.tokenAgeHours, fmtTokenAge), "Pool age"],
    ["Liquidity (USD)", change(previous.liquidityUsd, latest.liquidityUsd, fmtUsd), "Liquidity"],
    ["Volume 24h (USD)", change(previous.volume24h, latest.volume24h, fmtUsd), "Volume"],
    ["Tokens held / holder momentum", `${change(previous.tokenAmount, latest.tokenAmount, fmtTokenAmount)} · matched cohort ${signedPercent(latest.holdingDynamics?.amountChangePct)}`, "Observed holder momentum"],
  ];
  return `<section class="trend-explain">
    <div class="trend-explain__header"><h4>What moved</h4><span>#${escapeHtml(previous.snapshotId)} → #${escapeHtml(latest.snapshotId)}</span></div>
    <div class="trend-factor-scroll"><table class="trend-factor-table" aria-label="Score change by parameter">
      <thead><tr><th scope="col">Parameter</th><th scope="col">Thay đổi</th><th scope="col">Đóng góp vào score</th></tr></thead>
      <tbody>${rows.map(([label, delta, group]) => {
        const value = comparable ? contributions.get(group) || 0 : null;
        const tone = value > 0 ? "is-positive" : value < 0 ? "is-negative" : "is-neutral";
        return `<tr><th scope="row">${escapeHtml(label)}</th><td>${delta}</td><td class="${tone}" title="Fixed-order score attribution; interacting factors are not independent causes.">${value == null ? "—" : `${escapeHtml(fmtSignedPoints(value))} pts`}</td></tr>`;
      }).join("")}</tbody>
    </table></div></section>`;
}

const liveMarketCapChecks = new Map();
const pendingMarketCapChecks = new Set();
function buildMarketCapCheck(row) {
  if (!row?.tokenAddress) return "";
  const evidence = row.marketCapEvidence;
  const live = liveMarketCapChecks.get(row.tokenKey);
  const stateLabel = { "cross-checked": "Cross-checked", "single-source": "Single source", conflict: "Sources disagree", missing: "Unknown", legacy: "Legacy snapshot quote" };
  return `<section class="trend-explain"><div class="trend-explain__header"><div><h4>Market-cap evidence</h4><p>Snapshot: ${escapeHtml(stateLabel[evidence?.status] || "Unknown")}${evidence?.status === "legacy" ? " (excluded from valuation scoring)" : ""} · ${escapeHtml(evidence?.source || "none")}${evidence?.observedAt ? ` · ${escapeHtml(fmtDate(evidence.observedAt))}` : ""}</p></div><button type="button" data-market-cap-check="${escapeHtml(row.tokenKey)}" ${pendingMarketCapChecks.has(row.tokenKey) || row.marketCapCheckAvailable === false ? "disabled" : ""}>${row.marketCapCheckAvailable === false ? "Unsupported chain / contract" : pendingMarketCapChecks.has(row.tokenKey) ? "Checking…" : "Check current MCAP"}</button></div>${live ? `<p role="status">${live.error ? escapeHtml(live.error) : `${escapeHtml(stateLabel[live.marketCapEvidence?.status] || "Unknown")}: ${escapeHtml(fmtUsdOrDash(live.marketCap))} · CoinGecko ${escapeHtml(fmtUsdOrDash(live.marketCapEvidence?.coingecko))} · CoinMarketCap ${escapeHtml(fmtUsdOrDash(live.marketCapEvidence?.coinmarketcap))}`}</p><p class="empty-note">Current lookup only; historical scores stay tied to their snapshot data.${live.marketCapEvidence?.note ? ` ${escapeHtml(live.marketCapEvidence.note)}` : ""}</p>` : ""}</section>`;
}
function buildTrajectorySummary(point) {
  const t = point?.trajectory;
  const rate = t?.ratePointsPerDay == null ? "—" : `${fmtSignedPoints(t.ratePointsPerDay)} pts/day`;
  const acceleration = t?.accelerationPointsPerDay2 == null ? "—" : `${fmtSignedPoints(t.accelerationPointsPerDay2)} pts/day²`;
  return `<section class="trajectory-summary" aria-label="Score trajectory"><strong>${escapeHtml(t?.phase || "More completed observations needed")}</strong><span>Speed ${escapeHtml(rate)}</span><span>Acceleration ${escapeHtml(acceleration)}</span>${t?.dataChanged ? '<p class="empty-note">Observation coverage or valuation evidence changed.</p>' : ""}</section>`;
}

function buildScoreTrendPanel(tokenKey) {
  const points = state.scoreHistory.get(tokenKey);
  const error = state.scoreHistoryErrors.get(tokenKey);
  if (error) {
    return `
      <div class="trend-panel">
        <div class="empty-note empty-note--error">Could not load score trend: ${escapeHtml(error)}</div>
      </div>
    `;
  }
  if (!points) {
    return `
      <div class="trend-panel">
        <div class="empty-note">Loading score trend...</div>
      </div>
    `;
  }
  if (!points.length) {
    return `
      <div class="trend-panel">
        <div class="empty-note">No historical score points found for this token yet.</div>
      </div>
    `;
  }

  const latest = points.at(-1);
  const previous = points.at(-2);
  const matchesSelectedSnapshot = Number(latest.snapshotId) === Number(state.selectedSnapshotId);
  const visiblePoints = getVisibleTrendPoints(points);
  const deltaPct = getScoreDeltaPct(previous, latest);
  const deltaClass = Number(deltaPct) > 0 ? "is-positive" : Number(deltaPct) < 0 ? "is-negative" : "";
  const windowLabel = state.trendWindow === "all" ? "All" : `Last ${state.trendWindow}`;

  return `
    <div class="trend-panel">
      <div class="trend-panel__header">
        <div>
          <h3>Score Trend</h3>
        </div>
        <div class="trend-stats">
          <span>${matchesSelectedSnapshot ? escapeHtml(fmtScore(latest.score)) : `Last recorded #${escapeHtml(latest.snapshotId)}: ${escapeHtml(fmtScore(latest.score))}`}</span>
          <strong class="${deltaClass}">${escapeHtml(fmtDeltaPct(deltaPct))}</strong>
        </div>
      </div>
      <div class="trend-actions" aria-label="Score trend display controls">
        <div class="trend-toggle">
          <span>Range</span>
          <button type="button" data-trend-window="10" class="${state.trendWindow === 10 ? "is-active" : ""}">Last 10</button>
          <button type="button" data-trend-window="all" class="${state.trendWindow === "all" ? "is-active" : ""}">All</button>
        </div>
        <div class="trend-toggle">
          <span>Scale</span>
          <button type="button" data-trend-scale="log" class="${state.trendScale === "log" ? "is-active" : ""}">Log</button>
          <button type="button" data-trend-scale="linear" class="${state.trendScale === "linear" ? "is-active" : ""}">Linear</button>
        </div>
        <span class="trend-actions__meta">${escapeHtml(windowLabel)} · ${escapeHtml(state.trendScale)} scale</span>
      </div>
      ${matchesSelectedSnapshot ? "" : `<p class="empty-note">Snapshot #${escapeHtml(state.selectedSnapshotId)} has no completed score-history point. The ranking uses its current overview score.</p>`}
      ${buildTrajectorySummary(latest)}
      ${buildScoreChart(visiblePoints, tokenKey)}
      ${buildMarketCapCheck(state.rows.find(row => row.tokenKey === tokenKey))}
      ${buildDriverExplanation(previous, latest)}
    </div>
  `;
}

function buildDrilldownSummary(tokenKey) {
  const row = state.rows.find((item) => item.tokenKey === tokenKey);
  const points = state.scoreHistory.get(tokenKey);
  if (!row) return "";

  const latest = points?.at(-1);
  const previous = points?.at(-2);
  const deltaPct = Number(latest?.snapshotId) === Number(state.selectedSnapshotId)
    ? getScoreDeltaPct(previous, latest)
    : null;
  const deltaClass = Number(deltaPct) > 0 ? "is-positive" : Number(deltaPct) < 0 ? "is-negative" : "";

  return `
    <div class="drilldown-summary">
      <span>${escapeHtml(fmtScore(row.score))}</span>
      <strong class="${deltaClass}">${escapeHtml(fmtDeltaPct(deltaPct))}</strong>
    </div>
  `;
}

function buildHolderPanel(tokenKey) {
  const rows = state.holders.get(tokenKey);
  const holderError = state.holderErrors.get(tokenKey);

  if (!rows) {
    return `
      <div class="empty-note ${holderError ? "empty-note--error" : ""}">
        ${holderError ? `Could not load entity breakdown: ${escapeHtml(holderError)}` : "Loading entity breakdown..."}
      </div>
    `;
  }

  if (!rows.length) {
    return '<div class="empty-note">No entity holders match the current filters.</div>';
  }

  return `
    <div class="holder-list">
      ${rows
        .map(
          (row) => {
            const isFavorite = state.favoriteEntities.some((name) => name.toLowerCase() === row.entityName.toLowerCase());
            return `
            <div class="holder-list__row">
              <button class="favorite-entity-button ${isFavorite ? "is-favorite" : ""}" type="button" data-favorite-entity="${escapeHtml(row.entityName)}" aria-label="${isFavorite ? "Remove" : "Add"} ${escapeHtml(row.entityName)} ${isFavorite ? "from" : "to"} favorites" aria-pressed="${isFavorite}">${isFavorite ? "★" : "☆"}</button>
              <span class="drilldown-entity">${escapeHtml(row.entityName)}</span>
              <span class="drilldown-balance">${escapeHtml(fmtUsd(row.balanceUsd))}</span>
            </div>
          `;
          },
        )
        .join("")}
    </div>
  `;
}

function buildDrilldownRows(tokenKey) {
  const row = state.rows.find((item) => item.tokenKey === tokenKey);
  const activeTab = state.activeDrilldownTab === "trend" ? "trend" : "holders";
  const title = row ? `${row.tokenSymbol} · ${getDisplayTokenName(row)}` : "Token Detail";
  const body = activeTab === "trend" ? buildScoreTrendPanel(tokenKey) : buildHolderPanel(tokenKey);

  return `
    <tr class="drilldown-row">
      <td colspan="9">
        <div class="drilldown-panel drilldown-detail">
          <div class="drilldown-detail__header">
            <div>
              <h3>${escapeHtml(title)}</h3>
              <div class="drilldown-tabs" role="tablist" aria-label="Token detail tabs">
                <button
                  type="button"
                  role="tab"
                  aria-selected="${activeTab === "holders"}"
                  data-drilldown-tab="holders"
                  class="${activeTab === "holders" ? "is-active" : ""}"
                >
                  Holders
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected="${activeTab === "trend"}"
                  data-drilldown-tab="trend"
                  class="${activeTab === "trend" ? "is-active" : ""}"
                >
                  Score Trend
                </button>
              </div>
            </div>
            ${buildDrilldownSummary(tokenKey)}
          </div>
          <div class="drilldown-detail__body">
            ${body}
          </div>
        </div>
      </td>
    </tr>
  `;
}

function renderTableDetailRail() {
  if (!els.tableDetailRail) return;
  const row = state.rows.find((item) => item.tokenKey === state.openTokenKey);
  if (!row) {
    els.tableDetailRail.innerHTML = `
      <div class="table-detail-rail__empty">
        <p class="eyebrow">Selected token</p>
        <h2>Inspect a holding</h2>
        <p>Choose a row to keep its score, capital footprint, holders and trend context beside the ranking.</p>
      </div>
    `;
    return;
  }

  const favorites = Array.isArray(row.favoriteEntityNames) ? row.favoriteEntityNames : [];
  const holderState = state.loadingHolders.has(row.tokenKey)
    ? "Loading holders…"
    : state.holders.has(row.tokenKey)
      ? `${state.holders.get(row.tokenKey).length} matching holders`
      : "Open the row to load holders";
  const trendState = state.loadingScoreHistory.has(row.tokenKey)
    ? "Loading trend…"
    : state.scoreHistory.has(row.tokenKey)
      ? `${state.scoreHistory.get(row.tokenKey).length} score snapshots`
      : "Open the row to load trend";

  els.tableDetailRail.innerHTML = `
    <div class="table-detail-rail__header">
      <div>
        <p class="eyebrow">Selected token</p>
        <h2>${escapeHtml(row.tokenSymbol)} <span>${escapeHtml(getDisplayTokenName(row))}</span></h2>
      </div>
      <strong class="table-detail-rail__score">${escapeHtml(fmtScore(row.score))}</strong>
    </div>
    <div class="table-detail-rail__metrics">
      <div><span>Holdings</span><strong>${escapeHtml(fmtUsd(row.holdingsUsd))}</strong></div>
      <div><span>SMW In</span><strong>${escapeHtml(String(row.smwIn))}</strong></div>
      <div><span>Market cap</span><strong>${escapeHtml(marketCapLabel(row))}</strong></div>
      <div><span>Liquidity</span><strong>${escapeHtml(fmtUsdOrDash(row.liquidityUsd))}</strong></div>
    </div>
    <div class="table-detail-rail__section">
      <span>Favorite entities</span>
      <p>${favorites.length ? escapeHtml(favorites.join(", ")) : "No favorite entity holds this token."}</p>
    </div>
    <div class="table-detail-rail__section">
      <span>Score inputs</span>
      <p>${escapeHtml(scoreMetadataGaps(row).length ? `Score uses defaults for ${scoreMetadataGaps(row).join(", ")}.` : "Market inputs available for this score.")}</p>
    </div>
    <div class="table-detail-rail__section">
      <span>Detail availability</span>
      <p>${escapeHtml(holderState)} · ${escapeHtml(trendState)}</p>
    </div>
    <p class="table-detail-rail__note">${escapeHtml(row.scoreVersion || "Current method")} attention points are relative, not USD or expected returns.${row.smwIn <= 1 && row.holdingsUsd < 10_000 ? " One holder below $10k is limited to 75k points." : ""} Open the row for holders and score trend.</p>
  `;
}

function renderTable() {
  const rows = getSortedRows(state.rows);
  const scoreMax = getMetricMax(state.rows, "score");
  const holdingsUsdMax = getMetricMax(state.rows, "holdingsUsd");
  const smwInMax = getMetricMax(state.rows, "smwIn");
  els.tableStatus.textContent = `${rows.length} rows`;
  updateSortButtons();

  if (!rows.length) {
    els.tableBody.innerHTML = `
        <tr>
        <td colspan="9">
          <div class="drilldown-panel">
            <div class="empty-note">No token rows match the current snapshot and filters.</div>
          </div>
        </td>
      </tr>
    `;
    renderTableDetailRail();
    return;
  }

  els.tableBody.innerHTML = rows
    .map((row) => {
      const isOpen = row.tokenKey === state.openTokenKey;
      const displayTokenName = getDisplayTokenName(row);
      const network = getMarketNetwork(row);
      const inferredTitle = "Chain matched from market data by exact contract. The holdings feed omitted the chain.";
      const networkBadge = network
        ? `<span class="network-badge" title="${escapeHtml(network.inferred ? inferredTitle : network.label)}">${escapeHtml(network.label)}</span>`
        : '<span class="chain-text">NA</span>';
      const marketCap = marketCapLabel(row);
      const marketCapText = row.marketCapEvidence?.status === "conflict" ? "NA" : marketCap;
      const copyButton = row.tokenAddress
        ? `
            <button
              class="copy-contract-button"
              type="button"
              data-copy-contract="${escapeHtml(row.tokenAddress)}"
              data-copy-symbol="${escapeHtml(row.tokenSymbol)}"
              aria-label="Copy ${escapeHtml(row.tokenSymbol)} contract"
              title="Copy contract"
            >
              <span class="copy-contract-button__icon" aria-hidden="true"></span>
            </button>
          `
        : "";
      return `
        <tr class="signal-row ${isOpen ? "is-open" : ""}" data-token-key="${escapeHtml(row.tokenKey)}">
          <td class="ticker-cell">
            <div class="ticker-stack">
              <div class="ticker-mainline">
                <span class="ticker-main">${escapeHtml(row.tokenSymbol)}</span>
                ${copyButton}
              </div>
            </div>
          </td>
          <td class="token-name-cell">
            <div class="token-cell">
              <strong title="${escapeHtml(displayTokenName)}">${escapeHtml(displayTokenName)}${row.favoriteEntityCount > 0 ? ` <span class="favorite-entity-count" title="${row.favoriteEntityCount} starred holder${row.favoriteEntityCount === 1 ? "" : "s"}">⭐${row.favoriteEntityCount > 1 ? `×${row.favoriteEntityCount}` : ""}</span>` : ""}</strong>
            </div>
          </td>
          <td class="metric-cell metric-cell--score">${buildMetricCell(row.score, scoreMax, fmtScore)}</td>
          <td class="signal-market-cap-cell" title="${escapeHtml(marketCap)}">${escapeHtml(marketCapText)}</td>
          <td class="signal-chain-cell">${networkBadge}</td>
          <td title="${escapeHtml(poolAgeTitle(row))}">${escapeHtml(fmtTokenAge(row.tokenAgeHours))}</td>
          <td class="metric-cell metric-cell--holdings" title="${escapeHtml(fmtUsd(row.holdingsUsd))}">${buildMetricCell(row.holdingsUsd, holdingsUsdMax, fmtUsd)}</td>
          <td class="metric-cell metric-cell--smw">${buildMetricCell(row.smwIn, smwInMax, String)}</td>
          <td>
            <button class="danger-button" type="button" data-blacklist-key="${escapeHtml(row.tokenKey)}" ${state.pendingBlacklistKeys.has(row.tokenKey) ? "disabled aria-busy=\"true\"" : ""}>
              ${state.pendingBlacklistKeys.has(row.tokenKey) ? "Hiding…" : "Blacklist"}
            </button>
          </td>
        </tr>
        ${
          isOpen
            ? buildDrilldownRows(row.tokenKey)
            : ""
        }
      `;
    })
    .join("");
  renderTableDetailRail();
}

async function loadSnapshots() {
  const payload = await fetchJson("/api/snapshots");
  state.snapshots = Array.isArray(payload.snapshots) ? payload.snapshots : [];

  const selectedSnapshot = state.snapshots.find((item) => item.id === state.selectedSnapshotId) || null;
  const selectedSnapshotIsEmptyFailure =
    selectedSnapshot?.status === "failed" && Number(selectedSnapshot.totalRows || 0) === 0;
  const selectedSnapshotMissingEvmCoverage =
    selectedSnapshot &&
    Number(selectedSnapshot.totalRows || 0) > 0 &&
    Number(selectedSnapshot.nonSolanaRows || 0) === 0 &&
    Number(payload.latest?.nonSolanaRows || 0) > 0;

  if (
    (!state.selectedSnapshotId || !selectedSnapshot || selectedSnapshotIsEmptyFailure || selectedSnapshotMissingEvmCoverage) &&
    payload.latest?.id
  ) {
    state.selectedSnapshotId = payload.latest.id;
  }
  renderSnapshots();
  updateSummary(state.snapshots.find((item) => item.id === state.selectedSnapshotId) || payload.latest || null);
}

async function loadOverview(options = {}) {
  const loadingLabel = options.loadingLabel || "Loading overview…";
  const successMessage = options.successMessage || "";
  const requestId = state.overviewRequestId + 1;
  state.overviewRequestId = requestId;
  state.overviewAbortController?.abort();
  const controller = new AbortController();
  state.overviewAbortController = controller;
  els.tableStatus.textContent = loadingLabel;

  if (!state.selectedSnapshotId) {
    state.rows = [];
    renderTable();
    if (state.overviewRequestId === requestId) {
      state.overviewAbortController = null;
      setOverviewAction(null);
    }
    return true;
  }

  const minBalanceUsd = Number(els.minBalanceInput.value || 111);
  const minSmwIn = Number(els.minSmwInput.value || 1);
  const minLiquidityUsd = 11111;
  const params = new URLSearchParams({
    snapshotId: String(state.selectedSnapshotId),
    minBalanceUsd: String(minBalanceUsd),
    minSmwIn: String(minSmwIn),
    minLiquidityUsd: String(minLiquidityUsd),
  });
  if (state.maxMarketCapUsd) {
    params.set("maxMarketCapUsd", String(state.maxMarketCapUsd));
  }
  try {
    const payload = await fetchJson(`/api/overview?${params.toString()}`, { signal: controller.signal });
    if (requestId !== state.overviewRequestId) return false;
    state.rows = Array.isArray(payload.rows) ? payload.rows : [];
    const marketCapConstraint = state.maxMarketCapUsd
      ? `Market cap < ${fmtUsd(state.maxMarketCapUsd)}; unknown market cap included`
      : "no market cap constraint";
    els.tableSubtitle.textContent = `Snapshot #${state.selectedSnapshotId} filtered at ${fmtUsd(minBalanceUsd)} minimum entity balance, SMW In >= ${minSmwIn}, verified liquidity >= ${fmtUsd(minLiquidityUsd)}, 24h volume >= ${fmtUsd(1000)}, 24h txns >= 11 when available, and ${marketCapConstraint}.`;
    renderTable();
    if (successMessage) setBanner(successMessage, "success");
    else if (els.statusBanner.textContent === loadingLabel) setBanner("");
    return true;
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") return false;
    if (requestId === state.overviewRequestId) {
      setBanner(error instanceof Error ? error.message : "Could not load overview.", "danger");
    }
    return false;
  } finally {
    if (requestId === state.overviewRequestId) {
      state.overviewAbortController = null;
      setOverviewAction(null);
    }
  }
}

async function loadHolders(tokenKey) {
  if (state.holders.has(tokenKey) || state.loadingHolders.has(tokenKey)) return;
  state.loadingHolders.add(tokenKey);
  state.holderErrors.delete(tokenKey);
  const minBalanceUsd = Number(els.minBalanceInput.value || 111);
  const params = new URLSearchParams({
    snapshotId: String(state.selectedSnapshotId),
    tokenKey,
    minBalanceUsd: String(minBalanceUsd),
  });
  try {
    const payload = await fetchJson(`/api/token-holders?${params.toString()}`);
    state.holders.set(tokenKey, Array.isArray(payload.rows) ? payload.rows : []);
  } catch (error) {
    state.holderErrors.set(tokenKey, error instanceof Error ? error.message : "Unexpected error");
  } finally {
    state.loadingHolders.delete(tokenKey);
    if (state.openTokenKey === tokenKey) renderTable();
  }
}

async function loadScoreHistory(tokenKey) {
  const requestedLimit = state.trendWindow === "all" ? null : Number(state.trendWindow || 10);
  const requestedSnapshotId = state.selectedSnapshotId;
  const cachedLimit = state.scoreHistoryLimits.get(tokenKey);
  if (
    state.scoreHistory.has(tokenKey) &&
    (cachedLimit === null || cachedLimit === requestedLimit)
  ) return;
  if (state.loadingScoreHistory.has(tokenKey)) return;
  state.loadingScoreHistory.add(tokenKey);
  state.scoreHistoryErrors.delete(tokenKey);
  const minBalanceUsd = Number(els.minBalanceInput.value || 111);
  const params = new URLSearchParams({
    tokenKey,
    minBalanceUsd: String(minBalanceUsd),
    snapshotId: String(requestedSnapshotId),
  });
  if (requestedLimit != null) params.set("limit", String(requestedLimit));
  try {
    const payload = await fetchJson(`/api/token-score-history?${params.toString()}`);
    if (state.selectedSnapshotId === requestedSnapshotId && Number(els.minBalanceInput.value || 111) === minBalanceUsd) {
      state.scoreHistory.set(tokenKey, Array.isArray(payload.rows) ? payload.rows : []);
      state.scoreHistoryLimits.set(tokenKey, requestedLimit);
    }
  } catch (error) {
    if (state.selectedSnapshotId === requestedSnapshotId) {
      state.scoreHistoryErrors.set(tokenKey, error instanceof Error ? error.message : "Unexpected error");
    }
  } finally {
    state.loadingScoreHistory.delete(tokenKey);
    if (state.openTokenKey === tokenKey) renderTable();
    const currentLimit = state.trendWindow === "all" ? null : Number(state.trendWindow || 10);
    if (state.openTokenKey === tokenKey && (currentLimit !== requestedLimit || state.selectedSnapshotId !== requestedSnapshotId || Number(els.minBalanceInput.value || 111) !== minBalanceUsd)) {
      void loadScoreHistory(tokenKey);
    }
  }
}

async function handleRefresh() {
  scanDialog.open();
  if (state.refreshStarting || state.refreshJob?.running) {
    void syncRefreshStatus({ silent: true }).catch(() => {});
    return;
  }
  state.refreshStarting = true;
  state.refreshError = "";
  renderRefreshActivity();
  try {
    // Check again server-side so a scheduled run or another device is reused.
    const current = await syncRefreshStatus({ silent: true });
    if (current?.running) return;
    const payload = await fetchJson("/api/refresh", { method: "POST" });
    state.refreshJob = payload.job || payload.currentJob || null;
    state.refreshError = "";
    stopRefreshPolling();
    startRefreshPolling();
  } catch (error) {
    // A rejected/uncertain dispatch must not be retried automatically.
    state.refreshError = error.message;
    setBanner(error.message, "danger");
  } finally {
    state.refreshStarting = false;
    renderRefreshActivity();
  }
}

async function handleCancel() {
  try {
    await fetchJson("/api/refresh/cancel", {
      method: "POST",
      headers: { "content-type": "application/json" },
    });
    setBanner("Cancel requested. Waiting for the running refresh to stop...", "warning");
    await syncRefreshStatus({ silent: true });
  } catch (error) {
    setBanner(error.message, "danger");
  }
}

document.addEventListener("click", async (event) => {
  const target = event.target;
  if (!(target instanceof HTMLElement)) return;

  const favoriteButton = target.closest("[data-favorite-entity]");
  if (favoriteButton instanceof HTMLElement) {
    event.stopPropagation();
    const entityName = favoriteButton.dataset.favoriteEntity?.trim();
    if (!entityName) return;
    const favoriteKey = entityName.toLowerCase();
    const existing = state.favoriteEntities.some((name) => name.toLowerCase() === favoriteKey);
    await setFavoriteEntities(existing
      ? state.favoriteEntities.filter((name) => name.toLowerCase() !== favoriteKey)
      : [...state.favoriteEntities, entityName]);
    return;
  }

  const removeFavoriteButton = target.closest("[data-remove-favorite]");
  if (removeFavoriteButton instanceof HTMLElement) {
    event.stopPropagation();
    const name = removeFavoriteButton.dataset.removeFavorite?.toLowerCase();
    if (!name) return;
    await setFavoriteEntities(state.favoriteEntities.filter((favorite) => favorite.toLowerCase() !== name));
    return;
  }

  const marketCapButton = target.closest("[data-market-cap-check]");
  if (marketCapButton instanceof HTMLElement) {
    event.stopPropagation();
    const tokenKey = marketCapButton.dataset.marketCapCheck;
    const row = state.rows.find(item => item.tokenKey === tokenKey);
    if (!row || pendingMarketCapChecks.has(tokenKey)) return;
    pendingMarketCapChecks.add(tokenKey); renderTable();
    try {
      const params = new URLSearchParams({ tokenAddress: row.tokenAddress, networkName: row.networkName });
      if (row.chainId != null) params.set("chainId", String(row.chainId));
      liveMarketCapChecks.set(tokenKey, await fetchJson(`/api/market-cap?${params}`));
    } catch (error) { liveMarketCapChecks.set(tokenKey, { error: error instanceof Error ? error.message : "Market-cap check unavailable" }); }
    finally { pendingMarketCapChecks.delete(tokenKey); renderTable(); }
    return;
  }

  const trendWindowButton = target.closest("[data-trend-window]");
  if (trendWindowButton instanceof HTMLElement) {
    event.stopPropagation();
    state.trendWindow = trendWindowButton.dataset.trendWindow === "all" ? "all" : 10;
    renderTable();
    if (state.activeDrilldownTab === "trend" && state.openTokenKey) {
      void loadScoreHistory(state.openTokenKey);
    }
    return;
  }

  const trendScaleButton = target.closest("[data-trend-scale]");
  if (trendScaleButton instanceof HTMLElement) {
    event.stopPropagation();
    state.trendScale = trendScaleButton.dataset.trendScale === "linear" ? "linear" : "log";
    renderTable();
    return;
  }

  const drilldownTabButton = target.closest("[data-drilldown-tab]");
  if (drilldownTabButton instanceof HTMLElement) {
    event.stopPropagation();
    state.activeDrilldownTab = drilldownTabButton.dataset.drilldownTab === "trend" ? "trend" : "holders";
    renderTable();
    if (state.activeDrilldownTab === "trend" && state.openTokenKey) {
      void loadScoreHistory(state.openTokenKey);
    }
    return;
  }

  const copyButton = target.closest("[data-copy-contract]");
  if (copyButton instanceof HTMLElement) {
    event.stopPropagation();
    const contract = copyButton.dataset.copyContract;
    const symbol = copyButton.dataset.copySymbol || "Token";
    if (!contract) return;
    try {
      await navigator.clipboard.writeText(contract);
      setBanner(`${symbol} contract copied to clipboard.`, "success");
    } catch (_error) {
      setBanner("Copy failed. Your browser blocked clipboard access.", "danger");
    }
    return;
  }

  const sortButton = target.closest("[data-sort-key]");
  if (sortButton instanceof HTMLElement) {
    const key = sortButton.dataset.sortKey;
    if (!key) return;
    if (state.sortKey === key) {
      state.sortDir = state.sortDir === "asc" ? "desc" : "asc";
    } else {
      state.sortKey = key;
      state.sortDir = "desc";
    }
    renderTable();
    return;
  }

  const blacklistButton = target.closest("[data-blacklist-key]");
  if (blacklistButton instanceof HTMLElement) {
    event.stopPropagation();
    const tokenKey = blacklistButton.dataset.blacklistKey;
    const row = state.rows.find((item) => item.tokenKey === tokenKey);
    if (!row || state.pendingBlacklistKeys.has(row.tokenKey)) return;
    const previousRows = state.rows.slice();
    state.pendingBlacklistKeys.add(row.tokenKey);
    state.rows = state.rows.filter((item) => item.tokenKey !== row.tokenKey);
    state.openTokenKey = null;
    state.holders.delete(row.tokenKey);
    state.scoreHistory.delete(row.tokenKey);
    state.scoreHistoryLimits.delete(row.tokenKey);
    state.holderErrors.delete(row.tokenKey);
    state.scoreHistoryErrors.delete(row.tokenKey);
    renderTable();
    setBanner(`Hiding ${row.tokenSymbol}…`, "warning");
    try {
      await fetchJson("/api/blacklist", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          tokenKey: row.tokenKey,
          tokenSymbol: row.tokenSymbol,
          tokenName: row.tokenName,
          networkName: row.networkName,
          chainId: row.chainId,
          tokenAddress: row.tokenAddress,
          reason: "Manual blacklist from dashboard",
        }),
      });
      setBanner(`${row.tokenSymbol} blacklisted. It will stay hidden until restored.`, "success");
    } catch (error) {
      state.rows = previousRows;
      setBanner(error instanceof Error ? error.message : "Could not blacklist token.", "danger");
    } finally {
      state.pendingBlacklistKeys.delete(row.tokenKey);
      renderTable();
    }
    return;
  }

  const row = target.closest("[data-token-key]");
  if (row instanceof HTMLElement) {
    const tokenKey = row.dataset.tokenKey;
    if (!tokenKey) return;
    const nextOpenTokenKey = state.openTokenKey === tokenKey ? null : tokenKey;
    const tokenChanged = nextOpenTokenKey && nextOpenTokenKey !== state.openTokenKey;
    state.openTokenKey = nextOpenTokenKey;
    if (tokenChanged) {
      state.activeDrilldownTab = "trend";
    }
    renderTable();
    if (state.openTokenKey === tokenKey) {
      void loadHolders(tokenKey);
      void loadScoreHistory(tokenKey);
    }
  }
});

function hideChartTooltip() {
  if (!els.chartTooltip) return;
  els.chartTooltip.hidden = true;
}

function showChartTooltip(dot, event) {
  if (!els.chartTooltip) return;
  const tokenKey = dot.getAttribute("data-chart-token-key");
  const snapshotId = Number(dot.getAttribute("data-chart-snapshot-id"));
  const points = state.scoreHistory.get(tokenKey) || [];
  const pointIndex = points.findIndex((point) => Number(point.snapshotId) === snapshotId);
  const point = points[pointIndex];
  if (!point) return;
  const deltaPct = getScoreDeltaPct(points[pointIndex - 1], point);
  const deltaClass = Number(deltaPct) > 0 ? "is-positive" : Number(deltaPct) < 0 ? "is-negative" : "";

  els.chartTooltip.innerHTML = `
    <div class="chart-tooltip__header">
      <strong>Snapshot #${escapeHtml(point.snapshotId)}${point.snapshotStatus && point.snapshotStatus !== "success" ? ` · ${escapeHtml(point.snapshotStatus)}` : ""}</strong>
      <span>${escapeHtml(fmtDate(getPointTime(point)))}</span>
    </div>
    <div class="chart-tooltip__score">
      <span>Score</span>
      <strong>${escapeHtml(fmtScore(point.score))}</strong>
    </div>
    <dl>
      <div><dt>Δ vs previous</dt><dd class="${deltaClass}">${escapeHtml(fmtDeltaPct(deltaPct))}</dd></div>
      <div><dt>Holdings</dt><dd>${escapeHtml(fmtUsd(point.holdingsUsd))}</dd></div>
      <div><dt>SMW In</dt><dd>${escapeHtml(point.smwIn)}</dd></div>
      <div><dt>Market Cap</dt><dd>${escapeHtml(fmtUsdOrDash(point.marketCap))}</dd></div>
    </dl>
  `;
  els.chartTooltip.hidden = false;

  const margin = 14;
  const rect = els.chartTooltip.getBoundingClientRect();
  const x = Math.min(window.innerWidth - rect.width - margin, Math.max(margin, event.clientX + margin));
  const y = Math.min(window.innerHeight - rect.height - margin, Math.max(margin, event.clientY + margin));
  els.chartTooltip.style.left = `${x}px`;
  els.chartTooltip.style.top = `${y}px`;
}

document.addEventListener("pointermove", (event) => {
  const target = event.target;
  if (!(target instanceof Element)) return;
  const dot = target.closest("[data-chart-snapshot-id]");
  if (dot) {
    showChartTooltip(dot, event);
  } else {
    hideChartTooltip();
  }
});

document.addEventListener("focusin", (event) => {
  const target = event.target;
  if (!(target instanceof Element) || !target.matches("[data-chart-snapshot-id]")) return;
  const rect = target.getBoundingClientRect();
  showChartTooltip(target, { clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2 });
});

document.addEventListener("focusout", hideChartTooltip);

els.refreshButton.addEventListener("click", handleRefresh);
els.cancelButton.addEventListener("click", handleCancel);
els.themeToggle?.addEventListener("click", () => {
  const nextTheme = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
  applyDashboardTheme(nextTheme, true);
});
function requestOverviewFromControl(loadingLabel, successMessage = "") {
  clearOpenRows();
  setBanner(loadingLabel, "warning");
  void loadOverview({ loadingLabel, successMessage });
}

els.snapshotSelect.addEventListener("change", () => {
  state.selectedSnapshotId = Number(els.snapshotSelect.value || 0) || null;
  updateSummary(state.snapshots.find((item) => item.id === state.selectedSnapshotId) || null);
  requestOverviewFromControl("Loading snapshot…");
});

els.minBalanceInput.addEventListener("change", () => {
  requestOverviewFromControl("Applying balance filter…");
});

els.minSmwInput.addEventListener("change", () => {
  requestOverviewFromControl("Applying SMW filter…");
});

els.applyMarketCapButton.addEventListener("click", () => {
  state.maxMarketCapUsd = parseMarketCapFilterInput();
  setOverviewAction("filter");
  requestOverviewFromControl("Applying market cap filter…", getMarketCapFilterMessage(state.maxMarketCapUsd));
});

els.resetMarketCapButton.addEventListener("click", () => {
  els.maxMarketCapInput.value = "";
  state.maxMarketCapUsd = null;
  setOverviewAction("reset");
  requestOverviewFromControl("Resetting market cap filter…", getMarketCapFilterMessage(state.maxMarketCapUsd));
});

els.maxMarketCapInput.addEventListener("keydown", (event) => {
  if (event.key !== "Enter") return;
  state.maxMarketCapUsd = parseMarketCapFilterInput();
  setOverviewAction("filter");
  requestOverviewFromControl("Applying market cap filter…", getMarketCapFilterMessage(state.maxMarketCapUsd));
});

function setInitialLoadingStage(activeStep) {
  const labels = {
    favorites: "Syncing favorite entities…",
    status: "Checking refresh status…",
    snapshots: "Loading snapshot history…",
    overview: "Preparing token holdings…",
  };
  const loadingSteps = ["favorites", "status", "snapshots", "overview"];
  Array.from(els.initialLoadingSteps.querySelectorAll("[data-loading-step]")).forEach((step, index) => {
    const isActive = step.dataset.loadingStep === activeStep;
    step.removeAttribute("aria-current");
    step.dataset.state = index < loadingSteps.indexOf(activeStep) ? "complete" : "pending";
    if (isActive) {
      step.setAttribute("aria-current", "step");
    }
  });
  els.initialLoadingCopy.textContent = labels[activeStep] || "Preparing your dashboard…";
  els.initialLoadingScreen.setAttribute("aria-label", `Loading your holdings. ${labels[activeStep] || "Preparing your dashboard…"}`);
}

async function loadInitialDashboard() {
  const shouldRestoreFocus = document.activeElement === els.initialLoadingRetry;
  els.initialLoadingScreen.hidden = false;
  els.initialLoadingScreen.setAttribute("aria-busy", "true");
  els.initialLoadingScreen.setAttribute("aria-label", "Loading your holdings.");
  els.initialLoadingTitle.textContent = "Loading your holdings";
  els.initialLoadingSteps.hidden = false;
  els.initialLoadingIndicator.hidden = false;
  els.initialLoadingRetry.hidden = true;
  els.initialLoadingRetry.disabled = true;
  setInitialLoadingStage("favorites");

  try {
    renderRefreshActivity();
    await Promise.all([syncFavoriteEntities(), loadSnapshots(), loadMarketRegime()]);
    setInitialLoadingStage("overview");
    const overviewLoaded = await loadOverview();
    if (!overviewLoaded) throw new Error("Could not load the token overview. Check your connection and try again.");
    els.initialLoadingScreen.hidden = true;
    els.initialLoadingScreen.setAttribute("aria-busy", "false");
    if (shouldRestoreFocus) els.refreshButton.focus();
    void syncRefreshStatus({ silent: true }).catch((error) => {
      setBanner(error instanceof Error ? error.message : "Could not load refresh status.", "warning");
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not load dashboard data.";
    els.initialLoadingTitle.textContent = "Holdings couldn’t load";
    els.initialLoadingCopy.textContent = `${message} Try again when your connection is ready.`;
    els.initialLoadingScreen.setAttribute("aria-label", `Holdings could not load. ${message}`);
    els.initialLoadingScreen.setAttribute("aria-busy", "false");
    els.initialLoadingSteps.hidden = true;
    els.initialLoadingIndicator.hidden = true;
    els.initialLoadingRetry.hidden = false;
    els.initialLoadingRetry.focus();
  } finally {
    els.initialLoadingRetry.disabled = false;
  }
}

async function init() {
  initialiseDashboardTheme();
  try {
    state.favoriteEntities = normalizeFavoriteNames(JSON.parse(localStorage.getItem(FAVORITES_CACHE_KEY) || "[]"));
  } catch {
    state.favoriteEntities = [];
  }
  renderFavoriteEntities();
  void loadInitialDashboard();
}

async function refreshFavoriteEntitiesOnReturn() {
  if (document.hidden || !els.initialLoadingScreen.hidden || state.savingFavorites) return;
  try {
    const payload = await fetchJson("/api/favorite-entities");
    const latest = normalizeFavoriteNames(payload.favoriteEntities);
    if (JSON.stringify(latest) === JSON.stringify(state.favoriteEntities)) return;
    applyFavoriteEntities(latest);
    renderTable();
    await loadOverview();
    if (state.openTokenKey && state.activeDrilldownTab === "trend") {
      void loadScoreHistory(state.openTokenKey);
    }
  } catch {
    els.favoriteEntityHelp.textContent = "Could not check favorite sync. Reload to retry.";
  }
}

els.addFavoriteEntityButton.addEventListener("click", () => void addFavoriteEntityFromInput());
els.favoriteEntityInput.addEventListener("keydown", (event) => {
  if (event.key !== "Enter") return;
  event.preventDefault();
  void addFavoriteEntityFromInput();
});

els.initialLoadingRetry.addEventListener("click", () => void loadInitialDashboard());
document.addEventListener("visibilitychange", () => void refreshFavoriteEntitiesOnReturn());
document.addEventListener("visibilitychange", () => {
  if (!document.hidden && els.initialLoadingScreen.hidden) {
    stopRefreshPolling();
    void syncRefreshStatus({ silent: true }).catch(() => {});
  }
});

// Resize only the open chart; avoid rerendering the entire holdings table.
globalThis.addEventListener?.("resize", () => {
  if (!state.openTokenKey || state.activeDrilldownTab !== "trend") return;
  const chart = document.querySelector(".score-chart");
  const points = state.scoreHistory.get(state.openTokenKey);
  if (chart && points?.length) chart.outerHTML = buildScoreChart(getVisibleTrendPoints(points), state.openTokenKey);
});

init();
