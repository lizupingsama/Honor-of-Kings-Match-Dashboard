import { getCampAuthStatus } from "@/lib/camp/auth-store";
import { getHonorRankListCircuitStatus } from "@/lib/camp/camp-api";
import { fetchOfficialHeroList } from "@/lib/camp/hero-list";
import { prisma } from "@/lib/db";
import {
  HeroPowerApiError,
  type HeroMeta,
  POWER_ZONES_LIST,
  type PowerZone,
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

export function getHeroPowerNationalSweepIntervalHours() {
  return readInt(process.env.HERO_POWER_NATIONAL_SWEEP_INTERVAL_HOURS, 6, 1);
}

export function getHeroPowerNationalSweepBatchSize() {
  return readInt(process.env.HERO_POWER_NATIONAL_SWEEP_BATCH_SIZE, 15, 1, 60);
}

export function getHeroPowerNationalSweepCheckSeconds() {
  return readInt(process.env.HERO_POWER_NATIONAL_SWEEP_CHECK_SECONDS, 300, 60);
}

export function getHeroPowerNationalSweepDelayMs() {
  return readInt(process.env.HERO_POWER_NATIONAL_SWEEP_DELAY_MS, 800, 100, 10000);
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
};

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

export type NationalSweepSummary = {
  attempted: number;
  ok: number;
  failed: number;
  aborted: boolean;
  remainingMissing: number;
  circuitRemainingMs?: number;
  skipped?: string;
};

/**
 * 慢通道：滚动更新全英雄 × 四大区的小国标（单次 adcode=1561 请求；默认每 5 分钟 15 项、6 小时滚一轮）。
 * 遇 /game/honor/ranklist 接口熔断时自动休眠等待退避结束；无可用营地账号时自动暂停。
 */
export async function syncStaleHeroPowerNationals(
  limit?: number,
): Promise<NationalSweepSummary> {
  if (globalForSweep.__wzryHeroPowerNationalSweepRunning) {
    return {
      attempted: 0,
      ok: 0,
      failed: 0,
      aborted: false,
      remainingMissing: 0,
      skipped: "running",
    };
  }
  const circuit = getHonorRankListCircuitStatus();
  if (circuit.open) {
    return {
      attempted: 0,
      ok: 0,
      failed: 0,
      aborted: false,
      remainingMissing: 0,
      circuitRemainingMs: circuit.remainingMs,
      skipped: "ranklist_circuit_open",
    };
  }
  if (getCampAuthStatus().availableCount === 0) {
    return {
      attempted: 0,
      ok: 0,
      failed: 0,
      aborted: false,
      remainingMissing: 0,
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
        failed: 0,
        aborted: false,
        remainingMissing: 0,
        skipped: "no_heroes",
      };
    }

    const intervalMs = getHeroPowerNationalSweepIntervalHours() * 60 * 60 * 1000;
    const cutoff = Date.now() - intervalMs;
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
      },
    });
    const cacheMap = new Map<string, { fetchedAt: number; power: number | null }>();
    for (const row of cacheRows) {
      cacheMap.set(`${row.heroId}:${row.zone}`, {
        fetchedAt: row.nationalFetchedAt?.getTime() ?? 0,
        power: row.nationalPower,
      });
    }

    const missing: { hero: HeroMeta; zone: PowerZone }[] = [];
    const stale: { hero: HeroMeta; zone: PowerZone; fetchedAt: number }[] = [];

    for (const hero of heroes) {
      for (const zone of POWER_ZONES_LIST) {
        const entry = cacheMap.get(`${hero.ename}:${zone}`);
        if (!entry || entry.power == null || entry.fetchedAt === 0) {
          missing.push({ hero, zone });
        } else if (entry.fetchedAt < cutoff) {
          stale.push({ hero, zone, fetchedAt: entry.fetchedAt });
        }
      }
    }

    stale.sort((a, b) => a.fetchedAt - b.fetchedAt);
    const targets: { hero: HeroMeta; zone: PowerZone; isMissing: boolean }[] = [
      ...missing.map((item) => ({ ...item, isMissing: true })),
      ...stale.map(({ hero, zone }) => ({ hero, zone, isMissing: false })),
    ].slice(0, batchSize);

    if (targets.length === 0) {
      return { attempted: 0, ok: 0, failed: 0, aborted: false, remainingMissing: 0 };
    }

    const delayMs = getHeroPowerNationalSweepDelayMs();
    let ok = 0;
    let missingOk = 0;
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
        const res = await refreshHeroPowerNational(target.hero, target.zone, {
          attachToSnapshot: true,
        });
        if (res.nationalPower != null) {
          ok += 1;
          if (target.isMissing) missingOk += 1;
        } else {
          failed += 1;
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

    const postCircuit = getHonorRankListCircuitStatus();
    return {
      attempted: ok + failed,
      ok,
      failed,
      aborted,
      remainingMissing: Math.max(0, missing.length - missingOk),
      ...(postCircuit.open ? { circuitRemainingMs: postCircuit.remainingMs } : {}),
    };
  } finally {
    globalForSweep.__wzryHeroPowerNationalSweepRunning = false;
  }
}
