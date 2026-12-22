/**
 * 赛季断点（Epoch）持久化配置与全自动赛季重置检测模块。
 * - 手动标记持久化在 data/hero-power-season.json（与 camp-auth.json 同目录，不删历史 DB 数据）
 * - 自动检测基于全区截面中位比值 median(当前/上期定榜) < 0.75 且避开周一恢复期
 */

import fs from "node:fs";
import path from "node:path";
import { prisma } from "@/lib/db";
import type { PowerZone } from "@/lib/hero-power-api";
import { getWeeklyCyclePosition } from "@/lib/hero-power-forecast";
import { cached, invalidateCacheByPrefix } from "@/lib/ttl-cache";

export type SeasonHistoryItem = {
  seasonStartAt: string;
  seasonName: string | null;
  markedAt: string;
};

export type SeasonConfig = {
  seasonStartAt: string | null;
  seasonName: string | null;
  updatedAt: string | null;
  history: SeasonHistoryItem[];
};

export type EffectiveSeasonStart = {
  startAt: Date | null;
  seasonName: string | null;
  source: "manual" | "env" | null;
};

export type SeasonResetStatus = {
  active: boolean;
  source: "manual" | "env" | "auto" | null;
  seasonStartAt: string | null;
  seasonName: string | null;
  daysSinceReset: number | null;
  inRampUpPeriod: boolean;
  medianRatioVsLastSettlement: number | null;
  comparableHeroes: number;
};

const SEASON_CONFIG_PATH = path.join(process.cwd(), "data", "hero-power-season.json");
const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
const RAMP_UP_DAYS = 14;
const MAX_HISTORY_ITEMS = 12;

let cachedConfig: SeasonConfig | null = null;
let cachedConfigMtimeMs = -1;

function emptyConfig(): SeasonConfig {
  return {
    seasonStartAt: null,
    seasonName: null,
    updatedAt: null,
    history: [],
  };
}

function round1(v: number): number {
  return Number.isFinite(v) ? Math.round(v * 10) / 10 : 0;
}

function round3(v: number): number {
  return Number.isFinite(v) ? Math.round(v * 1000) / 1000 : 0;
}

function medianOf(values: ReadonlyArray<number>): number | null {
  if (values.length === 0) return null;
  const sorted = values.slice().sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[mid]
    : (sorted[mid - 1] + sorted[mid]) / 2;
}

function parseValidDate(raw: string | null | undefined): Date | null {
  if (!raw || typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const ms = Date.parse(trimmed);
  if (!Number.isFinite(ms)) return null;
  return new Date(ms);
}

export function invalidateHeroPowerSeasonCaches(): void {
  invalidateCacheByPrefix("hero-power-forecast:");
  invalidateCacheByPrefix("hero-power-zone-tide:");
  invalidateCacheByPrefix("hero-power-alpha:");
  invalidateCacheByPrefix("hero-power-season-auto:");
}

export function getSeasonConfig(): SeasonConfig {
  try {
    const stat = fs.statSync(SEASON_CONFIG_PATH);
    if (cachedConfig && stat.mtimeMs === cachedConfigMtimeMs) {
      return cachedConfig;
    }
    const raw = fs.readFileSync(SEASON_CONFIG_PATH, "utf8");
    const parsed = JSON.parse(raw) as Partial<SeasonConfig>;
    const startAt = parseValidDate(parsed.seasonStartAt);
    const config: SeasonConfig = {
      seasonStartAt: startAt ? startAt.toISOString() : null,
      seasonName:
        typeof parsed.seasonName === "string" && parsed.seasonName.trim()
          ? parsed.seasonName.trim().slice(0, 40)
          : null,
      updatedAt:
        typeof parsed.updatedAt === "string" && parseValidDate(parsed.updatedAt)
          ? parsed.updatedAt
          : null,
      history: Array.isArray(parsed.history)
        ? parsed.history
            .filter(
              (item): item is SeasonHistoryItem =>
                Boolean(item) &&
                typeof item.seasonStartAt === "string" &&
                parseValidDate(item.seasonStartAt) != null &&
                typeof item.markedAt === "string",
            )
            .slice(0, MAX_HISTORY_ITEMS)
            .map((item) => ({
              seasonStartAt: parseValidDate(item.seasonStartAt)!.toISOString(),
              seasonName:
                typeof item.seasonName === "string" && item.seasonName.trim()
                  ? item.seasonName.trim().slice(0, 40)
                  : null,
              markedAt: item.markedAt,
            }))
        : [],
    };
    cachedConfig = config;
    cachedConfigMtimeMs = stat.mtimeMs;
    return config;
  } catch {
    cachedConfig = null;
    cachedConfigMtimeMs = -1;
    return emptyConfig();
  }
}

function writeSeasonConfigAtomically(config: SeasonConfig): void {
  const dir = path.dirname(SEASON_CONFIG_PATH);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const tmpPath = `${SEASON_CONFIG_PATH}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(config, null, 2), "utf8");
  fs.renameSync(tmpPath, SEASON_CONFIG_PATH);
  cachedConfig = null;
  cachedConfigMtimeMs = -1;
  invalidateHeroPowerSeasonCaches();
}

export function getEffectiveSeasonStart(): EffectiveSeasonStart {
  const cfg = getSeasonConfig();
  const manualDate = parseValidDate(cfg.seasonStartAt);
  if (manualDate) {
    return {
      startAt: manualDate,
      seasonName: cfg.seasonName,
      source: "manual",
    };
  }
  const envDate = parseValidDate(process.env.CURRENT_SEASON_START);
  if (envDate) {
    const envName = process.env.CURRENT_SEASON_NAME?.trim() || null;
    return {
      startAt: envDate,
      seasonName: envName ? envName.slice(0, 40) : null,
      source: "env",
    };
  }
  return { startAt: null, seasonName: null, source: null };
}

export function setManualSeasonStart(params: {
  startAt: Date;
  seasonName?: string | null;
}): SeasonConfig {
  const prev = getSeasonConfig();
  const iso = params.startAt.toISOString();
  const cleanName = params.seasonName?.trim() ? params.seasonName.trim().slice(0, 40) : null;
  const nowIso = new Date().toISOString();
  const next: SeasonConfig = {
    seasonStartAt: iso,
    seasonName: cleanName,
    updatedAt: nowIso,
    history: [
      { seasonStartAt: iso, seasonName: cleanName, markedAt: nowIso },
      ...prev.history,
    ].slice(0, MAX_HISTORY_ITEMS),
  };
  writeSeasonConfigAtomically(next);
  return next;
}

export function clearManualSeasonStart(): SeasonConfig {
  const prev = getSeasonConfig();
  const nowIso = new Date().toISOString();
  const next: SeasonConfig = {
    seasonStartAt: null,
    seasonName: null,
    updatedAt: nowIso,
    history: prev.history,
  };
  writeSeasonConfigAtomically(next);
  return next;
}

/**
 * 纯函数：基于全区截面中位比值自动检测赛季重置断点（避开周一恢复期误判）。
 */
export function detectAutoSeasonReset(params: {
  livePowersByHero: Record<string, number>;
  latestSettlementPowersByHero: Record<string, number>;
  latestSettlementWeekKey: string | null;
  prevSettlementPowersByHero?: Record<string, number>;
  latestSettlementAt?: Date | null;
  now?: Date;
}): SeasonResetStatus {
  const now = params.now ?? new Date();
  const weeklyPos = getWeeklyCyclePosition(now);

  // 条件 A：已过周一 24h 恢复期，但全区实时中位仍低于上期周定榜 75%
  const liveRatios: number[] = [];
  for (const [heroId, settVal] of Object.entries(params.latestSettlementPowersByHero)) {
    const liveVal = params.livePowersByHero[heroId];
    if (
      !Number.isFinite(settVal) ||
      settVal < 3000 ||
      !Number.isFinite(liveVal) ||
      liveVal <= 0
    ) {
      continue;
    }
    liveRatios.push(liveVal / settVal);
  }
  const liveMedianRatio = medianOf(liveRatios);

  if (
    liveRatios.length >= 15 &&
    liveMedianRatio != null &&
    weeklyPos.progressHours >= 24 &&
    liveMedianRatio < 0.75
  ) {
    // 当前周期起点 = 周一 05:00 CST（即 lockAt - 7d）
    const cycleStartMs = weeklyPos.lockAt.getTime() - 7 * DAY_MS;
    const afterSettMs = params.latestSettlementAt
      ? params.latestSettlementAt.getTime() + HOUR_MS
      : cycleStartMs;
    const resetMs = Math.min(now.getTime(), Math.max(cycleStartMs, afterSettMs));
    const daysSinceReset = round1(Math.max(0, (now.getTime() - resetMs) / DAY_MS));
    return {
      active: true,
      source: "auto",
      seasonStartAt: new Date(resetMs).toISOString(),
      seasonName: null,
      daysSinceReset,
      inRampUpPeriod: daysSinceReset <= RAMP_UP_DAYS,
      medianRatioVsLastSettlement: round3(liveMedianRatio),
      comparableHeroes: liveRatios.length,
    };
  }

  // 条件 B：近 14 天内连续两期周定榜发生全区断崖式下跌（< 75%）
  if (
    params.prevSettlementPowersByHero &&
    params.latestSettlementAt &&
    now.getTime() - params.latestSettlementAt.getTime() <= RAMP_UP_DAYS * DAY_MS
  ) {
    const settRatios: number[] = [];
    for (const [heroId, prevVal] of Object.entries(params.prevSettlementPowersByHero)) {
      const currVal = params.latestSettlementPowersByHero[heroId];
      if (
        !Number.isFinite(prevVal) ||
        prevVal < 3000 ||
        !Number.isFinite(currVal) ||
        currVal <= 0
      ) {
        continue;
      }
      settRatios.push(currVal / prevVal);
    }
    const settMedianRatio = medianOf(settRatios);
    if (settRatios.length >= 15 && settMedianRatio != null && settMedianRatio < 0.75) {
      const resetMs = Math.min(
        now.getTime(),
        params.latestSettlementAt.getTime() - 7 * DAY_MS,
      );
      const daysSinceReset = round1(Math.max(0, (now.getTime() - resetMs) / DAY_MS));
      return {
        active: true,
        source: "auto",
        seasonStartAt: new Date(resetMs).toISOString(),
        seasonName: null,
        daysSinceReset,
        inRampUpPeriod: daysSinceReset <= RAMP_UP_DAYS,
        medianRatioVsLastSettlement: round3(settMedianRatio),
        comparableHeroes: settRatios.length,
      };
    }
  }

  return {
    active: false,
    source: null,
    seasonStartAt: null,
    seasonName: null,
    daysSinceReset: null,
    inRampUpPeriod: false,
    medianRatioVsLastSettlement: liveMedianRatio != null ? round3(liveMedianRatio) : null,
    comparableHeroes: liveRatios.length,
  };
}

/** 读取并缓存单区服的自动赛季重置检测结果 */
export async function getZoneAutoSeasonReset(
  zone: PowerZone,
  now = new Date(),
): Promise<SeasonResetStatus> {
  return cached(`hero-power-season-auto:${zone}`, 10 * 60_000, async () => {
    const [cacheRows, weekKeys] = await Promise.all([
      prisma.heroPowerCache.findMany({
        where: { zone },
        select: { heroId: true, minProvincePower: true },
      }),
      prisma.heroPowerWeeklySettlement.findMany({
        where: { zone },
        distinct: ["weekKey"],
        orderBy: { weekKey: "desc" },
        take: 2,
        select: { weekKey: true },
      }),
    ]);

    if (weekKeys.length === 0 || cacheRows.length === 0) {
      return {
        active: false,
        source: null,
        seasonStartAt: null,
        seasonName: null,
        daysSinceReset: null,
        inRampUpPeriod: false,
        medianRatioVsLastSettlement: null,
        comparableHeroes: 0,
      };
    }

    const latestWeekKey = weekKeys[0].weekKey;
    const prevWeekKey = weekKeys[1]?.weekKey ?? null;

    const settRows = await prisma.heroPowerWeeklySettlement.findMany({
      where: {
        zone,
        weekKey: { in: prevWeekKey ? [latestWeekKey, prevWeekKey] : [latestWeekKey] },
      },
      select: { heroId: true, weekKey: true, provincePower: true, settledAt: true },
    });

    const livePowersByHero: Record<string, number> = {};
    for (const r of cacheRows) {
      if (r.minProvincePower != null && r.minProvincePower > 0) {
        livePowersByHero[r.heroId] = r.minProvincePower;
      }
    }

    const latestPowers: Record<string, number> = {};
    const prevPowers: Record<string, number> = {};
    let latestSettledAtMs = 0;

    for (const s of settRows) {
      if (s.provincePower == null || s.provincePower <= 0) continue;
      if (s.weekKey === latestWeekKey) {
        latestPowers[s.heroId] = s.provincePower;
        const ms = s.settledAt.getTime();
        if (ms > latestSettledAtMs) latestSettledAtMs = ms;
      } else if (prevWeekKey && s.weekKey === prevWeekKey) {
        prevPowers[s.heroId] = s.provincePower;
      }
    }

    return detectAutoSeasonReset({
      livePowersByHero,
      latestSettlementPowersByHero: latestPowers,
      latestSettlementWeekKey: latestWeekKey,
      prevSettlementPowersByHero: prevWeekKey ? prevPowers : undefined,
      latestSettlementAt: latestSettledAtMs > 0 ? new Date(latestSettledAtMs) : null,
      now,
    });
  });
}

/** 综合手动/环境变量标记与自动检测，得到当前区服生效的赛季断点状态 */
export async function resolveZoneSeasonReset(
  zone: PowerZone,
  now = new Date(),
): Promise<SeasonResetStatus> {
  const effective = getEffectiveSeasonStart();
  if (effective.startAt && effective.startAt.getTime() <= now.getTime()) {
    const daysSinceReset = round1(
      Math.max(0, (now.getTime() - effective.startAt.getTime()) / DAY_MS),
    );
    return {
      active: true,
      source: effective.source,
      seasonStartAt: effective.startAt.toISOString(),
      seasonName: effective.seasonName,
      daysSinceReset,
      inRampUpPeriod: daysSinceReset <= RAMP_UP_DAYS,
      medianRatioVsLastSettlement: null,
      comparableHeroes: 0,
    };
  }
  return getZoneAutoSeasonReset(zone, now);
}
