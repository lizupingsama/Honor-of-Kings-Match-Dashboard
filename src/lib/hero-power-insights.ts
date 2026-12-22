/**
 * 全英雄“去通胀”版本黑马榜（Alpha 增速）+ 34 省战区卷度 / 捡漏矩阵（纯计算模块）
 */

import type { HeroMeta, RankItem } from "@/lib/hero-power-api";
import { parseCachedRegions } from "@/lib/hero-power-api";
import { computeProvinceMedian, isAnomalousProvinceRank } from "@/lib/hero-power-anomaly";
import { estimateRequiredPeakScore } from "@/lib/hero-power-peak";

export type AlphaWindow = "1w" | "2w" | "4w";
export type AlphaTag = "版本黑马" | "跑赢大盘" | "同步大盘" | "跑输大盘" | "版本降温";

export type AlphaPeriodSnapshot = {
  periodKey: string;
  label: string;
  isLive: boolean;
  powersByHero: Record<string, number>;
};

export type LiveHeroPowerMeta = {
  grandNationalPower: number | null;
  nationalPower: number | null;
};

export type MetaAlphaRow = {
  rank: number;
  hero: HeroMeta;
  basePower: number;
  targetPower: number;
  rawDelta: number;
  rawGrowthPct: number;
  alphaPct: number;
  alphaPower: number;
  baseRank: number;
  targetRank: number;
  rankDelta: number;
  volatilityPct: number | null;
  top10Ratio: number | null;
  tag: AlphaTag;
};

export type MetaAlphaInsights = {
  available: boolean;
  reason?: string;
  comparisonMode: "settled_vs_settled" | "live_vs_settled" | "insufficient";
  requestedWindow: AlphaWindow;
  actualSteps: number;
  basePeriodKey: string | null;
  basePeriodLabel: string | null;
  targetPeriodKey: string | null;
  targetPeriodLabel: string | null;
  marketMedianGrowthPct: number;
  marketMedianDelta: number;
  comparableHeroCount: number;
  topRisers: MetaAlphaRow[];
  topFallers: MetaAlphaRow[];
  rows: MetaAlphaRow[];
  crossSeason?: boolean;
  seasonNotice?: string | null;
};

export type ProvinceBargainItem = {
  hero: HeroMeta;
  power: number;
  nationalMedian: number;
  diffVsMedian: number;
  zScore: number;
  residualZ: number;
  requiredPeak: number | null;
  peakDiffVsMedian: number | null;
};

export type ProvinceSummaryRow = {
  rank: number;
  province: string;
  difficultyZ: number;
  difficultyScore: number;
  avgPower: number;
  avgDiffVsMedian: number;
  heroCount: number;
  cheapestCount: number;
  hardestCount: number;
  topBargains: ProvinceBargainItem[];
};

export type HeroArbitrageRow = {
  rank: number;
  hero: HeroMeta;
  provinceCount: number;
  meanPower: number;
  medianPower: number;
  minProvince: string;
  minPower: number;
  maxProvince: string;
  maxPower: number;
  spread: number;
  cvPct: number;
  peakSaved: number;
};

export type ProvinceMatrixInsights = {
  available: boolean;
  reason?: string;
  validHeroCount: number;
  provinceCount: number;
  filteredAnomaliesCount: number;
  provinces: ProvinceSummaryRow[];
  bargainsByProvince: Record<string, ProvinceBargainItem[]>;
  arbitrageHeroes: HeroArbitrageRow[];
};

function round2(n: number): number {
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
}

function medianOf(values: ReadonlyArray<number>): number {
  if (values.length === 0) return 0;
  const sorted = values.slice().sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[mid]
    : (sorted[mid - 1] + sorted[mid]) / 2;
}

function meanOf(values: ReadonlyArray<number>): number {
  if (values.length === 0) return 0;
  return values.reduce((acc, v) => acc + v, 0) / values.length;
}

function sampleStdDev(values: ReadonlyArray<number>, mean: number): number {
  if (values.length < 2) return 0;
  let sumSq = 0;
  for (const v of values) {
    const d = v - mean;
    sumSq += d * d;
  }
  return Math.sqrt(sumSq / (values.length - 1));
}

function tagForAlpha(alphaPct: number): AlphaTag {
  if (alphaPct >= 2.0) return "版本黑马";
  if (alphaPct >= 0.8) return "跑赢大盘";
  if (alphaPct <= -2.0) return "版本降温";
  if (alphaPct <= -0.8) return "跑输大盘";
  return "同步大盘";
}

function windowToSteps(w: AlphaWindow): number {
  if (w === "4w") return 4;
  if (w === "2w") return 2;
  return 1;
}

/**
 * 计算去通胀后的全英雄 Alpha 超额增速榜。
 * periodSnapshots 必须按时间降序排列（最新在 index 0）。
 */
export function computeMetaAlphaInsights(params: {
  heroes: ReadonlyArray<HeroMeta>;
  periodSnapshots: ReadonlyArray<AlphaPeriodSnapshot>;
  liveCacheMetaByHero?: Record<string, LiveHeroPowerMeta>;
  requestedWindow: AlphaWindow;
}): MetaAlphaInsights {
  const { heroes, requestedWindow } = params;
  const heroMap = new Map(heroes.map((h) => [h.ename, h]));
  const settled = params.periodSnapshots.filter((p) => !p.isLive);
  const live = params.periodSnapshots.find((p) => p.isLive) ?? null;

  const empty = (reason: string): MetaAlphaInsights => ({
    available: false,
    reason,
    comparisonMode: "insufficient",
    requestedWindow,
    actualSteps: 0,
    basePeriodKey: null,
    basePeriodLabel: null,
    targetPeriodKey: null,
    targetPeriodLabel: null,
    marketMedianGrowthPct: 0,
    marketMedianDelta: 0,
    comparableHeroCount: 0,
    topRisers: [],
    topFallers: [],
    rows: [],
  });

  let targetSnap: AlphaPeriodSnapshot | null = null;
  let baseSnap: AlphaPeriodSnapshot | null = null;
  let comparisonMode: MetaAlphaInsights["comparisonMode"] = "insufficient";
  let actualSteps = 0;

  if (settled.length >= 2) {
    const desiredSteps = windowToSteps(requestedWindow);
    actualSteps = Math.min(desiredSteps, settled.length - 1);
    targetSnap = settled[0];
    baseSnap = settled[actualSteps];
    comparisonMode = "settled_vs_settled";
  } else if (settled.length === 1 && live) {
    targetSnap = live;
    baseSnap = settled[0];
    comparisonMode = "live_vs_settled";
    actualSteps = 1;
  } else {
    return empty("暂无历史定榜数据，至少需要 1 期定榜归档后才可计算去通胀增速");
  }

  // 先找出两期同时有数据的英雄集合
  const paired: Array<{ hero: HeroMeta; basePower: number; targetPower: number }> = [];
  for (const [heroId, targetPower] of Object.entries(targetSnap.powersByHero)) {
    const basePower = baseSnap.powersByHero[heroId];
    if (
      !Number.isFinite(targetPower) ||
      !Number.isFinite(basePower) ||
      targetPower <= 0 ||
      basePower <= 0
    ) {
      continue;
    }
    const hero = heroMap.get(heroId);
    if (!hero) continue;
    paired.push({ hero, basePower, targetPower });
  }

  if (paired.length < 3) {
    return empty("当前对比周期内共同覆盖的英雄不足 3 位，等待更多数据归档");
  }

  // 各自截面排名
  const baseSorted = paired.slice().sort((a, b) => b.basePower - a.basePower);
  const targetSorted = paired.slice().sort((a, b) => b.targetPower - a.targetPower);
  const baseRankMap = new Map<string, number>();
  const targetRankMap = new Map<string, number>();
  baseSorted.forEach((p, idx) => baseRankMap.set(p.hero.ename, idx + 1));
  targetSorted.forEach((p, idx) => targetRankMap.set(p.hero.ename, idx + 1));

  // 全英雄中位数涨幅作为大盘自然通胀基准
  const growthPcts = paired.map((p) => ((p.targetPower - p.basePower) / p.basePower) * 100);
  const deltas = paired.map((p) => p.targetPower - p.basePower);
  const marketMedianGrowthPct = medianOf(growthPcts);
  const marketMedianDelta = Math.round(medianOf(deltas));

  // 若 >=3 期定榜，顺便计算各英雄跨期环比波动率
  const volatilityMap = new Map<string, number>();
  if (settled.length >= 3) {
    for (const item of paired) {
      const heroId = item.hero.ename;
      const stepChanges: number[] = [];
      for (let i = 0; i < settled.length - 1; i++) {
        const curr = settled[i].powersByHero[heroId];
        const prev = settled[i + 1].powersByHero[heroId];
        if (curr > 0 && prev > 0) {
          stepChanges.push(((curr - prev) / prev) * 100);
        }
      }
      if (stepChanges.length >= 2) {
        const m = meanOf(stepChanges);
        volatilityMap.set(heroId, round2(sampleStdDev(stepChanges, m)));
      }
    }
  }

  const rows: MetaAlphaRow[] = paired.map((item) => {
    const rawDelta = item.targetPower - item.basePower;
    const rawGrowthPct = (rawDelta / item.basePower) * 100;
    const alphaPct = rawGrowthPct - marketMedianGrowthPct;
    const alphaPower = Math.round(rawDelta - item.basePower * (marketMedianGrowthPct / 100));
    const baseRank = baseRankMap.get(item.hero.ename) ?? 0;
    const targetRank = targetRankMap.get(item.hero.ename) ?? 0;
    const meta = params.liveCacheMetaByHero?.[item.hero.ename];
    const top10Ratio =
      meta?.grandNationalPower &&
      meta.grandNationalPower > 0 &&
      meta.nationalPower &&
      meta.nationalPower > 0
        ? round2(meta.grandNationalPower / meta.nationalPower)
        : null;

    return {
      rank: 0,
      hero: item.hero,
      basePower: Math.round(item.basePower),
      targetPower: Math.round(item.targetPower),
      rawDelta: Math.round(rawDelta),
      rawGrowthPct: round2(rawGrowthPct),
      alphaPct: round2(alphaPct),
      alphaPower,
      baseRank,
      targetRank,
      rankDelta: baseRank - targetRank,
      volatilityPct: volatilityMap.get(item.hero.ename) ?? null,
      top10Ratio,
      tag: tagForAlpha(alphaPct),
    };
  });

  rows.sort((a, b) => b.alphaPct - a.alphaPct || b.rankDelta - a.rankDelta || b.rawDelta - a.rawDelta);
  rows.forEach((r, idx) => {
    r.rank = idx + 1;
  });

  return {
    available: true,
    comparisonMode,
    requestedWindow,
    actualSteps,
    basePeriodKey: baseSnap.periodKey,
    basePeriodLabel: baseSnap.label,
    targetPeriodKey: targetSnap.periodKey,
    targetPeriodLabel: targetSnap.label,
    marketMedianGrowthPct: round2(marketMedianGrowthPct),
    marketMedianDelta,
    comparableHeroCount: rows.length,
    topRisers: rows.slice(0, 5),
    topFallers: rows.slice(-5).reverse(),
    rows,
  };
}

/**
 * 计算 34 省战区卷度 Z-score 排行、单省捡漏残差矩阵以及改战区收益最高英雄榜。
 * 严格剔除未校验的异常低值省标，避免污染均值/标准差。
 */
export function computeProvinceMatrixInsights(params: {
  heroes: ReadonlyArray<HeroMeta>;
  cacheRows: ReadonlyArray<{
    heroId: string;
    regionsJson: string;
  }>;
}): ProvinceMatrixInsights {
  const heroMap = new Map(params.heroes.map((h) => [h.ename, h]));
  let filteredAnomaliesCount = 0;

  type ValidHeroData = {
    hero: HeroMeta;
    provinces: Map<string, number>;
    mean: number;
    stdDev: number;
    median: number;
    minProv: string;
    minPower: number;
    maxProv: string;
    maxPower: number;
  };

  const validHeroes: ValidHeroData[] = [];

  for (const row of params.cacheRows) {
    const hero = heroMap.get(row.heroId);
    if (!hero) continue;

    const items: RankItem[] = parseCachedRegions(row.regionsJson);
    const provItems = items.filter((item) => item.level === "province" && item.rank > 0);
    if (provItems.length < 10) continue;

    const provMedian = computeProvinceMedian(provItems);
    const cleanByProv = new Map<string, number>();

    for (const item of provItems) {
      if (!item.verifiedAt && isAnomalousProvinceRank(item.rank, provMedian)) {
        filteredAnomaliesCount += 1;
        continue;
      }
      const key = item.address.trim();
      if (!key) continue;
      const prev = cleanByProv.get(key);
      if (prev == null || item.rank < prev) {
        cleanByProv.set(key, Math.round(item.rank));
      }
    }

    if (cleanByProv.size < 10) continue;

    const vals = Array.from(cleanByProv.values());
    const mean = meanOf(vals);
    const stdDev = sampleStdDev(vals, mean);
    if (!Number.isFinite(stdDev) || stdDev < 1) continue;
    const median = medianOf(vals);

    let minProv = "";
    let minPower = Infinity;
    let maxProv = "";
    let maxPower = -Infinity;
    for (const [prov, power] of cleanByProv.entries()) {
      if (power < minPower) {
        minPower = power;
        minProv = prov;
      }
      if (power > maxPower) {
        maxPower = power;
        maxProv = prov;
      }
    }

    validHeroes.push({
      hero,
      provinces: cleanByProv,
      mean,
      stdDev,
      median,
      minProv,
      minPower,
      maxProv,
      maxPower,
    });
  }

  if (validHeroes.length === 0) {
    return {
      available: false,
      reason: "当前区服暂无足够的分省战力缓存数据（每个英雄至少需要 10 个正常省份门槛）",
      validHeroCount: 0,
      provinceCount: 0,
      filteredAnomaliesCount,
      provinces: [],
      bargainsByProvince: {},
      arbitrageHeroes: [],
    };
  }

  // 按省汇总 Z-score、均分、相对全国中位数差值
  const provAccum = new Map<
    string,
    {
      zScores: number[];
      powers: number[];
      diffsVsMedian: number[];
      cheapestCount: number;
      hardestCount: number;
      cells: Array<{
        hero: HeroMeta;
        power: number;
        nationalMedian: number;
        diffVsMedian: number;
        zScore: number;
      }>;
    }
  >();

  for (const vh of validHeroes) {
    for (const [prov, power] of vh.provinces.entries()) {
      const zScore = (power - vh.mean) / vh.stdDev;
      let acc = provAccum.get(prov);
      if (!acc) {
        acc = {
          zScores: [],
          powers: [],
          diffsVsMedian: [],
          cheapestCount: 0,
          hardestCount: 0,
          cells: [],
        };
        provAccum.set(prov, acc);
      }
      acc.zScores.push(zScore);
      acc.powers.push(power);
      const diffVsMedian = Math.round(power - vh.median);
      acc.diffsVsMedian.push(diffVsMedian);
      if (prov === vh.minProv) acc.cheapestCount += 1;
      if (prov === vh.maxProv) acc.hardestCount += 1;
      acc.cells.push({
        hero: vh.hero,
        power,
        nationalMedian: Math.round(vh.median),
        diffVsMedian,
        zScore,
      });
    }
  }

  const minHeroesPerProvince = validHeroes.length >= 5 ? 5 : 1;
  const provinces: ProvinceSummaryRow[] = [];
  const bargainsByProvince: Record<string, ProvinceBargainItem[]> = {};

  for (const [province, acc] of provAccum.entries()) {
    if (acc.cells.length < minHeroesPerProvince) continue;
    const difficultyZ = meanOf(acc.zScores);
    const difficultyScore = Math.max(0, Math.min(100, Math.round(50 + difficultyZ * 18)));
    const avgPower = Math.round(meanOf(acc.powers));
    const avgDiffVsMedian = Math.round(meanOf(acc.diffsVsMedian));

    // 残差 e_{h,p} = z_{h,p} - z̄_p，负值越大说明该英雄在该省相对于该省整体卷度越“好拿标”
    const bargains: ProvinceBargainItem[] = acc.cells
      .map((cell) => {
        const residualZ = cell.zScore - difficultyZ;
        const provPeak = estimateRequiredPeakScore(cell.power)?.peakScore ?? null;
        const medPeak = estimateRequiredPeakScore(cell.nationalMedian)?.peakScore ?? null;
        return {
          hero: cell.hero,
          power: cell.power,
          nationalMedian: cell.nationalMedian,
          diffVsMedian: cell.diffVsMedian,
          zScore: round2(cell.zScore),
          residualZ: round2(residualZ),
          requiredPeak: provPeak,
          peakDiffVsMedian: provPeak != null && medPeak != null ? provPeak - medPeak : null,
        };
      })
      .sort((a, b) => a.residualZ - b.residualZ || a.diffVsMedian - b.diffVsMedian)
      .slice(0, 20);

    bargainsByProvince[province] = bargains;
    provinces.push({
      rank: 0,
      province,
      difficultyZ: round2(difficultyZ),
      difficultyScore,
      avgPower,
      avgDiffVsMedian,
      heroCount: acc.cells.length,
      cheapestCount: acc.cheapestCount,
      hardestCount: acc.hardestCount,
      topBargains: bargains.slice(0, 3),
    });
  }

  provinces.sort((a, b) => b.difficultyZ - a.difficultyZ || b.avgPower - a.avgPower);
  provinces.forEach((p, idx) => {
    p.rank = idx + 1;
  });

  // 改战区性价比最高英雄榜（按省际极差降序）
  const arbitrageHeroes: HeroArbitrageRow[] = validHeroes
    .map((vh) => {
      const spread = Math.round(vh.maxPower - vh.minPower);
      const cvPct = vh.mean > 0 ? round2((vh.stdDev / vh.mean) * 100) : 0;
      const maxPeak = estimateRequiredPeakScore(vh.maxPower)?.peakScore ?? 1200;
      const minPeak = estimateRequiredPeakScore(vh.minPower)?.peakScore ?? 1200;
      return {
        rank: 0,
        hero: vh.hero,
        provinceCount: vh.provinces.size,
        meanPower: Math.round(vh.mean),
        medianPower: Math.round(vh.median),
        minProvince: vh.minProv,
        minPower: Math.round(vh.minPower),
        maxProvince: vh.maxProv,
        maxPower: Math.round(vh.maxPower),
        spread,
        cvPct,
        peakSaved: Math.max(0, maxPeak - minPeak),
      };
    })
    .sort((a, b) => b.spread - a.spread || b.cvPct - a.cvPct);

  arbitrageHeroes.forEach((row, idx) => {
    row.rank = idx + 1;
  });

  return {
    available: provinces.length > 0,
    reason: provinces.length === 0 ? "符合最低样本门槛的省份不足" : undefined,
    validHeroCount: validHeroes.length,
    provinceCount: provinces.length,
    filteredAnomaliesCount,
    provinces,
    bargainsByProvince,
    arbitrageHeroes,
  };
}
