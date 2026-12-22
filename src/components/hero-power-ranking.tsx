"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { format } from "date-fns";
import {
  CartesianGrid,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import type { HeroMeta, PowerZone } from "@/lib/hero-power-api";
import { apiFetch } from "@/lib/client-fetch";
import {
  estimateRequiredPeakScore,
  formatRequiredPeakTooltip,
  formatRequiredPeakValue,
  REQUIRED_PEAK_RULE_NOTE,
} from "@/lib/hero-power-peak";
import { FormulaFooter } from "@/components/formula-footer";

const RANKING_FORMULAS = [
  {
    label: "需巅峰分反推",
    formula: "所需巅峰系数 = 门槛战力 ÷ 6100",
    note: "满表现分 6100 下在 1200–3000 分分段锚点线性插值，>3000 分平滑二次外推，不含周末挑战赛临时加成。",
  },
  {
    label: "赛季汇总趋势",
    formula: "均值 / 中位数 / 最高 / 最低 = 按当期全部有效英雄门槛汇总",
  },
];

import type {
  HeroPowerRankingFilters,
  RankingLevel,
  RankingSort,
} from "@/lib/hero-power-navigation";

type RankingCadence = "monthly" | "weekly";
type TrendMetricKey = "avgPower" | "medianPower" | "maxPower" | "minPower";

type PeriodMeta = {
  key: string;
  label: string;
  settledAt: string;
  heroCount: number;
};

type TrendPoint = {
  periodKey: string;
  label: string;
  shortLabel: string;
  settledAt: string | null;
  isLive: boolean;
  heroCount: number;
  avgPower: number;
  medianPower: number;
  maxPower: number;
  maxHeroName: string;
  minPower: number;
  minHeroName: string;
};

type RankingRow = {
  rank: number;
  hero: HeroMeta;
  power: number;
  regionLabel: string;
  grandNationalPower: number | null;
  nationalPower: number | null;
  minProvincePower: number | null;
  minProvinceName: string | null;
  minCityPower: number | null;
  minCityName: string | null;
  updatedAt: string | null;
  delta: number | null;
  prevRank: number | null;
};

type RankingResponse = {
  zone: PowerZone;
  level: RankingLevel;
  cadence: RankingCadence;
  period: string;
  periodLabel: string;
  settledAt: string | null;
  periods: PeriodMeta[];
  trend: TrendPoint[];
  province: string;
  city: string;
  sort: RankingSort;
  totalHeroes: number;
  coveredRegions: number;
  coveredNational: number;
  coveredGrandNational: number;
  latestRegionsAt: string | null;
  latestNationalAt: string | null;
  latestGrandNationalAt: string | null;
  provinces: string[];
  cities: string[];
  rows: RankingRow[];
};

const ZONES: { value: PowerZone; label: string }[] = [
  { value: "aqq", label: "安卓 QQ" },
  { value: "awx", label: "安卓 微信" },
  { value: "iqq", label: "iOS QQ" },
  { value: "iwx", label: "iOS 微信" },
];

const LEVEL_OPTIONS: { value: RankingLevel; label: string }[] = [
  { value: "grand_national", label: "大国标" },
  { value: "national", label: "小国标" },
  { value: "province", label: "省标" },
  { value: "city", label: "市标" },
];

const TREND_METRICS: {
  key: TrendMetricKey;
  label: string;
  color: string;
}[] = [
  { key: "avgPower", label: "均值", color: "#f0d78c" },
  { key: "medianPower", label: "中位数", color: "#3d9b8f" },
  { key: "maxPower", label: "最高", color: "#fb923c" },
  { key: "minPower", label: "最低", color: "#38bdf8" },
];

function zoneLabel(zone: PowerZone) {
  return ZONES.find((z) => z.value === zone)?.label || zone;
}

function cadenceOf(level: RankingLevel): RankingCadence {
  return level === "grand_national" ? "monthly" : "weekly";
}

function formatPower(value: number | null | undefined) {
  return value == null ? "—" : value.toLocaleString("zh-CN");
}

function formatTime(iso: string | null | undefined) {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return format(d, "MM-dd HH:mm");
}

function DeltaBadge({ delta }: { delta: number | null | undefined }) {
  if (delta == null) return <span className="text-[var(--muted)]">—</span>;
  if (delta === 0) {
    return (
      <span className="inline-flex items-center rounded-full border border-[var(--line)] px-2 py-0.5 text-[11px] tabular-nums text-[var(--muted)]">
        持平
      </span>
    );
  }
  const positive = delta > 0;
  return (
    <span
      className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-medium tabular-nums ${
        positive
          ? "border-amber-400/35 bg-amber-500/10 text-amber-300"
          : "border-[rgba(61,155,143,0.45)] bg-[rgba(61,155,143,0.12)] text-[var(--teal)]"
      }`}
    >
      {positive ? `+${delta.toLocaleString("zh-CN")}` : delta.toLocaleString("zh-CN")}
    </span>
  );
}

function TrendTooltipContent({
  active,
  payload,
  cadence,
}: {
  active?: boolean;
  payload?: Array<{ payload?: TrendPoint }>;
  cadence: RankingCadence;
}) {
  if (!active || !payload || payload.length === 0) return null;
  const pt = payload[0]?.payload;
  if (!pt) return null;
  return (
    <div className="rounded-xl border border-[rgba(212,175,106,0.3)] bg-[#121a2b] px-3 py-2.5 text-xs shadow-xl">
      <div className="flex items-center justify-between gap-3 border-b border-white/10 pb-1.5">
        <span className="font-medium text-[var(--gold-bright)]">
          {pt.isLive
            ? "实时"
            : `${pt.label} ${cadence === "monthly" ? "月定榜" : "周定榜"}`}
        </span>
        <span className="text-[11px] text-[var(--muted)]">
          {pt.settledAt ? formatTime(pt.settledAt) : "—"}
        </span>
      </div>
      <div className="mt-1.5 space-y-1 tabular-nums">
        <div className="flex justify-between gap-4">
          <span className="text-[#f0d78c]">均值</span>
          <span className="font-medium text-[var(--text)]">
            {formatPower(pt.avgPower)}
            <span className="ml-1.5 text-[10px] font-normal text-[var(--muted)]">
              巅峰 {formatRequiredPeakValue(pt.avgPower)}
            </span>
          </span>
        </div>
        <div className="flex justify-between gap-4">
          <span className="text-[#3d9b8f]">中位数</span>
          <span className="font-medium text-[var(--text)]">
            {formatPower(pt.medianPower)}
            <span className="ml-1.5 text-[10px] font-normal text-[var(--muted)]">
              巅峰 {formatRequiredPeakValue(pt.medianPower)}
            </span>
          </span>
        </div>
        <div className="flex justify-between gap-4">
          <span className="text-[#fb923c]">最高</span>
          <span className="text-[var(--text)]">
            {formatPower(pt.maxPower)}
            <span className="ml-1 text-[var(--muted)]">({pt.maxHeroName})</span>
            <span className="ml-1.5 text-[10px] text-[var(--muted)]">
              巅峰 {formatRequiredPeakValue(pt.maxPower)}
            </span>
          </span>
        </div>
        <div className="flex justify-between gap-4">
          <span className="text-[#38bdf8]">最低</span>
          <span className="text-[var(--text)]">
            {formatPower(pt.minPower)}
            <span className="ml-1 text-[var(--muted)]">({pt.minHeroName})</span>
            <span className="ml-1.5 text-[10px] text-[var(--muted)]">
              巅峰 {formatRequiredPeakValue(pt.minPower)}
            </span>
          </span>
        </div>
        <div className="border-t border-white/10 pt-1 text-[11px] text-[var(--muted)]">
          统计英雄数：{pt.heroCount}
        </div>
      </div>
    </div>
  );
}

export function HeroPowerRanking({
  zone,
  filters,
  onFiltersChange,
  onZoneChange,
  onSelectHero,
  active = true,
  highlightedHeroId = null,
  onRowsReady,
}: {
  zone: PowerZone;
  filters: HeroPowerRankingFilters;
  onFiltersChange: (next: HeroPowerRankingFilters) => void;
  onZoneChange: (zone: PowerZone) => void;
  onSelectHero: (
    hero: { ename: string; name: string },
    zone: PowerZone,
    anchor?: { offsetTop: number },
  ) => void;
  active?: boolean;
  highlightedHeroId?: string | null;
  onRowsReady?: () => void;
}) {
  const { level, period, sort, province, city, search } = filters;
  const [debouncedQ, setDebouncedQ] = useState(() => search.trim());
  const [visibleMetrics, setVisibleMetrics] = useState<Record<TrendMetricKey, boolean>>({
    avgPower: true,
    medianPower: true,
    maxPower: false,
    minPower: false,
  });
  const [data, setData] = useState<RankingResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const lastFetchedKeyRef = useRef<string | null>(null);
  const hasDataRef = useRef(false);

  useEffect(() => {
    const nextQ = search.trim();
    const timer = setTimeout(() => {
      if (nextQ !== debouncedQ) {
        setLoading(true);
        setDebouncedQ(nextQ);
      }
    }, 200);
    return () => clearTimeout(timer);
  }, [search, debouncedQ]);

  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    const params = new URLSearchParams({ zone, level, sort, period });
    if (level !== "national" && level !== "grand_national" && province) {
      params.set("province", province);
    }
    if (level === "city" && province && city) {
      params.set("city", city);
    }
    if (debouncedQ) params.set("q", debouncedQ);
    const reqKey = params.toString();
    if (hasDataRef.current && lastFetchedKeyRef.current === reqKey) {
      return;
    }

    apiFetch(`/api/hero-power/ranking?${reqKey}`)
      .then(async (res) => {
        const json = await res.json();
        if (cancelled) return;
        if (!json.ok) {
          setError(json.error || "加载全英雄战力榜失败");
          setData(null);
          return;
        }
        lastFetchedKeyRef.current = reqKey;
        hasDataRef.current = true;
        setError("");
        setData(json.data as RankingResponse);
      })
      .catch(() => {
        if (!cancelled) setError("网络错误，无法加载战力榜");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [active, zone, level, period, province, city, sort, debouncedQ]);

  useEffect(() => {
    if (!active || loading || data == null) return;
    const params = new URLSearchParams({ zone, level, sort, period });
    if (level !== "national" && level !== "grand_national" && province) {
      params.set("province", province);
    }
    if (level === "city" && province && city) {
      params.set("city", city);
    }
    if (debouncedQ) params.set("q", debouncedQ);
    if (lastFetchedKeyRef.current === params.toString()) {
      onRowsReady?.();
    }
  }, [active, loading, data, zone, level, period, province, city, sort, debouncedQ, onRowsReady]);

  const activeLevelLabel =
    LEVEL_OPTIONS.find((item) => item.value === level)?.label || "省标";
  const displayedZone: PowerZone = data?.zone ?? zone;
  const displayedZoneLabel = zoneLabel(displayedZone);
  const activeCadence: RankingCadence = data?.cadence ?? cadenceOf(level);
  const activePeriod = data?.period ?? period;
  const isHistorical = activePeriod !== "live";
  const isMonthly = activeCadence === "monthly";
  const isHistoricalMonthly = isHistorical && isMonthly;
  const isRegional = level === "province" || level === "city";
  const provinces = data?.provinces || [];
  const cities = data?.cities || [];
  const periods = data?.periods || [];
  const trend = useMemo(() => data?.trend || [], [data?.trend]);
  const rows = data?.rows || [];

  const activeTrendPoint = useMemo(
    () =>
      trend.find((pt) => pt.periodKey === activePeriod) ||
      trend[trend.length - 1] ||
      null,
    [trend, activePeriod],
  );

  const trendYDomain = useMemo<[number, number] | undefined>(() => {
    const enabledKeys = TREND_METRICS.filter((m) => visibleMetrics[m.key]).map((m) => m.key);
    const keysToUse = enabledKeys.length > 0 ? enabledKeys : (["avgPower"] as TrendMetricKey[]);
    const vals: number[] = [];
    for (const pt of trend) {
      for (const k of keysToUse) {
        const v = pt[k];
        if (typeof v === "number" && Number.isFinite(v)) vals.push(v);
      }
    }
    if (vals.length === 0) return undefined;
    const minVal = Math.min(...vals);
    const maxVal = Math.max(...vals);
    const pad = Math.max(50, Math.ceil((maxVal - minVal) * 0.15));
    return [Math.max(0, minVal - pad), maxVal + pad];
  }, [trend, visibleMetrics]);

  const scopeSuffix =
    level === "province" && province
      ? `（${province}）`
      : level === "city" && province && city
        ? `（${province} · ${city}）`
        : level === "city" && province
          ? `（${province}）`
          : "";

  function changeZone(next: PowerZone) {
    if (next === zone) return;
    setLoading(true);
    onZoneChange(next);
  }

  function changeLevel(next: RankingLevel) {
    if (next === level) return;
    setLoading(true);
    const nextPeriod = cadenceOf(next) !== cadenceOf(level) ? "live" : period;
    const nextProvince = next === "national" || next === "grand_national" ? "" : province;
    const nextCity =
      next === "national" || next === "grand_national" || next === "province" ? "" : city;
    onFiltersChange({
      ...filters,
      level: next,
      period: nextPeriod,
      province: nextProvince,
      city: nextCity,
    });
  }

  function changePeriod(next: string) {
    if (next === activePeriod && next === period) return;
    setLoading(true);
    onFiltersChange({ ...filters, period: next });
  }

  function changeProvince(next: string) {
    if (next === province && city === "") return;
    setLoading(true);
    onFiltersChange({ ...filters, province: next, city: "" });
  }

  function changeCity(next: string) {
    if (next === city) return;
    setLoading(true);
    onFiltersChange({ ...filters, city: next });
  }

  function changeSort(next: RankingSort) {
    if (next === sort) return;
    setLoading(true);
    onFiltersChange({ ...filters, sort: next });
  }

  function toggleMetric(key: TrendMetricKey) {
    setVisibleMetrics((prev) => {
      const enabledCount = Object.values(prev).filter(Boolean).length;
      if (prev[key] && enabledCount <= 1) return prev;
      return { ...prev, [key]: !prev[key] };
    });
  }

  const deltaColumnLabel = isMonthly ? "较上月" : "较上周";

  return (
    <section className="fade-in space-y-4">
      <div className="panel space-y-4 p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap gap-2">
            {LEVEL_OPTIONS.map((item) => (
              <button
                key={item.value}
                type="button"
                onClick={() => changeLevel(item.value)}
                className={`rounded-full px-4 py-1.5 text-sm transition ${
                  level === item.value
                    ? "bg-[var(--gold)] text-[#1a1408]"
                    : "border border-[var(--line)] text-[var(--muted)] hover:text-[var(--text)]"
                }`}
              >
                {item.label}
              </button>
            ))}
          </div>

          <div className="flex rounded-full border border-[var(--line)] p-1 text-xs">
            <button
              type="button"
              onClick={() => changeSort("desc")}
              className={`rounded-full px-3 py-1 transition ${
                sort === "desc"
                  ? "bg-[var(--gold)] text-[#1a1408]"
                  : "text-[var(--muted)] hover:text-[var(--text)]"
              }`}
            >
              最卷（高 → 低）
            </button>
            <button
              type="button"
              onClick={() => changeSort("asc")}
              className={`rounded-full px-3 py-1 transition ${
                sort === "asc"
                  ? "bg-[var(--teal)] text-[#071512]"
                  : "text-[var(--muted)] hover:text-[var(--text)]"
              }`}
            >
              好拿标（低 → 高）
            </button>
          </div>
        </div>

        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
          <div>
            <label className="label">区服</label>
            <select
              className="input"
              value={zone}
              onChange={(e) => changeZone(e.target.value as PowerZone)}
            >
              {ZONES.map((z) => (
                <option key={z.value} value={z.value}>
                  {z.label}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="label">榜单期数</label>
            <select
              className="input"
              value={activePeriod}
              onChange={(e) => changePeriod(e.target.value)}
            >
              <option value="live">实时榜</option>
              {periods.map((p) => (
                <option key={p.key} value={p.key}>
                  {p.label} {isMonthly ? "月定榜" : "周定榜"}（{p.heroCount} 英雄）
                </option>
              ))}
            </select>
          </div>

          {isRegional && (
            <div>
              <label className="label">省份</label>
              <select
                className="input"
                value={province}
                onChange={(e) => changeProvince(e.target.value)}
              >
                <option value="">全国最低</option>
                {provinces.map((p) => (
                  <option key={p} value={p}>
                    {p}
                  </option>
                ))}
              </select>
            </div>
          )}

          {level === "city" && (
            <div>
              <label className="label">城市</label>
              <select
                className="input"
                value={city}
                onChange={(e) => changeCity(e.target.value)}
                disabled={!province || cities.length === 0}
              >
                <option value="">{province ? "全省最低" : "先选择省份"}</option>
                {cities.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>
          )}

          <div
            className={
              !isRegional
                ? "sm:col-span-2 lg:col-span-3"
                : level === "province"
                  ? "sm:col-span-1 lg:col-span-2"
                  : ""
            }
          >
            <label className="label">搜索英雄</label>
            <input
              className="input"
              value={search}
              onChange={(e) => {
                onFiltersChange({ ...filters, search: e.target.value });
              }}
              placeholder="名称 / 拼音 / 首字母，如：赵云、zy"
              autoComplete="off"
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--line)]/60 pt-3 text-xs text-[var(--muted)]">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
            <span className="rounded-full border border-[rgba(212,175,106,0.4)] bg-[rgba(212,175,106,0.1)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--gold-bright)]">
              当前区服：{displayedZoneLabel}
            </span>
            <span>
              大国标已覆盖{" "}
              <strong className="tabular-nums text-[var(--text)]">
                {data?.coveredGrandNational ?? 0}/{data?.totalHeroes ?? 0}
              </strong>
              （最近更新 {formatTime(data?.latestGrandNationalAt)}）
            </span>
            <span>
              小国标已覆盖{" "}
              <strong className="tabular-nums text-[var(--text)]">
                {data?.coveredNational ?? 0}/{data?.totalHeroes ?? 0}
              </strong>
              （最近更新 {formatTime(data?.latestNationalAt)}）
            </span>
            <span>
              省/市标已覆盖{" "}
              <strong className="tabular-nums text-[var(--text)]">
                {data?.coveredRegions ?? 0}/{data?.totalHeroes ?? 0}
              </strong>
              （最近更新 {formatTime(data?.latestRegionsAt)}）
            </span>
          </div>
          {(level === "grand_national" || level === "national") &&
            data &&
            (level === "grand_national"
              ? data.coveredGrandNational < data.totalHeroes
              : data.coveredNational < data.totalHeroes) && (
              <span className="text-[var(--gold)]">
                {level === "grand_national" ? "大国标" : "小国标"}后台自动滚动补齐中，点击单英雄也可立即查询
              </span>
            )}
          <div className="w-full text-[11px] text-[var(--muted)]/85">
            {REQUIRED_PEAK_RULE_NOTE}
          </div>
        </div>
      </div>

      {/* 赛季定榜汇总趋势面板 */}
      <div className="panel space-y-4 p-4 sm:p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-base font-medium text-[var(--gold-bright)]">
                {activeLevelLabel}
                {scopeSuffix} · 赛季定榜汇总趋势
              </h2>
              <span className="rounded-full border border-[rgba(212,175,106,0.45)] bg-[rgba(212,175,106,0.12)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--gold-bright)]">
                {displayedZoneLabel}
              </span>
              <span className="rounded-full border border-[var(--line)] bg-black/20 px-2 py-0.5 text-[11px] text-[var(--muted)]">
                {isMonthly ? "每月 1 日 05:00 定榜" : "每周一 05:00 定榜"}
              </span>
              {isHistorical && (
                <span className="rounded-full border border-amber-400/35 bg-amber-500/10 px-2 py-0.5 text-[11px] text-amber-200">
                  当前查看：{data?.periodLabel} {isMonthly ? "月定榜" : "周定榜"}
                </span>
              )}
            </div>
            {activeTrendPoint && (
              <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-[var(--muted)]">
                <span>
                  均值{" "}
                  <strong className="tabular-nums text-[#f0d78c]">
                    {formatPower(activeTrendPoint.avgPower)}
                  </strong>
                </span>
                <span>
                  中位数{" "}
                  <strong className="tabular-nums text-[#3d9b8f]">
                    {formatPower(activeTrendPoint.medianPower)}
                  </strong>
                </span>
                <span>
                  最高{" "}
                  <strong className="tabular-nums text-[#fb923c]">
                    {formatPower(activeTrendPoint.maxPower)}
                  </strong>
                  <span className="ml-1">({activeTrendPoint.maxHeroName})</span>
                </span>
                <span>
                  最低{" "}
                  <strong className="tabular-nums text-[#38bdf8]">
                    {formatPower(activeTrendPoint.minPower)}
                  </strong>
                  <span className="ml-1">({activeTrendPoint.minHeroName})</span>
                </span>
              </div>
            )}
          </div>

          <div className="flex flex-wrap gap-1.5">
            {TREND_METRICS.map((m) => {
              const on = visibleMetrics[m.key];
              return (
                <button
                  key={m.key}
                  type="button"
                  onClick={() => toggleMetric(m.key)}
                  className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs transition ${
                    on
                      ? "border-[var(--line)] bg-white/[0.06] text-[var(--text)]"
                      : "border-[var(--line)]/60 text-[var(--muted)] hover:text-[var(--text)]"
                  }`}
                >
                  <span
                    className="h-2 w-2 rounded-full"
                    style={{ background: m.color, opacity: on ? 1 : 0.35 }}
                  />
                  {m.label}
                </button>
              );
            })}
          </div>
        </div>

        {trend.length <= 1 ? (
          <div className="rounded-xl border border-[var(--line)]/70 bg-black/15 px-4 py-5 text-center text-xs text-[var(--muted)]">
            大国标每月 1 日 05:00 定榜（保留 1 年），其余每周一 05:00 定榜（保留 4 个月），累计多期后将展示趋势曲线。
          </div>
        ) : (
          <div className="space-y-3">
            <div className="h-52">
              {active && (
                <ResponsiveContainer width="100%" height="100%">
                <LineChart
                  data={trend}
                  margin={{ top: 12, right: 16, left: 4, bottom: 0 }}
                  onClick={(state) => {
                    const idxRaw = state?.activeTooltipIndex;
                    const idx = typeof idxRaw === "number" ? idxRaw : -1;
                    const byIndex = idx >= 0 && idx < trend.length ? trend[idx] : undefined;
                    const label = state?.activeLabel;
                    const match =
                      byIndex ??
                      (label != null
                        ? trend.find((pt) => pt.shortLabel === String(label))
                        : undefined);
                    if (match && match.periodKey !== activePeriod) {
                      changePeriod(match.periodKey);
                    }
                  }}
                >
                  <CartesianGrid stroke="rgba(255,255,255,0.06)" vertical={false} />
                  <XAxis
                    dataKey="shortLabel"
                    tick={{ fill: "#9aa6b8", fontSize: 11 }}
                    axisLine={false}
                    tickLine={false}
                  />
                  <YAxis
                    tick={{ fill: "#9aa6b8", fontSize: 11 }}
                    axisLine={false}
                    tickLine={false}
                    width={62}
                    domain={trendYDomain || ["auto", "auto"]}
                    allowDecimals={false}
                    tickFormatter={(v) => Number(v).toLocaleString("zh-CN")}
                  />
                  {activeTrendPoint && (
                    <ReferenceLine
                      x={activeTrendPoint.shortLabel}
                      stroke="rgba(240,215,140,0.55)"
                      strokeDasharray="4 3"
                    />
                  )}
                  <Tooltip content={<TrendTooltipContent cadence={activeCadence} />} />
                  {TREND_METRICS.filter((m) => visibleMetrics[m.key]).map((m) => (
                    <Line
                      key={m.key}
                      type="monotone"
                      dataKey={m.key}
                      name={m.label}
                      stroke={m.color}
                      strokeWidth={2}
                      dot={{ r: 3.5, fill: m.color, strokeWidth: 0 }}
                      activeDot={{ r: 5.5, fill: m.color }}
                    />
                  ))}
                </LineChart>
              </ResponsiveContainer>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <span className="mr-1 text-[11px] text-[var(--muted)]">快速切换期数：</span>
              {trend.map((pt) => {
                const selected = pt.periodKey === activePeriod;
                return (
                  <button
                    key={pt.periodKey}
                    type="button"
                    onClick={() => changePeriod(pt.periodKey)}
                    className={`rounded-full border px-2.5 py-0.5 text-[11px] transition ${
                      selected
                        ? "border-[var(--gold)] bg-[rgba(212,175,106,0.18)] text-[var(--gold-bright)]"
                        : "border-[var(--line)] text-[var(--muted)] hover:border-[var(--gold)]/60 hover:text-[var(--text)]"
                    }`}
                  >
                    {pt.shortLabel}
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {error && <p className="text-sm text-[var(--crimson)]">{error}</p>}

      <div className="panel overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--line)] px-4 py-3 sm:px-5">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-sm font-medium text-[var(--text)]">
              {activeLevelLabel}
              {scopeSuffix}排行榜
            </h2>
            <span className="rounded-full border border-[rgba(212,175,106,0.45)] bg-[rgba(212,175,106,0.12)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--gold-bright)]">
              {displayedZoneLabel}
            </span>
            <span className="rounded-full border border-[var(--line)] bg-black/20 px-2 py-0.5 text-[11px] text-[var(--muted)]">
              {isHistorical
                ? `${data?.periodLabel || activePeriod} ${isMonthly ? "月定榜" : "周定榜"}`
                : "实时榜"}
            </span>
            {loading && data && (
              <span className="text-[11px] text-[var(--muted)]">更新中…</span>
            )}
          </div>
          <span className="text-xs text-[var(--muted)] tabular-nums">
            共 {rows.length} 位英雄 · {sort === "desc" ? "高 → 低" : "低 → 高"}
          </span>
        </div>
        {loading && !data ? (
          <div className="py-12 text-center text-sm text-[var(--muted)]">
            加载 {zoneLabel(zone)} 排行榜中…
          </div>
        ) : rows.length === 0 ? (
          <div className="py-12 text-center text-sm text-[var(--muted)]">
            {debouncedQ
              ? "未找到匹配的英雄战力数据"
              : level === "grand_national"
                ? "暂无已缓存的大国标数据，等待后台慢通道同步或在「单英雄查询」中直接查询"
                : level === "national"
                  ? "暂无已缓存的小国标数据，等待后台慢通道同步或在「单英雄查询」中直接查询"
                  : "暂无战力缓存数据，后台采集完成后将自动显示"}
          </div>
        ) : (
          <>
            <div className="space-y-2.5 p-3 sm:hidden">
              {rows.map((row) => {
                const peakEst = estimateRequiredPeakScore(row.power);
                const isHighlighted = highlightedHeroId === row.hero.ename;
                return (
                  <button
                    key={`m-${row.hero.ename}`}
                    type="button"
                    data-ranking-hero-id={row.hero.ename}
                    onClick={(e) =>
                      onSelectHero({ ename: row.hero.ename, name: row.hero.name }, zone, {
                        offsetTop: e.currentTarget.getBoundingClientRect().top,
                      })
                    }
                    className={`flex w-full items-center gap-3 rounded-2xl border p-3 text-left transition hover:border-[var(--gold)] ${
                      isHighlighted
                        ? "border-[var(--gold)] bg-[rgba(212,175,106,0.12)] ring-1 ring-[rgba(212,175,106,0.35)]"
                        : "border-[var(--line)] bg-black/15"
                    }`}
                  >
                    <span
                      className={`w-7 shrink-0 text-center text-sm font-semibold tabular-nums ${
                        row.rank <= 3 ? "text-[var(--gold-bright)]" : "text-[var(--muted)]"
                      }`}
                    >
                      #{row.rank}
                    </span>
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={row.hero.avatar}
                      alt={row.hero.name}
                      className="h-10 w-10 shrink-0 rounded-xl object-cover ring-1 ring-[var(--line)]"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate font-medium text-[var(--text)]">
                          {row.hero.name}
                        </span>
                        {isHighlighted && (
                          <span className="shrink-0 rounded-full border border-[rgba(212,175,106,0.45)] bg-[rgba(212,175,106,0.16)] px-1.5 py-0.5 text-[10px] text-[var(--gold-bright)]">
                            上次查看
                          </span>
                        )}
                      </div>
                      <div className="truncate text-xs text-[var(--muted)]">
                        {row.regionLabel}
                      </div>
                    </div>
                    <div className="shrink-0 text-right">
                      <div className="flex items-center justify-end gap-1.5">
                        <span className="text-base font-semibold tabular-nums text-[var(--gold-bright)]">
                          {formatPower(row.power)}
                        </span>
                      </div>
                      <div className="mt-0.5 flex items-center justify-end gap-1.5 text-[11px] text-[var(--muted)]">
                        <span>{activeLevelLabel}</span>
                        {row.delta != null && <DeltaBadge delta={row.delta} />}
                      </div>
                      <div
                        className={`mt-0.5 text-[11px] tabular-nums ${
                          peakEst && !peakEst.noPeakRequired
                            ? "text-[var(--teal)]"
                            : "text-[var(--muted)]"
                        }`}
                        title={formatRequiredPeakTooltip(row.power)}
                      >
                        需巅峰 {formatRequiredPeakValue(row.power)}
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>

            <table className="w-full text-left text-sm max-sm:hidden">
              <thead>
                <tr className="border-b border-[var(--line)] text-[var(--muted)]">
                  <th className="w-16 px-4 py-3 font-medium">排名</th>
                  <th className="px-4 py-3 font-medium">英雄</th>
                  <th className="px-4 py-3 font-medium">
                    {isHistorical
                      ? `${activeLevelLabel}定榜战力`
                      : `${activeLevelLabel}战力`}
                  </th>
                  {isHistorical && (
                    <th className="px-4 py-3 font-medium">{deltaColumnLabel}</th>
                  )}
                  <th className="px-4 py-3 font-medium" title={REQUIRED_PEAK_RULE_NOTE}>
                    <div>需巅峰分</div>
                    <div className="text-[10px] font-normal text-[var(--muted)]/80">
                      满表现 6100
                    </div>
                  </th>
                  <th className="px-4 py-3 font-medium">对应战区</th>
                  {!isHistorical && (
                    <>
                      <th className="px-4 py-3 font-medium">大国标</th>
                      <th className="px-4 py-3 font-medium">小国标</th>
                      <th className="px-4 py-3 font-medium">最低省标</th>
                      <th className="px-4 py-3 font-medium">最低市标</th>
                    </>
                  )}
                  {isHistorical && !isHistoricalMonthly && (
                    <>
                      <th className="px-4 py-3 font-medium">小国标</th>
                      <th className="px-4 py-3 font-medium">最低省标</th>
                      <th className="px-4 py-3 font-medium">最低市标</th>
                    </>
                  )}
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => {
                  const peakEst = estimateRequiredPeakScore(row.power);
                  const isHighlighted = highlightedHeroId === row.hero.ename;
                  return (
                    <tr
                      key={row.hero.ename}
                      data-ranking-hero-id={row.hero.ename}
                      onClick={(e) =>
                        onSelectHero({ ename: row.hero.ename, name: row.hero.name }, zone, {
                          offsetTop: e.currentTarget.getBoundingClientRect().top,
                        })
                      }
                      className={`cursor-pointer border-b border-[var(--line)]/60 transition last:border-0 ${
                        isHighlighted
                          ? "bg-[rgba(212,175,106,0.12)] hover:bg-[rgba(212,175,106,0.16)]"
                          : "hover:bg-white/[0.03]"
                      }`}
                    >
                      <td
                        className={`px-4 py-2.5 tabular-nums ${
                          row.rank <= 3
                            ? "font-semibold text-[var(--gold-bright)]"
                            : "text-[var(--muted)]"
                        }`}
                      >
                        #{row.rank}
                      </td>
                      <td className="px-4 py-2.5">
                        <div className="flex items-center gap-2.5">
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img
                            src={row.hero.avatar}
                            alt={row.hero.name}
                            className="h-8 w-8 shrink-0 rounded-lg object-cover ring-1 ring-[var(--line)]"
                          />
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5">
                              <span className="truncate font-medium text-[var(--text)]">
                                {row.hero.name}
                              </span>
                              {isHighlighted && (
                                <span className="shrink-0 rounded-full border border-[rgba(212,175,106,0.45)] bg-[rgba(212,175,106,0.16)] px-1.5 py-0.5 text-[10px] text-[var(--gold-bright)]">
                                  上次查看
                                </span>
                              )}
                            </div>
                            {row.hero.title && (
                              <div className="truncate text-xs text-[var(--muted)]">
                                {row.hero.title}
                              </div>
                            )}
                          </div>
                        </div>
                      </td>
                      <td className="px-4 py-2.5">
                        <div className="flex items-center gap-2">
                          <span className="font-semibold tabular-nums text-[var(--gold-bright)]">
                            {formatPower(row.power)}
                          </span>
                          {!isHistorical && row.delta != null && (
                            <DeltaBadge delta={row.delta} />
                          )}
                        </div>
                      </td>
                      {isHistorical && (
                        <td className="px-4 py-2.5">
                          <DeltaBadge delta={row.delta} />
                        </td>
                      )}
                      <td
                        className="px-4 py-2.5 tabular-nums"
                        title={formatRequiredPeakTooltip(row.power)}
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
                      <td className="px-4 py-2.5 text-[var(--muted)]">{row.regionLabel}</td>
                      {!isHistorical && (
                        <>
                          <td
                            className="px-4 py-2.5 tabular-nums text-[var(--text)]"
                            title={formatRequiredPeakTooltip(row.grandNationalPower)}
                          >
                            {formatPower(row.grandNationalPower)}
                          </td>
                          <td
                            className="px-4 py-2.5 tabular-nums text-[var(--text)]"
                            title={formatRequiredPeakTooltip(row.nationalPower)}
                          >
                            {formatPower(row.nationalPower)}
                          </td>
                          <td
                            className="px-4 py-2.5 tabular-nums text-[var(--muted)]"
                            title={formatRequiredPeakTooltip(row.minProvincePower)}
                          >
                            {formatPower(row.minProvincePower)}
                          </td>
                          <td
                            className="px-4 py-2.5 tabular-nums text-[var(--muted)]"
                            title={formatRequiredPeakTooltip(row.minCityPower)}
                          >
                            {formatPower(row.minCityPower)}
                          </td>
                        </>
                      )}
                      {isHistorical && !isHistoricalMonthly && (
                        <>
                          <td
                            className="px-4 py-2.5 tabular-nums text-[var(--text)]"
                            title={formatRequiredPeakTooltip(row.nationalPower)}
                          >
                            {formatPower(row.nationalPower)}
                          </td>
                          <td
                            className="px-4 py-2.5 tabular-nums text-[var(--muted)]"
                            title={formatRequiredPeakTooltip(row.minProvincePower)}
                          >
                            {formatPower(row.minProvincePower)}
                          </td>
                          <td
                            className="px-4 py-2.5 tabular-nums text-[var(--muted)]"
                            title={formatRequiredPeakTooltip(row.minCityPower)}
                          >
                            {formatPower(row.minCityPower)}
                          </td>
                        </>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </>
        )}
      </div>
      <FormulaFooter items={RANKING_FORMULAS} />
    </section>
  );
}
