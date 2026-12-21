export type CurveRangeKey = "12h" | "7d" | "30d" | "season";
export type CurveLevelKey = "grand_national" | "national" | "province" | "city";

export type CurveThresholdPoint = {
  ts: number;
  value: number;
};

export type CurveSettlementPoint = {
  ts: number;
  value: number;
  periodKey: string;
  periodLabel: string;
  kind: "weekly" | "monthly";
};

export type CurveComparisonSummary = {
  headlineTitle: string;
  headlineIsSettlement: boolean;
  startValue: number | null;
  endValue: number | null;
  startLabel: string | null;
  endLabel: string | null;
  delta: number | null;
  percent: number | null;
  rateLabel: string;
  rateUnit: "/ 时" | "/ 天" | "/ 周";
  rateValue: number | null;
  rateBasis: string | null;
  rateEmptyHint: string | null;
  rateTag: string | null;
  latestStep: {
    label: string;
    delta: number;
    percent: number | null;
  } | null;
  minValue: number | null;
  maxValue: number | null;
  amplitude: number | null;
  settlementCount: number;
};

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const WEEK_MS = 7 * DAY_MS;

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function formatSpan(value: number): string {
  const rounded = Math.round(value * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

function diffWeeksFromWeekKeys(firstKey: string, lastKey: string): number | null {
  const m1 = /^(\d{4})-(\d{2})-(\d{2})$/.exec(firstKey.trim());
  const m2 = /^(\d{4})-(\d{2})-(\d{2})$/.exec(lastKey.trim());
  if (!m1 || !m2) return null;
  const t1 = Date.UTC(Number(m1[1]), Number(m1[2]) - 1, Number(m1[3]));
  const t2 = Date.UTC(Number(m2[1]), Number(m2[2]) - 1, Number(m2[3]));
  if (!Number.isFinite(t1) || !Number.isFinite(t2)) return null;
  const weeks = Math.round((t2 - t1) / WEEK_MS);
  return weeks > 0 ? weeks : null;
}

function diffMonthsFromMonthKeys(firstKey: string, lastKey: string): number | null {
  const m1 = /^(\d{4})-(\d{2})$/.exec(firstKey.trim());
  const m2 = /^(\d{4})-(\d{2})$/.exec(lastKey.trim());
  if (!m1 || !m2) return null;
  const diff = (Number(m2[1]) - Number(m1[1])) * 12 + (Number(m2[2]) - Number(m1[2]));
  return diff > 0 ? diff : null;
}

function diffWeeksFromMonthKeys(firstKey: string, lastKey: string): number | null {
  const m1 = /^(\d{4})-(\d{2})$/.exec(firstKey.trim());
  const m2 = /^(\d{4})-(\d{2})$/.exec(lastKey.trim());
  if (!m1 || !m2) return null;
  // 与 getMonthlyLockBoundaryUtc 对齐：monthKey 为 YYYY-MM 时在次月 1 日定榜
  const t1 = Date.UTC(Number(m1[1]), Number(m1[2]), 1);
  const t2 = Date.UTC(Number(m2[1]), Number(m2[2]), 1);
  if (!Number.isFinite(t1) || !Number.isFinite(t2) || t2 <= t1) return null;
  return (t2 - t1) / WEEK_MS;
}

export function formatCompactTs(ts: number, range: CurveRangeKey): string {
  const date = new Date(ts);
  if (Number.isNaN(date.getTime())) return "—";
  const md = `${pad2(date.getMonth() + 1)}/${pad2(date.getDate())}`;
  if (range === "12h" || range === "7d") {
    return `${md} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
  }
  return md;
}

export function formatSignedInt(value: number): string {
  const rounded = Math.round(value);
  if (rounded === 0) return "0";
  const absText = Math.abs(rounded).toLocaleString("zh-CN");
  return rounded > 0 ? `+${absText}` : `-${absText}`;
}

export function formatSignedRate(value: number): string {
  const normalized = Math.abs(value) < 0.05 ? 0 : value;
  if (normalized === 0) return "0";
  const absVal = Math.abs(normalized);
  const isWhole = absVal >= 100 || Math.abs(absVal - Math.round(absVal)) < 0.05;
  const formatted = isWhole
    ? Math.round(absVal).toLocaleString("zh-CN")
    : absVal.toLocaleString("zh-CN", {
        minimumFractionDigits: 1,
        maximumFractionDigits: 1,
      });
  return normalized > 0 ? `+${formatted}` : `-${formatted}`;
}

export function formatSignedPercent(value: number): string {
  const normalized = Math.abs(value) < 0.05 ? 0 : value;
  if (normalized === 0) return "0.0%";
  const formatted = Math.abs(normalized).toFixed(1);
  return normalized > 0 ? `+${formatted}%` : `-${formatted}%`;
}

function calcPercent(delta: number, startValue: number): number | null {
  if (!Number.isFinite(startValue) || startValue <= 0) return null;
  return (delta / startValue) * 100;
}

export function computeHeroPowerCurveComparison(params: {
  range: CurveRangeKey;
  level: CurveLevelKey;
  thresholdPoints: CurveThresholdPoint[];
  settlementPoints: CurveSettlementPoint[];
}): CurveComparisonSummary {
  const { range, level } = params;
  const sortedPoints = params.thresholdPoints
    .filter(
      (p) =>
        Number.isFinite(p.ts) &&
        Number.isFinite(p.value),
    )
    .slice()
    .sort((a, b) => a.ts - b.ts);

  let minValue: number | null = null;
  let maxValue: number | null = null;
  for (const p of sortedPoints) {
    if (minValue == null || p.value < minValue) minValue = p.value;
    if (maxValue == null || p.value > maxValue) maxValue = p.value;
  }
  const amplitude =
    minValue != null && maxValue != null ? maxValue - minValue : null;

  const targetKind: "weekly" | "monthly" =
    level === "grand_national" ? "monthly" : "weekly";
  const deduped = new Map<string, CurveSettlementPoint>();
  for (const s of params.settlementPoints) {
    if (
      s.kind !== targetKind ||
      !s.periodKey ||
      !Number.isFinite(s.ts) ||
      !Number.isFinite(s.value)
    ) {
      continue;
    }
    const prev = deduped.get(s.periodKey);
    if (!prev || s.ts >= prev.ts) {
      deduped.set(s.periodKey, s);
    }
  }
  const scopedSettlements = Array.from(deduped.values()).sort((a, b) =>
    a.periodKey.localeCompare(b.periodKey),
  );
  const settlementCount = scopedSettlements.length;

  const firstPoint = sortedPoints.length > 0 ? sortedPoints[0] : null;
  const lastPoint =
    sortedPoints.length > 0 ? sortedPoints[sortedPoints.length - 1] : null;
  const curveDelta =
    sortedPoints.length >= 2 && firstPoint && lastPoint
      ? lastPoint.value - firstPoint.value
      : null;
  const curvePercent =
    curveDelta != null && firstPoint
      ? calcPercent(curveDelta, firstPoint.value)
      : null;

  if (range === "12h") {
    const elapsedHours =
      sortedPoints.length >= 2 && firstPoint && lastPoint
        ? (lastPoint.ts - firstPoint.ts) / HOUR_MS
        : 0;
    const hasRate = sortedPoints.length >= 2 && curveDelta != null && elapsedHours >= 0.5;
    return {
      headlineTitle: "12 小时增减",
      headlineIsSettlement: false,
      startValue: firstPoint?.value ?? null,
      endValue: lastPoint?.value ?? null,
      startLabel: firstPoint ? formatCompactTs(firstPoint.ts, range) : null,
      endLabel: lastPoint ? formatCompactTs(lastPoint.ts, range) : null,
      delta: curveDelta,
      percent: curvePercent,
      rateLabel: "平均每小时",
      rateUnit: "/ 时",
      rateValue: hasRate ? curveDelta / elapsedHours : null,
      rateBasis: hasRate ? `跨 ${formatSpan(elapsedHours)} 小时` : null,
      rateEmptyHint: hasRate
        ? null
        : sortedPoints.length < 2
          ? "采样点不足（至少 2 个点）"
          : "时间跨度不足 30 分钟",
      rateTag: null,
      latestStep: null,
      minValue,
      maxValue,
      amplitude,
      settlementCount,
    };
  }

  if (range === "7d") {
    const elapsedDays =
      sortedPoints.length >= 2 && firstPoint && lastPoint
        ? (lastPoint.ts - firstPoint.ts) / DAY_MS
        : 0;
    const hasRate = sortedPoints.length >= 2 && curveDelta != null && elapsedDays >= 0.75;
    return {
      headlineTitle: "7 天增减",
      headlineIsSettlement: false,
      startValue: firstPoint?.value ?? null,
      endValue: lastPoint?.value ?? null,
      startLabel: firstPoint ? formatCompactTs(firstPoint.ts, range) : null,
      endLabel: lastPoint ? formatCompactTs(lastPoint.ts, range) : null,
      delta: curveDelta,
      percent: curvePercent,
      rateLabel: "平均每天",
      rateUnit: "/ 天",
      rateValue: hasRate ? curveDelta / elapsedDays : null,
      rateBasis: hasRate ? `跨 ${formatSpan(elapsedDays)} 天` : null,
      rateEmptyHint: hasRate
        ? null
        : sortedPoints.length < 2
          ? "采样点不足（至少 2 个点）"
          : "数据跨度不足 1 天",
      rateTag: null,
      latestStep: null,
      minValue,
      maxValue,
      amplitude,
      settlementCount,
    };
  }

  // 30d & season：平均每周均按定榜分计算
  if (level !== "grand_national") {
    if (settlementCount >= 2) {
      const firstS = scopedSettlements[0];
      const lastS = scopedSettlements[settlementCount - 1];
      const delta = lastS.value - firstS.value;
      const percent = calcPercent(delta, firstS.value);
      const weeksSpan =
        diffWeeksFromWeekKeys(firstS.periodKey, lastS.periodKey) ??
        settlementCount - 1;
      const latestStep =
        settlementCount >= 3
          ? (() => {
              const prevS = scopedSettlements[settlementCount - 2];
              const stepDelta = lastS.value - prevS.value;
              return {
                label: `${prevS.periodLabel} → ${lastS.periodLabel}`,
                delta: stepDelta,
                percent: calcPercent(stepDelta, prevS.value),
              };
            })()
          : null;

      return {
        headlineTitle: range === "30d" ? "每月定榜增减" : "赛季定榜增减",
        headlineIsSettlement: true,
        startValue: firstS.value,
        endValue: lastS.value,
        startLabel: firstS.periodLabel,
        endLabel: lastS.periodLabel,
        delta,
        percent,
        rateLabel: "平均每周",
        rateUnit: "/ 周",
        rateValue: weeksSpan > 0 ? delta / weeksSpan : null,
        rateBasis: `${firstS.periodLabel} → ${lastS.periodLabel} · 跨 ${weeksSpan} 周（${settlementCount} 次定榜）`,
        rateEmptyHint: null,
        rateTag: "按定榜分",
        latestStep,
        minValue,
        maxValue,
        amplitude,
        settlementCount,
      };
    }

    return {
      headlineTitle: range === "30d" ? "30 天增减" : "赛季增减",
      headlineIsSettlement: false,
      startValue: firstPoint?.value ?? null,
      endValue: lastPoint?.value ?? null,
      startLabel: firstPoint ? formatCompactTs(firstPoint.ts, range) : null,
      endLabel: lastPoint ? formatCompactTs(lastPoint.ts, range) : null,
      delta: curveDelta,
      percent: curvePercent,
      rateLabel: "平均每周",
      rateUnit: "/ 周",
      rateValue: null,
      rateBasis: null,
      rateEmptyHint:
        settlementCount === 1
          ? `当前仅 1 次定榜（${scopedSettlements[0].periodLabel}），需 ≥ 2 次周定榜`
          : "当前范围暂无周定榜记录",
      rateTag: "按定榜分",
      latestStep: null,
      minValue,
      maxValue,
      amplitude,
      settlementCount,
    };
  }

  // grand_national：按月定榜折算为平均每周
  if (settlementCount >= 2) {
    const firstM = scopedSettlements[0];
    const lastM = scopedSettlements[settlementCount - 1];
    const delta = lastM.value - firstM.value;
    const percent = calcPercent(delta, firstM.value);
    const weeksSpan = diffWeeksFromMonthKeys(firstM.periodKey, lastM.periodKey);
    const monthsSpan =
      diffMonthsFromMonthKeys(firstM.periodKey, lastM.periodKey) ??
      settlementCount - 1;
    const latestStep =
      settlementCount >= 3
        ? (() => {
            const prevM = scopedSettlements[settlementCount - 2];
            const stepDelta = lastM.value - prevM.value;
            return {
              label: `${prevM.periodLabel} → ${lastM.periodLabel}`,
              delta: stepDelta,
              percent: calcPercent(stepDelta, prevM.value),
            };
          })()
        : null;

    return {
      headlineTitle: range === "30d" ? "每月定榜增减" : "赛季定榜增减",
      headlineIsSettlement: true,
      startValue: firstM.value,
      endValue: lastM.value,
      startLabel: firstM.periodLabel,
      endLabel: lastM.periodLabel,
      delta,
      percent,
      rateLabel: "平均每周",
      rateUnit: "/ 周",
      rateValue: weeksSpan && weeksSpan > 0 ? delta / weeksSpan : null,
      rateBasis: `${firstM.periodLabel} → ${lastM.periodLabel} · 跨 ${monthsSpan} 月（约 ${formatSpan(weeksSpan ?? 0)} 周）`,
      rateEmptyHint: null,
      rateTag: "月定榜折算",
      latestStep,
      minValue,
      maxValue,
      amplitude,
      settlementCount,
    };
  }

  return {
    headlineTitle: range === "30d" ? "30 天增减" : "赛季增减",
    headlineIsSettlement: false,
    startValue: firstPoint?.value ?? null,
    endValue: lastPoint?.value ?? null,
    startLabel: firstPoint ? formatCompactTs(firstPoint.ts, range) : null,
    endLabel: lastPoint ? formatCompactTs(lastPoint.ts, range) : null,
    delta: curveDelta,
    percent: curvePercent,
    rateLabel: "平均每周",
    rateUnit: "/ 周",
    rateValue: null,
    rateBasis: null,
    rateEmptyHint:
      range === "30d"
        ? "大国标按月定榜，请切至「本赛季」查看"
        : settlementCount === 1
          ? `当前仅 1 次月定榜（${scopedSettlements[0].periodLabel}），需 ≥ 2 次月定榜`
          : "暂无月定榜记录",
    rateTag: "月定榜折算",
    latestStep: null,
    minValue,
    maxValue,
    amplitude,
    settlementCount,
  };
}
