/**
 * 英雄战力定榜预测安全线 & 周内冲刺潮汐纯计算模块（零外部/React 依赖）
 * - 周结周期：东八区周一 05:00 -> 下周一 05:00（168 小时）
 * - 月结周期（大国标）：东八区每月 1 日 05:00 -> 次月 1 日 05:00
 */

export type ForecastLevel = "grand_national" | "national" | "province" | "city";

export type ForecastBasis =
  | "hero_history"
  | "blended"
  | "zone_fallback"
  | "velocity_extrapolation"
  | "insufficient";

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
      // 过滤极端脏数据尖峰（单小时涨跌超 2500 且非定榜）
      if (Math.abs(hourlyRate) > 2500) continue;

      const midMs = (prev.ts + curr.ts) / 2;
      const midPos = getWeeklyCyclePosition(new Date(midMs));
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

  const shareForRange = (startSlot: number, endSlotInclusive: number): number | null => {
    if (totalPositive <= 0) return null;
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
 */
export function extractWeeklyRemainingSamples(params: {
  points: ReadonlyArray<ForecastTimePoint>;
  settlements: ReadonlyArray<ForecastSettlementPoint>;
  level: ForecastLevel;
  currentWeekKey: string;
  targetProgressHours: number;
  toleranceHours?: number;
}): Array<{ weekKey: string; baseValue: number; settledValue: number; absDelta: number; relRatio: number }> {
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
    samples.push({
      weekKey,
      baseValue: closest.value,
      settledValue,
      absDelta,
      relRatio,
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

function estimateRecentVelocityPerHour(
  pts: ReadonlyArray<ForecastTimePoint>,
  level: ForecastLevel,
  minSpanHours: number,
  sameWeekKey?: string,
): { ratePerHour: number; spanHours: number; usedPoints: number } | null {
  const filtered = sameWeekKey
    ? pts.filter((p) => getWeeklyCyclePosition(new Date(p.ts)).weekKey === sameWeekKey)
    : pts;
  if (filtered.length < 2) return null;

  // 只取最近一次结算骤降之后的连续片段
  let startIdx = 0;
  for (let i = 1; i < filtered.length; i++) {
    if (isForecastSettlementDrop(filtered[i - 1].value, filtered[i].value, level)) {
      startIdx = i;
    }
  }
  const seg = filtered.slice(startIdx);
  if (seg.length < 2) return null;

  const first = seg[0];
  const last = seg[seg.length - 1];
  const spanHours = (last.ts - first.ts) / HOUR_MS;
  if (spanHours < minSpanHours) return null;

  const ratePerHour = (last.value - first.value) / spanHours;
  if (!Number.isFinite(ratePerHour)) return null;
  return { ratePerHour, spanHours, usedPoints: seg.length };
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
  now?: Date;
}): HeroPowerForecastResult {
  const now = params.now ?? new Date();
  const isMonthly = params.level === "grand_national";
  const sorted = sortCleanPoints(params.points);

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

  // 月结（大国标）：按近 30 天洁净增速外推至次月 1 日 05:00 CST
  if (isMonthly) {
    const vel = estimateRecentVelocityPerHour(sorted, params.level, 12);
    if (vel) {
      const baseDelta = Math.max(0, vel.ratePerHour * monthlyPos.remainingHours);
      const quantiles = buildQuantilesFromDeltas(currentPower, [
        baseDelta,
        baseDelta * 1.25,
        baseDelta * 1.45,
      ]);
      // 使用近似 0.5/0.8/0.9，避免小数组插值压缩区间
      const deltaP50 = Math.max(0, Math.round(baseDelta));
      const deltaP80 = Math.max(deltaP50, Math.round(baseDelta * 1.25));
      const deltaP90 = Math.max(deltaP80, Math.round(baseDelta * 1.45));
      return {
        ...baseMeta,
        available: quantiles != null,
        basis: "velocity_extrapolation",
        basisLabel: `近 ${round1(vel.spanHours / 24)} 天涨速外推`,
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
      reason: "大国标按月定榜，历史快照跨度不足 12 小时，持续采集后将自动预测",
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
    settlements: params.settlements,
    level: params.level,
    currentWeekKey: weeklyPos.weekKey,
    targetProgressHours: weeklyPos.progressHours,
    toleranceHours: 4,
  });

  const zoneRatios = (params.zoneRelativeRemainingSamples ?? []).filter(
    (r) => Number.isFinite(r) && r >= 0 && r <= 1.5,
  );
  const zoneDeltas = zoneRatios.map((r) => r * currentPower!);

  if (heroSamples.length >= 3) {
    const heroDeltas = heroSamples.map((s) => s.absDelta);
    const quantiles = buildQuantilesFromDeltas(currentPower, heroDeltas);
    return {
      ...baseMeta,
      available: quantiles != null,
      basis: "hero_history",
      basisLabel: `本英雄近 ${heroSamples.length} 周历史`,
      completedCyclesUsed: heroSamples.length,
      sampleCount: heroSamples.length,
      quantiles,
    };
  }

  if (heroSamples.length >= 2 && zoneDeltas.length >= 5) {
    // 融合：本英雄样本加权 2 倍 + 全区相对涨幅先验
    const combined = [
      ...heroSamples.map((s) => s.absDelta),
      ...heroSamples.map((s) => s.absDelta),
      ...zoneDeltas,
    ];
    const quantiles = buildQuantilesFromDeltas(currentPower, combined);
    return {
      ...baseMeta,
      available: quantiles != null,
      basis: "blended",
      basisLabel: `近 ${heroSamples.length} 周历史 + 全区模型融合`,
      completedCyclesUsed: heroSamples.length,
      sampleCount: heroSamples.length + zoneDeltas.length,
      quantiles,
    };
  }

  if (heroSamples.length >= 2) {
    const quantiles = buildQuantilesFromDeltas(
      currentPower,
      heroSamples.map((s) => s.absDelta),
    );
    return {
      ...baseMeta,
      available: quantiles != null,
      basis: "hero_history",
      basisLabel: `本英雄近 ${heroSamples.length} 周历史`,
      completedCyclesUsed: heroSamples.length,
      sampleCount: heroSamples.length,
      quantiles,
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

  // 本周内涨速线性外推
  const weekVel = estimateRecentVelocityPerHour(sorted, params.level, 3, weeklyPos.weekKey);
  if (weekVel) {
    const baseDelta = Math.max(0, weekVel.ratePerHour * weeklyPos.remainingHours);
    const deltaP50 = Math.max(0, Math.round(baseDelta));
    const deltaP80 = Math.max(deltaP50, Math.round(baseDelta * 1.25));
    const deltaP90 = Math.max(deltaP80, Math.round(baseDelta * 1.45));
    return {
      ...baseMeta,
      available: true,
      basis: "velocity_extrapolation",
      basisLabel: `本周近 ${round1(weekVel.spanHours)}h 涨速外推`,
      completedCyclesUsed: heroSamples.length,
      sampleCount: weekVel.usedPoints,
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
