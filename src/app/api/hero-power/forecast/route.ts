import { z } from "zod";
import { handleRouteError, jsonOk } from "@/lib/api";
import { prisma } from "@/lib/db";
import { POWER_ZONES_LIST, type PowerZone } from "@/lib/hero-power-api";
import {
  computeSettlementForecast,
  computeWeeklySprintTide,
  extractWeeklyRemainingSamples,
  type ForecastLevel,
  type ForecastSeasonResetMeta,
  type ForecastSettlementPoint,
  type ForecastTimePoint,
  getWeeklyCyclePosition,
  type WeeklySprintTide,
} from "@/lib/hero-power-forecast";
import { resolveZoneSeasonReset } from "@/lib/hero-power-season";
import {
  getMonthlyLockBoundaryUtc,
  getWeeklyLockBoundaryUtc,
} from "@/lib/hero-power-settlement";
import { cached } from "@/lib/ttl-cache";

const schema = z.object({
  heroId: z.string().trim().min(1, "请指定英雄"),
  zone: z.enum(POWER_ZONES_LIST).default("aqq"),
  level: z.enum(["grand_national", "national", "province", "city"]).default("province"),
  province: z.string().trim().optional(),
});

const DAY_MS = 24 * 60 * 60 * 1000;

function parseProvinceMap(json: string | null | undefined): Record<string, number> {
  if (!json) return {};
  try {
    const parsed = JSON.parse(json) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, number> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (k && typeof v === "number" && Number.isFinite(v) && v > 0) {
        out[k] = v;
      }
    }
    return out;
  } catch {
    return {};
  }
}

function pickValueFromRegionRow(
  row: {
    grandNationalPower?: number | null;
    nationalPower: number | null;
    provincePower: number | null;
    cityPower: number | null;
    provincePowersJson?: string | null;
  },
  level: ForecastLevel,
  province?: string,
): number | null {
  if (level === "grand_national") return row.grandNationalPower ?? null;
  if (level === "national") return row.nationalPower ?? null;
  if (level === "city") return row.cityPower ?? null;
  if (province) {
    const map = parseProvinceMap(row.provincePowersJson);
    const val = map[province];
    if (typeof val === "number" && Number.isFinite(val) && val > 0) {
      return val;
    }
    return null;
  }
  return row.provincePower ?? null;
}

type ZoneBaseline = {
  tide: WeeklySprintTide | null;
  relativeRemainingSamples: number[];
};

async function getZoneBaseline(
  zone: PowerZone,
  level: Exclude<ForecastLevel, "grand_national">,
  now: Date,
  seasonCutoff: Date | null,
): Promise<ZoneBaseline> {
  const pos = getWeeklyCyclePosition(now);
  const hourBucket = Math.floor(pos.progressHours / 2);
  const epochKey = seasonCutoff ? String(seasonCutoff.getTime()) : "none";
  const cacheKey = `hero-power-zone-tide:${zone}:${level}:${pos.weekKey}:${hourBucket}:${epochKey}`;

  return cached(cacheKey, 15 * 60_000, async () => {
    const rollingSince = new Date(now.getTime() - 30 * DAY_MS);
    const since =
      seasonCutoff && seasonCutoff.getTime() > rollingSince.getTime()
        ? seasonCutoff
        : rollingSince;
    const [snaps, settlements] = await Promise.all([
      prisma.heroPowerRegionSnapshot.findMany({
        where: { zone, recordedAt: { gte: since } },
        orderBy: [{ heroId: "asc" }, { recordedAt: "asc" }],
        select: {
          heroId: true,
          recordedAt: true,
          provincePower: true,
          cityPower: true,
          nationalPower: true,
        },
        take: 60000,
      }),
      prisma.heroPowerWeeklySettlement.findMany({
        where: { zone },
        select: {
          heroId: true,
          weekKey: true,
          provincePower: true,
          cityPower: true,
          nationalPower: true,
        },
      }),
    ]);

    if (snaps.length === 0) {
      return { tide: null, relativeRemainingSamples: [] };
    }

    const byHero = new Map<string, ForecastTimePoint[]>();
    for (const s of snaps) {
      const val =
        level === "national"
          ? s.nationalPower
          : level === "city"
            ? s.cityPower
            : s.provincePower;
      if (val == null || !Number.isFinite(val) || val <= 0) continue;
      let list = byHero.get(s.heroId);
      if (!list) {
        list = [];
        byHero.set(s.heroId, list);
      }
      list.push({ ts: s.recordedAt.getTime(), value: val });
    }

    const settByHero = new Map<string, ForecastSettlementPoint[]>();
    const cutoffMs = seasonCutoff ? seasonCutoff.getTime() : null;
    for (const st of settlements) {
      if (cutoffMs != null) {
        const lockMs = getWeeklyLockBoundaryUtc(st.weekKey).getTime();
        if (Number.isNaN(lockMs) || lockMs < cutoffMs) continue;
      }
      const val =
        level === "national"
          ? st.nationalPower
          : level === "city"
            ? st.cityPower
            : st.provincePower;
      if (val == null || !Number.isFinite(val) || val <= 0) continue;
      let list = settByHero.get(st.heroId);
      if (!list) {
        list = [];
        settByHero.set(st.heroId, list);
      }
      list.push({ periodKey: st.weekKey, value: val });
    }

    // 控制计算规模：最多取前 80 个有数据的英雄样本构建全区潮汐与先验分布
    const heroEntries = Array.from(byHero.entries()).slice(0, 80);
    const tide = computeWeeklySprintTide({
      seriesList: heroEntries.map(([, pts]) => pts),
      level,
      now,
    });

    const relativeRemainingSamples: number[] = [];
    for (const [heroId, pts] of heroEntries) {
      const hSetts = settByHero.get(heroId) ?? [];
      const extracted = extractWeeklyRemainingSamples({
        points: pts,
        settlements: hSetts,
        level,
        currentWeekKey: pos.weekKey,
        targetProgressHours: pos.progressHours,
        toleranceHours: 4,
      });
      for (const sample of extracted) {
        relativeRemainingSamples.push(sample.relRatio);
      }
    }

    return { tide, relativeRemainingSamples };
  });
}

/** GET: 单英雄定榜预测安全线 + 周内冲刺潮汐 */
export async function GET(req: Request) {
  try {
    const { searchParams } = new URL(req.url);
    const parsed = schema.parse({
      heroId: searchParams.get("heroId") || "",
      zone: searchParams.get("zone") || "aqq",
      level: searchParams.get("level") || "province",
      province: searchParams.get("province") || undefined,
    });

    const provinceFilter = parsed.level === "province" ? parsed.province?.trim() || "" : "";
    const now = new Date();
    const seasonStatus = await resolveZoneSeasonReset(parsed.zone, now);
    const seasonCutoff =
      seasonStatus.active && seasonStatus.seasonStartAt
        ? new Date(seasonStatus.seasonStartAt)
        : null;
    const seasonEpochKey =
      seasonStatus.active && seasonStatus.seasonStartAt
        ? `${seasonStatus.source}:${seasonStatus.seasonStartAt}`
        : "normal";
    const cacheKey = `hero-power-forecast:${parsed.zone}:${parsed.heroId}:${parsed.level}:${provinceFilter}:${seasonEpochKey}`;

    const result = await cached(cacheKey, 5 * 60_000, async () => {
      const rollingSince = new Date(now.getTime() - 35 * DAY_MS);
      const since =
        seasonCutoff && seasonCutoff.getTime() > rollingSince.getTime()
          ? seasonCutoff
          : rollingSince;

      const [cacheRow, monitor, regionSnaps, weeklySetts, monthlySetts] = await Promise.all([
        prisma.heroPowerCache.findUnique({
          where: { heroId_zone: { heroId: parsed.heroId, zone: parsed.zone } },
          select: {
            grandNationalPower: true,
            grandNationalFetchedAt: true,
            nationalPower: true,
            nationalFetchedAt: true,
            minProvincePower: true,
            minProvinceName: true,
            minCityPower: true,
            regionsJson: true,
            regionsFetchedAt: true,
          },
        }),
        prisma.heroPowerMonitor.findUnique({
          where: { heroId_zone: { heroId: parsed.heroId, zone: parsed.zone } },
          select: { id: true },
        }),
        prisma.heroPowerRegionSnapshot.findMany({
          where: { heroId: parsed.heroId, zone: parsed.zone, recordedAt: { gte: since } },
          orderBy: { recordedAt: "asc" },
          select: {
            recordedAt: true,
            grandNationalPower: true,
            nationalPower: true,
            provincePower: true,
            cityPower: true,
            provincePowersJson: true,
          },
        }),
        parsed.level !== "grand_national"
          ? prisma.heroPowerWeeklySettlement.findMany({
              where: { heroId: parsed.heroId, zone: parsed.zone },
              orderBy: { settledAt: "asc" },
              select: {
                weekKey: true,
                nationalPower: true,
                provincePower: true,
                cityPower: true,
                provincePowersJson: true,
              },
            })
          : Promise.resolve([]),
        parsed.level === "grand_national"
          ? prisma.heroPowerMonthlySettlement.findMany({
              where: { heroId: parsed.heroId, zone: parsed.zone },
              orderBy: { settledAt: "asc" },
              select: {
                monthKey: true,
                grandNationalPower: true,
              },
            })
          : Promise.resolve([]),
      ]);

      const monitorSnaps = monitor
        ? await prisma.heroPowerMonitorSnapshot.findMany({
            where: { monitorId: monitor.id, recordedAt: { gte: since } },
            orderBy: { recordedAt: "asc" },
            select: {
              recordedAt: true,
              grandNationalPower: true,
              nationalPower: true,
              provincePower: true,
              cityPower: true,
              provincePowersJson: true,
            },
          })
        : [];

      // 合并 regionSnaps 与 monitorSnaps 并按时间戳升序去重（同分钟内取后者）
      const pointMap = new Map<number, ForecastTimePoint>();
      const pushRow = (row: {
        recordedAt: Date;
        grandNationalPower: number | null;
        nationalPower: number | null;
        provincePower: number | null;
        cityPower: number | null;
        provincePowersJson: string | null;
      }) => {
        const val = pickValueFromRegionRow(row, parsed.level, provinceFilter || undefined);
        if (val == null || !Number.isFinite(val) || val <= 0) return;
        const ts = row.recordedAt.getTime();
        const minuteBucket = Math.floor(ts / 60_000);
        pointMap.set(minuteBucket, { ts, value: val });
      };
      for (const r of regionSnaps) pushRow(r);
      for (const m of monitorSnaps) pushRow(m);
      const points = Array.from(pointMap.values()).sort((a, b) => a.ts - b.ts);

      // 解析实时基准值
      let livePower: number | null = null;
      let liveAt: Date | null = null;
      if (cacheRow) {
        if (parsed.level === "grand_national") {
          livePower = cacheRow.grandNationalPower;
          liveAt = cacheRow.grandNationalFetchedAt;
        } else if (parsed.level === "national") {
          livePower = cacheRow.nationalPower;
          liveAt = cacheRow.nationalFetchedAt;
        } else if (parsed.level === "city") {
          livePower = cacheRow.minCityPower;
          liveAt = cacheRow.regionsFetchedAt;
        } else if (provinceFilter) {
          try {
            const parsedRegions = JSON.parse(cacheRow.regionsJson) as Array<{
              address?: string;
              level?: string;
              rank?: number;
            }>;
            if (Array.isArray(parsedRegions)) {
              for (const item of parsedRegions) {
                if (
                  item?.level === "province" &&
                  item.address === provinceFilter &&
                  typeof item.rank === "number" &&
                  item.rank > 0
                ) {
                  livePower = Math.round(item.rank);
                  liveAt = cacheRow.regionsFetchedAt;
                  break;
                }
              }
            }
          } catch {
            // ignore
          }
        } else {
          livePower = cacheRow.minProvincePower;
          liveAt = cacheRow.regionsFetchedAt;
        }
      }

      const cutoffMs = seasonCutoff ? seasonCutoff.getTime() : null;
      const settlements: ForecastSettlementPoint[] =
        parsed.level === "grand_national"
          ? monthlySetts
              .filter((s) => {
                if (s.grandNationalPower <= 0) return false;
                if (cutoffMs != null) {
                  const lockMs = getMonthlyLockBoundaryUtc(s.monthKey).getTime();
                  if (Number.isNaN(lockMs) || lockMs < cutoffMs) return false;
                }
                return true;
              })
              .map((s) => ({ periodKey: s.monthKey, value: s.grandNationalPower }))
          : weeklySetts
              .filter((s) => {
                if (cutoffMs != null) {
                  const lockMs = getWeeklyLockBoundaryUtc(s.weekKey).getTime();
                  if (Number.isNaN(lockMs) || lockMs < cutoffMs) return false;
                }
                return true;
              })
              .map((s) => ({
                periodKey: s.weekKey,
                value: pickValueFromRegionRow(s, parsed.level, provinceFilter || undefined),
              }))
              .filter((s): s is ForecastSettlementPoint => s.value != null && s.value > 0);

      const zoneBaseline =
        parsed.level !== "grand_national"
          ? await getZoneBaseline(parsed.zone, parsed.level, now, seasonCutoff)
          : null;

      const seasonResetMeta: ForecastSeasonResetMeta = {
        active: seasonStatus.active,
        source: seasonStatus.source,
        seasonStartAt: seasonStatus.seasonStartAt,
        seasonName: seasonStatus.seasonName,
        daysSinceReset: seasonStatus.daysSinceReset,
        inRampUpPeriod: seasonStatus.inRampUpPeriod,
      };

      return computeSettlementForecast({
        level: parsed.level,
        province: provinceFilter || null,
        points,
        settlements,
        livePower,
        liveAt,
        zoneRelativeRemainingSamples: zoneBaseline?.relativeRemainingSamples,
        zoneTide: zoneBaseline?.tide ?? null,
        seasonReset: seasonResetMeta,
        now,
      });
    });

    return jsonOk(result);
  } catch (error) {
    return handleRouteError(error);
  }
}
