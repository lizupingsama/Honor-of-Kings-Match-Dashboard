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
import { cached } from "@/lib/ttl-cache";

const schema = z.object({
  zone: z.enum(POWER_ZONES_LIST).default("aqq"),
  level: z.enum(["national", "province", "city"]).default("province"),
  province: z.string().trim().optional(),
  city: z.string().trim().optional(),
  sort: z.enum(["desc", "asc"]).default("desc"),
  q: z.string().trim().optional(),
});

type ZoneHeroEntry = {
  hero: HeroMeta;
  nationalPower: number | null;
  minProvincePower: number | null;
  minProvinceName: string | null;
  minCityPower: number | null;
  minCityName: string | null;
  regionsFetchedAt: string | null;
  nationalFetchedAt: string | null;
  provincesMap: Record<string, number>;
  citiesByProvince: Record<string, Record<string, number>>;
  allCitiesMap: Record<string, { power: number; province?: string }>;
};

type ZoneRankingDataset = {
  totalHeroes: number;
  coveredRegions: number;
  coveredNational: number;
  latestRegionsAt: string | null;
  latestNationalAt: string | null;
  provinces: string[];
  citiesByProvince: Record<string, string[]>;
  entries: ZoneHeroEntry[];
};

function buildEntries(
  heroes: HeroMeta[],
  cacheRows: {
    heroId: string;
    nationalPower: number | null;
    minProvincePower: number | null;
    minProvinceName: string | null;
    minCityPower: number | null;
    minCityName: string | null;
    regionsJson: string;
    regionsFetchedAt: Date;
    nationalFetchedAt: Date | null;
  }[],
): ZoneRankingDataset {
  const rowMap = new Map(cacheRows.map((r) => [r.heroId, r]));
  const provinceSet = new Set<string>();
  const citySetByProv = new Map<string, Set<string>>();

  let coveredRegions = 0;
  let coveredNational = 0;
  let latestRegionsMs = 0;
  let latestNationalMs = 0;

  const entries: ZoneHeroEntry[] = heroes.map((hero) => {
    const row = rowMap.get(hero.ename);
    if (!row) {
      return {
        hero,
        nationalPower: null,
        minProvincePower: null,
        minProvinceName: null,
        minCityPower: null,
        minCityName: null,
        regionsFetchedAt: null,
        nationalFetchedAt: null,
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

    return {
      hero,
      nationalPower: row.nationalPower,
      minProvincePower: calcMinProv,
      minProvinceName: calcMinProvName,
      minCityPower: calcMinCity,
      minCityName: calcMinCityName,
      regionsFetchedAt: items.length > 0 ? row.regionsFetchedAt.toISOString() : null,
      nationalFetchedAt: row.nationalFetchedAt?.toISOString() ?? null,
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
    latestRegionsAt: latestRegionsMs > 0 ? new Date(latestRegionsMs).toISOString() : null,
    latestNationalAt: latestNationalMs > 0 ? new Date(latestNationalMs).toISOString() : null,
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
          nationalPower: true,
          minProvincePower: true,
          minProvinceName: true,
          minCityPower: true,
          minCityName: true,
          regionsJson: true,
          regionsFetchedAt: true,
          nationalFetchedAt: true,
        },
      }),
    ]);
    return buildEntries(heroes, cacheRows);
  });
}

/** GET: 全英雄战力排行榜（读取本地 SQLite 缓存，毫秒级响应） */
export async function GET(req: Request) {
  try {
    const { searchParams } = new URL(req.url);
    const parsed = schema.parse({
      zone: searchParams.get("zone") || "aqq",
      level: searchParams.get("level") || "province",
      province: searchParams.get("province") || undefined,
      city: searchParams.get("city") || undefined,
      sort: searchParams.get("sort") || "desc",
      q: searchParams.get("q") || undefined,
    });

    const dataset = await getZoneDataset(parsed.zone);
    const provinceFilter = parsed.province?.trim() || "";
    const cityFilter = parsed.city?.trim() || "";
    const cities = provinceFilter ? dataset.citiesByProvince[provinceFilter] || [] : [];

    const allowedHeroIds = parsed.q
      ? new Set(
          filterHeroesByQuery(
            dataset.entries.map((e) => e.hero),
            parsed.q,
          ).map((h) => h.ename),
        )
      : null;

    const scored: {
      hero: HeroMeta;
      power: number;
      regionLabel: string;
      nationalPower: number | null;
      minProvincePower: number | null;
      minProvinceName: string | null;
      minCityPower: number | null;
      minCityName: string | null;
      updatedAt: string | null;
    }[] = [];

    for (const entry of dataset.entries) {
      if (allowedHeroIds && !allowedHeroIds.has(entry.hero.ename)) continue;

      let power: number | null = null;
      let regionLabel = "";
      let updatedAt: string | null = entry.regionsFetchedAt;

      if (parsed.level === "national") {
        power = entry.nationalPower;
        regionLabel = "全国前 100";
        updatedAt = entry.nationalFetchedAt ?? entry.regionsFetchedAt;
      } else if (parsed.level === "province") {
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
        nationalPower: entry.nationalPower,
        minProvincePower: entry.minProvincePower,
        minProvinceName: entry.minProvinceName,
        minCityPower: entry.minCityPower,
        minCityName: entry.minCityName,
        updatedAt,
      });
    }

    scored.sort((a, b) =>
      parsed.sort === "asc"
        ? a.power - b.power || a.hero.name.localeCompare(b.hero.name, "zh-CN")
        : b.power - a.power || a.hero.name.localeCompare(b.hero.name, "zh-CN"),
    );

    const rows = scored.map((item, idx) => ({
      rank: idx + 1,
      ...item,
    }));

    return jsonOk({
      zone: parsed.zone,
      level: parsed.level,
      province: provinceFilter,
      city: cityFilter,
      sort: parsed.sort,
      totalHeroes: dataset.totalHeroes,
      coveredRegions: dataset.coveredRegions,
      coveredNational: dataset.coveredNational,
      latestRegionsAt: dataset.latestRegionsAt,
      latestNationalAt: dataset.latestNationalAt,
      provinces: dataset.provinces,
      cities,
      rows,
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
