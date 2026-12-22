"use client";

import { useEffect, useState } from "react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import type { PowerZone } from "@/lib/hero-power-api";
import { apiFetch } from "@/lib/client-fetch";
import type {
  ForecastLevel,
  HeroPowerForecastResult,
} from "@/lib/hero-power-forecast";
import {
  formatRequiredPeakTooltip,
  formatRequiredPeakValue,
} from "@/lib/hero-power-peak";

type Props = {
  heroId: string;
  zone: PowerZone;
  level: ForecastLevel;
  province?: string;
  active: boolean;
  playerLatestPower?: number | null;
};

type TideViewMode = "slots" | "days";

function formatPower(value: number | null | undefined) {
  return value == null ? "—" : Math.round(value).toLocaleString("zh-CN");
}

function formatCountdown(remainingHours: number, cadence: "weekly" | "monthly") {
  if (!Number.isFinite(remainingHours) || remainingHours <= 0) {
    return "即将定榜";
  }
  const days = Math.floor(remainingHours / 24);
  const hours = Math.floor(remainingHours % 24);
  const target = cadence === "monthly" ? "次月 1 日 05:00" : "周一 05:00";
  if (days > 0) return `距${target}定榜剩 ${days}天${hours}时`;
  const mins = Math.max(1, Math.round((remainingHours - Math.floor(remainingHours)) * 60));
  return hours > 0 ? `距${target}定榜剩 ${hours}时${mins}分` : `距${target}定榜剩 ${mins}分`;
}

export function HeroPowerForecastCard({
  heroId,
  zone,
  level,
  province,
  active,
  playerLatestPower,
}: Props) {
  const [data, setData] = useState<HeroPowerForecastResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [tideView, setTideView] = useState<TideViewMode>("slots");

  const provinceParam = level === "province" ? (province || "").trim() : "";

  useEffect(() => {
    if (!active || !heroId) return;
    const controller = new AbortController();
    let cancelled = false;

    const qs = new URLSearchParams({
      heroId,
      zone,
      level,
    });
    if (provinceParam) qs.set("province", provinceParam);

    void Promise.resolve().then(() => {
      if (cancelled) return;
      setLoading(true);
      setError("");
    });

    apiFetch(`/api/hero-power/forecast?${qs.toString()}`, {
      signal: controller.signal,
    })
      .then((res) => res.json())
      .then((json) => {
        if (cancelled) return;
        if (!json.ok) {
          setError(json.error || "加载预测数据失败");
          setData(null);
          return;
        }
        setData(json.data as HeroPowerForecastResult);
      })
      .catch((err) => {
        if (cancelled || err?.name === "AbortError") return;
        setError("加载定榜预测失败");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [active, heroId, zone, level, provinceParam]);

  if (!heroId) return null;

  const quantiles = data?.quantiles ?? null;
  const tide = data?.tide ?? null;
  const playerGapToP80 =
    playerLatestPower != null && quantiles != null
      ? Math.round(playerLatestPower - quantiles.p80)
      : null;

  const levelLabel =
    level === "grand_national"
      ? "大国标"
      : level === "national"
        ? "小国标"
        : level === "city"
          ? "市标"
          : provinceParam
            ? `${provinceParam}省标`
            : "省标";

  const slotChartData =
    tide?.buckets.map((b) => ({
      name: `${b.dayLabel.slice(1)}${b.slotLabel}`,
      fullLabel: `${b.dayLabel} ${b.hourRangeLabel}`,
      avgSlotGain: b.avgSlotGain,
      avgGainPerHour: b.avgGainPerHour,
      sampleCount: b.sampleCount,
      isCurrent: b.isCurrent,
    })) ?? [];

  const dayChartData =
    tide?.dailyTotals.map((d) => ({
      name: d.dayLabel,
      fullLabel: `${d.dayLabel}（05:00 至次日 05:00）`,
      avgGain: d.avgGain,
      sharePct: d.sharePct,
    })) ?? [];

  return (
    <div className="mt-4 space-y-3 rounded-2xl border border-[var(--line)] bg-black/20 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h4 className="text-sm font-medium text-[var(--gold-bright)]">
            定榜预测安全线 & 周内冲刺潮汐
          </h4>
          <span className="rounded-full border border-[var(--line)] bg-black/25 px-2 py-0.5 text-[10px] text-[var(--muted)]">
            {levelLabel}
          </span>
          {data && (
            <span className="rounded-full border border-[rgba(61,155,143,0.4)] bg-[rgba(61,155,143,0.12)] px-2.5 py-0.5 text-[10px] tabular-nums text-[var(--teal)]">
              {formatCountdown(data.remainingHours, data.cadence)}
            </span>
          )}
        </div>
        {data && (
          <span className="rounded-full border border-[rgba(212,175,106,0.3)] bg-[rgba(212,175,106,0.08)] px-2.5 py-0.5 text-[10px] text-[var(--gold-bright)]">
            {data.basisLabel}
          </span>
        )}
      </div>

      {loading && !data ? (
        <div className="py-6 text-center text-xs text-[var(--muted)]">正在计算定榜预测…</div>
      ) : error ? (
        <div className="rounded-xl border border-[rgba(196,92,74,0.35)] bg-[rgba(196,92,74,0.1)] px-3 py-2 text-xs text-[#f0b4aa]">
          {error}
        </div>
      ) : !data || (!data.available && !tide) ? (
        <div className="rounded-xl border border-[var(--line)]/60 bg-black/15 px-3 py-4 text-center text-xs text-[var(--muted)]">
          {data?.reason || "历史快照不足，持续采集后将自动生成预测与周内冲刺潮汐"}
        </div>
      ) : (
        <div className="space-y-4">
          {quantiles ? (
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
              <div className="rounded-xl border border-white/10 bg-white/[0.03] px-3.5 py-2.5">
                <div className="text-[11px] text-[var(--muted)]">当前门槛</div>
                <div className="mt-1 text-xl font-semibold tabular-nums text-[var(--text)]">
                  {formatPower(data.currentPower)}
                </div>
                <div
                  className="mt-0.5 text-[11px] tabular-nums text-[var(--muted)]"
                  title={formatRequiredPeakTooltip(data.currentPower)}
                >
                  需巅峰 {formatRequiredPeakValue(data.currentPower)}
                </div>
              </div>

              <div className="rounded-xl border border-[rgba(212,175,106,0.3)] bg-[rgba(212,175,106,0.07)] px-3.5 py-2.5">
                <div className="flex items-center justify-between gap-2 text-[11px] text-[var(--gold-bright)]">
                  <span>预计定榜（P50）</span>
                  <span className="tabular-nums text-[10px]">
                    +{formatPower(quantiles.deltaP50)}
                  </span>
                </div>
                <div className="mt-1 text-xl font-semibold tabular-nums text-[var(--gold-bright)]">
                  {formatPower(quantiles.p50)}
                </div>
                <div
                  className="mt-0.5 text-[11px] tabular-nums text-[var(--muted)]"
                  title={formatRequiredPeakTooltip(quantiles.p50)}
                >
                  需巅峰 {formatRequiredPeakValue(quantiles.p50)}
                </div>
              </div>

              <div className="rounded-xl border border-[rgba(61,155,143,0.4)] bg-[rgba(61,155,143,0.09)] px-3.5 py-2.5">
                <div className="flex items-center justify-between gap-2 text-[11px] text-[var(--teal)]">
                  <span>80% 稳拿安全线</span>
                  <span className="tabular-nums text-[10px]">
                    +{formatPower(quantiles.deltaP80)}
                  </span>
                </div>
                <div className="mt-1 flex flex-wrap items-baseline gap-2">
                  <span className="text-xl font-semibold tabular-nums text-[var(--teal)]">
                    {formatPower(quantiles.p80)}
                  </span>
                  <span
                    className="rounded-full border border-white/15 bg-black/25 px-1.5 py-0.5 text-[10px] tabular-nums text-[var(--muted)]"
                    title={formatRequiredPeakTooltip(quantiles.p90)}
                  >
                    90% 线 {formatPower(quantiles.p90)}
                  </span>
                </div>
                <div
                  className="mt-0.5 text-[11px] tabular-nums text-[var(--muted)]"
                  title={formatRequiredPeakTooltip(quantiles.p80)}
                >
                  需巅峰 {formatRequiredPeakValue(quantiles.p80)}
                </div>
              </div>
            </div>
          ) : (
            <div className="rounded-xl border border-[var(--line)]/60 bg-black/15 px-3 py-2.5 text-xs text-[var(--muted)]">
              {data.reason || "当前样本暂不足以计算分位数安全线"}
            </div>
          )}

          {playerGapToP80 != null && quantiles && (
            <div
              className={`flex flex-wrap items-center justify-between gap-2 rounded-xl border px-3 py-2 text-xs ${
                playerGapToP80 >= 0
                  ? "border-[rgba(61,155,143,0.45)] bg-[rgba(61,155,143,0.1)] text-[var(--teal)]"
                  : "border-amber-400/35 bg-amber-500/10 text-amber-200"
              }`}
            >
              <span>
                我的当前战力{" "}
                <strong className="tabular-nums">{formatPower(playerLatestPower)}</strong>{" "}
                对比 80% 安全线（{formatPower(quantiles.p80)}）：
                <strong className="ml-1 tabular-nums">
                  {playerGapToP80 >= 0
                    ? `已超出 +${formatPower(playerGapToP80)}`
                    : `还差 ${formatPower(Math.abs(playerGapToP80))}`}
                </strong>
              </span>
              <span className="text-[10px] opacity-80">仅供参考，不含挑战赛临时加成</span>
            </div>
          )}

          {tide && (
            <div className="space-y-2.5 border-t border-white/10 pt-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs font-medium text-[var(--text)]">
                    周内冲刺潮汐
                  </span>
                  {data.tideSource === "zone" && (
                    <span className="rounded-full border border-[var(--line)] px-2 py-0.5 text-[10px] text-[var(--muted)]">
                      基于全区平均画像
                    </span>
                  )}
                  {data.tideSource === "blended" && (
                    <span className="rounded-full border border-[var(--line)] px-2 py-0.5 text-[10px] text-[var(--muted)]">
                      本英雄近期潮汐
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  <div className="flex rounded-full border border-[var(--line)] p-0.5 text-[10px]">
                    <button
                      type="button"
                      onClick={() => setTideView("slots")}
                      className={`rounded-full px-2.5 py-0.5 transition ${
                        tideView === "slots"
                          ? "bg-[var(--gold)] text-[#1a1408]"
                          : "text-[var(--muted)] hover:text-[var(--text)]"
                      }`}
                    >
                      6小时槽
                    </button>
                    <button
                      type="button"
                      onClick={() => setTideView("days")}
                      className={`rounded-full px-2.5 py-0.5 transition ${
                        tideView === "days"
                          ? "bg-[var(--gold)] text-[#1a1408]"
                          : "text-[var(--muted)] hover:text-[var(--text)]"
                      }`}
                    >
                      按日
                    </button>
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap gap-2 text-[11px]">
                {tide.last24hSharePct != null && (
                  <span className="chip">
                    最后 24h 冲刺占{" "}
                    <strong className="ml-1 tabular-nums text-[var(--gold-bright)]">
                      {tide.last24hSharePct}%
                    </strong>
                  </span>
                )}
                {tide.last12hSharePct != null && (
                  <span className="chip">
                    最后 12h 占{" "}
                    <strong className="ml-1 tabular-nums text-[var(--gold-bright)]">
                      {tide.last12hSharePct}%
                    </strong>
                  </span>
                )}
                {tide.weekendSharePct != null && (
                  <span className="chip">
                    周末两天占{" "}
                    <strong className="ml-1 tabular-nums text-[var(--teal)]">
                      {tide.weekendSharePct}%
                    </strong>
                  </span>
                )}
                {tide.peakSlotLabel && (
                  <span className="chip">
                    最卷时段{" "}
                    <strong className="ml-1 text-[var(--text)]">{tide.peakSlotLabel}</strong>
                  </span>
                )}
              </div>

              <div className="h-44 min-w-0">
                {active && (
                  <ResponsiveContainer width="100%" height="100%">
                    {tideView === "slots" ? (
                      <BarChart
                        data={slotChartData}
                        margin={{ top: 8, right: 6, left: 0, bottom: 0 }}
                      >
                        <CartesianGrid stroke="rgba(255,255,255,0.06)" vertical={false} />
                        <XAxis
                          dataKey="name"
                          tick={{ fill: "#9aa6b8", fontSize: 10 }}
                          axisLine={false}
                          tickLine={false}
                          interval={1}
                        />
                        <YAxis
                          tick={{ fill: "#9aa6b8", fontSize: 10 }}
                          axisLine={false}
                          tickLine={false}
                          width={40}
                          allowDecimals={false}
                        />
                        <Tooltip
                          cursor={{ fill: "rgba(255,255,255,0.04)" }}
                          contentStyle={{
                            background: "#121a2b",
                            border: "1px solid rgba(212,175,106,0.25)",
                            borderRadius: 10,
                            fontSize: 12,
                          }}
                          labelStyle={{ color: "#f0d78c" }}
                          labelFormatter={(_, payload) => {
                            const pt = payload?.[0]?.payload as
                              | (typeof slotChartData)[number]
                              | undefined;
                            if (!pt) return "";
                            return `${pt.fullLabel}${pt.isCurrent ? "（当前时段）" : ""}`;
                          }}
                          formatter={(val, _name, item) => {
                            const pt = item?.payload as
                              | (typeof slotChartData)[number]
                              | undefined;
                            const num = Number(val ?? 0);
                            const sign = num > 0 ? "+" : "";
                            return [
                              `${sign}${num.toLocaleString("zh-CN")}（约 ${pt?.avgGainPerHour ?? 0}/时 · ${pt?.sampleCount ?? 0}样本）`,
                              "槽位均涨",
                            ];
                          }}
                        />
                        <Bar dataKey="avgSlotGain" radius={[4, 4, 0, 0]}>
                          {slotChartData.map((entry, idx) => (
                            <Cell
                              key={`slot-${idx}`}
                              fill={
                                entry.isCurrent
                                  ? "#f0d78c"
                                  : entry.avgSlotGain < 0
                                    ? "#c45c4a"
                                    : "#3d9b8f"
                              }
                            />
                          ))}
                        </Bar>
                      </BarChart>
                    ) : (
                      <BarChart
                        data={dayChartData}
                        margin={{ top: 8, right: 6, left: 0, bottom: 0 }}
                      >
                        <CartesianGrid stroke="rgba(255,255,255,0.06)" vertical={false} />
                        <XAxis
                          dataKey="name"
                          tick={{ fill: "#9aa6b8", fontSize: 11 }}
                          axisLine={false}
                          tickLine={false}
                        />
                        <YAxis
                          tick={{ fill: "#9aa6b8", fontSize: 10 }}
                          axisLine={false}
                          tickLine={false}
                          width={44}
                          allowDecimals={false}
                        />
                        <Tooltip
                          cursor={{ fill: "rgba(255,255,255,0.04)" }}
                          contentStyle={{
                            background: "#121a2b",
                            border: "1px solid rgba(212,175,106,0.25)",
                            borderRadius: 10,
                            fontSize: 12,
                          }}
                          labelStyle={{ color: "#f0d78c" }}
                          labelFormatter={(_, payload) => {
                            const pt = payload?.[0]?.payload as
                              | (typeof dayChartData)[number]
                              | undefined;
                            return pt?.fullLabel ?? "";
                          }}
                          formatter={(val, _name, item) => {
                            const pt = item?.payload as
                              | (typeof dayChartData)[number]
                              | undefined;
                            const num = Number(val ?? 0);
                            const sign = num > 0 ? "+" : "";
                            return [
                              `${sign}${num.toLocaleString("zh-CN")}（占全周 ${pt?.sharePct ?? 0}%）`,
                              "日均涨幅",
                            ];
                          }}
                        />
                        <Bar dataKey="avgGain" radius={[6, 6, 0, 0]}>
                          {dayChartData.map((entry, idx) => (
                            <Cell
                              key={`day-${idx}`}
                              fill={entry.name === "周日" || entry.name === "周六" ? "#f0d78c" : "#3d9b8f"}
                            />
                          ))}
                        </Bar>
                      </BarChart>
                    )}
                  </ResponsiveContainer>
                )}
              </div>
              <p className="text-[10px] text-[var(--muted)]/80">
                金色柱为当前时段（6 小时槽）或周末冲刺日（按日）；已自动剔除周一 05:00 清榜骤降噪声。
              </p>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
