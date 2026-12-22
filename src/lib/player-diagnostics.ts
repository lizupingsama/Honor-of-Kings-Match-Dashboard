/**
 * 玩家微观对局深度诊断模块（纯计算，零 React/Prisma 依赖）
 * 涵盖：Wilson 置信区间、发挥稳定性、经济转化率、连败上头指数（Tilt）、
 * 作息时段胜率、对局时长分段胜率、蓝红方显著性检验、单/多排偏好。
 */

export type DiagnosticMatchRow = {
  playedAt: Date | string;
  mode: string;
  result: string;
  kills: number;
  deaths: number;
  assists: number;
  score: number | null;
  durationSec: number | null;
  side: string | null;
  economy: number | null;
  economyPct: number | null;
  damage: number | null;
  damagePct: number | null;
  takenDamage: number | null;
  takenDamagePct: number | null;
  joinPct: number | null;
  mvpType: string | null;
  peakDelta: number | null;
  heroName: string;
  rawJson: string | null;
};

export type BucketStats = {
  games: number;
  wins: number;
  winRate: number;
  avgScore: number | null;
};

export type DiagnosticInsight = {
  tone: "good" | "warn" | "info";
  title: string;
  detail: string;
};

export type PlayerDiagnosticsResult = {
  overview: {
    totalMatches: number;
    wins: number;
    losses: number;
    winRate: number;
    winRateCi: [number, number];
    avgScore: number | null;
    avgKda: number;
  };
  stability: {
    count: number;
    avg: number | null;
    median: number | null;
    stdDev: number | null;
    iqr: number | null;
    min: number | null;
    max: number | null;
    mvpRate: number | null;
    svpRate: number | null;
    highScoreRate: number | null;
    lowScoreWinRate: number | null;
    label: "稳健磐石" | "均衡发挥" | "大起大落" | "样本不足";
  };
  conversion: {
    sampleCount: number;
    avgEconomyPct: number | null;
    avgDamagePct: number | null;
    avgTakenDamagePct: number | null;
    avgJoinPct: number | null;
    damagePerEconomy: number | null;
    takenPerEconomy: number | null;
    styleTag: "吃草挤奶" | "前排承伤" | "核心吃钱" | "均衡贡献" | "样本不足";
    winVsLose: {
      winGames: number;
      loseGames: number;
      winAvgScore: number | null;
      loseAvgScore: number | null;
      winAvgDeaths: number | null;
      loseAvgDeaths: number | null;
      winJoinPct: number | null;
      loseJoinPct: number | null;
      winDamagePerEco: number | null;
      loseDamagePerEco: number | null;
    };
  };
  streakAndTilt: {
    maxWinStreak: number;
    maxLoseStreak: number;
    currentStreak: { type: "win" | "lose"; count: number } | null;
    afterWin: BucketStats;
    afterLose: BucketStats;
    after2Lose: BucketStats;
    quickRematch: BucketStats & { avgDeaths: number | null };
    rested: BucketStats & { avgDeaths: number | null };
    tiltWinRateDelta: number | null;
    tiltScoreDelta: number | null;
    tiltLevel: "易上头" | "轻度波动" | "心态稳健" | "样本不足";
  };
  timeOfDay: {
    buckets: Array<{
      key: string;
      label: string;
      games: number;
      wins: number;
      winRate: number;
      avgScore: number | null;
      avgPeakDelta: number | null;
    }>;
    weekday: BucketStats;
    weekend: BucketStats;
    bestSlot: { label: string; winRate: number; games: number } | null;
    worstSlot: { label: string; winRate: number; games: number } | null;
  };
  duration: {
    buckets: Array<{
      key: string;
      label: string;
      games: number;
      wins: number;
      winRate: number;
      avgScore: number | null;
      avgDeaths: number | null;
    }>;
    timedGames: number;
    earlyWinRate: number | null;
    lateWinRate: number | null;
    tempoTag: "前期节奏型" | "后期翻盘型" | "全期均衡" | "样本不足";
  };
  sides: {
    blue: BucketStats;
    red: BucketStats;
    diffPct: number | null;
    pValue: number | null;
    significant: boolean;
  };
  teamSizes: Array<{
    key: string;
    label: string;
    games: number;
    wins: number;
    winRate: number;
    avgScore: number | null;
  }>;
  insights: DiagnosticInsight[];
};

const CST_OFFSET_MS = 8 * 60 * 60 * 1000;
const TEAM_NUM_RE = /"teamNum"\s*:\s*(\d+)/;

function round1(v: number): number {
  return Number.isFinite(v) ? Math.round(v * 10) / 10 : 0;
}

function round2(v: number): number {
  return Number.isFinite(v) ? Math.round(v * 100) / 100 : 0;
}

function winRateOf(wins: number, games: number): number {
  return games > 0 ? round1((wins / games) * 100) : 0;
}

/** 95% Wilson Score 置信区间（返回百分比 [low, high]） */
export function wilsonInterval(wins: number, total: number, z = 1.96): [number, number] {
  if (total <= 0) return [0, 0];
  const p = Math.max(0, Math.min(1, wins / total));
  const z2 = z * z;
  const denom = 1 + z2 / total;
  const center = (p + z2 / (2 * total)) / denom;
  const margin = (z * Math.sqrt((p * (1 - p) + z2 / (4 * total)) / total)) / denom;
  return [
    round1(Math.max(0, (center - margin) * 100)),
    round1(Math.min(100, (center + margin) * 100)),
  ];
}

/** 双比例 z 检验的双侧 p 值（Abramowitz-Stegun 近似 erfc） */
function normalCdf(x: number): number {
  const t = 1 / (1 + 0.2316419 * Math.abs(x));
  const d = 0.3989423 * Math.exp((-x * x) / 2);
  const p =
    d *
    t *
    (0.3193815 +
      t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274))));
  return x >= 0 ? 1 - p : p;
}

function twoProportionPValue(
  w1: number,
  n1: number,
  w2: number,
  n2: number,
): number | null {
  if (n1 <= 0 || n2 <= 0) return null;
  const p1 = w1 / n1;
  const p2 = w2 / n2;
  const pooled = (w1 + w2) / (n1 + n2);
  const se = Math.sqrt(pooled * (1 - pooled) * (1 / n1 + 1 / n2));
  if (!Number.isFinite(se) || se <= 1e-9) return 1;
  const z = Math.abs(p1 - p2) / se;
  return Math.max(0, Math.min(1, 2 * (1 - normalCdf(z))));
}

/** 从 rawJson 快速提取组排人数（1–5），缺失或 0 返回 null */
export function extractTeamNum(rawJson: string | null): number | null {
  if (!rawJson) return null;
  const m = TEAM_NUM_RE.exec(rawJson);
  if (m) {
    const n = Number(m[1]);
    return Number.isInteger(n) && n >= 1 && n <= 5 ? n : null;
  }
  try {
    const parsed = JSON.parse(rawJson) as { teamNum?: unknown };
    const n = Number(parsed?.teamNum);
    return Number.isInteger(n) && n >= 1 && n <= 5 ? n : null;
  } catch {
    return null;
  }
}

function quantile(sortedAsc: ReadonlyArray<number>, q: number): number {
  if (sortedAsc.length === 0) return 0;
  if (sortedAsc.length === 1) return sortedAsc[0];
  const pos = q * (sortedAsc.length - 1);
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return lo === hi
    ? sortedAsc[lo]
    : sortedAsc[lo] + (sortedAsc[hi] - sortedAsc[lo]) * (pos - lo);
}

type Accum = {
  games: number;
  wins: number;
  scoreSum: number;
  scoreCount: number;
  deathSum: number;
  peakDeltaSum: number;
  peakDeltaCount: number;
};

function makeAccum(): Accum {
  return {
    games: 0,
    wins: 0,
    scoreSum: 0,
    scoreCount: 0,
    deathSum: 0,
    peakDeltaSum: 0,
    peakDeltaCount: 0,
  };
}

function addToAccum(acc: Accum, m: DiagnosticMatchRow) {
  acc.games += 1;
  if (m.result === "win") acc.wins += 1;
  if (m.score != null && Number.isFinite(m.score) && m.score > 0) {
    acc.scoreSum += m.score;
    acc.scoreCount += 1;
  }
  acc.deathSum += Number.isFinite(m.deaths) ? m.deaths : 0;
  if (m.peakDelta != null && Number.isFinite(m.peakDelta)) {
    acc.peakDeltaSum += m.peakDelta;
    acc.peakDeltaCount += 1;
  }
}

function finalizeBucket(acc: Accum): BucketStats {
  return {
    games: acc.games,
    wins: acc.wins,
    winRate: winRateOf(acc.wins, acc.games),
    avgScore: acc.scoreCount > 0 ? round1(acc.scoreSum / acc.scoreCount) : null,
  };
}

function avgOrNull(sum: number, count: number, digits = 1): number | null {
  if (count <= 0 || !Number.isFinite(sum)) return null;
  const val = sum / count;
  const factor = Math.pow(10, digits);
  return Math.round(val * factor) / factor;
}

export function computePlayerDiagnostics(
  matchesInput: ReadonlyArray<DiagnosticMatchRow>,
  opts?: { mode?: string },
): PlayerDiagnosticsResult {
  const modeFilter = opts?.mode || "all";

  // 按对局结束时间升序排序
  const matches = matchesInput
    .map((m) => ({
      row: m,
      ts: m.playedAt instanceof Date ? m.playedAt.getTime() : Date.parse(String(m.playedAt)),
    }))
    .filter((item) => Number.isFinite(item.ts))
    .sort((a, b) => a.ts - b.ts);

  const totalMatches = matches.length;
  let wins = 0;
  let sumKills = 0;
  let sumDeaths = 0;
  let sumAssists = 0;
  let totalScoreSum = 0;
  let totalScoreCount = 0;

  const scores: number[] = [];
  let winMvpCount = 0;
  let lossSvpCount = 0;
  let highScoreCount = 0;
  let lowScoreWinCount = 0;

  // 经济转化累加器
  let convCount = 0;
  let ecoPctSum = 0;
  let dmgPctSum = 0;
  let dmgPctCount = 0;
  let takenPctSum = 0;
  let takenPctCount = 0;
  let joinPctSum = 0;
  let joinPctCount = 0;

  let winEcoSum = 0;
  let winDmgSum = 0;
  let winEcoCnt = 0;
  let loseEcoSum = 0;
  let loseDmgSum = 0;
  let loseEcoCnt = 0;
  let winJoinSum = 0;
  let winJoinCnt = 0;
  let loseJoinSum = 0;
  let loseJoinCnt = 0;
  const winAcc = makeAccum();
  const loseAcc = makeAccum();

  // 时段桶（6 个 4 小时槽）
  const TOD_DEFS = [
    { key: "00-04", label: "00–04 凌晨" },
    { key: "04-08", label: "04–08 清晨" },
    { key: "08-12", label: "08–12 上午" },
    { key: "12-16", label: "12–16 下午" },
    { key: "16-20", label: "16–20 傍晚" },
    { key: "20-24", label: "20–24 深夜" },
  ] as const;
  const todAccs = TOD_DEFS.map(() => makeAccum());
  const weekdayAcc = makeAccum();
  const weekendAcc = makeAccum();

  // 时长桶
  const DUR_DEFS = [
    { key: "lt12", label: "<12m 速推" },
    { key: "12-16", label: "12–16m 中期" },
    { key: "16-20", label: "16–20m 后期" },
    { key: "ge20", label: "≥20m 大后期" },
  ] as const;
  const durAccs = DUR_DEFS.map(() => makeAccum());
  let timedGames = 0;
  let earlyGames = 0;
  let earlyWins = 0;
  let lateGames = 0;
  let lateWins = 0;

  // 蓝红方
  const blueAcc = makeAccum();
  const redAcc = makeAccum();

  // 组排
  const teamAccMap = new Map<string, { label: string; order: number; acc: Accum }>();
  const addTeam = (key: string, label: string, order: number, m: DiagnosticMatchRow) => {
    let entry = teamAccMap.get(key);
    if (!entry) {
      entry = { label, order, acc: makeAccum() };
      teamAccMap.set(key, entry);
    }
    addToAccum(entry.acc, m);
  };

  // 连胜/连败 & 上头
  let maxWinStreak = 0;
  let maxLoseStreak = 0;
  let runType: "win" | "lose" | null = null;
  let runLen = 0;
  const afterWinAcc = makeAccum();
  const afterLoseAcc = makeAccum();
  const after2LoseAcc = makeAccum();
  const quickRematchAcc = makeAccum();
  const restedAcc = makeAccum();

  for (let i = 0; i < matches.length; i++) {
    const { row: m, ts } = matches[i];
    const isWin = m.result === "win";
    if (isWin) {
      wins += 1;
      addToAccum(winAcc, m);
      if (m.mvpType === "mvp") winMvpCount += 1;
    } else {
      addToAccum(loseAcc, m);
      if (m.mvpType === "svp") lossSvpCount += 1;
    }

    sumKills += Number.isFinite(m.kills) ? m.kills : 0;
    sumDeaths += Number.isFinite(m.deaths) ? m.deaths : 0;
    sumAssists += Number.isFinite(m.assists) ? m.assists : 0;

    if (m.score != null && Number.isFinite(m.score) && m.score > 0) {
      totalScoreSum += m.score;
      totalScoreCount += 1;
      scores.push(m.score);
      if (m.score >= 10) highScoreCount += 1;
      if (isWin && m.score < 7) lowScoreWinCount += 1;
    }

    if (m.economyPct != null && Number.isFinite(m.economyPct) && m.economyPct > 0) {
      convCount += 1;
      ecoPctSum += m.economyPct;
      if (m.damagePct != null && Number.isFinite(m.damagePct)) {
        dmgPctSum += m.damagePct;
        dmgPctCount += 1;
        if (isWin) {
          winEcoSum += m.economyPct;
          winDmgSum += m.damagePct;
          winEcoCnt += 1;
        } else {
          loseEcoSum += m.economyPct;
          loseDmgSum += m.damagePct;
          loseEcoCnt += 1;
        }
      }
      if (m.takenDamagePct != null && Number.isFinite(m.takenDamagePct)) {
        takenPctSum += m.takenDamagePct;
        takenPctCount += 1;
      }
    }
    if (m.joinPct != null && Number.isFinite(m.joinPct)) {
      joinPctSum += m.joinPct;
      joinPctCount += 1;
      if (isWin) {
        winJoinSum += m.joinPct;
        winJoinCnt += 1;
      } else {
        loseJoinSum += m.joinPct;
        loseJoinCnt += 1;
      }
    }

    // 作息时段（CST）
    const cst = new Date(ts + CST_OFFSET_MS);
    const todIdx = Math.min(5, Math.max(0, Math.floor(cst.getUTCHours() / 4)));
    addToAccum(todAccs[todIdx], m);
    const dayOfWeek = cst.getUTCDay(); // 0=周日, 6=周六
    if (dayOfWeek === 0 || dayOfWeek === 6) {
      addToAccum(weekendAcc, m);
    } else {
      addToAccum(weekdayAcc, m);
    }

    // 时长分段
    if (m.durationSec != null && Number.isFinite(m.durationSec) && m.durationSec > 0) {
      timedGames += 1;
      const mins = m.durationSec / 60;
      const durIdx = mins < 12 ? 0 : mins < 16 ? 1 : mins < 20 ? 2 : 3;
      addToAccum(durAccs[durIdx], m);
      if (mins < 16) {
        earlyGames += 1;
        if (isWin) earlyWins += 1;
      } else {
        lateGames += 1;
        if (isWin) lateWins += 1;
      }
    }

    // 蓝红方
    if (m.side === "blue") addToAccum(blueAcc, m);
    else if (m.side === "red") addToAccum(redAcc, m);

    // 组排人数（区分巅峰单排 vs 排位单排，避免辛普森悖论）
    const tn = extractTeamNum(m.rawJson);
    if (tn != null) {
      if (modeFilter === "all") {
        if (tn === 1) {
          if (m.mode === "peak") addTeam("peak_solo", "巅峰单排", 1, m);
          else if (m.mode === "ranked") addTeam("ranked_solo", "排位单排", 2, m);
          else addTeam("other_solo", "其他单排", 6, m);
        } else if (tn === 2) {
          addTeam("duo", "双排", 3, m);
        } else if (tn === 3) {
          addTeam("trio", "三排", 4, m);
        } else if (tn === 4) {
          addTeam("quad", "四排", 7, m);
        } else if (tn === 5) {
          addTeam("five", "五排", 5, m);
        }
      } else {
        if (tn === 1) addTeam("solo", "单排", 1, m);
        else if (tn === 2) addTeam("duo", "双排", 2, m);
        else if (tn === 3) addTeam("trio", "三排", 3, m);
        else if (tn === 4) addTeam("quad", "四排", 4, m);
        else if (tn === 5) addTeam("five", "五排", 5, m);
      }
    }

    // 马尔可夫转移 & 上头间隔（playedAt 为结束时间，扣除本局 durationSec 得到开局前等待间隔）
    if (i > 0 && runType) {
      if (runType === "win") {
        addToAccum(afterWinAcc, m);
      } else {
        addToAccum(afterLoseAcc, m);
        if (runLen >= 2) {
          addToAccum(after2LoseAcc, m);
        }
        const prevTs = matches[i - 1].ts;
        const currDurationSec =
          m.durationSec != null && Number.isFinite(m.durationSec) && m.durationSec > 0
            ? m.durationSec
            : 900;
        const idleSec = (ts - prevTs) / 1000 - currDurationSec;
        if (idleSec >= -60 && idleSec <= 10 * 60) {
          addToAccum(quickRematchAcc, m);
        } else if (idleSec >= 2 * 3600) {
          addToAccum(restedAcc, m);
        }
      }
    }

    // 更新连胜/连败
    const curType: "win" | "lose" = isWin ? "win" : "lose";
    if (runType === curType) {
      runLen += 1;
    } else {
      runType = curType;
      runLen = 1;
    }
    if (curType === "win" && runLen > maxWinStreak) maxWinStreak = runLen;
    if (curType === "lose" && runLen > maxLoseStreak) maxLoseStreak = runLen;
  }

  const losses = totalMatches - wins;
  const winRate = winRateOf(wins, totalMatches);
  const avgKda =
    sumDeaths === 0
      ? round2(sumKills + sumAssists)
      : round2((sumKills + sumAssists) / sumDeaths);

  // 稳定性
  scores.sort((a, b) => a - b);
  const scoreAvg = avgOrNull(totalScoreSum, totalScoreCount, 1);
  let scoreSd: number | null = null;
  let scoreIqr: number | null = null;
  if (scores.length >= 2 && scoreAvg != null) {
    const exactMean = totalScoreSum / totalScoreCount;
    const varSum = scores.reduce((acc, s) => acc + (s - exactMean) * (s - exactMean), 0);
    scoreSd = round2(Math.sqrt(varSum / (scores.length - 1)));
    scoreIqr = round2(quantile(scores, 0.75) - quantile(scores, 0.25));
  }
  const stabilityLabel: PlayerDiagnosticsResult["stability"]["label"] =
    scores.length < 5 || scoreSd == null
      ? "样本不足"
      : scoreSd < 1.6
        ? "稳健磐石"
        : scoreSd < 2.3
          ? "均衡发挥"
          : "大起大落";

  // 经济转化率
  const damagePerEconomy =
    ecoPctSum > 0 && dmgPctCount > 0 ? round2((dmgPctSum / dmgPctCount) / (ecoPctSum / convCount)) : null;
  const takenPerEconomy =
    ecoPctSum > 0 && takenPctCount > 0 ? round2((takenPctSum / takenPctCount) / (ecoPctSum / convCount)) : null;
  const avgEcoPct = avgOrNull(ecoPctSum, convCount, 1);

  const styleTag: PlayerDiagnosticsResult["conversion"]["styleTag"] =
    convCount < 5 || damagePerEconomy == null
      ? "样本不足"
      : damagePerEconomy >= 1.15
        ? "吃草挤奶"
        : (takenPerEconomy ?? 0) >= 1.25
          ? "前排承伤"
          : (avgEcoPct ?? 0) >= 23
            ? "核心吃钱"
            : "均衡贡献";

  // 上头判断
  const quickBucket = {
    ...finalizeBucket(quickRematchAcc),
    avgDeaths: avgOrNull(quickRematchAcc.deathSum, quickRematchAcc.games, 1),
  };
  const restedBucket = {
    ...finalizeBucket(restedAcc),
    avgDeaths: avgOrNull(restedAcc.deathSum, restedAcc.games, 1),
  };
  const tiltWinRateDelta =
    quickBucket.games >= 3 && restedBucket.games >= 3
      ? round1(quickBucket.winRate - restedBucket.winRate)
      : null;
  const tiltScoreDelta =
    quickBucket.games >= 3 &&
    restedBucket.games >= 3 &&
    quickBucket.avgScore != null &&
    restedBucket.avgScore != null
      ? round1(quickBucket.avgScore - restedBucket.avgScore)
      : null;

  let tiltLevel: PlayerDiagnosticsResult["streakAndTilt"]["tiltLevel"] = "样本不足";
  if (quickBucket.games >= 5) {
    if (
      (tiltWinRateDelta != null && tiltWinRateDelta <= -10) ||
      (quickBucket.winRate < 40 && tiltScoreDelta != null && tiltScoreDelta <= -0.6) ||
      (quickBucket.winRate < 38 && restedBucket.games < 3)
    ) {
      tiltLevel = "易上头";
    } else if (
      (tiltWinRateDelta != null && tiltWinRateDelta <= -4) ||
      (tiltScoreDelta != null && tiltScoreDelta <= -0.3)
    ) {
      tiltLevel = "轻度波动";
    } else {
      tiltLevel = "心态稳健";
    }
  }

  // 作息最佳 / 最差槽（仅在 games >= 5 的槽中挑选）
  const todBuckets = TOD_DEFS.map((def, idx) => {
    const acc = todAccs[idx];
    return {
      key: def.key,
      label: def.label,
      ...finalizeBucket(acc),
      avgPeakDelta: avgOrNull(acc.peakDeltaSum, acc.peakDeltaCount, 1),
    };
  });
  const qualifiedTod = todBuckets.filter((b) => b.games >= 5);
  let bestSlot: PlayerDiagnosticsResult["timeOfDay"]["bestSlot"] = null;
  let worstSlot: PlayerDiagnosticsResult["timeOfDay"]["worstSlot"] = null;
  if (qualifiedTod.length >= 2) {
    const sorted = qualifiedTod.slice().sort((a, b) => b.winRate - a.winRate || b.games - a.games);
    bestSlot = { label: sorted[0].label, winRate: sorted[0].winRate, games: sorted[0].games };
    const last = sorted[sorted.length - 1];
    worstSlot = { label: last.label, winRate: last.winRate, games: last.games };
  }

  // 时长分布 & 节奏标签
  const durBuckets = DUR_DEFS.map((def, idx) => {
    const acc = durAccs[idx];
    return {
      key: def.key,
      label: def.label,
      ...finalizeBucket(acc),
      avgDeaths: avgOrNull(acc.deathSum, acc.games, 1),
    };
  });
  const earlyWinRate = earlyGames > 0 ? winRateOf(earlyWins, earlyGames) : null;
  const lateWinRate = lateGames > 0 ? winRateOf(lateWins, lateGames) : null;
  let tempoTag: PlayerDiagnosticsResult["duration"]["tempoTag"] = "样本不足";
  if (timedGames >= 15 && earlyWinRate != null && lateWinRate != null && earlyGames >= 5 && lateGames >= 5) {
    const diff = earlyWinRate - lateWinRate;
    tempoTag = diff >= 8 ? "前期节奏型" : diff <= -8 ? "后期翻盘型" : "全期均衡";
  }

  // 蓝红方检验
  const blueStats = finalizeBucket(blueAcc);
  const redStats = finalizeBucket(redAcc);
  const sideDiff =
    blueStats.games > 0 && redStats.games > 0 ? round1(blueStats.winRate - redStats.winRate) : null;
  const sideP =
    blueStats.games >= 5 && redStats.games >= 5
      ? twoProportionPValue(blueStats.wins, blueStats.games, redStats.wins, redStats.games)
      : null;
  const sideSignificant =
    sideP != null && sideP < 0.05 && blueStats.games >= 10 && redStats.games >= 10;

  // 组排统计
  const teamSizes = Array.from(teamAccMap.entries())
    .sort((a, b) => a[1].order - b[1].order)
    .map(([key, item]) => ({
      key,
      label: item.label,
      ...finalizeBucket(item.acc),
    }));

  // 自动生成 2–5 条严谨诊断结论（受样本量门槛保护）
  const insights: DiagnosticInsight[] = [];

  if (tiltLevel === "易上头") {
    insights.push({
      tone: "warn",
      title: "检测到连败急开掉分倾向",
      detail:
        restedBucket.games >= 3 && tiltWinRateDelta != null
          ? `输局后 10 分钟内立刻重开胜率 ${quickBucket.winRate}%（${quickBucket.games} 场），比冷静 2 小时后再开低 ${Math.abs(tiltWinRateDelta)}%`
          : `输局后 10 分钟内立刻重开胜率仅 ${quickBucket.winRate}%（${quickBucket.games} 场），建议连败后短暂休息`,
    });
  } else if (tiltLevel === "心态稳健" && quickBucket.games >= 5) {
    insights.push({
      tone: "good",
      title: "逆风心态稳健",
      detail: `败后 10 分钟内重开仍保持 ${quickBucket.winRate}% 胜率（${quickBucket.games} 场），未见明显上头波动`,
    });
  }

  if (lossSvpCount > 0 && losses >= 5) {
    const svpRate = winRateOf(lossSvpCount, losses);
    if (svpRate >= 28) {
      insights.push({
        tone: "info",
        title: `输局 SVP 率高达 ${svpRate}%`,
        detail: `${losses} 场败局中拿到 ${lossSvpCount} 次败方 MVP，经常打出“尽力局”`,
      });
    }
  }

  if (bestSlot && worstSlot && bestSlot.winRate - worstSlot.winRate >= 12) {
    insights.push({
      tone: "good",
      title: `黄金时段：${bestSlot.label}`,
      detail: `胜率 ${bestSlot.winRate}%（${bestSlot.games} 场），比低谷时段 ${worstSlot.label}（${worstSlot.winRate}%）高 ${round1(bestSlot.winRate - worstSlot.winRate)}%`,
    });
  }

  if (tempoTag === "前期节奏型" && earlyWinRate != null && lateWinRate != null) {
    insights.push({
      tone: "info",
      title: "前期节奏压制型",
      detail: `16 分钟内胜率 ${earlyWinRate}%，拖入大后期后降至 ${lateWinRate}%`,
    });
  } else if (tempoTag === "后期翻盘型" && earlyWinRate != null && lateWinRate != null) {
    insights.push({
      tone: "info",
      title: "后期大心脏翻盘型",
      detail: `16 分钟后胜率 ${lateWinRate}%，高于前期 ${earlyWinRate}%，拖得越久胜率越高`,
    });
  }

  const winAvgDeaths = avgOrNull(winAcc.deathSum, winAcc.games, 1);
  const loseAvgDeaths = avgOrNull(loseAcc.deathSum, loseAcc.games, 1);
  if (
    winAcc.games >= 5 &&
    loseAcc.games >= 5 &&
    winAvgDeaths != null &&
    loseAvgDeaths != null &&
    loseAvgDeaths - winAvgDeaths >= 2.2
  ) {
    insights.push({
      tone: "warn",
      title: "死亡数是胜负分水岭",
      detail: `赢局场均死亡 ${winAvgDeaths} 次，输局升至 ${loseAvgDeaths} 次（差值 +${round1(loseAvgDeaths - winAvgDeaths)} 次）`,
    });
  }

  if (styleTag === "吃草挤奶" && damagePerEconomy != null) {
    insights.push({
      tone: "good",
      title: `经济转化效率优秀（${damagePerEconomy}x）`,
      detail: `输出占比高于经济占比 ${round1((damagePerEconomy - 1) * 100)}%，属于高效输出型打法`,
    });
  }

  if (sideSignificant && sideDiff != null) {
    const favored = sideDiff > 0 ? "蓝方" : "红方";
    insights.push({
      tone: "info",
      title: `${favored}胜率显著更高`,
      detail: `蓝方 ${blueStats.winRate}% vs 红方 ${redStats.winRate}%（p=${round2(sideP ?? 1)}），已达统计学显著`,
    });
  }

  return {
    overview: {
      totalMatches,
      wins,
      losses,
      winRate,
      winRateCi: wilsonInterval(wins, totalMatches),
      avgScore: scoreAvg,
      avgKda,
    },
    stability: {
      count: scores.length,
      avg: scoreAvg,
      median: scores.length > 0 ? round1(quantile(scores, 0.5)) : null,
      stdDev: scoreSd,
      iqr: scoreIqr,
      min: scores.length > 0 ? round1(scores[0]) : null,
      max: scores.length > 0 ? round1(scores[scores.length - 1]) : null,
      mvpRate: wins > 0 ? winRateOf(winMvpCount, wins) : null,
      svpRate: losses > 0 ? winRateOf(lossSvpCount, losses) : null,
      highScoreRate: scores.length > 0 ? winRateOf(highScoreCount, scores.length) : null,
      lowScoreWinRate: wins > 0 ? winRateOf(lowScoreWinCount, wins) : null,
      label: stabilityLabel,
    },
    conversion: {
      sampleCount: convCount,
      avgEconomyPct: avgEcoPct,
      avgDamagePct: avgOrNull(dmgPctSum, dmgPctCount, 1),
      avgTakenDamagePct: avgOrNull(takenPctSum, takenPctCount, 1),
      avgJoinPct: avgOrNull(joinPctSum, joinPctCount, 1),
      damagePerEconomy,
      takenPerEconomy,
      styleTag,
      winVsLose: {
        winGames: winAcc.games,
        loseGames: loseAcc.games,
        winAvgScore: avgOrNull(winAcc.scoreSum, winAcc.scoreCount, 1),
        loseAvgScore: avgOrNull(loseAcc.scoreSum, loseAcc.scoreCount, 1),
        winAvgDeaths,
        loseAvgDeaths,
        winJoinPct: avgOrNull(winJoinSum, winJoinCnt, 1),
        loseJoinPct: avgOrNull(loseJoinSum, loseJoinCnt, 1),
        winDamagePerEco: winEcoSum > 0 && winEcoCnt > 0 ? round2(winDmgSum / winEcoSum) : null,
        loseDamagePerEco: loseEcoSum > 0 && loseEcoCnt > 0 ? round2(loseDmgSum / loseEcoSum) : null,
      },
    },
    streakAndTilt: {
      maxWinStreak,
      maxLoseStreak,
      currentStreak: runType ? { type: runType, count: runLen } : null,
      afterWin: finalizeBucket(afterWinAcc),
      afterLose: finalizeBucket(afterLoseAcc),
      after2Lose: finalizeBucket(after2LoseAcc),
      quickRematch: quickBucket,
      rested: restedBucket,
      tiltWinRateDelta,
      tiltScoreDelta,
      tiltLevel,
    },
    timeOfDay: {
      buckets: todBuckets,
      weekday: finalizeBucket(weekdayAcc),
      weekend: finalizeBucket(weekendAcc),
      bestSlot,
      worstSlot,
    },
    duration: {
      buckets: durBuckets,
      timedGames,
      earlyWinRate,
      lateWinRate,
      tempoTag,
    },
    sides: {
      blue: blueStats,
      red: redStats,
      diffPct: sideDiff,
      pValue: sideP != null ? round2(sideP) : null,
      significant: sideSignificant,
    },
    teamSizes,
    insights: insights.slice(0, 5),
  };
}
