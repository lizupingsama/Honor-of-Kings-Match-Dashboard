import { z } from "zod";
import { handleRouteError, jsonOk } from "@/lib/api";
import { fetchOfficialHeroList } from "@/lib/camp/hero-list";
import {
  getCampUserSession,
  resolveCampUserIpProperty,
} from "@/lib/camp-user-auth";
import { extractClientIp } from "@/lib/client-ip";
import { prisma } from "@/lib/db";
import { getHeroPowerMonitorIntervalHours, POWER_ZONES } from "@/lib/hero-power-monitor";
import {
  detectNationalSettlementDrop,
  detectRegionSettlementDrop,
  formatWeekRangeLabel,
} from "@/lib/hero-power-settlement";
import { lookupIpProvince } from "@/lib/ip-geo";

const schema = z.object({
  heroId: z.string().trim().min(1, "请指定英雄"),
  zone: z.enum(POWER_ZONES),
  range: z.enum(["12h", "7d", "30d"]).default("12h"),
});

const RANGE_MS: Record<"12h" | "7d" | "30d", number> = {
  "12h": 12 * 60 * 60 * 1000,
  "7d": 7 * 24 * 60 * 60 * 1000,
  "30d": 30 * 24 * 60 * 60 * 1000,
};

function parseProvincePowers(value: string | null, fallback: number | null) {
  if (value) {
    try {
      const parsed = JSON.parse(value) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return Object.fromEntries(
          Object.entries(parsed).filter(
            ([province, power]) =>
              Boolean(province) &&
              typeof power === "number" &&
              Number.isFinite(power),
          ),
        ) as Record<string, number>;
      }
    } catch {
      // Fall through to legacy value.
    }
  }
  return fallback == null ? {} : { "全国最低（旧数据）": fallback };
}

function normalizeProvinceKey(name: string) {
  return name
    .trim()
    .replace(/^中国/, "")
    .replace(/(特别行政区|壮族自治区|回族自治区|维吾尔自治区|自治区|省|市)$/, "");
}

function matchProvinceName(
  rawProvince: string | null | undefined,
  provinceNames: Iterable<string>,
): string | null {
  const trimmed = (rawProvince || "").trim();
  const target = normalizeProvinceKey(trimmed);
  if (!target) return null;
  let matched: string | null = null;
  for (const province of provinceNames) {
    if (province === trimmed) return province;
    if (!matched && normalizeProvinceKey(province) === target) {
      matched = province;
    }
  }
  return matched;
}

function collectProvinceKeys(points: { provincePowers: Record<string, number> }[]) {
  const keys = new Set<string>();
  for (const point of points) {
    for (const key of Object.keys(point.provincePowers || {})) {
      keys.add(key);
    }
  }
  return keys;
}

type FormattedHistoryPoint = {
  recordedAt: Date;
  nationalPower: number | null;
  provincePowers: Record<string, number>;
  cityPower: number | null;
  source: string;
  isSettlement?: boolean;
  weekKey?: string;
  weekLabel?: string;
};

type FormattedSettlement = {
  weekKey: string;
  weekLabel: string;
  settledAt: string;
  nationalPower: number | null;
  provincePowers: Record<string, number>;
  provincePower: number | null;
  cityPower: number | null;
  trigger: string;
};

const SETTLEMENT_MERGE_WINDOW_MS = 90 * 60 * 1000;

function minProvinceValue(provincePowers: Record<string, number>): number | null {
  let min: number | null = null;
  for (const val of Object.values(provincePowers)) {
    if (typeof val === "number" && Number.isFinite(val) && val > 0) {
      if (min == null || val < min) min = val;
    }
  }
  return min;
}

function isPostDropRelativeTo(
  point: FormattedHistoryPoint,
  settlement: FormattedSettlement & { settledAtDate: Date },
): boolean {
  if (detectNationalSettlementDrop(settlement.nationalPower, point.nationalPower)) {
    return true;
  }
  if (
    detectRegionSettlementDrop(
      {
        provincePowers: settlement.provincePowers,
        minProvincePower:
          settlement.provincePower ?? minProvinceValue(settlement.provincePowers),
        minCityPower: settlement.cityPower,
        fetchedAt: settlement.settledAtDate,
      },
      {
        provincePowers: point.provincePowers,
        minProvincePower: minProvinceValue(point.provincePowers),
        minCityPower: point.cityPower,
      },
    )
  ) {
    return true;
  }
  return false;
}

function mergeSettlementPoints(
  points: FormattedHistoryPoint[],
  settlements: (FormattedSettlement & { settledAtDate: Date })[],
  since: Date,
): FormattedHistoryPoint[] {
  const merged: FormattedHistoryPoint[] = points.map((p) => ({
    ...p,
    provincePowers: { ...p.provincePowers },
  }));
  const sinceMs = since.getTime();

  for (const s of settlements) {
    const sMs = s.settledAtDate.getTime();

    // 在 ±90 分钟内优先匹配「骤降前最后一个真实采样点」，避免监控与全英雄快照错位时插入多余节点
    let bestIdx = -1;
    let bestMs = -Infinity;
    for (let i = 0; i < merged.length; i++) {
      const candidate = merged[i];
      const pMs = candidate.recordedAt.getTime();
      if (Math.abs(pMs - sMs) > SETTLEMENT_MERGE_WINDOW_MS) continue;
      if (isPostDropRelativeTo(candidate, s)) continue;
      if (pMs > bestMs) {
        bestMs = pMs;
        bestIdx = i;
      }
    }

    if (bestIdx >= 0) {
      const target = merged[bestIdx];
      target.isSettlement = true;
      target.weekKey = s.weekKey;
      target.weekLabel = s.weekLabel;
      if (target.nationalPower == null && s.nationalPower != null) {
        target.nationalPower = s.nationalPower;
      }
      if (Object.keys(target.provincePowers).length === 0 && Object.keys(s.provincePowers).length > 0) {
        target.provincePowers = { ...s.provincePowers };
      }
      if (target.cityPower == null && s.cityPower != null) {
        target.cityPower = s.cityPower;
      }
    } else if (sMs >= sinceMs) {
      merged.push({
        recordedAt: s.settledAtDate,
        nationalPower: s.nationalPower,
        provincePowers: { ...s.provincePowers },
        cityPower: s.cityPower,
        source: "settlement",
        isSettlement: true,
        weekKey: s.weekKey,
        weekLabel: s.weekLabel,
      });
    }
  }

  merged.sort((a, b) => a.recordedAt.getTime() - b.recordedAt.getTime());
  return merged;
}

/** GET: 获取英雄在指定时间跨度内的战力门槛曲线（优先后台重点监测，否则读全英雄小时快照） */
export async function GET(req: Request) {
  try {
    const { searchParams } = new URL(req.url);
    const parsed = schema.parse({
      heroId: searchParams.get("heroId") || undefined,
      zone: searchParams.get("zone") || undefined,
      range: searchParams.get("range") || "12h",
    });

    const since = new Date(Date.now() - RANGE_MS[parsed.range]);
    const campSession = await getCampUserSession();
    const campIpProvince = campSession.loggedIn
      ? await resolveCampUserIpProperty(campSession.account)
      : null;
    const clientIp = extractClientIp(
      req.headers.get("x-forwarded-for"),
      req.headers.get("x-real-ip"),
    );
    const resolveDefaultProvince = async (provinceKeys: Iterable<string>) => {
      const fromCamp = matchProvinceName(campIpProvince, provinceKeys);
      if (fromCamp) return fromCamp;
      const visitorProvince = await lookupIpProvince(clientIp);
      return matchProvinceName(visitorProvince, provinceKeys);
    };
    const [monitor, rawSettlements] = await Promise.all([
      prisma.heroPowerMonitor.findUnique({
        where: {
          heroId_zone: {
            heroId: parsed.heroId,
            zone: parsed.zone,
          },
        },
        select: {
          id: true,
          heroId: true,
          heroName: true,
          heroAvatar: true,
          zone: true,
          enabled: true,
          intervalHours: true,
          lastAttemptAt: true,
          lastSyncedAt: true,
          lastSyncError: true,
        },
      }),
      prisma.heroPowerWeeklySettlement.findMany({
        where: {
          heroId: parsed.heroId,
          zone: parsed.zone,
        },
        orderBy: { settledAt: "asc" },
        take: 24,
        select: {
          weekKey: true,
          settledAt: true,
          nationalPower: true,
          provincePowersJson: true,
          provincePower: true,
          cityPower: true,
          trigger: true,
        },
      }),
    ]);

    const settlementsWithDate = rawSettlements.map((s) => ({
      weekKey: s.weekKey,
      weekLabel: formatWeekRangeLabel(s.weekKey),
      settledAt: s.settledAt.toISOString(),
      settledAtDate: s.settledAt,
      nationalPower: s.nationalPower,
      provincePowers: parseProvincePowers(s.provincePowersJson, null),
      provincePower: s.provincePower,
      cityPower: s.cityPower,
      trigger: s.trigger,
    }));
    const settlements: FormattedSettlement[] = settlementsWithDate.map(
      ({ settledAtDate: _unused, ...rest }) => {
        void _unused;
        return rest;
      },
    );

    if (monitor) {
      const intervalHours = getHeroPowerMonitorIntervalHours();
      const points = await prisma.heroPowerMonitorSnapshot.findMany({
        where: {
          monitorId: monitor.id,
          recordedAt: { gte: since },
        },
        orderBy: { recordedAt: "asc" },
        select: {
          recordedAt: true,
          nationalPower: true,
          provincePowersJson: true,
          provincePower: true,
          cityPower: true,
          source: true,
        },
      });

      const formattedPoints = mergeSettlementPoints(
        points.map(({ provincePowersJson, provincePower, ...point }) => ({
          ...point,
          provincePowers: parseProvincePowers(provincePowersJson, provincePower),
        })),
        settlementsWithDate,
        since,
      );
      const defaultProvince = await resolveDefaultProvince(
        collectProvinceKeys([...formattedPoints, ...settlements]),
      );

      return jsonOk({
        monitor: {
          ...monitor,
          mode: "monitor" as const,
          intervalHours,
          nextSyncAt: monitor.lastAttemptAt
            ? new Date(monitor.lastAttemptAt.getTime() + intervalHours * 60 * 60 * 1000)
            : null,
        },
        range: parsed.range,
        defaultProvince,
        points: formattedPoints,
        settlements,
      });
    }

    // 未在后台单独监测时，自动回退读取全英雄每小时快照
    const [regionPoints, cacheRow] = await Promise.all([
      prisma.heroPowerRegionSnapshot.findMany({
        where: {
          heroId: parsed.heroId,
          zone: parsed.zone,
          recordedAt: { gte: since },
        },
        orderBy: { recordedAt: "asc" },
        select: {
          recordedAt: true,
          nationalPower: true,
          provincePowersJson: true,
          provincePower: true,
          cityPower: true,
        },
      }),
      prisma.heroPowerCache.findUnique({
        where: {
          heroId_zone: {
            heroId: parsed.heroId,
            zone: parsed.zone,
          },
        },
        select: {
          heroName: true,
          heroAvatar: true,
          regionsFetchedAt: true,
        },
      }),
    ]);

    if (regionPoints.length === 0 && !cacheRow && settlements.length === 0) {
      return jsonOk({
        monitor: null,
        range: parsed.range,
        defaultProvince: null,
        points: [],
        settlements: [],
      });
    }

    let heroName = cacheRow?.heroName || parsed.heroId;
    let heroAvatar = cacheRow?.heroAvatar || null;
    if (!cacheRow?.heroName) {
      const heroes = await fetchOfficialHeroList();
      const found = heroes.find((h) => h.ename === parsed.heroId);
      if (found) {
        heroName = found.name;
        heroAvatar = found.avatar;
      }
    }

    const lastSnapAt =
      regionPoints.length > 0
        ? regionPoints[regionPoints.length - 1].recordedAt
        : cacheRow?.regionsFetchedAt ?? null;

    const formattedPoints = mergeSettlementPoints(
      regionPoints.map(({ provincePowersJson, provincePower, ...point }) => ({
        ...point,
        source: "auto",
        provincePowers: parseProvincePowers(provincePowersJson, provincePower),
      })),
      settlementsWithDate,
      since,
    );
    const defaultProvince = await resolveDefaultProvince(
      collectProvinceKeys([...formattedPoints, ...settlements]),
    );

    return jsonOk({
      monitor: {
        heroId: parsed.heroId,
        heroName,
        heroAvatar,
        zone: parsed.zone,
        enabled: true,
        mode: "auto_regions" as const,
        intervalHours: 1,
        lastAttemptAt: lastSnapAt,
        lastSyncedAt: lastSnapAt,
        lastSyncError: null,
        nextSyncAt: lastSnapAt ? new Date(lastSnapAt.getTime() + 60 * 60 * 1000) : null,
      },
      range: parsed.range,
      defaultProvince,
      points: formattedPoints,
      settlements,
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
