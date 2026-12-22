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
import type { PowerZone } from "@/lib/hero-power-api";
import { apiFetch } from "@/lib/client-fetch";
import {
  computeHeroPowerCurveComparison,
  formatSignedInt,
  formatSignedPercent,
  formatSignedRate,
} from "@/lib/hero-power-curve-stats";
import {
  estimateRequiredPeakScore,
  formatRequiredPeakTooltip,
  formatRequiredPeakValue,
  REQUIRED_PEAK_RULE_NOTE,
} from "@/lib/hero-power-peak";
import { HeroPowerForecastCard } from "@/components/hero-power-forecast-card";

type RangeKey = "12h" | "7d" | "30d" | "season";
type LevelKey = "grand_national" | "national" | "province" | "city";

type HistoryPoint = {
  recordedAt: string;
  grandNationalPower: number | null;
  nationalPower: number | null;
  provincePowers: Record<string, number>;
  cityPower: number | null;
  source: string;
  isSettlement?: boolean;
  weekKey?: string;
  weekLabel?: string;
  isMonthlySettlement?: boolean;
  monthKey?: string;
  monthLabel?: string;
};

type WeeklySettlement = {
  weekKey: string;
  weekLabel: string;
  settledAt: string;
  nationalPower: number | null;
  provincePowers: Record<string, number>;
  provincePower: number | null;
  cityPower: number | null;
  trigger: string;
};

type MonthlySettlement = {
  monthKey: string;
  monthLabel: string;
  settledAt: string;
  grandNationalPower: number;
  trigger: string;
};

type PlayerPowerPoint = {
  recordedAt: string;
  combatPower: number;
  source: string;
  result?: string | null;
};

type PlayerPowerSeries = {
  loggedIn: true;
  synced: boolean;
  syncing?: boolean;
  nickname: string | null;
  playerZone: PowerZone | null;
  latestPower: number | null;
  baselinePower: number | null;
  baselineAt: string | null;
  points: PlayerPowerPoint[];
};

type ChartPoint = {
  xKey: string;
  ts: number;
  time: string;
  fullTime: string;
  value: number | null;
  playerValue: number | null;
  source: string;
  isSettlement?: boolean;
  settlementKind?: "weekly" | "monthly";
  periodKey?: string;
  periodLabel?: string;
  weekKey?: string;
  weekLabel?: string;
  isMonthlySettlement?: boolean;
  monthKey?: string;
  monthLabel?: string;
  isPlayerEvent?: boolean;
  playerResult?: string | null;
  playerSource?: string | null;
};

type HistoryResponse = {
  monitor: {
    heroId: string;
    heroName: string;
    heroAvatar: string | null;
    zone: string;
    enabled: boolean;
    mode?: "monitor" | "auto_regions";
    intervalHours: number;
    lastAttemptAt: string | null;
    lastSyncedAt: string | null;
    lastSyncError: string | null;
    nextSyncAt: string | null;
  } | null;
  range: RangeKey;
  defaultProvince?: string | null;
  points: HistoryPoint[];
  settlements?: WeeklySettlement[];
  monthlySettlements?: MonthlySettlement[];
  playerPower?: PlayerPowerSeries | null;
};

const ZONE_LABELS: Record<PowerZone, string> = {
  aqq: "安卓 QQ",
  awx: "安卓 微信",
  iqq: "iOS QQ",
  iwx: "iOS 微信",
};

const RANGES: { value: RangeKey; label: string }[] = [
  { value: "12h", label: "12 小时" },
  { value: "7d", label: "每周" },
  { value: "30d", label: "每月" },
  { value: "season", label: "本赛季" },
];

const WEEKDAYS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"] as const;

const LEVELS: { value: LevelKey; label: string }[] = [
  { value: "grand_national", label: "大国标" },
  { value: "national", label: "小国标" },
  { value: "province", label: "省标" },
  { value: "city", label: "市标" },
];

const SETTLEMENT_ALIGN_BEFORE_MS = 2 * 60 * 60 * 1000;
const SETTLEMENT_ALIGN_AFTER_MS = 4 * 60 * 60 * 1000;
const SETTLEMENT_MAX_STEP_MS = 6 * 60 * 60 * 1000;

function isSeriesSettlementDrop(
  prev: number | null,
  next: number | null,
  level: LevelKey,
): boolean {
  if (
    prev == null ||
    next == null ||
    !Number.isFinite(prev) ||
    !Number.isFinite(next) ||
    prev <= 0 ||
    next <= 0
  ) {
    return false;
  }
  const drop = prev - next;
  if (drop < 800) return false;
  const ratio = drop / prev;
  if (level === "grand_national" || level === "national") return ratio >= 0.08;
  if (level === "province") return ratio >= 0.15;
  return ratio >= 0.25;
}

function formatAxisTick(ts: number, activeRange: RangeKey): string {
  const date = new Date(ts);
  if (Number.isNaN(date.getTime())) return "";
  const weekday = WEEKDAYS[date.getDay()];
  if (activeRange === "7d") {
    return `${format(date, "MM/dd")} ${weekday} ${format(date, "HH:mm")}`;
  }
  if (activeRange === "30d" || activeRange === "season") {
    return `${format(date, "MM/dd")} ${weekday}`;
  }
  return format(date, "MM/dd HH:mm");
}

function formatFullTime(ts: number): string {
  const date = new Date(ts);
  if (Number.isNaN(date.getTime())) return "";
  const weekday = WEEKDAYS[date.getDay()];
  return `${format(date, "yyyy-MM-dd")} ${weekday} ${format(date, "HH:mm")}`;
}

function alignWeeklySettlementMarkers(
  points: ChartPoint[],
  settlements: WeeklySettlement[],
  level: LevelKey,
): ChartPoint[] {
  if (points.length === 0 || settlements.length === 0) return points;

  const aligned = points.map((p) => ({
    ...p,
    isSettlement: false,
    settlementKind: undefined as "weekly" | "monthly" | undefined,
    periodKey: undefined as string | undefined,
    periodLabel: undefined as string | undefined,
    weekKey: undefined as string | undefined,
    weekLabel: undefined as string | undefined,
  }));
  const pointTimes = aligned.map((p) => Date.parse(p.xKey));
  const usedIndices = new Set<number>();

  for (const s of settlements) {
    const sMs = Date.parse(s.settledAt);
    if (!Number.isFinite(sMs)) continue;

    // 优先定位当前曲线在结算窗口内首次骤降的前一个点（解决分省异步刷新与监控时间错位）
    let targetIdx = -1;
    for (let i = 0; i < aligned.length - 1; i++) {
      if (usedIndices.has(i)) continue;
      const currMs = pointTimes[i];
      const nextMs = pointTimes[i + 1];
      if (!Number.isFinite(currMs) || !Number.isFinite(nextMs)) continue;
      if (currMs < sMs - SETTLEMENT_ALIGN_BEFORE_MS || currMs > sMs + SETTLEMENT_ALIGN_AFTER_MS) {
        continue;
      }
      if (nextMs - currMs > SETTLEMENT_MAX_STEP_MS) continue;
      if (isSeriesSettlementDrop(aligned[i].value, aligned[i + 1].value, level)) {
        targetIdx = i;
        break;
      }
    }

    // 窗口内未检测到该序列骤降时（如快照已清理、本赛季视图），保留服务端标注位置
    if (targetIdx < 0) {
      targetIdx = points.findIndex(
        (p, idx) => !usedIndices.has(idx) && p.isSettlement && p.weekKey === s.weekKey,
      );
    }

    if (targetIdx >= 0) {
      usedIndices.add(targetIdx);
      aligned[targetIdx].isSettlement = true;
      aligned[targetIdx].settlementKind = "weekly";
      aligned[targetIdx].periodKey = s.weekKey;
      aligned[targetIdx].periodLabel = s.weekLabel;
      aligned[targetIdx].weekKey = s.weekKey;
      aligned[targetIdx].weekLabel = s.weekLabel;
    }
  }

  return aligned;
}

function alignMonthlySettlementMarkers(points: ChartPoint[]): ChartPoint[] {
  return points.map((p) => {
    if (!p.isMonthlySettlement) {
      return {
        ...p,
        isSettlement: false,
        settlementKind: undefined,
        periodKey: undefined,
        periodLabel: undefined,
      };
    }
    return {
      ...p,
      isSettlement: true,
      settlementKind: "monthly",
      periodKey: p.monthKey,
      periodLabel: p.monthLabel,
    };
  });
}

function formatPower(value: number | null | undefined) {
  return value == null ? "—" : value.toLocaleString("zh-CN");
}

function valueForLevel(
  point: {
    grandNationalPower?: number | null;
    nationalPower: number | null;
    provincePowers: Record<string, number>;
    cityPower: number | null;
  } | undefined,
  level: LevelKey,
  province: string,
) {
  if (!point) return null;
  if (level === "grand_national") return point.grandNationalPower ?? null;
  if (level === "national") return point.nationalPower;
  if (level === "province") return point.provincePowers[province] ?? null;
  return point.cityPower;
}

function latestValueForLevel(
  points: HistoryPoint[] | undefined,
  level: LevelKey,
  province: string,
): number | null {
  if (!points || points.length === 0) return null;
  for (let i = points.length - 1; i >= 0; i--) {
    const val = valueForLevel(points[i], level, province);
    if (typeof val === "number" && Number.isFinite(val)) return val;
  }
  return null;
}

function levelSeriesName(level: LevelKey, selectedProvince: string) {
  if (level === "grand_national") return "大国标战力";
  if (level === "national") return "小国标战力";
  if (level === "province") return `${selectedProvince}省标战力`;
  return "最低市标战力";
}

function deltaTextClass(value: number | null | undefined) {
  if (value == null || Math.abs(value) < 0.05) return "text-[var(--muted)]";
  return value > 0 ? "text-amber-300" : "text-[var(--teal)]";
}

function deltaBadgeClass(value: number | null | undefined) {
  if (value == null || Math.abs(value) < 0.05) {
    return "border-[var(--line)] bg-black/20 text-[var(--muted)]";
  }
  return value > 0
    ? "border-amber-400/35 bg-amber-500/10 text-amber-300"
    : "border-[rgba(61,155,143,0.45)] bg-[rgba(61,155,143,0.12)] text-[var(--teal)]";
}

export function HeroPowerHistoryChart({
  heroId,
  zone,
  active = true,
}: {
  heroId: string;
  zone: PowerZone;
  active?: boolean;
}) {
  const [range, setRange] = useState<RangeKey>("12h");
  const [level, setLevel] = useState<LevelKey>("province");
  const [provinceChoice, setProvinceChoice] = useState("");
  const [showMyPower, setShowMyPower] = useState(true);
  const [data, setData] = useState<HistoryResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [refreshKey, setRefreshKey] = useState(0);
  const pollCountRef = useRef<{ key: string; count: number }>({ key: "", count: 0 });

  useEffect(() => {
    let cancelled = false;

    const params = new URLSearchParams({ heroId, zone, range });
    apiFetch(`/api/hero-power/history?${params}`)
      .then(async (res) => {
        const json = await res.json();
        if (cancelled) return;
        if (!json.ok) {
          setError(json.error || "加载监测曲线失败");
          setData(null);
          return;
        }
        setData(json.data as HistoryResponse);
      })
      .catch(() => {
        if (!cancelled) setError("网络错误，无法加载监测曲线");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [heroId, zone, range, refreshKey]);

  const isPlayerSyncing = Boolean(data?.playerPower?.syncing);
  useEffect(() => {
    if (!isPlayerSyncing) return;
    const scopeKey = `${heroId}:${zone}:${range}`;
    if (pollCountRef.current.key !== scopeKey) {
      pollCountRef.current = { key: scopeKey, count: 0 };
    }
    if (pollCountRef.current.count >= 5) return;

    let cancelled = false;
    const timer = setTimeout(() => {
      pollCountRef.current.count += 1;
      const params = new URLSearchParams({ heroId, zone, range });
      apiFetch(`/api/hero-power/history?${params}`)
        .then(async (res) => {
          const json = await res.json();
          if (cancelled || !json.ok) return;
          setData(json.data as HistoryResponse);
        })
        .catch(() => {
          // ignore transient silent poll errors
        });
    }, 6000);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [isPlayerSyncing, data, heroId, zone, range]);

  const activeLevel = LEVELS.find((item) => item.value === level) || LEVELS[0];
  const provinceNames = useMemo(
    () =>
      Array.from(
        new Set([
          ...(data?.points || []).flatMap((point) =>
            Object.keys(point.provincePowers || {}),
          ),
          ...(data?.settlements || []).flatMap((s) =>
            Object.keys(s.provincePowers || {}),
          ),
        ]),
      ).sort((a, b) => a.localeCompare(b, "zh-CN")),
    [data?.points, data?.settlements],
  );
  const fallbackProvince =
    data?.defaultProvince && provinceNames.includes(data.defaultProvince)
      ? data.defaultProvince
      : provinceNames[0] || "";
  const selectedProvince = provinceNames.includes(provinceChoice)
    ? provinceChoice
    : fallbackProvince;
  const activeRange = data?.range ?? range;
  const playerPower = data?.playerPower ?? null;
  const hasPlayerSeries = Boolean(
    playerPower?.loggedIn &&
      playerPower.synced &&
      (playerPower.points.length > 0 || playerPower.baselinePower != null),
  );
  const showPlayerLine = showMyPower && hasPlayerSeries;
  const isGrandNational = level === "grand_national";

  const { chartData, thresholdPoints, settlementPoints } = useMemo(() => {
    const rawThreshold = (data?.points || [])
      .map<ChartPoint | null>((point) => {
        const value = valueForLevel(point, level, selectedProvince);
        if (typeof value !== "number") return null;
        const ts = Date.parse(point.recordedAt);
        if (!Number.isFinite(ts)) return null;
        return {
          xKey: point.recordedAt,
          ts,
          time: formatAxisTick(ts, activeRange),
          fullTime: formatFullTime(ts),
          value,
          playerValue: null,
          source: point.source,
          isSettlement: point.isSettlement,
          weekKey: point.weekKey,
          weekLabel: point.weekLabel,
          isMonthlySettlement: point.isMonthlySettlement,
          monthKey: point.monthKey,
          monthLabel: point.monthLabel,
        };
      })
      .filter((point): point is ChartPoint => point !== null);

    // 大国标直接使用月定榜标注；其余级别沿用周结算骤降对齐
    const alignedThreshold = isGrandNational
      ? alignMonthlySettlementMarkers(rawThreshold)
      : alignWeeklySettlementMarkers(rawThreshold, data?.settlements || [], level);
    const settlementsOnCurve = alignedThreshold.filter(
      (point): point is ChartPoint & { value: number } =>
        Boolean(point.isSettlement) && typeof point.value === "number",
    );

    if (!showPlayerLine || !playerPower || alignedThreshold.length === 0) {
      return {
        chartData: alignedThreshold,
        thresholdPoints: alignedThreshold,
        settlementPoints: settlementsOnCurve,
      };
    }

    const minTs = alignedThreshold[0].ts;
    const maxTs = alignedThreshold[alignedThreshold.length - 1].ts;

    let effectiveBaseline: number | null = playerPower.baselinePower ?? null;
    const sortedPlayerEvents = playerPower.points
      .map((ev) => ({ ...ev, ts: Date.parse(ev.recordedAt) }))
      .filter((ev) => Number.isFinite(ev.ts) && ev.combatPower > 0)
      .sort((a, b) => a.ts - b.ts);

    const byTs = new Map<number, ChartPoint>();
    for (const point of alignedThreshold) {
      byTs.set(point.ts, { ...point });
    }

    for (const ev of sortedPlayerEvents) {
      if (ev.ts < minTs) {
        effectiveBaseline = ev.combatPower;
        continue;
      }
      if (ev.ts > maxTs) continue;
      const existing = byTs.get(ev.ts);
      if (existing) {
        existing.playerValue = ev.combatPower;
        existing.isPlayerEvent = true;
        existing.playerResult = ev.result ?? null;
        existing.playerSource = ev.source;
      } else {
        byTs.set(ev.ts, {
          xKey: ev.recordedAt,
          ts: ev.ts,
          time: formatAxisTick(ev.ts, activeRange),
          fullTime: formatFullTime(ev.ts),
          value: null,
          playerValue: ev.combatPower,
          source: "player",
          isPlayerEvent: true,
          playerResult: ev.result ?? null,
          playerSource: ev.source,
        });
      }
    }

    const merged = Array.from(byTs.values()).sort((a, b) => a.ts - b.ts);
    let runningPlayerPower = effectiveBaseline;
    for (const point of merged) {
      if (point.isPlayerEvent && typeof point.playerValue === "number") {
        runningPlayerPower = point.playerValue;
      } else if (runningPlayerPower != null) {
        point.playerValue = runningPlayerPower;
      }
    }

    return {
      chartData: merged,
      thresholdPoints: alignedThreshold,
      settlementPoints: settlementsOnCurve,
    };
  }, [
    data?.points,
    data?.settlements,
    isGrandNational,
    level,
    selectedProvince,
    activeRange,
    showPlayerLine,
    playerPower,
  ]);

  const curveComparison = useMemo(
    () =>
      computeHeroPowerCurveComparison({
        range: activeRange,
        level,
        thresholdPoints: thresholdPoints
          .filter(
            (p): p is ChartPoint & { value: number } =>
              typeof p.value === "number" && Number.isFinite(p.value),
          )
          .map((p) => ({ ts: p.ts, value: p.value })),
        settlementPoints: settlementPoints
          .filter(
            (p): p is ChartPoint & { value: number; periodKey: string } =>
              typeof p.value === "number" && Boolean(p.periodKey),
          )
          .map((p) => ({
            ts: p.ts,
            value: p.value,
            periodKey: p.periodKey,
            periodLabel: p.periodLabel || p.periodKey,
            kind: p.settlementKind || (isGrandNational ? "monthly" : "weekly"),
          })),
      }),
    [activeRange, level, thresholdPoints, settlementPoints, isGrandNational],
  );

  const recentSettlements = useMemo(() => {
    if (isGrandNational) {
      return (data?.monthlySettlements || [])
        .map((m) => ({
          key: m.monthKey,
          label: m.monthLabel,
          value: m.grandNationalPower,
        }))
        .reverse()
        .slice(0, 4);
    }
    const alignedByWeek = new Map<string, number>();
    for (const point of settlementPoints) {
      if (point.weekKey) alignedByWeek.set(point.weekKey, point.value);
    }
    return (data?.settlements || [])
      .map((s) => ({
        key: s.weekKey,
        label: s.weekLabel,
        value: alignedByWeek.get(s.weekKey) ?? valueForLevel(s, level, selectedProvince),
      }))
      .filter(
        (item): item is { key: string; label: string; value: number } =>
          typeof item.value === "number",
      )
      .reverse()
      .slice(0, 4);
  }, [
    isGrandNational,
    data?.monthlySettlements,
    data?.settlements,
    settlementPoints,
    level,
    selectedProvince,
  ]);

  const latestActiveThreshold = latestValueForLevel(data?.points, level, selectedProvince);
  const latestActivePeakEstimate = estimateRequiredPeakScore(latestActiveThreshold);
  const playerDiff =
    playerPower?.latestPower != null && latestActiveThreshold != null
      ? playerPower.latestPower - latestActiveThreshold
      : null;

  const xDomain = useMemo<[number, number] | ["dataMin", "dataMax"] | undefined>(() => {
    if (chartData.length === 0) return undefined;
    const minTs = chartData[0].ts;
    const maxTs = chartData[chartData.length - 1].ts;
    if (minTs === maxTs) return [minTs - 3_600_000, maxTs + 3_600_000];
    return ["dataMin", "dataMax"];
  }, [chartData]);

  const values: number[] = [];
  for (const point of chartData) {
    if (typeof point.value === "number" && Number.isFinite(point.value)) {
      values.push(point.value);
    }
    if (
      showPlayerLine &&
      typeof point.playerValue === "number" &&
      Number.isFinite(point.playerValue)
    ) {
      values.push(point.playerValue);
    }
  }
  const minValue = values.length ? Math.min(...values) : null;
  const maxValue = values.length ? Math.max(...values) : null;
  const yDomain =
    minValue == null || maxValue == null
      ? undefined
      : ([
          Math.max(0, minValue - Math.max(1, Math.ceil((maxValue - minValue) * 0.15))),
          maxValue + Math.max(1, Math.ceil((maxValue - minValue) * 0.15)),
        ] as [number, number]);

  function changeRange(nextRange: RangeKey) {
    if (nextRange === range) return;
    setError("");
    setLoading(true);
    setRange(nextRange);
  }

  function refresh() {
    setError("");
    setLoading(true);
    setRefreshKey((value) => value + 1);
  }

  if (loading && !data) {
    return (
      <section className="panel px-5 py-6 text-sm text-[var(--muted)]">
        正在加载 {ZONE_LABELS[zone]} 战力监测曲线…
      </section>
    );
  }

  if (error) {
    return (
      <section className="panel px-5 py-6 text-sm text-[var(--crimson)]">{error}</section>
    );
  }

  if (!data?.monitor) {
    return (
      <section className="panel px-5 py-6">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-lg text-[var(--gold-bright)]">战力变化监测</h2>
          <span className="rounded-full border border-[rgba(212,175,106,0.45)] bg-[rgba(212,175,106,0.12)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--gold-bright)]">
            {ZONE_LABELS[zone]}
          </span>
        </div>
        <p className="mt-2 text-sm text-[var(--muted)]">
          正在等待全英雄自动采集，首次采集完成后即可查看大国标、小国标、省标与市标变化曲线。
        </p>
      </section>
    );
  }

  const displayedZone = (data.monitor.zone as PowerZone | undefined) ?? zone;
  const displayedZoneLabel = ZONE_LABELS[displayedZone] || ZONE_LABELS[zone];
  const isAutoRegions = data.monitor.mode === "auto_regions";
  const currentSeriesName = levelSeriesName(level, selectedProvince);

  return (
    <section className="panel overflow-hidden">
      <div className="flex flex-wrap items-start justify-between gap-4 border-b border-[var(--line)] px-5 py-4">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-lg text-[var(--gold-bright)]">战力变化监测</h2>
            <span className="rounded-full border border-[rgba(212,175,106,0.45)] bg-[rgba(212,175,106,0.12)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--gold-bright)]">
              {displayedZoneLabel}
            </span>
            <span
              className={`rounded-full border px-2 py-0.5 text-[11px] ${
                data.monitor.enabled
                  ? "border-[rgba(61,155,143,0.45)] text-[var(--teal)]"
                  : "border-[var(--line)] text-[var(--muted)]"
              }`}
            >
              {!data.monitor.enabled
                ? "已暂停"
                : isAutoRegions
                  ? "全英雄每 1 小时采集"
                  : `每 ${data.monitor.intervalHours} 小时采集`}
            </span>
          </div>
          <p className="mt-1 text-xs text-[var(--muted)]">
            {isAutoRegions
              ? "大国标每月 1 日定榜（保留 1 年），其余每周一定榜（保留 4 个月）；省/市标每小时记录（保留 30 天），国标慢通道滚动更新。"
              : "大国标为全国前 10 门槛，小国标为全国前 100 门槛，省标为所选省份门槛，市标为全国最低门槛；大国标每月定榜，其余每周定榜。"}
            {data.monitor.lastSyncedAt
              ? ` 最近采集 ${format(new Date(data.monitor.lastSyncedAt), "MM-dd HH:mm")}`
              : " 尚无采集记录"}
          </p>
          {data.monitor.lastSyncError && (
            <p className="mt-1 text-xs text-[var(--crimson)]">
              最近采集异常：{data.monitor.lastSyncError}
            </p>
          )}
        </div>
        <button
          type="button"
          className="btn btn-ghost !px-3 !py-1.5 text-xs"
          onClick={refresh}
          disabled={loading}
        >
          {loading ? "刷新中…" : "刷新曲线"}
        </button>
      </div>

      <div className="space-y-5 p-5">
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {LEVELS.map((item) => {
            const latestVal = latestValueForLevel(data.points, item.value, selectedProvince);
            const peakEst = estimateRequiredPeakScore(latestVal);
            return (
              <div
                key={item.value}
                className="rounded-xl border border-[var(--line)] bg-black/15 px-3 py-2.5"
              >
                <div className="truncate text-xs text-[var(--muted)]">
                  {item.value === "grand_national"
                    ? "大国标战力"
                    : item.value === "national"
                      ? "小国标战力"
                      : item.value === "province"
                        ? `省标 · ${selectedProvince || "选择省份"}`
                        : "最低市标战力"}
                </div>
                <div className="mt-1 truncate text-base font-semibold tabular-nums text-[var(--text)]">
                  {formatPower(latestVal)}
                </div>
                <div
                  className={`mt-0.5 truncate text-[11px] tabular-nums ${
                    peakEst && !peakEst.noPeakRequired
                      ? "text-[var(--teal)]"
                      : "text-[var(--muted)]"
                  }`}
                  title={formatRequiredPeakTooltip(latestVal)}
                >
                  需巅峰 {formatRequiredPeakValue(latestVal)}
                </div>
              </div>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex rounded-full border border-[var(--line)] p-1">
            {LEVELS.map((item) => (
              <button
                key={item.value}
                type="button"
                onClick={() => setLevel(item.value)}
                className={`rounded-full px-3 py-1 text-xs transition ${
                  level === item.value
                    ? "bg-[var(--gold)] text-[#1a1408]"
                    : "text-[var(--muted)] hover:text-[var(--text)]"
                }`}
              >
                {item.label}
              </button>
            ))}
          </div>
          {level === "province" && (
            <label className="flex items-center gap-2 text-xs text-[var(--muted)]">
              省份
              <select
                className="input !w-auto min-w-32 !py-1.5"
                value={selectedProvince}
                onChange={(event) => setProvinceChoice(event.target.value)}
                disabled={provinceNames.length === 0}
              >
                {provinceNames.length === 0 ? (
                  <option value="">暂无分省数据</option>
                ) : (
                  provinceNames.map((province) => (
                    <option key={province} value={province}>
                      {province}
                    </option>
                  ))
                )}
              </select>
            </label>
          )}
          {playerPower?.loggedIn && (
            <button
              type="button"
              role="switch"
              aria-checked={showMyPower}
              onClick={() => setShowMyPower((v) => !v)}
              className="flex items-center gap-2 rounded-full border border-[var(--line)] bg-black/20 px-3 py-1.5 text-xs transition hover:border-sky-400/50"
            >
              <span
                className={`h-2 w-2 rounded-full ${
                  showMyPower ? "bg-sky-400" : "bg-[var(--muted)]/50"
                }`}
              />
              <span className={showMyPower ? "text-[var(--text)]" : "text-[var(--muted)]"}>
                我的战力
              </span>
              <span
                className={`relative inline-flex h-4 w-7 items-center rounded-full transition ${
                  showMyPower ? "bg-sky-500/70" : "bg-white/15"
                }`}
              >
                <span
                  className={`inline-block h-3 w-3 rounded-full bg-white transition ${
                    showMyPower ? "translate-x-3.5" : "translate-x-0.5"
                  }`}
                />
              </span>
            </button>
          )}
          <div className="flex rounded-full border border-[var(--line)] p-1">
            {RANGES.map((item) => (
              <button
                key={item.value}
                type="button"
                onClick={() => changeRange(item.value)}
                className={`rounded-full px-3 py-1 text-xs transition ${
                  range === item.value
                    ? "bg-[var(--teal)] text-[#071512]"
                    : "text-[var(--muted)] hover:text-[var(--text)]"
                }`}
              >
                {item.label}
              </button>
            ))}
          </div>
        </div>

        {showMyPower && playerPower?.loggedIn && (
          <div className="flex flex-wrap items-center gap-2 rounded-xl border border-sky-400/25 bg-sky-500/10 px-3 py-2 text-xs">
            <span className="h-2 w-2 shrink-0 rounded-full bg-sky-400" />
            {playerPower.latestPower != null ? (
              <>
                <span className="font-medium text-sky-300">
                  我的战力（{playerPower.nickname || "当前账号"}
                  {playerPower.playerZone && playerPower.playerZone !== zone
                    ? ` · ${ZONE_LABELS[playerPower.playerZone]}`
                    : ""}
                  ）
                </span>
                <span className="rounded-full border border-sky-400/35 bg-black/20 px-2.5 py-0.5 font-semibold tabular-nums text-sky-200">
                  {formatPower(playerPower.latestPower)}
                </span>
                {playerDiff != null && (
                  <span
                    className={`rounded-full border px-2 py-0.5 tabular-nums ${
                      playerDiff >= 0
                        ? "border-[rgba(61,155,143,0.45)] bg-[rgba(61,155,143,0.12)] text-[var(--teal)]"
                        : "border-amber-400/35 bg-amber-500/10 text-amber-200"
                    }`}
                  >
                    {playerDiff >= 0
                      ? `领先 +${playerDiff.toLocaleString("zh-CN")}`
                      : `还差 ${Math.abs(playerDiff).toLocaleString("zh-CN")}`}
                  </span>
                )}
                {playerPower.syncing && (
                  <span className="text-[var(--muted)]">历史曲线同步中…</span>
                )}
              </>
            ) : playerPower.syncing ? (
              <span className="text-[var(--muted)]">
                正在自动同步你的营地战绩与英雄战力，稍候片刻将自动更新对比曲线…
              </span>
            ) : !playerPower.synced ? (
              <span className="text-[var(--muted)]">
                暂未获取到你的营地战绩（可能隐藏了战绩或未绑定游戏角色）
              </span>
            ) : (
              <span className="text-[var(--muted)]">
                你（{playerPower.nickname || "当前账号"}）暂无该英雄的战力记录
              </span>
            )}
          </div>
        )}

        {recentSettlements.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 rounded-xl border border-amber-500/25 bg-amber-500/10 px-3 py-2 text-xs">
            <span className="font-medium text-amber-300">
              {isGrandNational ? "月定榜分" : "周定榜分"}
            </span>
            {recentSettlements.map((item) => (
              <span
                key={item.key}
                className="rounded-full border border-amber-400/35 bg-black/20 px-2.5 py-0.5 tabular-nums text-amber-200"
                title={formatRequiredPeakTooltip(item.value)}
              >
                {item.label} · {formatPower(item.value)}
              </span>
            ))}
          </div>
        )}

        {chartData.length === 0 ? (
          <div className="flex h-64 items-center justify-center text-sm text-[var(--muted)]">
            {level === "province" && !selectedProvince
              ? "暂无分省省标数据，等待下一次采集"
              : `当前时间跨度内暂无${activeLevel.label}数据`}
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_248px] lg:items-stretch">
            <div className="h-64 min-w-0 lg:h-72">
              {active && (
                <ResponsiveContainer width="100%" height="100%">
                <LineChart data={chartData} margin={{ top: 18, right: 12, left: 4, bottom: 0 }}>
                <CartesianGrid stroke="rgba(255,255,255,0.06)" vertical={false} />
                <XAxis
                  dataKey="ts"
                  type="number"
                  scale="time"
                  domain={xDomain || ["dataMin", "dataMax"]}
                  tick={{ fill: "#9aa6b8", fontSize: 11 }}
                  axisLine={false}
                  tickLine={false}
                  minTickGap={activeRange === "12h" ? 44 : 56}
                  tickFormatter={(value) => formatAxisTick(Number(value), activeRange)}
                />
                <YAxis
                  tick={{ fill: "#9aa6b8", fontSize: 11 }}
                  axisLine={false}
                  tickLine={false}
                  width={64}
                  domain={yDomain || ["auto", "auto"]}
                  allowDecimals={false}
                  tickFormatter={(value) => Number(value).toLocaleString("zh-CN")}
                />
                {settlementPoints.map((point) => (
                  <ReferenceLine
                    key={`settlement-${point.xKey}`}
                    x={point.ts}
                    stroke="#fb923c"
                    strokeDasharray="4 3"
                    label={{
                      value: `${isGrandNational ? "月定榜" : "周定榜"} ${point.value.toLocaleString("zh-CN")}`,
                      position: "insideTopRight",
                      fill: "#fdba74",
                      fontSize: 11,
                    }}
                  />
                ))}
                <Tooltip
                  contentStyle={{
                    background: "#121a2b",
                    border: "1px solid rgba(212,175,106,0.25)",
                    borderRadius: 12,
                  }}
                  labelStyle={{ color: "#f0d78c" }}
                  formatter={(value, name, item) => {
                    const entry = item as { dataKey?: string; payload?: ChartPoint } | undefined;
                    if (entry?.dataKey === "playerValue" || name === "我的战力") {
                      const pt = entry?.payload;
                      if (pt?.isPlayerEvent && pt.playerSource === "live") {
                        return [
                          value == null ? "—" : Number(value).toLocaleString("zh-CN"),
                          "我的当前战力",
                        ];
                      }
                      const resultText =
                        pt?.isPlayerEvent && pt.playerResult === "win"
                          ? "（胜）"
                          : pt?.isPlayerEvent && pt.playerResult === "lose"
                            ? "（负）"
                            : "";
                      return [
                        value == null ? "—" : Number(value).toLocaleString("zh-CN"),
                        `我的战力${resultText}`,
                      ];
                    }
                    const numericValue =
                      value == null || value === "" ? Number.NaN : Number(value);
                    return [
                      Number.isFinite(numericValue)
                        ? `${numericValue.toLocaleString("zh-CN")}（需巅峰 ${formatRequiredPeakValue(numericValue)}）`
                        : "—",
                      currentSeriesName,
                    ];
                  }}
                  labelFormatter={(_, payload) => {
                    const point = payload?.[0]?.payload as ChartPoint | undefined;
                    if (!point?.fullTime) return "";
                    if (point.value == null && point.isPlayerEvent) {
                      if (point.playerSource === "live") {
                        return `${point.fullTime} · 我的当前战力`;
                      }
                      if (point.playerSource === "manual") {
                        return `${point.fullTime} · 手动录入`;
                      }
                      const resultText =
                        point.playerResult === "win"
                          ? "（胜）"
                          : point.playerResult === "lose"
                            ? "（负）"
                            : "";
                      return `${point.fullTime} · 我的对局${resultText}`;
                    }
                    if (point.isSettlement || point.source === "settlement" || point.source === "monthly_settlement") {
                      const tag = isGrandNational || point.settlementKind === "monthly" ? "月定榜分" : "周定榜分";
                      const pLabel = point.periodLabel || point.monthLabel || point.weekLabel;
                      return `${point.fullTime} · ${tag}${pLabel ? ` (${pLabel})` : ""}`;
                    }
                    const sourceLabel =
                      point.source === "manual"
                        ? " · 手动"
                        : point.source === "initial"
                          ? " · 初始"
                          : " · 自动";
                    return `${point.fullTime}${sourceLabel}`;
                  }}
                />
                <Line
                  type="monotone"
                  dataKey="value"
                  connectNulls
                  name={currentSeriesName}
                  stroke="#f0d78c"
                  strokeWidth={2.5}
                  dot={(dotProps) => {
                    const { cx, cy, payload, index } = dotProps as {
                      cx?: number;
                      cy?: number;
                      payload?: ChartPoint;
                      index?: number;
                    };
                    const key = payload?.xKey ?? index ?? "dot";
                    if (
                      typeof cx !== "number" ||
                      typeof cy !== "number" ||
                      payload?.value == null
                    ) {
                      return <g key={key} />;
                    }
                    if (payload?.isSettlement) {
                      return (
                        <circle
                          key={key}
                          cx={cx}
                          cy={cy}
                          r={5.5}
                          fill="#fb923c"
                          stroke="#121a2b"
                          strokeWidth={2}
                        />
                      );
                    }
                    if (chartData.length <= 48) {
                      return (
                        <circle
                          key={key}
                          cx={cx}
                          cy={cy}
                          r={3.5}
                          fill="#f0d78c"
                          strokeWidth={0}
                        />
                      );
                    }
                    return <g key={key} />;
                  }}
                  activeDot={{ r: 5.5, fill: "#f0d78c" }}
                />
                {showPlayerLine && (
                  <Line
                    type="stepAfter"
                    dataKey="playerValue"
                    name="我的战力"
                    stroke="#38bdf8"
                    strokeWidth={2}
                    connectNulls
                    dot={(dotProps) => {
                      const { cx, cy, payload, index } = dotProps as {
                        cx?: number;
                        cy?: number;
                        payload?: ChartPoint;
                        index?: number;
                      };
                      const key = `player-${payload?.xKey ?? index ?? "dot"}`;
                      if (
                        typeof cx !== "number" ||
                        typeof cy !== "number" ||
                        !payload?.isPlayerEvent ||
                        payload.playerValue == null
                      ) {
                        return <g key={key} />;
                      }
                      return (
                        <circle
                          key={key}
                          cx={cx}
                          cy={cy}
                          r={4}
                          fill="#38bdf8"
                          stroke="#121a2b"
                          strokeWidth={1.5}
                        />
                      );
                    }}
                    activeDot={{ r: 5.5, fill: "#38bdf8" }}
                  />
                )}
              </LineChart>
            </ResponsiveContainer>
              )}
            </div>

            <aside className="flex flex-col justify-between gap-3 rounded-2xl border border-[var(--line)] bg-black/20 p-3.5">
              <div className="space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-medium text-[var(--gold-bright)]">
                    增减比较
                  </span>
                  <span className="rounded-full border border-[var(--line)] bg-black/20 px-2 py-0.5 text-[10px] text-[var(--muted)]">
                    {curveComparison.headlineIsSettlement
                      ? "定榜对比"
                      : RANGES.find((item) => item.value === activeRange)?.label || activeRange}
                  </span>
                </div>

                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-1">
                  <div className="rounded-xl border border-white/10 bg-white/[0.03] px-3 py-2.5">
                    <div className="text-[11px] text-[var(--muted)]">
                      {curveComparison.headlineTitle}
                    </div>
                    <div className="mt-1 flex flex-wrap items-baseline gap-2">
                      <span
                        className={`text-xl font-semibold tabular-nums ${deltaTextClass(curveComparison.delta)}`}
                      >
                        {curveComparison.delta == null
                          ? "—"
                          : curveComparison.delta === 0
                            ? "持平"
                            : formatSignedInt(curveComparison.delta)}
                      </span>
                      {curveComparison.delta != null &&
                        curveComparison.delta !== 0 &&
                        curveComparison.percent != null && (
                          <span
                            className={`rounded-full border px-2 py-0.5 text-[11px] font-medium tabular-nums ${deltaBadgeClass(curveComparison.delta)}`}
                          >
                            {formatSignedPercent(curveComparison.percent)}
                          </span>
                        )}
                    </div>
                    <div className="mt-1 text-[11px] tabular-nums text-[var(--muted)]">
                      {curveComparison.startValue != null && curveComparison.endValue != null
                        ? `${formatPower(curveComparison.startValue)} → ${formatPower(curveComparison.endValue)}`
                        : "暂无对比基线"}
                    </div>
                    {curveComparison.startLabel && curveComparison.endLabel && (
                      <div className="mt-0.5 text-[10px] tabular-nums text-[var(--muted)]/80">
                        {curveComparison.startLabel} → {curveComparison.endLabel}
                      </div>
                    )}
                  </div>

                  <div className="rounded-xl border border-white/10 bg-white/[0.03] px-3 py-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-1.5">
                      <span className="text-[11px] text-[var(--muted)]">
                        {curveComparison.rateLabel}
                      </span>
                      {curveComparison.rateTag && (
                        <span className="rounded-full border border-amber-400/30 bg-amber-500/10 px-1.5 py-0.5 text-[10px] text-amber-200">
                          {curveComparison.rateTag}
                        </span>
                      )}
                    </div>
                    <div className="mt-1 flex items-baseline gap-1.5">
                      <span
                        className={`text-xl font-semibold tabular-nums ${deltaTextClass(curveComparison.rateValue)}`}
                      >
                        {curveComparison.rateValue == null
                          ? "—"
                          : formatSignedRate(curveComparison.rateValue)}
                      </span>
                      <span className="text-xs text-[var(--muted)]">
                        {curveComparison.rateUnit}
                      </span>
                    </div>
                    <div className="mt-1 text-[10px] leading-relaxed text-[var(--muted)]/85">
                      {curveComparison.rateBasis || curveComparison.rateEmptyHint}
                    </div>
                  </div>
                </div>
              </div>

              <div className="space-y-1.5 border-t border-white/10 pt-2.5 text-[11px]">
                {curveComparison.latestStep && (
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate text-[var(--muted)]" title={curveComparison.latestStep.label}>
                      较上期定榜
                    </span>
                    <span
                      className={`shrink-0 font-medium tabular-nums ${deltaTextClass(curveComparison.latestStep.delta)}`}
                    >
                      {curveComparison.latestStep.delta === 0
                        ? "持平"
                        : formatSignedInt(curveComparison.latestStep.delta)}
                    </span>
                  </div>
                )}
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[var(--muted)]">区间最高 / 最低</span>
                  <span className="tabular-nums text-[var(--text)]">
                    {formatPower(curveComparison.maxValue)} / {formatPower(curveComparison.minValue)}
                  </span>
                </div>
                {curveComparison.amplitude != null && (
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[var(--muted)]">区间振幅</span>
                    <span className="tabular-nums text-[var(--text)]">
                      {formatPower(curveComparison.amplitude)}
                    </span>
                  </div>
                )}
                <div className="border-t border-white/10 pt-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[var(--muted)]">满表现 6100 需巅峰</span>
                    <span
                      className={`shrink-0 font-medium tabular-nums ${
                        latestActivePeakEstimate && !latestActivePeakEstimate.noPeakRequired
                          ? "text-[var(--teal)]"
                          : "text-[var(--muted)]"
                      }`}
                      title={formatRequiredPeakTooltip(latestActiveThreshold)}
                    >
                      {latestActivePeakEstimate
                        ? latestActivePeakEstimate.noPeakRequired
                          ? "≤1200 分"
                          : `${latestActivePeakEstimate.peakScore} 分 (${latestActivePeakEstimate.requiredCoefficientPct.toFixed(1)}%)`
                        : "—"}
                    </span>
                  </div>
                  <div
                    className="mt-0.5 text-[10px] leading-relaxed text-[var(--muted)]/80"
                    title={REQUIRED_PEAK_RULE_NOTE}
                  >
                    按最新战力规则估算，不含挑战赛
                  </div>
                </div>
              </div>
            </aside>
          </div>
        )}

        <HeroPowerForecastCard
          heroId={heroId}
          zone={zone}
          level={level}
          province={level === "province" ? selectedProvince : undefined}
          active={active}
          playerLatestPower={playerPower?.loggedIn ? playerPower.latestPower : null}
        />
      </div>
    </section>
  );
}
