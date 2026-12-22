"use client";

import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import dynamic from "next/dynamic";
import { OverviewBar } from "@/components/overview-bar";
import { HeroGrid } from "@/components/hero-grid";
import { MatchTable } from "@/components/match-table";
import { PlayerLikeButton } from "@/components/player-like-button";
import { PlayerAvatar } from "@/components/player-avatar";
import { CampQrLogin } from "@/components/camp-qr-login";
import { apiFetch } from "@/lib/client-fetch";

// recharts 体积大，按需加载，避免打进首屏 bundle
const chartLoading = () => (
  <div className="flex h-full min-h-24 items-center justify-center text-xs text-zinc-500">
    图表加载中…
  </div>
);
const RankChart = dynamic(
  () => import("@/components/rank-chart").then((mod) => mod.RankChart),
  { ssr: false, loading: chartLoading },
);
const ScoreTrendChart = dynamic(
  () => import("@/components/score-trend-chart").then((mod) => mod.ScoreTrendChart),
  { ssr: false, loading: chartLoading },
);
const PlayerDiagnosticsCard = dynamic(
  () =>
    import("@/components/player-diagnostics-card").then(
      (mod) => mod.PlayerDiagnosticsCard,
    ),
  { ssr: false, loading: chartLoading },
);

type DashData = {
  player: {
    gameNickname: string;
    campId: string;
    area: string;
    gameAvatarUrl?: string | null;
    currentRank?: string | null;
    currentStars?: number;
    rankScore?: number;
    peakRating?: number;
    peakScore?: number;
    seasonGames?: number;
    seasonWins?: number;
    winRate?: number;
    mvpCount?: number;
    goldCount?: number;
    lastSyncAt?: string | null;
    lastSyncError?: string | null;
    battleHidden?: boolean;
    likeCount?: number;
  };
  matches: Array<{
    id: string;
    playedAt: string;
    modeName?: string | null;
    mode: string;
    heroName: string;
    heroIcon?: string | null;
    result: string;
    kills: number;
    deaths: number;
    assists: number;
    score?: number | null;
    evaluate?: string | null;
    medal?: string | null;
    medalIcon?: string | null;
    mvp?: boolean;
    mvpType?: string | null;
    mvpIcon?: string | null;
    gold?: boolean;
    economy?: number | null;
    economyPct?: number | null;
    damage?: number | null;
    damagePct?: number | null;
    takenDamage?: number | null;
    takenDamagePct?: number | null;
    joinPct?: number | null;
    equips?: Array<{
      equipId: number;
      equipIcon: string;
      equipName: string;
    }> | null;
  }>;
  heroStats: Array<{
    heroName: string;
    heroIcon?: string | null;
    combatPower?: number | null;
    games: number;
    wins: number;
    winRate: number;
    avgKda: number;
    avgKills?: number;
    avgDeaths?: number;
    avgAssists?: number;
    avgScore: number;
    avgEconomyPerMin?: number | null;
    avgDamage?: number | null;
    avgTakenDamage?: number | null;
    avgJoinPct?: number | null;
  }>;
  rankSeries: Array<{
    t: string;
    score: number | null;
    label?: string | null;
    stars?: number | null;
    result?: string;
    hero?: string;
  }>;
  peakSeries: Array<{
    t: string;
    value: number;
    result?: string;
    hero?: string;
  }>;
  total: number;
  wins?: number;
  matchWinRate?: number;
  matchAvgKda?: number;
  matchAvgScore?: number;
  page?: number;
  pageSize?: number;
  syncStatus?: {
    status: "idle" | "running" | "success" | "failed";
    message?: string | null;
    pulled?: number;
  };
};

type HeroSort = "games" | "winRate" | "avgScore";

const COLLAPSED_HERO_COUNT = 5;

type StoredPlayerView = {
  range: string;
  mode: string;
  result: string;
  side: string;
  hero: string;
  heroSort: HeroSort;
  heroesExpanded: boolean;
  matchPage: number;
  scrollY: number;
};

type PendingPlayerRestore = {
  matchPage: number;
  scrollY: number;
};

function playerViewKey(nickname: string) {
  return `wzry:player:${nickname}:view`;
}

function readStoredPlayerView(nickname: string): StoredPlayerView | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.sessionStorage.getItem(playerViewKey(nickname));
    return raw ? (JSON.parse(raw) as StoredPlayerView) : null;
  } catch {
    return null;
  }
}

function PlayerDashboard() {
  const params = useParams<{ nickname: string }>();
  const router = useRouter();
  const searchParams = useSearchParams();
  const nickname = decodeURIComponent(params.nickname || "");
  const matchesRef = useRef<HTMLElement>(null);
  const matchesSentinelRef = useRef<HTMLDivElement>(null);
  const loadingMoreRef = useRef(false);
  const matchPageRef = useRef(1);
  const pendingRestoreRef = useRef<PendingPlayerRestore | null>(null);
  const pagesRestoredRef = useRef(false);

  const [viewReady, setViewReady] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [data, setData] = useState<DashData | null>(null);
  const [error, setError] = useState("");
  const [range, setRange] = useState("30");
  const [mode, setMode] = useState("all");
  const [result, setResult] = useState("all");
  const [side, setSide] = useState("all");
  const [hero, setHero] = useState("");
  const [heroSort, setHeroSort] = useState<HeroSort>("games");
  const [heroesExpanded, setHeroesExpanded] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [message, setMessage] = useState("");
  const [needCampLogin, setNeedCampLogin] = useState<{ open: boolean; expired?: boolean }>({
    open: false,
  });
  const [matchPage, setMatchPage] = useState(1);
  const [hasMoreMatches, setHasMoreMatches] = useState(false);
  const [loadingMoreMatches, setLoadingMoreMatches] = useState(false);
  const wasSyncingRef = useRef(false);

  matchPageRef.current = matchPage;

  useEffect(() => {
    if (!nickname) return;
    const stored = readStoredPlayerView(nickname);
    const urlHero = searchParams.get("hero");
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) return;
      pagesRestoredRef.current = false;
      pendingRestoreRef.current = null;
      setHeroesExpanded(Boolean(stored?.heroesExpanded));
      if (stored) {
        if (stored.range) setRange(stored.range);
        if (stored.mode) setMode(stored.mode);
        if (stored.result) setResult(stored.result);
        if (stored.side) setSide(stored.side);
        if (stored.heroSort) setHeroSort(stored.heroSort);
        setHero(urlHero || stored.hero || "");
        pendingRestoreRef.current = {
          matchPage: Math.max(1, stored.matchPage || 1),
          scrollY: Number.isFinite(stored.scrollY) ? stored.scrollY : 0,
        };
      } else if (urlHero) {
        setHero(urlHero);
      }
      setViewReady(true);
    });
    return () => {
      cancelled = true;
    };
    // 仅在进入玩家页时恢复一次；URL hero 变化由下方 effect 同步
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nickname]);

  useEffect(() => {
    if (!viewReady) return;
    const h = searchParams.get("hero");
    if (h) setHero(h);
  }, [searchParams, viewReady]);

  function rememberPlayerPosition() {
    window.sessionStorage.setItem(
      playerViewKey(nickname),
      JSON.stringify({
        range,
        mode,
        result,
        side,
        hero,
        heroSort,
        heroesExpanded,
        matchPage,
        scrollY: window.scrollY,
      } satisfies StoredPlayerView),
    );
  }

  function syncHeroInUrl(nextHero: string) {
    const qs = new URLSearchParams(searchParams.toString());
    if (nextHero) qs.set("hero", nextHero);
    else qs.delete("hero");
    const query = qs.toString();
    router.replace(
      `/p/${encodeURIComponent(nickname)}${query ? `?${query}` : ""}`,
      { scroll: false },
    );
  }

  function selectHero(name: string) {
    setHero(name);
    syncHeroInUrl(name);
    requestAnimationFrame(() => {
      matchesRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  }

  function clearHero() {
    setHero("");
    syncHeroInUrl("");
  }

  const applyMatchPageMeta = useCallback((dash: DashData, pageNum: number) => {
    const pageSize = dash.pageSize || 100;
    setMatchPage(pageNum);
    setHasMoreMatches(pageNum * pageSize < dash.total);
  }, []);

  const load = useCallback(
    async (opts?: { page?: number; append?: boolean }) => {
      const pageNum = opts?.page ?? 1;
      const append = opts?.append ?? false;
      const qs = new URLSearchParams({
        range,
        mode,
        result,
        side,
        page: String(pageNum),
      });
      if (hero) qs.set("hero", hero);
      const res = await apiFetch(
        `/api/players/${encodeURIComponent(nickname)}?${qs}`,
      );
      const json = await res.json();
      if (!json.ok) {
        if (!append) setError(json.error || "加载失败");
        return;
      }
      const dash = json.data as DashData;
      setData((prev) => {
        if (!append || !prev) return dash;
        const seen = new Set(prev.matches.map((m) => m.id));
        const added = dash.matches.filter((m) => !seen.has(m.id));
        return { ...dash, matches: [...prev.matches, ...added] };
      });
      applyMatchPageMeta(dash, pageNum);
      setError("");
    },
    [nickname, range, mode, result, side, hero, applyMatchPageMeta],
  );

  useEffect(() => {
    if (!viewReady || !nickname) return;
    let cancelled = false;
    const pending = pendingRestoreRef.current;
    const targetPage = pagesRestoredRef.current ? 1 : (pending?.matchPage ?? 1);
    const needRestore = !pagesRestoredRef.current && pending != null;

    (async () => {
      if (needRestore) setRestoring(true);
      try {
        await load({ page: 1 });
        if (cancelled) return;
        for (let page = 2; page <= targetPage; page++) {
          await load({ page, append: true });
          if (cancelled) return;
        }
        if (!cancelled) pagesRestoredRef.current = true;
      } catch {
        if (!cancelled) setError("加载失败");
      } finally {
        if (!cancelled && needRestore) setRestoring(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [load, nickname, viewReady]);

  useEffect(() => {
    const pending = pendingRestoreRef.current;
    if (!viewReady || !data || restoring || pending == null) return;
    if (!pagesRestoredRef.current) return;
    const y = pending.scrollY;
    pendingRestoreRef.current = null;
    window.sessionStorage.removeItem(playerViewKey(nickname));
    requestAnimationFrame(() => window.scrollTo({ top: y }));
  }, [viewReady, data, data?.matches.length, restoring, nickname]);

  useEffect(() => {
    const el = matchesSentinelRef.current;
    if (!el || !hasMoreMatches || restoring) return;

    const io = new IntersectionObserver(
      (entries) => {
        if (!entries[0]?.isIntersecting || loadingMoreRef.current) return;
        loadingMoreRef.current = true;
        setLoadingMoreMatches(true);
        load({ page: matchPageRef.current + 1, append: true })
          .catch(() => {})
          .finally(() => {
            loadingMoreRef.current = false;
            setLoadingMoreMatches(false);
          });
      },
      { rootMargin: "240px 0px" },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [hasMoreMatches, load, restoring]);

  const syncing = data?.syncStatus?.status === "running";

  useEffect(() => {
    if (!syncing) {
      if (wasSyncingRef.current) {
        wasSyncingRef.current = false;
        setRefreshing(false);
        // 仅成功且战绩开放时提示「同步完成」；隐藏/失败由对应提示卡片展示
        if (data?.syncStatus?.status === "failed" || data?.player?.battleHidden) {
          setMessage("");
        } else {
          setMessage("同步完成");
        }
      }
      return;
    }
    wasSyncingRef.current = true;
    // 详情逐场入库，稍密轮询以便界面尽快跟上
    const timer = setInterval(() => {
      load().catch(() => {});
    }, 800);
    return () => clearInterval(timer);
  }, [syncing, load, data?.syncStatus?.status, data?.player?.battleHidden]);

  const sortedHeroes = useMemo(() => {
    if (!data?.heroStats) return [];
    return [...data.heroStats].sort((a, b) => b[heroSort] - a[heroSort]);
  }, [data, heroSort]);

  const visibleHeroes = heroesExpanded
    ? sortedHeroes
    : sortedHeroes.slice(0, COLLAPSED_HERO_COUNT);

  const rankPointCount = useMemo(
    () => data?.rankSeries.filter((p) => p.score != null).length ?? 0,
    [data],
  );
  const peakPointCount = useMemo(() => data?.peakSeries?.length ?? 0, [data]);

  async function refresh() {
    setRefreshing(true);
    setMessage("");
    try {
      const id = data?.player.campId?.includes(":")
        ? data.player.campId.split(":")[0]
        : data?.player.campId;
      if (!id || !/^\d{5,15}$/.test(id)) {
        setMessage("缺少有效营地 ID，请从首页重新查询");
        setRefreshing(false);
        return;
      }
      const res = await apiFetch("/api/lookup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ campId: id, forceRefresh: true }),
      });
      const json = await res.json();
      if (!json.ok) {
        if (res.status === 401 || json.code === "camp_auth_required") {
          setNeedCampLogin({ open: true, expired: Boolean(json.expired) });
          setMessage(
            json.error || "当前账号过多，查询次数不足，请先扫码登录王者营地账号",
          );
          setRefreshing(false);
          return;
        }
        setMessage(json.error || "刷新失败");
        setRefreshing(false);
        return;
      }
      setData(json.data);
      applyMatchPageMeta(json.data as DashData, 1);
      setMessage(
        json.data?.syncStatus?.status === "running"
          ? "正在后台同步战绩…"
          : json.data?.player?.battleHidden
            ? "已刷新基础资料，该玩家仍未开放王者营地战绩权限"
            : "已是最新战绩",
      );
      if (json.data?.syncStatus?.status !== "running") {
        setRefreshing(false);
        await load();
      }
      // syncing 时由轮询结束再关 refreshing
    } catch {
      setMessage("网络错误");
      setRefreshing(false);
    }
  }

  function share() {
    navigator.clipboard.writeText(window.location.href);
    setMessage("链接已复制");
  }

  if (error && !data) {
    return (
      <div className="panel p-8 text-center">
        <p className="text-[var(--crimson)]">{error}</p>
        <Link href="/" className="btn btn-primary mt-4">
          返回查询
        </Link>
      </div>
    );
  }

  if (!data) return <div className="text-[var(--muted)]">加载中…</div>;

  const isHiddenSyncError = Boolean(
    data.player.lastSyncError &&
      /隐藏了个人战绩|隐藏了战绩|未开放.*战绩/.test(data.player.lastSyncError),
  );
  const isBattleHidden = Boolean(data.player.battleHidden || isHiddenSyncError);
  const hasAnySyncedMatches = data.total > 0 || data.heroStats.length > 0;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <div className="inline-flex items-center gap-2 rounded-lg border border-[var(--line)] bg-black/25 px-2.5 py-1 text-sm">
            <span className="text-[var(--muted)]">营地 ID</span>
            <span className="font-medium tabular-nums tracking-wide text-[var(--text)]">
              {data.player.campId.includes(":")
                ? data.player.campId.split(":")[0]
                : data.player.campId}
            </span>
          </div>
          <h1 className="mt-2 flex flex-wrap items-center gap-3 text-2xl font-semibold text-[var(--gold-bright)]">
            <PlayerAvatar
              src={data.player.gameAvatarUrl}
              name={data.player.gameNickname}
              size={44}
            />
            <span className="min-w-0 break-words">{data.player.gameNickname}</span>
            <PlayerLikeButton
              nickname={data.player.gameNickname}
              initialCount={data.player.likeCount ?? 0}
            />
          </h1>
          {data.player.lastSyncAt ? (
            <p className="mt-1 text-sm text-[var(--muted)]">
              同步于 {new Date(data.player.lastSyncAt).toLocaleString()}
            </p>
          ) : null}
        </div>
        <div className="flex w-full flex-wrap gap-2 sm:w-auto">
          <Link href="/" className="btn btn-ghost flex-1 sm:flex-none">
            查其他人
          </Link>
          <button className="btn btn-ghost flex-1 sm:flex-none" onClick={share}>
            分享
          </button>
          <button
            className="btn btn-primary flex-1 sm:flex-none"
            onClick={refresh}
            disabled={refreshing || syncing}
          >
            {refreshing || syncing ? "同步中…" : "刷新战绩"}
          </button>
        </div>
      </div>

      {needCampLogin.open && (
        <div className="panel space-y-3 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm text-[var(--gold-bright)]">
              当前账号过多，查询次数不足，请先扫码登录王者营地账号
            </p>
            <button
              type="button"
              className="btn btn-ghost !px-3 !py-1 text-xs"
              onClick={() => setNeedCampLogin({ open: false })}
            >
              取消
            </button>
          </div>
          <CampQrLogin
            autoStart
            expired={needCampLogin.expired}
            onSuccess={() => {
              setNeedCampLogin({ open: false });
              setMessage("");
              void refresh();
            }}
          />
        </div>
      )}
      {syncing && (
        <div className="rounded-xl border border-[rgba(212,175,106,0.35)] bg-[rgba(212,175,106,0.08)] px-4 py-3 text-sm text-[var(--gold-bright)]">
          {data.syncStatus?.message || "正在同步战绩…"}
          {typeof data.syncStatus?.pulled === "number" && data.syncStatus.pulled > 0
            ? `（已拉取 ${data.syncStatus.pulled} 场）`
            : ""}
          <span className="ml-2 text-[var(--muted)]">页面会自动更新</span>
        </div>
      )}
      {message && !syncing && (
        <div className="rounded-xl border border-[var(--line)] bg-black/20 px-4 py-3 text-sm">
          {message}
        </div>
      )}
      {data.player.lastSyncError &&
        !isHiddenSyncError &&
        data.syncStatus?.status !== "running" && (
          <div className="rounded-xl border border-[rgba(196,92,74,0.4)] bg-[rgba(196,92,74,0.1)] px-4 py-3 text-sm text-[#f0b4aa]">
            同步提示：{data.player.lastSyncError}
          </div>
        )}
      {isBattleHidden && !syncing && (
        <div
          role="alert"
          className="rounded-xl border border-amber-400/45 bg-amber-500/10 px-4 py-3.5 text-sm text-amber-100"
        >
          <div className="flex items-center gap-2 font-semibold text-amber-200">
            <svg
              aria-hidden="true"
              viewBox="0 0 20 20"
              fill="none"
              className="h-4 w-4 shrink-0"
            >
              <path
                d="M6.25 8.5V6.75a3.75 3.75 0 1 1 7.5 0V8.5m-8.25 0h9a1.5 1.5 0 0 1 1.5 1.5v5.5a1.5 1.5 0 0 1-1.5 1.5h-9a1.5 1.5 0 0 1-1.5-1.5V10a1.5 1.5 0 0 1 1.5-1.5Z"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
            <span>未开放王者营地战绩权限</span>
          </div>
          <p className="mt-1.5 leading-relaxed">
            {hasAnySyncedMatches
              ? "该玩家当前未在王者营地开启战绩展示权限，下方仅展示此前已同步的历史数据，新对局暂无法同步。"
              : "该玩家尚未在王者营地开启战绩展示权限，暂无法获取近期对局、英雄统计与段位/巅峰变化曲线。"}
          </p>
          <p className="mt-1 text-xs leading-relaxed text-amber-200/80">
            开启方式：打开「王者营地」App → 我 → 右上角「设置」→「隐私设置」→ 打开「战绩」，完成后点击右上角「刷新战绩」即可。
          </p>
        </div>
      )}

      <OverviewBar data={data.player} />

      <section className="panel p-5 fade-in">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-semibold text-[var(--gold-bright)]">段位变化</h2>
            <p className="mt-1 text-xs text-[var(--muted)]">
              {range === "7" ? "近 7 天" : range === "30" ? "近 30 天" : "全部"}
              · {rankPointCount} 场排位
            </p>
          </div>
          <select
            className="input !w-auto max-sm:w-full"
            value={range}
            onChange={(e) => setRange(e.target.value)}
          >
            <option value="7">近 7 天</option>
            <option value="30">近 30 天</option>
            <option value="all">全部</option>
          </select>
        </div>
        <RankChart key={`rank-${range}-${rankPointCount}`} data={data.rankSeries} />
      </section>

      <section className="panel p-5 fade-in">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-semibold text-[var(--gold-bright)]">巅峰分变化</h2>
            <p className="mt-1 text-xs text-[var(--muted)]">
              {range === "7" ? "近 7 天" : range === "30" ? "近 30 天" : "全部"}
              · {peakPointCount} 场巅峰
              {data.player.peakScore ? ` · 当前 ${data.player.peakScore}` : ""}
            </p>
          </div>
        </div>
        <ScoreTrendChart
          key={`peak-${range}-${peakPointCount}`}
          data={data.peakSeries || []}
          metric="peakScore"
          height={256}
        />
      </section>

      {hasAnySyncedMatches && (
        <PlayerDiagnosticsCard
          nickname={nickname}
          range={range}
          mode={mode}
          hero={hero || undefined}
          lastSyncAt={data.player.lastSyncAt}
        />
      )}

      <section className="panel p-5 fade-in">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <h2 className="font-semibold text-[var(--gold-bright)]">英雄使用</h2>
          <div className="flex flex-wrap items-center gap-2">
            <select
              className="input !w-auto max-sm:w-full"
              value={heroSort}
              onChange={(e) => setHeroSort(e.target.value as typeof heroSort)}
            >
              <option value="games">按场次</option>
              <option value="winRate">按胜率</option>
              <option value="avgScore">按评分</option>
            </select>
            {sortedHeroes.length > COLLAPSED_HERO_COUNT && (
              <button
                type="button"
                className="btn btn-ghost !px-3 !py-2 text-sm"
                aria-expanded={heroesExpanded}
                aria-controls="hero-usage-list"
                onClick={() => setHeroesExpanded((expanded) => !expanded)}
              >
                {heroesExpanded ? "收起" : `展开全部（${sortedHeroes.length}）`}
              </button>
            )}
          </div>
        </div>
        <div id="hero-usage-list">
          {visibleHeroes.length === 0 && isBattleHidden ? (
            <div className="py-8 text-center text-sm text-[var(--muted)]">
              该玩家未开放王者营地战绩权限，暂无法获取英雄数据
            </div>
          ) : (
            <HeroGrid heroes={visibleHeroes} onSelect={selectHero} />
          )}
        </div>
      </section>

      <section ref={matchesRef} className="panel scroll-mt-4 p-5 fade-in">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <h2 className="font-semibold text-[var(--gold-bright)]">
            近期对局{hero ? ` · ${hero}` : ""}
            {data.total > 0 ? (
              <span className="ml-2 text-sm font-normal text-[var(--muted)]">
                胜率 {data.matchWinRate ?? 0}%
                <span className="mx-1.5 text-[var(--line)]">·</span>
                负战绩占比{" "}
                {Math.round(
                  (((data.total - (data.wins ?? 0)) / data.total) * 1000),
                ) / 10}
                %
                <span className="mx-1.5 text-[var(--line)]">·</span>
                平均 KDA {data.matchAvgKda ?? 0}
                <span className="mx-1.5 text-[var(--line)]">·</span>
                平均评分 {data.matchAvgScore ?? 0}
              </span>
            ) : null}
          </h2>
          <div className="grid w-full grid-cols-2 gap-2 sm:flex sm:w-auto sm:flex-wrap">
            <select
              className="input !w-auto max-sm:w-full"
              value={mode}
              onChange={(e) => setMode(e.target.value)}
            >
              <option value="all">全部模式</option>
              <option value="ranked">排位</option>
              <option value="peak">巅峰</option>
              <option value="fun">娱乐</option>
            </select>
            <select
              className="input !w-auto max-sm:w-full"
              value={result}
              onChange={(e) => setResult(e.target.value)}
            >
              <option value="all">胜负</option>
              <option value="win">胜利</option>
              <option value="lose">失败</option>
            </select>
            <select
              className="input !w-auto max-sm:w-full"
              value={side}
              onChange={(e) => setSide(e.target.value)}
            >
              <option value="all">全部阵营</option>
              <option value="blue">蓝方</option>
              <option value="red">红方</option>
            </select>
            {hero && (
              <button className="btn btn-ghost !py-2 max-sm:col-span-2" onClick={clearHero}>
                清除英雄筛选
              </button>
            )}
          </div>
        </div>
        {data.matches.length === 0 && syncing ? (
          <p className="py-8 text-center text-sm text-[var(--muted)]">
            正在拉取对局列表，请稍候…
          </p>
        ) : data.matches.length === 0 &&
          isBattleHidden &&
          mode === "all" &&
          result === "all" &&
          side === "all" &&
          !hero ? (
          <div className="py-8 text-center text-sm text-[var(--muted)]">
            该玩家未开放王者营地战绩权限，暂无法获取近期对局
          </div>
        ) : (
          <MatchTable matches={data.matches} onNavigate={rememberPlayerPosition} />
        )}
        {hasMoreMatches ? (
          <div ref={matchesSentinelRef} className="mt-3 py-2 text-center text-xs text-[var(--muted)]">
            {loadingMoreMatches ? "加载更多对局…" : "下滑加载更多"}
          </div>
        ) : null}
        <p className="mt-3 text-xs text-[var(--muted)]">
          {data.total > 0
            ? `已显示 ${data.matches.length} / ${data.total} 场`
            : "共 0 场"}
        </p>
      </section>
    </div>
  );
}

export default function PlayerPage() {
  return (
    <Suspense fallback={<div className="text-[var(--muted)]">加载中…</div>}>
      <PlayerDashboard />
    </Suspense>
  );
}
