/** 王者营地直连英雄战力查询：省标 / 市标（/game/honor/districts）+ 小国标（34 省 /game/honor/ranklist 汇总） */

import {
  CampApiError,
  getHonorDistricts,
  getHonorRankList,
} from "@/lib/camp/camp-api";
import { getCampAuthStatus } from "@/lib/camp/auth-store";
import { fetchOfficialHeroList } from "@/lib/camp/hero-list";
import { prisma } from "@/lib/db";

export const POWER_ZONES_LIST = ["aqq", "awx", "iqq", "iwx"] as const;
export type PowerZone = (typeof POWER_ZONES_LIST)[number];

export type HeroMeta = {
  name: string;
  title: string;
  ename: string;
  avatar: string;
};

export type RankItem = {
  address: string;
  province?: string;
  level: "province" | "city";
  adcode?: string;
  rank: number;
};

export type HeroPowerLevel = "national" | "province" | "city";

export type HeroPowerMinima = Record<HeroPowerLevel, number | null>;

export type HeroPowerCapture = {
  minima: HeroPowerMinima;
  provincePowers: Record<string, number>;
};

export type PowerQueryResult = {
  hero: HeroMeta;
  zone: { code: PowerZone; system: string; platform: string };
  list: RankItem[];
  nationalPower: number | null;
  regionsFetchedAt: string;
  nationalFetchedAt: string | null;
  updatedAt: string | null;
  refreshCooldown: number;
  cached: { regions: boolean; national: boolean };
};

export class HeroPowerApiError extends Error {
  status: number;
  code: "invalid" | "not_found" | "rate_limit" | "config" | "upstream";
  retryAfter?: number;
  constructor(
    message: string,
    code: HeroPowerApiError["code"],
    status = 502,
    retryAfter?: number,
  ) {
    super(message);
    this.code = code;
    this.status = status;
    this.retryAfter = retryAfter;
  }
}

const ZONE_META: Record<
  PowerZone,
  { areaId: number; system: string; platform: string; label: string }
> = {
  aqq: { areaId: 1, system: "安卓", platform: "QQ", label: "安卓 QQ" },
  iqq: { areaId: 2, system: "iOS", platform: "QQ", label: "iOS QQ" },
  awx: { areaId: 3, system: "安卓", platform: "微信", label: "安卓 微信" },
  iwx: { areaId: 4, system: "iOS", platform: "微信", label: "iOS 微信" },
};

export function getZoneLabel(zone: PowerZone) {
  return ZONE_META[zone].label;
}

function readPositiveInt(value: string | undefined, fallback: number, min = 0) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
  return Math.max(min, Math.round(parsed));
}

export function getHeroPowerRegionsTtlSeconds() {
  return readPositiveInt(process.env.HERO_POWER_REGIONS_TTL_SECONDS, 300, 10);
}

export function getHeroPowerNationalTtlSeconds() {
  return readPositiveInt(process.env.HERO_POWER_NATIONAL_TTL_SECONDS, 1800, 60);
}

export function getHeroPowerRefreshCooldownSeconds() {
  return readPositiveInt(process.env.HERO_POWER_REFRESH_COOLDOWN_SECONDS, 300, 0);
}

function getHeroPowerNationalDelayMs() {
  return readPositiveInt(process.env.HERO_POWER_NATIONAL_DELAY_MS, 150, 0);
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function mapCampError(err: unknown): HeroPowerApiError {
  if (err instanceof HeroPowerApiError) return err;
  if (err instanceof CampApiError) {
    if (err.code === "auth") {
      return new HeroPowerApiError(
        err.message || "营地登录态已失效，请在管理后台重新扫码登录",
        "config",
        401,
      );
    }
    if (err.code === "rate_limit") {
      return new HeroPowerApiError(err.message || "请求过于频繁，请稍后重试", "rate_limit", 429);
    }
    if (err.code === "not_found") {
      return new HeroPowerApiError(err.message || "未找到该英雄战力数据", "not_found", 404);
    }
    return new HeroPowerApiError(err.message || "营地战力接口请求失败", "upstream", 502);
  }
  return new HeroPowerApiError(
    err instanceof Error ? err.message : "营地战力接口请求失败",
    "upstream",
    502,
  );
}

export type RegionSummary = {
  minProvincePower: number | null;
  minProvinceName: string | null;
  minCityPower: number | null;
  minCityName: string | null;
  provincePowers: Record<string, number>;
  provinceAdcodes: number[];
};

export function summarizeRegionList(list: RankItem[]): RegionSummary {
  let minProvincePower: number | null = null;
  let minProvinceName: string | null = null;
  let minCityPower: number | null = null;
  let minCityName: string | null = null;
  const provincePowers: Record<string, number> = {};
  const provinceAdcodes: number[] = [];

  for (const item of list) {
    const value = Number(item.rank);
    if (!Number.isFinite(value) || value <= 0) continue;

    if (item.level === "province") {
      const province = item.address.trim();
      if (province) {
        provincePowers[province] =
          provincePowers[province] == null
            ? value
            : Math.min(provincePowers[province], value);
      }
      if (item.adcode) {
        const adcodeNum = Number(item.adcode);
        if (Number.isFinite(adcodeNum) && adcodeNum > 0) {
          provinceAdcodes.push(adcodeNum);
        }
      }
      if (minProvincePower == null || value < minProvincePower) {
        minProvincePower = value;
        minProvinceName = province || null;
      }
    } else if (item.level === "city") {
      if (minCityPower == null || value < minCityPower) {
        minCityPower = value;
        minCityName = item.address.trim() || null;
      }
    }
  }

  return {
    minProvincePower,
    minProvinceName,
    minCityPower,
    minCityName,
    provincePowers,
    provinceAdcodes,
  };
}

/**
 * 提取监测曲线快照：小国标、分省省标、以及全国最低市标。
 */
export function extractHeroPowerCapture(result: PowerQueryResult): HeroPowerCapture {
  const summary = summarizeRegionList(result.list);
  return {
    minima: {
      national: result.nationalPower,
      province: summary.minProvincePower,
      city: summary.minCityPower,
    },
    provincePowers: summary.provincePowers,
  };
}

export function extractHeroPowerMinima(result: PowerQueryResult): HeroPowerMinima {
  return extractHeroPowerCapture(result).minima;
}

export async function fetchHeroList(): Promise<HeroMeta[]> {
  return fetchOfficialHeroList();
}

async function resolveHeroMeta(opts: { hero?: string; heroId?: string }): Promise<HeroMeta> {
  const heroId = opts.heroId?.trim();
  const hero = opts.hero?.trim();
  const heroes = await fetchOfficialHeroList();

  if (heroId) {
    const found = heroes.find((h) => h.ename === heroId);
    if (found) return found;
    if (/^\d+$/.test(heroId)) {
      return {
        ename: heroId,
        name: hero || `英雄${heroId}`,
        title: "",
        avatar: `https://game.gtimg.cn/images/yxzj/img201606/heroimg/${heroId}/${heroId}.jpg`,
      };
    }
  }

  if (hero) {
    const lower = hero.toLowerCase();
    const found =
      heroes.find((h) => h.name === hero || h.ename === hero) ||
      heroes.find((h) => h.name.toLowerCase() === lower);
    if (found) return found;
  }

  throw new HeroPowerApiError("未找到该英雄", "not_found", 404);
}

type DistrictNode = {
  adcode?: number | string;
  shortName?: string;
  fullName?: string;
  lowestRankScore?: number | string;
  list?: DistrictNode[];
};

function parseDistrictsResponse(payload: Record<string, unknown>): {
  list: RankItem[];
  provinceAdcodes: number[];
} {
  const data = (payload.data || payload) as { list?: DistrictNode[] };
  const provinces = Array.isArray(data?.list) ? data.list : [];
  const list: RankItem[] = [];
  const provinceAdcodes: number[] = [];

  for (const prov of provinces) {
    const provAdcode = Number(prov?.adcode);
    const provName = String(prov?.shortName || prov?.fullName || "").trim();
    const provScore = Number(prov?.lowestRankScore);
    if (Number.isFinite(provAdcode) && provAdcode > 0) {
      provinceAdcodes.push(provAdcode);
      if (provName && Number.isFinite(provScore) && provScore > 0) {
        list.push({
          address: provName,
          level: "province",
          adcode: String(provAdcode),
          rank: Math.round(provScore),
        });
      }
    }

    const children = Array.isArray(prov?.list) ? prov.list : [];
    for (const child of children) {
      const childAdcode = Number(child?.adcode);
      const childName = String(child?.shortName || child?.fullName || "").trim();
      const childScore = Number(child?.lowestRankScore);
      if (!Number.isFinite(childAdcode) || childAdcode <= 0 || !childName) continue;
      // 过滤直辖市下辖区和省直辖县，仅保留地级市（adcode 末尾 00 或自身含下级区县）
      const hasSub = Array.isArray(child.list) && child.list.length > 0;
      const isCity = childAdcode % 100 === 0 || hasSub;
      if (!isCity) continue;
      if (!Number.isFinite(childScore) || childScore <= 0) continue;

      list.push({
        address: childName,
        province: provName || undefined,
        level: "city",
        adcode: String(childAdcode),
        rank: Math.round(childScore),
      });
    }
  }

  return { list, provinceAdcodes };
}

export function parseCachedRegions(json: string): RankItem[] {
  try {
    const parsed = JSON.parse(json) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map((item) => {
        if (!item || typeof item !== "object") return null;
        const row = item as Record<string, unknown>;
        const address = String(row.address || "").trim();
        const level = row.level === "province" || row.level === "city" ? row.level : null;
        const rank = Number(row.rank);
        if (!address || !level || !Number.isFinite(rank) || rank <= 0) return null;
        return {
          address,
          ...(row.province ? { province: String(row.province) } : {}),
          level,
          ...(row.adcode != null ? { adcode: String(row.adcode) } : {}),
          rank: Math.round(rank),
        } satisfies RankItem;
      })
      .filter((x): x is RankItem => Boolean(x));
  } catch {
    return [];
  }
}

type RankListRow = {
  rankNo?: number | string;
  rankValue?: number | string;
  isHide?: boolean;
  roleId?: string | number;
  serverId?: string | number;
};

type NationalMergeResult = {
  nationalPower: number | null;
  updatedAt: Date | null;
};

/**
 * 合并 34 省前 100 名计算精确小国标门槛（第 100 名战力）。
 * 注意：isHide=true 的玩家 roleId/userId 为空且 serverId=0，必须逐条保留，切勿合并去重。
 */
async function fetchNationalPower(
  heroNum: number,
  areaId: number,
  provinceAdcodes: number[],
  opts?: { concurrency?: number; delayMs?: number },
): Promise<NationalMergeResult> {
  if (provinceAdcodes.length === 0) {
    return { nationalPower: null, updatedAt: null };
  }

  const availableCount = getCampAuthStatus().availableCount;
  const defaultConcurrency = Math.max(1, Math.min(4, Math.floor(availableCount / 2) || 1));
  const concurrency = Math.max(
    1,
    Math.min(opts?.concurrency ?? defaultConcurrency, defaultConcurrency),
  );
  const delayMs = opts?.delayMs ?? getHeroPowerNationalDelayMs();

  let cursor = 0;
  let abortedError: CampApiError | null = null;
  let failedCount = 0;
  let maxUpdateSec = 0;

  const visibleScores = new Map<string, number>();
  const hiddenScores: number[] = [];

  const worker = async () => {
    while (!abortedError) {
      const idx = cursor;
      cursor += 1;
      if (idx >= provinceAdcodes.length) return;
      const adcode = provinceAdcodes[idx];

      if (idx >= concurrency && delayMs > 0) {
        await sleep(delayMs);
      }
      if (abortedError) return;

      let res: Record<string, unknown> | null = null;
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          res = await getHonorRankList({ heroId: heroNum, areaId, adcode });
          break;
        } catch (err) {
          if (err instanceof CampApiError && (err.code === "auth" || err.code === "rate_limit")) {
            abortedError = err;
            return;
          }
          if (attempt === 0) {
            await sleep(400);
          }
        }
      }

      if (!res) {
        failedCount += 1;
        continue;
      }

      const data = (res.data || res) as { list?: RankListRow[]; updateTime?: string | number };
      const updateSec = Number(data?.updateTime);
      if (Number.isFinite(updateSec) && updateSec > maxUpdateSec) {
        maxUpdateSec = updateSec;
      }

      const rows = Array.isArray(data?.list) ? data.list : [];
      for (const row of rows) {
        const val = Number(row?.rankValue);
        if (!Number.isFinite(val) || val <= 0) continue;
        const roleId = row?.roleId != null ? String(row.roleId).trim() : "";
        if (row?.isHide || !roleId || roleId === "0") {
          hiddenScores.push(Math.round(val));
        } else {
          const key = `${roleId}|${row?.serverId ?? ""}`;
          const prev = visibleScores.get(key);
          if (prev == null || val > prev) {
            visibleScores.set(key, Math.round(val));
          }
        }
      }
    }
  };

  await Promise.all(
    Array.from({ length: Math.min(concurrency, provinceAdcodes.length) }, () => worker()),
  );

  if (abortedError) {
    throw abortedError;
  }

  // 必须全部省份都拉取成功才计算小国标，避免因漏省导致门槛偏低
  if (failedCount > 0) {
    return {
      nationalPower: null,
      updatedAt: maxUpdateSec > 0 ? new Date(maxUpdateSec * 1000) : null,
    };
  }

  const allScores = [...visibleScores.values(), ...hiddenScores].sort((a, b) => b - a);
  const nationalPower =
    allScores.length >= 100
      ? allScores[99]
      : allScores.length > 0
        ? allScores[allScores.length - 1]
        : null;

  return {
    nationalPower,
    updatedAt: maxUpdateSec > 0 ? new Date(maxUpdateSec * 1000) : null,
  };
}

/** 刷新单个英雄 + 区服的省/市标数据，写入 HeroPowerCache，可选记录小时快照 */
export async function refreshHeroPowerRegions(
  heroMeta: HeroMeta,
  zone: PowerZone,
  opts?: { recordSnapshot?: boolean },
) {
  const zoneMeta = ZONE_META[zone];
  const heroId = heroMeta.ename;
  const heroNum = Number(heroId);
  if (!Number.isFinite(heroNum) || heroNum <= 0) {
    throw new HeroPowerApiError("英雄 ID 无效", "invalid", 400);
  }

  let parsed: { list: RankItem[]; provinceAdcodes: number[] };
  try {
    const districtsRes = await getHonorDistricts({
      heroId: heroNum,
      areaId: zoneMeta.areaId,
      includeMinScore: true,
    });
    parsed = parseDistrictsResponse(districtsRes as Record<string, unknown>);
  } catch (err) {
    throw mapCampError(err);
  }

  if (parsed.list.length === 0) {
    throw new HeroPowerApiError("营地未返回有效的省市战力数据", "upstream", 502);
  }

  const summary = summarizeRegionList(parsed.list);
  const fetchedAt = new Date();
  const regionsJson = JSON.stringify(parsed.list);

  await prisma.heroPowerCache.upsert({
    where: { heroId_zone: { heroId, zone } },
    create: {
      heroId,
      heroName: heroMeta.name,
      heroAvatar: heroMeta.avatar,
      zone,
      regionsJson,
      regionsFetchedAt: fetchedAt,
      minProvincePower: summary.minProvincePower,
      minProvinceName: summary.minProvinceName,
      minCityPower: summary.minCityPower,
      minCityName: summary.minCityName,
    },
    update: {
      heroName: heroMeta.name,
      heroAvatar: heroMeta.avatar,
      regionsJson,
      regionsFetchedAt: fetchedAt,
      minProvincePower: summary.minProvincePower,
      minProvinceName: summary.minProvinceName,
      minCityPower: summary.minCityPower,
      minCityName: summary.minCityName,
    },
  });

  if (opts?.recordSnapshot && Object.keys(summary.provincePowers).length > 0) {
    await prisma.heroPowerRegionSnapshot.create({
      data: {
        heroId,
        zone,
        recordedAt: fetchedAt,
        provincePowersJson: JSON.stringify(summary.provincePowers),
        provincePower: summary.minProvincePower,
        cityPower: summary.minCityPower,
        nationalPower: null,
      },
    });
  }

  return {
    list: parsed.list,
    provinceAdcodes: parsed.provinceAdcodes,
    provincePowers: summary.provincePowers,
    minProvincePower: summary.minProvincePower,
    minCityPower: summary.minCityPower,
    fetchedAt,
  };
}

async function attachNationalToRecentSnapshot(
  heroId: string,
  zone: PowerZone,
  nationalPower: number,
) {
  const cutoff = new Date(Date.now() - 90 * 60 * 1000);
  const latest = await prisma.heroPowerRegionSnapshot.findFirst({
    where: { heroId, zone, recordedAt: { gte: cutoff } },
    orderBy: { recordedAt: "desc" },
    select: { id: true },
  });
  if (!latest) return;
  await prisma.heroPowerRegionSnapshot.update({
    where: { id: latest.id },
    data: { nationalPower },
  });
}

/** 刷新单个英雄 + 区服的小国标数据，更新 HeroPowerCache，可选挂接到近期快照 */
export async function refreshHeroPowerNational(
  heroMeta: HeroMeta,
  zone: PowerZone,
  opts?: {
    provinceAdcodes?: number[];
    concurrency?: number;
    delayMs?: number;
    attachToSnapshot?: boolean;
  },
) {
  const zoneMeta = ZONE_META[zone];
  const heroId = heroMeta.ename;
  const heroNum = Number(heroId);
  if (!Number.isFinite(heroNum) || heroNum <= 0) {
    throw new HeroPowerApiError("英雄 ID 无效", "invalid", 400);
  }

  let provinceAdcodes = opts?.provinceAdcodes ?? [];
  if (provinceAdcodes.length === 0) {
    const existing = await prisma.heroPowerCache.findUnique({
      where: { heroId_zone: { heroId, zone } },
      select: { regionsJson: true },
    });
    if (existing?.regionsJson) {
      provinceAdcodes = summarizeRegionList(parseCachedRegions(existing.regionsJson)).provinceAdcodes;
    }
  }
  if (provinceAdcodes.length === 0) {
    const refreshed = await refreshHeroPowerRegions(heroMeta, zone);
    provinceAdcodes = refreshed.provinceAdcodes;
  }

  let merged: NationalMergeResult;
  try {
    merged = await fetchNationalPower(heroNum, zoneMeta.areaId, provinceAdcodes, {
      concurrency: opts?.concurrency,
      delayMs: opts?.delayMs,
    });
  } catch (err) {
    throw mapCampError(err);
  }

  const fetchedAt = new Date();
  if (merged.nationalPower != null) {
    const updatedAt = merged.updatedAt ?? fetchedAt;
    await prisma.heroPowerCache.updateMany({
      where: { heroId, zone },
      data: {
        heroName: heroMeta.name,
        heroAvatar: heroMeta.avatar,
        nationalPower: merged.nationalPower,
        nationalUpdatedAt: updatedAt,
        nationalFetchedAt: fetchedAt,
      },
    });
    if (opts?.attachToSnapshot !== false) {
      await attachNationalToRecentSnapshot(heroId, zone, merged.nationalPower).catch(() => undefined);
    }
    return { nationalPower: merged.nationalPower, updatedAt, fetchedAt };
  }

  return { nationalPower: null, updatedAt: merged.updatedAt, fetchedAt: null };
}

const globalForHeroPower = globalThis as unknown as {
  __wzryHeroPowerInflight?: Map<string, Promise<PowerQueryResult>>;
};

function getInflightMap() {
  if (!globalForHeroPower.__wzryHeroPowerInflight) {
    globalForHeroPower.__wzryHeroPowerInflight = new Map<string, Promise<PowerQueryResult>>();
  }
  return globalForHeroPower.__wzryHeroPowerInflight;
}

export async function queryHeroPower(opts: {
  hero?: string;
  heroId?: string;
  zone: PowerZone;
  forceRefresh?: boolean;
  ignoreCooldown?: boolean;
}): Promise<PowerQueryResult> {
  const heroInput = opts.hero?.trim();
  const heroIdInput = opts.heroId?.trim();
  if (!heroInput && !heroIdInput) {
    throw new HeroPowerApiError("请指定英雄名称或 ID", "invalid", 400);
  }

  const zone = opts.zone;
  if (!(zone in ZONE_META)) {
    throw new HeroPowerApiError("区服无效，请选择 aqq / awx / iqq / iwx", "invalid", 400);
  }
  const zoneMeta = ZONE_META[zone];

  const heroMeta = await resolveHeroMeta({ hero: heroInput, heroId: heroIdInput });
  const heroId = heroMeta.ename;
  const heroNum = Number(heroId);
  if (!Number.isFinite(heroNum) || heroNum <= 0) {
    throw new HeroPowerApiError("英雄 ID 无效", "invalid", 400);
  }

  const regionsTtlMs = getHeroPowerRegionsTtlSeconds() * 1000;
  const nationalTtlMs = getHeroPowerNationalTtlSeconds() * 1000;
  const refreshCooldownSec = getHeroPowerRefreshCooldownSeconds();

  const existing = await prisma.heroPowerCache.findUnique({
    where: { heroId_zone: { heroId, zone } },
  });

  const now = Date.now();
  if (opts.forceRefresh && !opts.ignoreCooldown && refreshCooldownSec > 0 && existing) {
    const lastFetchedMs = Math.max(
      existing.regionsFetchedAt.getTime(),
      existing.nationalFetchedAt?.getTime() ?? 0,
    );
    const elapsedSec = Math.floor((now - lastFetchedMs) / 1000);
    if (elapsedSec < refreshCooldownSec) {
      const retryAfter = refreshCooldownSec - elapsedSec;
      throw new HeroPowerApiError(
        `刷新过于频繁，请 ${retryAfter} 秒后再试`,
        "rate_limit",
        429,
        retryAfter,
      );
    }
  }

  const cachedList = existing ? parseCachedRegions(existing.regionsJson) : [];
  const needRegions =
    Boolean(opts.forceRefresh) ||
    !existing ||
    cachedList.length === 0 ||
    now - existing.regionsFetchedAt.getTime() >= regionsTtlMs;
  const needNational =
    Boolean(opts.forceRefresh) ||
    !existing ||
    !existing.nationalFetchedAt ||
    existing.nationalPower == null ||
    now - existing.nationalFetchedAt.getTime() >= nationalTtlMs;

  if (!needRegions && !needNational && existing) {
    return {
      hero: heroMeta,
      zone: { code: zone, system: zoneMeta.system, platform: zoneMeta.platform },
      list: cachedList,
      nationalPower: existing.nationalPower,
      regionsFetchedAt: existing.regionsFetchedAt.toISOString(),
      nationalFetchedAt: existing.nationalFetchedAt?.toISOString() ?? null,
      updatedAt: existing.nationalUpdatedAt?.toISOString() ?? null,
      refreshCooldown: refreshCooldownSec,
      cached: { regions: true, national: true },
    };
  }

  const inflightKey = `${heroId}:${zone}:${needRegions ? 1 : 0}:${needNational ? 1 : 0}`;
  const inflight = getInflightMap();
  const running = inflight.get(inflightKey);
  if (running) return running;

  const task = (async (): Promise<PowerQueryResult> => {
    let nextList = cachedList;
    let nextRegionsFetchedAt = existing?.regionsFetchedAt ?? new Date();
    let regionsFromCache = !needRegions;
    let provinceAdcodes = summarizeRegionList(cachedList).provinceAdcodes;

    // 需要刷新省/市标，或缓存缺少省份 adcode 列表以拉取小国标时，调用一次 districts
    if (needRegions || (needNational && provinceAdcodes.length === 0)) {
      try {
        const refreshed = await refreshHeroPowerRegions(heroMeta, zone);
        nextList = refreshed.list;
        provinceAdcodes = refreshed.provinceAdcodes;
        nextRegionsFetchedAt = refreshed.fetchedAt;
        regionsFromCache = false;
      } catch (err) {
        if (existing && cachedList.length > 0 && !opts.forceRefresh) {
          nextList = cachedList;
          nextRegionsFetchedAt = existing.regionsFetchedAt;
          regionsFromCache = true;
        } else {
          throw mapCampError(err);
        }
      }
    }

    let nextNationalPower = existing?.nationalPower ?? null;
    let nextNationalFetchedAt = existing?.nationalFetchedAt ?? null;
    let nextNationalUpdatedAt = existing?.nationalUpdatedAt ?? null;
    let nationalFromCache = !needNational;

    if (needNational) {
      try {
        const merged = await fetchNationalPower(heroNum, zoneMeta.areaId, provinceAdcodes);
        if (merged.nationalPower != null) {
          nextNationalPower = merged.nationalPower;
          nextNationalFetchedAt = new Date();
          nextNationalUpdatedAt = merged.updatedAt ?? nextNationalFetchedAt;
          nationalFromCache = false;
          await attachNationalToRecentSnapshot(heroId, zone, merged.nationalPower).catch(
            () => undefined,
          );
        } else if (existing?.nationalPower != null) {
          nationalFromCache = true;
        }
      } catch (err) {
        // 省/市标已拿到时，小国标偶发失败/频控不阻断整页展示
        if (nextList.length === 0) {
          throw mapCampError(err);
        }
        console.warn("[hero-power] 小国标汇总失败，回退缓存", err);
        nationalFromCache = existing?.nationalPower != null;
      }
    }

    const summary = summarizeRegionList(nextList);
    await prisma.heroPowerCache.upsert({
      where: { heroId_zone: { heroId, zone } },
      create: {
        heroId,
        heroName: heroMeta.name,
        heroAvatar: heroMeta.avatar,
        zone,
        regionsJson: JSON.stringify(nextList),
        regionsFetchedAt: nextRegionsFetchedAt,
        minProvincePower: summary.minProvincePower,
        minProvinceName: summary.minProvinceName,
        minCityPower: summary.minCityPower,
        minCityName: summary.minCityName,
        nationalPower: nextNationalPower,
        nationalFetchedAt: nextNationalFetchedAt,
        nationalUpdatedAt: nextNationalUpdatedAt,
      },
      update: {
        heroName: heroMeta.name,
        heroAvatar: heroMeta.avatar,
        regionsJson: JSON.stringify(nextList),
        regionsFetchedAt: nextRegionsFetchedAt,
        minProvincePower: summary.minProvincePower,
        minProvinceName: summary.minProvinceName,
        minCityPower: summary.minCityPower,
        minCityName: summary.minCityName,
        nationalPower: nextNationalPower,
        nationalFetchedAt: nextNationalFetchedAt,
        nationalUpdatedAt: nextNationalUpdatedAt,
      },
    });

    return {
      hero: heroMeta,
      zone: { code: zone, system: zoneMeta.system, platform: zoneMeta.platform },
      list: nextList,
      nationalPower: nextNationalPower,
      regionsFetchedAt: nextRegionsFetchedAt.toISOString(),
      nationalFetchedAt: nextNationalFetchedAt?.toISOString() ?? null,
      updatedAt: nextNationalUpdatedAt?.toISOString() ?? null,
      refreshCooldown: refreshCooldownSec,
      cached: { regions: regionsFromCache, national: nationalFromCache },
    };
  })().finally(() => {
    inflight.delete(inflightKey);
  });

  inflight.set(inflightKey, task);
  return task;
}
