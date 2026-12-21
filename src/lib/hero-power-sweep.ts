import { getCampAuthStatus } from "@/lib/camp/auth-store";
import { getHonorRankListCircuitStatus } from "@/lib/camp/camp-api";
import { fetchOfficialHeroList } from "@/lib/camp/hero-list";
import { prisma } from "@/lib/db";
import {
  findAnomalousProvinces,
  findStagnantMinProvince,
  getStagnantWindowHours,
  isStagnantDaytimeWindow,
  type StagnantDetectionMode,
} from "@/lib/hero-power-anomaly";
import {
  calibrateHeroPowerRegion,
  getCurrentWeekResetBoundaryUtc,
  HeroPowerApiError,
  type HeroMeta,
  parseCachedRegions,
  POWER_ZONES_LIST,
  type PowerZone,
  refreshHeroPowerGrandNational,
  refreshHeroPowerNational,
  refreshHeroPowerRegions,
} from "@/lib/hero-power-api";

function readInt(value: string | undefined, fallback: number, min: number, max = Number.MAX_SAFE_INTEGER) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

export function getHeroPowerRegionSweepIntervalMinutes() {
  return readInt(process.env.HERO_POWER_REGION_SWEEP_INTERVAL_MINUTES, 60, 15);
}

export function getHeroPowerRegionSweepConcurrency() {
  return readInt(process.env.HERO_POWER_REGION_SWEEP_CONCURRENCY, 2, 1, 4);
}

export function getHeroPowerRegionSweepDelayMs() {
  return readInt(process.env.HERO_POWER_REGION_SWEEP_DELAY_MS, 200, 50, 5000);
}

const CST_OFFSET_MS = 8 * 60 * 60 * 1000;

/**
 * 判断当前是否处于大国标月末加密窗口：
 * 东八区每月最后 2 天（如 30–31 日 / 29–30 日 / 27–28 日），以及次月 1 日 00:00–04:59（定榜锁榜前）。
 */
export function isGrandNationalMonthEndWindow(now = new Date()): boolean {
  const cst = new Date(now.getTime() + CST_OFFSET_MS);
  const year = cst.getUTCFullYear();
  const month = cst.getUTCMonth();
  const day = cst.getUTCDate();
  const hour = cst.getUTCHours();
  const lastDayOfMonth = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return day >= lastDayOfMonth - 1 || (day === 1 && hour < 5);
}

export function getHeroPowerNationalSweepIntervalHours() {
  return readInt(process.env.HERO_POWER_NATIONAL_SWEEP_INTERVAL_HOURS, 6, 1);
}

export function getHeroPowerGrandNationalSweepBaseIntervalHours() {
  return readInt(process.env.HERO_POWER_GRAND_NATIONAL_SWEEP_INTERVAL_HOURS, 24, 1);
}

export function getHeroPowerGrandNationalMonthEndIntervalHours() {
  return readInt(process.env.HERO_POWER_GRAND_NATIONAL_MONTH_END_INTERVAL_HOURS, 6, 1);
}

export function getHeroPowerGrandNationalSweepIntervalHours(now = new Date()) {
  const base = getHeroPowerGrandNationalSweepBaseIntervalHours();
  const monthEnd = getHeroPowerGrandNationalMonthEndIntervalHours();
  return isGrandNationalMonthEndWindow(now) ? Math.min(base, monthEnd) : base;
}

export function getHeroPowerNationalSweepBatchSize() {
  return readInt(process.env.HERO_POWER_NATIONAL_SWEEP_BATCH_SIZE, 16, 1, 60);
}

export function getHeroPowerNationalSweepCheckSeconds() {
  return readInt(process.env.HERO_POWER_NATIONAL_SWEEP_CHECK_SECONDS, 300, 60);
}

export function getHeroPowerNationalSweepDelayMs() {
  return readInt(process.env.HERO_POWER_NATIONAL_SWEEP_DELAY_MS, 800, 100, 10000);
}

export function getHeroPowerCalibrateMinPerTick() {
  return readInt(process.env.HERO_POWER_CALIBRATE_MIN_PER_TICK, 4, 1, 30);
}

export function getHeroPowerCalibrateIdleMaxPerTick() {
  return readInt(process.env.HERO_POWER_CALIBRATE_IDLE_MAX_PER_TICK, 20, 4, 30);
}

/** 按慢通道本轮已发出的国标请求数，动态计算顺带校验的异常/停滞省标配额 */
export function computeAutoCalibrateBatchLimit(
  nationalAttempted: number,
  opts?: { minPerTick?: number; maxTotalPerTick?: number },
): number {
  const minCal = opts?.minPerTick ?? getHeroPowerCalibrateMinPerTick();
  const maxTotal = opts?.maxTotalPerTick ?? getHeroPowerCalibrateIdleMaxPerTick();
  const spare = Math.max(0, maxTotal - Math.max(0, Math.round(nationalAttempted)));
  return Math.max(minCal, Math.min(30, spare));
}

export function getHeroPowerSnapshotRetentionDays() {
  return readInt(process.env.HERO_POWER_SNAPSHOT_RETENTION_DAYS, 30, 1, 90);
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function pruneOldHeroPowerRegionSnapshots() {
  const days = getHeroPowerSnapshotRetentionDays();
  const cutoff = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
  const res = await prisma.heroPowerRegionSnapshot.deleteMany({
    where: { recordedAt: { lt: cutoff } },
  });
  return res.count;
}

const globalForSweep = globalThis as unknown as {
  __wzryHeroPowerRegionSweepRunning?: boolean;
  __wzryHeroPowerNationalSweepRunning?: boolean;
  __wzryHeroPowerCalibrateRunning?: boolean;
};

export type ProvinceCalibrationSummary = {
  attempted: number;
  ok: number;
  failed: number;
  aborted: boolean;
  remainingAnomalous: number;
  circuitRemainingMs?: number;
  skipped?: string;
};

export type AnomalousProvinceStats = {
  totalAnomalous: number;
  ratioAnomalous: number;
  stagnantMinProvinces: number;
  stagnantWindowHours: number;
  stagnantMode: StagnantDetectionMode;
  affectedHeroZones: number;
  byZone: Record<PowerZone, number>;
  ranklistCircuit: ReturnType<typeof getHonorRankListCircuitStatus>;
};

const CALIBRATE_SKIP_VERIFIED_MS = 6 * 60 * 60 * 1000;

type CalibrateTask = {
  heroId: string;
  zone: PowerZone;
  adcode: string;
  rank: number;
  spanMs?: number;
};

async function collectProvinceCalibrationTargets(opts?: {
  zone?: PowerZone;
  now?: Date;
}) {
  const now = opts?.now ?? new Date();
  const nowMs = now.getTime();
  const weekResetMs = getCurrentWeekResetBoundaryUtc(now).getTime();
  const since = new Date(Math.max(weekResetMs, nowMs - 24 * 60 * 60 * 1000));
  const stagnantWindowHours = getStagnantWindowHours(now);
  const stagnantMode: StagnantDetectionMode = isStagnantDaytimeWindow(now)
    ? "consecutive"
    : "hours";

  const [rows, snaps] = await Promise.all([
    prisma.heroPowerCache.findMany({
      where: {
        minProvincePower: { gt: 0 },
        ...(opts?.zone ? { zone: opts.zone } : {}),
      },
      select: {
        heroId: true,
        zone: true,
        minProvincePower: true,
        regionsJson: true,
        regionsFetchedAt: true,
      },
    }),
    prisma.heroPowerRegionSnapshot.findMany({
      where: {
        recordedAt: { gte: since },
        ...(opts?.zone ? { zone: opts.zone } : {}),
      },
      orderBy: { recordedAt: "desc" },
      select: {
        heroId: true,
        zone: true,
        recordedAt: true,
        provincePowersJson: true,
      },
    }),
  ]);

  const snapMap = new Map<
    string,
    Array<{ recordedAt: Date; provincePowersJson: string }>
  >();
  for (const snap of snaps) {
    const key = `${snap.heroId}:${snap.zone}`;
    let arr = snapMap.get(key);
    if (!arr) {
      arr = [];
      snapMap.set(key, arr);
    }
    arr.push({
      recordedAt: snap.recordedAt,
      provincePowersJson: snap.provincePowersJson,
    });
  }

  const firstAnomalyTasks: CalibrateTask[] = [];
  const stagnantTasks: CalibrateTask[] = [];
  const restAnomalyTasks: CalibrateTask[] = [];
  const byZone: Record<PowerZone, number> = { aqq: 0, awx: 0, iqq: 0, iwx: 0 };
  let ratioAnomalous = 0;
  let stagnantMinProvinces = 0;
  let totalAnomalous = 0;
  let affectedHeroZones = 0;

  for (const row of rows) {
    if (!(POWER_ZONES_LIST as readonly string[]).includes(row.zone)) continue;
    const zone = row.zone as PowerZone;
    const list = parseCachedRegions(row.regionsJson);
    const anomalies = findAnomalousProvinces(list, {
      skipVerifiedWithinMs: CALIBRATE_SKIP_VERIFIED_MS,
      nowMs,
    });
    const anomalyAdcodes = new Set<string>();
    let heroZoneCount = 0;

    anomalies.forEach((item, idx) => {
      if (!item.adcode) return;
      anomalyAdcodes.add(item.adcode);
      const task: CalibrateTask = {
        heroId: row.heroId,
        zone,
        adcode: item.adcode,
        rank: item.rank,
      };
      if (idx === 0) firstAnomalyTasks.push(task);
      else restAnomalyTasks.push(task);
      ratioAnomalous += 1;
      heroZoneCount += 1;
    });

    const stagnant = findStagnantMinProvince(
      list,
      snapMap.get(`${row.heroId}:${zone}`) ?? [],
      {
        regionsFetchedAt: row.regionsFetchedAt,
        weekResetMs,
        now,
      },
    );
    if (stagnant?.item.adcode && !anomalyAdcodes.has(stagnant.item.adcode)) {
      stagnantTasks.push({
        heroId: row.heroId,
        zone,
        adcode: stagnant.item.adcode,
        rank: stagnant.item.rank,
        spanMs: stagnant.spanMs,
      });
      stagnantMinProvinces += 1;
      heroZoneCount += 1;
    }

    if (heroZoneCount > 0) {
      totalAnomalous += heroZoneCount;
      affectedHeroZones += 1;
      byZone[zone] += heroZoneCount;
    }
  }

  firstAnomalyTasks.sort((a, b) => a.rank - b.rank);
  stagnantTasks.sort((a, b) => (b.spanMs ?? 0) - (a.spanMs ?? 0) || a.rank - b.rank);
  restAnomalyTasks.sort((a, b) => a.rank - b.rank);

  return {
    allTasks: [...firstAnomalyTasks, ...stagnantTasks, ...restAnomalyTasks],
    totalAnomalous,
    ratioAnomalous,
    stagnantMinProvinces,
    stagnantWindowHours,
    stagnantMode,
    affectedHeroZones,
    byZone,
  };
}

/**
 * 统计当前缓存中待校验的异常低值省标与停滞最低省标数量（仅读本地 DB，不产生营地请求）。
 */
export async function getAnomalousHeroPowerProvinceStats(
  zone?: PowerZone,
): Promise<AnomalousProvinceStats> {
  const collected = await collectProvinceCalibrationTargets({ zone });
  return {
    totalAnomalous: collected.totalAnomalous,
    ratioAnomalous: collected.ratioAnomalous,
    stagnantMinProvinces: collected.stagnantMinProvinces,
    stagnantWindowHours: collected.stagnantWindowHours,
    stagnantMode: collected.stagnantMode,
    affectedHeroZones: collected.affectedHeroZones,
    byZone: collected.byZone,
    ranklistCircuit: getHonorRankListCircuitStatus(),
  };
}

/**
 * 定向校验异常低值省标（受 ranklist 熔断保护；优先修复每个英雄-区服的最低异常省标）。
 */
export async function calibrateAnomalousHeroPowerProvinces(
  limit = 4,
  opts?: { zone?: PowerZone },
): Promise<ProvinceCalibrationSummary> {
  if (globalForSweep.__wzryHeroPowerCalibrateRunning) {
    return {
      attempted: 0,
      ok: 0,
      failed: 0,
      aborted: false,
      remainingAnomalous: 0,
      skipped: "running",
    };
  }
  const initialCircuit = getHonorRankListCircuitStatus();
  if (initialCircuit.open) {
    return {
      attempted: 0,
      ok: 0,
      failed: 0,
      aborted: false,
      remainingAnomalous: 0,
      circuitRemainingMs: initialCircuit.remainingMs,
      skipped: "ranklist_circuit_open",
    };
  }
  if (getCampAuthStatus().availableCount === 0) {
    return {
      attempted: 0,
      ok: 0,
      failed: 0,
      aborted: false,
      remainingAnomalous: 0,
      skipped: "no_accounts",
    };
  }

  globalForSweep.__wzryHeroPowerCalibrateRunning = true;
  try {
    const safeLimit = Math.max(1, Math.min(30, Math.round(limit)));
    const { allTasks } = await collectProvinceCalibrationTargets({ zone: opts?.zone });
    const targets = allTasks.slice(0, safeLimit);

    if (targets.length === 0) {
      return { attempted: 0, ok: 0, failed: 0, aborted: false, remainingAnomalous: 0 };
    }

    const delayMs = getHeroPowerNationalSweepDelayMs();
    let ok = 0;
    let failed = 0;
    let aborted = false;

    for (let i = 0; i < targets.length; i++) {
      if (getCampAuthStatus().availableCount === 0 || getHonorRankListCircuitStatus().open) {
        aborted = true;
        break;
      }
      if (i > 0 && delayMs > 0) await sleep(delayMs);

      const target = targets[i];
      try {
        await calibrateHeroPowerRegion({
          heroId: target.heroId,
          zone: target.zone,
          adcode: target.adcode,
          force: true,
        });
        ok += 1;
      } catch (err) {
        failed += 1;
        if (
          err instanceof HeroPowerApiError &&
          (err.code === "config" || err.code === "rate_limit")
        ) {
          aborted = true;
          break;
        }
      }
    }

    const postCircuit = getHonorRankListCircuitStatus();
    return {
      attempted: ok + failed,
      ok,
      failed,
      aborted,
      remainingAnomalous: Math.max(0, allTasks.length - ok),
      ...(postCircuit.open ? { circuitRemainingMs: postCircuit.remainingMs } : {}),
    };
  } finally {
    globalForSweep.__wzryHeroPowerCalibrateRunning = false;
  }
}

export type RegionSweepSummary = {
  attempted: number;
  ok: number;
  failed: number;
  aborted: boolean;
  pruned: number;
  skipped?: string;
};

/**
 * 快通道：为全英雄 × 四大区刷新省/市标缓存，并写入小时级快照（保留最近 30 天）。
 * 每次仅需 1 次 districts 请求/项，560 项约 1–2 分钟。
 */
export async function syncAllHeroPowerRegions(options?: {
  limit?: number;
}): Promise<RegionSweepSummary> {
  if (globalForSweep.__wzryHeroPowerRegionSweepRunning) {
    return { attempted: 0, ok: 0, failed: 0, aborted: false, pruned: 0, skipped: "running" };
  }
  if (getCampAuthStatus().availableCount === 0) {
    return { attempted: 0, ok: 0, failed: 0, aborted: false, pruned: 0, skipped: "no_accounts" };
  }

  globalForSweep.__wzryHeroPowerRegionSweepRunning = true;
  try {
    const heroes = await fetchOfficialHeroList();
    if (heroes.length === 0) {
      return { attempted: 0, ok: 0, failed: 0, aborted: false, pruned: 0, skipped: "no_heroes" };
    }

    const intervalMinutes = getHeroPowerRegionSweepIntervalMinutes();
    const freshThresholdMs = Math.max(intervalMinutes - 10, 15) * 60 * 1000;
    const cutoff = Date.now() - freshThresholdMs;

    const [cacheRows, snapGroups] = await Promise.all([
      prisma.heroPowerCache.findMany({
        select: { heroId: true, zone: true, regionsFetchedAt: true },
      }),
      prisma.heroPowerRegionSnapshot.groupBy({
        by: ["heroId", "zone"],
        _max: { recordedAt: true },
      }),
    ]);

    const cacheMap = new Map<string, number>();
    for (const row of cacheRows) {
      cacheMap.set(`${row.heroId}:${row.zone}`, row.regionsFetchedAt.getTime());
    }
    const snapMap = new Map<string, number>();
    for (const g of snapGroups) {
      if (g._max.recordedAt) {
        snapMap.set(`${g.heroId}:${g.zone}`, g._max.recordedAt.getTime());
      }
    }

    const queue: { hero: HeroMeta; zone: PowerZone }[] = [];
    // 按区服交错排列，避免单次截断时只填满一个区
    for (const hero of heroes) {
      for (const zone of POWER_ZONES_LIST) {
        const key = `${hero.ename}:${zone}`;
        const cachedAt = cacheMap.get(key) ?? 0;
        const lastSnapAt = snapMap.get(key) ?? 0;
        if (cachedAt < cutoff || lastSnapAt < cutoff) {
          queue.push({ hero, zone });
        }
      }
    }

    const limit =
      options?.limit && Number.isFinite(options.limit) && options.limit > 0
        ? Math.floor(options.limit)
        : queue.length;
    const targets = queue.slice(0, limit);
    if (targets.length === 0) {
      const pruned = options?.limit ? 0 : await pruneOldHeroPowerRegionSnapshots();
      return { attempted: 0, ok: 0, failed: 0, aborted: false, pruned };
    }

    const concurrency = getHeroPowerRegionSweepConcurrency();
    const delayMs = getHeroPowerRegionSweepDelayMs();

    let cursor = 0;
    let ok = 0;
    let failed = 0;
    let aborted = false;

    const worker = async () => {
      while (!aborted) {
        const idx = cursor;
        cursor += 1;
        if (idx >= targets.length) return;
        if (idx >= concurrency && delayMs > 0) {
          await sleep(delayMs);
        }
        if (aborted) return;

        const target = targets[idx];
        try {
          await refreshHeroPowerRegions(target.hero, target.zone, { recordSnapshot: true });
          ok += 1;
        } catch (err) {
          failed += 1;
          if (
            err instanceof HeroPowerApiError &&
            (err.code === "config" || err.code === "rate_limit")
          ) {
            aborted = true;
            return;
          }
        }
      }
    };

    await Promise.all(
      Array.from({ length: Math.min(concurrency, targets.length) }, () => worker()),
    );

    const pruned = options?.limit ? 0 : await pruneOldHeroPowerRegionSnapshots();
    return { attempted: ok + failed, ok, failed, aborted, pruned };
  } finally {
    globalForSweep.__wzryHeroPowerRegionSweepRunning = false;
  }
}

export type NationalSweepKind = "all" | "national" | "grand_national";

export type NationalSweepSummary = {
  attempted: number;
  ok: number;
  nationalOk: number;
  grandNationalOk: number;
  calibratedProvinces: number;
  failed: number;
  aborted: boolean;
  remainingMissing: number;
  remainingMissingNational: number;
  remainingMissingGrandNational: number;
  grandNationalIntervalHours: number;
  circuitRemainingMs?: number;
  skipped?: string;
};

/**
 * 慢通道：滚动更新全英雄 × 四大区的小国标（adcode=1561，默认 6h）与大国标（adcode=156，平时 24h / 月末最后 2 天 6h）。
 * 缺失项交错排队，逾期项按逾期时长降序调度，避免两类周期互相饿死；遇 /game/honor/ranklist 接口熔断时自动休眠等待退避结束。
 */
export async function syncStaleHeroPowerNationals(
  limit?: number,
  kind: NationalSweepKind = "all",
): Promise<NationalSweepSummary> {
  const now = new Date();
  const nowMs = now.getTime();
  const grandNationalIntervalHours = getHeroPowerGrandNationalSweepIntervalHours(now);

  if (globalForSweep.__wzryHeroPowerNationalSweepRunning) {
    return {
      attempted: 0,
      ok: 0,
      nationalOk: 0,
      grandNationalOk: 0,
      calibratedProvinces: 0,
      failed: 0,
      aborted: false,
      remainingMissing: 0,
      remainingMissingNational: 0,
      remainingMissingGrandNational: 0,
      grandNationalIntervalHours,
      skipped: "running",
    };
  }
  const circuit = getHonorRankListCircuitStatus();
  if (circuit.open) {
    return {
      attempted: 0,
      ok: 0,
      nationalOk: 0,
      grandNationalOk: 0,
      calibratedProvinces: 0,
      failed: 0,
      aborted: false,
      remainingMissing: 0,
      remainingMissingNational: 0,
      remainingMissingGrandNational: 0,
      grandNationalIntervalHours,
      circuitRemainingMs: circuit.remainingMs,
      skipped: "ranklist_circuit_open",
    };
  }
  if (getCampAuthStatus().availableCount === 0) {
    return {
      attempted: 0,
      ok: 0,
      nationalOk: 0,
      grandNationalOk: 0,
      calibratedProvinces: 0,
      failed: 0,
      aborted: false,
      remainingMissing: 0,
      remainingMissingNational: 0,
      remainingMissingGrandNational: 0,
      grandNationalIntervalHours,
      skipped: "no_accounts",
    };
  }

  globalForSweep.__wzryHeroPowerNationalSweepRunning = true;
  try {
    const heroes = await fetchOfficialHeroList();
    if (heroes.length === 0) {
      return {
        attempted: 0,
        ok: 0,
        nationalOk: 0,
        grandNationalOk: 0,
        calibratedProvinces: 0,
        failed: 0,
        aborted: false,
        remainingMissing: 0,
        remainingMissingNational: 0,
        remainingMissingGrandNational: 0,
        grandNationalIntervalHours,
        skipped: "no_heroes",
      };
    }

    const includeNational = kind === "all" || kind === "national";
    const includeGrandNational = kind === "all" || kind === "grand_national";

    const nationalCutoff = nowMs - getHeroPowerNationalSweepIntervalHours() * 60 * 60 * 1000;
    const grandNationalCutoff = nowMs - grandNationalIntervalHours * 60 * 60 * 1000;
    const batchSize =
      limit && Number.isFinite(limit) && limit > 0
        ? Math.min(100, Math.floor(limit))
        : getHeroPowerNationalSweepBatchSize();

    const cacheRows = await prisma.heroPowerCache.findMany({
      select: {
        heroId: true,
        zone: true,
        nationalFetchedAt: true,
        nationalPower: true,
        grandNationalFetchedAt: true,
        grandNationalPower: true,
      },
    });
    const cacheMap = new Map<
      string,
      {
        natFetchedAt: number;
        natPower: number | null;
        grandFetchedAt: number;
        grandPower: number | null;
      }
    >();
    for (const row of cacheRows) {
      cacheMap.set(`${row.heroId}:${row.zone}`, {
        natFetchedAt: row.nationalFetchedAt?.getTime() ?? 0,
        natPower: row.nationalPower,
        grandFetchedAt: row.grandNationalFetchedAt?.getTime() ?? 0,
        grandPower: row.grandNationalPower,
      });
    }

    type SweepTask = {
      hero: HeroMeta;
      zone: PowerZone;
      taskKind: "national" | "grand_national";
      isMissing: boolean;
      fetchedAt: number;
      overdueMs: number;
    };

    const missingNational: SweepTask[] = [];
    const missingGrand: SweepTask[] = [];
    const stale: SweepTask[] = [];

    for (const hero of heroes) {
      for (const zone of POWER_ZONES_LIST) {
        const entry = cacheMap.get(`${hero.ename}:${zone}`);
        if (includeGrandNational) {
          if (!entry || entry.grandPower == null || entry.grandFetchedAt === 0) {
            missingGrand.push({
              hero,
              zone,
              taskKind: "grand_national",
              isMissing: true,
              fetchedAt: 0,
              overdueMs: 0,
            });
          } else if (entry.grandFetchedAt < grandNationalCutoff) {
            stale.push({
              hero,
              zone,
              taskKind: "grand_national",
              isMissing: false,
              fetchedAt: entry.grandFetchedAt,
              overdueMs: grandNationalCutoff - entry.grandFetchedAt,
            });
          }
        }
        if (includeNational) {
          if (!entry || entry.natPower == null || entry.natFetchedAt === 0) {
            missingNational.push({
              hero,
              zone,
              taskKind: "national",
              isMissing: true,
              fetchedAt: 0,
              overdueMs: 0,
            });
          } else if (entry.natFetchedAt < nationalCutoff) {
            stale.push({
              hero,
              zone,
              taskKind: "national",
              isMissing: false,
              fetchedAt: entry.natFetchedAt,
              overdueMs: nationalCutoff - entry.natFetchedAt,
            });
          }
        }
      }
    }

    // 交错排入缺失的大国标与小国标，防止某一类长期饿死
    const interleavedMissing: SweepTask[] = [];
    const maxMissingLen = Math.max(missingGrand.length, missingNational.length);
    for (let i = 0; i < maxMissingLen; i++) {
      if (i < missingGrand.length) interleavedMissing.push(missingGrand[i]);
      if (i < missingNational.length) interleavedMissing.push(missingNational[i]);
    }

    // 按逾期时长降序调度，避免不同刷新周期的任务互相饿死
    stale.sort((a, b) => b.overdueMs - a.overdueMs || a.fetchedAt - b.fetchedAt);
    const targets = [...interleavedMissing, ...stale].slice(0, batchSize);

    if (targets.length === 0) {
      let calibratedProvinces = 0;
      if (kind === "all" && !getHonorRankListCircuitStatus().open) {
        const calRes = await calibrateAnomalousHeroPowerProvinces(
          computeAutoCalibrateBatchLimit(0),
        );
        calibratedProvinces = calRes.ok;
      }
      const postCircuit = getHonorRankListCircuitStatus();
      return {
        attempted: 0,
        ok: 0,
        nationalOk: 0,
        grandNationalOk: 0,
        calibratedProvinces,
        failed: 0,
        aborted: false,
        remainingMissing: 0,
        remainingMissingNational: 0,
        remainingMissingGrandNational: 0,
        grandNationalIntervalHours,
        ...(postCircuit.open ? { circuitRemainingMs: postCircuit.remainingMs } : {}),
      };
    }

    const delayMs = getHeroPowerNationalSweepDelayMs();
    let ok = 0;
    let nationalOk = 0;
    let grandNationalOk = 0;
    let missingNationalOk = 0;
    let missingGrandOk = 0;
    let failed = 0;
    let aborted = false;

    for (let i = 0; i < targets.length; i++) {
      if (getCampAuthStatus().availableCount === 0) {
        aborted = true;
        break;
      }
      if (i > 0 && delayMs > 0) await sleep(delayMs);

      const target = targets[i];
      try {
        if (target.taskKind === "grand_national") {
          const res = await refreshHeroPowerGrandNational(target.hero, target.zone, {
            attachToSnapshot: true,
          });
          if (res.grandNationalPower != null) {
            ok += 1;
            grandNationalOk += 1;
            if (target.isMissing) missingGrandOk += 1;
          } else {
            failed += 1;
          }
        } else {
          const res = await refreshHeroPowerNational(target.hero, target.zone, {
            attachToSnapshot: true,
          });
          if (res.nationalPower != null) {
            ok += 1;
            nationalOk += 1;
            if (target.isMissing) missingNationalOk += 1;
          } else {
            failed += 1;
          }
        }
      } catch (err) {
        failed += 1;
        if (
          err instanceof HeroPowerApiError &&
          (err.code === "config" || err.code === "rate_limit")
        ) {
          aborted = true;
          break;
        }
      }
    }

    let calibratedProvinces = 0;
    let postCircuit = getHonorRankListCircuitStatus();
    if (kind === "all" && !aborted && !postCircuit.open) {
      const calRes = await calibrateAnomalousHeroPowerProvinces(
        computeAutoCalibrateBatchLimit(ok + failed),
      );
      calibratedProvinces = calRes.ok;
      postCircuit = getHonorRankListCircuitStatus();
    }
    const remainingMissingNational = Math.max(0, missingNational.length - missingNationalOk);
    const remainingMissingGrandNational = Math.max(0, missingGrand.length - missingGrandOk);
    return {
      attempted: ok + failed,
      ok,
      nationalOk,
      grandNationalOk,
      calibratedProvinces,
      failed,
      aborted,
      remainingMissing: remainingMissingNational + remainingMissingGrandNational,
      remainingMissingNational,
      remainingMissingGrandNational,
      grandNationalIntervalHours,
      ...(postCircuit.open ? { circuitRemainingMs: postCircuit.remainingMs } : {}),
    };
  } finally {
    globalForSweep.__wzryHeroPowerNationalSweepRunning = false;
  }
}
