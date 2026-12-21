/** 满表现分基准（S40+ 战力公式：英雄战力 = 表现分 × 巅峰系数） */
export const FULL_PERFORMANCE_SCORE = 6100;

/** 巅峰赛起步分（≤1200 分时巅峰系数为 100%） */
export const BASE_PEAK_SCORE = 1200;

/**
 * S41–S43 分段净胜场解锁上限对应的巅峰系数锚点：[巅峰积分, 系数倍率]
 * - 1200~1800 分：每 100 分 2 阶（每 50 分一个锚点）
 * - 1800~3000 分：每 100 分 3 阶（每 100/3 分一个锚点）
 */
export const PEAK_COEFFICIENT_ANCHORS: ReadonlyArray<readonly [number, number]> = [
  [1200, 1.0],
  [1250, 1.018],
  [1300, 1.041],
  [1350, 1.068],
  [1400, 1.101],
  [1450, 1.137],
  [1500, 1.179],
  [1550, 1.226],
  [1600, 1.276],
  [1650, 1.331],
  [1700, 1.391],
  [1750, 1.456],
  [1800, 1.526],
  [1800 + 100 / 3, 1.574],
  [1800 + 200 / 3, 1.625],
  [1900, 1.679],
  [1900 + 100 / 3, 1.734],
  [1900 + 200 / 3, 1.791],
  [2000, 1.851],
  [2000 + 100 / 3, 1.912],
  [2000 + 200 / 3, 1.975],
  [2100, 2.042],
  [2100 + 100 / 3, 2.109],
  [2100 + 200 / 3, 2.178],
  [2200, 2.252],
  [2200 + 100 / 3, 2.326],
  [2200 + 200 / 3, 2.4],
  [2300, 2.48],
  [2300 + 100 / 3, 2.56],
  [2300 + 200 / 3, 2.641],
  [2400, 2.727],
  [2400 + 100 / 3, 2.813],
  [2400 + 200 / 3, 2.901],
  [2500, 2.993],
  [2500 + 100 / 3, 3.085],
  [2500 + 200 / 3, 3.179],
  [2600, 3.278],
  [2600 + 100 / 3, 3.376],
  [2600 + 200 / 3, 3.476],
  [2700, 3.581],
  [2700 + 100 / 3, 3.686],
  [2700 + 200 / 3, 3.793],
  [2800, 3.904],
  [2800 + 100 / 3, 4.016],
  [2800 + 200 / 3, 4.129],
  [2900, 4.247],
  [2900 + 100 / 3, 4.365],
  [2900 + 200 / 3, 4.486],
  [3000, 4.611],
];

export const REQUIRED_PEAK_RULE_NOTE =
  "需巅峰分按最新规则（英雄战力 = 表现分 × 巅峰系数），以满表现分 6100、净胜场已解锁且不含周末挑战赛临时加成反推估算（战力 ≤ 6,100 时无需巅峰加成，显示 ≤1200）。";

const MAX_ANCHOR = PEAK_COEFFICIENT_ANCHORS[PEAK_COEFFICIENT_ANCHORS.length - 1];
const EXTRAP_LINEAR = 0.3755;
const EXTRAP_QUAD = 0.0105;

export type RequiredPeakEstimate = {
  peakScore: number;
  noPeakRequired: boolean;
  requiredCoefficient: number;
  requiredCoefficientPct: number;
  performanceScore: number;
  extrapolated: boolean;
};

/** 由巅峰积分正推对应巅峰系数倍率（> 3000 分时按平滑二次曲线外推） */
export function peakScoreToCoefficient(peakScore: number): number {
  if (!Number.isFinite(peakScore) || peakScore <= BASE_PEAK_SCORE) {
    return 1.0;
  }
  if (peakScore >= MAX_ANCHOR[0]) {
    const dx = (peakScore - MAX_ANCHOR[0]) / 100;
    return MAX_ANCHOR[1] + EXTRAP_LINEAR * dx + EXTRAP_QUAD * dx * dx;
  }

  for (let i = 1; i < PEAK_COEFFICIENT_ANCHORS.length; i++) {
    const [s0, c0] = PEAK_COEFFICIENT_ANCHORS[i - 1];
    const [s1, c1] = PEAK_COEFFICIENT_ANCHORS[i];
    if (peakScore <= s1) {
      const t = (peakScore - s0) / (s1 - s0);
      return c0 + t * (c1 - c0);
    }
  }
  return MAX_ANCHOR[1];
}

/**
 * 由目标战力反推在指定表现分（默认满表现 6100）下需要打到的巅峰积分。
 * 区间内采用分段线性插值并向上取整，保证估算巅峰分可达到或超过目标战力。
 */
export function estimateRequiredPeakScore(
  power: number | null | undefined,
  performanceScore = FULL_PERFORMANCE_SCORE,
): RequiredPeakEstimate | null {
  if (
    power == null ||
    !Number.isFinite(power) ||
    power <= 0 ||
    !Number.isFinite(performanceScore) ||
    performanceScore <= 0
  ) {
    return null;
  }

  const requiredCoefficient = power / performanceScore;
  const requiredCoefficientPct = Math.round(requiredCoefficient * 1000) / 10;

  if (requiredCoefficient <= 1) {
    return {
      peakScore: BASE_PEAK_SCORE,
      noPeakRequired: true,
      requiredCoefficient,
      requiredCoefficientPct,
      performanceScore,
      extrapolated: false,
    };
  }

  if (requiredCoefficient <= MAX_ANCHOR[1]) {
    for (let i = 1; i < PEAK_COEFFICIENT_ANCHORS.length; i++) {
      const [s0, c0] = PEAK_COEFFICIENT_ANCHORS[i - 1];
      const [s1, c1] = PEAK_COEFFICIENT_ANCHORS[i];
      if (requiredCoefficient <= c1) {
        const t = (requiredCoefficient - c0) / (c1 - c0);
        const peakScore = Math.ceil(s0 + t * (s1 - s0));
        return {
          peakScore,
          noPeakRequired: false,
          requiredCoefficient,
          requiredCoefficientPct,
          performanceScore,
          extrapolated: false,
        };
      }
    }
  }

  // 3000 分以上平滑二次外推：0.0105 * dx^2 + 0.3755 * dx - dy = 0
  const dy = requiredCoefficient - MAX_ANCHOR[1];
  const discriminant = EXTRAP_LINEAR * EXTRAP_LINEAR + 4 * EXTRAP_QUAD * dy;
  const dx = (-EXTRAP_LINEAR + Math.sqrt(discriminant)) / (2 * EXTRAP_QUAD);
  const peakScore = Math.ceil(MAX_ANCHOR[0] + dx * 100);

  return {
    peakScore,
    noPeakRequired: false,
    requiredCoefficient,
    requiredCoefficientPct,
    performanceScore,
    extrapolated: true,
  };
}

/** 格式化需巅峰分展示文案（与站内巅峰分一致，不加千分位逗号） */
export function formatRequiredPeakValue(power: number | null | undefined): string {
  const est = estimateRequiredPeakScore(power);
  if (!est) return "—";
  return est.noPeakRequired ? "≤1200" : String(est.peakScore);
}

/** 格式化悬停提示文案 */
export function formatRequiredPeakTooltip(
  power: number | null | undefined,
): string | undefined {
  const est = estimateRequiredPeakScore(power);
  if (!est || power == null) return undefined;
  const powerText = Math.round(power).toLocaleString("zh-CN");
  if (est.noPeakRequired) {
    return `战力 ${powerText} ≤ 满表现分 ${est.performanceScore}（所需系数 ${est.requiredCoefficientPct.toFixed(1)}%），无需巅峰加成（≤1200 分）。不含周末挑战赛临时加成。`;
  }
  const extrapNote = est.extrapolated ? "（超过 3000 分按曲线外推）" : "";
  return `战力 ${powerText} ÷ 满表现分 ${est.performanceScore} = 需系数 ${est.requiredCoefficientPct.toFixed(1)}%，估算需巅峰分约 ${est.peakScore} 分${extrapNote}（假设净胜场已解锁，不含周末挑战赛临时加成）。`;
}
