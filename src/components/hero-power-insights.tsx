"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import type { HeroMeta, PowerZone } from "@/lib/hero-power-api";
import { apiFetch } from "@/lib/client-fetch";
import type {
  AlphaTag,
  AlphaWindow,
  MetaAlphaInsights,
  ProvinceMatrixInsights,
} from "@/lib/hero-power-insights";
import { filterHeroesByQuery } from "@/lib/hero-match";
import { FormulaFooter } from "@/components/formula-footer";
import type {
  AnchorScope,
  HeroPowerInsightsFilters,
  InsightsAlphaFilter,
  InsightsAlphaSort,
  InsightsAlphaWindow,
  InsightsLevel,
} from "@/lib/hero-power-navigation";

const ALPHA_FORMULAS = [
  { label: "名义涨幅", formula: "r_h = (本期 - 基期) ÷ 基期 × 100%" },
  { label: "大盘通胀基准", formula: "r_market = median(全英雄 r_h)" },
  {
    label: "Alpha 超额增速",
    formula: "Alpha% = r_h - r_market；Alpha 战力 = (本期 - 基期) - 基期 × r_market",
    note: "≥+2% 判为版本黑马，≤-2% 判为版本降温。",
  },
  {
    label: "头部垄断度 / 波动率",
    formula: "垄断比 = 大国标(前10) ÷ 小国标(前100)",
    note: "波动率为跨期环比涨幅样本标准差 SD。",
  },
];

const PROVINCE_MATRIX_FORMULAS = [
  {
    label: "异常低值剔除",
    formula: "跳过未校验且 < 省中位数 × 70% 同时差值 ≥ 1800 的省标",
  },
  {
    label: "省份卷度 Z-score",
    formula: "z(h,p) = (X(h,p) - μ_h) ÷ σ_h；Z̄_p = mean_h(z(h,p))；难度分 = clamp(50 + 18 × Z̄_p, 0, 100)",
  },
  {
    label: "冷门捡漏残差",
    formula: "e(h,p) = z(h,p) - Z̄_p",
    note: "残差越负，代表该英雄在该省相对本省整体卷度越容易拿标。",
  },
  {
    label: "改战区收益",
    formula: "省际极差 = max - min；CV = σ_h ÷ μ_h × 100%；可省巅峰分 = 需巅峰(最高省) - 需巅峰(最低省)",
  },
];

type InsightsAnchorScope = Exclude<AnchorScope, "ranking">;

type Props = {
  zone: PowerZone;
  filters: HeroPowerInsightsFilters;
  onFiltersChange: (next: HeroPowerInsightsFilters) => void;
  onZoneChange: (zone: PowerZone) => void;
  honorProvince?: string;
  onSelectHero: (
    hero: { ename: string; name: string },
    targetZone: PowerZone,
    anchor?: {
      offsetTop: number;
      scope: InsightsAnchorScope;
      subListScrollTop?: number;
    },
  ) => void;
  active: boolean;
  highlightedHeroId?: string | null;
  highlightedScope?: AnchorScope | null;
  onRowsReady?: () => void;
};

type AlphaFilter = InsightsAlphaFilter;
type AlphaSort = InsightsAlphaSort;

type InsightsResponse = {
  zone: PowerZone;
  level: InsightsLevel;
  window: AlphaWindow;
  coveredHeroes: number;
  settledPeriodsCount: number;
  alpha: MetaAlphaInsights;
  provinceMatrix: ProvinceMatrixInsights;
};

const ZONES: { value: PowerZone; label: string }[] = [
  { value: "aqq", label: "安卓 QQ" },
  { value: "awx", label: "安卓 微信" },
  { value: "iqq", label: "iOS QQ" },
  { value: "iwx", label: "iOS 微信" },
];

const LEVELS: { value: InsightsLevel; label: string }[] = [
  { value: "grand_national", label: "大国标" },
  { value: "national", label: "小国标" },
  { value: "province", label: "省标" },
  { value: "city", label: "市标" },
];

const WINDOWS: { value: AlphaWindow; label: string }[] = [
  { value: "1w", label: "近 1 期" },
  { value: "2w", label: "近 2 期" },
  { value: "4w", label: "近 4 期" },
];

function normalizeRegionKey(name: string) {
  return name
    .trim()
    .replace(/^中国/, "")
    .replace(/(特别行政区|壮族自治区|回族自治区|维吾尔自治区|自治区|省|市)$/, "");
}

function formatPower(value: number | null | undefined) {
  return value == null ? "—" : Math.round(value).toLocaleString("zh-CN");
}

function formatSignedPct(value: number) {
  const n = Math.abs(value) < 0.01 ? 0 : value;
  if (n === 0) return "0.00%";
  return `${n > 0 ? "+" : ""}${n.toFixed(2)}%`;
}

function formatSignedInt(value: number) {
  const r = Math.round(value);
  if (r === 0) return "0";
  return `${r > 0 ? "+" : ""}${r.toLocaleString("zh-CN")}`;
}

function alphaTagClass(tag: AlphaTag) {
  if (tag === "版本黑马") return "border-amber-400/45 bg-amber-500/15 text-amber-200";
  if (tag === "跑赢大盘") return "border-[rgba(212,175,106,0.4)] bg-[rgba(212,175,106,0.12)] text-[var(--gold-bright)]";
  if (tag === "版本降温") return "border-[rgba(61,155,143,0.45)] bg-[rgba(61,155,143,0.14)] text-[var(--teal)]";
  if (tag === "跑输大盘") return "border-sky-400/35 bg-sky-500/10 text-sky-200";
  return "border-[var(--line)] bg-black/20 text-[var(--muted)]";
}

function shortProvName(name: string) {
  return name
    .replace(/(特别行政区|壮族自治区|回族自治区|维吾尔自治区|自治区|省|市)$/, "");
}

export function HeroPowerInsights({
  zone,
  filters,
  onFiltersChange,
  onZoneChange,
  honorProvince,
  onSelectHero,
  active,
  highlightedHeroId = null,
  highlightedScope = null,
  onRowsReady,
}: Props) {
  const {
    subTab,
    level,
    windowKey,
    alphaFilter,
    alphaSort,
    alphaSearch,
    selectedProvince,
  } = filters;
  const updateFilters = (patch: Partial<HeroPowerInsightsFilters>) => {
    onFiltersChange({ ...filters, ...patch });
  };
  const setSubTab = (v: HeroPowerInsightsFilters["subTab"]) => updateFilters({ subTab: v });
  const setLevel = (v: InsightsLevel) => updateFilters({ level: v });
  const setWindowKey = (v: InsightsAlphaWindow) => updateFilters({ windowKey: v });
  const setAlphaFilter = (v: AlphaFilter) => updateFilters({ alphaFilter: v });
  const setAlphaSort = (v: AlphaSort) => updateFilters({ alphaSort: v });
  const setAlphaSearch = (v: string) => updateFilters({ alphaSearch: v });
  const setSelectedProvince = (v: string) => updateFilters({ selectedProvince: v });

  const [data, setData] = useState<InsightsResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const lastFetchedKeyRef = useRef<string | null>(null);
  const hasDataRef = useRef(false);
  const bargainsListRef = useRef<HTMLDivElement>(null);
  const arbitrageListRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!active) return;
    const qs = new URLSearchParams({
      zone,
      level,
      window: windowKey,
    });
    const reqKey = qs.toString();
    if (hasDataRef.current && lastFetchedKeyRef.current === reqKey) {
      return;
    }

    const controller = new AbortController();
    let cancelled = false;

    void Promise.resolve().then(() => {
      if (cancelled) return;
      setLoading(true);
      setError("");
    });

    apiFetch(`/api/hero-power/insights?${reqKey}`, {
      signal: controller.signal,
    })
      .then((res) => res.json())
      .then((json) => {
        if (cancelled) return;
        if (!json.ok) {
          setError(json.error || "加载版本与战区分析失败");
          setData(null);
          return;
        }
        lastFetchedKeyRef.current = reqKey;
        hasDataRef.current = true;
        setData(json.data as InsightsResponse);
      })
      .catch((err) => {
        if (cancelled || err?.name === "AbortError") return;
        setError("加载分析数据失败，请稍后重试");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [active, zone, level, windowKey]);

  useEffect(() => {
    if (!active || loading || data == null) return;
    const reqKey = new URLSearchParams({
      zone,
      level,
      window: windowKey,
    }).toString();
    if (lastFetchedKeyRef.current === reqKey) {
      onRowsReady?.();
    }
  }, [active, loading, data, zone, level, windowKey, subTab, onRowsReady]);

  const alpha = data?.alpha ?? null;
  const matrix = data?.provinceMatrix ?? null;

  // 默认选中用户的荣耀战区省份，否则选最卷的省份
  const activeProvince = useMemo(() => {
    if (!matrix?.provinces.length) return "";
    if (selectedProvince && matrix.bargainsByProvince[selectedProvince]) {
      return selectedProvince;
    }
    if (honorProvince) {
      const targetKey = normalizeRegionKey(honorProvince);
      const match = matrix.provinces.find(
        (p) => normalizeRegionKey(p.province) === targetKey,
      );
      if (match) return match.province;
    }
    return matrix.provinces[0].province;
  }, [matrix, selectedProvince, honorProvince]);

  const filteredAlphaRows = useMemo(() => {
    if (!alpha?.available) return [];
    let list = alpha.rows.slice();
    if (alphaFilter === "riser") {
      list = list.filter((r) => r.tag === "版本黑马" || r.tag === "跑赢大盘");
    } else if (alphaFilter === "faller") {
      list = list.filter((r) => r.tag === "版本降温" || r.tag === "跑输大盘");
    }
    const q = alphaSearch.trim();
    if (q) {
      const allowed = new Set(
        filterHeroesByQuery(
          list.map((r) => r.hero as HeroMeta),
          q,
        ).map((h) => h.ename),
      );
      list = list.filter((r) => allowed.has(r.hero.ename));
    }
    list.sort((a, b) => {
      if (alphaSort === "alpha_asc") return a.alphaPct - b.alphaPct;
      if (alphaSort === "rank_delta") return b.rankDelta - a.rankDelta || b.alphaPct - a.alphaPct;
      if (alphaSort === "raw_delta") return b.rawDelta - a.rawDelta;
      return b.alphaPct - a.alphaPct;
    });
    return list;
  }, [alpha, alphaFilter, alphaSearch, alphaSort]);

  const provinceChartData = useMemo(() => {
    if (!matrix?.provinces.length) return [];
    return matrix.provinces.map((p) => ({
      province: p.province,
      shortName: shortProvName(p.province),
      difficultyZ: p.difficultyZ,
      difficultyScore: p.difficultyScore,
      avgDiffVsMedian: p.avgDiffVsMedian,
      isMine:
        Boolean(honorProvince) &&
        normalizeRegionKey(p.province) === normalizeRegionKey(honorProvince || ""),
      isSelected: p.province === activeProvince,
    }));
  }, [matrix, honorProvince, activeProvince]);

  const activeProvinceSummary = useMemo(
    () => matrix?.provinces.find((p) => p.province === activeProvince) ?? null,
    [matrix, activeProvince],
  );
  const activeProvinceBargains = useMemo(
    () => (activeProvince ? matrix?.bargainsByProvince[activeProvince] ?? [] : []),
    [matrix, activeProvince],
  );

  return (
    <section className="fade-in space-y-4">
      <div className="panel space-y-4 p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex rounded-full border border-[var(--line)] bg-black/20 p-1">
              <button
                type="button"
                onClick={() => setSubTab("alpha")}
                className={`rounded-full px-3.5 py-1 text-xs transition sm:text-sm ${
                  subTab === "alpha"
                    ? "bg-[var(--gold)] text-[#1a1408]"
                    : "text-[var(--muted)] hover:text-[var(--text)]"
                }`}
              >
                版本黑马榜（Alpha）
              </button>
              <button
                type="button"
                onClick={() => setSubTab("provinces")}
                className={`rounded-full px-3.5 py-1 text-xs transition sm:text-sm ${
                  subTab === "provinces"
                    ? "bg-[var(--gold)] text-[#1a1408]"
                    : "text-[var(--muted)] hover:text-[var(--text)]"
                }`}
              >
                34 省卷度与捡漏矩阵
              </button>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              className="input !w-auto min-w-28 !py-1.5 text-sm"
              value={zone}
              onChange={(e) => onZoneChange(e.target.value as PowerZone)}
            >
              {ZONES.map((z) => (
                <option key={z.value} value={z.value}>
                  {z.label}
                </option>
              ))}
            </select>
            {subTab === "alpha" && (
              <>
                <select
                  className="input !w-auto min-w-24 !py-1.5 text-sm"
                  value={level}
                  onChange={(e) => setLevel(e.target.value as InsightsLevel)}
                >
                  {LEVELS.map((l) => (
                    <option key={l.value} value={l.value}>
                      {l.label}
                    </option>
                  ))}
                </select>
                <div className="flex rounded-full border border-[var(--line)] p-0.5 text-xs">
                  {WINDOWS.map((w) => (
                    <button
                      key={w.value}
                      type="button"
                      onClick={() => setWindowKey(w.value)}
                      className={`rounded-full px-2.5 py-1 transition ${
                        windowKey === w.value
                          ? "bg-[var(--teal)] text-[#071512]"
                          : "text-[var(--muted)] hover:text-[var(--text)]"
                      }`}
                    >
                      {w.label}
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>
        </div>

        {loading && !data ? (
          <div className="py-12 text-center text-sm text-[var(--muted)]">正在计算统计洞察…</div>
        ) : error ? (
          <div className="rounded-xl border border-[rgba(196,92,74,0.4)] bg-[rgba(196,92,74,0.1)] px-4 py-3 text-sm text-[#f0b4aa]">
            {error}
          </div>
        ) : subTab === "alpha" ? (
          /* ===================== Sub-tab 1: Alpha 版本黑马榜 ===================== */
          <div className="space-y-4">
            <div className="flex items-start justify-between gap-3 sm:items-center">
              <p className="text-xs leading-relaxed text-[var(--muted)]">
                扣除全英雄中位涨幅（大盘自然通胀）后得到每位英雄的{" "}
                <strong className="text-[var(--gold-bright)]">Alpha 超额增速</strong>
                ：正值代表逆势领涨、版本走强，负值代表跑输大盘、热度降温。
              </p>
              <FormulaFooter
                items={ALPHA_FORMULAS}
                inline
                placement="bottom"
              />
            </div>

            {!alpha || !alpha.available ? (
              <div className="rounded-xl border border-[var(--line)]/60 bg-black/15 px-4 py-10 text-center text-sm text-[var(--muted)]">
                {alpha?.reason || "暂无足够定榜数据，等待周/月定榜归档后自动呈现"}
              </div>
            ) : (
              <>
                {alpha.crossSeason && (
                  <div className="rounded-xl border border-amber-400/40 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-100">
                    {alpha.seasonNotice ||
                      "当前对比周期横跨赛季重置（大盘自然大幅回落），Alpha 反映新赛季各英雄回升快慢。"}
                  </div>
                )}

                <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
                  <div className="rounded-xl border border-white/10 bg-white/[0.03] px-3.5 py-3">
                    <div className="text-[11px] text-[var(--muted)]">大盘中位涨幅（通胀基准）</div>
                    <div className="mt-1 text-xl font-semibold tabular-nums text-[var(--gold-bright)]">
                      {formatSignedPct(alpha.marketMedianGrowthPct)}
                    </div>
                    <div className="mt-0.5 text-[11px] tabular-nums text-[var(--muted)]">
                      中位变动 {formatSignedInt(alpha.marketMedianDelta)} 分
                    </div>
                  </div>
                  <div className="rounded-xl border border-white/10 bg-white/[0.03] px-3.5 py-3">
                    <div className="text-[11px] text-[var(--muted)]">对比周期</div>
                    <div className="mt-1 text-sm font-medium text-[var(--text)]">
                      {alpha.basePeriodLabel} → {alpha.targetPeriodLabel}
                    </div>
                    <div className="mt-0.5 text-[11px] text-[var(--muted)]">
                      共 {alpha.comparableHeroCount} 位英雄
                      {alpha.comparisonMode === "live_vs_settled" ? " · 实时较上期" : ""}
                    </div>
                  </div>
                  <div className="rounded-xl border border-amber-400/25 bg-amber-500/[0.06] px-3.5 py-3">
                    <div className="text-[11px] text-amber-200/80">领涨黑马 Top 1</div>
                    <div className="mt-1 flex items-center gap-2">
                      {alpha.topRisers[0] && (
                        <>
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img
                            src={alpha.topRisers[0].hero.avatar}
                            alt=""
                            className="h-6 w-6 rounded-full object-cover"
                          />
                          <span className="truncate text-sm font-semibold text-amber-200">
                            {alpha.topRisers[0].hero.name}
                          </span>
                        </>
                      )}
                    </div>
                    <div className="mt-0.5 text-[11px] tabular-nums text-amber-300">
                      Alpha {alpha.topRisers[0] ? formatSignedPct(alpha.topRisers[0].alphaPct) : "—"}
                    </div>
                  </div>
                  <div className="rounded-xl border border-[rgba(61,155,143,0.3)] bg-[rgba(61,155,143,0.07)] px-3.5 py-3">
                    <div className="text-[11px] text-[var(--teal)]">降温最大 Top 1</div>
                    <div className="mt-1 flex items-center gap-2">
                      {alpha.topFallers[0] && (
                        <>
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img
                            src={alpha.topFallers[0].hero.avatar}
                            alt=""
                            className="h-6 w-6 rounded-full object-cover"
                          />
                          <span className="truncate text-sm font-semibold text-[var(--text)]">
                            {alpha.topFallers[0].hero.name}
                          </span>
                        </>
                      )}
                    </div>
                    <div className="mt-0.5 text-[11px] tabular-nums text-[var(--teal)]">
                      Alpha {alpha.topFallers[0] ? formatSignedPct(alpha.topFallers[0].alphaPct) : "—"}
                    </div>
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2.5">
                  <div className="flex flex-wrap gap-1.5">
                    {(
                      [
                        { key: "all", label: `全部 (${alpha.rows.length})` },
                        { key: "riser", label: "跑赢 / 黑马" },
                        { key: "faller", label: "跑输 / 降温" },
                      ] as const
                    ).map((item) => (
                      <button
                        key={item.key}
                        type="button"
                        onClick={() => setAlphaFilter(item.key)}
                        className={`rounded-full border px-3 py-1 text-xs transition ${
                          alphaFilter === item.key
                            ? "border-[var(--gold)] bg-[rgba(212,175,106,0.16)] text-[var(--gold-bright)]"
                            : "border-[var(--line)] text-[var(--muted)] hover:text-[var(--text)]"
                        }`}
                      >
                        {item.label}
                      </button>
                    ))}
                  </div>
                  <div className="flex w-full flex-wrap gap-2 sm:w-auto">
                    <input
                      className="input !py-1.5 text-sm sm:w-44"
                      value={alphaSearch}
                      onChange={(e) => setAlphaSearch(e.target.value)}
                      placeholder="搜英雄/拼音"
                    />
                    <select
                      className="input !w-auto !py-1.5 text-sm"
                      value={alphaSort}
                      onChange={(e) => setAlphaSort(e.target.value as AlphaSort)}
                    >
                      <option value="alpha_desc">按 Alpha 降序</option>
                      <option value="alpha_asc">按 Alpha 升序</option>
                      <option value="rank_delta">按排名跃升</option>
                      <option value="raw_delta">按绝对涨跌</option>
                    </select>
                  </div>
                </div>

                {/* 移动端卡片 */}
                <div className="space-y-2.5 sm:hidden">
                  {filteredAlphaRows.map((row) => {
                    const isHighlighted =
                      highlightedScope === "insights-alpha" &&
                      highlightedHeroId === row.hero.ename;
                    return (
                      <button
                        key={row.hero.ename}
                        type="button"
                        data-insights-list="insights-alpha"
                        data-insights-hero-id={row.hero.ename}
                        onClick={(e) =>
                          onSelectHero(row.hero, zone, {
                            offsetTop: e.currentTarget.getBoundingClientRect().top,
                            scope: "insights-alpha",
                          })
                        }
                        className={`w-full rounded-xl border p-3 text-left transition hover:border-[var(--gold)] ${
                          isHighlighted
                            ? "border-[var(--gold)] bg-[rgba(212,175,106,0.12)] ring-1 ring-[rgba(212,175,106,0.35)]"
                            : "border-[var(--line)] bg-black/15"
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex min-w-0 items-center gap-2.5">
                            {/* eslint-disable-next-line @next/next/no-img-element */}
                            <img
                              src={row.hero.avatar}
                              alt=""
                              className="h-9 w-9 shrink-0 rounded-lg object-cover"
                            />
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="truncate text-sm font-semibold">{row.hero.name}</span>
                                <span className={`rounded-full border px-1.5 py-0.5 text-[10px] ${alphaTagClass(row.tag)}`}>
                                  {row.tag}
                                </span>
                                {isHighlighted && (
                                  <span className="shrink-0 rounded-full border border-[rgba(212,175,106,0.45)] bg-[rgba(212,175,106,0.16)] px-1.5 py-0.5 text-[10px] text-[var(--gold-bright)]">
                                    上次查看
                                  </span>
                                )}
                              </div>
                              <div className="text-[11px] tabular-nums text-[var(--muted)]">
                                {formatPower(row.basePower)} → {formatPower(row.targetPower)}
                              </div>
                            </div>
                          </div>
                          <div className="text-right tabular-nums">
                            <div
                              className={`text-sm font-semibold ${
                                row.alphaPct >= 0.8
                                  ? "text-amber-300"
                                  : row.alphaPct <= -0.8
                                    ? "text-[var(--teal)]"
                                    : "text-[var(--text)]"
                              }`}
                            >
                              {formatSignedPct(row.alphaPct)}
                            </div>
                            <div className="text-[10px] text-[var(--muted)]">
                              名次 {row.rankDelta > 0 ? `↑${row.rankDelta}` : row.rankDelta < 0 ? `↓${Math.abs(row.rankDelta)}` : "—"}
                            </div>
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </div>

                {/* 桌面端表格 */}
                <div className="overflow-x-auto max-sm:hidden">
                  <table className="table">
                    <thead>
                      <tr>
                        <th className="w-12">#</th>
                        <th>英雄</th>
                        <th>门槛变化</th>
                        <th>名义涨跌</th>
                        <th>Alpha 超额增速</th>
                        <th>排名变化</th>
                        <th title="大国标 ÷ 小国标，比值越高代表头部绝活哥垄断度越高">大国/小国</th>
                        <th>状态</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredAlphaRows.length === 0 ? (
                        <tr>
                          <td colSpan={8} className="py-8 text-center text-sm text-[var(--muted)]">
                            无匹配英雄
                          </td>
                        </tr>
                      ) : (
                        filteredAlphaRows.map((row) => {
                          const isHighlighted =
                            highlightedScope === "insights-alpha" &&
                            highlightedHeroId === row.hero.ename;
                          return (
                            <tr
                              key={row.hero.ename}
                              data-insights-list="insights-alpha"
                              data-insights-hero-id={row.hero.ename}
                              className={`cursor-pointer transition ${
                                isHighlighted
                                  ? "bg-[rgba(212,175,106,0.12)] hover:bg-[rgba(212,175,106,0.16)]"
                                  : "hover:bg-white/[0.03]"
                              }`}
                              onClick={(e) =>
                                onSelectHero(row.hero, zone, {
                                  offsetTop: e.currentTarget.getBoundingClientRect().top,
                                  scope: "insights-alpha",
                                })
                              }
                            >
                              <td className="tabular-nums text-[var(--muted)]">{row.rank}</td>
                              <td>
                                <div className="flex items-center gap-2.5">
                                  {/* eslint-disable-next-line @next/next/no-img-element */}
                                  <img
                                    src={row.hero.avatar}
                                    alt=""
                                    className="h-8 w-8 rounded-lg object-cover ring-1 ring-[var(--line)]"
                                  />
                                  <div>
                                    <div className="flex items-center gap-1.5">
                                      <span className="font-medium text-[var(--text)]">{row.hero.name}</span>
                                      {isHighlighted && (
                                        <span className="shrink-0 rounded-full border border-[rgba(212,175,106,0.45)] bg-[rgba(212,175,106,0.16)] px-1.5 py-0.5 text-[10px] text-[var(--gold-bright)]">
                                          上次查看
                                        </span>
                                      )}
                                    </div>
                                    {row.volatilityPct != null && (
                                      <div className="text-[10px] text-[var(--muted)]">
                                        波动 {row.volatilityPct.toFixed(1)}%
                                      </div>
                                    )}
                                  </div>
                                </div>
                              </td>
                            <td className="tabular-nums text-xs text-[var(--muted)]">
                              {formatPower(row.basePower)} →{" "}
                              <span className="text-[var(--text)]">{formatPower(row.targetPower)}</span>
                            </td>
                            <td className="tabular-nums text-xs">
                              <span className={row.rawDelta >= 0 ? "text-amber-200" : "text-[var(--teal)]"}>
                                {formatSignedInt(row.rawDelta)}
                              </span>
                              <span className="ml-1 text-[var(--muted)]">
                                ({formatSignedPct(row.rawGrowthPct)})
                              </span>
                            </td>
                            <td className="tabular-nums">
                              <span
                                className={`font-semibold ${
                                  row.alphaPct >= 0.8
                                    ? "text-amber-300"
                                    : row.alphaPct <= -0.8
                                      ? "text-[var(--teal)]"
                                      : "text-[var(--text)]"
                                }`}
                              >
                                {formatSignedPct(row.alphaPct)}
                              </span>
                              <span className="ml-1.5 text-[11px] text-[var(--muted)]">
                                {formatSignedInt(row.alphaPower)}
                              </span>
                            </td>
                            <td className="tabular-nums text-xs">
                              {row.rankDelta > 0 ? (
                                <span className="text-amber-300">↑{row.rankDelta}</span>
                              ) : row.rankDelta < 0 ? (
                                <span className="text-[var(--teal)]">↓{Math.abs(row.rankDelta)}</span>
                              ) : (
                                <span className="text-[var(--muted)]">持平</span>
                              )}
                              <span className="ml-1 text-[var(--muted)]">(#{row.targetRank})</span>
                            </td>
                            <td className="tabular-nums text-xs text-[var(--muted)]">
                              {row.top10Ratio != null ? `${row.top10Ratio.toFixed(2)}x` : "—"}
                            </td>
                            <td>
                              <span
                                className={`inline-flex rounded-full border px-2 py-0.5 text-[11px] ${alphaTagClass(row.tag)}`}
                              >
                                {row.tag}
                              </span>
                            </td>
                          </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </div>
        ) : (
          /* ===================== Sub-tab 2: 34 省卷度与捡漏矩阵 ===================== */
          <div className="space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--muted)]">
              <span>
                基于跨英雄 Z-score 标准化评估各省综合卷度；残差（
                <code className="text-[var(--text)]">z(英雄,省) − 省均值</code>
                ）越负，说明该英雄在该省越容易“捡漏”。
              </span>
              {matrix?.available && (
                <span className="tabular-nums">
                  有效英雄 {matrix.validHeroCount} · 覆盖 {matrix.provinceCount} 省
                  {matrix.filteredAnomaliesCount > 0
                    ? ` · 已剔除 ${matrix.filteredAnomaliesCount} 个异常低值点`
                    : ""}
                </span>
              )}
            </div>

            {!matrix || !matrix.available ? (
              <div className="rounded-xl border border-[var(--line)]/60 bg-black/15 px-4 py-10 text-center text-sm text-[var(--muted)]">
                {matrix?.reason || "暂无足够的分省战力缓存数据"}
              </div>
            ) : (
              <>
                {matrix.validHeroCount < 10 && (
                  <div className="rounded-xl border border-amber-400/35 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
                    当前区服仅缓存了 {matrix.validHeroCount} 位有效英雄（样本偏少），统计结论会随全英雄采集完善而更加稳健。
                  </div>
                )}

                <div className="rounded-2xl border border-[var(--line)] bg-black/15 p-3 sm:p-4">
                  <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                    <h4 className="text-sm font-medium text-[var(--gold-bright)]">
                      全国各省战力卷度排行（Z-score）
                    </h4>
                    <span className="text-[11px] text-[var(--muted)]">
                      点击柱子可切换下方捡漏清单 · 正值偏卷 / 负值偏松
                    </span>
                  </div>
                  <div className="h-64 min-w-0">
                    {active && (
                      <ResponsiveContainer width="100%" height="100%">
                        <BarChart
                          data={provinceChartData}
                          margin={{ top: 8, right: 8, left: 0, bottom: 20 }}
                          onClick={(state) => {
                            const idx =
                              typeof state?.activeTooltipIndex === "number"
                                ? state.activeTooltipIndex
                                : -1;
                            const byIdx = idx >= 0 ? provinceChartData[idx] : undefined;
                            const byLabel = state?.activeLabel
                              ? provinceChartData.find(
                                  (item) => item.shortName === String(state.activeLabel),
                                )
                              : undefined;
                            const picked = byIdx ?? byLabel;
                            if (picked?.province) {
                              setSelectedProvince(picked.province);
                            }
                          }}
                        >
                          <CartesianGrid stroke="rgba(255,255,255,0.06)" vertical={false} />
                          <XAxis
                            dataKey="shortName"
                            tick={{ fill: "#9aa6b8", fontSize: 10 }}
                            axisLine={false}
                            tickLine={false}
                            interval={0}
                            angle={-40}
                            textAnchor="end"
                            height={44}
                          />
                          <YAxis
                            tick={{ fill: "#9aa6b8", fontSize: 10 }}
                            axisLine={false}
                            tickLine={false}
                            width={34}
                          />
                          <ReferenceLine y={0} stroke="rgba(255,255,255,0.22)" />
                          <Tooltip
                            cursor={{ fill: "rgba(255,255,255,0.04)" }}
                            contentStyle={{
                              background: "#121a2b",
                              border: "1px solid rgba(212,175,106,0.25)",
                              borderRadius: 10,
                              fontSize: 12,
                              color: "#f3efe6",
                            }}
                            itemStyle={{ color: "#f3efe6" }}
                            labelStyle={{ color: "#f0d78c" }}
                            labelFormatter={(_, payload) => {
                              const pt = payload?.[0]?.payload as
                                | (typeof provinceChartData)[number]
                                | undefined;
                              return pt
                                ? `${pt.province}${pt.isMine ? "（我的战区）" : ""}`
                                : "";
                            }}
                            formatter={(val, _name, item) => {
                              const pt = item?.payload as
                                | (typeof provinceChartData)[number]
                                | undefined;
                              const z = Number(val ?? 0);
                              return [
                                `${z > 0 ? "+" : ""}${z.toFixed(2)}（难度 ${pt?.difficultyScore ?? 50} · 较中位 ${formatSignedInt(pt?.avgDiffVsMedian ?? 0)} 分）`,
                                "卷度指数 Z",
                              ];
                            }}
                          />
                          <Bar dataKey="difficultyZ" fill="#d4af6a" radius={[4, 4, 0, 0]} className="cursor-pointer">
                            {provinceChartData.map((entry) => (
                              <Cell
                                key={entry.province}
                                fill={
                                  entry.isSelected
                                    ? "#f0d78c"
                                    : entry.difficultyZ >= 0.4
                                      ? "#c45c4a"
                                      : entry.difficultyZ >= 0
                                        ? "#d4af6a"
                                        : "#3d9b8f"
                                }
                                opacity={entry.isSelected ? 1 : 0.85}
                              />
                            ))}
                          </Bar>
                        </BarChart>
                      </ResponsiveContainer>
                    )}
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                  {/* 单省捡漏英雄榜 */}
                  <div className="rounded-2xl border border-[var(--line)] bg-black/15 p-4">
                    <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <h4 className="text-sm font-medium text-[var(--gold-bright)]">
                          单省冷门捡漏 TOP 榜
                        </h4>
                        {activeProvinceSummary && (
                          <p className="mt-0.5 text-[11px] text-[var(--muted)]">
                            难度 #{activeProvinceSummary.rank} · 指数{" "}
                            {activeProvinceSummary.difficultyScore} · 较全国中位均{" "}
                            {formatSignedInt(activeProvinceSummary.avgDiffVsMedian)} 分
                          </p>
                        )}
                      </div>
                      <select
                        className="input !w-auto min-w-28 !py-1 text-xs"
                        value={activeProvince}
                        onChange={(e) => setSelectedProvince(e.target.value)}
                      >
                        {matrix.provinces.map((p) => (
                          <option key={p.province} value={p.province}>
                            #{p.rank} {p.province}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div
                      ref={bargainsListRef}
                      data-insights-scroll-container="insights-bargains"
                      className="space-y-2 max-h-96 overflow-y-auto pr-1"
                    >
                      {activeProvinceBargains.map((item, idx) => {
                        const isHighlighted =
                          highlightedScope === "insights-bargains" &&
                          highlightedHeroId === item.hero.ename;
                        return (
                          <button
                            key={item.hero.ename}
                            type="button"
                            data-insights-list="insights-bargains"
                            data-insights-hero-id={item.hero.ename}
                            onClick={(e) =>
                              onSelectHero(item.hero, zone, {
                                offsetTop: e.currentTarget.getBoundingClientRect().top,
                                scope: "insights-bargains",
                                subListScrollTop: bargainsListRef.current?.scrollTop ?? 0,
                              })
                            }
                            className={`flex w-full items-center justify-between gap-3 rounded-xl border px-3 py-2 text-left transition hover:border-[var(--teal)] ${
                              isHighlighted
                                ? "border-[var(--gold)] bg-[rgba(212,175,106,0.12)] ring-1 ring-[rgba(212,175,106,0.35)]"
                                : "border-white/10 bg-white/[0.02]"
                            }`}
                          >
                            <div className="flex min-w-0 items-center gap-2.5">
                              <span className="w-5 shrink-0 text-xs tabular-nums text-[var(--muted)]">
                                {idx + 1}
                              </span>
                              {/* eslint-disable-next-line @next/next/no-img-element */}
                              <img
                                src={item.hero.avatar}
                                alt=""
                                className="h-8 w-8 shrink-0 rounded-lg object-cover"
                              />
                              <div className="min-w-0">
                                <div className="flex items-center gap-1.5">
                                  <span className="truncate text-sm font-medium text-[var(--text)]">
                                    {item.hero.name}
                                  </span>
                                  {isHighlighted && (
                                    <span className="shrink-0 rounded-full border border-[rgba(212,175,106,0.45)] bg-[rgba(212,175,106,0.16)] px-1.5 py-0.5 text-[10px] text-[var(--gold-bright)]">
                                      上次查看
                                    </span>
                                  )}
                                </div>
                                <div className="text-[11px] tabular-nums text-[var(--muted)]">
                                  本省 {formatPower(item.power)} vs 中位{" "}
                                  {formatPower(item.nationalMedian)}
                                </div>
                              </div>
                            </div>
                            <div className="shrink-0 text-right tabular-nums">
                              <div className="text-xs font-semibold text-[var(--teal)]">
                                {formatSignedInt(item.diffVsMedian)} 分
                              </div>
                              <div className="text-[10px] text-[var(--muted)]">
                                残差 {item.residualZ > 0 ? "+" : ""}
                                {item.residualZ.toFixed(2)}
                              </div>
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* 改战区性价比最高英雄榜 */}
                  <div className="rounded-2xl border border-[var(--line)] bg-black/15 p-4">
                    <div className="mb-3">
                      <h4 className="text-sm font-medium text-[var(--gold-bright)]">
                        改战区收益最高英雄（省际极差）
                      </h4>
                      <p className="mt-0.5 text-[11px] text-[var(--muted)]">
                        按最高省与最低省门槛差值排序，差值越大说明换战区收益越明显
                      </p>
                    </div>
                    <div
                      ref={arbitrageListRef}
                      data-insights-scroll-container="insights-arbitrage"
                      className="space-y-2 max-h-96 overflow-y-auto pr-1"
                    >
                      {matrix.arbitrageHeroes.slice(0, 20).map((row) => {
                        const isHighlighted =
                          highlightedScope === "insights-arbitrage" &&
                          highlightedHeroId === row.hero.ename;
                        return (
                          <button
                            key={row.hero.ename}
                            type="button"
                            data-insights-list="insights-arbitrage"
                            data-insights-hero-id={row.hero.ename}
                            onClick={(e) =>
                              onSelectHero(row.hero, zone, {
                                offsetTop: e.currentTarget.getBoundingClientRect().top,
                                scope: "insights-arbitrage",
                                subListScrollTop: arbitrageListRef.current?.scrollTop ?? 0,
                              })
                            }
                            className={`flex w-full items-center justify-between gap-3 rounded-xl border px-3 py-2 text-left transition hover:border-[var(--gold)] ${
                              isHighlighted
                                ? "border-[var(--gold)] bg-[rgba(212,175,106,0.12)] ring-1 ring-[rgba(212,175,106,0.35)]"
                                : "border-white/10 bg-white/[0.02]"
                            }`}
                          >
                            <div className="flex min-w-0 items-center gap-2.5">
                              <span className="w-5 shrink-0 text-xs tabular-nums text-[var(--muted)]">
                                {row.rank}
                              </span>
                              {/* eslint-disable-next-line @next/next/no-img-element */}
                              <img
                                src={row.hero.avatar}
                                alt=""
                                className="h-8 w-8 shrink-0 rounded-lg object-cover"
                              />
                              <div className="min-w-0">
                                <div className="flex items-center gap-1.5">
                                  <span className="truncate text-sm font-medium text-[var(--text)]">
                                    {row.hero.name}
                                  </span>
                                  {isHighlighted && (
                                    <span className="shrink-0 rounded-full border border-[rgba(212,175,106,0.45)] bg-[rgba(212,175,106,0.16)] px-1.5 py-0.5 text-[10px] text-[var(--gold-bright)]">
                                      上次查看
                                    </span>
                                  )}
                                  <span className="text-[10px] tabular-nums text-[var(--muted)]">
                                    CV {row.cvPct.toFixed(1)}%
                                  </span>
                                </div>
                                <div className="truncate text-[11px] tabular-nums text-[var(--muted)]">
                                  {shortProvName(row.maxProvince)} {formatPower(row.maxPower)} →{" "}
                                  {shortProvName(row.minProvince)} {formatPower(row.minPower)}
                                </div>
                              </div>
                            </div>
                            <div className="shrink-0 text-right tabular-nums">
                              <div className="text-xs font-semibold text-[var(--gold-bright)]">
                                差 {formatPower(row.spread)}
                              </div>
                              <div className="text-[10px] text-[var(--teal)]">
                                约省 {formatPower(row.peakSaved)} 巅峰分
                              </div>
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>
              </>
            )}
          </div>
        )}
      </div>
      {subTab === "provinces" && (
        <FormulaFooter items={PROVINCE_MATRIX_FORMULAS} />
      )}
    </section>
  );
}
