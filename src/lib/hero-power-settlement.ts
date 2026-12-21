import { prisma } from "@/lib/db";
import { isAnomalousProvinceRank } from "@/lib/hero-power-anomaly";

const CST_OFFSET_MS = 8 * 60 * 60 * 1000;
const WEEK_SHIFT_MS = 12 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const NATIONAL_ATTACH_SLACK_MS = 30 * 60 * 1000;
const NATIONAL_BACKFILL_LOOKBACK_MS = 36 * 60 * 60 * 1000;
const WEEKLY_PRE_LOCK_LOOKBACK_MS = 48 * HOUR_MS;
const MONTHLY_PRE_LOCK_LOOKBACK_MS = 72 * HOUR_MS;

export type RegionPowerSnapshotInput = {
  provincePowers: Record<string, number>;
  minProvincePower: number | null;
  minCityPower: number | null;
};

export type PrevRegionPowerSnapshotInput = RegionPowerSnapshotInput & {
  fetchedAt: Date;
  minProvinceName?: string | null;
  minCityName?: string | null;
  minCityProvinceName?: string | null;
  cityPowers?: Record<string, Record<string, number>>;
  nationalPower?: number | null;
  nationalFetchedAt?: Date | null;
};

export type SettlementHookResult = {
  recorded: boolean;
  action?: "created" | "updated";
  weekKey?: string;
  monthKey?: string;
};

export type WeeklySettlementCaptureSummary = {
  weekKey: string;
  created: number;
  updated: number;
  skipped: number;
  prunedWeeks: number;
  prunedMonths: number;
};

export type MonthlySettlementCaptureSummary = {
  monthKey: string;
  created: number;
  updated: number;
  skipped: number;
  prunedWeeks: number;
  prunedMonths: number;
};

export type DueSettlementsSummary = {
  weekly: WeeklySettlementCaptureSummary | null;
  monthly: MonthlySettlementCaptureSummary | null;
};

function readInt(value: string | undefined, fallback: number, min: number, max: number) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

export function getHeroPowerWeeklyRetentionMonths() {
  return readInt(process.env.HERO_POWER_WEEKLY_RETENTION_MONTHS, 4, 1, 12);
}

export function getHeroPowerSeasonMaxWeeks() {
  return readInt(process.env.HERO_POWER_SEASON_MAX_WEEKS, 18, 1, 52);
}

export function getHeroPowerSeasonMaxMonths() {
  return readInt(process.env.HERO_POWER_SEASON_MAX_MONTHS, 12, 1, 36);
}

/** 按东八区自然月回退 N 个月（自动钳制月末日期，避免 6/30 减 4 个月溢出到 3 月） */
function subtractCstCalendarMonths(now: Date, months: number): Date {
  const cst = new Date(now.getTime() + CST_OFFSET_MS);
  const year = cst.getUTCFullYear();
  const month = cst.getUTCMonth();
  const day = cst.getUTCDate();
  const hour = cst.getUTCHours();
  const minute = cst.getUTCMinutes();
  const second = cst.getUTCSeconds();
  const ms = cst.getUTCMilliseconds();

  const targetMonthStart = new Date(Date.UTC(year, month - months, 1));
  const lastDay = new Date(
    Date.UTC(targetMonthStart.getUTCFullYear(), targetMonthStart.getUTCMonth() + 1, 0),
  ).getUTCDate();
  const clampedDay = Math.min(day, lastDay);

  const targetCstMs = Date.UTC(
    targetMonthStart.getUTCFullYear(),
    targetMonthStart.getUTCMonth(),
    clampedDay,
    hour,
    minute,
    second,
    ms,
  );
  return new Date(targetCstMs - CST_OFFSET_MS);
}

function pad2(n: number) {
  return String(n).padStart(2, "0");
}

function parseProvincePowersRecord(json: string | null | undefined): Record<string, number> {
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

function findMinProvinceEntry(
  provincePowers: Record<string, number>,
): { name: string | null; power: number | null } {
  let minName: string | null = null;
  let minPower: number | null = null;
  for (const [name, power] of Object.entries(provincePowers)) {
    if (typeof power === "number" && Number.isFinite(power) && power > 0) {
      if (minPower == null || power < minPower) {
        minPower = power;
        minName = name;
      }
    }
  }
  return { name: minName, power: minPower };
}

/** 判断分省快照是否已混入周一凌晨清榜残留的异常低值省标 */
export function isRegionSnapshotPoisoned(
  provincePowers: Record<string, number>,
  minProvincePower?: number | null,
): boolean {
  const vals: number[] = [];
  for (const raw of Object.values(provincePowers)) {
    if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) {
      vals.push(raw);
    }
  }
  if (vals.length < 10) return false;
  vals.sort((a, b) => a - b);
  const median = vals[Math.floor(vals.length / 2)];
  const minVal =
    minProvincePower != null && Number.isFinite(minProvincePower) && minProvincePower > 0
      ? minProvincePower
      : vals[0];
  return isAnomalousProvinceRank(minVal, median);
}

/** 在骤降前索引处若快照已被部分清榜污染，则在同周 6 小时内回溯挑选最近的干净快照 */
export function pickCleanPreDropSnapshot<
  T extends {
    recordedAt: Date;
    provincePowersJson: string | null;
    provincePower: number | null;
  },
>(
  rowsAsc: ReadonlyArray<T>,
  dropPrevIndex: number,
  expectedWeekKey: string,
): { snap: T; powers: Record<string, number> } {
  const prev = rowsAsc[dropPrevIndex];
  const prevPowers = parseProvincePowersRecord(prev.provincePowersJson);
  if (!isRegionSnapshotPoisoned(prevPowers, prev.provincePower)) {
    return { snap: prev, powers: prevPowers };
  }
  for (let b = dropPrevIndex - 1; b >= 0; b--) {
    const cand = rowsAsc[b];
    if (prev.recordedAt.getTime() - cand.recordedAt.getTime() > 6 * HOUR_MS) {
      break;
    }
    if (getSettledWeekKey(cand.recordedAt) !== expectedWeekKey) {
      break;
    }
    const candPowers = parseProvincePowersRecord(cand.provincePowersJson);
    if (
      Object.keys(candPowers).length >= 5 &&
      !isRegionSnapshotPoisoned(candPowers, cand.provincePower)
    ) {
      return { snap: cand, powers: candPowers };
    }
  }
  return { snap: prev, powers: prevPowers };
}

function serializeCityPowers(
  cityPowers: Record<string, Record<string, number>> | undefined,
): string | null {
  if (!cityPowers || Object.keys(cityPowers).length === 0) return null;
  return JSON.stringify(cityPowers);
}

type CompactRegionData = {
  provincePowers: Record<string, number>;
  cityPowers: Record<string, Record<string, number>>;
  minProvincePower: number | null;
  minProvinceName: string | null;
  minCityPower: number | null;
  minCityName: string | null;
  minCityProvinceName: string | null;
};

function parseCompactRegionJson(json: string): CompactRegionData {
  const provincePowers: Record<string, number> = {};
  const cityPowers: Record<string, Record<string, number>> = {};
  let minProvincePower: number | null = null;
  let minProvinceName: string | null = null;
  let minCityPower: number | null = null;
  let minCityName: string | null = null;
  let minCityProvinceName: string | null = null;

  try {
    const parsed = JSON.parse(json) as unknown;
    if (Array.isArray(parsed)) {
      for (const item of parsed) {
        if (!item || typeof item !== "object") continue;
        const row = item as Record<string, unknown>;
        const address = String(row.address || "").trim();
        const level = row.level === "province" || row.level === "city" ? row.level : null;
        const rank = Number(row.rank);
        if (!address || !level || !Number.isFinite(rank) || rank <= 0) continue;
        const rounded = Math.round(rank);
        if (level === "province") {
          provincePowers[address] =
            provincePowers[address] == null ? rounded : Math.min(provincePowers[address], rounded);
          if (minProvincePower == null || rounded < minProvincePower) {
            minProvincePower = rounded;
            minProvinceName = address;
          }
        } else {
          const prov = row.province ? String(row.province).trim() : "";
          if (prov) {
            if (!cityPowers[prov]) cityPowers[prov] = {};
            cityPowers[prov][address] =
              cityPowers[prov][address] == null
                ? rounded
                : Math.min(cityPowers[prov][address], rounded);
          }
          if (minCityPower == null || rounded < minCityPower) {
            minCityPower = rounded;
            minCityName = address;
            minCityProvinceName = prov || null;
          }
        }
      }
    }
  } catch {
    // ignore malformed json
  }

  return {
    provincePowers,
    cityPowers,
    minProvincePower,
    minProvinceName,
    minCityPower,
    minCityName,
    minCityProvinceName,
  };
}

/**
 * 按东八区计算该结算前快照所属周的周一日期 YYYY-MM-DD。
 * 往前偏移 12 小时后取自然周周一，使周日夜间与周一 00:00–12:00 的结算前快照统一归属到刚结束的一周。
 */
export function getSettledWeekKey(settledAt: Date): string {
  const shifted = new Date(settledAt.getTime() + CST_OFFSET_MS - WEEK_SHIFT_MS);
  const day = shifted.getUTCDay();
  const daysSinceMonday = (day + 6) % 7;
  shifted.setUTCDate(shifted.getUTCDate() - daysSinceMonday);
  return `${shifted.getUTCFullYear()}-${pad2(shifted.getUTCMonth() + 1)}-${pad2(shifted.getUTCDate())}`;
}

/**
 * 按东八区计算该定榜前快照所属月份 YYYY-MM。
 * 往前偏移 12 小时，使月末夜间与次月 1 日 00:00–12:00 的快照统一归属到刚结束的月份。
 */
export function getSettledMonthKey(settledAt: Date): string {
  const shifted = new Date(settledAt.getTime() + CST_OFFSET_MS - WEEK_SHIFT_MS);
  return `${shifted.getUTCFullYear()}-${pad2(shifted.getUTCMonth() + 1)}`;
}

/** 将 YYYY-MM-DD 周一键格式化为 "MM/DD–MM/DD" */
export function formatWeekRangeLabel(weekKey: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(weekKey.trim());
  if (!match) return weekKey;
  const start = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  if (Number.isNaN(start.getTime())) return weekKey;
  const end = new Date(start.getTime() + 6 * DAY_MS);
  return `${pad2(start.getUTCMonth() + 1)}/${pad2(start.getUTCDate())}–${pad2(end.getUTCMonth() + 1)}/${pad2(end.getUTCDate())}`;
}

/** 将 YYYY-MM-DD 周一键格式化为简短横轴标签 "MM/DD" */
export function formatWeekShortLabel(weekKey: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(weekKey.trim());
  if (!match) return weekKey;
  return `${match[2]}/${match[3]}`;
}

/** 将 YYYY-MM-DD 周一键转为对应周结算日（下周一）YYYY-MM-DD */
export function formatWeekSettlementDate(weekKey: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(weekKey.trim());
  if (!match) return weekKey;
  const start = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  if (Number.isNaN(start.getTime())) return weekKey;
  const settle = new Date(start.getTime() + 7 * DAY_MS);
  return `${settle.getUTCFullYear()}-${pad2(settle.getUTCMonth() + 1)}-${pad2(settle.getUTCDate())}`;
}

/** 将 YYYY-MM-DD 周一键转为对应周结算日简短横轴标签 "MM/DD"（如 12/21） */
export function formatWeekSettlementShortLabel(weekKey: string): string {
  const full = formatWeekSettlementDate(weekKey);
  const match = /^\d{4}-(\d{2})-(\d{2})$/.exec(full);
  return match ? `${match[1]}/${match[2]}` : full;
}

/** 将 YYYY-MM 月份键格式化为 "YYYY年MM月" */
export function formatMonthLabel(monthKey: string): string {
  const match = /^(\d{4})-(\d{2})$/.exec(monthKey.trim());
  if (!match) return monthKey;
  return `${match[1]}年${match[2]}月`;
}

/** 将 YYYY-MM 月份键格式化为简短横轴标签 "YY/MM" */
export function formatMonthShortLabel(monthKey: string): string {
  const match = /^(\d{4})-(\d{2})$/.exec(monthKey.trim());
  if (!match) return monthKey;
  return `${match[1].slice(2)}/${match[2]}`;
}

/** 将 YYYY-MM 月份键转为对应月定榜结算日（次月 1 日）YYYY-MM-DD */
export function formatMonthSettlementDate(monthKey: string): string {
  const match = /^(\d{4})-(\d{2})$/.exec(monthKey.trim());
  if (!match) return monthKey;
  const settle = new Date(Date.UTC(Number(match[1]), Number(match[2]), 1));
  if (Number.isNaN(settle.getTime())) return monthKey;
  return `${settle.getUTCFullYear()}-${pad2(settle.getUTCMonth() + 1)}-${pad2(settle.getUTCDate())}`;
}

/** 将 YYYY-MM 月份键转为对应月定榜结算日简短横轴标签 "MM/DD"（如 01/01） */
export function formatMonthSettlementShortLabel(monthKey: string): string {
  const full = formatMonthSettlementDate(monthKey);
  const match = /^\d{4}-(\d{2})-(\d{2})$/.exec(full);
  return match ? `${match[1]}/${match[2]}` : full;
}

/** 获取指定周结定榜时刻（该周结束后的周一 05:00 CST）对应的 UTC 时间 */
export function getWeeklyLockBoundaryUtc(weekKey: string): Date {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(weekKey.trim());
  if (!match) return new Date(NaN);
  const mondayUtc = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  // 周一 00:00 + 7 天 = 下周一 00:00 UTC；再减 3 小时 = 下周一 05:00 CST (UTC+8)
  return new Date(mondayUtc + 7 * DAY_MS - 3 * HOUR_MS);
}

/** 获取指定月结定榜时刻（次月 1 日 05:00 CST）对应的 UTC 时间 */
export function getMonthlyLockBoundaryUtc(monthKey: string): Date {
  const match = /^(\d{4})-(\d{2})$/.exec(monthKey.trim());
  if (!match) return new Date(NaN);
  const year = Number(match[1]);
  const month = Number(match[2]);
  // Date.UTC(year, month, 1) 自动处理 month=12 跨年到次年 1 月 1 日
  return new Date(Date.UTC(year, month, 1) - 3 * HOUR_MS);
}

/**
 * 判断时间是否位于周末定榜边界窗口（东八区周日全天或周一 <12:00）。
 * 防止周一下午/周中战力波动误判为未结束周期的周结算骤降。
 */
export function isNearWeekEndBoundary(date: Date): boolean {
  if (!date || Number.isNaN(date.getTime())) return false;
  const cst = new Date(date.getTime() + CST_OFFSET_MS);
  const dayOfWeek = cst.getUTCDay();
  const hour = cst.getUTCHours();
  return dayOfWeek === 0 || (dayOfWeek === 1 && hour < 12);
}

/**
 * 判断时间是否位于月末定榜边界窗口（东八区月末最后一天 >=18:00 或次月 1 日 <12:00）。
 * 防止月中每周一战力衰减时误判为大国标月度定榜骤降。
 */
export function isNearMonthEndBoundary(date: Date): boolean {
  if (!date || Number.isNaN(date.getTime())) return false;
  const cst = new Date(date.getTime() + CST_OFFSET_MS);
  const y = cst.getUTCFullYear();
  const m = cst.getUTCMonth();
  const d = cst.getUTCDate();
  const h = cst.getUTCHours();
  const lastDayOfMonth = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return (d === lastDayOfMonth && h >= 18) || (d === 1 && h < 12);
}

/** 清理超出保留窗口的历史周定榜（默认 4 个月 / 最多 18 期）与月定榜（默认 1 年 / 最多 12 期）记录 */
export async function pruneOldHeroPowerSettlements(now = new Date()): Promise<{
  prunedWeeks: number;
  prunedMonths: number;
}> {
  const weeklyRetentionMonths = getHeroPowerWeeklyRetentionMonths();
  const maxWeeks = getHeroPowerSeasonMaxWeeks();
  const maxMonths = getHeroPowerSeasonMaxMonths();

  const weeklyCutoffUtc = subtractCstCalendarMonths(now, weeklyRetentionMonths);
  const monthlyCutoffUtc = subtractCstCalendarMonths(now, maxMonths + 1);

  const [expiredWeeks, expiredMonths] = await Promise.all([
    prisma.heroPowerWeeklySettlement.deleteMany({
      where: { settledAt: { lt: weeklyCutoffUtc } },
    }),
    prisma.heroPowerMonthlySettlement.deleteMany({
      where: { settledAt: { lt: monthlyCutoffUtc } },
    }),
  ]);

  let prunedWeeks = expiredWeeks.count;
  let prunedMonths = expiredMonths.count;

  const [weekRows, monthRows] = await Promise.all([
    prisma.heroPowerWeeklySettlement.findMany({
      distinct: ["weekKey"],
      orderBy: { weekKey: "desc" },
      select: { weekKey: true },
    }),
    prisma.heroPowerMonthlySettlement.findMany({
      distinct: ["monthKey"],
      orderBy: { monthKey: "desc" },
      select: { monthKey: true },
    }),
  ]);

  if (weekRows.length > maxWeeks) {
    const cutoffWeekKey = weekRows[maxWeeks - 1].weekKey;
    const res = await prisma.heroPowerWeeklySettlement.deleteMany({
      where: { weekKey: { lt: cutoffWeekKey } },
    });
    prunedWeeks += res.count;
  }

  if (monthRows.length > maxMonths) {
    const cutoffMonthKey = monthRows[maxMonths - 1].monthKey;
    const res = await prisma.heroPowerMonthlySettlement.deleteMany({
      where: { monthKey: { lt: cutoffMonthKey } },
    });
    prunedMonths += res.count;
  }

  return { prunedWeeks, prunedMonths };
}

/** 检测省标/市标是否出现周一结算级骤降 */
export function detectRegionSettlementDrop(
  prev: {
    provincePowers: Record<string, number>;
    minProvincePower: number | null;
    minCityPower: number | null;
    fetchedAt: Date;
  },
  next: RegionPowerSnapshotInput,
): boolean {
  if (!prev.fetchedAt || prev.fetchedAt.getTime() <= 0) return false;
  if (Object.keys(prev.provincePowers).length < 5) return false;
  if (Object.keys(next.provincePowers).length < 5) return false;

  let comparableCount = 0;
  let droppedProvCount = 0;
  for (const [province, prevVal] of Object.entries(prev.provincePowers)) {
    const nextVal = next.provincePowers[province];
    if (
      typeof prevVal !== "number" ||
      typeof nextVal !== "number" ||
      !Number.isFinite(prevVal) ||
      !Number.isFinite(nextVal) ||
      prevVal <= 0 ||
      nextVal <= 0
    ) {
      continue;
    }
    comparableCount += 1;
    const drop = prevVal - nextVal;
    if (drop >= 800 && drop / prevVal >= 0.15) {
      droppedProvCount += 1;
    }
  }

  const minProvDropped =
    prev.minProvincePower != null &&
    prev.minProvincePower > 0 &&
    next.minProvincePower != null &&
    next.minProvincePower > 0 &&
    prev.minProvincePower - next.minProvincePower >= 1000 &&
    (prev.minProvincePower - next.minProvincePower) / prev.minProvincePower >= 0.25;

  const minCityDropped =
    prev.minCityPower != null &&
    prev.minCityPower > 0 &&
    next.minCityPower != null &&
    next.minCityPower > 0 &&
    prev.minCityPower - next.minCityPower >= 800 &&
    (prev.minCityPower - next.minCityPower) / prev.minCityPower >= 0.25;

  return (
    (comparableCount >= 5 &&
      droppedProvCount >= 3 &&
      droppedProvCount / comparableCount >= 0.15) ||
    (minProvDropped && minCityDropped)
  );
}

/** 检测小国标是否出现周一结算级骤降 */
export function detectNationalSettlementDrop(
  prevNational: number | null | undefined,
  nextNational: number | null | undefined,
): boolean {
  if (
    prevNational == null ||
    prevNational < 4000 ||
    nextNational == null ||
    nextNational <= 0
  ) {
    return false;
  }
  const drop = prevNational - nextNational;
  return drop >= 800 && drop / prevNational >= 0.08;
}

/** 检测大国标是否出现月末定榜级骤降 */
export function detectGrandNationalSettlementDrop(
  prevGrandNational: number | null | undefined,
  nextGrandNational: number | null | undefined,
): boolean {
  if (
    prevGrandNational == null ||
    prevGrandNational < 5000 ||
    nextGrandNational == null ||
    nextGrandNational <= 0
  ) {
    return false;
  }
  const drop = prevGrandNational - nextGrandNational;
  return drop >= 800 && drop / prevGrandNational >= 0.08;
}

/** 省标/市标采集 Hook：检测到骤降时幂等记录结算前快照为该周结算分 */
export async function onHeroPowerRegionsCaptured(params: {
  heroId: string;
  zone: string;
  prev: PrevRegionPowerSnapshotInput;
  next: RegionPowerSnapshotInput;
}): Promise<SettlementHookResult> {
  if (!detectRegionSettlementDrop(params.prev, params.next)) {
    return { recorded: false };
  }

  const { heroId, zone, prev } = params;
  if (!isNearWeekEndBoundary(prev.fetchedAt)) {
    return { recorded: false };
  }
  const weekKey = getSettledWeekKey(prev.fetchedAt);
  const lockUtc = getWeeklyLockBoundaryUtc(weekKey);
  if (Number.isNaN(lockUtc.getTime()) || lockUtc.getTime() > Date.now()) {
    return { recorded: false };
  }
  const existing = await prisma.heroPowerWeeklySettlement.findUnique({
    where: { heroId_zone_weekKey: { heroId, zone, weekKey } },
  });

  const canAttachNational =
    prev.nationalPower != null &&
    prev.nationalPower > 0 &&
    (!prev.nationalFetchedAt ||
      prev.nationalFetchedAt.getTime() <= prev.fetchedAt.getTime() + NATIONAL_ATTACH_SLACK_MS);

  let resolvedSettledAt = prev.fetchedAt;
  let resolvedProvincePowers = prev.provincePowers;
  let resolvedMinProvincePower = prev.minProvincePower;
  let resolvedProvinceName = prev.minProvinceName ?? findMinProvinceEntry(prev.provincePowers).name;
  let resolvedMinCityPower = prev.minCityPower;
  let resolvedCityName = prev.minCityName ?? null;
  let resolvedCityProvinceName = prev.minCityProvinceName ?? null;
  let resolvedCityPowersJson = serializeCityPowers(prev.cityPowers);

  if (isRegionSnapshotPoisoned(prev.provincePowers, prev.minProvincePower)) {
    const recentSnaps = await prisma.heroPowerRegionSnapshot.findMany({
      where: {
        heroId,
        zone,
        recordedAt: {
          gte: new Date(prev.fetchedAt.getTime() - 6 * HOUR_MS),
          lt: prev.fetchedAt,
        },
      },
      orderBy: { recordedAt: "desc" },
      select: {
        recordedAt: true,
        provincePowersJson: true,
        provincePower: true,
        cityPower: true,
      },
    });
    for (const cand of recentSnaps) {
      if (getSettledWeekKey(cand.recordedAt) !== weekKey) break;
      const candPowers = parseProvincePowersRecord(cand.provincePowersJson);
      if (
        Object.keys(candPowers).length >= 5 &&
        !isRegionSnapshotPoisoned(candPowers, cand.provincePower)
      ) {
        const minProv = findMinProvinceEntry(candPowers);
        resolvedSettledAt = cand.recordedAt;
        resolvedProvincePowers = candPowers;
        resolvedMinProvincePower = minProv.power ?? cand.provincePower;
        resolvedProvinceName = minProv.name;
        resolvedMinCityPower = cand.cityPower;
        resolvedCityName = null;
        resolvedCityProvinceName = null;
        resolvedCityPowersJson = null;
        break;
      }
    }
  }

  if (!existing) {
    await prisma.heroPowerWeeklySettlement.create({
      data: {
        heroId,
        zone,
        weekKey,
        settledAt: resolvedSettledAt,
        nationalPower: canAttachNational ? prev.nationalPower! : null,
        provincePowersJson: JSON.stringify(resolvedProvincePowers),
        provincePower: resolvedMinProvincePower,
        provinceName: resolvedProvinceName,
        cityPower: resolvedMinCityPower,
        cityName: resolvedCityName,
        cityProvinceName: resolvedCityProvinceName,
        cityPowersJson: resolvedCityPowersJson,
        trigger: "region_drop",
      },
    });
    console.info(
      `[hero-power-settlement] recorded region_drop hero=${heroId} zone=${zone} week=${weekKey} minProv=${resolvedMinProvincePower ?? "-"} minCity=${resolvedMinCityPower ?? "-"}${canAttachNational ? ` nat=${prev.nationalPower}` : ""}`,
    );
    return { recorded: true, action: "created", weekKey };
  }

  const isFresherScheduled =
    existing.trigger === "scheduled" &&
    resolvedSettledAt.getTime() > existing.settledAt.getTime() &&
    !Number.isNaN(lockUtc.getTime()) &&
    resolvedSettledAt.getTime() < lockUtc.getTime();

  if (isFresherScheduled) {
    await prisma.heroPowerWeeklySettlement.update({
      where: { id: existing.id },
      data: {
        settledAt: resolvedSettledAt,
        provincePowersJson: JSON.stringify(resolvedProvincePowers),
        provincePower: resolvedMinProvincePower,
        provinceName: resolvedProvinceName,
        cityPower: resolvedMinCityPower,
        cityName: resolvedCityName ?? existing.cityName,
        cityProvinceName: resolvedCityProvinceName ?? existing.cityProvinceName,
        cityPowersJson: resolvedCityPowersJson ?? existing.cityPowersJson,
        nationalPower:
          canAttachNational
            ? prev.nationalPower!
            : existing.nationalPower,
        trigger: "region_drop",
      },
    });
    console.info(
      `[hero-power-settlement] upgraded scheduled->region_drop hero=${heroId} zone=${zone} week=${weekKey} minProv=${resolvedMinProvincePower ?? "-"} minCity=${resolvedMinCityPower ?? "-"}`,
    );
    return { recorded: true, action: "updated", weekKey };
  }

  const patch: {
    provincePowersJson?: string;
    provincePower?: number | null;
    provinceName?: string | null;
    cityPower?: number | null;
    cityName?: string | null;
    cityProvinceName?: string | null;
    cityPowersJson?: string;
  } = {};

  if (existing.provincePowersJson == null) {
    patch.provincePowersJson = JSON.stringify(resolvedProvincePowers);
    patch.provincePower = resolvedMinProvincePower;
    patch.provinceName = resolvedProvinceName;
    patch.cityPower = resolvedMinCityPower;
  } else if (existing.provinceName == null && resolvedProvinceName != null) {
    patch.provinceName = resolvedProvinceName;
  }
  if (existing.cityName == null && resolvedCityName != null) {
    patch.cityName = resolvedCityName;
  }
  if (existing.cityProvinceName == null && resolvedCityProvinceName != null) {
    patch.cityProvinceName = resolvedCityProvinceName;
  }
  if (existing.cityPowersJson == null && resolvedCityPowersJson != null) {
    patch.cityPowersJson = resolvedCityPowersJson;
  }

  if (Object.keys(patch).length > 0) {
    await prisma.heroPowerWeeklySettlement.update({
      where: { id: existing.id },
      data: patch,
    });
    console.info(
      `[hero-power-settlement] filled region fields hero=${heroId} zone=${zone} week=${weekKey} minProv=${prev.minProvincePower ?? "-"} minCity=${prev.minCityPower ?? "-"}`,
    );
    return { recorded: true, action: "updated", weekKey };
  }

  return { recorded: false };
}

/** 小国标采集 Hook：检测到骤降时幂等记录结算前小国标为该周结算分 */
export async function onHeroPowerNationalCaptured(params: {
  heroId: string;
  zone: string;
  prevNationalPower: number | null | undefined;
  prevNationalFetchedAt: Date | null | undefined;
  prevRegionsFetchedAt: Date | null | undefined;
  nextNationalPower: number | null | undefined;
}): Promise<SettlementHookResult> {
  if (!detectNationalSettlementDrop(params.prevNationalPower, params.nextNationalPower)) {
    return { recorded: false };
  }

  const prevNational = params.prevNationalPower!;
  const settledAt =
    params.prevNationalFetchedAt && params.prevNationalFetchedAt.getTime() > 0
      ? params.prevNationalFetchedAt
      : params.prevRegionsFetchedAt && params.prevRegionsFetchedAt.getTime() > 0
        ? params.prevRegionsFetchedAt
        : new Date();
  if (!isNearWeekEndBoundary(settledAt)) {
    return { recorded: false };
  }
  const weekKey = getSettledWeekKey(settledAt);
  const lockUtc = getWeeklyLockBoundaryUtc(weekKey);
  if (Number.isNaN(lockUtc.getTime()) || lockUtc.getTime() > Date.now()) {
    return { recorded: false };
  }
  const { heroId, zone } = params;

  const existing = await prisma.heroPowerWeeklySettlement.findUnique({
    where: { heroId_zone_weekKey: { heroId, zone, weekKey } },
  });

  if (!existing) {
    await prisma.heroPowerWeeklySettlement.create({
      data: {
        heroId,
        zone,
        weekKey,
        settledAt,
        nationalPower: prevNational,
        trigger: "national_drop",
      },
    });
    console.info(
      `[hero-power-settlement] recorded national_drop hero=${heroId} zone=${zone} week=${weekKey} nat=${prevNational}`,
    );
    return { recorded: true, action: "created", weekKey };
  }

  const isFresherScheduled =
    existing.trigger === "scheduled" &&
    settledAt.getTime() > existing.settledAt.getTime() &&
    !Number.isNaN(lockUtc.getTime()) &&
    settledAt.getTime() < lockUtc.getTime();

  if (
    isFresherScheduled ||
    (existing.nationalPower == null &&
      settledAt.getTime() <= existing.settledAt.getTime() + NATIONAL_ATTACH_SLACK_MS)
  ) {
    await prisma.heroPowerWeeklySettlement.update({
      where: { id: existing.id },
      data: { nationalPower: prevNational },
    });
    console.info(
      `[hero-power-settlement] filled national field hero=${heroId} zone=${zone} week=${weekKey} nat=${prevNational}`,
    );
    return { recorded: true, action: "updated", weekKey };
  }

  return { recorded: false };
}

/** 大国标采集 Hook：仅在月末定榜边界附近检测到骤降时记录月度定榜分 */
export async function onHeroPowerGrandNationalCaptured(params: {
  heroId: string;
  zone: string;
  prevGrandNationalPower: number | null | undefined;
  prevGrandNationalFetchedAt: Date | null | undefined;
  nextGrandNationalPower: number | null | undefined;
}): Promise<SettlementHookResult> {
  if (
    !detectGrandNationalSettlementDrop(
      params.prevGrandNationalPower,
      params.nextGrandNationalPower,
    )
  ) {
    return { recorded: false };
  }

  const settledAt =
    params.prevGrandNationalFetchedAt && params.prevGrandNationalFetchedAt.getTime() > 0
      ? params.prevGrandNationalFetchedAt
      : null;
  if (!settledAt || !isNearMonthEndBoundary(settledAt)) {
    return { recorded: false };
  }

  const prevGrandNational = params.prevGrandNationalPower!;
  const monthKey = getSettledMonthKey(settledAt);
  const lockUtc = getMonthlyLockBoundaryUtc(monthKey);
  if (Number.isNaN(lockUtc.getTime()) || lockUtc.getTime() > Date.now()) {
    return { recorded: false };
  }
  const { heroId, zone } = params;

  const existing = await prisma.heroPowerMonthlySettlement.findUnique({
    where: { heroId_zone_monthKey: { heroId, zone, monthKey } },
  });

  if (!existing) {
    await prisma.heroPowerMonthlySettlement.create({
      data: {
        heroId,
        zone,
        monthKey,
        settledAt,
        grandNationalPower: prevGrandNational,
        trigger: "grand_national_drop",
      },
    });
    console.info(
      `[hero-power-settlement] recorded grand_national_drop hero=${heroId} zone=${zone} month=${monthKey} grandNat=${prevGrandNational}`,
    );
    return { recorded: true, action: "created", monthKey };
  }

  if (
    existing.trigger === "scheduled" &&
    settledAt.getTime() > existing.settledAt.getTime() &&
    !Number.isNaN(lockUtc.getTime()) &&
    settledAt.getTime() < lockUtc.getTime()
  ) {
    await prisma.heroPowerMonthlySettlement.update({
      where: { id: existing.id },
      data: {
        settledAt,
        grandNationalPower: prevGrandNational,
        trigger: "grand_national_drop",
      },
    });
    console.info(
      `[hero-power-settlement] upgraded scheduled->grand_national_drop hero=${heroId} zone=${zone} month=${monthKey} grandNat=${prevGrandNational}`,
    );
    return { recorded: true, action: "updated", monthKey };
  }

  return { recorded: false };
}

/** 定时归档每周定榜快照（小国标 / 省标 / 市标 + 分省分市明细），并执行单赛季滚动清理 */
export async function captureWeeklySettlementSnapshot(opts?: {
  weekKey?: string;
  force?: boolean;
}): Promise<WeeklySettlementCaptureSummary> {
  const weekKey = opts?.weekKey?.trim() || getSettledWeekKey(new Date());
  const lockUtc = getWeeklyLockBoundaryUtc(weekKey);
  if (Number.isNaN(lockUtc.getTime())) {
    throw new Error(`无效的 weekKey: ${weekKey}`);
  }
  const lockMs = lockUtc.getTime();
  const minSourceMs = lockMs - WEEKLY_PRE_LOCK_LOOKBACK_MS;
  const minSourceUtc = new Date(minSourceMs);
  const force = Boolean(opts?.force);

  const [cacheRows, regionSnaps, monitorSnaps, existingRows] = await Promise.all([
    prisma.heroPowerCache.findMany({
      select: {
        heroId: true,
        zone: true,
        regionsJson: true,
        regionsFetchedAt: true,
        minProvincePower: true,
        minProvinceName: true,
        minCityPower: true,
        minCityName: true,
        nationalPower: true,
        nationalFetchedAt: true,
      },
    }),
    prisma.heroPowerRegionSnapshot.findMany({
      where: { recordedAt: { gte: minSourceUtc, lt: lockUtc } },
      orderBy: { recordedAt: "desc" },
      select: {
        heroId: true,
        zone: true,
        recordedAt: true,
        provincePowersJson: true,
        provincePower: true,
        cityPower: true,
        nationalPower: true,
      },
    }),
    prisma.heroPowerMonitorSnapshot.findMany({
      where: { recordedAt: { gte: minSourceUtc, lt: lockUtc } },
      orderBy: { recordedAt: "desc" },
      select: {
        recordedAt: true,
        provincePowersJson: true,
        provincePower: true,
        cityPower: true,
        nationalPower: true,
        monitor: { select: { heroId: true, zone: true } },
      },
    }),
    prisma.heroPowerWeeklySettlement.findMany({
      where: { weekKey },
    }),
  ]);

  type RegionSnapCandidate = {
    recordedAt: Date;
    provincePowersJson: string;
    provincePower: number | null;
    cityPower: number | null;
  };
  const existingMap = new Map(existingRows.map((row) => [`${row.heroId}:${row.zone}`, row]));
  const regionSnapsByKey = new Map<string, RegionSnapCandidate[]>();
  const monitorSnapsByKey = new Map<string, RegionSnapCandidate[]>();
  const latestNationalSnapMap = new Map<string, { recordedAt: Date; nationalPower: number }>();

  for (const row of regionSnaps) {
    const key = `${row.heroId}:${row.zone}`;
    if (row.provincePowersJson && row.provincePowersJson !== "{}") {
      let arr = regionSnapsByKey.get(key);
      if (!arr) {
        arr = [];
        regionSnapsByKey.set(key, arr);
      }
      arr.push(row);
    }
    if (!latestNationalSnapMap.has(key) && row.nationalPower != null && row.nationalPower > 0) {
      latestNationalSnapMap.set(key, {
        recordedAt: row.recordedAt,
        nationalPower: row.nationalPower,
      });
    }
  }
  for (const row of monitorSnaps) {
    const key = `${row.monitor.heroId}:${row.monitor.zone}`;
    if (row.provincePowersJson && row.provincePowersJson !== "{}") {
      let arr = monitorSnapsByKey.get(key);
      if (!arr) {
        arr = [];
        monitorSnapsByKey.set(key, arr);
      }
      arr.push({
        recordedAt: row.recordedAt,
        provincePowersJson: row.provincePowersJson,
        provincePower: row.provincePower,
        cityPower: row.cityPower,
      });
    }
    if (row.nationalPower != null && row.nationalPower > 0) {
      const prev = latestNationalSnapMap.get(key);
      if (!prev || row.recordedAt.getTime() > prev.recordedAt.getTime()) {
        latestNationalSnapMap.set(key, {
          recordedAt: row.recordedAt,
          nationalPower: row.nationalPower,
        });
      }
    }
  }

  const selectPreLockRegionSnapshot = (
    descRows: RegionSnapCandidate[] | undefined,
  ): { snap: RegionSnapCandidate; powers: Record<string, number>; fromDrop: boolean } | null => {
    if (!descRows || descRows.length === 0) return null;
    const ascRows = descRows.slice().reverse();
    for (let i = 1; i < ascRows.length; i++) {
      const prev = ascRows[i - 1];
      const curr = ascRows[i];
      const prevP = parseProvincePowersRecord(prev.provincePowersJson);
      const currP = parseProvincePowersRecord(curr.provincePowersJson);
      if (
        detectRegionSettlementDrop(
          {
            provincePowers: prevP,
            minProvincePower: prev.provincePower,
            minCityPower: prev.cityPower,
            fetchedAt: prev.recordedAt,
          },
          {
            provincePowers: currP,
            minProvincePower: curr.provincePower,
            minCityPower: curr.cityPower,
          },
        )
      ) {
        const picked = pickCleanPreDropSnapshot(ascRows, i - 1, weekKey);
        if (Object.keys(picked.powers).length > 0) {
          return { snap: picked.snap, powers: picked.powers, fromDrop: true };
        }
      }
    }
    for (const row of descRows) {
      const powers = parseProvincePowersRecord(row.provincePowersJson);
      if (
        Object.keys(powers).length > 0 &&
        !isRegionSnapshotPoisoned(powers, row.provincePower)
      ) {
        return { snap: row, powers, fromDrop: false };
      }
    }
    for (const row of descRows) {
      const powers = parseProvincePowersRecord(row.provincePowersJson);
      if (Object.keys(powers).length > 0) {
        return { snap: row, powers, fromDrop: false };
      }
    }
    return null;
  };

  const allKeys = new Set<string>();
  const cacheMap = new Map<string, (typeof cacheRows)[number]>();
  for (const row of cacheRows) {
    const key = `${row.heroId}:${row.zone}`;
    allKeys.add(key);
    cacheMap.set(key, row);
  }
  for (const key of regionSnapsByKey.keys()) allKeys.add(key);
  for (const key of monitorSnapsByKey.keys()) allKeys.add(key);
  for (const key of latestNationalSnapMap.keys()) allKeys.add(key);

  let created = 0;
  let updated = 0;
  let skipped = 0;
  const triggerValue = force ? "manual" : "scheduled";

  for (const key of allKeys) {
    const [heroId, zone] = key.split(":");
    const cache = cacheMap.get(key);
    const selectedSnap =
      selectPreLockRegionSnapshot(regionSnapsByKey.get(key)) ??
      selectPreLockRegionSnapshot(monitorSnapsByKey.get(key));
    const nationalSnap = latestNationalSnapMap.get(key);

    const cacheRegionsMs = cache?.regionsFetchedAt?.getTime() ?? 0;
    const cacheRegionsUsable =
      Boolean(cache && cache.regionsJson && cache.regionsJson !== "[]") &&
      (force || (cacheRegionsMs >= minSourceMs && cacheRegionsMs < lockMs));
    const cacheCompact = cacheRegionsUsable && cache ? parseCompactRegionJson(cache.regionsJson) : null;
    const cacheHasProvinces = Boolean(
      cacheCompact && Object.keys(cacheCompact.provincePowers).length > 0,
    );
    const cachePoisoned = Boolean(
      cacheCompact &&
        isRegionSnapshotPoisoned(
          cacheCompact.provincePowers,
          cache?.minProvincePower ?? cacheCompact.minProvincePower,
        ),
    );
    const preferCache =
      cacheHasProvinces &&
      (force || (!selectedSnap?.fromDrop && (!cachePoisoned || !selectedSnap)));

    let provincePowersJson: string | null = null;
    let provincePower: number | null = null;
    let provinceName: string | null = null;
    let cityPower: number | null = null;
    let cityName: string | null = null;
    let cityProvinceName: string | null = null;
    let cityPowersJson: string | null = null;
    let regionSettledAt: Date | null = null;

    if (preferCache && cache && cacheCompact) {
      provincePowersJson = JSON.stringify(cacheCompact.provincePowers);
      provincePower = cache.minProvincePower ?? cacheCompact.minProvincePower;
      provinceName = cache.minProvinceName ?? cacheCompact.minProvinceName;
      cityPower = cache.minCityPower ?? cacheCompact.minCityPower;
      cityName = cache.minCityName ?? cacheCompact.minCityName;
      cityProvinceName = cacheCompact.minCityProvinceName;
      cityPowersJson = serializeCityPowers(cacheCompact.cityPowers);
      regionSettledAt = cache.regionsFetchedAt;
    } else if (selectedSnap) {
      const minProv = findMinProvinceEntry(selectedSnap.powers);
      provincePowersJson = JSON.stringify(selectedSnap.powers);
      provincePower = minProv.power ?? selectedSnap.snap.provincePower;
      provinceName = minProv.name;
      cityPower = selectedSnap.snap.cityPower;
      regionSettledAt = selectedSnap.snap.recordedAt;
    }

    const cacheNatMs = cache?.nationalFetchedAt?.getTime() ?? 0;
    const cacheNatUsable =
      Boolean(cache && cache.nationalPower != null && cache.nationalPower > 0) &&
      (force || (cacheNatMs >= minSourceMs && cacheNatMs < lockMs));

    let nationalPower: number | null = null;
    let natSettledAt: Date | null = null;
    if (cacheNatUsable && cache) {
      nationalPower = cache.nationalPower!;
      natSettledAt = cache.nationalFetchedAt!;
    } else if (nationalSnap) {
      nationalPower = nationalSnap.nationalPower;
      natSettledAt = nationalSnap.recordedAt;
    }

    if (provincePowersJson == null && nationalPower == null) {
      skipped += 1;
      continue;
    }

    const settledAt =
      regionSettledAt && natSettledAt
        ? regionSettledAt.getTime() >= natSettledAt.getTime()
          ? regionSettledAt
          : natSettledAt
        : regionSettledAt ?? natSettledAt ?? new Date();

    const existing = existingMap.get(key);
    if (!existing) {
      await prisma.heroPowerWeeklySettlement.create({
        data: {
          heroId,
          zone,
          weekKey,
          settledAt,
          nationalPower,
          provincePowersJson,
          provincePower,
          provinceName,
          cityPower,
          cityName,
          cityProvinceName,
          cityPowersJson,
          trigger: triggerValue,
        },
      });
      created += 1;
      continue;
    }

    const canOverwriteScheduled =
      force ||
      (existing.trigger === "scheduled" &&
        settledAt.getTime() > existing.settledAt.getTime() &&
        settledAt.getTime() < lockMs);

    const patch: Record<string, unknown> = {};
    if (canOverwriteScheduled) {
      patch.settledAt = settledAt;
      if (nationalPower != null) patch.nationalPower = nationalPower;
      if (provincePowersJson != null) {
        patch.provincePowersJson = provincePowersJson;
        patch.provincePower = provincePower;
        patch.provinceName = provinceName;
        patch.cityPower = cityPower;
        if (cityName != null) patch.cityName = cityName;
        if (cityProvinceName != null) patch.cityProvinceName = cityProvinceName;
        if (cityPowersJson != null) patch.cityPowersJson = cityPowersJson;
      }
      if (force) patch.trigger = "manual";
    } else {
      if (existing.nationalPower == null && nationalPower != null) {
        patch.nationalPower = nationalPower;
      }
      if (existing.provincePowersJson == null && provincePowersJson != null) {
        patch.provincePowersJson = provincePowersJson;
        patch.provincePower = provincePower;
        patch.provinceName = provinceName;
        patch.cityPower = cityPower;
      } else if (existing.provinceName == null && provinceName != null) {
        patch.provinceName = provinceName;
      }
      if (existing.cityName == null && cityName != null) {
        patch.cityName = cityName;
      }
      if (existing.cityProvinceName == null && cityProvinceName != null) {
        patch.cityProvinceName = cityProvinceName;
      }
      if (existing.cityPowersJson == null && cityPowersJson != null) {
        patch.cityPowersJson = cityPowersJson;
      }
    }

    if (Object.keys(patch).length > 0) {
      await prisma.heroPowerWeeklySettlement.update({
        where: { id: existing.id },
        data: patch,
      });
      updated += 1;
    } else {
      skipped += 1;
    }
  }

  const pruned = await pruneOldHeroPowerSettlements();
  return {
    weekKey,
    created,
    updated,
    skipped,
    prunedWeeks: pruned.prunedWeeks,
    prunedMonths: pruned.prunedMonths,
  };
}

/** 定时归档每月大国标定榜快照（adcode=156 第 10 名），并执行单赛季滚动清理 */
export async function captureMonthlySettlementSnapshot(opts?: {
  monthKey?: string;
  force?: boolean;
}): Promise<MonthlySettlementCaptureSummary> {
  const monthKey = opts?.monthKey?.trim() || getSettledMonthKey(new Date());
  const lockUtc = getMonthlyLockBoundaryUtc(monthKey);
  if (Number.isNaN(lockUtc.getTime())) {
    throw new Error(`无效的 monthKey: ${monthKey}`);
  }
  const nowMs = Date.now();
  const lockMs = lockUtc.getTime();
  const minSourceMs = lockMs - MONTHLY_PRE_LOCK_LOOKBACK_MS;
  const minSourceUtc = new Date(minSourceMs);
  const force = Boolean(opts?.force);

  const lockCstDayOfWeek = new Date(lockMs + CST_OFFSET_MS).getUTCDay();
  const allowPostLockCatchup =
    nowMs <= lockMs + 12 * HOUR_MS && lockCstDayOfWeek !== 1;

  const [cacheRows, regionSnaps, monitorSnaps, existingRows] = await Promise.all([
    prisma.heroPowerCache.findMany({
      where: { grandNationalPower: { gt: 0 } },
      select: {
        heroId: true,
        zone: true,
        grandNationalPower: true,
        grandNationalFetchedAt: true,
      },
    }),
    prisma.heroPowerRegionSnapshot.findMany({
      where: {
        grandNationalPower: { gt: 0 },
        recordedAt: { gte: minSourceUtc, lt: lockUtc },
      },
      orderBy: { recordedAt: "desc" },
      select: {
        heroId: true,
        zone: true,
        recordedAt: true,
        grandNationalPower: true,
      },
    }),
    prisma.heroPowerMonitorSnapshot.findMany({
      where: {
        grandNationalPower: { gt: 0 },
        recordedAt: { gte: minSourceUtc, lt: lockUtc },
      },
      orderBy: { recordedAt: "desc" },
      select: {
        recordedAt: true,
        grandNationalPower: true,
        monitor: { select: { heroId: true, zone: true } },
      },
    }),
    prisma.heroPowerMonthlySettlement.findMany({
      where: { monthKey },
    }),
  ]);

  const existingMap = new Map(existingRows.map((row) => [`${row.heroId}:${row.zone}`, row]));
  const bestCandidate = new Map<string, { settledAt: Date; grandNationalPower: number }>();

  const considerPreLock = (key: string, settledAt: Date, power: number | null) => {
    if (power == null || power <= 0) return;
    const ms = settledAt.getTime();
    if (!force && (ms < minSourceMs || ms >= lockMs)) return;
    const prev = bestCandidate.get(key);
    if (!prev || ms > prev.settledAt.getTime()) {
      bestCandidate.set(key, { settledAt, grandNationalPower: power });
    }
  };

  for (const row of regionSnaps) {
    considerPreLock(`${row.heroId}:${row.zone}`, row.recordedAt, row.grandNationalPower);
  }
  for (const row of monitorSnaps) {
    considerPreLock(
      `${row.monitor.heroId}:${row.monitor.zone}`,
      row.recordedAt,
      row.grandNationalPower,
    );
  }
  for (const row of cacheRows) {
    const key = `${row.heroId}:${row.zone}`;
    if (row.grandNationalPower == null || row.grandNationalPower <= 0) continue;
    const fetchedAt = row.grandNationalFetchedAt;
    if (force) {
      const ts = fetchedAt ?? new Date();
      considerPreLock(key, ts, row.grandNationalPower);
      continue;
    }
    if (fetchedAt && fetchedAt.getTime() >= minSourceMs && fetchedAt.getTime() < lockMs) {
      considerPreLock(key, fetchedAt, row.grandNationalPower);
    } else if (
      !bestCandidate.has(key) &&
      allowPostLockCatchup &&
      fetchedAt &&
      fetchedAt.getTime() >= lockMs &&
      fetchedAt.getTime() <= lockMs + 12 * HOUR_MS
    ) {
      bestCandidate.set(key, {
        settledAt: fetchedAt,
        grandNationalPower: row.grandNationalPower,
      });
    }
  }

  let created = 0;
  let updated = 0;
  let skipped = 0;
  const triggerValue = force ? "manual" : "scheduled";

  for (const [key, candidate] of bestCandidate) {
    const [heroId, zone] = key.split(":");
    const existing = existingMap.get(key);
    if (!existing) {
      await prisma.heroPowerMonthlySettlement.create({
        data: {
          heroId,
          zone,
          monthKey,
          settledAt: candidate.settledAt,
          grandNationalPower: candidate.grandNationalPower,
          trigger: triggerValue,
        },
      });
      created += 1;
      continue;
    }

    const canUpdate =
      force ||
      (existing.trigger === "scheduled" &&
        candidate.settledAt.getTime() > existing.settledAt.getTime() &&
        candidate.settledAt.getTime() < lockMs);

    if (canUpdate) {
      await prisma.heroPowerMonthlySettlement.update({
        where: { id: existing.id },
        data: {
          settledAt: candidate.settledAt,
          grandNationalPower: candidate.grandNationalPower,
          ...(force ? { trigger: "manual" } : {}),
        },
      });
      updated += 1;
    } else {
      skipped += 1;
    }
  }

  const pruned = await pruneOldHeroPowerSettlements();
  return {
    monthKey,
    created,
    updated,
    skipped,
    prunedWeeks: pruned.prunedWeeks,
    prunedMonths: pruned.prunedMonths,
  };
}

const globalForSettlement = globalThis as unknown as {
  __wzrySettlementPhaseDone?: Set<string>;
};

function getSettlementPhaseSet() {
  if (!globalForSettlement.__wzrySettlementPhaseDone) {
    globalForSettlement.__wzrySettlementPhaseDone = new Set<string>();
  }
  return globalForSettlement.__wzrySettlementPhaseDone;
}

/** 进程内定榜调度器：周一 04:35–12:00 CST 归档周定榜，每月 1 日 04:35–23:59 CST 归档月定榜 */
export async function captureDueSettlements(now = new Date()): Promise<DueSettlementsSummary> {
  const cst = new Date(now.getTime() + CST_OFFSET_MS);
  const year = cst.getUTCFullYear();
  const month = cst.getUTCMonth() + 1;
  const day = cst.getUTCDate();
  const dayOfWeek = cst.getUTCDay();
  const hour = cst.getUTCHours();
  const minute = cst.getUTCMinutes();

  const phaseDone = getSettlementPhaseSet();
  let weekly: WeeklySettlementCaptureSummary | null = null;
  let monthly: MonthlySettlementCaptureSummary | null = null;

  // 每周一 04:35–12:00 CST：归档刚结束的一周
  const inWeeklyWindow =
    dayOfWeek === 1 && ((hour === 4 && minute >= 35) || (hour >= 5 && hour < 12) || (hour === 12 && minute === 0));
  if (inWeeklyWindow) {
    const prevMonday = new Date(Date.UTC(year, month - 1, day - 7));
    const weekKey = `${prevMonday.getUTCFullYear()}-${pad2(prevMonday.getUTCMonth() + 1)}-${pad2(prevMonday.getUTCDate())}`;
    const phase = hour === 4 ? "pre" : "post";
    const guardKey = `weekly:${weekKey}:${phase}`;
    if (!phaseDone.has(guardKey)) {
      weekly = await captureWeeklySettlementSnapshot({ weekKey });
      phaseDone.add(guardKey);
    }
  }

  // 每月 1 日 04:35–23:59 CST：归档刚结束的一个月大国标
  const inMonthlyWindow = day === 1 && ((hour === 4 && minute >= 35) || hour >= 5);
  if (inMonthlyWindow) {
    const prevMonth = new Date(Date.UTC(year, month - 2, 1));
    const monthKey = `${prevMonth.getUTCFullYear()}-${pad2(prevMonth.getUTCMonth() + 1)}`;
    const phase = hour === 4 ? "pre" : "post";
    const guardKey = `monthly:${monthKey}:${phase}`;
    if (!phaseDone.has(guardKey)) {
      monthly = await captureMonthlySettlementSnapshot({ monthKey });
      phaseDone.add(guardKey);
    }
  }

  return { weekly, monthly };
}

type HistorySnapPoint = {
  recordedAt: Date;
  nationalPower: number | null;
  provincePowersJson: string | null;
  provincePower: number | null;
  cityPower: number | null;
};

type NationalTimelineEntry = {
  timeMs: number;
  nationalPower: number;
};

function findRecentNationalPower(
  timeline: NationalTimelineEntry[] | undefined,
  atMs: number,
): number | null {
  if (!timeline || timeline.length === 0) return null;
  const minMs = atMs - NATIONAL_BACKFILL_LOOKBACK_MS;
  let result: number | null = null;
  for (const entry of timeline) {
    if (entry.timeMs > atMs) break;
    if (entry.timeMs >= minMs) {
      result = entry.nationalPower;
    }
  }
  return result;
}

/** 扫描历史快照表，幂等回填已发生的周结算分（不覆盖已有字段），并执行单赛季滚动清理 */
export async function backfillWeeklySettlementsFromHistory(opts?: {
  resetBackfill?: boolean;
}): Promise<{
  deleted: number;
  scannedGroups: number;
  created: number;
  updated: number;
  prunedWeeks: number;
  prunedMonths: number;
}> {
  let deleted = 0;
  if (opts?.resetBackfill) {
    const res = await prisma.heroPowerWeeklySettlement.deleteMany({
      where: { trigger: "backfill" },
    });
    deleted = res.count;
  }

  const [regionSnaps, monitorSnaps] = await Promise.all([
    prisma.heroPowerRegionSnapshot.findMany({
      orderBy: [{ heroId: "asc" }, { zone: "asc" }, { recordedAt: "asc" }],
      select: {
        heroId: true,
        zone: true,
        recordedAt: true,
        nationalPower: true,
        provincePowersJson: true,
        provincePower: true,
        cityPower: true,
      },
    }),
    prisma.heroPowerMonitorSnapshot.findMany({
      orderBy: [{ monitorId: "asc" }, { recordedAt: "asc" }],
      select: {
        recordedAt: true,
        nationalPower: true,
        provincePowersJson: true,
        provincePower: true,
        cityPower: true,
        monitor: { select: { heroId: true, zone: true } },
      },
    }),
  ]);

  const regionGroups = new Map<string, { heroId: string; zone: string; rows: HistorySnapPoint[] }>();
  const monitorGroups = new Map<string, { heroId: string; zone: string; rows: HistorySnapPoint[] }>();
  const nationalTimeline = new Map<string, NationalTimelineEntry[]>();

  const pushNational = (key: string, recordedAt: Date, power: number | null) => {
    if (power == null || power <= 0) return;
    let list = nationalTimeline.get(key);
    if (!list) {
      list = [];
      nationalTimeline.set(key, list);
    }
    list.push({ timeMs: recordedAt.getTime(), nationalPower: power });
  };

  for (const row of regionSnaps) {
    const key = `${row.heroId}:${row.zone}`;
    let group = regionGroups.get(key);
    if (!group) {
      group = { heroId: row.heroId, zone: row.zone, rows: [] };
      regionGroups.set(key, group);
    }
    group.rows.push(row);
    pushNational(key, row.recordedAt, row.nationalPower);
  }

  for (const row of monitorSnaps) {
    const key = `${row.monitor.heroId}:${row.monitor.zone}`;
    let group = monitorGroups.get(key);
    if (!group) {
      group = { heroId: row.monitor.heroId, zone: row.monitor.zone, rows: [] };
      monitorGroups.set(key, group);
    }
    group.rows.push(row);
    pushNational(key, row.recordedAt, row.nationalPower);
  }

  for (const list of nationalTimeline.values()) {
    list.sort((a, b) => a.timeMs - b.timeMs);
  }

  let created = 0;
  let updated = 0;

  const upsertRegionSettlement = async (
    heroId: string,
    zone: string,
    prev: HistorySnapPoint,
    prevPowers: Record<string, number>,
    resolvedNational: number | null,
  ) => {
    const weekKey = getSettledWeekKey(prev.recordedAt);
    const minProv = findMinProvinceEntry(prevPowers);
    const existing = await prisma.heroPowerWeeklySettlement.findUnique({
      where: { heroId_zone_weekKey: { heroId, zone, weekKey } },
    });
    if (!existing) {
      await prisma.heroPowerWeeklySettlement.create({
        data: {
          heroId,
          zone,
          weekKey,
          settledAt: prev.recordedAt,
          nationalPower: resolvedNational,
          provincePowersJson: JSON.stringify(prevPowers),
          provincePower: minProv.power ?? prev.provincePower,
          provinceName: minProv.name,
          cityPower: prev.cityPower,
          trigger: "backfill",
        },
      });
      created += 1;
      return;
    }

    const patch: {
      provincePowersJson?: string;
      provincePower?: number | null;
      provinceName?: string | null;
      cityPower?: number | null;
      nationalPower?: number;
    } = {};
    if (existing.provincePowersJson == null) {
      patch.provincePowersJson = JSON.stringify(prevPowers);
      patch.provincePower = minProv.power ?? prev.provincePower;
      patch.provinceName = minProv.name;
      patch.cityPower = prev.cityPower;
    } else if (existing.provinceName == null && minProv.name != null) {
      patch.provinceName = minProv.name;
    }
    if (
      existing.nationalPower == null &&
      resolvedNational != null &&
      prev.recordedAt.getTime() <= existing.settledAt.getTime() + NATIONAL_ATTACH_SLACK_MS
    ) {
      patch.nationalPower = resolvedNational;
    }
    if (Object.keys(patch).length > 0) {
      await prisma.heroPowerWeeklySettlement.update({
        where: { id: existing.id },
        data: patch,
      });
      updated += 1;
    }
  };

  const upsertNationalSettlement = async (
    heroId: string,
    zone: string,
    settledAt: Date,
    nationalPower: number,
  ) => {
    const weekKey = getSettledWeekKey(settledAt);
    const existing = await prisma.heroPowerWeeklySettlement.findUnique({
      where: { heroId_zone_weekKey: { heroId, zone, weekKey } },
    });
    if (!existing) {
      await prisma.heroPowerWeeklySettlement.create({
        data: {
          heroId,
          zone,
          weekKey,
          settledAt,
          nationalPower,
          trigger: "backfill",
        },
      });
      created += 1;
      return;
    }
    if (
      existing.nationalPower == null &&
      settledAt.getTime() <= existing.settledAt.getTime() + NATIONAL_ATTACH_SLACK_MS
    ) {
      await prisma.heroPowerWeeklySettlement.update({
        where: { id: existing.id },
        data: { nationalPower },
      });
      updated += 1;
    }
  };

  const nowMs = Date.now();
  const processGroups = async (
    groups: Map<string, { heroId: string; zone: string; rows: HistorySnapPoint[] }>,
  ) => {
    for (const [key, group] of groups) {
      const { heroId, zone, rows } = group;
      const timeline = nationalTimeline.get(key);
      for (let i = 1; i < rows.length; i++) {
        const prev = rows[i - 1];
        const curr = rows[i];
        if (!isNearWeekEndBoundary(prev.recordedAt)) continue;
        const candidateWeekKey = getSettledWeekKey(prev.recordedAt);
        const lockUtc = getWeeklyLockBoundaryUtc(candidateWeekKey);
        if (Number.isNaN(lockUtc.getTime()) || lockUtc.getTime() > nowMs) continue;

        const prevPowers = parseProvincePowersRecord(prev.provincePowersJson);
        const currPowers = parseProvincePowersRecord(curr.provincePowersJson);

        if (
          detectRegionSettlementDrop(
            {
              provincePowers: prevPowers,
              minProvincePower: prev.provincePower,
              minCityPower: prev.cityPower,
              fetchedAt: prev.recordedAt,
            },
            {
              provincePowers: currPowers,
              minProvincePower: curr.provincePower,
              minCityPower: curr.cityPower,
            },
          )
        ) {
          const { snap: cleanPrev, powers: cleanPowers } = pickCleanPreDropSnapshot(
            rows,
            i - 1,
            candidateWeekKey,
          );
          const resolvedNational =
            prev.nationalPower ?? findRecentNationalPower(timeline, prev.recordedAt.getTime());
          await upsertRegionSettlement(heroId, zone, cleanPrev, cleanPowers, resolvedNational);
        }

        if (detectNationalSettlementDrop(prev.nationalPower, curr.nationalPower)) {
          await upsertNationalSettlement(heroId, zone, prev.recordedAt, prev.nationalPower!);
        }
      }
    }
  };

  await processGroups(regionGroups);
  await processGroups(monitorGroups);

  const pruned = await pruneOldHeroPowerSettlements();
  const uniqueKeys = new Set([...regionGroups.keys(), ...monitorGroups.keys()]);
  return {
    deleted,
    scannedGroups: uniqueKeys.size,
    created,
    updated,
    prunedWeeks: pruned.prunedWeeks,
    prunedMonths: pruned.prunedMonths,
  };
}

/** 扫描历史快照表，幂等回填已过去月份的大国标定榜分，并执行单赛季滚动清理 */
export async function backfillMonthlySettlementsFromHistory(): Promise<{
  scanned: number;
  created: number;
  updated: number;
  prunedMonths: number;
}> {
  const nowMs = Date.now();
  const [regionSnaps, monitorSnaps] = await Promise.all([
    prisma.heroPowerRegionSnapshot.findMany({
      where: { grandNationalPower: { gt: 0 } },
      orderBy: [{ heroId: "asc" }, { zone: "asc" }, { recordedAt: "asc" }],
      select: {
        heroId: true,
        zone: true,
        recordedAt: true,
        grandNationalPower: true,
      },
    }),
    prisma.heroPowerMonitorSnapshot.findMany({
      where: { grandNationalPower: { gt: 0 } },
      orderBy: [{ monitorId: "asc" }, { recordedAt: "asc" }],
      select: {
        recordedAt: true,
        grandNationalPower: true,
        monitor: { select: { heroId: true, zone: true } },
      },
    }),
  ]);

  const byKeyMonth = new Map<
    string,
    { heroId: string; zone: string; monthKey: string; settledAt: Date; grandNationalPower: number }
  >();
  const groups = new Map<
    string,
    { heroId: string; zone: string; rows: { recordedAt: Date; grandNationalPower: number }[] }
  >();

  const pushPoint = (heroId: string, zone: string, recordedAt: Date, power: number | null) => {
    if (power == null || power <= 0) return;
    const gKey = `${heroId}:${zone}`;
    let g = groups.get(gKey);
    if (!g) {
      g = { heroId, zone, rows: [] };
      groups.set(gKey, g);
    }
    g.rows.push({ recordedAt, grandNationalPower: power });

    const monthKey = getSettledMonthKey(recordedAt);
    const lockUtc = getMonthlyLockBoundaryUtc(monthKey);
    if (Number.isNaN(lockUtc.getTime())) return;
    const lockMs = lockUtc.getTime();
    if (lockMs > nowMs) return;
    const ms = recordedAt.getTime();
    if (ms >= lockMs || ms < lockMs - MONTHLY_PRE_LOCK_LOOKBACK_MS) return;

    const kmKey = `${heroId}:${zone}:${monthKey}`;
    const prev = byKeyMonth.get(kmKey);
    if (!prev || ms > prev.settledAt.getTime()) {
      byKeyMonth.set(kmKey, {
        heroId,
        zone,
        monthKey,
        settledAt: recordedAt,
        grandNationalPower: power,
      });
    }
  };

  for (const row of regionSnaps) {
    pushPoint(row.heroId, row.zone, row.recordedAt, row.grandNationalPower);
  }
  for (const row of monitorSnaps) {
    pushPoint(
      row.monitor.heroId,
      row.monitor.zone,
      row.recordedAt,
      row.grandNationalPower,
    );
  }

  for (const group of groups.values()) {
    group.rows.sort((a, b) => a.recordedAt.getTime() - b.recordedAt.getTime());
    for (let i = 1; i < group.rows.length; i++) {
      const prev = group.rows[i - 1];
      const curr = group.rows[i];
      if (
        detectGrandNationalSettlementDrop(prev.grandNationalPower, curr.grandNationalPower) &&
        isNearMonthEndBoundary(prev.recordedAt)
      ) {
        const monthKey = getSettledMonthKey(prev.recordedAt);
        const kmKey = `${group.heroId}:${group.zone}:${monthKey}`;
        const existing = byKeyMonth.get(kmKey);
        if (!existing || prev.recordedAt.getTime() >= existing.settledAt.getTime()) {
          byKeyMonth.set(kmKey, {
            heroId: group.heroId,
            zone: group.zone,
            monthKey,
            settledAt: prev.recordedAt,
            grandNationalPower: prev.grandNationalPower,
          });
        }
      }
    }
  }

  let created = 0;
  let updated = 0;
  for (const item of byKeyMonth.values()) {
    const existing = await prisma.heroPowerMonthlySettlement.findUnique({
      where: {
        heroId_zone_monthKey: {
          heroId: item.heroId,
          zone: item.zone,
          monthKey: item.monthKey,
        },
      },
    });
    if (!existing) {
      await prisma.heroPowerMonthlySettlement.create({
        data: {
          heroId: item.heroId,
          zone: item.zone,
          monthKey: item.monthKey,
          settledAt: item.settledAt,
          grandNationalPower: item.grandNationalPower,
          trigger: "backfill",
        },
      });
      created += 1;
    } else if (
      existing.trigger === "backfill" &&
      item.settledAt.getTime() > existing.settledAt.getTime()
    ) {
      await prisma.heroPowerMonthlySettlement.update({
        where: { id: existing.id },
        data: {
          settledAt: item.settledAt,
          grandNationalPower: item.grandNationalPower,
        },
      });
      updated += 1;
    }
  }

  const pruned = await pruneOldHeroPowerSettlements();
  return {
    scanned: regionSnaps.length + monitorSnaps.length,
    created,
    updated,
    prunedMonths: pruned.prunedMonths,
  };
}
