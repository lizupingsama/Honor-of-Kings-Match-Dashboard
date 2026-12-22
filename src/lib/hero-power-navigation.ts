import type { PowerZone } from "@/lib/hero-power-api";

export type PageTab = "query" | "ranking" | "insights";
export type RankingLevel = "grand_national" | "national" | "province" | "city";
export type RankingSort = "desc" | "asc";
export type QueryLevelKey = "province" | "city";

export type InsightsSubTab = "alpha" | "provinces";
export type InsightsLevel = "grand_national" | "national" | "province" | "city";
export type InsightsAlphaWindow = "1w" | "2w" | "4w";
export type InsightsAlphaFilter = "all" | "riser" | "faller";
export type InsightsAlphaSort = "alpha_desc" | "alpha_asc" | "rank_delta" | "raw_delta";
export type AnchorScope =
  | "ranking"
  | "insights-alpha"
  | "insights-bargains"
  | "insights-arbitrage";

export type HeroPowerRankingFilters = {
  level: RankingLevel;
  period: string;
  sort: RankingSort;
  province: string;
  city: string;
  search: string;
};

export type HeroPowerInsightsFilters = {
  subTab: InsightsSubTab;
  level: InsightsLevel;
  windowKey: InsightsAlphaWindow;
  alphaFilter: InsightsAlphaFilter;
  alphaSort: InsightsAlphaSort;
  alphaSearch: string;
  selectedProvince: string;
};

export const DEFAULT_RANKING_FILTERS: HeroPowerRankingFilters = {
  level: "province",
  period: "live",
  sort: "desc",
  province: "",
  city: "",
  search: "",
};

export const DEFAULT_INSIGHTS_FILTERS: HeroPowerInsightsFilters = {
  subTab: "alpha",
  level: "province",
  windowKey: "1w",
  alphaFilter: "all",
  alphaSort: "alpha_desc",
  alphaSearch: "",
  selectedProvince: "",
};

export type HeroPowerHistoryEntry = {
  entryId: string;
  tab: PageTab;
  zone: PowerZone;
  scrollY: number;
  heroId?: string;
  heroName?: string;
  queryLevel?: QueryLevelKey;
  regionFilter?: string;
  rankingFilters?: HeroPowerRankingFilters;
  insightsFilters?: HeroPowerInsightsFilters;
  anchorHeroId?: string;
  anchorOffsetTop?: number;
  anchorScope?: AnchorScope;
  subListScrollTop?: number;
};

export type PendingScrollRestore = {
  tab: PageTab;
  scrollY: number;
  anchorHeroId?: string;
  anchorOffsetTop?: number;
  anchorScope?: AnchorScope;
  subListScrollTop?: number;
};

export type TabReturnPosition = {
  tab: "ranking" | "insights";
  zone: PowerZone;
  scrollY: number;
  anchorHeroId?: string;
  anchorOffsetTop?: number;
  anchorScope?: AnchorScope;
  subListScrollTop?: number;
  rankingFilters?: HeroPowerRankingFilters;
  insightsFilters?: HeroPowerInsightsFilters;
  savedAt: number;
};

const HISTORY_STATE_KEY = "wzryHeroPower";
const SNAPSHOTS_STORAGE_KEY = "wzry-hero-power-history-snapshots";
const TAB_RETURN_KEY_PREFIX = "wzry-hero-power-tab-return:";
const TAB_RETURN_TTL_MS = 30 * 60 * 1000;
const MAX_SNAPSHOTS = 40;

function isPowerZone(value: unknown): value is PowerZone {
  return value === "aqq" || value === "awx" || value === "iqq" || value === "iwx";
}

function isPageTab(value: unknown): value is PageTab {
  return value === "query" || value === "ranking" || value === "insights";
}

function isRankingLevel(value: unknown): value is RankingLevel {
  return (
    value === "grand_national" ||
    value === "national" ||
    value === "province" ||
    value === "city"
  );
}

function isRankingSort(value: unknown): value is RankingSort {
  return value === "desc" || value === "asc";
}

function isQueryLevelKey(value: unknown): value is QueryLevelKey {
  return value === "province" || value === "city";
}

function isInsightsSubTab(value: unknown): value is InsightsSubTab {
  return value === "alpha" || value === "provinces";
}

function isInsightsAlphaWindow(value: unknown): value is InsightsAlphaWindow {
  return value === "1w" || value === "2w" || value === "4w";
}

function isInsightsAlphaFilter(value: unknown): value is InsightsAlphaFilter {
  return value === "all" || value === "riser" || value === "faller";
}

function isInsightsAlphaSort(value: unknown): value is InsightsAlphaSort {
  return (
    value === "alpha_desc" ||
    value === "alpha_asc" ||
    value === "rank_delta" ||
    value === "raw_delta"
  );
}

function isAnchorScope(value: unknown): value is AnchorScope {
  return (
    value === "ranking" ||
    value === "insights-alpha" ||
    value === "insights-bargains" ||
    value === "insights-arbitrage"
  );
}

function normalizeRankingFilters(raw: unknown): HeroPowerRankingFilters | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const obj = raw as Record<string, unknown>;
  if (!isRankingLevel(obj.level) || !isRankingSort(obj.sort)) return undefined;
  return {
    level: obj.level,
    period: typeof obj.period === "string" && obj.period ? obj.period : "live",
    sort: obj.sort,
    province: typeof obj.province === "string" ? obj.province : "",
    city: typeof obj.city === "string" ? obj.city : "",
    search: typeof obj.search === "string" ? obj.search : "",
  };
}

function normalizeInsightsFilters(raw: unknown): HeroPowerInsightsFilters | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const obj = raw as Record<string, unknown>;
  return {
    subTab: isInsightsSubTab(obj.subTab) ? obj.subTab : DEFAULT_INSIGHTS_FILTERS.subTab,
    level: isRankingLevel(obj.level) ? obj.level : DEFAULT_INSIGHTS_FILTERS.level,
    windowKey: isInsightsAlphaWindow(obj.windowKey)
      ? obj.windowKey
      : DEFAULT_INSIGHTS_FILTERS.windowKey,
    alphaFilter: isInsightsAlphaFilter(obj.alphaFilter)
      ? obj.alphaFilter
      : DEFAULT_INSIGHTS_FILTERS.alphaFilter,
    alphaSort: isInsightsAlphaSort(obj.alphaSort)
      ? obj.alphaSort
      : DEFAULT_INSIGHTS_FILTERS.alphaSort,
    alphaSearch: typeof obj.alphaSearch === "string" ? obj.alphaSearch : "",
    selectedProvince: typeof obj.selectedProvince === "string" ? obj.selectedProvince : "",
  };
}

function normalizeHistoryEntry(raw: unknown): HeroPowerHistoryEntry | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.entryId !== "string" || !obj.entryId.trim()) return null;
  if (!isPageTab(obj.tab) || !isPowerZone(obj.zone)) return null;

  const entry: HeroPowerHistoryEntry = {
    entryId: obj.entryId,
    tab: obj.tab,
    zone: obj.zone,
    scrollY:
      typeof obj.scrollY === "number" && Number.isFinite(obj.scrollY)
        ? Math.max(0, Math.round(obj.scrollY))
        : 0,
  };

  if (typeof obj.heroId === "string" && obj.heroId.trim()) {
    entry.heroId = obj.heroId.trim();
  }
  if (typeof obj.heroName === "string") {
    entry.heroName = obj.heroName;
  }
  if (isQueryLevelKey(obj.queryLevel)) {
    entry.queryLevel = obj.queryLevel;
  }
  if (typeof obj.regionFilter === "string") {
    entry.regionFilter = obj.regionFilter;
  }
  const rankingFilters = normalizeRankingFilters(obj.rankingFilters);
  if (rankingFilters) {
    entry.rankingFilters = rankingFilters;
  }
  const insightsFilters = normalizeInsightsFilters(obj.insightsFilters);
  if (insightsFilters) {
    entry.insightsFilters = insightsFilters;
  }
  if (typeof obj.anchorHeroId === "string" && obj.anchorHeroId.trim()) {
    entry.anchorHeroId = obj.anchorHeroId.trim();
  }
  if (typeof obj.anchorOffsetTop === "number" && Number.isFinite(obj.anchorOffsetTop)) {
    entry.anchorOffsetTop = Math.round(obj.anchorOffsetTop);
  }
  if (isAnchorScope(obj.anchorScope)) {
    entry.anchorScope = obj.anchorScope;
  }
  if (typeof obj.subListScrollTop === "number" && Number.isFinite(obj.subListScrollTop)) {
    entry.subListScrollTop = Math.max(0, Math.round(obj.subListScrollTop));
  }
  return entry;
}

export function createHistoryEntryId(): string {
  return `hp_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

export function buildHeroPowerUrl(
  pathname: string,
  opts: { tab: PageTab; heroId?: string; zone?: PowerZone },
): string {
  const base = pathname || "/hero-power";
  if (opts.tab === "ranking") {
    return `${base}?tab=ranking`;
  }
  if (opts.tab === "insights") {
    const params = new URLSearchParams();
    params.set("tab", "insights");
    if (opts.zone) params.set("zone", opts.zone);
    return `${base}?${params.toString()}`;
  }
  const heroId = opts.heroId?.trim();
  if (!heroId) {
    return base;
  }
  const params = new URLSearchParams();
  params.set("heroId", heroId);
  if (opts.zone) {
    params.set("zone", opts.zone);
  }
  return `${base}?${params.toString()}`;
}

export function readHistoryEntry(state: unknown): HeroPowerHistoryEntry | null {
  if (!state || typeof state !== "object") return null;
  const candidate = (state as Record<string, unknown>)[HISTORY_STATE_KEY];
  return normalizeHistoryEntry(candidate);
}

type StoredSnapshotMap = {
  order: string[];
  entries: Record<string, HeroPowerHistoryEntry>;
};

function readSnapshotMap(): StoredSnapshotMap {
  if (typeof window === "undefined") return { order: [], entries: {} };
  try {
    const raw = window.sessionStorage.getItem(SNAPSHOTS_STORAGE_KEY);
    if (!raw) return { order: [], entries: {} };
    const parsed = JSON.parse(raw) as Partial<StoredSnapshotMap>;
    const order = Array.isArray(parsed.order)
      ? parsed.order.filter((id): id is string => typeof id === "string" && Boolean(id))
      : [];
    const entries: Record<string, HeroPowerHistoryEntry> = {};
    if (parsed.entries && typeof parsed.entries === "object") {
      for (const [k, v] of Object.entries(parsed.entries)) {
        const normalized = normalizeHistoryEntry(v);
        if (normalized) entries[k] = normalized;
      }
    }
    return { order, entries };
  } catch {
    return { order: [], entries: {} };
  }
}

export function saveEntrySnapshot(entry: HeroPowerHistoryEntry): void {
  if (typeof window === "undefined") return;
  try {
    const map = readSnapshotMap();
    const order = [...map.order.filter((id) => id !== entry.entryId), entry.entryId];
    const entries: Record<string, HeroPowerHistoryEntry> = {
      ...map.entries,
      [entry.entryId]: entry,
    };
    while (order.length > MAX_SNAPSHOTS) {
      const oldest = order.shift();
      if (oldest) delete entries[oldest];
    }
    window.sessionStorage.setItem(
      SNAPSHOTS_STORAGE_KEY,
      JSON.stringify({ order, entries } satisfies StoredSnapshotMap),
    );
  } catch {
    // Ignore storage quota or privacy-mode errors.
  }
}

export function loadEntrySnapshot(entryId: string): HeroPowerHistoryEntry | null {
  if (!entryId || typeof window === "undefined") return null;
  const map = readSnapshotMap();
  return map.entries[entryId] ?? null;
}

export function resolveEntrySnapshot(historyState: unknown): HeroPowerHistoryEntry | null {
  const fromHistory = readHistoryEntry(historyState);
  if (!fromHistory) return null;
  const stored = loadEntrySnapshot(fromHistory.entryId);
  if (!stored) return fromHistory;
  return {
    ...fromHistory,
    ...stored,
    entryId: fromHistory.entryId,
  };
}

export function pushHeroPowerHistory(entry: HeroPowerHistoryEntry, url: string): void {
  if (typeof window === "undefined") return;
  // Pass a fresh plain object without __NA/_N so Next.js 16 copies internal state
  // and keeps useSearchParams() synchronized with the pushed URL.
  window.history.pushState({ [HISTORY_STATE_KEY]: entry }, "", url);
}

export function replaceHeroPowerHistory(entry: HeroPowerHistoryEntry, url?: string): void {
  if (typeof window === "undefined") return;
  // Pass a fresh plain object without __NA/_N so Next.js 16 preserves internal state.
  // Omit the url argument when only updating state metadata to avoid extra router transitions.
  if (url !== undefined) {
    window.history.replaceState({ [HISTORY_STATE_KEY]: entry }, "", url);
  } else {
    window.history.replaceState({ [HISTORY_STATE_KEY]: entry }, "");
  }
}

export function saveTabReturnPosition(pos: TabReturnPosition): void {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.setItem(
      `${TAB_RETURN_KEY_PREFIX}${pos.tab}`,
      JSON.stringify(pos),
    );
  } catch {
    // Ignore storage quota or privacy-mode errors.
  }
}

export function loadTabReturnPosition(
  tab: "ranking" | "insights",
): TabReturnPosition | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.sessionStorage.getItem(`${TAB_RETURN_KEY_PREFIX}${tab}`);
    if (!raw) return null;
    const obj = JSON.parse(raw) as Record<string, unknown>;
    if (obj.tab !== tab || !isPowerZone(obj.zone)) return null;
    const savedAt = typeof obj.savedAt === "number" ? obj.savedAt : 0;
    if (!Number.isFinite(savedAt) || Date.now() - savedAt > TAB_RETURN_TTL_MS) {
      window.sessionStorage.removeItem(`${TAB_RETURN_KEY_PREFIX}${tab}`);
      return null;
    }
    const pos: TabReturnPosition = {
      tab,
      zone: obj.zone,
      scrollY:
        typeof obj.scrollY === "number" && Number.isFinite(obj.scrollY)
          ? Math.max(0, Math.round(obj.scrollY))
          : 0,
      savedAt,
    };
    if (typeof obj.anchorHeroId === "string" && obj.anchorHeroId.trim()) {
      pos.anchorHeroId = obj.anchorHeroId.trim();
    }
    if (typeof obj.anchorOffsetTop === "number" && Number.isFinite(obj.anchorOffsetTop)) {
      pos.anchorOffsetTop = Math.round(obj.anchorOffsetTop);
    }
    if (isAnchorScope(obj.anchorScope)) {
      pos.anchorScope = obj.anchorScope;
    }
    if (typeof obj.subListScrollTop === "number" && Number.isFinite(obj.subListScrollTop)) {
      pos.subListScrollTop = Math.max(0, Math.round(obj.subListScrollTop));
    }
    const rankingFilters = normalizeRankingFilters(obj.rankingFilters);
    if (rankingFilters) pos.rankingFilters = rankingFilters;
    const insightsFilters = normalizeInsightsFilters(obj.insightsFilters);
    if (insightsFilters) pos.insightsFilters = insightsFilters;
    return pos;
  } catch {
    return null;
  }
}

export function clearTabReturnPosition(tab: "ranking" | "insights"): void {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.removeItem(`${TAB_RETURN_KEY_PREFIX}${tab}`);
  } catch {
    // Ignore storage errors.
  }
}

function escapeAttrValue(value: string): string {
  if (typeof CSS !== "undefined" && typeof CSS.escape === "function") {
    return CSS.escape(value);
  }
  return value.replace(/["\\]/g, "\\$&");
}

export function findVisibleAnchorRow(
  heroId: string,
  anchorScope?: AnchorScope,
): HTMLElement | null {
  if (typeof document === "undefined" || !heroId) return null;
  const escapedId = escapeAttrValue(heroId);
  const selector =
    anchorScope && anchorScope.startsWith("insights-")
      ? `[data-insights-list="${escapeAttrValue(anchorScope)}"][data-insights-hero-id="${escapedId}"]`
      : `[data-ranking-hero-id="${escapedId}"]`;
  const nodes = document.querySelectorAll<HTMLElement>(selector);
  for (const node of nodes) {
    if (node.getBoundingClientRect().height > 0) {
      return node;
    }
  }
  return null;
}

export function findVisibleRankingRow(heroId: string): HTMLElement | null {
  return findVisibleAnchorRow(heroId, "ranking");
}

export function restoreSubListScroll(
  anchorScope?: AnchorScope,
  scrollTop?: number,
): void {
  if (
    typeof document === "undefined" ||
    !anchorScope ||
    !anchorScope.startsWith("insights-") ||
    typeof scrollTop !== "number" ||
    !Number.isFinite(scrollTop)
  ) {
    return;
  }
  const el = document.querySelector<HTMLElement>(
    `[data-insights-scroll-container="${escapeAttrValue(anchorScope)}"]`,
  );
  if (el) {
    el.scrollTop = Math.max(0, Math.round(scrollTop));
  }
}

export function computeRestoredScrollTop(opts: {
  scrollY: number;
  anchorHeroId?: string;
  anchorOffsetTop?: number;
  anchorScope?: AnchorScope;
  currentScrollY?: number;
  viewportHeight?: number;
  anchorRectTop?: number | null;
}): number {
  const currentScrollY =
    opts.currentScrollY ?? (typeof window !== "undefined" ? window.scrollY : 0);
  const viewportHeight =
    opts.viewportHeight ?? (typeof window !== "undefined" ? window.innerHeight : 0);

  let rectTop: number | null = opts.anchorRectTop !== undefined ? opts.anchorRectTop : null;
  if (opts.anchorRectTop === undefined && opts.anchorHeroId) {
    const el = findVisibleAnchorRow(opts.anchorHeroId, opts.anchorScope);
    rectTop = el ? el.getBoundingClientRect().top : null;
  }

  if (typeof rectTop === "number" && Number.isFinite(rectTop)) {
    if (typeof opts.anchorOffsetTop === "number" && Number.isFinite(opts.anchorOffsetTop)) {
      return Math.max(0, Math.round(currentScrollY + rectTop - opts.anchorOffsetTop));
    }
    return Math.max(0, Math.round(currentScrollY + rectTop - viewportHeight * 0.35));
  }

  return Math.max(0, Math.round(Number.isFinite(opts.scrollY) ? opts.scrollY : 0));
}
