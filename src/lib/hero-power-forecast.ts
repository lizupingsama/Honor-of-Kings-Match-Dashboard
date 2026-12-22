/**
 * 英雄战力定榜预测安全线 & 周内冲刺潮汐纯计算模块（零外部/React 依赖）
 * - 周结周期：东八区周一 05:00 -> 下周一 05:00（168 小时）
 * - 月结周期（大国标）：东八区每月 1 日 05:00 -> 次月 1 日 05:00
 */

import {
  getMonthlyLockBoundaryUtc,
  getWeeklyLockBoundaryUtc,
} from "@/lib/hero-power-settlement";

export type ForecastLevel = "grand_national" | "national" | "province" | "city";

export type ForecastBasis =
  | "hero_history"
  | "blended"
  | "zone_fallback"
  | "settlement_anchor"
  | "season_ramp_up"
  | "velocity_extrapolation"
  | "insufficient";

export type ForecastSeasonResetMeta = {
  active: boolean;
  source: "manual" | "env" | "auto" | null;
  seasonStartAt: string | null;
  seasonName: string | null;
  daysSinceReset: number | null;
  inRampUpPeriod: boolean;
};

export type ForecastTimePoint = {
  ts: number;
  value: number;
};

export type ForecastSettlementPoint = {
  periodKey: string;
  value: number;
};

export type TideBucket = {
  slotIndex: number;
  dayIndex: number;
  dayLabel: string;
  slotLabel: string;
  hourRangeLabel: string;
  avgGainPerHour: number;
  avgSlotGain: number;
  sampleCount: number;
  isCurrent: boolean;
};

export type TideDailyTotal = {
  dayIndex: number;
  dayLabel: string;
  avgGain: number;
  sharePct: number;
};

export type WeeklySprintTide = {
  buckets: TideBucket[];
  dailyTotals: TideDailyTotal[];
  last24hSharePct: number | null;
  last12hSharePct: number | null;
  weekendSharePct: number | null;
  peakSlotLabel: string | null;
  totalSamplePairs: number;
};

export type ForecastQuantiles = {
  p50: number;
  p80: number;
  p90: number;
  deltaP50: number;
  deltaP80: number;
  deltaP90: number;
};

export type HeroPowerForecastResult = {
  available: boolean;
  reason?: string;
  level: ForecastLevel;
  province?: string | null;
  cadence: "weekly" | "monthly";
  lockAt: string;
  remainingHours: number;
  progressHours: number;
  totalCycleHours: number;
  currentPower: number | null;
  currentAt: string | null;
  basis: ForecastBasis;
  basisLabel: string;
  completedCyclesUsed: number;
  sampleCount: number;
  quantiles: ForecastQuantiles | null;
  tide: WeeklySprintTide | null;
  tideSource: "hero" | "zone" | "blended" | null;
  seasonReset?: ForecastSeasonResetMeta | null;
  regimeShiftAdjusted?: boolean;
};

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const CST_OFFSET_MS = 8 * HOUR_MS;
const CYCLE_START_HOUR_CST = 5;
const WEEKLY_TOTAL_HOURS = 168;

const DAY_LABELS = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"] as const;
const SLOT_META: ReadonlyArray<{ label: string; hourRangeLabel: string }> = [
  { label: "早", hourRangeLabel: "05:00–11:00" },
  { label: "午", hourRangeLabel: "11:00–17:00" },
  { label: "晚", hourRangeLabel: "17:00–23:00" },
  { label: "深夜", hourRangeLabel: "23:00–05:00" },
];

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function round1(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round(value * 10) / 10;
}

export function getWeeklyCyclePosition(date: Date): {
  weekKey: string;
  dayIndex: number;
  hourInDay: number;
  progressHours: number;
  lockAt: Date;
  remainingHours: number;
  slotIndex: number;
} {
  const shiftedMs = date.getTime() + CST_OFFSET_MS - CYCLE_START_HOUR_CST * HOUR_MS;
  const shifted = new Date(shiftedMs);
  const dayIndex = (shifted.getUTCDay() + 6) % 7; // 0=周一 .. 6=周日
  const hourInDay =
    shifted.getUTCHours() +
    shifted.getUTCMinutes() / 60 +
    shifted.getUTCSeconds() / 3600;
  const progressHours = Math.max(0, Math.min(WEEKLY_TOTAL_HOURS, dayIndex * 24 + hourInDay));

  const mondayUtc = Date.UTC(
    shifted.getUTCFullYear(),
    shifted.getUTCMonth(),
    shifted.getUTCDate() - dayIndex,
  );
  const mondayDate = new Date(mondayUtc);
  const weekKey = `${mondayDate.getUTCFullYear()}-${pad2(mondayDate.getUTCMonth() + 1)}-${pad2(mondayDate.getUTCDate())}`;

  // 下周一 05:00 CST = mondayUtc + 7d - 3h
  const lockAt = new Date(mondayUtc + 7 * DAY_MS - 3 * HOUR_MS);
  const remainingHours = Math.max(0, (lockAt.getTime() - date.getTime()) / HOUR_MS);
  const slotIndex = Math.min(27, Math.max(0, Math.floor(progressHours / 6)));

  return {
    weekKey,
    dayIndex,
    hourInDay,
    progressHours,
    lockAt,
    remainingHours,
    slotIndex,
  };
}

export function getMonthlyCyclePosition(date: Date): {
  monthKey: string;
  progressHours: number;
  totalCycleHours: number;
  lockAt: Date;
  remainingHours: number;
} {
  const shiftedMs = date.getTime() + CST_OFFSET_MS - CYCLE_START_HOUR_CST * HOUR_MS;
  const shifted = new Date(shiftedMs);
  const year = shifted.getUTCFullYear();
  const month = shifted.getUTCMonth();

  const monthKey = `${year}-${pad2(month + 1)}`;
  const startUtc = Date.UTC(year, month, 1) - 3 * HOUR_MS;
  const lockAt = new Date(Date.UTC(year, month + 1, 1) - 3 * HOUR_MS);
  const totalCycleHours = Math.max(24, (lockAt.getTime() - startUtc) / HOUR_MS);
  const progressHours = Math.max(
    0,
    Math.min(totalCycleHours, (date.getTime() - startUtc) / HOUR_MS),
  );
  const remainingHours = Math.max(0, (lockAt.getTime() - date.getTime()) / HOUR_MS);

  return {
    monthKey,
    progressHours,
    totalCycleHours,
    lockAt,
    remainingHours,
  };
}

export function isForecastSettlementDrop(
  prev: number,
  next: number,
  level: ForecastLevel,
): boolean {
  if (!Number.isFinite(prev) || !Number.isFinite(next) || prev <= 0 || next <= 0) {
    return false;
  }
  const drop = prev - next;
  if (drop < 800) return false;
  const ratio = drop / prev;
  if (level === "grand_national" || level === "national") return ratio >= 0.08;
  if (level === "province") return ratio >= 0.15;
  return ratio >= 0.25;
}

/** 线性插值分位数（q in [0, 1]） */
export function computeQuantile(values: ReadonlyArray<number>, q: number): number | null {
  const clean = values.filter((v) => Number.isFinite(v)).slice().sort((a, b) => a - b);
  if (clean.length === 0) return null;
  if (clean.length === 1) return clean[0];
  const clampedQ = Math.max(0, Math.min(1, q));
  const pos = clampedQ * (clean.length - 1);
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return clean[lo];
  const t = pos - lo;
  return clean[lo] + (clean[hi] - clean[lo]) * t;
}

/** 指数时间衰减加权分位数（q in [0, 1]） */
export function computeWeightedQuantile(
  items: ReadonlyArray<{ value: number; weight: number }>,
  q: number,
): number | null {
  const clean = items
    .filter((it) => Number.isFinite(it.value) && Number.isFinite(it.weight) && it.weight > 0)
    .slice()
    .sort((a, b) => a.value - b.value);
  if (clean.length === 0) return null;
  if (clean.length === 1) return clean[0].value;

  const totalWeight = clean.reduce((acc, it) => acc + it.weight, 0);
  if (totalWeight <= 0) return null;

  const clampedQ = Math.max(0, Math.min(1, q));
  const midpoints: number[] = [];
  let cum = 0;
  for (const it of clean) {
    midpoints.push((cum + it.weight / 2) / totalWeight);
    cum += it.weight;
  }

  if (clampedQ <= midpoints[0]) return clean[0].value;
  if (clampedQ >= midpoints[midpoints.length - 1]) return clean[clean.length - 1].value;

  for (let i = 1; i < clean.length; i++) {
    if (clampedQ <= midpoints[i]) {
      const span = midpoints[i] - midpoints[i - 1];
      const t = span > 0 ? (clampedQ - midpoints[i - 1]) / span : 0;
      return clean[i - 1].value + (clean[i].value - clean[i - 1].value) * t;
    }
  }
  return clean[clean.length - 1].value;
}

function diffWeeksBetweenWeekKeys(olderKey: string, newerKey: string): number {
  const m1 = /^(\d{4})-(\d{2})-(\d{2})$/.exec(olderKey.trim());
  const m2 = /^(\d{4})-(\d{2})-(\d{2})$/.exec(newerKey.trim());
  if (!m1 || !m2) return 1;
  const t1 = Date.UTC(Number(m1[1]), Number(m1[2]) - 1, Number(m1[3]));
  const t2 = Date.UTC(Number(m2[1]), Number(m2[2]) - 1, Number(m2[3]));
  if (!Number.isFinite(t1) || !Number.isFinite(t2)) return 1;
  return Math.max(1, Math.round((t2 - t1) / (7 * DAY_MS)));
}

function winsorizedMean(values: ReadonlyArray<number>): number {
  const clean = values.filter((v) => Number.isFinite(v)).slice().sort((a, b) => a - b);
  if (clean.length === 0) return 0;
  if (clean.length < 5) {
    return clean.reduce((acc, v) => acc + v, 0) / clean.length;
  }
  const trimCount = Math.max(1, Math.floor(clean.length * 0.1));
  const lowVal = clean[trimCount];
  const highVal = clean[clean.length - 1 - trimCount];
  let sum = 0;
  for (const v of clean) {
    sum += Math.max(lowVal, Math.min(highVal, v));
  }
  return sum / clean.length;
}

function sortCleanPoints(points: ReadonlyArray<ForecastTimePoint>): ForecastTimePoint[] {
  return points
    .filter((p) => Number.isFinite(p.ts) && Number.isFinite(p.value) && p.value > 0)
    .slice()
    .sort((a, b) => a.ts - b.ts);
}

/**
 * 将同周期相邻快照对切分到 28 个 6 小时槽位（周一 05:00 起），
 * 并输出各槽位均速与日/末段冲刺占比。
 */
export function computeWeeklySprintTide(params: {
  seriesList: ReadonlyArray<ReadonlyArray<ForecastTimePoint>>;
  level: ForecastLevel;
  now?: Date;
}): WeeklySprintTide | null {
  const now = params.now ?? new Date();
  const currentPos = getWeeklyCyclePosition(now);
  const slotRates: number[][] = Array.from({ length: 28 }, () => []);
  let totalSamplePairs = 0;

  for (const rawSeries of params.seriesList) {
    const pts = sortCleanPoints(rawSeries);
    if (pts.length < 2) continue;

    for (let i = 1; i < pts.length; i++) {
      const prev = pts[i - 1];
      const curr = pts[i];
      const gapHours = (curr.ts - prev.ts) / HOUR_MS;
      if (gapHours < 0.4 || gapHours > 6) continue;
      if (isForecastSettlementDrop(prev.value, curr.value, params.level)) continue;

      const prevPos = getWeeklyCyclePosition(new Date(prev.ts));
      const currPos = getWeeklyCyclePosition(new Date(curr.ts));
      if (prevPos.weekKey !== currPos.weekKey) continue;

      const hourlyRate = (curr.value - prev.value) / gapHours;
      const midMs = (prev.ts + curr.ts) / 2;
      const midPos = getWeeklyCyclePosition(new Date(midMs));
      const relJump = prev.value > 0 ? (curr.value - prev.value) / prev.value : 0;

      // 过滤极端脏数据尖峰与周一清榜后的回填反弹跳变
      if (Math.abs(hourlyRate) > 150) continue;
      if (
        midPos.dayIndex === 0 &&
        curr.value > prev.value &&
        (relJump >= 0.05 || hourlyRate > 80)
      ) {
        continue;
      }

      slotRates[midPos.slotIndex].push(hourlyRate);
      totalSamplePairs += 1;
    }
  }

  if (totalSamplePairs < 4) return null;

  const buckets: TideBucket[] = [];
  for (let slotIndex = 0; slotIndex < 28; slotIndex++) {
    const dayIndex = Math.floor(slotIndex / 4);
    const subSlot = slotIndex % 4;
    const samples = slotRates[slotIndex];
    const avgGainPerHour = samples.length > 0 ? round1(winsorizedMean(samples)) : 0;
    const avgSlotGain = samples.length > 0 ? Math.round(avgGainPerHour * 6) : 0;
    buckets.push({
      slotIndex,
      dayIndex,
      dayLabel: DAY_LABELS[dayIndex],
      slotLabel: SLOT_META[subSlot].label,
      hourRangeLabel: SLOT_META[subSlot].hourRangeLabel,
      avgGainPerHour,
      avgSlotGain,
      sampleCount: samples.length,
      isCurrent: slotIndex === currentPos.slotIndex,
    });
  }

  const positiveSlotGains = buckets.map((b) => Math.max(0, b.avgSlotGain));
  const totalPositive = positiveSlotGains.reduce((acc, v) => acc + v, 0);

  const dailyTotals: TideDailyTotal[] = DAY_LABELS.map((dayLabel, dayIndex) => {
    const start = dayIndex * 4;
    const rawGain = buckets
      .slice(start, start + 4)
      .reduce((acc, b) => acc + b.avgSlotGain, 0);
    const posGain = positiveSlotGains
      .slice(start, start + 4)
      .reduce((acc, v) => acc + v, 0);
    return {
      dayIndex,
      dayLabel,
      avgGain: Math.round(rawGain),
      sharePct: totalPositive > 0 ? round1((posGain / totalPositive) * 100) : 0,
    };
  });

  const coveredSlots = buckets.filter((b) => b.sampleCount > 0).length;
  const hasEnoughCoverage = coveredSlots >= 12;

  const shareForRange = (startSlot: number, endSlotInclusive: number): number | null => {
    if (!hasEnoughCoverage || totalPositive <= 0) return null;
    let sum = 0;
    for (let s = startSlot; s <= endSlotInclusive; s++) {
      sum += positiveSlotGains[s] ?? 0;
    }
    return round1((sum / totalPositive) * 100);
  };

  let peakBucket: TideBucket | null = null;
  for (const b of buckets) {
    if (b.sampleCount === 0) continue;
    if (!peakBucket || b.avgSlotGain > peakBucket.avgSlotGain) {
      peakBucket = b;
    }
  }

  return {
    buckets,
    dailyTotals,
    last24hSharePct: shareForRange(24, 27),
    last12hSharePct: shareForRange(26, 27),
    weekendSharePct: shareForRange(20, 27),
    peakSlotLabel:
      peakBucket && peakBucket.avgSlotGain > 0
        ? `${peakBucket.dayLabel} ${peakBucket.hourRangeLabel}`
        : null,
    totalSamplePairs,
  };
}

/**
 * 从某组历史点 + 周结算记录中提取各已完成历史周在目标 progressHours ±4h 处到定榜的剩余相对涨幅。
 * 附带指数时间衰减权重：1 周前=1.0，2 周前=0.5，3 周前=0.25，4 周前=0.125。
 */
export function extractWeeklyRemainingSamples(params: {
  points: ReadonlyArray<ForecastTimePoint>;
  settlements: ReadonlyArray<ForecastSettlementPoint>;
  level: ForecastLevel;
  currentWeekKey: string;
  targetProgressHours: number;
  toleranceHours?: number;
}): Array<{
  weekKey: string;
  baseValue: number;
  settledValue: number;
  absDelta: number;
  relRatio: number;
  weeksAgo: number;
  weight: number;
}> {
  const tolerance = params.toleranceHours ?? 4;
  const settlementMap = new Map<string, number>();
  for (const s of params.settlements) {
    if (s.periodKey && Number.isFinite(s.value) && s.value > 0) {
      settlementMap.set(s.periodKey, s.value);
    }
  }

  const byWeek = new Map<string, Array<{ ts: number; value: number; progressHours: number }>>();
  for (const pt of sortCleanPoints(params.points)) {
    const pos = getWeeklyCyclePosition(new Date(pt.ts));
    if (pos.weekKey === params.currentWeekKey) continue;
    let list = byWeek.get(pos.weekKey);
    if (!list) {
      list = [];
      byWeek.set(pos.weekKey, list);
    }
    list.push({ ts: pt.ts, value: pt.value, progressHours: pos.progressHours });
  }

  const samples: Array<{
    weekKey: string;
    baseValue: number;
    settledValue: number;
    absDelta: number;
    relRatio: number;
    weeksAgo: number;
    weight: number;
  }> = [];

  for (const [weekKey, list] of byWeek.entries()) {
    let settledValue = settlementMap.get(weekKey) ?? null;
    if (settledValue == null) {
      // 找周期末尾 [162h, 168h) 的最后干净点
      for (let i = list.length - 1; i >= 0; i--) {
        if (list[i].progressHours >= 162) {
          settledValue = list[i].value;
          break;
        }
      }
    }
    if (settledValue == null || settledValue <= 0) continue;

    // 找距离目标 progressHours 最近的采样点（允许 ±toleranceHours）
    let closest: { ts: number; value: number; progressHours: number } | null = null;
    let bestDist = Infinity;
    for (const pt of list) {
      const dist = Math.abs(pt.progressHours - params.targetProgressHours);
      if (dist <= tolerance && dist < bestDist) {
        bestDist = dist;
        closest = pt;
      }
    }
    if (!closest || closest.value <= 0) continue;

    // 若基线点明显低于定榜值太多（疑似清榜前异常低值），过滤
    if (isForecastSettlementDrop(settledValue, closest.value, params.level) && params.targetProgressHours > 72) {
      continue;
    }

    const absDelta = Math.max(0, settledValue - closest.value);
    const relRatio = Math.max(0, Math.min(1.5, absDelta / closest.value));
    const weeksAgo = diffWeeksBetweenWeekKeys(weekKey, params.currentWeekKey);
    const weight = Math.pow(0.5, Math.min(weeksAgo - 1, 6));
    samples.push({
      weekKey,
      baseValue: closest.value,
      settledValue,
      absDelta,
      relRatio,
      weeksAgo,
      weight,
    });
  }

  return samples;
}

function buildQuantilesFromDeltas(
  currentPower: number,
  deltas: ReadonlyArray<number>,
): ForecastQuantiles | null {
  const clean = deltas.filter((d) => Number.isFinite(d)).map((d) => Math.max(0, d));
  if (clean.length === 0) return null;
  const rawP50 = computeQuantile(clean, 0.5) ?? 0;
  const rawP80 = computeQuantile(clean, 0.8) ?? rawP50;
  const rawP90 = computeQuantile(clean, 0.9) ?? rawP80;

  const deltaP50 = Math.max(0, Math.round(rawP50));
  const deltaP80 = Math.max(deltaP50, Math.round(rawP80));
  const deltaP90 = Math.max(deltaP80, Math.round(rawP90));

  return {
    p50: Math.round(currentPower + deltaP50),
    p80: Math.round(currentPower + deltaP80),
    p90: Math.round(currentPower + deltaP90),
    deltaP50,
    deltaP80,
    deltaP90,
  };
}

function buildWeightedQuantilesFromDeltas(
  currentPower: number,
  items: ReadonlyArray<{ delta: number; weight: number }>,
): ForecastQuantiles | null {
  const clean = items
    .filter((it) => Number.isFinite(it.delta) && Number.isFinite(it.weight) && it.weight > 0)
    .map((it) => ({ value: Math.max(0, it.delta), weight: it.weight }));
  if (clean.length === 0) return null;

  const rawP50 = computeWeightedQuantile(clean, 0.5) ?? 0;
  const rawP80 = computeWeightedQuantile(clean, 0.8) ?? rawP50;
  const rawP90 = computeWeightedQuantile(clean, 0.9) ?? rawP80;

  const deltaP50 = Math.max(0, Math.round(rawP50));
  const deltaP80 = Math.max(deltaP50, Math.round(rawP80));
  const deltaP90 = Math.max(deltaP80, Math.round(rawP90));

  return {
    p50: Math.round(currentPower + deltaP50),
    p80: Math.round(currentPower + deltaP80),
    p90: Math.round(currentPower + deltaP90),
    deltaP50,
    deltaP80,
    deltaP90,
  };
}

/** 指数加权近期涨速估计（EWMA），用于新赛季爬坡期 */
function estimateEwmaVelocityPerHour(
  pts: ReadonlyArray<ForecastTimePoint>,
  level: ForecastLevel,
  opts: {
    minSpanHours: number;
    maxRate: number;
    halfLifeHours: number;
    sameWeekKey?: string;
    nowProgressHours?: number;
  },
): { ratePerHour: number; spanHours: number; usedPoints: number } | null {
  let filtered = opts.sameWeekKey
    ? pts.filter((p) => {
        const pos = getWeeklyCyclePosition(new Date(p.ts));
        if (pos.weekKey !== opts.sameWeekKey) return false;
        if ((opts.nowProgressHours ?? 0) >= 24 && pos.progressHours < 24) {
          return false;
        }
        return true;
      })
    : pts;
  if (filtered.length < 2) return null;

  let startIdx = 0;
  for (let i = 1; i < filtered.length; i++) {
    if (isForecastSettlementDrop(filtered[i - 1].value, filtered[i].value, level)) {
      startIdx = i;
    }
  }
  filtered = filtered.slice(startIdx);
  if (filtered.length < 2) return null;

  const latestTs = filtered[filtered.length - 1].ts;
  let weightedSum = 0;
  let weightTotal = 0;
  let spanHours = 0;
  let usedSteps = 0;

  for (let i = 1; i < filtered.length; i++) {
    const prev = filtered[i - 1];
    const curr = filtered[i];
    const gapHours = (curr.ts - prev.ts) / HOUR_MS;
    if (gapHours < 0.4 || gapHours > 8) continue;
    if (isForecastSettlementDrop(prev.value, curr.value, level)) continue;
    const hourlyRate = (curr.value - prev.value) / gapHours;
    if (!Number.isFinite(hourlyRate) || Math.abs(hourlyRate) > opts.maxRate) continue;

    const midTs = (prev.ts + curr.ts) / 2;
    const ageHours = Math.max(0, (latestTs - midTs) / HOUR_MS);
    const weight = Math.exp(-ageHours / Math.max(1, opts.halfLifeHours));
    weightedSum += hourlyRate * weight;
    weightTotal += weight;
    spanHours += gapHours;
    usedSteps += 1;
  }

  if (usedSteps < 2 || spanHours < opts.minSpanHours || weightTotal <= 0) return null;
  const ratePerHour = weightedSum / weightTotal;
  if (!Number.isFinite(ratePerHour)) return null;
  return { ratePerHour, spanHours, usedPoints: usedSteps + 1 };
}

/**
 * 稳态增速估计（每小时）：
 * 逐对过滤清榜骤降与周一清榜后回填反弹（|rate|>120 或单步涨幅>=5%），
 * 并在进入周二之后排除周一 24h 的恢复段，再用 Winsorized 均值抗离群点。
 */
function estimateSteadyVelocityPerHour(
  pts: ReadonlyArray<ForecastTimePoint>,
  level: ForecastLevel,
  minSpanHours: number,
  opts?: { sameWeekKey?: string; nowProgressHours?: number },
): { ratePerHour: number; spanHours: number; usedPoints: number } | null {
  let filtered = opts?.sameWeekKey
    ? pts.filter((p) => {
        const pos = getWeeklyCyclePosition(new Date(p.ts));
        if (pos.weekKey !== opts.sameWeekKey) return false;
        if ((opts.nowProgressHours ?? 0) >= 24 && pos.progressHours < 24) {
          return false;
        }
        return true;
      })
    : pts;

  if (filtered.length < 2) return null;

  // 只取最近一次结算骤降之后的连续片段
  let startIdx = 0;
  for (let i = 1; i < filtered.length; i++) {
    if (isForecastSettlementDrop(filtered[i - 1].value, filtered[i].value, level)) {
      startIdx = i;
    }
  }
  filtered = filtered.slice(startIdx);
  if (filtered.length < 2) return null;

  const cleanRates: number[] = [];
  let spanHours = 0;
  for (let i = 1; i < filtered.length; i++) {
    const prev = filtered[i - 1];
    const curr = filtered[i];
    const gapHours = (curr.ts - prev.ts) / HOUR_MS;
    if (gapHours < 0.4 || gapHours > 8) continue;
    if (isForecastSettlementDrop(prev.value, curr.value, level)) continue;
    const hourlyRate = (curr.value - prev.value) / gapHours;
    const relJump = prev.value > 0 ? (curr.value - prev.value) / prev.value : 0;
    if (Math.abs(hourlyRate) > 120 || relJump >= 0.05) continue;
    cleanRates.push(hourlyRate);
    spanHours += gapHours;
  }

  if (cleanRates.length < 2 || spanHours < minSpanHours) return null;
  const ratePerHour = winsorizedMean(cleanRates);
  if (!Number.isFinite(ratePerHour)) return null;
  return { ratePerHour, spanHours, usedPoints: cleanRates.length + 1 };
}

/**
 * 计算单英雄某档位的定榜预测安全线 + 周内冲刺潮汐
 */
export function computeSettlementForecast(params: {
  level: ForecastLevel;
  province?: string | null;
  points: ReadonlyArray<ForecastTimePoint>;
  settlements: ReadonlyArray<ForecastSettlementPoint>;
  livePower?: number | null;
  liveAt?: Date | null;
  zoneRelativeRemainingSamples?: ReadonlyArray<number>;
  zoneTide?: WeeklySprintTide | null;
  seasonReset?: ForecastSeasonResetMeta | null;
  now?: Date;
}): HeroPowerForecastResult {
  const now = params.now ?? new Date();
  const isMonthly = params.level === "grand_national";
  const seasonReset = params.seasonReset?.active ? params.seasonReset : null;

  // 若处于新赛季断点生效期，硬隔离断点之前的历史快照与定榜记录
  let scopedRawPoints = params.points;
  let scopedSettlements = params.settlements;
  if (seasonReset?.seasonStartAt) {
    const cutoffMs = Date.parse(seasonReset.seasonStartAt);
    if (Number.isFinite(cutoffMs)) {
      scopedRawPoints = params.points.filter((p) => p.ts >= cutoffMs);
      scopedSettlements = params.settlements.filter((s) => {
        const boundary = isMonthly
          ? getMonthlyLockBoundaryUtc(s.periodKey)
          : getWeeklyLockBoundaryUtc(s.periodKey);
        return !Number.isNaN(boundary.getTime()) && boundary.getTime() >= cutoffMs;
      });
    }
  }

  const sorted = sortCleanPoints(scopedRawPoints);

  // 解析当前基准战力（优先较新的 livePower）
  let currentPower: number | null = null;
  let currentAt: Date | null = null;
  const lastPt = sorted.length > 0 ? sorted[sorted.length - 1] : null;
  if (lastPt) {
    currentPower = Math.round(lastPt.value);
    currentAt = new Date(lastPt.ts);
  }
  if (params.livePower != null && Number.isFinite(params.livePower) && params.livePower > 0) {
    const liveMs = params.liveAt ? params.liveAt.getTime() : now.getTime();
    if (!currentAt || liveMs >= currentAt.getTime()) {
      currentPower = Math.round(params.livePower);
      currentAt = new Date(liveMs);
    }
  }

  // 计算周期与潮汐
  const weeklyPos = getWeeklyCyclePosition(now);
  const monthlyPos = getMonthlyCyclePosition(now);

  const heroTide = !isMonthly
    ? computeWeeklySprintTide({
        seriesList: [sorted],
        level: params.level,
        now,
      })
    : null;

  let tide: WeeklySprintTide | null = null;
  let tideSource: "hero" | "zone" | "blended" | null = null;
  if (!isMonthly) {
    if (heroTide && heroTide.totalSamplePairs >= 24) {
      tide = heroTide;
      tideSource = "hero";
    } else if (heroTide && params.zoneTide) {
      tide = heroTide.totalSamplePairs >= 10 ? heroTide : params.zoneTide;
      tideSource = heroTide.totalSamplePairs >= 10 ? "blended" : "zone";
    } else if (heroTide) {
      tide = heroTide;
      tideSource = "hero";
    } else if (params.zoneTide) {
      tide = params.zoneTide;
      tideSource = "zone";
    }
  }

  const baseMeta = {
    level: params.level,
    province: params.province ?? null,
    cadence: (isMonthly ? "monthly" : "weekly") as "weekly" | "monthly",
    lockAt: (isMonthly ? monthlyPos.lockAt : weeklyPos.lockAt).toISOString(),
    remainingHours: round1(isMonthly ? monthlyPos.remainingHours : weeklyPos.remainingHours),
    progressHours: round1(isMonthly ? monthlyPos.progressHours : weeklyPos.progressHours),
    totalCycleHours: round1(isMonthly ? monthlyPos.totalCycleHours : WEEKLY_TOTAL_HOURS),
    currentPower,
    currentAt: currentAt ? currentAt.toISOString() : null,
    tide,
    tideSource,
    seasonReset,
    regimeShiftAdjusted: false,
  };

  if (currentPower == null || currentPower <= 0) {
    return {
      ...baseMeta,
      available: false,
      reason: "暂无有效当前战力数据，查询或采集后即可生成预测",
      basis: "insufficient",
      basisLabel: "数据不足",
      completedCyclesUsed: 0,
      sampleCount: 0,
      quantiles: null,
    };
  }

  // 月结（大国标）：按近 30 天稳态增速外推至次月 1 日 05:00 CST（带合理上限保护）
  if (isMonthly) {
    const vel = estimateSteadyVelocityPerHour(sorted, params.level, 12);
    if (vel) {
      const rawDelta = Math.max(0, vel.ratePerHour * monthlyPos.remainingHours);
      const deltaP50 = Math.max(0, Math.min(Math.round(currentPower * 0.25), Math.round(rawDelta)));
      const deltaP80 = Math.max(deltaP50, Math.min(Math.round(currentPower * 0.32), Math.round(deltaP50 * 1.25)));
      const deltaP90 = Math.max(deltaP80, Math.min(Math.round(currentPower * 0.38), Math.round(deltaP50 * 1.45)));
      return {
        ...baseMeta,
        available: true,
        basis: "velocity_extrapolation",
        basisLabel: `近 ${round1(vel.spanHours / 24)} 天稳态涨速外推`,
        completedCyclesUsed: 0,
        sampleCount: vel.usedPoints,
        quantiles: {
          p50: Math.round(currentPower + deltaP50),
          p80: Math.round(currentPower + deltaP80),
          p90: Math.round(currentPower + deltaP90),
          deltaP50,
          deltaP80,
          deltaP90,
        },
      };
    }

    return {
      ...baseMeta,
      available: false,
      reason: "大国标按月定榜，稳态历史快照跨度不足 12 小时，持续采集后将自动预测",
      basis: "insufficient",
      basisLabel: "数据不足",
      completedCyclesUsed: 0,
      sampleCount: sorted.length,
      quantiles: null,
    };
  }

  // 周结（小国标 / 省标 / 市标）
  const heroSamples = extractWeeklyRemainingSamples({
    points: sorted,
    settlements: scopedSettlements,
    level: params.level,
    currentWeekKey: weeklyPos.weekKey,
    targetProgressHours: weeklyPos.progressHours,
    toleranceHours: 4,
  });

  const zoneRatios = (params.zoneRelativeRemainingSamples ?? []).filter(
    (r) => Number.isFinite(r) && r >= 0 && r <= 1.5,
  );
  const zoneDeltas = zoneRatios.map((r) => r * currentPower!);

  const steadyVel = estimateSteadyVelocityPerHour(sorted, params.level, 3, {
    sameWeekKey: weeklyPos.weekKey,
    nowProgressHours: weeklyPos.progressHours,
  });

  // 辅助：检查赛季内英雄重做/版本大改造成的涨速偏离，必要时掺入近期速度自适应调整
  const applyRegimeShiftIfNeeded = (
    weightedItems: Array<{ delta: number; weight: number }>,
  ): { items: Array<{ delta: number; weight: number }>; adjusted: boolean } => {
    if (!steadyVel || steadyVel.spanHours < 12) {
      return { items: weightedItems, adjusted: false };
    }
    const histP50 = computeWeightedQuantile(
      weightedItems.map((it) => ({ value: Math.max(0, it.delta), weight: it.weight })),
      0.5,
    );
    if (histP50 == null) return { items: weightedItems, adjusted: false };
    const velDelta = Math.max(
      0,
      Math.min(
        Math.round(currentPower! * 0.25),
        Math.round(steadyVel.ratePerHour * weeklyPos.remainingHours),
      ),
    );
    const diverged =
      (histP50 >= 150 && (velDelta >= histP50 * 2.0 || velDelta <= histP50 * 0.4)) ||
      (histP50 < 150 && velDelta >= 400);
    if (!diverged) return { items: weightedItems, adjusted: false };
    return {
      items: [...weightedItems, { delta: velDelta, weight: 0.75 }],
      adjusted: true,
    };
  };

  if (heroSamples.length >= 3) {
    const baseItems = heroSamples.map((s) => ({ delta: s.absDelta, weight: s.weight }));
    const { items, adjusted } = applyRegimeShiftIfNeeded(baseItems);
    const quantiles = buildWeightedQuantilesFromDeltas(currentPower, items);
    return {
      ...baseMeta,
      available: quantiles != null,
      basis: "hero_history",
      basisLabel: `本英雄近 ${heroSamples.length} 周指数衰减${adjusted ? " · 适配近期版本" : ""}`,
      completedCyclesUsed: heroSamples.length,
      sampleCount: heroSamples.length,
      quantiles,
      regimeShiftAdjusted: adjusted,
    };
  }

  if (heroSamples.length >= 2 && zoneDeltas.length >= 5) {
    // 融合：本英雄指数衰减样本加权 2 倍 + 归一化全区先验（总权重 1.0）
    const zoneWeightEach = 1.0 / zoneDeltas.length;
    const baseItems = [
      ...heroSamples.map((s) => ({ delta: s.absDelta, weight: 2.0 * s.weight })),
      ...zoneDeltas.map((d) => ({ delta: d, weight: zoneWeightEach })),
    ];
    const { items, adjusted } = applyRegimeShiftIfNeeded(baseItems);
    const quantiles = buildWeightedQuantilesFromDeltas(currentPower, items);
    return {
      ...baseMeta,
      available: quantiles != null,
      basis: "blended",
      basisLabel: `近 ${heroSamples.length} 周衰减 + 全区融合${adjusted ? " · 适配近期版本" : ""}`,
      completedCyclesUsed: heroSamples.length,
      sampleCount: heroSamples.length + zoneDeltas.length,
      quantiles,
      regimeShiftAdjusted: adjusted,
    };
  }

  if (heroSamples.length >= 2) {
    const baseItems = heroSamples.map((s) => ({ delta: s.absDelta, weight: s.weight }));
    const { items, adjusted } = applyRegimeShiftIfNeeded(baseItems);
    const quantiles = buildWeightedQuantilesFromDeltas(currentPower, items);
    return {
      ...baseMeta,
      available: quantiles != null,
      basis: "hero_history",
      basisLabel: `本英雄近 ${heroSamples.length} 周指数衰减${adjusted ? " · 适配近期版本" : ""}`,
      completedCyclesUsed: heroSamples.length,
      sampleCount: heroSamples.length,
      quantiles,
      regimeShiftAdjusted: adjusted,
    };
  }

  if (zoneDeltas.length >= 5) {
    const quantiles = buildQuantilesFromDeltas(currentPower, zoneDeltas);
    return {
      ...baseMeta,
      available: quantiles != null,
      basis: "zone_fallback",
      basisLabel: `全区 ${zoneDeltas.length} 个历史样本回退`,
      completedCyclesUsed: heroSamples.length,
      sampleCount: zoneDeltas.length,
      quantiles,
    };
  }

  // 新赛季爬坡期（前 14 天且本赛季无足够完成周）：使用 EWMA 指数加权近期涨速并放宽爬坡上限
  if (seasonReset?.inRampUpPeriod) {
    const rampVel = estimateEwmaVelocityPerHour(sorted, params.level, {
      minSpanHours: 3,
      maxRate: 250,
      halfLifeHours: 12,
      sameWeekKey: weeklyPos.weekKey,
      nowProgressHours: weeklyPos.progressHours,
    });
    if (rampVel) {
      const rawDelta = Math.max(0, rampVel.ratePerHour * weeklyPos.remainingHours);
      const deltaP50 = Math.max(0, Math.min(Math.round(currentPower * 0.45), Math.round(rawDelta)));
      const deltaP80 = Math.max(
        deltaP50,
        Math.min(Math.round(currentPower * 0.6), Math.round(rawDelta * 1.3)),
      );
      const deltaP90 = Math.max(
        deltaP80,
        Math.min(Math.round(currentPower * 0.75), Math.round(rawDelta * 1.55)),
      );
      return {
        ...baseMeta,
        available: true,
        basis: "season_ramp_up",
        basisLabel: "新赛季爬坡期估算（EWMA）",
        completedCyclesUsed: 0,
        sampleCount: rampVel.usedPoints,
        quantiles: {
          p50: Math.round(currentPower + deltaP50),
          p80: Math.round(currentPower + deltaP80),
          p90: Math.round(currentPower + deltaP90),
          deltaP50,
          deltaP80,
          deltaP90,
        },
      };
    }
    return {
      ...baseMeta,
      available: false,
      reason: "新赛季刚开启，正在积累本赛季初始快照（采集约 3 小时后生成爬坡估算）",
      basis: "insufficient",
      basisLabel: "新赛季冷启动",
      completedCyclesUsed: 0,
      sampleCount: sorted.length,
      quantiles: null,
    };
  }

  // 上期定榜锚定回退（防止周一/周二刚清榜回填时线性外推失真）
  const lastSettlementEntry = scopedSettlements
    .filter(
      (s) =>
        s.periodKey &&
        s.periodKey < weeklyPos.weekKey &&
        Number.isFinite(s.value) &&
        s.value > 0,
    )
    .slice()
    .sort((a, b) => b.periodKey.localeCompare(a.periodKey))[0];
  const lastSettlement = lastSettlementEntry ? Math.round(lastSettlementEntry.value) : null;

  if (lastSettlement != null && lastSettlement > 0) {
    const anchor = Math.max(currentPower, lastSettlement);
    const velGain = steadyVel
      ? Math.max(
          0,
          Math.min(
            Math.round(anchor * 0.1),
            Math.round(steadyVel.ratePerHour * weeklyPos.remainingHours),
          ),
        )
      : 0;
    const p50 = Math.round(
      Math.min(
        anchor * 1.1,
        Math.max(currentPower, lastSettlement * 1.01, currentPower + velGain),
      ),
    );
    const p80 = Math.round(
      Math.min(
        anchor * 1.15,
        Math.max(p50 + Math.round(anchor * 0.018), lastSettlement * 1.035),
      ),
    );
    const p90 = Math.round(
      Math.min(
        anchor * 1.2,
        Math.max(p80 + Math.round(anchor * 0.018), lastSettlement * 1.055),
      ),
    );
    return {
      ...baseMeta,
      available: true,
      basis: "settlement_anchor",
      basisLabel: steadyVel ? "上期定榜锚定 + 稳态涨速" : "参考上期定榜锚定",
      completedCyclesUsed: 1,
      sampleCount: steadyVel ? steadyVel.usedPoints + 1 : 1,
      quantiles: {
        p50,
        p80,
        p90,
        deltaP50: Math.max(0, p50 - currentPower),
        deltaP80: Math.max(0, p80 - currentPower),
        deltaP90: Math.max(0, p90 - currentPower),
      },
    };
  }

  // 无历史定榜时使用稳态涨速外推（严格上限保护）
  if (steadyVel) {
    const baseDelta = Math.max(0, steadyVel.ratePerHour * weeklyPos.remainingHours);
    const deltaP50 = Math.max(0, Math.min(Math.round(currentPower * 0.15), Math.round(baseDelta)));
    const deltaP80 = Math.max(
      deltaP50,
      Math.min(Math.round(currentPower * 0.2), Math.round(deltaP50 * 1.25)),
    );
    const deltaP90 = Math.max(
      deltaP80,
      Math.min(Math.round(currentPower * 0.25), Math.round(deltaP50 * 1.45)),
    );
    return {
      ...baseMeta,
      available: true,
      basis: "velocity_extrapolation",
      basisLabel: `本周稳态 ${round1(steadyVel.spanHours)}h 涨速外推`,
      completedCyclesUsed: heroSamples.length,
      sampleCount: steadyVel.usedPoints,
      quantiles: {
        p50: Math.round(currentPower + deltaP50),
        p80: Math.round(currentPower + deltaP80),
        p90: Math.round(currentPower + deltaP90),
        deltaP50,
        deltaP80,
        deltaP90,
      },
    };
  }

  return {
    ...baseMeta,
    available: false,
    reason: "历史快照不足，持续采集后将自动生成预测",
    basis: "insufficient",
    basisLabel: "数据不足",
    completedCyclesUsed: heroSamples.length,
    sampleCount: sorted.length,
    quantiles: null,
  };
}
