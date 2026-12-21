import { z } from "zod";
import { handleRouteError, jsonOk } from "@/lib/api";
import { fetchOfficialHeroList } from "@/lib/camp/hero-list";
import { prisma } from "@/lib/db";
import { filterHeroesByQuery } from "@/lib/hero-match";
import {
  type HeroMeta,
  parseCachedRegions,
  POWER_ZONES_LIST,
  type PowerZone,
  type RankItem,
} from "@/lib/hero-power-api";
import {
  formatMonthSettlementDate,
  formatMonthSettlementShortLabel,
  formatWeekSettlementDate,
  formatWeekSettlementShortLabel,
  getHeroPowerSeasonMaxMonths,
  getHeroPowerSeasonMaxWeeks,
  getMonthlyLockBoundaryUtc,
  getWeeklyLockBoundaryUtc,
} from "@/lib/hero-power-settlement";
import { cached } from "@/lib/ttl-cache";

type RankingLevel = "grand_national" | "national" | "province" | "city";
type RankingCadence = "monthly" | "weekly";

const schema = z.object({
  zone: z.enum(POWER_ZONES_LIST).default("aqq"),
  level: z.enum(["grand_national", "national", "province", "city"]).default("province"),
  period: z.string().trim().default("live"),
  province: z.string().trim().optional(),
  city: z.string().trim().optional(),
  sort: z.enum(["desc", "asc"]).default("desc"),
  q: z.string().trim().optional(),
});

type ZoneHeroEntry = {
  hero: HeroMeta;
  grandNationalPower: number | null;
  nationalPower: number | null;
  minProvincePower: number | null;
  minProvinceName: string | null;
  minCityPower: number | null;
  minCityName: string | null;
  regionsFetchedAt: string | null;
  nationalFetchedAt: string | null;
  grandNationalFetchedAt: string | null;
  provincesMap: Record<string, number>;
  citiesByProvince: Record<string, Record<string, number>>;
  allCitiesMap: Record<string, { power: number; province?: string }>;
};

type ZoneRankingDataset = {
  totalHeroes: number;
  coveredRegions: number;
  coveredNational: number;
  coveredGrandNational: number;
  latestRegionsAt: string | null;
  latestNationalAt: string | null;
  latestGrandNationalAt: string | null;
  provinces: string[];
  citiesByProvince: Record<string, string[]>;
  entries: ZoneHeroEntry[];
};

type PeriodMeta = {
  key: string;
  label: string;
  shortLabel: string;
  settledAt: string;
  heroCount: number;
};

type SettledPeriodDataset = {
  meta: PeriodMeta;
  entries: ZoneHeroEntry[];
  provinces: string[];
  citiesByProvince: Record<string, string[]>;
};

type TrendPoint = {
  periodKey: string;
  label: string;
  shortLabel: string;
  settledAt: string | null;
  isLive: boolean;
  heroCount: number;
  avgPower: number;
  medianPower: number;
  maxPower: number;
  maxHeroName: string;
  minPower: number;
  minHeroName: string;
};

function parseProvincePowers(json: string | null | undefined): Record<string, number> {
  if (!json) return {};
  try {
    const parsed = JSON.parse(json) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, number> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (k && typeof v === "number" && Number.isFinite(v) && v > 0) {
        out[k] = Math.round(v);
      }
    }
    return out;
  } catch {
    return {};
  }
}

function parseCityPowers(
  json: string | null | undefined,
): Record<string, Record<string, number>> {
  if (!json) return {};
  try {
    const parsed = JSON.parse(json) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, Record<string, number>> = {};
    for (const [prov, cities] of Object.entries(parsed)) {
      if (!prov || !cities || typeof cities !== "object" || Array.isArray(cities)) continue;
      const cityOut: Record<string, number> = {};
      for (const [city, power] of Object.entries(cities as Record<string, unknown>)) {
        if (city && typeof power === "number" && Number.isFinite(power) && power > 0) {
          cityOut[city] = Math.round(power);
        }
      }
      if (Object.keys(cityOut).length > 0) {
        out[prov] = cityOut;
      }
    }
    return out;
  } catch {
    return {};
  }
}

function buildEntries(
  heroes: HeroMeta[],
  cacheRows: {
    heroId: string;
    grandNationalPower: number | null;
    nationalPower: number | null;
    minProvincePower: number | null;
    minProvinceName: string | null;
    minCityPower: number | null;
    minCityName: string | null;
    regionsJson: string;
    regionsFetchedAt: Date;
    nationalFetchedAt: Date | null;
    grandNationalFetchedAt: Date | null;
  }[],
): ZoneRankingDataset {
  const rowMap = new Map(cacheRows.map((r) => [r.heroId, r]));
  const provinceSet = new Set<string>();
  const citySetByProv = new Map<string, Set<string>>();

  let coveredRegions = 0;
  let coveredNational = 0;
  let coveredGrandNational = 0;
  let latestRegionsMs = 0;
  let latestNationalMs = 0;
  let latestGrandNationalMs = 0;

  const entries: ZoneHeroEntry[] = heroes.map((hero) => {
    const row = rowMap.get(hero.ename);
    if (!row) {
      return {
        hero,
        grandNationalPower: null,
        nationalPower: null,
        minProvincePower: null,
        minProvinceName: null,
        minCityPower: null,
        minCityName: null,
        regionsFetchedAt: null,
        nationalFetchedAt: null,
        grandNationalFetchedAt: null,
        provincesMap: {},
        citiesByProvince: {},
        allCitiesMap: {},
      };
    }

    const items: RankItem[] = parseCachedRegions(row.regionsJson);
    const provincesMap: Record<string, number> = {};
    const citiesByProvince: Record<string, Record<string, number>> = {};
    const allCitiesMap: Record<string, { power: number; province?: string }> = {};

    let calcMinProv: number | null = row.minProvincePower;
    let calcMinProvName: string | null = row.minProvinceName;
    let calcMinCity: number | null = row.minCityPower;
    let calcMinCityName: string | null = row.minCityName;

    for (const item of items) {
      if (item.level === "province") {
        const prev = provincesMap[item.address];
        if (prev == null || item.rank < prev) {
          provincesMap[item.address] = item.rank;
        }
        provinceSet.add(item.address);
        if (calcMinProv == null || item.rank < calcMinProv) {
          calcMinProv = item.rank;
          calcMinProvName = item.address;
        }
      } else if (item.level === "city") {
        const prov = item.province || "";
        if (prov) {
          provinceSet.add(prov);
          if (!citiesByProvince[prov]) citiesByProvince[prov] = {};
          const prevCity = citiesByProvince[prov][item.address];
          if (prevCity == null || item.rank < prevCity) {
            citiesByProvince[prov][item.address] = item.rank;
          }
          if (!citySetByProv.has(prov)) citySetByProv.set(prov, new Set());
          citySetByProv.get(prov)!.add(item.address);
        }
        const prevAny = allCitiesMap[item.address];
        if (!prevAny || item.rank < prevAny.power) {
          allCitiesMap[item.address] = { power: item.rank, province: item.province };
        }
        if (calcMinCity == null || item.rank < calcMinCity) {
          calcMinCity = item.rank;
          calcMinCityName = item.address;
        }
      }
    }

    if (items.length > 0) {
      coveredRegions += 1;
      latestRegionsMs = Math.max(latestRegionsMs, row.regionsFetchedAt.getTime());
    }
    if (row.nationalPower != null) {
      coveredNational += 1;
      if (row.nationalFetchedAt) {
        latestNationalMs = Math.max(latestNationalMs, row.nationalFetchedAt.getTime());
      }
    }
    if (row.grandNationalPower != null) {
      coveredGrandNational += 1;
      if (row.grandNationalFetchedAt) {
        latestGrandNationalMs = Math.max(
          latestGrandNationalMs,
          row.grandNationalFetchedAt.getTime(),
        );
      }
    }

    return {
      hero,
      grandNationalPower: row.grandNationalPower,
      nationalPower: row.nationalPower,
      minProvincePower: calcMinProv,
      minProvinceName: calcMinProvName,
      minCityPower: calcMinCity,
      minCityName: calcMinCityName,
      regionsFetchedAt: items.length > 0 ? row.regionsFetchedAt.toISOString() : null,
      nationalFetchedAt: row.nationalFetchedAt?.toISOString() ?? null,
      grandNationalFetchedAt: row.grandNationalFetchedAt?.toISOString() ?? null,
      provincesMap,
      citiesByProvince,
      allCitiesMap,
    };
  });

  const provinces = Array.from(provinceSet).sort((a, b) => a.localeCompare(b, "zh-CN"));
  const citiesByProvinceOut: Record<string, string[]> = {};
  for (const [prov, set] of citySetByProv) {
    citiesByProvinceOut[prov] = Array.from(set).sort((a, b) => a.localeCompare(b, "zh-CN"));
  }

  return {
    totalHeroes: heroes.length,
    coveredRegions,
    coveredNational,
    coveredGrandNational,
    latestRegionsAt: latestRegionsMs > 0 ? new Date(latestRegionsMs).toISOString() : null,
    latestNationalAt: latestNationalMs > 0 ? new Date(latestNationalMs).toISOString() : null,
    latestGrandNationalAt:
      latestGrandNationalMs > 0 ? new Date(latestGrandNationalMs).toISOString() : null,
    provinces,
    citiesByProvince: citiesByProvinceOut,
    entries,
  };
}

async function getZoneDataset(zone: PowerZone): Promise<ZoneRankingDataset> {
  return cached(`hero-power-ranking-zone:${zone}`, 30_000, async () => {
    const [heroes, cacheRows] = await Promise.all([
      fetchOfficialHeroList(),
      prisma.heroPowerCache.findMany({
        where: { zone },
        select: {
          heroId: true,
          grandNationalPower: true,
          nationalPower: true,
          minProvincePower: true,
          minProvinceName: true,
          minCityPower: true,
          minCityName: true,
          regionsJson: true,
          regionsFetchedAt: true,
          nationalFetchedAt: true,
          grandNationalFetchedAt: true,
        },
      }),
    ]);
    return buildEntries(heroes, cacheRows);
  });
}

async function getMonthlySettlementDatasets(
  zone: PowerZone,
  heroMap: Map<string, HeroMeta>,
): Promise<SettledPeriodDataset[]> {
  return cached(`hero-power-monthly-settlements:${zone}`, 60_000, async () => {
    const maxMonths = getHeroPowerSeasonMaxMonths();
    const monthKeyRows = await prisma.heroPowerMonthlySettlement.findMany({
      where: { zone },
      distinct: ["monthKey"],
      orderBy: { monthKey: "desc" },
      take: maxMonths,
      select: { monthKey: true },
    });
    const nowMs = Date.now();
    const monthKeys = monthKeyRows
      .map((r) => r.monthKey)
      .filter((mk) => {
        const lockMs = getMonthlyLockBoundaryUtc(mk).getTime();
        return Number.isFinite(lockMs) && lockMs <= nowMs;
      });
    if (monthKeys.length === 0) return [];

    const rows = await prisma.heroPowerMonthlySettlement.findMany({
      where: { zone, monthKey: { in: monthKeys } },
      select: {
        heroId: true,
        monthKey: true,
        settledAt: true,
        grandNationalPower: true,
      },
    });

    const grouped = new Map<string, typeof rows>();
    for (const row of rows) {
      let list = grouped.get(row.monthKey);
      if (!list) {
        list = [];
        grouped.set(row.monthKey, list);
      }
      list.push(row);
    }

    return monthKeys
      .map((monthKey) => {
        const group = grouped.get(monthKey) || [];
        let maxSettledMs = 0;
        const entries: ZoneHeroEntry[] = [];
        for (const r of group) {
          const hero = heroMap.get(r.heroId);
          if (!hero) continue;
          const ts = r.settledAt.getTime();
          if (ts > maxSettledMs) maxSettledMs = ts;
          entries.push({
            hero,
            grandNationalPower: r.grandNationalPower,
            nationalPower: null,
            minProvincePower: null,
            minProvinceName: null,
            minCityPower: null,
            minCityName: null,
            regionsFetchedAt: null,
            nationalFetchedAt: null,
            grandNationalFetchedAt: r.settledAt.toISOString(),
            provincesMap: {},
            citiesByProvince: {},
            allCitiesMap: {},
          });
        }
        return {
          meta: {
            key: monthKey,
            label: formatMonthSettlementDate(monthKey),
            shortLabel: formatMonthSettlementShortLabel(monthKey),
            settledAt:
              maxSettledMs > 0 ? new Date(maxSettledMs).toISOString() : "",
            heroCount: entries.length,
          },
          entries,
          provinces: [],
          citiesByProvince: {},
        };
      })
      .filter((d) => d.entries.length > 0);
  });
}

async function getWeeklySettlementDatasets(
  zone: PowerZone,
  heroMap: Map<string, HeroMeta>,
  includeCityDetails: boolean,
): Promise<SettledPeriodDataset[]> {
  const cacheKey = `hero-power-weekly-settlements:${zone}:${includeCityDetails ? "cities" : "base"}`;
  return cached(cacheKey, 60_000, async () => {
    const maxWeeks = getHeroPowerSeasonMaxWeeks();
    const weekKeyRows = await prisma.heroPowerWeeklySettlement.findMany({
      where: { zone },
      distinct: ["weekKey"],
      orderBy: { weekKey: "desc" },
      take: maxWeeks,
      select: { weekKey: true },
    });
    const nowMs = Date.now();
    const weekKeys = weekKeyRows
      .map((r) => r.weekKey)
      .filter((wk) => {
        const lockMs = getWeeklyLockBoundaryUtc(wk).getTime();
        return Number.isFinite(lockMs) && lockMs <= nowMs;
      });
    if (weekKeys.length === 0) return [];

    const rows = await prisma.heroPowerWeeklySettlement.findMany({
      where: { zone, weekKey: { in: weekKeys } },
      select: {
        heroId: true,
        weekKey: true,
        settledAt: true,
        nationalPower: true,
        provincePowersJson: true,
        provincePower: true,
        provinceName: true,
        cityPower: true,
        cityName: true,
        cityProvinceName: true,
        ...(includeCityDetails ? { cityPowersJson: true } : {}),
      },
    });

    const grouped = new Map<string, typeof rows>();
    for (const row of rows) {
      let list = grouped.get(row.weekKey);
      if (!list) {
        list = [];
        grouped.set(row.weekKey, list);
      }
      list.push(row);
    }

    return weekKeys
      .map((weekKey) => {
        const group = grouped.get(weekKey) || [];
        let maxSettledMs = 0;
        const provinceSet = new Set<string>();
        const citySetByProv = new Map<string, Set<string>>();
        const entries: ZoneHeroEntry[] = [];

        for (const r of group) {
          const hero = heroMap.get(r.heroId);
          if (!hero) continue;
          const ts = r.settledAt.getTime();
          if (ts > maxSettledMs) maxSettledMs = ts;

          const provincesMap = parseProvincePowers(r.provincePowersJson);
          let minProvPower = r.provincePower;
          let minProvName = r.provinceName;
          for (const [prov, power] of Object.entries(provincesMap)) {
            provinceSet.add(prov);
            if (minProvPower == null || power < minProvPower) {
              minProvPower = power;
              minProvName = prov;
            } else if (minProvName == null && power === minProvPower) {
              minProvName = prov;
            }
          }

          const citiesByProvince: Record<string, Record<string, number>> = includeCityDetails
            ? parseCityPowers((r as { cityPowersJson?: string | null }).cityPowersJson)
            : {};
          const allCitiesMap: Record<string, { power: number; province?: string }> = {};
          let minCityPower = r.cityPower;
          let minCityName = r.cityName;

          for (const [prov, cityMap] of Object.entries(citiesByProvince)) {
            provinceSet.add(prov);
            if (!citySetByProv.has(prov)) citySetByProv.set(prov, new Set());
            for (const [city, power] of Object.entries(cityMap)) {
              citySetByProv.get(prov)!.add(city);
              const prevAny = allCitiesMap[city];
              if (!prevAny || power < prevAny.power) {
                allCitiesMap[city] = { power, province: prov };
              }
              if (minCityPower == null || power < minCityPower) {
                minCityPower = power;
                minCityName = city;
              }
            }
          }
          if (r.cityName && !allCitiesMap[r.cityName] && r.cityPower != null) {
            allCitiesMap[r.cityName] = {
              power: r.cityPower,
              province: r.cityProvinceName ?? undefined,
            };
          }

          entries.push({
            hero,
            grandNationalPower: null,
            nationalPower: r.nationalPower,
            minProvincePower: minProvPower,
            minProvinceName: minProvName,
            minCityPower,
            minCityName,
            regionsFetchedAt: r.settledAt.toISOString(),
            nationalFetchedAt: r.nationalPower != null ? r.settledAt.toISOString() : null,
            grandNationalFetchedAt: null,
            provincesMap,
            citiesByProvince,
            allCitiesMap,
          });
        }

        const citiesByProvinceOut: Record<string, string[]> = {};
        for (const [prov, set] of citySetByProv) {
          citiesByProvinceOut[prov] = Array.from(set).sort((a, b) => a.localeCompare(b, "zh-CN"));
        }

        return {
          meta: {
            key: weekKey,
            label: formatWeekSettlementDate(weekKey),
            shortLabel: formatWeekSettlementShortLabel(weekKey),
            settledAt: maxSettledMs > 0 ? new Date(maxSettledMs).toISOString() : "",
            heroCount: entries.length,
          },
          entries,
          provinces: Array.from(provinceSet).sort((a, b) => a.localeCompare(b, "zh-CN")),
          citiesByProvince: citiesByProvinceOut,
        };
      })
      .filter((d) => d.entries.length > 0);
  });
}

type ScoredEntry = {
  hero: HeroMeta;
  power: number;
  regionLabel: string;
  grandNationalPower: number | null;
  nationalPower: number | null;
  minProvincePower: number | null;
  minProvinceName: string | null;
  minCityPower: number | null;
  minCityName: string | null;
  updatedAt: string | null;
};

function scoreEntries(
  entries: ZoneHeroEntry[],
  opts: {
    level: RankingLevel;
    provinceFilter: string;
    cityFilter: string;
    allowedHeroIds: Set<string> | null;
    sort: "desc" | "asc";
  },
): ScoredEntry[] {
  const { level, provinceFilter, cityFilter, allowedHeroIds, sort } = opts;
  const scored: ScoredEntry[] = [];

  for (const entry of entries) {
    if (allowedHeroIds && !allowedHeroIds.has(entry.hero.ename)) continue;

    let power: number | null = null;
    let regionLabel = "";
    let updatedAt: string | null = entry.regionsFetchedAt;

    if (level === "grand_national") {
      power = entry.grandNationalPower;
      regionLabel = "全国前 10";
      updatedAt = entry.grandNationalFetchedAt;
    } else if (level === "national") {
      power = entry.nationalPower;
      regionLabel = "全国前 100";
      updatedAt = entry.nationalFetchedAt ?? entry.regionsFetchedAt;
    } else if (level === "province") {
      if (provinceFilter) {
        power = entry.provincesMap[provinceFilter] ?? null;
        regionLabel = provinceFilter;
      } else {
        power = entry.minProvincePower;
        regionLabel = entry.minProvinceName || "最低省标";
      }
    } else {
      if (provinceFilter && cityFilter) {
        power = entry.citiesByProvince[provinceFilter]?.[cityFilter] ?? null;
        regionLabel = `${provinceFilter} · ${cityFilter}`;
      } else if (provinceFilter) {
        const provCities = entry.citiesByProvince[provinceFilter];
        if (provCities) {
          let bestName = "";
          let bestVal: number | null = null;
          for (const [name, val] of Object.entries(provCities)) {
            if (bestVal == null || val < bestVal) {
              bestVal = val;
              bestName = name;
            }
          }
          power = bestVal;
          regionLabel = bestName ? `${provinceFilter} · ${bestName}` : provinceFilter;
        }
      } else {
        power = entry.minCityPower;
        regionLabel = entry.minCityName
          ? `${entry.allCitiesMap[entry.minCityName]?.province ? `${entry.allCitiesMap[entry.minCityName].province} · ` : ""}${entry.minCityName}`
          : "最低市标";
      }
    }

    if (power == null || !Number.isFinite(power)) continue;

    scored.push({
      hero: entry.hero,
      power,
      regionLabel,
      grandNationalPower: entry.grandNationalPower,
      nationalPower: entry.nationalPower,
      minProvincePower: entry.minProvincePower,
      minProvinceName: entry.minProvinceName,
      minCityPower: entry.minCityPower,
      minCityName: entry.minCityName,
      updatedAt,
    });
  }

  scored.sort((a, b) =>
    sort === "asc"
      ? a.power - b.power || a.hero.name.localeCompare(b.hero.name, "zh-CN")
      : b.power - a.power || a.hero.name.localeCompare(b.hero.name, "zh-CN"),
  );
  return scored;
}

function summarizeTrendPoint(
  scored: ScoredEntry[],
  meta: {
    periodKey: string;
    label: string;
    shortLabel: string;
    settledAt: string | null;
    isLive: boolean;
  },
): TrendPoint | null {
  if (scored.length === 0) return null;
  const sortedAsc = scored.slice().sort((a, b) => a.power - b.power);
  const sum = sortedAsc.reduce((acc, item) => acc + item.power, 0);
  const avgPower = Math.round(sum / sortedAsc.length);
  const mid = Math.floor(sortedAsc.length / 2);
  const medianPower =
    sortedAsc.length % 2 === 1
      ? sortedAsc[mid].power
      : Math.round((sortedAsc[mid - 1].power + sortedAsc[mid].power) / 2);
  const minItem = sortedAsc[0];
  const maxItem = sortedAsc[sortedAsc.length - 1];

  return {
    periodKey: meta.periodKey,
    label: meta.label,
    shortLabel: meta.shortLabel,
    settledAt: meta.settledAt,
    isLive: meta.isLive,
    heroCount: sortedAsc.length,
    avgPower,
    medianPower,
    maxPower: maxItem.power,
    maxHeroName: maxItem.hero.name,
    minPower: minItem.power,
    minHeroName: minItem.hero.name,
  };
}

/** GET: 全英雄战力排行榜（支持大国标/小国标/省标/市标、往期定榜切换与赛季汇总趋势曲线） */
export async function GET(req: Request) {
  try {
    const { searchParams } = new URL(req.url);
    const parsed = schema.parse({
      zone: searchParams.get("zone") || "aqq",
      level: searchParams.get("level") || "province",
      period: searchParams.get("period") || "live",
      province: searchParams.get("province") || undefined,
      city: searchParams.get("city") || undefined,
      sort: searchParams.get("sort") || "desc",
      q: searchParams.get("q") || undefined,
    });

    const cadence: RankingCadence =
      parsed.level === "grand_national" ? "monthly" : "weekly";
    const provinceFilter = parsed.province?.trim() || "";
    const cityFilter = parsed.city?.trim() || "";
    const includeCityDetails =
      parsed.level === "city" && Boolean(provinceFilter || cityFilter);

    const dataset = await getZoneDataset(parsed.zone);
    const heroMap = new Map(dataset.entries.map((e) => [e.hero.ename, e.hero]));

    const settledDatasets =
      cadence === "monthly"
        ? await getMonthlySettlementDatasets(parsed.zone, heroMap)
        : await getWeeklySettlementDatasets(parsed.zone, heroMap, includeCityDetails);

    const periods = settledDatasets.map((d) => ({
      key: d.meta.key,
      label: d.meta.label,
      settledAt: d.meta.settledAt,
      heroCount: d.meta.heroCount,
    }));

    const selectedPeriodIdx =
      parsed.period === "live"
        ? -1
        : settledDatasets.findIndex((d) => d.meta.key === parsed.period);
    const activePeriod =
      selectedPeriodIdx >= 0 ? settledDatasets[selectedPeriodIdx].meta.key : "live";
    const activePeriodLabel =
      selectedPeriodIdx >= 0 ? settledDatasets[selectedPeriodIdx].meta.label : "实时榜";
    const activeSettledAt =
      selectedPeriodIdx >= 0 ? settledDatasets[selectedPeriodIdx].meta.settledAt : null;

    const allowedHeroIds = parsed.q
      ? new Set(
          filterHeroesByQuery(
            dataset.entries.map((e) => e.hero),
            parsed.q,
          ).map((h) => h.ename),
        )
      : null;

    const scoreOpts = {
      level: parsed.level,
      provinceFilter,
      cityFilter,
      allowedHeroIds,
      sort: parsed.sort,
    };

    const liveScored = scoreEntries(dataset.entries, scoreOpts);

    // 汇总曲线：按时间正序排列各已定榜期数 + 最新实时点
    const trend: TrendPoint[] = [];
    for (let i = settledDatasets.length - 1; i >= 0; i--) {
      const ds = settledDatasets[i];
      const dsScored = scoreEntries(ds.entries, scoreOpts);
      const point = summarizeTrendPoint(dsScored, {
        periodKey: ds.meta.key,
        label: ds.meta.label,
        shortLabel: ds.meta.shortLabel,
        settledAt: ds.meta.settledAt || null,
        isLive: false,
      });
      if (point) trend.push(point);
    }

    const liveLatestAt =
      parsed.level === "grand_national"
        ? dataset.latestGrandNationalAt
        : parsed.level === "national"
          ? dataset.latestNationalAt
          : dataset.latestRegionsAt;
    const livePoint = summarizeTrendPoint(liveScored, {
      periodKey: "live",
      label: "实时",
      shortLabel: "实时",
      settledAt: liveLatestAt,
      isLive: true,
    });
    if (livePoint) trend.push(livePoint);

    // 当前选定榜单 & 上一期对比（用于 delta / prevRank）
    const activeScored =
      selectedPeriodIdx >= 0
        ? scoreEntries(settledDatasets[selectedPeriodIdx].entries, scoreOpts)
        : liveScored;

    const prevDataset =
      selectedPeriodIdx >= 0
        ? settledDatasets[selectedPeriodIdx + 1] ?? null
        : settledDatasets[0] ?? null;

    const prevMap = new Map<string, { power: number; rank: number }>();
    if (prevDataset) {
      const prevScored = scoreEntries(prevDataset.entries, scoreOpts);
      prevScored.forEach((item, idx) => {
        prevMap.set(item.hero.ename, { power: item.power, rank: idx + 1 });
      });
    }

    const rows = activeScored.map((item, idx) => {
      const prev = prevMap.get(item.hero.ename);
      return {
        rank: idx + 1,
        ...item,
        delta: prev != null ? item.power - prev.power : null,
        prevRank: prev != null ? prev.rank : null,
      };
    });

    // 合并实时与当前期省/市筛选项，避免切换历史期时下拉框丢选项
    const provinceSet = new Set(dataset.provinces);
    if (selectedPeriodIdx >= 0) {
      for (const p of settledDatasets[selectedPeriodIdx].provinces) {
        provinceSet.add(p);
      }
    }
    const provinces = Array.from(provinceSet).sort((a, b) => a.localeCompare(b, "zh-CN"));

    const citySet = new Set(
      provinceFilter ? dataset.citiesByProvince[provinceFilter] || [] : [],
    );
    if (selectedPeriodIdx >= 0 && provinceFilter) {
      for (const c of settledDatasets[selectedPeriodIdx].citiesByProvince[provinceFilter] || []) {
        citySet.add(c);
      }
    }
    const cities = Array.from(citySet).sort((a, b) => a.localeCompare(b, "zh-CN"));

    return jsonOk({
      zone: parsed.zone,
      level: parsed.level,
      cadence,
      period: activePeriod,
      periodLabel: activePeriodLabel,
      settledAt: activeSettledAt,
      periods,
      trend,
      province: provinceFilter,
      city: cityFilter,
      sort: parsed.sort,
      totalHeroes: dataset.totalHeroes,
      coveredRegions: dataset.coveredRegions,
      coveredNational: dataset.coveredNational,
      coveredGrandNational: dataset.coveredGrandNational,
      latestRegionsAt: dataset.latestRegionsAt,
      latestNationalAt: dataset.latestNationalAt,
      latestGrandNationalAt: dataset.latestGrandNationalAt,
      provinces,
      cities,
      rows,
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
