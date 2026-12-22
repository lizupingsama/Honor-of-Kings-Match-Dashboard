"use client";

import { useEffect, useState } from "react";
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
import { apiFetch } from "@/lib/client-fetch";
import type { PlayerDiagnosticsResult } from "@/lib/player-diagnostics";
import { FormulaFooter } from "@/components/formula-footer";

const DIAGNOSTICS_FORMULAS = [
  {
    label: "95% Wilson 置信区间",
    formula: "(p + z²/2n ± z√(p(1-p)/n + z²/4n²)) ÷ (1 + z²/n)",
    note: "z = 1.96，用于刻画小样本胜率的真实波动范围。",
  },
  {
    label: "发挥稳定性",
    formula: "SD = √(Σ(s_i - s̄)² ÷ (n-1))；IQR = P75 - P25",
    note: "SD <1.6 稳健、1.6–2.3 均衡、≥2.3 大起大落。",
  },
  {
    label: "经济转化率",
    formula: "输出/经济 = 均输出占比 ÷ 均经济占比；承伤/经济 = 均承伤占比 ÷ 均经济占比",
    note: "≥1.15x 吃草挤奶，≥1.25x 前排承伤。",
  },
  {
    label: "上头指数（Tilt）",
    formula: "idle = (本局结束时间 - 上局结束时间) - 本局时长",
    note: "对比输局后 ≤10m 急开 vs ≥2h 休息的胜率与均分差。",
  },
  {
    label: "蓝红方显著性",
    formula: "双比例 z 检验双侧 p 值",
    note: "双阵营均 ≥10 场且 p < 0.05 判为统计学显著。",
  },
  {
    label: "节奏倾向",
    formula: "Δ胜率 = 胜率(<16m) - 胜率(≥16m)",
    note: "差值 ≥+8% 为前期节奏型，≤-8% 为后期翻盘型。",
  },
];

type Props = {
  nickname: string;
  range: string;
  mode: string;
  hero?: string;
  lastSyncAt?: string | null;
};

const RANGE_LABELS: Record<string, string> = {
  "7": "近 7 天",
  "30": "近 30 天",
  all: "全部",
};

const MODE_LABELS: Record<string, string> = {
  all: "全部模式",
  ranked: "排位",
  peak: "巅峰",
  fun: "娱乐",
};

function fmtNum(v: number | null | undefined, suffix = "") {
  if (v == null || !Number.isFinite(v)) return "—";
  return `${v}${suffix}`;
}

function fmtSigned(v: number | null | undefined, suffix = "") {
  if (v == null || !Number.isFinite(v)) return "—";
  if (v === 0) return `0${suffix}`;
  return `${v > 0 ? "+" : ""}${v}${suffix}`;
}

function insightToneClass(tone: "good" | "warn" | "info") {
  if (tone === "good") {
    return "border-[rgba(61,155,143,0.45)] bg-[rgba(61,155,143,0.1)] text-[#9be0d6]";
  }
  if (tone === "warn") {
    return "border-amber-400/40 bg-amber-500/10 text-amber-200";
  }
  return "border-[var(--line)] bg-white/[0.03] text-[var(--text)]";
}

function badgeClassForLabel(label: string) {
  if (label === "稳健磐石" || label === "心态稳健" || label === "吃草挤奶") {
    return "border-[rgba(61,155,143,0.45)] bg-[rgba(61,155,143,0.12)] text-[var(--teal)]";
  }
  if (label === "大起大落" || label === "易上头") {
    return "border-[rgba(196,92,74,0.5)] bg-[rgba(196,92,74,0.14)] text-[#f0b4aa]";
  }
  if (label === "轻度波动" || label === "前期节奏型" || label === "后期翻盘型" || label === "核心吃钱") {
    return "border-amber-400/40 bg-amber-500/10 text-amber-200";
  }
  return "border-[var(--line)] bg-black/20 text-[var(--muted)]";
}

export function PlayerDiagnosticsCard({
  nickname,
  range,
  mode,
  hero,
  lastSyncAt,
}: Props) {
  const [diag, setDiag] = useState<PlayerDiagnosticsResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!nickname) return;
    const controller = new AbortController();
    let cancelled = false;

    void Promise.resolve().then(() => {
      if (cancelled) return;
      setLoading(true);
      setError("");
    });

    const qs = new URLSearchParams({ range, mode });
    if (hero) qs.set("hero", hero);

    apiFetch(
      `/api/players/${encodeURIComponent(nickname)}/diagnostics?${qs.toString()}`,
      { signal: controller.signal },
    )
      .then((res) => res.json())
      .then((json) => {
        if (cancelled) return;
        if (!json.ok) {
          setError(json.error || "加载深度诊断失败");
          setDiag(null);
          return;
        }
        setDiag(json.data.diagnostics as PlayerDiagnosticsResult);
      })
      .catch((err) => {
        if (cancelled || err?.name === "AbortError") return;
        setError("加载深度诊断失败");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [nickname, range, mode, hero, lastSyncAt]);

  const scopeText = `${RANGE_LABELS[range] || range} · ${MODE_LABELS[mode] || mode}${hero ? ` · ${hero}` : ""}`;

  return (
    <section className="panel space-y-4 p-5 fade-in">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-semibold text-[var(--gold-bright)]">玩家深度诊断</h2>
          <p className="mt-1 text-xs text-[var(--muted)]">
            {scopeText}
            {diag ? ` · ${diag.overview.totalMatches} 场样本` : ""}
          </p>
        </div>
        {diag && diag.overview.totalMatches > 0 && (
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="chip tabular-nums">
              胜率{" "}
              <strong className="ml-1 text-[var(--gold-bright)]">
                {diag.overview.winRate}%
              </strong>
            </span>
            <span
              className="chip tabular-nums"
              title="95% Wilson Score 置信区间，用于衡量小样本胜率的波动范围"
            >
              95% CI {diag.overview.winRateCi[0]}%–{diag.overview.winRateCi[1]}%
            </span>
          </div>
        )}
      </div>

      {loading && !diag ? (
        <div className="py-8 text-center text-xs text-[var(--muted)]">正在分析对局特征…</div>
      ) : error ? (
        <div className="rounded-xl border border-[rgba(196,92,74,0.4)] bg-[rgba(196,92,74,0.1)] px-3 py-2 text-xs text-[#f0b4aa]">
          {error}
        </div>
      ) : !diag || diag.overview.totalMatches === 0 ? (
        <div className="rounded-xl border border-[var(--line)]/60 bg-black/15 px-3 py-6 text-center text-xs text-[var(--muted)]">
          当前筛选范围内暂无可诊断的对局样本
        </div>
      ) : (
        <div className="space-y-4">
          {/* 自动诊断结论条 */}
          {diag.insights.length > 0 && (
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {diag.insights.map((ins, i) => (
                <div
                  key={`${ins.title}-${i}`}
                  className={`rounded-xl border px-3 py-2.5 text-xs ${insightToneClass(ins.tone)}`}
                >
                  <div className="font-medium">{ins.title}</div>
                  <div className="mt-0.5 leading-relaxed opacity-85">{ins.detail}</div>
                </div>
              ))}
            </div>
          )}

          {/* 4 格核心诊断 KPI */}
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-4">
            {/* 1. 发挥稳定性 */}
            <div className="rounded-2xl border border-white/10 bg-black/20 p-3.5 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-[var(--text)]">发挥稳定性</span>
                <span
                  className={`rounded-full border px-2 py-0.5 text-[10px] ${badgeClassForLabel(diag.stability.label)}`}
                >
                  {diag.stability.label}
                </span>
              </div>
              <div className="flex items-baseline gap-2 tabular-nums">
                <span className="text-2xl font-semibold text-[var(--gold-bright)]">
                  {diag.stability.stdDev != null ? diag.stability.stdDev.toFixed(2) : "—"}
                </span>
                <span className="text-[11px] text-[var(--muted)]">评分标准差 SD</span>
              </div>
              <div className="grid grid-cols-2 gap-x-2 gap-y-1 border-t border-white/10 pt-2 text-[11px] tabular-nums">
                <div className="text-[var(--muted)]">中位评分</div>
                <div className="text-right text-[var(--text)]">{fmtNum(diag.stability.median)}</div>
                <div className="text-[var(--muted)]">IQR 四分距</div>
                <div className="text-right text-[var(--text)]">{fmtNum(diag.stability.iqr)}</div>
                <div className="text-[var(--muted)]">胜局 MVP 率</div>
                <div className="text-right text-[var(--gold-bright)]">
                  {fmtNum(diag.stability.mvpRate, "%")}
                </div>
                <div className="text-[var(--muted)]">败局 SVP 率</div>
                <div className="text-right text-[var(--teal)]">
                  {fmtNum(diag.stability.svpRate, "%")}
                </div>
              </div>
            </div>

            {/* 2. 经济转化率 */}
            <div className="rounded-2xl border border-white/10 bg-black/20 p-3.5 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-[var(--text)]">经济转化率</span>
                <span
                  className={`rounded-full border px-2 py-0.5 text-[10px] ${badgeClassForLabel(diag.conversion.styleTag)}`}
                >
                  {diag.conversion.styleTag}
                </span>
              </div>
              <div className="flex items-baseline gap-2 tabular-nums">
                <span className="text-2xl font-semibold text-[var(--teal)]">
                  {diag.conversion.damagePerEconomy != null
                    ? `${diag.conversion.damagePerEconomy.toFixed(2)}x`
                    : "—"}
                </span>
                <span className="text-[11px] text-[var(--muted)]">输出 / 经济占比</span>
              </div>
              <div className="grid grid-cols-2 gap-x-2 gap-y-1 border-t border-white/10 pt-2 text-[11px] tabular-nums">
                <div className="text-[var(--muted)]">承伤 / 经济</div>
                <div className="text-right text-[var(--text)]">
                  {diag.conversion.takenPerEconomy != null
                    ? `${diag.conversion.takenPerEconomy.toFixed(2)}x`
                    : "—"}
                </div>
                <div className="text-[var(--muted)]">赢 vs 输死亡</div>
                <div className="text-right text-[var(--text)]">
                  {fmtNum(diag.conversion.winVsLose.winAvgDeaths)} /{" "}
                  <span className="text-[#f0b4aa]">
                    {fmtNum(diag.conversion.winVsLose.loseAvgDeaths)}
                  </span>
                </div>
                <div className="text-[var(--muted)]">赢 vs 输参团</div>
                <div className="text-right text-[var(--text)]">
                  {fmtNum(diag.conversion.winVsLose.winJoinPct, "%")} /{" "}
                  {fmtNum(diag.conversion.winVsLose.loseJoinPct, "%")}
                </div>
                <div className="text-[var(--muted)]">详情覆盖</div>
                <div className="text-right text-[var(--muted)]">
                  {diag.conversion.sampleCount} 场
                </div>
              </div>
            </div>

            {/* 3. 连败上头指数 */}
            <div className="rounded-2xl border border-white/10 bg-black/20 p-3.5 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-[var(--text)]">连败上头指数</span>
                <span
                  className={`rounded-full border px-2 py-0.5 text-[10px] ${badgeClassForLabel(diag.streakAndTilt.tiltLevel)}`}
                >
                  {diag.streakAndTilt.tiltLevel}
                </span>
              </div>
              <div className="flex items-baseline gap-2 tabular-nums">
                <span
                  className={`text-2xl font-semibold ${
                    diag.streakAndTilt.tiltWinRateDelta != null &&
                    diag.streakAndTilt.tiltWinRateDelta <= -10
                      ? "text-[#f0b4aa]"
                      : diag.streakAndTilt.tiltWinRateDelta != null &&
                          diag.streakAndTilt.tiltWinRateDelta >= 0
                        ? "text-[var(--teal)]"
                        : "text-[var(--text)]"
                  }`}
                >
                  {diag.streakAndTilt.tiltWinRateDelta != null
                    ? fmtSigned(diag.streakAndTilt.tiltWinRateDelta, "%")
                    : `${diag.streakAndTilt.quickRematch.games > 0 ? `${diag.streakAndTilt.quickRematch.winRate}%` : "—"}`}
                </span>
                <span className="text-[11px] text-[var(--muted)]">
                  {diag.streakAndTilt.tiltWinRateDelta != null ? "急开 vs 冷静胜率差" : "败后急开胜率"}
                </span>
              </div>
              <div className="grid grid-cols-2 gap-x-2 gap-y-1 border-t border-white/10 pt-2 text-[11px] tabular-nums">
                <div className="text-[var(--muted)]">10m 内急开</div>
                <div className="text-right text-[var(--text)]">
                  {diag.streakAndTilt.quickRematch.games > 0
                    ? `${diag.streakAndTilt.quickRematch.winRate}% (${diag.streakAndTilt.quickRematch.games}场)`
                    : "—"}
                </div>
                <div className="text-[var(--muted)]">休息 ≥2h 开</div>
                <div className="text-right text-[var(--text)]">
                  {diag.streakAndTilt.rested.games > 0
                    ? `${diag.streakAndTilt.rested.winRate}% (${diag.streakAndTilt.rested.games}场)`
                    : "—"}
                </div>
                <div className="text-[var(--muted)]">最长连胜 / 连败</div>
                <div className="text-right text-[var(--text)]">
                  <span className="text-[var(--teal)]">{diag.streakAndTilt.maxWinStreak}</span> /{" "}
                  <span className="text-[#f0b4aa]">{diag.streakAndTilt.maxLoseStreak}</span>
                </div>
                <div className="text-[var(--muted)]">连败 2+ 下局</div>
                <div className="text-right text-[var(--text)]">
                  {diag.streakAndTilt.after2Lose.games > 0
                    ? `${diag.streakAndTilt.after2Lose.winRate}% (${diag.streakAndTilt.after2Lose.games}场)`
                    : "—"}
                </div>
              </div>
            </div>

            {/* 4. 蓝红方 & 单/多排 */}
            <div className="rounded-2xl border border-white/10 bg-black/20 p-3.5 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-[var(--text)]">蓝红方 & 组排</span>
                {diag.sides.significant ? (
                  <span className="rounded-full border border-amber-400/40 bg-amber-500/10 px-2 py-0.5 text-[10px] text-amber-200">
                    p={diag.sides.pValue} 显著
                  </span>
                ) : (
                  <span className="text-[10px] text-[var(--muted)]">无显著阵营差</span>
                )}
              </div>
              <div className="grid grid-cols-2 gap-2 text-[11px] tabular-nums">
                <div className="rounded-lg border border-sky-400/25 bg-sky-500/10 px-2 py-1.5">
                  <div className="text-sky-300">蓝方</div>
                  <div className="mt-0.5 text-sm font-semibold text-[var(--text)]">
                    {diag.sides.blue.games > 0 ? `${diag.sides.blue.winRate}%` : "—"}
                  </div>
                  <div className="text-[10px] text-[var(--muted)]">{diag.sides.blue.games} 场</div>
                </div>
                <div className="rounded-lg border border-[rgba(196,92,74,0.3)] bg-[rgba(196,92,74,0.1)] px-2 py-1.5">
                  <div className="text-[#f0b4aa]">红方</div>
                  <div className="mt-0.5 text-sm font-semibold text-[var(--text)]">
                    {diag.sides.red.games > 0 ? `${diag.sides.red.winRate}%` : "—"}
                  </div>
                  <div className="text-[10px] text-[var(--muted)]">{diag.sides.red.games} 场</div>
                </div>
              </div>
              <div className="space-y-1 border-t border-white/10 pt-2 text-[11px] tabular-nums">
                {diag.teamSizes.length === 0 ? (
                  <div className="text-[var(--muted)]">暂无组排人数记录</div>
                ) : (
                  diag.teamSizes.slice(0, 4).map((ts) => (
                    <div key={ts.key} className="flex items-center justify-between gap-2">
                      <span className="text-[var(--muted)]">{ts.label}</span>
                      <span className="flex items-center gap-1.5">
                        <span className="text-[10px] text-[var(--muted)]">{ts.games}场</span>
                        <span
                          className={`font-medium ${
                            ts.winRate >= 55
                              ? "text-[var(--teal)]"
                              : ts.winRate < 45
                                ? "text-[#f0b4aa]"
                                : "text-[var(--text)]"
                          }`}
                        >
                          {ts.winRate}%
                        </span>
                      </span>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>

          {/* 2 个双栏紧凑柱状图：作息时段 & 对局时长 */}
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            {/* 作息时段胜率 */}
            <div className="rounded-2xl border border-white/10 bg-black/20 p-3.5">
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-medium text-[var(--text)]">
                  作息时段胜率（东八区）
                </span>
                <div className="flex gap-2 text-[10px] tabular-nums text-[var(--muted)]">
                  <span>
                    工作日 {diag.timeOfDay.weekday.winRate}% ({diag.timeOfDay.weekday.games})
                  </span>
                  <span>
                    周末 {diag.timeOfDay.weekend.winRate}% ({diag.timeOfDay.weekend.games})
                  </span>
                </div>
              </div>
              <div className="h-44 min-w-0">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart
                    data={diag.timeOfDay.buckets}
                    margin={{ top: 8, right: 8, left: 0, bottom: 0 }}
                  >
                    <CartesianGrid stroke="rgba(255,255,255,0.06)" vertical={false} />
                    <XAxis
                      dataKey="key"
                      tick={{ fill: "#9aa6b8", fontSize: 10 }}
                      axisLine={false}
                      tickLine={false}
                    />
                    <YAxis
                      domain={[0, 100]}
                      tick={{ fill: "#9aa6b8", fontSize: 10 }}
                      axisLine={false}
                      tickLine={false}
                      width={32}
                      tickFormatter={(v) => `${v}%`}
                    />
                    <ReferenceLine y={50} stroke="rgba(212,175,106,0.35)" strokeDasharray="3 3" />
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
                          | PlayerDiagnosticsResult["timeOfDay"]["buckets"][number]
                          | undefined;
                        return pt ? `${pt.label}（${pt.games} 场）` : "";
                      }}
                      formatter={(val, _name, item) => {
                        const pt = item?.payload as
                          | PlayerDiagnosticsResult["timeOfDay"]["buckets"][number]
                          | undefined;
                        if (!pt || pt.games === 0) return ["无样本", "胜率"];
                        const scoreText = pt.avgScore != null ? ` · 均分 ${pt.avgScore}` : "";
                        return [`${Number(val ?? 0)}%${scoreText}`, "胜率"];
                      }}
                    />
                    <Bar dataKey="winRate" fill="#3d9b8f" radius={[4, 4, 0, 0]}>
                      {diag.timeOfDay.buckets.map((b) => (
                        <Cell
                          key={b.key}
                          fill={
                            b.games === 0
                              ? "rgba(255,255,255,0.08)"
                              : b.games < 5
                                ? "rgba(154,166,184,0.4)"
                                : b.winRate >= 55
                                  ? "#3d9b8f"
                                  : b.winRate < 45
                                    ? "#c45c4a"
                                    : "#d4af6a"
                          }
                        />
                      ))}
                    </Bar>
                  </BarChart>
                </ResponsiveContainer>
              </div>
              <p className="mt-1 text-[10px] text-[var(--muted)]/80">
                灰柱代表该时段不足 5 场（小样本波动大，仅供参考）。
              </p>
            </div>

            {/* 对局时长胜率 */}
            <div className="rounded-2xl border border-white/10 bg-black/20 p-3.5">
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-medium text-[var(--text)]">对局时长胜率分布</span>
                <span
                  className={`rounded-full border px-2 py-0.5 text-[10px] ${badgeClassForLabel(diag.duration.tempoTag)}`}
                >
                  {diag.duration.tempoTag}
                </span>
              </div>
              <div className="h-44 min-w-0">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart
                    data={diag.duration.buckets}
                    margin={{ top: 8, right: 8, left: 0, bottom: 0 }}
                  >
                    <CartesianGrid stroke="rgba(255,255,255,0.06)" vertical={false} />
                    <XAxis
                      dataKey="label"
                      tick={{ fill: "#9aa6b8", fontSize: 10 }}
                      axisLine={false}
                      tickLine={false}
                    />
                    <YAxis
                      domain={[0, 100]}
                      tick={{ fill: "#9aa6b8", fontSize: 10 }}
                      axisLine={false}
                      tickLine={false}
                      width={32}
                      tickFormatter={(v) => `${v}%`}
                    />
                    <ReferenceLine y={50} stroke="rgba(212,175,106,0.35)" strokeDasharray="3 3" />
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
                          | PlayerDiagnosticsResult["duration"]["buckets"][number]
                          | undefined;
                        return pt ? `${pt.label}（${pt.games} 场）` : "";
                      }}
                      formatter={(val, _name, item) => {
                        const pt = item?.payload as
                          | PlayerDiagnosticsResult["duration"]["buckets"][number]
                          | undefined;
                        if (!pt || pt.games === 0) return ["无样本", "胜率"];
                        const deathText = pt.avgDeaths != null ? ` · 场均死 ${pt.avgDeaths}` : "";
                        return [`${Number(val ?? 0)}%${deathText}`, "胜率"];
                      }}
                    />
                    <Bar dataKey="winRate" fill="#3d9b8f" radius={[6, 6, 0, 0]}>
                      {diag.duration.buckets.map((b) => (
                        <Cell
                          key={b.key}
                          fill={
                            b.games === 0
                              ? "rgba(255,255,255,0.08)"
                              : b.games < 5
                                ? "rgba(154,166,184,0.4)"
                                : b.winRate >= 55
                                  ? "#3d9b8f"
                                  : b.winRate < 45
                                    ? "#c45c4a"
                                    : "#d4af6a"
                          }
                        />
                      ))}
                    </Bar>
                  </BarChart>
                </ResponsiveContainer>
              </div>
              <p className="mt-1 text-[10px] text-[var(--muted)]/80">
                对比前中期（&lt;16m）与中后期（≥16m）胜率差判断节奏倾向。
              </p>
            </div>
          </div>
        </div>
      )}
      <FormulaFooter items={DIAGNOSTICS_FORMULAS} />
    </section>
  );
}
