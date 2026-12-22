"use client";

import { Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { format } from "date-fns";
import type { HeroMeta, PowerQueryResult, PowerZone, RankItem } from "@/lib/hero-power-api";
import { computeProvinceMedian, isAnomalousProvinceRank } from "@/lib/hero-power-anomaly";
import { apiFetch } from "@/lib/client-fetch";
import { filterHeroesByQuery, resolveHeroQuery } from "@/lib/hero-match";
import { HeroPowerHistoryChart } from "@/components/hero-power-history-chart";
import { HeroPowerRanking } from "@/components/hero-power-ranking";
import { HeroPowerInsights } from "@/components/hero-power-insights";
import {
  type AnchorScope,
  buildHeroPowerUrl,
  clearTabReturnPosition,
  computeRestoredScrollTop,
  createHistoryEntryId,
  DEFAULT_INSIGHTS_FILTERS,
  DEFAULT_RANKING_FILTERS,
  findVisibleAnchorRow,
  type HeroPowerHistoryEntry,
  type HeroPowerInsightsFilters,
  type HeroPowerRankingFilters,
  loadTabReturnPosition,
  type PageTab,
  type PendingScrollRestore,
  pushHeroPowerHistory,
  type QueryLevelKey,
  replaceHeroPowerHistory,
  resolveEntrySnapshot,
  restoreSubListScroll,
  saveEntrySnapshot,
  saveTabReturnPosition,
} from "@/lib/hero-power-navigation";
import {
  estimateRequiredPeakScore,
  formatRequiredPeakTooltip,
  formatRequiredPeakValue,
  REQUIRED_PEAK_RULE_NOTE,
} from "@/lib/hero-power-peak";

const ZONES: { value: PowerZone; label: string }[] = [
  { value: "aqq", label: "安卓 QQ" },
  { value: "awx", label: "安卓 微信" },
  { value: "iqq", label: "iOS QQ" },
  { value: "iwx", label: "iOS 微信" },
];

function isPowerZone(value: unknown): value is PowerZone {
  return value === "aqq" || value === "awx" || value === "iqq" || value === "iwx";
}

const LEVEL_TABS = [
  { key: "province", label: "省标" },
  { key: "city", label: "市标" },
] as const;

const RECENT_KEY = "wzry-hero-power-recent";
const RECENT_MAX = 8;
const CHIP_LIMIT = 24;

type LevelKey = QueryLevelKey;

function filterByLevel(list: RankItem[], level: LevelKey) {
  return list
    .filter((r) => r.level === level)
    .slice()
    .sort((a, b) => a.rank - b.rank);
}

function rankingFiltersEqual(a: HeroPowerRankingFilters, b: HeroPowerRankingFilters): boolean {
  return (
    a.level === b.level &&
    a.period === b.period &&
    a.sort === b.sort &&
    a.province === b.province &&
    a.city === b.city &&
    a.search === b.search
  );
}

function insightsFiltersEqual(a: HeroPowerInsightsFilters, b: HeroPowerInsightsFilters): boolean {
  return (
    a.subTab === b.subTab &&
    a.level === b.level &&
    a.windowKey === b.windowKey &&
    a.alphaFilter === b.alphaFilter &&
    a.alphaSort === b.alphaSort &&
    a.alphaSearch === b.alphaSearch &&
    a.selectedProvince === b.selectedProvince
  );
}

function loadRecentIds(): string[] {
  try {
    const raw = localStorage.getItem(RECENT_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.map(String).filter(Boolean).slice(0, RECENT_MAX)
      : [];
  } catch {
    return [];
  }
}

function pushRecentId(ename: string) {
  const id = ename.trim();
  if (!id) return;
  const next = [id, ...loadRecentIds().filter((x) => x !== id)].slice(0, RECENT_MAX);
  localStorage.setItem(RECENT_KEY, JSON.stringify(next));
  return next;
}

function formatTime(iso: string | null | undefined) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return format(d, "MM-dd HH:mm");
}

function normalizeRegionKey(name: string) {
  return name
    .trim()
    .replace(/^中国/, "")
    .replace(/(特别行政区|壮族自治区|回族自治区|维吾尔自治区|自治区|省|市)$/, "");
}

function formatPower(value: number | null | undefined) {
  return value == null ? "—" : value.toLocaleString("zh-CN");
}

function parsePageTab(raw: string | null): PageTab {
  if (raw === "ranking") return "ranking";
  if (raw === "insights") return "insights";
  return "query";
}

function HeroPowerPageClient() {
  const searchParams = useSearchParams();
  const pageTab: PageTab = parsePageTab(searchParams.get("tab"));
  const urlZoneParam = searchParams.get("zone");
  const initialUrlZone = isPowerZone(urlZoneParam) ? urlZoneParam : null;
  const initialUrlHeroId = (searchParams.get("heroId") || "").trim();

  const [heroes, setHeroes] = useState<HeroMeta[]>([]);
  const [heroesError, setHeroesError] = useState("");
  const [heroQuery, setHeroQuery] = useState("");
  const [heroId, setHeroId] = useState(initialUrlHeroId);
  const [zone, setZone] = useState<PowerZone>(initialUrlZone ?? "aqq");
  const [zoneReady, setZoneReady] = useState(() => Boolean(initialUrlZone));
  const [honorProvince, setHonorProvince] = useState("");
  const [honorCity, setHonorCity] = useState("");
  const userPickedZoneRef = useRef(Boolean(initialUrlZone));
  const [level, setLevel] = useState<LevelKey>("province");
  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<PowerQueryResult | null>(null);
  const [regionFilter, setRegionFilter] = useState("");
  const [recentIds, setRecentIds] = useState<string[]>(loadRecentIds);

  const [rankingFilters, setRankingFilters] = useState<HeroPowerRankingFilters>(
    DEFAULT_RANKING_FILTERS,
  );
  const [insightsFilters, setInsightsFilters] = useState<HeroPowerInsightsFilters>(
    DEFAULT_INSIGHTS_FILTERS,
  );
  const [hasOpenedRanking, setHasOpenedRanking] = useState(() => pageTab === "ranking");
  const shouldMountRanking = hasOpenedRanking || pageTab === "ranking";
  const [hasOpenedInsights, setHasOpenedInsights] = useState(() => pageTab === "insights");
  const shouldMountInsights = hasOpenedInsights || pageTab === "insights";
  const [highlightedHeroId, setHighlightedHeroId] = useState<string | null>(null);
  const [highlightedInsightsAnchor, setHighlightedInsightsAnchor] = useState<{
    heroId: string;
    scope: AnchorScope;
  } | null>(null);
  const [returnSourceTab, setReturnSourceTab] = useState<"ranking" | "insights" | null>(null);
  const [rankingReadyTick, setRankingReadyTick] = useState(0);
  const [insightsReadyTick, setInsightsReadyTick] = useState(0);

  const activeEntryIdRef = useRef<string | null>(null);
  const isRestoringScrollRef = useRef(false);
  const pendingScrollRestoreRef = useRef<PendingScrollRestore | null>(null);
  const waitForRankingBaselineRef = useRef<number | null>(null);
  const waitForInsightsBaselineRef = useRef<number | null>(null);
  const scrollSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const queryResultCacheRef = useRef<Map<string, PowerQueryResult>>(new Map());
  const queryReqSeqRef = useRef(0);
  const rankingReadyTickRef = useRef(0);
  const insightsReadyTickRef = useRef(0);
  const latestStateRef = useRef({
    pageTab,
    zone,
    heroId,
    heroQuery,
    result,
    level,
    regionFilter,
    rankingFilters,
    insightsFilters,
    highlightedHeroId,
    highlightedInsightsAnchor,
  });

  useEffect(() => {
    latestStateRef.current = {
      pageTab,
      zone,
      heroId,
      heroQuery,
      result,
      level,
      regionFilter,
      rankingFilters,
      insightsFilters,
      highlightedHeroId,
      highlightedInsightsAnchor,
    };
  }, [
    pageTab,
    zone,
    heroId,
    heroQuery,
    result,
    level,
    regionFilter,
    rankingFilters,
    insightsFilters,
    highlightedHeroId,
    highlightedInsightsAnchor,
  ]);

  useEffect(() => {
    rankingReadyTickRef.current = rankingReadyTick;
  }, [rankingReadyTick]);

  useEffect(() => {
    insightsReadyTickRef.current = insightsReadyTick;
  }, [insightsReadyTick]);

  const cancelScrollSave = useCallback(() => {
    if (scrollSaveTimerRef.current !== null) {
      clearTimeout(scrollSaveTimerRef.current);
      scrollSaveTimerRef.current = null;
    }
  }, []);

  const buildSnapshotFromCurrent = useCallback(
    (
      entryId: string,
      overrides?: Partial<HeroPowerHistoryEntry>,
    ): HeroPowerHistoryEntry => {
      const s = latestStateRef.current;
      const tab = overrides?.tab ?? s.pageTab;
      const nextZone = overrides?.zone ?? s.zone;
      const base: HeroPowerHistoryEntry = {
        entryId,
        tab,
        zone: nextZone,
        scrollY: Math.max(
          0,
          Math.round(
            overrides?.scrollY ?? (typeof window !== "undefined" ? window.scrollY : 0),
          ),
        ),
      };
      if (tab === "ranking") {
        base.rankingFilters = overrides?.rankingFilters ?? s.rankingFilters;
        const anchorId =
          "anchorHeroId" in (overrides ?? {})
            ? overrides?.anchorHeroId
            : (s.highlightedHeroId ?? undefined);
        if (anchorId) {
          base.anchorHeroId = anchorId;
          base.anchorScope = overrides?.anchorScope ?? "ranking";
          if (typeof overrides?.anchorOffsetTop === "number" && Number.isFinite(overrides.anchorOffsetTop)) {
            base.anchorOffsetTop = Math.round(overrides.anchorOffsetTop);
          }
        }
      } else if (tab === "insights") {
        base.insightsFilters = overrides?.insightsFilters ?? s.insightsFilters;
        const anchorId =
          "anchorHeroId" in (overrides ?? {})
            ? overrides?.anchorHeroId
            : (s.highlightedInsightsAnchor?.heroId ?? undefined);
        if (anchorId) {
          base.anchorHeroId = anchorId;
          base.anchorScope =
            overrides?.anchorScope ?? s.highlightedInsightsAnchor?.scope ?? "insights-alpha";
          if (typeof overrides?.anchorOffsetTop === "number" && Number.isFinite(overrides.anchorOffsetTop)) {
            base.anchorOffsetTop = Math.round(overrides.anchorOffsetTop);
          }
          if (typeof overrides?.subListScrollTop === "number" && Number.isFinite(overrides.subListScrollTop)) {
            base.subListScrollTop = Math.max(0, Math.round(overrides.subListScrollTop));
          }
        }
      } else if (tab === "query") {
        const resolvedHeroId =
          "heroId" in (overrides ?? {})
            ? overrides?.heroId
            : s.result?.hero.ename || s.heroId || undefined;
        const resolvedHeroName =
          "heroName" in (overrides ?? {})
            ? overrides?.heroName
            : s.result?.hero.name || s.heroQuery || undefined;
        if (resolvedHeroId) base.heroId = resolvedHeroId;
        if (resolvedHeroName) base.heroName = resolvedHeroName;
        base.queryLevel = overrides?.queryLevel ?? s.level;
        base.regionFilter = overrides?.regionFilter ?? s.regionFilter;
      }
      return base;
    },
    [],
  );

  const handleRankingRowsReady = useCallback(() => {
    setRankingReadyTick((n) => n + 1);
  }, []);

  const handleInsightsRowsReady = useCallback(() => {
    setInsightsReadyTick((n) => n + 1);
  }, []);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const prev = window.history.scrollRestoration;
    window.history.scrollRestoration = "manual";
    return () => {
      window.history.scrollRestoration = prev;
    };
  }, []);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onScroll = () => {
      if (isRestoringScrollRef.current) return;
      if (scrollSaveTimerRef.current !== null) {
        clearTimeout(scrollSaveTimerRef.current);
      }
      scrollSaveTimerRef.current = setTimeout(() => {
        scrollSaveTimerRef.current = null;
        if (isRestoringScrollRef.current) return;
        const entryId = activeEntryIdRef.current;
        if (!entryId) return;
        const existing = resolveEntrySnapshot(window.history.state);
        const y = Math.max(0, Math.round(window.scrollY));
        const shouldKeepAnchor =
          existing?.entryId === entryId &&
          (existing.tab === "ranking" || existing.tab === "insights") &&
          existing.anchorHeroId &&
          Math.abs(y - existing.scrollY) <= 40;
        const snapshot = buildSnapshotFromCurrent(entryId, {
          scrollY: y,
          ...(shouldKeepAnchor
            ? {
                anchorHeroId: existing.anchorHeroId,
                anchorOffsetTop: existing.anchorOffsetTop,
                anchorScope: existing.anchorScope,
                subListScrollTop: existing.subListScrollTop,
              }
            : {
                anchorHeroId: undefined,
                anchorOffsetTop: undefined,
                anchorScope: undefined,
                subListScrollTop: undefined,
              }),
        });
        saveEntrySnapshot(snapshot);
      }, 60);
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      window.removeEventListener("scroll", onScroll);
      cancelScrollSave();
    };
  }, [buildSnapshotFromCurrent, cancelScrollSave]);

  useEffect(() => {
    let cancelled = false;
    apiFetch("/api/camp-auth")
      .then((res) => res.json())
      .then((json) => {
        if (cancelled) return;
        if (json.ok && json.data?.loggedIn) {
          if (isPowerZone(json.data.playerZone) && !userPickedZoneRef.current) {
            setZone(json.data.playerZone);
          }
          if (typeof json.data.honorProvince === "string") {
            setHonorProvince(json.data.honorProvince.trim());
          }
          if (typeof json.data.honorCity === "string") {
            setHonorCity(json.data.honorCity.trim());
          }
        }
      })
      .catch(() => {
        // Keep default aqq on failure
      })
      .finally(() => {
        if (!cancelled) setZoneReady(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  function selectZone(nextZone: PowerZone) {
    userPickedZoneRef.current = true;
    setZone(nextZone);
    if (pageTab === "ranking" && highlightedHeroId) {
      setHighlightedHeroId(null);
    }
  }

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await apiFetch("/api/hero-power/heroes");
        const json = await res.json();
        if (!json.ok) {
          if (!cancelled) setHeroesError(json.error || "加载英雄列表失败");
          return;
        }
        if (!cancelled) setHeroes(json.data.list as HeroMeta[]);
      } catch {
        if (!cancelled) setHeroesError("网络错误，无法加载英雄列表");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const filteredHeroes = useMemo(() => {
    const byId = new Map(heroes.map((h) => [h.ename, h]));
    const recent = recentIds.map((id) => byId.get(id)).filter((h): h is HeroMeta => Boolean(h));
    const q = heroQuery.trim();

    if (q) {
      const matched = filterHeroesByQuery(heroes, q);
      const recentMatched = recent.filter((h) => matched.some((m) => m.ename === h.ename));
      const rest = matched.filter((h) => !recentMatched.some((r) => r.ename === h.ename));
      return [...recentMatched, ...rest].slice(0, 36);
    }

    const recentSet = new Set(recent.map((h) => h.ename));
    const rest = heroes.filter((h) => !recentSet.has(h.ename));
    return [...recent, ...rest].slice(0, CHIP_LIMIT);
  }, [heroes, heroQuery, recentIds]);

  const selectedHero = useMemo(
    () => heroes.find((h) => h.ename === heroId) || null,
    [heroes, heroId],
  );

  const provinceMedian = useMemo(
    () => (result ? computeProvinceMedian(result.list) : null),
    [result],
  );

  const rows = useMemo(() => {
    if (!result) return [];
    const base = filterByLevel(result.list, level);
    const q = regionFilter.trim();
    if (!q) return base;
    return base.filter(
      (r) => r.address.includes(q) || (r.province ? r.province.includes(q) : false),
    );
  }, [result, level, regionFilter]);

  const executeQuery = useCallback(
    async (opts: {
      id: string;
      name: string;
      targetZone: PowerZone;
      forceRefresh: boolean;
      skipHistoryReplace?: boolean;
    }) => {
      userPickedZoneRef.current = true;
      const reqSeq = (queryReqSeqRef.current += 1);
      const entryIdAtStart = activeEntryIdRef.current;
      if (opts.forceRefresh) setRefreshing(true);
      else setLoading(true);
      setError("");
      try {
        const params = new URLSearchParams({ zone: opts.targetZone });
        if (opts.id) params.set("heroId", opts.id);
        else params.set("hero", opts.name);
        if (opts.forceRefresh) params.set("refresh", "1");

        const res = await apiFetch(`/api/hero-power/query?${params}`);
        const json = await res.json();
        if (reqSeq !== queryReqSeqRef.current) return;
        if (!json.ok) {
          setError(json.error || (opts.forceRefresh ? "刷新失败" : "查询失败"));
          if (!opts.forceRefresh) setResult(null);
          return;
        }
        const data = json.data as PowerQueryResult;
        if (data.hero.ename && data.zone.code) {
          queryResultCacheRef.current.set(`${data.hero.ename}:${data.zone.code}`, data);
        }
        setResult(data);
        if (data.hero.ename) setHeroId(data.hero.ename);
        if (data.hero.name) setHeroQuery(data.hero.name);
        if (data.hero.ename) {
          const next = pushRecentId(data.hero.ename);
          if (next) setRecentIds(next);
        }
        if (!opts.forceRefresh) setRegionFilter("");
        if (
          !opts.skipHistoryReplace &&
          typeof window !== "undefined" &&
          entryIdAtStart &&
          activeEntryIdRef.current === entryIdAtStart
        ) {
          const updatedEntry = buildSnapshotFromCurrent(entryIdAtStart, {
            tab: "query",
            zone: data.zone.code,
            heroId: data.hero.ename,
            heroName: data.hero.name,
            regionFilter: opts.forceRefresh ? latestStateRef.current.regionFilter : "",
          });
          saveEntrySnapshot(updatedEntry);
          replaceHeroPowerHistory(
            updatedEntry,
            buildHeroPowerUrl(window.location.pathname, {
              tab: "query",
              heroId: data.hero.ename,
              zone: data.zone.code,
            }),
          );
        }
      } catch {
        if (reqSeq !== queryReqSeqRef.current) return;
        setError("网络错误");
        if (!opts.forceRefresh) setResult(null);
      } finally {
        if (reqSeq === queryReqSeqRef.current) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [buildSnapshotFromCurrent],
  );

  useEffect(() => {
    if (typeof window === "undefined") return;
    let cancelled = false;

    const existing = resolveEntrySnapshot(window.history.state);
    if (existing && existing.entryId === activeEntryIdRef.current) {
      return;
    }

    if (existing) {
      activeEntryIdRef.current = existing.entryId;
      isRestoringScrollRef.current = true;
      void Promise.resolve().then(() => {
        if (cancelled) return;
        userPickedZoneRef.current = true;
        setZone(existing.zone);
        setZoneReady(true);

        if (existing.tab === "ranking") {
          const prev = latestStateRef.current;
          const nextFilters = existing.rankingFilters ?? DEFAULT_RANKING_FILTERS;
          const filtersChanged =
            prev.zone !== existing.zone || !rankingFiltersEqual(prev.rankingFilters, nextFilters);
          waitForRankingBaselineRef.current = filtersChanged
            ? rankingReadyTickRef.current
            : null;
          setHasOpenedRanking(true);
          if (existing.rankingFilters) {
            setRankingFilters(existing.rankingFilters);
          }
          setHighlightedHeroId(existing.anchorHeroId ?? null);
          pendingScrollRestoreRef.current = {
            tab: "ranking",
            scrollY: existing.scrollY,
            anchorHeroId: existing.anchorHeroId,
            anchorOffsetTop: existing.anchorOffsetTop,
          };
        } else if (existing.tab === "insights") {
          const prev = latestStateRef.current;
          const nextFilters = existing.insightsFilters ?? DEFAULT_INSIGHTS_FILTERS;
          const filtersChanged =
            prev.zone !== existing.zone ||
            !insightsFiltersEqual(prev.insightsFilters, nextFilters);
          waitForRankingBaselineRef.current = null;
          waitForInsightsBaselineRef.current = filtersChanged
            ? insightsReadyTickRef.current
            : null;
          setHasOpenedInsights(true);
          if (existing.insightsFilters) {
            setInsightsFilters(existing.insightsFilters);
          }
          setHighlightedInsightsAnchor(
            existing.anchorHeroId
              ? {
                  heroId: existing.anchorHeroId,
                  scope: existing.anchorScope ?? "insights-alpha",
                }
              : null,
          );
          clearTabReturnPosition("insights");
          pendingScrollRestoreRef.current = {
            tab: "insights",
            scrollY: existing.scrollY,
            anchorHeroId: existing.anchorHeroId,
            anchorOffsetTop: existing.anchorOffsetTop,
            anchorScope: existing.anchorScope ?? "insights-alpha",
            subListScrollTop: existing.subListScrollTop,
          };
        } else {
          if (existing.queryLevel) setLevel(existing.queryLevel);
          if (typeof existing.regionFilter === "string") {
            setRegionFilter(existing.regionFilter);
          }
          pendingScrollRestoreRef.current = {
            tab: "query",
            scrollY: existing.scrollY,
          };
          if (existing.heroId) {
            setHeroId(existing.heroId);
            if (existing.heroName) setHeroQuery(existing.heroName);
            const cached = queryResultCacheRef.current.get(
              `${existing.heroId}:${existing.zone}`,
            );
            if (cached) {
              queryReqSeqRef.current += 1;
              setResult(cached);
              setError("");
              setLoading(false);
              setRefreshing(false);
            } else {
              void executeQuery({
                id: existing.heroId,
                name: existing.heroName || "",
                targetZone: existing.zone,
                forceRefresh: false,
                skipHistoryReplace: true,
              });
            }
          }
        }
      });
      return () => {
        cancelled = true;
      };
    }

    const urlTab: PageTab = parsePageTab(searchParams.get("tab"));
    const urlHeroId = (searchParams.get("heroId") || "").trim();
    const urlZoneRaw = searchParams.get("zone");
    const urlZone = isPowerZone(urlZoneRaw) ? urlZoneRaw : null;
    const isFreshNavigation = activeEntryIdRef.current !== null;

    const freshEntry = buildSnapshotFromCurrent(createHistoryEntryId(), {
      tab: urlTab,
      zone: urlZone ?? latestStateRef.current.zone,
      scrollY: 0,
      heroId: urlTab === "query" ? urlHeroId || undefined : undefined,
      heroName: undefined,
      rankingFilters: urlTab === "ranking" ? latestStateRef.current.rankingFilters : undefined,
      anchorHeroId: undefined,
      anchorOffsetTop: undefined,
    });
    saveEntrySnapshot(freshEntry);
    replaceHeroPowerHistory(freshEntry);
    activeEntryIdRef.current = freshEntry.entryId;

    if (urlTab === "ranking" || urlTab === "insights" || isFreshNavigation || urlHeroId) {
      isRestoringScrollRef.current = isFreshNavigation;
      void Promise.resolve().then(() => {
        if (cancelled) return;
        if (urlZone) {
          userPickedZoneRef.current = true;
          setZone(urlZone);
          setZoneReady(true);
        }
        if (urlTab === "ranking") {
          setHasOpenedRanking(true);
        } else if (urlTab === "insights") {
          setHasOpenedInsights(true);
        } else if (urlHeroId) {
          setHeroId(urlHeroId);
          void executeQuery({
            id: urlHeroId,
            name: "",
            targetZone: urlZone ?? latestStateRef.current.zone,
            forceRefresh: false,
            skipHistoryReplace: true,
          });
        }
        if (isFreshNavigation) {
          pendingScrollRestoreRef.current = { tab: urlTab, scrollY: 0 };
        }
      });
    }

    return () => {
      cancelled = true;
    };
  }, [searchParams, buildSnapshotFromCurrent, executeQuery]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onPopState = (event: PopStateEvent) => {
      cancelScrollSave();
      isRestoringScrollRef.current = true;

      let target = resolveEntrySnapshot(event.state);
      if (!target) {
        const sp = new URLSearchParams(window.location.search);
        const urlTab: PageTab = parsePageTab(sp.get("tab"));
        const urlZoneRaw = sp.get("zone");
        const urlHeroId = (sp.get("heroId") || "").trim();
        const fallbackReturn =
          urlTab === "ranking" || urlTab === "insights"
            ? loadTabReturnPosition(urlTab)
            : null;
        target = {
          entryId: createHistoryEntryId(),
          tab: urlTab,
          zone:
            fallbackReturn?.zone ??
            (isPowerZone(urlZoneRaw) ? urlZoneRaw : latestStateRef.current.zone),
          scrollY: fallbackReturn?.scrollY ?? 0,
          ...(urlTab === "query" && urlHeroId ? { heroId: urlHeroId } : {}),
          ...(urlTab === "ranking"
            ? {
                rankingFilters:
                  fallbackReturn?.rankingFilters ?? latestStateRef.current.rankingFilters,
                anchorHeroId: fallbackReturn?.anchorHeroId,
                anchorOffsetTop: fallbackReturn?.anchorOffsetTop,
                anchorScope: fallbackReturn?.anchorScope ?? "ranking",
              }
            : {}),
          ...(urlTab === "insights"
            ? {
                insightsFilters:
                  fallbackReturn?.insightsFilters ?? latestStateRef.current.insightsFilters,
                anchorHeroId: fallbackReturn?.anchorHeroId,
                anchorOffsetTop: fallbackReturn?.anchorOffsetTop,
                anchorScope: fallbackReturn?.anchorScope ?? "insights-alpha",
                subListScrollTop: fallbackReturn?.subListScrollTop,
              }
            : {}),
        };
        saveEntrySnapshot(target);
        replaceHeroPowerHistory(target);
      }

      activeEntryIdRef.current = target.entryId;
      userPickedZoneRef.current = true;
      setZone(target.zone);
      setZoneReady(true);

      if (target.tab === "ranking") {
        queryReqSeqRef.current += 1;
        setLoading(false);
        setRefreshing(false);
        setReturnSourceTab(null);
        const prev = latestStateRef.current;
        const nextFilters = target.rankingFilters ?? prev.rankingFilters;
        const filtersChanged =
          prev.zone !== target.zone || !rankingFiltersEqual(prev.rankingFilters, nextFilters);
        waitForRankingBaselineRef.current = filtersChanged
          ? rankingReadyTickRef.current
          : null;
        waitForInsightsBaselineRef.current = null;
        setHasOpenedRanking(true);
        if (target.rankingFilters) {
          setRankingFilters(target.rankingFilters);
        }
        setHighlightedHeroId(target.anchorHeroId ?? null);
        clearTabReturnPosition("ranking");
        pendingScrollRestoreRef.current = {
          tab: "ranking",
          scrollY: target.scrollY,
          anchorHeroId: target.anchorHeroId,
          anchorOffsetTop: target.anchorOffsetTop,
          anchorScope: "ranking",
        };
      } else if (target.tab === "insights") {
        queryReqSeqRef.current += 1;
        setLoading(false);
        setRefreshing(false);
        setReturnSourceTab(null);
        const prev = latestStateRef.current;
        const nextFilters = target.insightsFilters ?? prev.insightsFilters;
        const filtersChanged =
          prev.zone !== target.zone || !insightsFiltersEqual(prev.insightsFilters, nextFilters);
        waitForRankingBaselineRef.current = null;
        waitForInsightsBaselineRef.current = filtersChanged
          ? insightsReadyTickRef.current
          : null;
        setHasOpenedInsights(true);
        if (target.insightsFilters) {
          setInsightsFilters(target.insightsFilters);
        }
        setHighlightedInsightsAnchor(
          target.anchorHeroId
            ? {
                heroId: target.anchorHeroId,
                scope: target.anchorScope ?? "insights-alpha",
              }
            : null,
        );
        clearTabReturnPosition("insights");
        pendingScrollRestoreRef.current = {
          tab: "insights",
          scrollY: target.scrollY,
          anchorHeroId: target.anchorHeroId,
          anchorOffsetTop: target.anchorOffsetTop,
          anchorScope: target.anchorScope ?? "insights-alpha",
          subListScrollTop: target.subListScrollTop,
        };
      } else {
        waitForRankingBaselineRef.current = null;
        if (target.queryLevel) setLevel(target.queryLevel);
        if (typeof target.regionFilter === "string") {
          setRegionFilter(target.regionFilter);
        }
        if (target.heroId) {
          setHeroId(target.heroId);
          if (target.heroName) setHeroQuery(target.heroName);
          const cached = queryResultCacheRef.current.get(`${target.heroId}:${target.zone}`);
          if (cached) {
            queryReqSeqRef.current += 1;
            setResult(cached);
            setError("");
            setLoading(false);
            setRefreshing(false);
          } else {
            void executeQuery({
              id: target.heroId,
              name: target.heroName || "",
              targetZone: target.zone,
              forceRefresh: false,
              skipHistoryReplace: true,
            });
          }
        } else {
          queryReqSeqRef.current += 1;
          setHeroId("");
          setHeroQuery("");
          setResult(null);
          setError("");
          setLoading(false);
          setRefreshing(false);
        }
        pendingScrollRestoreRef.current = {
          tab: "query",
          scrollY: target.scrollY,
        };
      }
    };

    window.addEventListener("popstate", onPopState);
    return () => {
      window.removeEventListener("popstate", onPopState);
    };
  }, [cancelScrollSave, executeQuery]);

  useLayoutEffect(() => {
    const pending = pendingScrollRestoreRef.current;
    if (!pending || pending.tab !== pageTab) return;

    if (pageTab === "ranking") {
      if (!zoneReady) return;
      if (
        waitForRankingBaselineRef.current !== null &&
        rankingReadyTick <= waitForRankingBaselineRef.current
      ) {
        return;
      }
      if (pending.anchorHeroId) {
        const visibleRow = findVisibleAnchorRow(pending.anchorHeroId, "ranking");
        const anyRow = document.querySelector("[data-ranking-hero-id]");
        if (!visibleRow && !anyRow && rankingReadyTick === 0) {
          return;
        }
      }
    } else if (pageTab === "insights") {
      if (!zoneReady) return;
      if (
        waitForInsightsBaselineRef.current !== null &&
        insightsReadyTick <= waitForInsightsBaselineRef.current
      ) {
        return;
      }
      if (pending.anchorHeroId) {
        const visibleRow = findVisibleAnchorRow(pending.anchorHeroId, pending.anchorScope);
        const anyRow = document.querySelector("[data-insights-hero-id]");
        if (!visibleRow && !anyRow && insightsReadyTick === 0) {
          return;
        }
      }
    } else if (loading && pending.scrollY > 0) {
      return;
    }

    pendingScrollRestoreRef.current = null;
    waitForRankingBaselineRef.current = null;
    waitForInsightsBaselineRef.current = null;

    restoreSubListScroll(pending.anchorScope, pending.subListScrollTop);
    const topNow = computeRestoredScrollTop(pending);
    window.scrollTo({ top: topNow, behavior: "instant" });

    let raf2 = 0;
    let settleTimer: ReturnType<typeof setTimeout> | null = null;
    const raf1 = window.requestAnimationFrame(() => {
      restoreSubListScroll(pending.anchorScope, pending.subListScrollTop);
      const topNext = computeRestoredScrollTop(pending);
      window.scrollTo({ top: topNext, behavior: "instant" });
      raf2 = window.requestAnimationFrame(() => {
        settleTimer = setTimeout(() => {
          restoreSubListScroll(pending.anchorScope, pending.subListScrollTop);
          window.scrollTo({
            top: computeRestoredScrollTop(pending),
            behavior: "instant",
          });
          isRestoringScrollRef.current = false;
        }, 60);
      });
    });

    return () => {
      window.cancelAnimationFrame(raf1);
      if (raf2) window.cancelAnimationFrame(raf2);
      if (settleTimer !== null) clearTimeout(settleTimer);
    };
  }, [pageTab, result, loading, rankingReadyTick, insightsReadyTick, zoneReady]);

  async function onQuery(e?: React.FormEvent) {
    e?.preventDefault();
    const name = heroQuery.trim();
    let id = heroId;
    if (!id && name) {
      const resolved = resolveHeroQuery(heroes, name);
      if (resolved) {
        id = resolved.ename;
        setHeroId(resolved.ename);
        setHeroQuery(resolved.name);
      } else {
        const candidates = filterHeroesByQuery(heroes, name);
        if (candidates.length > 1) {
          setError(`匹配到 ${candidates.length} 位英雄，请从下方点击选择`);
          return;
        }
        if (candidates.length === 0) {
          setError("未找到匹配英雄，请检查名称或拼音");
          return;
        }
      }
    }
    if (!id && !name) {
      setError("请选择或输入英雄");
      return;
    }
    await executeQuery({ id, name, targetZone: zone, forceRefresh: false });
  }

  async function onRefresh() {
    if (!result) return;
    await executeQuery({
      id: result.hero.ename,
      name: result.hero.name,
      targetZone: result.zone.code,
      forceRefresh: true,
    });
  }

  function switchTab(nextTab: PageTab) {
    if (nextTab === pageTab || typeof window === "undefined") return;
    cancelScrollSave();

    const leavingId = activeEntryIdRef.current ?? createHistoryEntryId();
    const leavingEntry = buildSnapshotFromCurrent(leavingId, {
      tab: pageTab,
      scrollY: window.scrollY,
      anchorHeroId: undefined,
      anchorOffsetTop: undefined,
      anchorScope: undefined,
      subListScrollTop: undefined,
    });
    saveEntrySnapshot(leavingEntry);
    replaceHeroPowerHistory(leavingEntry);

    if (nextTab === "ranking") setHasOpenedRanking(true);
    if (nextTab === "insights") setHasOpenedInsights(true);
    if (nextTab !== "query") setReturnSourceTab(null);

    const savedReturn =
      nextTab === "ranking" || nextTab === "insights"
        ? loadTabReturnPosition(nextTab)
        : null;

    const targetZone = savedReturn?.zone ?? zone;
    if (savedReturn && savedReturn.zone !== zone) {
      userPickedZoneRef.current = true;
      setZone(savedReturn.zone);
      setZoneReady(true);
    }

    if (nextTab === "ranking" && savedReturn) {
      const filtersChanged =
        savedReturn.zone !== latestStateRef.current.zone ||
        (savedReturn.rankingFilters != null &&
          !rankingFiltersEqual(
            latestStateRef.current.rankingFilters,
            savedReturn.rankingFilters,
          ));
      waitForRankingBaselineRef.current = filtersChanged
        ? rankingReadyTickRef.current
        : null;
      waitForInsightsBaselineRef.current = null;
      if (savedReturn.rankingFilters) {
        setRankingFilters(savedReturn.rankingFilters);
      }
      setHighlightedHeroId(savedReturn.anchorHeroId ?? null);
      clearTabReturnPosition("ranking");
    } else if (nextTab === "insights" && savedReturn) {
      const filtersChanged =
        savedReturn.zone !== latestStateRef.current.zone ||
        (savedReturn.insightsFilters != null &&
          !insightsFiltersEqual(
            latestStateRef.current.insightsFilters,
            savedReturn.insightsFilters,
          ));
      waitForRankingBaselineRef.current = null;
      waitForInsightsBaselineRef.current = filtersChanged
        ? insightsReadyTickRef.current
        : null;
      if (savedReturn.insightsFilters) {
        setInsightsFilters(savedReturn.insightsFilters);
      }
      setHighlightedInsightsAnchor(
        savedReturn.anchorHeroId
          ? {
              heroId: savedReturn.anchorHeroId,
              scope: savedReturn.anchorScope ?? "insights-alpha",
            }
          : null,
      );
      clearTabReturnPosition("insights");
    } else {
      waitForRankingBaselineRef.current = null;
      waitForInsightsBaselineRef.current = null;
    }

    const nextHeroId = nextTab === "query" ? result?.hero.ename || heroId || undefined : undefined;
    const nextEntry = buildSnapshotFromCurrent(createHistoryEntryId(), {
      tab: nextTab,
      zone: targetZone,
      scrollY: savedReturn?.scrollY ?? 0,
      heroId: nextHeroId,
      heroName:
        nextTab === "query" ? result?.hero.name || heroQuery || undefined : undefined,
      rankingFilters:
        nextTab === "ranking"
          ? (savedReturn?.rankingFilters ?? rankingFilters)
          : undefined,
      insightsFilters:
        nextTab === "insights"
          ? (savedReturn?.insightsFilters ?? insightsFilters)
          : undefined,
      anchorHeroId: savedReturn?.anchorHeroId,
      anchorOffsetTop: savedReturn?.anchorOffsetTop,
      anchorScope: savedReturn?.anchorScope,
      subListScrollTop: savedReturn?.subListScrollTop,
    });
    saveEntrySnapshot(nextEntry);

    activeEntryIdRef.current = nextEntry.entryId;
    pendingScrollRestoreRef.current = savedReturn
      ? {
          tab: nextTab,
          scrollY: savedReturn.scrollY,
          anchorHeroId: savedReturn.anchorHeroId,
          anchorOffsetTop: savedReturn.anchorOffsetTop,
          anchorScope: savedReturn.anchorScope,
          subListScrollTop: savedReturn.subListScrollTop,
        }
      : { tab: nextTab, scrollY: 0 };
    isRestoringScrollRef.current = true;

    pushHeroPowerHistory(
      nextEntry,
      buildHeroPowerUrl(window.location.pathname, {
        tab: nextTab,
        heroId: nextHeroId,
        zone: targetZone,
      }),
    );
  }

  function handleSelectFromRanking(
    hero: { ename: string; name: string },
    targetZone: PowerZone,
    anchor?: {
      offsetTop: number;
      scope?: AnchorScope;
      subListScrollTop?: number;
    },
  ) {
    if (typeof window === "undefined") return;
    cancelScrollSave();

    const leavingId = activeEntryIdRef.current ?? createHistoryEntryId();
    const leavingTab: "ranking" | "insights" =
      latestStateRef.current.pageTab === "insights" ? "insights" : "ranking";
    const resolvedScope: AnchorScope =
      anchor?.scope ?? (leavingTab === "ranking" ? "ranking" : "insights-alpha");
    const leavingEntry = buildSnapshotFromCurrent(leavingId, {
      tab: leavingTab,
      zone: targetZone,
      scrollY: window.scrollY,
      rankingFilters: leavingTab === "ranking" ? rankingFilters : undefined,
      insightsFilters: leavingTab === "insights" ? insightsFilters : undefined,
      anchorHeroId: hero.ename,
      anchorOffsetTop: anchor?.offsetTop,
      anchorScope: resolvedScope,
      subListScrollTop: anchor?.subListScrollTop,
    });
    saveEntrySnapshot(leavingEntry);
    replaceHeroPowerHistory(leavingEntry);

    // 同步持久化一份独立返回位置，确保点击顶部 Tab 或返回按钮同样恢复原位
    saveTabReturnPosition({
      tab: leavingTab,
      zone: targetZone,
      scrollY: window.scrollY,
      anchorHeroId: hero.ename,
      anchorOffsetTop: anchor?.offsetTop,
      anchorScope: resolvedScope,
      subListScrollTop: anchor?.subListScrollTop,
      rankingFilters: leavingTab === "ranking" ? rankingFilters : undefined,
      insightsFilters: leavingTab === "insights" ? insightsFilters : undefined,
      savedAt: Date.now(),
    });

    if (leavingTab === "ranking") {
      setHasOpenedRanking(true);
      setHighlightedHeroId(hero.ename);
    } else {
      setHasOpenedInsights(true);
      setHighlightedInsightsAnchor({ heroId: hero.ename, scope: resolvedScope });
    }
    setReturnSourceTab(leavingTab);

    const nextEntry = buildSnapshotFromCurrent(createHistoryEntryId(), {
      tab: "query",
      zone: targetZone,
      scrollY: 0,
      heroId: hero.ename,
      heroName: hero.name,
      queryLevel: level,
      regionFilter: "",
    });
    saveEntrySnapshot(nextEntry);

    activeEntryIdRef.current = nextEntry.entryId;
    waitForRankingBaselineRef.current = null;
    waitForInsightsBaselineRef.current = null;
    pendingScrollRestoreRef.current = { tab: "query", scrollY: 0 };
    isRestoringScrollRef.current = true;

    userPickedZoneRef.current = true;
    setHeroId(hero.ename);
    setHeroQuery(hero.name);
    setZone(targetZone);

    const cached = queryResultCacheRef.current.get(`${hero.ename}:${targetZone}`);
    if (cached) {
      setResult(cached);
      setError("");
    }

    pushHeroPowerHistory(
      nextEntry,
      buildHeroPowerUrl(window.location.pathname, {
        tab: "query",
        heroId: hero.ename,
        zone: targetZone,
      }),
    );
    void executeQuery({
      id: hero.ename,
      name: hero.name,
      targetZone,
      forceRefresh: false,
      skipHistoryReplace: true,
    });
  }

  function pickHero(h: HeroMeta) {
    setHeroId(h.ename);
    setHeroQuery(h.name);
  }

  const minRow = rows.length
    ? rows.reduce((best, r) => (r.rank < best.rank ? r : best))
    : null;
  const maxRow = rows.length
    ? rows.reduce((best, r) => (r.rank > best.rank ? r : best))
    : null;

  const recentSet = useMemo(() => new Set(recentIds), [recentIds]);
  const chipLabel = heroQuery.trim()
    ? "匹配英雄"
    : recentIds.length
      ? "最近搜索 / 常用英雄"
      : "常用英雄";

  const regionsTime = formatTime(result?.regionsFetchedAt);
  const nationalTime = formatTime(result?.nationalFetchedAt);
  const grandNationalTime = formatTime(result?.grandNationalFetchedAt);

  return (
    <div className="space-y-8">
      <section className="fade-in panel relative overflow-hidden px-5 py-8 sm:px-8">
        <div
          className="pointer-events-none absolute inset-0 opacity-35"
          style={{
            background:
              "radial-gradient(ellipse at 80% 20%, rgba(212,175,106,0.22), transparent 50%), radial-gradient(ellipse at 10% 90%, rgba(61,155,143,0.16), transparent 45%)",
          }}
        />
        <div className="relative">
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div>
              <h1
                className="text-3xl text-[var(--gold-bright)] sm:text-4xl"
                style={{ fontFamily: "var(--font-title), serif" }}
              >
                英雄战力
              </h1>
              <p className="mt-2 max-w-2xl text-sm text-[var(--muted)]">
                {pageTab === "query"
                  ? "查询指定英雄在各区服的大国标 / 小国标 / 省标 / 市标战力门槛，并查看定榜预测安全线与周内冲刺潮汐。"
                  : pageTab === "ranking"
                    ? "横向对比全英雄大国标 / 小国标 / 省标 / 市标门槛与往期定榜汇总趋势（大国标每月定榜保留 1 年，其余每周定榜保留 4 个月）。"
                    : "基于全英雄定榜与分省数据计算去通胀 Alpha 超额增速、34 省战区卷度 Z-score 与冷门捡漏矩阵。"}
              </p>
            </div>
            <div className="flex flex-wrap rounded-full border border-[var(--line)] bg-black/20 p-1">
              <button
                type="button"
                onClick={() => switchTab("query")}
                className={`rounded-full px-3.5 py-1.5 text-sm transition ${
                  pageTab === "query"
                    ? "bg-[var(--gold)] text-[#1a1408]"
                    : "text-[var(--muted)] hover:text-[var(--text)]"
                }`}
              >
                单英雄查询
              </button>
              <button
                type="button"
                onClick={() => switchTab("ranking")}
                className={`rounded-full px-3.5 py-1.5 text-sm transition ${
                  pageTab === "ranking"
                    ? "bg-[var(--gold)] text-[#1a1408]"
                    : "text-[var(--muted)] hover:text-[var(--text)]"
                }`}
              >
                全英雄战力榜
              </button>
              <button
                type="button"
                onClick={() => switchTab("insights")}
                className={`rounded-full px-3.5 py-1.5 text-sm transition ${
                  pageTab === "insights"
                    ? "bg-[var(--gold)] text-[#1a1408]"
                    : "text-[var(--muted)] hover:text-[var(--text)]"
                }`}
              >
                版本与战区分析
              </button>
            </div>
          </div>

          {pageTab === "query" && (
            <>
              <form onSubmit={onQuery} className="mt-6 grid gap-4 sm:grid-cols-[1fr_auto_auto]">
                <div>
                  <label className="label">英雄</label>
                  <input
                    className="input"
                    value={heroQuery}
                    onChange={(e) => {
                      setHeroQuery(e.target.value);
                      setHeroId("");
                    }}
                    placeholder="名称 / 拼音 / 首字母，如：赵云、zy"
                    list="hero-power-datalist"
                    autoComplete="off"
                  />
                  <datalist id="hero-power-datalist">
                    {heroes.map((h) => (
                      <option key={h.ename} value={h.name} />
                    ))}
                  </datalist>
                </div>
                <div>
                  <label className="label">区服</label>
                  <select
                    className="input min-w-36"
                    value={zone}
                    onChange={(e) => selectZone(e.target.value as PowerZone)}
                  >
                    {ZONES.map((z) => (
                      <option key={z.value} value={z.value}>
                        {z.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="flex items-end">
                  <button
                    className="btn btn-primary w-full sm:min-w-28"
                    disabled={loading || refreshing}
                  >
                    {loading ? "查询中…" : "查询战力"}
                  </button>
                </div>
              </form>

              {heroesError && <p className="mt-3 text-sm text-[var(--crimson)]">{heroesError}</p>}
              {error && <p className="mt-3 text-sm text-[var(--crimson)]">{error}</p>}

              {!heroesError && heroes.length > 0 && (
                <div className="mt-5">
                  <p className="mb-2 text-xs text-[var(--muted)]">{chipLabel} · 点击选择</p>
                  <div className="flex flex-wrap gap-2">
                    {filteredHeroes.map((h) => (
                      <button
                        key={h.ename}
                        type="button"
                        onClick={() => pickHero(h)}
                        className={`inline-flex items-center gap-2 rounded-full border px-2.5 py-1 text-xs transition ${
                          heroId === h.ename
                            ? "border-[var(--gold)] bg-[rgba(212,175,106,0.15)] text-[var(--gold-bright)]"
                            : recentSet.has(h.ename) && !heroQuery.trim()
                              ? "border-[rgba(61,155,143,0.45)] text-[var(--text)]"
                              : "border-[var(--line)] text-[var(--muted)] hover:border-[var(--gold)] hover:text-[var(--text)]"
                        }`}
                      >
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img src={h.avatar} alt="" className="h-5 w-5 rounded-full object-cover" />
                        {h.name}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </section>

      <div className={pageTab === "ranking" ? "" : "hidden"}>
        {!zoneReady ? (
          <section className="panel px-5 py-8 text-center text-sm text-[var(--muted)]">
            正在加载全英雄战力榜…
          </section>
        ) : shouldMountRanking ? (
          <HeroPowerRanking
            zone={zone}
            filters={rankingFilters}
            onFiltersChange={(next) => {
              setRankingFilters(next);
              if (highlightedHeroId) setHighlightedHeroId(null);
            }}
            onZoneChange={selectZone}
            onSelectHero={handleSelectFromRanking}
            active={pageTab === "ranking"}
            highlightedHeroId={highlightedHeroId}
            onRowsReady={handleRankingRowsReady}
          />
        ) : null}
      </div>

      <div className={pageTab === "insights" ? "" : "hidden"}>
        {!zoneReady ? (
          <section className="panel px-5 py-8 text-center text-sm text-[var(--muted)]">
            正在加载版本与战区分析…
          </section>
        ) : shouldMountInsights ? (
          <HeroPowerInsights
            zone={zone}
            filters={insightsFilters}
            onFiltersChange={(next) => {
              setInsightsFilters(next);
              if (highlightedInsightsAnchor) setHighlightedInsightsAnchor(null);
            }}
            onZoneChange={selectZone}
            honorProvince={honorProvince}
            onSelectHero={(hero, targetZone, anchor) =>
              handleSelectFromRanking(hero, targetZone, anchor)
            }
            active={pageTab === "insights"}
            highlightedHeroId={highlightedInsightsAnchor?.heroId ?? null}
            highlightedScope={highlightedInsightsAnchor?.scope ?? null}
            onRowsReady={handleInsightsRowsReady}
          />
        ) : null}
      </div>

      <div className={pageTab === "query" ? "space-y-8" : "hidden"}>
        {!result && heroId && (
          <HeroPowerHistoryChart
            key={`${heroId}-${zone}-standalone`}
            heroId={heroId}
            zone={zone}
            active={pageTab === "query"}
          />
        )}

        {result && (
          <section className="fade-in space-y-4">
              <div className="panel flex flex-wrap items-center gap-4 px-5 py-4">
                {result.hero.avatar && (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={result.hero.avatar}
                    alt={result.hero.name}
                    className="h-14 w-14 rounded-xl object-cover ring-1 ring-[var(--line)]"
                  />
                )}
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-xl text-[var(--gold-bright)]">{result.hero.name}</h2>
                    {result.hero.title && (
                      <span className="text-sm text-[var(--muted)]">{result.hero.title}</span>
                    )}
                    <span className="rounded-full border border-[rgba(212,175,106,0.45)] bg-[rgba(212,175,106,0.12)] px-2.5 py-0.5 text-xs font-medium text-[var(--gold-bright)]">
                      {result.zone.system} {result.zone.platform}
                    </span>
                  </div>
                  <p className="mt-1 text-sm text-[var(--muted)]">
                    {selectedHero || result.hero.ename ? `ID ${result.hero.ename}` : ""}
                  </p>
                  <p className="mt-0.5 text-xs text-[var(--muted)]">
                    {[
                      regionsTime ? `省/市更新 ${regionsTime}` : "",
                      nationalTime ? `小国标更新 ${nationalTime}` : "",
                      grandNationalTime ? `大国标更新 ${grandNationalTime}` : "",
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </p>
                </div>
                <div className="grid w-full grid-cols-2 gap-4 text-sm sm:w-auto sm:flex sm:items-center sm:gap-6">
                  <div className="min-w-0 sm:text-right">
                    <div className="text-[var(--muted)]">大国标门槛</div>
                    <div className="text-lg font-semibold tabular-nums text-[var(--gold-bright)]">
                      {formatPower(result.grandNationalPower)}
                    </div>
                    <div
                      className="truncate text-[11px] tabular-nums text-[var(--teal)]"
                      title={formatRequiredPeakTooltip(result.grandNationalPower)}
                    >
                      需巅峰 {formatRequiredPeakValue(result.grandNationalPower)}
                    </div>
                    <div className="truncate text-xs text-[var(--muted)]">全国前 10</div>
                  </div>
                  <div className="min-w-0 sm:text-right">
                    <div className="text-[var(--muted)]">小国标门槛</div>
                    <div className="text-lg font-semibold tabular-nums text-[var(--gold-bright)]">
                      {formatPower(result.nationalPower)}
                    </div>
                    <div
                      className="truncate text-[11px] tabular-nums text-[var(--teal)]"
                      title={formatRequiredPeakTooltip(result.nationalPower)}
                    >
                      需巅峰 {formatRequiredPeakValue(result.nationalPower)}
                    </div>
                    <div className="truncate text-xs text-[var(--muted)]">全国前 100</div>
                  </div>
                  <div className="min-w-0 sm:text-right">
                    <div className="text-[var(--muted)]">本页最低</div>
                    <div className="text-lg tabular-nums text-[var(--teal)]">
                      {formatPower(minRow?.rank)}
                    </div>
                    <div
                      className="truncate text-[11px] tabular-nums text-[var(--muted)]"
                      title={formatRequiredPeakTooltip(minRow?.rank)}
                    >
                      需巅峰 {formatRequiredPeakValue(minRow?.rank)}
                    </div>
                    <div className="truncate text-xs text-[var(--muted)] sm:max-w-[10rem]" title={minRow?.address}>
                      {minRow?.address || "—"}
                    </div>
                  </div>
                  <div className="min-w-0 sm:text-right">
                    <div className="text-[var(--muted)]">本页最高</div>
                    <div className="text-lg tabular-nums text-[var(--gold-bright)]">
                      {formatPower(maxRow?.rank)}
                    </div>
                    <div
                      className="truncate text-[11px] tabular-nums text-[var(--muted)]"
                      title={formatRequiredPeakTooltip(maxRow?.rank)}
                    >
                      需巅峰 {formatRequiredPeakValue(maxRow?.rank)}
                    </div>
                    <div className="truncate text-xs text-[var(--muted)] sm:max-w-[10rem]" title={maxRow?.address}>
                      {maxRow?.address || "—"}
                    </div>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {returnSourceTab && (
                    <button
                      type="button"
                      className="btn btn-ghost !px-3 !py-1.5 text-xs"
                      onClick={() => switchTab(returnSourceTab)}
                    >
                      ← 返回{returnSourceTab === "ranking" ? "全英雄战力榜" : "版本与战区分析"}
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn btn-ghost !px-3 !py-1.5 text-xs"
                    onClick={onRefresh}
                    disabled={refreshing || loading}
                  >
                    {refreshing ? "刷新中…" : "刷新数据"}
                  </button>
                </div>
              </div>

              {result.hero.ename && (
                <HeroPowerHistoryChart
                  key={`${result.hero.ename}-${result.zone.code}`}
                  heroId={result.hero.ename}
                  zone={result.zone.code}
                  active={pageTab === "query"}
                />
              )}

              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex w-full gap-2 sm:w-auto">
                  {LEVEL_TABS.map((tab) => (
                    <button
                      key={tab.key}
                      type="button"
                      onClick={() => setLevel(tab.key)}
                      className={`flex-1 rounded-full px-4 py-1.5 text-sm transition sm:flex-none ${
                        level === tab.key
                          ? "bg-[var(--gold)] text-[#1a1408]"
                          : "border border-[var(--line)] text-[var(--muted)] hover:text-[var(--text)]"
                      }`}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>
                <input
                  className="input sm:max-w-xs"
                  value={regionFilter}
                  onChange={(e) => setRegionFilter(e.target.value)}
                  placeholder={level === "city" ? "筛选城市或省份，如：广东、深圳" : "筛选地区，如：广东"}
                />
              </div>

              <div className="panel overflow-hidden">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--line)] px-4 py-3 sm:px-5">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="text-sm font-medium text-[var(--text)]">
                      {result.hero.name} · {level === "province" ? "省标战力榜" : "市标战力榜"}
                    </h3>
                    <span className="rounded-full border border-[rgba(212,175,106,0.45)] bg-[rgba(212,175,106,0.12)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--gold-bright)]">
                      {result.zone.system} {result.zone.platform}
                    </span>
                  </div>
                  <span className="text-xs text-[var(--muted)] tabular-nums">
                    共 {rows.length} 个{level === "province" ? "省份" : "城市"}
                  </span>
                </div>
                <div className="space-y-3 p-3 sm:hidden">
                  {rows.length === 0 ? (
                    <div className="py-8 text-center text-[var(--muted)]">暂无数据</div>
                  ) : (
                    rows.map((row, i) => {
                      const isMyHonorRegion =
                        level === "province"
                          ? Boolean(
                              honorProvince &&
                                normalizeRegionKey(row.address) ===
                                  normalizeRegionKey(honorProvince),
                            )
                          : Boolean(
                              honorCity &&
                                normalizeRegionKey(row.address) ===
                                  normalizeRegionKey(honorCity) &&
                                (!honorProvince ||
                                  !row.province ||
                                  normalizeRegionKey(row.province) ===
                                    normalizeRegionKey(honorProvince)),
                            );
                      const isSuspicious =
                        level === "province" &&
                        !row.verifiedAt &&
                        isAnomalousProvinceRank(row.rank, provinceMedian);
                      const peakEst = estimateRequiredPeakScore(row.rank);
                      return (
                        <div
                          key={`mobile-${row.adcode || row.address}-${row.rank}`}
                          className="rounded-2xl border border-[var(--line)] bg-black/15 p-4"
                        >
                          <div className="flex items-start justify-between gap-3">
                            <div className="min-w-0">
                              <div className="text-xs text-[var(--muted)]">地区</div>
                              <div className="mt-1 flex flex-wrap items-center gap-2 break-words text-lg font-semibold text-[var(--text)]">
                                <span>{row.address}</span>
                                {level === "city" && row.province && (
                                  <span className="text-xs font-normal text-[var(--muted)]">
                                    {row.province}
                                  </span>
                                )}
                                {isMyHonorRegion && (
                                  <span className="rounded-full border border-[rgba(212,175,106,0.45)] bg-[rgba(212,175,106,0.12)] px-2 py-0.5 text-[10px] font-normal text-[var(--gold-bright)]">
                                    我的战区
                                  </span>
                                )}
                                {isSuspicious && (
                                  <span className="rounded-full border border-amber-400/40 bg-amber-500/15 px-2 py-0.5 text-[10px] font-normal text-amber-300">
                                    疑似未同步
                                  </span>
                                )}
                                {level === "province" && row.verifiedAt && (
                                  <span
                                    className="rounded-full border border-[rgba(61,155,143,0.45)] bg-[rgba(61,155,143,0.12)] px-2 py-0.5 text-[10px] font-normal text-[var(--teal)]"
                                    title={`已于 ${formatTime(row.verifiedAt)} 校验实时榜`}
                                  >
                                    已校验
                                  </span>
                                )}
                              </div>
                            </div>
                            <span className="chip shrink-0">#{i + 1}</span>
                          </div>
                          <div className="mt-4 grid grid-cols-2 gap-3 rounded-xl bg-black/20 p-3">
                            <div>
                              <div className="text-xs text-[var(--muted)]">战力门槛</div>
                              <div className="mt-1 text-xl font-semibold tabular-nums text-[var(--gold-bright)]">
                                {formatPower(row.rank)}
                              </div>
                            </div>
                            <div title={formatRequiredPeakTooltip(row.rank)}>
                              <div className="text-xs text-[var(--muted)]">
                                需巅峰分（满表现6100）
                              </div>
                              <div
                                className={`mt-1 flex items-baseline gap-1.5 text-xl font-semibold tabular-nums ${
                                  peakEst && !peakEst.noPeakRequired
                                    ? "text-[var(--teal)]"
                                    : "text-[var(--muted)]"
                                }`}
                              >
                                <span>{formatRequiredPeakValue(row.rank)}</span>
                                {peakEst && !peakEst.noPeakRequired && (
                                  <span className="text-xs font-normal text-[var(--muted)]">
                                    {Math.round(peakEst.requiredCoefficientPct)}%
                                  </span>
                                )}
                              </div>
                            </div>
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
                <table className="w-full text-left text-sm max-sm:hidden">
                  <thead>
                    <tr className="border-b border-[var(--line)] text-[var(--muted)]">
                      <th className="px-4 py-3 font-medium">#</th>
                      <th className="px-4 py-3 font-medium">地区</th>
                      <th className="px-4 py-3 font-medium">战力门槛</th>
                      <th className="px-4 py-3 font-medium" title={REQUIRED_PEAK_RULE_NOTE}>
                        需巅峰分（满表现6100）
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.length === 0 ? (
                      <tr>
                        <td
                          colSpan={4}
                          className="px-4 py-8 text-center text-[var(--muted)]"
                        >
                          暂无数据
                        </td>
                      </tr>
                    ) : (
                      rows.map((row, i) => {
                        const isMyHonorRegion =
                          level === "province"
                            ? Boolean(
                                honorProvince &&
                                  normalizeRegionKey(row.address) ===
                                    normalizeRegionKey(honorProvince),
                              )
                            : Boolean(
                                honorCity &&
                                  normalizeRegionKey(row.address) ===
                                    normalizeRegionKey(honorCity) &&
                                  (!honorProvince ||
                                    !row.province ||
                                    normalizeRegionKey(row.province) ===
                                      normalizeRegionKey(honorProvince)),
                              );
                        const isSuspicious =
                          level === "province" &&
                          !row.verifiedAt &&
                          isAnomalousProvinceRank(row.rank, provinceMedian);
                        const peakEst = estimateRequiredPeakScore(row.rank);
                        return (
                          <tr
                            key={`${row.adcode || row.address}-${row.rank}`}
                            className="border-b border-[var(--line)]/60 last:border-0"
                          >
                            <td className="px-4 py-2.5 text-[var(--muted)]">{i + 1}</td>
                            <td className="px-4 py-2.5">
                              <div className="flex flex-wrap items-center gap-2">
                                <span>{row.address}</span>
                                {level === "city" && row.province && (
                                  <span className="text-xs text-[var(--muted)]">
                                    {row.province}
                                  </span>
                                )}
                                {isMyHonorRegion && (
                                  <span className="rounded-full border border-[rgba(212,175,106,0.45)] bg-[rgba(212,175,106,0.12)] px-2 py-0.5 text-[11px] text-[var(--gold-bright)]">
                                    我的战区
                                  </span>
                                )}
                                {isSuspicious && (
                                  <span className="rounded-full border border-amber-400/40 bg-amber-500/15 px-2 py-0.5 text-[11px] text-amber-300">
                                    疑似未同步
                                  </span>
                                )}
                                {level === "province" && row.verifiedAt && (
                                  <span
                                    className="rounded-full border border-[rgba(61,155,143,0.45)] bg-[rgba(61,155,143,0.12)] px-2 py-0.5 text-[11px] text-[var(--teal)]"
                                    title={`已于 ${formatTime(row.verifiedAt)} 校验实时榜`}
                                  >
                                    已校验
                                  </span>
                                )}
                              </div>
                            </td>
                            <td className="px-4 py-2.5 font-medium tabular-nums text-[var(--gold-bright)]">
                              {formatPower(row.rank)}
                            </td>
                            <td
                              className="px-4 py-2.5 tabular-nums"
                              title={formatRequiredPeakTooltip(row.rank)}
                            >
                              {peakEst ? (
                                <div className="flex items-baseline gap-1.5">
                                  <span
                                    className={
                                      peakEst.noPeakRequired
                                        ? "text-[var(--muted)]"
                                        : "font-medium text-[var(--teal)]"
                                    }
                                  >
                                    {peakEst.noPeakRequired ? "≤1200" : peakEst.peakScore}
                                  </span>
                                  {!peakEst.noPeakRequired && (
                                    <span className="text-[11px] text-[var(--muted)]">
                                      {Math.round(peakEst.requiredCoefficientPct)}%
                                    </span>
                                  )}
                                </div>
                              ) : (
                                <span className="text-[var(--muted)]">—</span>
                              )}
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </section>
          )}
      </div>
    </div>
  );
}

export default function HeroPowerPage() {
  return (
    <Suspense
      fallback={
        <div className="panel px-5 py-8 text-center text-sm text-[var(--muted)]">
          正在加载英雄战力…
        </div>
      }
    >
      <HeroPowerPageClient />
    </Suspense>
  );
}
