/** 王者营地直连英雄战力查询：省标 / 市标（/game/honor/districts）+ 小国标（adcode=1561）/ 大国标（adcode=156） */

import {
  CampApiError,
  getHonorDistricts,
  getHonorRankList,
  getHonorRankListCircuitStatus,
} from "@/lib/camp/camp-api";
import { fetchOfficialHeroList } from "@/lib/camp/hero-list";
import { prisma } from "@/lib/db";
import {
  computeProvinceMedian,
  findAnomalousProvinces,
  isAnomalousProvinceRank,
} from "@/lib/hero-power-anomaly";
import {
  onHeroPowerGrandNationalCaptured,
  onHeroPowerNationalCaptured,
  onHeroPowerRegionsCaptured,
} from "@/lib/hero-power-settlement";
import { invalidateCache } from "@/lib/ttl-cache";

/** 营地国服最强榜（大国标前 10）虚拟 adcode */
export const NATIONAL_TOP10_ADCODE = 156;
/** 营地全国百强榜（小国标前 100）虚拟 adcode */
export const NATIONAL_TOP100_ADCODE = 1561;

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
  verifiedAt?: string;
  rawDistrictRank?: number;
};

export type HeroPowerLevel = "grand_national" | "national" | "province" | "city";

export type HeroPowerMinima = Record<HeroPowerLevel, number | null>;

export type HeroPowerCapture = {
  minima: HeroPowerMinima;
  provincePowers: Record<string, number>;
};

export type PowerQueryResult = {
  hero: HeroMeta;
  zone: { code: PowerZone; system: string; platform: string };
  list: RankItem[];
  grandNationalPower: number | null;
  nationalPower: number | null;
  regionsFetchedAt: string;
  grandNationalFetchedAt: string | null;
  grandNationalUpdatedAt: string | null;
  nationalFetchedAt: string | null;
  updatedAt: string | null;
  refreshCooldown: number;
  cached: { regions: boolean; national: boolean; grandNational: boolean };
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
  return readPositiveInt(process.env.HERO_POWER_NATIONAL_TTL_SECONDS, 600, 60);
}

export function getHeroPowerGrandNationalTtlSeconds() {
  return readPositiveInt(process.env.HERO_POWER_GRAND_NATIONAL_TTL_SECONDS, 600, 60);
}

export function getHeroPowerRefreshCooldownSeconds() {
  return readPositiveInt(process.env.HERO_POWER_REFRESH_COOLDOWN_SECONDS, 300, 0);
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
  minCityProvinceName: string | null;
  provincePowers: Record<string, number>;
  cityPowers: Record<string, Record<string, number>>;
};

export function summarizeRegionList(list: RankItem[]): RegionSummary {
  let minProvincePower: number | null = null;
  let minProvinceName: string | null = null;
  let minCityPower: number | null = null;
  let minCityName: string | null = null;
  let minCityProvinceName: string | null = null;
  const provincePowers: Record<string, number> = {};
  const cityPowers: Record<string, Record<string, number>> = {};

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
      if (minProvincePower == null || value < minProvincePower) {
        minProvincePower = value;
        minProvinceName = province || null;
      }
    } else if (item.level === "city") {
      const city = item.address.trim();
      const prov = item.province?.trim() || "";
      if (prov && city) {
        if (!cityPowers[prov]) cityPowers[prov] = {};
        cityPowers[prov][city] =
          cityPowers[prov][city] == null ? value : Math.min(cityPowers[prov][city], value);
      }
      if (minCityPower == null || value < minCityPower) {
        minCityPower = value;
        minCityName = city || null;
        minCityProvinceName = prov || null;
      }
    }
  }

  return {
    minProvincePower,
    minProvinceName,
    minCityPower,
    minCityName,
    minCityProvinceName,
    provincePowers,
    cityPowers,
  };
}

/**
 * 提取监测曲线快照：大国标、小国标、分省省标、以及全国最低市标。
 */
export function extractHeroPowerCapture(result: PowerQueryResult): HeroPowerCapture {
  const summary = summarizeRegionList(result.list);
  return {
    minima: {
      grand_national: result.grandNationalPower,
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

function parseDistrictsResponse(payload: Record<string, unknown>): RankItem[] {
  const data = (payload.data || payload) as { list?: DistrictNode[] };
  const provinces = Array.isArray(data?.list) ? data.list : [];
  const list: RankItem[] = [];

  for (const prov of provinces) {
    const provAdcode = Number(prov?.adcode);
    const provName = String(prov?.shortName || prov?.fullName || "").trim();
    const provScore = Number(prov?.lowestRankScore);
    if (Number.isFinite(provAdcode) && provAdcode > 0) {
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

  return list;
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
        const rawDistrictRank = Number(row.rawDistrictRank);
        const verifiedAt =
          typeof row.verifiedAt === "string" && row.verifiedAt.trim()
            ? row.verifiedAt.trim()
            : undefined;
        return {
          address,
          ...(row.province ? { province: String(row.province) } : {}),
          level,
          ...(row.adcode != null ? { adcode: String(row.adcode) } : {}),
          rank: Math.round(rank),
          ...(verifiedAt ? { verifiedAt } : {}),
          ...(Number.isFinite(rawDistrictRank) && rawDistrictRank > 0
            ? { rawDistrictRank: Math.round(rawDistrictRank) }
            : {}),
        } satisfies RankItem;
      })
      .filter((x): x is RankItem => Boolean(x));
  } catch {
    return [];
  }
}

const CST_OFFSET_MS = 8 * 60 * 60 * 1000;
const FIVE_HOURS_MS = 5 * 60 * 60 * 1000;
const THREE_HOURS_MS = 3 * 60 * 60 * 1000;
const CALIBRATE_SKIP_VERIFIED_MS = 6 * 60 * 60 * 1000;
const MERGE_RECENT_MANUAL_KEEP_MS = 30 * 60 * 1000;
const MANUAL_CALIBRATE_COOLDOWN_MS = 60 * 1000;

/** 返回最近一次周一 05:00 CST（<= now）对应的 UTC 时间 */
export function getCurrentWeekResetBoundaryUtc(now = new Date()): Date {
  // 把周一 05:00 CST 对齐到 UTC 周一 00:00：+8h - 5h = +3h
  const shifted = new Date(now.getTime() + CST_OFFSET_MS - FIVE_HOURS_MS);
  const day = shifted.getUTCDay();
  const daysSinceMonday = (day + 6) % 7;
  const mondayUtc = Date.UTC(
    shifted.getUTCFullYear(),
    shifted.getUTCMonth(),
    shifted.getUTCDate() - daysSinceMonday,
  );
  return new Date(mondayUtc - THREE_HOURS_MS);
}

/**
 * 合并 districts 刷新结果与同周内已由 ranklist 校验的省标：
 * 跨周一 05:00 CST 后旧校验自动失效；同周内只要 districts 仍返回异常低值、仍停留在校验前旧值（rawDistrictRank），
 * 或 30 分钟内刚手动校验，就持续保留更高实时校验值避免闪回；若 districts 已追平该分数则保留 verifiedAt。
 */
export function mergeVerifiedProvinces(
  freshList: RankItem[],
  prevList: RankItem[],
  fetchedAt: Date,
): RankItem[] {
  const prevMap = new Map<string, RankItem>();
  for (const item of prevList) {
    if (item.level !== "province" || !item.verifiedAt) continue;
    const key = item.adcode || item.address;
    if (key) prevMap.set(key, item);
  }
  if (prevMap.size === 0) return freshList;

  const weekResetMs = getCurrentWeekResetBoundaryUtc(fetchedAt).getTime();
  const fetchedMs = fetchedAt.getTime();
  const freshMedian = computeProvinceMedian(freshList);

  return freshList.map((item) => {
    if (item.level !== "province") return item;
    const prevItem = prevMap.get(item.adcode || item.address);
    if (!prevItem?.verifiedAt) return item;
    const prevVerifiedMs = Date.parse(prevItem.verifiedAt);
    if (!Number.isFinite(prevVerifiedMs) || prevVerifiedMs < weekResetMs) {
      return item;
    }
    const ageMs = fetchedMs - prevVerifiedMs;
    const keepForAnomaly =
      isAnomalousProvinceRank(item.rank, freshMedian) && prevItem.rank > item.rank;
    const keepForStaleDistrict =
      prevItem.rawDistrictRank != null &&
      item.rank === prevItem.rawDistrictRank &&
      prevItem.rank > item.rank;
    const keepForRecentManual =
      ageMs < MERGE_RECENT_MANUAL_KEEP_MS && prevItem.rank > item.rank;
    if (keepForAnomaly || keepForStaleDistrict || keepForRecentManual) {
      return {
        ...item,
        rank: prevItem.rank,
        verifiedAt: prevItem.verifiedAt,
        rawDistrictRank: item.rank,
      };
    }
    if (item.rank === prevItem.rank) {
      return {
        ...item,
        verifiedAt: prevItem.verifiedAt,
        ...(prevItem.rawDistrictRank != null
          ? { rawDistrictRank: prevItem.rawDistrictRank }
          : {}),
      };
    }
    return item;
  });
}

type RankListRow = {
  rankNo?: number | string;
  rankValue?: number | string;
  isHide?: boolean;
  roleId?: string | number;
  serverId?: string | number;
};

type RankListThresholdResult = {
  power: number | null;
  updatedAt: Date | null;
};

/**
 * 通用营地荣耀榜单阈值查询：按 adcode 拉取列表后降序取第 targetRank 名（不足则取末名）。
 */
async function fetchRankListThreshold(
  heroNum: number,
  areaId: number,
  adcode: number,
  targetRank: number,
): Promise<RankListThresholdResult> {
  let res: Record<string, unknown> | null = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      res = (await getHonorRankList({
        heroId: heroNum,
        areaId,
        adcode,
      })) as Record<string, unknown>;
      break;
    } catch (err) {
      if (err instanceof CampApiError && (err.code === "auth" || err.code === "rate_limit")) {
        throw err;
      }
      if (attempt === 0) {
        await sleep(400);
        continue;
      }
      throw err;
    }
  }

  if (!res) {
    return { power: null, updatedAt: null };
  }

  const data = (res.data || res) as { list?: RankListRow[]; updateTime?: string | number };
  const updateSec = Number(data?.updateTime);
  const updatedAt = Number.isFinite(updateSec) && updateSec > 0 ? new Date(updateSec * 1000) : null;

  const rows = Array.isArray(data?.list) ? data.list : [];
  const scores: number[] = [];
  for (const row of rows) {
    const val = Number(row?.rankValue);
    if (!Number.isFinite(val) || val <= 0) continue;
    scores.push(Math.round(val));
  }
  scores.sort((a, b) => b - a);

  const power =
    scores.length >= targetRank
      ? scores[targetRank - 1]
      : scores.length > 0
        ? scores[scores.length - 1]
        : null;

  return { power, updatedAt };
}

/** 单次直查营地全国百强榜（adcode=1561），取第 100 名作为小国标门槛。 */
async function fetchNationalPower(heroNum: number, areaId: number) {
  const res = await fetchRankListThreshold(heroNum, areaId, NATIONAL_TOP100_ADCODE, 100);
  return { nationalPower: res.power, updatedAt: res.updatedAt };
}

/** 单次直查营地国服最强榜（adcode=156），取第 10 名作为大国标门槛。 */
async function fetchGrandNationalPower(heroNum: number, areaId: number) {
  const res = await fetchRankListThreshold(heroNum, areaId, NATIONAL_TOP10_ADCODE, 10);
  return { grandNationalPower: res.power, updatedAt: res.updatedAt };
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

  let list: RankItem[];
  try {
    const districtsRes = await getHonorDistricts({
      heroId: heroNum,
      areaId: zoneMeta.areaId,
      includeMinScore: true,
    });
    list = parseDistrictsResponse(districtsRes as Record<string, unknown>);
  } catch (err) {
    throw mapCampError(err);
  }

  if (list.length === 0) {
    throw new HeroPowerApiError("营地未返回有效的省市战力数据", "upstream", 502);
  }

  const fetchedAt = new Date();
  const prevCache = await prisma.heroPowerCache.findUnique({
    where: { heroId_zone: { heroId, zone } },
    select: {
      regionsJson: true,
      regionsFetchedAt: true,
      minProvincePower: true,
      minProvinceName: true,
      minCityPower: true,
      minCityName: true,
      nationalPower: true,
      nationalFetchedAt: true,
    },
  });

  if (prevCache) {
    const prevList = parseCachedRegions(prevCache.regionsJson);
    const prevSummary = summarizeRegionList(prevList);
    list = mergeVerifiedProvinces(list, prevList, fetchedAt);
    const mergedSummary = summarizeRegionList(list);
    await onHeroPowerRegionsCaptured({
      heroId,
      zone,
      prev: {
        provincePowers: prevSummary.provincePowers,
        minProvincePower: prevCache.minProvincePower ?? prevSummary.minProvincePower,
        minProvinceName: prevCache.minProvinceName ?? prevSummary.minProvinceName,
        minCityPower: prevCache.minCityPower ?? prevSummary.minCityPower,
        minCityName: prevCache.minCityName ?? prevSummary.minCityName,
        minCityProvinceName: prevSummary.minCityProvinceName,
        cityPowers: prevSummary.cityPowers,
        fetchedAt: prevCache.regionsFetchedAt,
        nationalPower: prevCache.nationalPower,
        nationalFetchedAt: prevCache.nationalFetchedAt,
      },
      next: {
        provincePowers: mergedSummary.provincePowers,
        minProvincePower: mergedSummary.minProvincePower,
        minCityPower: mergedSummary.minCityPower,
      },
    }).catch((err) => {
      console.warn("[hero-power-settlement] region hook failed", err);
    });
  }

  const summary = summarizeRegionList(list);
  const regionsJson = JSON.stringify(list);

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
    list,
    provincePowers: summary.provincePowers,
    minProvincePower: summary.minProvincePower,
    minCityPower: summary.minCityPower,
    fetchedAt,
  };
}

async function updateRecentSnapshotProvinces(
  heroId: string,
  zone: PowerZone,
  summary: RegionSummary,
) {
  if (Object.keys(summary.provincePowers).length === 0) return;
  const cutoff = new Date(Date.now() - 90 * 60 * 1000);
  const latest = await prisma.heroPowerRegionSnapshot.findFirst({
    where: { heroId, zone, recordedAt: { gte: cutoff } },
    orderBy: { recordedAt: "desc" },
    select: { id: true },
  });
  if (!latest) return;
  await prisma.heroPowerRegionSnapshot.update({
    where: { id: latest.id },
    data: {
      provincePowersJson: JSON.stringify(summary.provincePowers),
      provincePower: summary.minProvincePower,
      cityPower: summary.minCityPower,
    },
  });
}

/**
 * 定向直查异常低值省标（ranklist 第 100 名），遇到熔断或频控立即中止，不阻断上层查询。
 */
export async function calibrateAnomalousProvincesInList(
  heroMeta: HeroMeta,
  zone: PowerZone,
  list: RankItem[],
  opts?: { maxCount?: number; delayMs?: number },
): Promise<{ calibratedCount: number; list: RankItem[] }> {
  if (getHonorRankListCircuitStatus().open) {
    return { calibratedCount: 0, list };
  }
  const heroNum = Number(heroMeta.ename);
  if (!Number.isFinite(heroNum) || heroNum <= 0) {
    return { calibratedCount: 0, list };
  }
  const zoneMeta = ZONE_META[zone];
  const maxCount = Math.max(1, Math.min(20, Math.round(opts?.maxCount ?? 5)));
  const delayMs = Math.max(0, opts?.delayMs ?? 250);

  const candidates = findAnomalousProvinces(list, {
    skipVerifiedWithinMs: CALIBRATE_SKIP_VERIFIED_MS,
  }).slice(0, maxCount);
  if (candidates.length === 0) {
    return { calibratedCount: 0, list };
  }

  const nextList = list.map((item) => ({ ...item }));
  let calibratedCount = 0;

  for (let i = 0; i < candidates.length; i++) {
    if (getHonorRankListCircuitStatus().open) break;
    if (i > 0 && delayMs > 0) await sleep(delayMs);

    const target = candidates[i];
    const adcodeNum = Number(target.adcode);
    try {
      const res = await fetchRankListThreshold(heroNum, zoneMeta.areaId, adcodeNum, 100);
      if (res.power != null && res.power > 0) {
        const idx = nextList.findIndex(
          (row) => row.level === "province" && row.adcode === target.adcode,
        );
        if (idx >= 0) {
          const current = nextList[idx];
          nextList[idx] = {
            ...current,
            rawDistrictRank: current.rawDistrictRank ?? current.rank,
            rank: res.power,
            verifiedAt: new Date().toISOString(),
          };
          calibratedCount += 1;
        }
      }
    } catch (err) {
      if (err instanceof CampApiError && (err.code === "auth" || err.code === "rate_limit")) {
        break;
      }
      console.warn(
        `[hero-power] 异常省标校验失败 hero=${heroMeta.ename} zone=${zone} adcode=${target.adcode}`,
        err,
      );
    }
  }

  return { calibratedCount, list: calibratedCount > 0 ? nextList : list };
}

/**
 * 手动或后台定向校验单个省/市战区的实时榜第 100 名，覆盖缓存并返回最新列表。
 */
export async function calibrateHeroPowerRegion(opts: {
  heroId: string;
  zone: PowerZone;
  adcode: string;
  force?: boolean;
}) {
  const zone = opts.zone;
  if (!(zone in ZONE_META)) {
    throw new HeroPowerApiError("区服无效，请选择 aqq / awx / iqq / iwx", "invalid", 400);
  }
  const adcode = opts.adcode.trim();
  const adcodeNum = Number(adcode);
  if (!/^\d+$/.test(adcode) || !Number.isFinite(adcodeNum) || adcodeNum <= 0) {
    throw new HeroPowerApiError("战区编码无效", "invalid", 400);
  }

  const heroMeta = await resolveHeroMeta({ heroId: opts.heroId });
  const heroId = heroMeta.ename;
  const heroNum = Number(heroId);
  if (!Number.isFinite(heroNum) || heroNum <= 0) {
    throw new HeroPowerApiError("英雄 ID 无效", "invalid", 400);
  }
  const zoneMeta = ZONE_META[zone];

  let existing = await prisma.heroPowerCache.findUnique({
    where: { heroId_zone: { heroId, zone } },
  });
  let list = existing ? parseCachedRegions(existing.regionsJson) : [];
  if (!existing || list.length === 0) {
    const refreshed = await refreshHeroPowerRegions(heroMeta, zone);
    list = refreshed.list;
    existing = await prisma.heroPowerCache.findUnique({
      where: { heroId_zone: { heroId, zone } },
    });
  }

  let idx = list.findIndex((item) => item.level === "province" && item.adcode === adcode);
  if (idx < 0) {
    idx = list.findIndex((item) => item.adcode === adcode);
  }
  if (idx < 0) {
    throw new HeroPowerApiError("未找到该战区数据", "not_found", 404);
  }

  const target = list[idx];
  const nowMs = Date.now();
  if (!opts.force && target.verifiedAt) {
    const elapsedMs = nowMs - Date.parse(target.verifiedAt);
    if (Number.isFinite(elapsedMs) && elapsedMs < MANUAL_CALIBRATE_COOLDOWN_MS) {
      const retryAfter = Math.ceil((MANUAL_CALIBRATE_COOLDOWN_MS - elapsedMs) / 1000);
      throw new HeroPowerApiError(
        `该战区刚刚校验过，请 ${retryAfter} 秒后再试`,
        "rate_limit",
        429,
        retryAfter,
      );
    }
  }

  let res: RankListThresholdResult;
  try {
    res = await fetchRankListThreshold(heroNum, zoneMeta.areaId, adcodeNum, 100);
  } catch (err) {
    throw mapCampError(err);
  }
  if (res.power == null || res.power <= 0) {
    throw new HeroPowerApiError("营地未返回该战区有效榜单数据", "upstream", 502);
  }

  const now = new Date();
  const updatedItem: RankItem = {
    ...target,
    rawDistrictRank: target.rawDistrictRank ?? target.rank,
    rank: res.power,
    verifiedAt: now.toISOString(),
  };
  const nextList = list.slice();
  nextList[idx] = updatedItem;

  const summary = summarizeRegionList(nextList);
  await prisma.heroPowerCache.upsert({
    where: { heroId_zone: { heroId, zone } },
    create: {
      heroId,
      heroName: heroMeta.name,
      heroAvatar: heroMeta.avatar,
      zone,
      regionsJson: JSON.stringify(nextList),
      regionsFetchedAt: existing?.regionsFetchedAt ?? now,
      minProvincePower: summary.minProvincePower,
      minProvinceName: summary.minProvinceName,
      minCityPower: summary.minCityPower,
      minCityName: summary.minCityName,
    },
    update: {
      heroName: heroMeta.name,
      heroAvatar: heroMeta.avatar,
      regionsJson: JSON.stringify(nextList),
      minProvincePower: summary.minProvincePower,
      minProvinceName: summary.minProvinceName,
      minCityPower: summary.minCityPower,
      minCityName: summary.minCityName,
    },
  });

  if (updatedItem.level === "province") {
    await updateRecentSnapshotProvinces(heroId, zone, summary).catch(() => undefined);
  }
  invalidateCache(`hero-power-ranking-zone:${zone}`);

  return {
    hero: heroMeta,
    zone,
    item: updatedItem,
    list: nextList,
    updatedAt: (res.updatedAt ?? now).toISOString(),
    minProvincePower: summary.minProvincePower,
    minProvinceName: summary.minProvinceName,
    minCityPower: summary.minCityPower,
    minCityName: summary.minCityName,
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

async function attachGrandNationalToRecentSnapshot(
  heroId: string,
  zone: PowerZone,
  grandNationalPower: number,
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
    data: { grandNationalPower },
  });
}

/** 刷新单个英雄 + 区服的小国标数据，更新 HeroPowerCache，可选挂接到近期快照 */
export async function refreshHeroPowerNational(
  heroMeta: HeroMeta,
  zone: PowerZone,
  opts?: { attachToSnapshot?: boolean },
) {
  const zoneMeta = ZONE_META[zone];
  const heroId = heroMeta.ename;
  const heroNum = Number(heroId);
  if (!Number.isFinite(heroNum) || heroNum <= 0) {
    throw new HeroPowerApiError("英雄 ID 无效", "invalid", 400);
  }

  let merged: { nationalPower: number | null; updatedAt: Date | null };
  try {
    merged = await fetchNationalPower(heroNum, zoneMeta.areaId);
  } catch (err) {
    throw mapCampError(err);
  }

  const fetchedAt = new Date();
  if (merged.nationalPower != null) {
    const prevCache = await prisma.heroPowerCache.findUnique({
      where: { heroId_zone: { heroId, zone } },
      select: {
        nationalPower: true,
        nationalFetchedAt: true,
        regionsFetchedAt: true,
      },
    });
    if (prevCache) {
      await onHeroPowerNationalCaptured({
        heroId,
        zone,
        prevNationalPower: prevCache.nationalPower,
        prevNationalFetchedAt: prevCache.nationalFetchedAt,
        prevRegionsFetchedAt: prevCache.regionsFetchedAt,
        nextNationalPower: merged.nationalPower,
      }).catch((err) => {
        console.warn("[hero-power-settlement] national hook failed", err);
      });
    }

    const updatedAt = merged.updatedAt ?? fetchedAt;
    await prisma.heroPowerCache.upsert({
      where: { heroId_zone: { heroId, zone } },
      create: {
        heroId,
        heroName: heroMeta.name,
        heroAvatar: heroMeta.avatar,
        zone,
        regionsJson: "[]",
        regionsFetchedAt: new Date(0),
        nationalPower: merged.nationalPower,
        nationalUpdatedAt: updatedAt,
        nationalFetchedAt: fetchedAt,
      },
      update: {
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

/** 刷新单个英雄 + 区服的大国标数据（adcode=156 第 10 名），更新 HeroPowerCache，可选挂接到近期快照 */
export async function refreshHeroPowerGrandNational(
  heroMeta: HeroMeta,
  zone: PowerZone,
  opts?: { attachToSnapshot?: boolean },
) {
  const zoneMeta = ZONE_META[zone];
  const heroId = heroMeta.ename;
  const heroNum = Number(heroId);
  if (!Number.isFinite(heroNum) || heroNum <= 0) {
    throw new HeroPowerApiError("英雄 ID 无效", "invalid", 400);
  }

  let merged: { grandNationalPower: number | null; updatedAt: Date | null };
  try {
    merged = await fetchGrandNationalPower(heroNum, zoneMeta.areaId);
  } catch (err) {
    throw mapCampError(err);
  }

  const fetchedAt = new Date();
  if (merged.grandNationalPower != null) {
    const prevCache = await prisma.heroPowerCache.findUnique({
      where: { heroId_zone: { heroId, zone } },
      select: {
        grandNationalPower: true,
        grandNationalFetchedAt: true,
      },
    });
    if (prevCache) {
      await onHeroPowerGrandNationalCaptured({
        heroId,
        zone,
        prevGrandNationalPower: prevCache.grandNationalPower,
        prevGrandNationalFetchedAt: prevCache.grandNationalFetchedAt,
        nextGrandNationalPower: merged.grandNationalPower,
      }).catch((err) => {
        console.warn("[hero-power-settlement] grand national hook failed", err);
      });
    }

    const updatedAt = merged.updatedAt ?? fetchedAt;
    await prisma.heroPowerCache.upsert({
      where: { heroId_zone: { heroId, zone } },
      create: {
        heroId,
        heroName: heroMeta.name,
        heroAvatar: heroMeta.avatar,
        zone,
        regionsJson: "[]",
        regionsFetchedAt: new Date(0),
        grandNationalPower: merged.grandNationalPower,
        grandNationalUpdatedAt: updatedAt,
        grandNationalFetchedAt: fetchedAt,
      },
      update: {
        heroName: heroMeta.name,
        heroAvatar: heroMeta.avatar,
        grandNationalPower: merged.grandNationalPower,
        grandNationalUpdatedAt: updatedAt,
        grandNationalFetchedAt: fetchedAt,
      },
    });
    if (opts?.attachToSnapshot !== false) {
      await attachGrandNationalToRecentSnapshot(heroId, zone, merged.grandNationalPower).catch(
        () => undefined,
      );
    }
    return { grandNationalPower: merged.grandNationalPower, updatedAt, fetchedAt };
  }

  return { grandNationalPower: null, updatedAt: merged.updatedAt, fetchedAt: null };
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
  const grandNationalTtlMs = getHeroPowerGrandNationalTtlSeconds() * 1000;
  const refreshCooldownSec = getHeroPowerRefreshCooldownSeconds();

  const existing = await prisma.heroPowerCache.findUnique({
    where: { heroId_zone: { heroId, zone } },
  });

  const now = Date.now();
  if (opts.forceRefresh && !opts.ignoreCooldown && refreshCooldownSec > 0 && existing) {
    const lastFetchedMs = Math.max(
      existing.regionsFetchedAt.getTime(),
      existing.nationalFetchedAt?.getTime() ?? 0,
      existing.grandNationalFetchedAt?.getTime() ?? 0,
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
  const needGrandNational =
    Boolean(opts.forceRefresh) ||
    !existing ||
    !existing.grandNationalFetchedAt ||
    existing.grandNationalPower == null ||
    now - existing.grandNationalFetchedAt.getTime() >= grandNationalTtlMs;
  const needCalibrate =
    !getHonorRankListCircuitStatus().open &&
    findAnomalousProvinces(cachedList, {
      skipVerifiedWithinMs: CALIBRATE_SKIP_VERIFIED_MS,
      nowMs: now,
    }).length > 0;

  if (!needRegions && !needNational && !needGrandNational && !needCalibrate && existing) {
    return {
      hero: heroMeta,
      zone: { code: zone, system: zoneMeta.system, platform: zoneMeta.platform },
      list: cachedList,
      grandNationalPower: existing.grandNationalPower,
      nationalPower: existing.nationalPower,
      regionsFetchedAt: existing.regionsFetchedAt.toISOString(),
      grandNationalFetchedAt: existing.grandNationalFetchedAt?.toISOString() ?? null,
      grandNationalUpdatedAt: existing.grandNationalUpdatedAt?.toISOString() ?? null,
      nationalFetchedAt: existing.nationalFetchedAt?.toISOString() ?? null,
      updatedAt: existing.nationalUpdatedAt?.toISOString() ?? null,
      refreshCooldown: refreshCooldownSec,
      cached: { regions: true, national: true, grandNational: true },
    };
  }

  const inflightKey = `${heroId}:${zone}:${needRegions ? 1 : 0}:${needNational ? 1 : 0}:${needGrandNational ? 1 : 0}:${needCalibrate ? 1 : 0}`;
  const inflight = getInflightMap();
  const running = inflight.get(inflightKey);
  if (running) return running;

  const task = (async (): Promise<PowerQueryResult> => {
    let nextList = cachedList;
    let nextRegionsFetchedAt = existing?.regionsFetchedAt ?? new Date();
    let regionsFromCache = !needRegions;

    if (needRegions) {
      try {
        const refreshed = await refreshHeroPowerRegions(heroMeta, zone);
        nextList = refreshed.list;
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
        const merged = await fetchNationalPower(heroNum, zoneMeta.areaId);
        if (merged.nationalPower != null) {
          await onHeroPowerNationalCaptured({
            heroId,
            zone,
            prevNationalPower: existing?.nationalPower,
            prevNationalFetchedAt: existing?.nationalFetchedAt,
            prevRegionsFetchedAt: existing?.regionsFetchedAt,
            nextNationalPower: merged.nationalPower,
          }).catch((err) => {
            console.warn("[hero-power-settlement] national hook failed", err);
          });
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
        console.warn("[hero-power] 小国标查询失败，回退缓存", err);
        nationalFromCache = existing?.nationalPower != null;
      }
    }

    let nextGrandNationalPower = existing?.grandNationalPower ?? null;
    let nextGrandNationalFetchedAt = existing?.grandNationalFetchedAt ?? null;
    let nextGrandNationalUpdatedAt = existing?.grandNationalUpdatedAt ?? null;
    let grandNationalFromCache = !needGrandNational;

    if (needGrandNational) {
      if (needNational) {
        await sleep(150);
      }
      try {
        const mergedGrand = await fetchGrandNationalPower(heroNum, zoneMeta.areaId);
        if (mergedGrand.grandNationalPower != null) {
          await onHeroPowerGrandNationalCaptured({
            heroId,
            zone,
            prevGrandNationalPower: existing?.grandNationalPower,
            prevGrandNationalFetchedAt: existing?.grandNationalFetchedAt,
            nextGrandNationalPower: mergedGrand.grandNationalPower,
          }).catch((err) => {
            console.warn("[hero-power-settlement] grand national hook failed", err);
          });
          nextGrandNationalPower = mergedGrand.grandNationalPower;
          nextGrandNationalFetchedAt = new Date();
          nextGrandNationalUpdatedAt = mergedGrand.updatedAt ?? nextGrandNationalFetchedAt;
          grandNationalFromCache = false;
          await attachGrandNationalToRecentSnapshot(
            heroId,
            zone,
            mergedGrand.grandNationalPower,
          ).catch(() => undefined);
        } else if (existing?.grandNationalPower != null) {
          grandNationalFromCache = true;
        }
      } catch (err) {
        if (nextList.length === 0) {
          throw mapCampError(err);
        }
        console.warn("[hero-power] 大国标查询失败，回退缓存", err);
        grandNationalFromCache = existing?.grandNationalPower != null;
      }
    }

    const calRes = await calibrateAnomalousProvincesInList(heroMeta, zone, nextList, {
      maxCount: 5,
      delayMs: 250,
    });
    if (calRes.calibratedCount > 0) {
      nextList = calRes.list;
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
        grandNationalPower: nextGrandNationalPower,
        grandNationalFetchedAt: nextGrandNationalFetchedAt,
        grandNationalUpdatedAt: nextGrandNationalUpdatedAt,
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
        grandNationalPower: nextGrandNationalPower,
        grandNationalFetchedAt: nextGrandNationalFetchedAt,
        grandNationalUpdatedAt: nextGrandNationalUpdatedAt,
      },
    });
    if (calRes.calibratedCount > 0) {
      await updateRecentSnapshotProvinces(heroId, zone, summary).catch(() => undefined);
      invalidateCache(`hero-power-ranking-zone:${zone}`);
    }

    return {
      hero: heroMeta,
      zone: { code: zone, system: zoneMeta.system, platform: zoneMeta.platform },
      list: nextList,
      grandNationalPower: nextGrandNationalPower,
      nationalPower: nextNationalPower,
      regionsFetchedAt: nextRegionsFetchedAt.toISOString(),
      grandNationalFetchedAt: nextGrandNationalFetchedAt?.toISOString() ?? null,
      grandNationalUpdatedAt: nextGrandNationalUpdatedAt?.toISOString() ?? null,
      nationalFetchedAt: nextNationalFetchedAt?.toISOString() ?? null,
      updatedAt: nextNationalUpdatedAt?.toISOString() ?? null,
      refreshCooldown: refreshCooldownSec,
      cached: {
        regions: regionsFromCache,
        national: nationalFromCache,
        grandNational: grandNationalFromCache,
      },
    };
  })().finally(() => {
    inflight.delete(inflightKey);
  });

  inflight.set(inflightKey, task);
  return task;
}
