/** 客户端与服务端共用的省标异常低值判定工具（零外部依赖） */

export const ANOMALY_PROVINCE_MAX_RANK = 4500;
export const ANOMALY_MIN_MEDIAN_RANK = 5000;
export const ANOMALY_MEDIAN_RATIO = 0.65;
export const ANOMALY_MIN_PROVINCE_COUNT = 10;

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
    rank <= ANOMALY_PROVINCE_MAX_RANK &&
    rank < provinceMedian * ANOMALY_MEDIAN_RATIO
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
