import { z } from "zod";
import { handleRouteError, jsonOk } from "@/lib/api";
import { fetchOfficialHeroList } from "@/lib/camp/hero-list";
import { prisma } from "@/lib/db";
import { POWER_ZONES_LIST, type PowerZone } from "@/lib/hero-power-api";
import {
  type AlphaPeriodSnapshot,
  computeMetaAlphaInsights,
  computeProvinceMatrixInsights,
  type LiveHeroPowerMeta,
} from "@/lib/hero-power-insights";
import { resolveZoneSeasonReset } from "@/lib/hero-power-season";
import {
  formatMonthSettlementDate,
  formatWeekSettlementDate,
  getHeroPowerSeasonMaxMonths,
  getHeroPowerSeasonMaxWeeks,
  getMonthlyLockBoundaryUtc,
  getWeeklyLockBoundaryUtc,
} from "@/lib/hero-power-settlement";
import { cached } from "@/lib/ttl-cache";

const schema = z.object({
  zone: z.enum(POWER_ZONES_LIST).default("aqq"),
  level: z.enum(["grand_national", "national", "province", "city"]).default("province"),
  window: z.enum(["1w", "2w", "4w"]).default("1w"),
});

async function getZoneProvinceMatrix(zone: PowerZone) {
  return cached(`hero-power-province-matrix:${zone}`, 5 * 60_000, async () => {
    const [heroes, cacheRows] = await Promise.all([
      fetchOfficialHeroList(),
      prisma.heroPowerCache.findMany({
        where: { zone },
        select: {
          heroId: true,
          regionsJson: true,
        },
      }),
    ]);

    return computeProvinceMatrixInsights({
      heroes,
      cacheRows,
    });
  });
}

/** GET: 全英雄去通胀版本黑马榜（Alpha 增速）+ 34 省战区卷度/捡漏矩阵 */
export async function GET(req: Request) {
  try {
    const { searchParams } = new URL(req.url);
    const parsed = schema.parse({
      zone: searchParams.get("zone") || "aqq",
      level: searchParams.get("level") || "province",
      window: searchParams.get("window") || "1w",
    });

    const alphaCacheKey = `hero-power-alpha:${parsed.zone}:${parsed.level}:${parsed.window}`;
    const [alphaBundle, provinceMatrix] = await Promise.all([
      cached(alphaCacheKey, 3 * 60_000, async () => {
        const [heroes, cacheRows] = await Promise.all([
          fetchOfficialHeroList(),
          prisma.heroPowerCache.findMany({
            where: { zone: parsed.zone },
            select: {
              heroId: true,
              grandNationalPower: true,
              nationalPower: true,
              minProvincePower: true,
              minCityPower: true,
            },
          }),
        ]);

        const liveCacheMetaByHero: Record<string, LiveHeroPowerMeta> = {};
        const livePowers: Record<string, number> = {};
        for (const r of cacheRows) {
          liveCacheMetaByHero[r.heroId] = {
            grandNationalPower: r.grandNationalPower,
            nationalPower: r.nationalPower,
          };
          const val =
            parsed.level === "grand_national"
              ? r.grandNationalPower
              : parsed.level === "national"
                ? r.nationalPower
                : parsed.level === "city"
                  ? r.minCityPower
                  : r.minProvincePower;
          if (val != null && Number.isFinite(val) && val > 0) {
            livePowers[r.heroId] = val;
          }
        }

        const periodSnapshots: AlphaPeriodSnapshot[] = [];
        if (parsed.level === "grand_national") {
          const monthly = await prisma.heroPowerMonthlySettlement.findMany({
            where: { zone: parsed.zone },
            orderBy: { monthKey: "desc" },
            select: { monthKey: true, heroId: true, grandNationalPower: true },
          });
          const byMonth = new Map<string, Record<string, number>>();
          for (const row of monthly) {
            if (!row.grandNationalPower || row.grandNationalPower <= 0) continue;
            let map = byMonth.get(row.monthKey);
            if (!map) {
              map = {};
              byMonth.set(row.monthKey, map);
            }
            map[row.heroId] = row.grandNationalPower;
          }
          const monthKeys = Array.from(byMonth.keys())
            .sort((a, b) => b.localeCompare(a))
            .slice(0, getHeroPowerSeasonMaxMonths());
          for (const key of monthKeys) {
            periodSnapshots.push({
              periodKey: key,
              label: `${formatMonthSettlementDate(key)} 定榜`,
              isLive: false,
              powersByHero: byMonth.get(key)!,
            });
          }
        } else {
          const weekly = await prisma.heroPowerWeeklySettlement.findMany({
            where: { zone: parsed.zone },
            orderBy: { weekKey: "desc" },
            select: {
              weekKey: true,
              heroId: true,
              nationalPower: true,
              provincePower: true,
              cityPower: true,
            },
          });
          const byWeek = new Map<string, Record<string, number>>();
          for (const row of weekly) {
            const val =
              parsed.level === "national"
                ? row.nationalPower
                : parsed.level === "city"
                  ? row.cityPower
                  : row.provincePower;
            if (val == null || !Number.isFinite(val) || val <= 0) continue;
            let map = byWeek.get(row.weekKey);
            if (!map) {
              map = {};
              byWeek.set(row.weekKey, map);
            }
            map[row.heroId] = val;
          }
          const weekKeys = Array.from(byWeek.keys())
            .sort((a, b) => b.localeCompare(a))
            .slice(0, getHeroPowerSeasonMaxWeeks());
          for (const key of weekKeys) {
            periodSnapshots.push({
              periodKey: key,
              label: `${formatWeekSettlementDate(key)} 定榜`,
              isLive: false,
              powersByHero: byWeek.get(key)!,
            });
          }
        }

        const settledPeriodsCount = periodSnapshots.length;
        if (Object.keys(livePowers).length > 0) {
          periodSnapshots.push({
            periodKey: "live",
            label: "当前实时",
            isLive: true,
            powersByHero: livePowers,
          });
        }

        const alpha = computeMetaAlphaInsights({
          heroes,
          periodSnapshots,
          liveCacheMetaByHero,
          requestedWindow: parsed.window,
        });

        let crossSeason = false;
        let seasonNotice: string | null = null;
        if (alpha.available) {
          const seasonStatus = await resolveZoneSeasonReset(parsed.zone, new Date());
          if (alpha.marketMedianGrowthPct <= -20) {
            crossSeason = true;
            seasonNotice =
              "当前对比周期横跨赛季重置（大盘自然大幅回落），Alpha 反映新赛季各英雄回升快慢";
          } else if (
            seasonStatus.active &&
            seasonStatus.seasonStartAt &&
            alpha.basePeriodKey &&
            alpha.targetPeriodKey
          ) {
            const resetMs = Date.parse(seasonStatus.seasonStartAt);
            const baseBoundary =
              parsed.level === "grand_national"
                ? getMonthlyLockBoundaryUtc(alpha.basePeriodKey)
                : getWeeklyLockBoundaryUtc(alpha.basePeriodKey);
            const targetBoundary =
              alpha.targetPeriodKey === "live"
                ? new Date()
                : parsed.level === "grand_national"
                  ? getMonthlyLockBoundaryUtc(alpha.targetPeriodKey)
                  : getWeeklyLockBoundaryUtc(alpha.targetPeriodKey);
            if (
              Number.isFinite(resetMs) &&
              !Number.isNaN(baseBoundary.getTime()) &&
              !Number.isNaN(targetBoundary.getTime()) &&
              baseBoundary.getTime() < resetMs &&
              targetBoundary.getTime() >= resetMs
            ) {
              crossSeason = true;
              seasonNotice = `当前对比周期横跨赛季断点${seasonStatus.seasonName ? `（${seasonStatus.seasonName}）` : ""}，请结合大盘中位涨跌综合判断`;
            }
          }
        }

        return {
          coveredHeroes: cacheRows.length,
          settledPeriodsCount,
          alpha: {
            ...alpha,
            crossSeason,
            seasonNotice,
          },
        };
      }),
      getZoneProvinceMatrix(parsed.zone),
    ]);

    return jsonOk({
      zone: parsed.zone,
      level: parsed.level,
      window: parsed.window,
      coveredHeroes: alphaBundle.coveredHeroes,
      settledPeriodsCount: alphaBundle.settledPeriodsCount,
      alpha: alphaBundle.alpha,
      provinceMatrix,
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
