"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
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

type RangeKey = "12h" | "7d" | "30d";
type LevelKey = "national" | "province" | "city";

type HistoryPoint = {
  recordedAt: string;
  nationalPower: number | null;
  provincePowers: Record<string, number>;
  cityPower: number | null;
  source: string;
  isSettlement?: boolean;
  weekKey?: string;
  weekLabel?: string;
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

type PlayerPowerPoint = {
  recordedAt: string;
  combatPower: number;
  source: string;
  result?: string | null;
};

type PlayerPowerSeries = {
  loggedIn: true;
  synced: boolean;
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
  weekKey?: string;
  weekLabel?: string;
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
];

const WEEKDAYS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"] as const;

const LEVELS: { value: LevelKey; label: string }[] = [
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
  if (level === "national") return ratio >= 0.08;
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
  if (activeRange === "30d") {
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

function alignSettlementMarkers(
  points: ChartPoint[],
  settlements: WeeklySettlement[],
  level: LevelKey,
): ChartPoint[] {
  if (points.length === 0 || settlements.length === 0) return points;

  const aligned = points.map((p) => ({
    ...p,
    isSettlement: false,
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

    // 窗口内未检测到该序列骤降时（如快照已清理、仅剩独立结算点），保留服务端标注位置
    if (targetIdx < 0) {
      targetIdx = points.findIndex(
        (p, idx) => !usedIndices.has(idx) && p.isSettlement && p.weekKey === s.weekKey,
      );
    }

    if (targetIdx >= 0) {
      usedIndices.add(targetIdx);
      aligned[targetIdx].isSettlement = true;
      aligned[targetIdx].weekKey = s.weekKey;
      aligned[targetIdx].weekLabel = s.weekLabel;
    }
  }

  return aligned;
}

function formatPower(value: number | null | undefined) {
  return value == null ? "—" : value.toLocaleString("zh-CN");
}

function valueForLevel(
  point: {
    nationalPower: number | null;
    provincePowers: Record<string, number>;
    cityPower: number | null;
  } | undefined,
  level: LevelKey,
  province: string,
) {
  if (!point) return null;
  if (level === "national") return point.nationalPower;
  if (level === "province") return point.provincePowers[province] ?? null;
  return point.cityPower;
}

export function HeroPowerHistoryChart({
  heroId,
  zone,
}: {
  heroId: string;
  zone: PowerZone;
}) {
  const [range, setRange] = useState<RangeKey>("12h");
  const [level, setLevel] = useState<LevelKey>("province");
  const [provinceChoice, setProvinceChoice] = useState("");
  const [showMyPower, setShowMyPower] = useState(true);
  const [data, setData] = useState<HistoryResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [refreshKey, setRefreshKey] = useState(0);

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

  const { chartData, settlementPoints } = useMemo(() => {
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
        };
      })
      .filter((point): point is ChartPoint => point !== null);

    // 仅基于门槛序列定位悬崖边缘周结算点，避免玩家对局事件干扰结算标注
    const alignedThreshold = alignSettlementMarkers(
      rawThreshold,
      data?.settlements || [],
      level,
    );
    const settlementsOnCurve = alignedThreshold.filter(
      (point): point is ChartPoint & { value: number } =>
        Boolean(point.isSettlement) && typeof point.value === "number",
    );

    if (!showPlayerLine || !playerPower || alignedThreshold.length === 0) {
      return { chartData: alignedThreshold, settlementPoints: settlementsOnCurve };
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

    return { chartData: merged, settlementPoints: settlementsOnCurve };
  }, [data?.points, data?.settlements, level, selectedProvince, activeRange, showPlayerLine, playerPower]);

  const recentSettlements = useMemo(() => {
    const alignedByWeek = new Map<string, number>();
    for (const point of settlementPoints) {
      if (point.weekKey) alignedByWeek.set(point.weekKey, point.value);
    }
    return (data?.settlements || [])
      .map((s) => ({
        weekKey: s.weekKey,
        weekLabel: s.weekLabel,
        value: alignedByWeek.get(s.weekKey) ?? valueForLevel(s, level, selectedProvince),
      }))
      .filter(
        (item): item is { weekKey: string; weekLabel: string; value: number } =>
          typeof item.value === "number",
      )
      .reverse()
      .slice(0, 4);
  }, [data?.settlements, settlementPoints, level, selectedProvince]);

  const latest = data?.points.at(-1);
  const latestProvincePower = valueForLevel(latest, "province", selectedProvince);
  const latestActiveThreshold = valueForLevel(latest, level, selectedProvince);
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
        正在加载战力监测曲线…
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
        <h2 className="text-lg text-[var(--gold-bright)]">战力变化监测</h2>
        <p className="mt-2 text-sm text-[var(--muted)]">
          正在等待全英雄自动采集，首次采集完成后即可查看省标、市标与小国标变化曲线。
        </p>
      </section>
    );
  }

  const isAutoRegions = data.monitor.mode === "auto_regions";

  return (
    <section className="panel overflow-hidden">
      <div className="flex flex-wrap items-start justify-between gap-4 border-b border-[var(--line)] px-5 py-4">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-lg text-[var(--gold-bright)]">战力变化监测</h2>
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
              ? "省标/市标每小时自动记录（保留 30 天），小国标每 6 小时自动更新；加入后台监测可每小时记录小国标。"
              : "小国标为全国前 100 门槛，省标为所选省份门槛，市标为全国最低门槛；"}
            {data.monitor.lastSyncedAt
              ? `${isAutoRegions ? " " : ""}最近采集 ${format(new Date(data.monitor.lastSyncedAt), "MM-dd HH:mm")}`
              : `${isAutoRegions ? " " : ""}尚无采集记录`}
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
        <div className="grid grid-cols-3 gap-2">
          {LEVELS.map((item) => (
            <div
              key={item.value}
              className="rounded-xl border border-[var(--line)] bg-black/15 px-3 py-2.5"
            >
              <div className="text-xs text-[var(--muted)]">
                {item.value === "national"
                  ? "小国标战力"
                  : item.value === "province"
                    ? `省标 · ${selectedProvince || "选择省份"}`
                    : "最低市标战力"}
              </div>
              <div className="mt-1 truncate text-base font-semibold tabular-nums text-[var(--text)]">
                {formatPower(
                  item.value === "province"
                    ? latestProvincePower
                    : valueForLevel(latest, item.value, selectedProvince),
                )}
              </div>
            </div>
          ))}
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
            {!playerPower.synced ? (
              <span className="text-[var(--muted)]">
                暂未同步你的个人战绩，前往
                <Link
                  href="/"
                  className="mx-1 text-sky-300 underline decoration-sky-400/60 underline-offset-2 hover:text-sky-200"
                >
                  首页
                </Link>
                查询自己的营地 ID 后即可叠加对比曲线
              </span>
            ) : playerPower.latestPower == null ? (
              <span className="text-[var(--muted)]">
                你（{playerPower.nickname || "当前账号"}）暂无该英雄的战力记录
              </span>
            ) : (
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
              </>
            )}
          </div>
        )}

        {recentSettlements.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 rounded-xl border border-amber-500/25 bg-amber-500/10 px-3 py-2 text-xs">
            <span className="font-medium text-amber-300">周结算分</span>
            {recentSettlements.map((item) => (
              <span
                key={item.weekKey}
                className="rounded-full border border-amber-400/35 bg-black/20 px-2.5 py-0.5 tabular-nums text-amber-200"
              >
                {item.weekLabel} · {formatPower(item.value)}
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
          <div className="h-64">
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
                      value: `周结算 ${point.value.toLocaleString("zh-CN")}`,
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
                    return [
                      value == null ? "—" : Number(value).toLocaleString("zh-CN"),
                      level === "national"
                        ? "小国标战力"
                        : level === "province"
                          ? `${selectedProvince}省标战力`
                          : "最低市标战力",
                    ];
                  }}
                  labelFormatter={(_, payload) => {
                    const point = payload?.[0]?.payload as ChartPoint | undefined;
                    if (!point?.fullTime) return "";
                    if (point.value == null && point.isPlayerEvent) {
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
                    if (point.isSettlement || point.source === "settlement") {
                      return `${point.fullTime} · 周结算分${point.weekLabel ? ` (${point.weekLabel})` : ""}`;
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
                  name={
                    level === "national"
                      ? "小国标战力"
                      : level === "province"
                        ? `${selectedProvince}省标战力`
                        : "最低市标战力"
                  }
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
          </div>
        )}
      </div>
    </section>
  );
}
