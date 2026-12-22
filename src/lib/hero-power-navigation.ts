import type { PowerZone } from "@/lib/hero-power-api";

export type PageTab = "query" | "ranking" | "insights";
export type RankingLevel = "grand_national" | "national" | "province" | "city";
export type RankingSort = "desc" | "asc";
export type QueryLevelKey = "province" | "city";

export type HeroPowerRankingFilters = {
  level: RankingLevel;
  period: string;
  sort: RankingSort;
  province: string;
  city: string;
  search: string;
};

export const DEFAULT_RANKING_FILTERS: HeroPowerRankingFilters = {
  level: "province",
  period: "live",
  sort: "desc",
  province: "",
  city: "",
  search: "",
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
  anchorHeroId?: string;
  anchorOffsetTop?: number;
};

export type PendingScrollRestore = {
  tab: PageTab;
  scrollY: number;
  anchorHeroId?: string;
  anchorOffsetTop?: number;
};

const HISTORY_STATE_KEY = "wzryHeroPower";
const SNAPSHOTS_STORAGE_KEY = "wzry-hero-power-history-snapshots";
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
  if (typeof obj.anchorHeroId === "string" && obj.anchorHeroId.trim()) {
    entry.anchorHeroId = obj.anchorHeroId.trim();
  }
  if (typeof obj.anchorOffsetTop === "number" && Number.isFinite(obj.anchorOffsetTop)) {
    entry.anchorOffsetTop = Math.round(obj.anchorOffsetTop);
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

function escapeAttrValue(value: string): string {
  if (typeof CSS !== "undefined" && typeof CSS.escape === "function") {
    return CSS.escape(value);
  }
  return value.replace(/["\\]/g, "\\$&");
}

export function findVisibleRankingRow(heroId: string): HTMLElement | null {
  if (typeof document === "undefined" || !heroId) return null;
  const selector = `[data-ranking-hero-id="${escapeAttrValue(heroId)}"]`;
  const nodes = document.querySelectorAll<HTMLElement>(selector);
  for (const node of nodes) {
    if (node.getBoundingClientRect().height > 0) {
      return node;
    }
  }
  return null;
}

export function computeRestoredScrollTop(opts: {
  scrollY: number;
  anchorHeroId?: string;
  anchorOffsetTop?: number;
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
    const el = findVisibleRankingRow(opts.anchorHeroId);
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
