/** 客户端与服务端共用的省标异常低值判定工具（零外部依赖） */

export const ANOMALY_MIN_MEDIAN_RANK = 5000;
export const ANOMALY_MEDIAN_RATIO = 0.7;
export const ANOMALY_MIN_MEDIAN_DIFF = 1800;
export const ANOMALY_MIN_PROVINCE_COUNT = 10;

export const STAGNANT_DAYTIME_CONSECUTIVE_SAMPLES = 2;
export const STAGNANT_DAYTIME_POST_VERIFY_MIN_GAP_MS = 15 * 60 * 1000;
export const STAGNANT_OVERNIGHT_HOURS = 6;
export const STAGNANT_SPAN_TOLERANCE_MS = 5 * 60 * 1000;

const CST_OFFSET_MS = 8 * 60 * 60 * 1000;

/** 是否处于 12:00–24:00 CST 白天停滞检测时段（前后两次无变化） */
export function isStagnantDaytimeWindow(now = new Date()): boolean {
  const cstHour = new Date(now.getTime() + CST_OFFSET_MS).getUTCHours();
  return cstHour >= 12;
}

/** 12:00–24:00 CST 返回 1（配合 consecutive 模式），00:00–12:00 CST 使用 6 小时窗口 */
export function getStagnantWindowHours(now = new Date()): number {
  return isStagnantDaytimeWindow(now) ? 1 : STAGNANT_OVERNIGHT_HOURS;
}

export function computeProvinceMedian(
  list: ReadonlyArray<{ level: string; rank: number }>,
): number | null {
  const scores: number[] = [];
  for (const item of list) {
    if (item.level !== "province") continue;
    const val = Number(item.rank);
    if (!Number.isFinite(val) || val <= 0) continue;
    scores.push(val);
  }
  if (scores.length < ANOMALY_MIN_PROVINCE_COUNT) return null;
  scores.sort((a, b) => a - b);
  return scores[Math.floor(scores.length / 2)];
}

export function isAnomalousProvinceRank(
  rank: number,
  provinceMedian: number | null,
): boolean {
  return (
    provinceMedian != null &&
    provinceMedian >= ANOMALY_MIN_MEDIAN_RANK &&
    Number.isFinite(rank) &&
    rank > 0 &&
    rank < provinceMedian * ANOMALY_MEDIAN_RATIO &&
    provinceMedian - rank >= ANOMALY_MIN_MEDIAN_DIFF
  );
}

export function findAnomalousProvinces<
  T extends { level: string; rank: number; adcode?: string; verifiedAt?: string },
>(
  list: ReadonlyArray<T>,
  opts?: { skipVerifiedWithinMs?: number; nowMs?: number },
): T[] {
  const median = computeProvinceMedian(list);
  if (median == null) return [];
  const skipMs = opts?.skipVerifiedWithinMs ?? 0;
  const nowMs = opts?.nowMs ?? Date.now();

  const matches: T[] = [];
  for (const item of list) {
    if (item.level !== "province") continue;
    if (!isAnomalousProvinceRank(item.rank, median)) continue;
    const adcodeNum = Number(item.adcode);
    if (!Number.isFinite(adcodeNum) || adcodeNum <= 0) continue;
    if (skipMs > 0 && item.verifiedAt) {
      const verifiedMs = Date.parse(item.verifiedAt);
      if (Number.isFinite(verifiedMs) && nowMs - verifiedMs < skipMs) {
        continue;
      }
    }
    matches.push(item);
  }

  matches.sort((a, b) => a.rank - b.rank);
  return matches;
}

export type StagnantDetectionMode = "consecutive" | "hours";

export type StagnantMinProvinceMatch<T> = {
  item: T;
  spanMs: number;
  windowHours: number;
  mode: StagnantDetectionMode;
};

/**
 * 检测英雄当前最低省标是否停滞（不依赖中位数）：
 * - 12:00–24:00 CST：前后两次快照无变化（consecutive）
 * - 00:00–12:00 CST：连续 ≥6 小时无变化（hours）
 * snapshotsNewestFirst 需按 recordedAt 降序排列。
 */
export function findStagnantMinProvince<
  T extends {
    level: string;
    address: string;
    adcode?: string;
    rank: number;
    verifiedAt?: string;
  },
>(
  list: ReadonlyArray<T>,
  snapshotsNewestFirst: ReadonlyArray<{ recordedAt: Date; provincePowersJson: string }>,
  opts: {
    regionsFetchedAt: Date;
    weekResetMs: number;
    now?: Date;
  },
): StagnantMinProvinceMatch<T> | null {
  const curMedian = computeProvinceMedian(list);

  let minItem: T | null = null;
  for (const item of list) {
    if (item.level !== "province") continue;
    if (!Number.isFinite(item.rank) || item.rank <= 0) continue;
    const adcodeNum = Number(item.adcode);
    if (!Number.isFinite(adcodeNum) || adcodeNum <= 0) continue;
    if (!minItem || item.rank < minItem.rank) {
      minItem = item;
    }
  }
  if (!minItem) return null;
  if (curMedian != null && isAnomalousProvinceRank(minItem.rank, curMedian)) {
    return null;
  }

  const now = opts.now ?? new Date();
  const nowMs = now.getTime();
  const isDaytime = isStagnantDaytimeWindow(now);
  const windowHours = isDaytime ? 1 : STAGNANT_OVERNIGHT_HOURS;
  const windowMs = windowHours * 60 * 60 * 1000;

  const verifiedMs = minItem.verifiedAt ? Date.parse(minItem.verifiedAt) : NaN;
  const hasValidVerified = Number.isFinite(verifiedMs) && verifiedMs >= opts.weekResetMs;
  if (!isDaytime && hasValidVerified && nowMs - verifiedMs < windowMs) {
    return null;
  }

  let consecutiveCount = 0;
  let newestSnapTime: number | null = null;
  let baselineSnapTime: number | null = null;

  for (const snap of snapshotsNewestFirst) {
    const snapMs = snap.recordedAt.getTime();
    if (snapMs < opts.weekResetMs) break;
    let powers: Record<string, number>;
    try {
      const parsed = JSON.parse(snap.provincePowersJson);
      if (!parsed || typeof parsed !== "object") break;
      powers = parsed as Record<string, number>;
    } catch {
      break;
    }
    if (powers[minItem.address] !== minItem.rank) break;
    if (newestSnapTime == null) newestSnapTime = snapMs;
    baselineSnapTime = snapMs;
    consecutiveCount += 1;
    if (hasValidVerified && snapMs <= verifiedMs) {
      break;
    }
  }

  if (baselineSnapTime == null || newestSnapTime == null) return null;

  const spanMs = Math.max(0, opts.regionsFetchedAt.getTime() - baselineSnapTime);

  if (isDaytime) {
    if (consecutiveCount < STAGNANT_DAYTIME_CONSECUTIVE_SAMPLES) return null;
    if (
      hasValidVerified &&
      newestSnapTime - verifiedMs < STAGNANT_DAYTIME_POST_VERIFY_MIN_GAP_MS
    ) {
      return null;
    }
    return { item: minItem, spanMs, windowHours: 1, mode: "consecutive" };
  }

  if (spanMs < windowMs - STAGNANT_SPAN_TOLERANCE_MS) return null;

  return { item: minItem, spanMs, windowHours: STAGNANT_OVERNIGHT_HOURS, mode: "hours" };
}
