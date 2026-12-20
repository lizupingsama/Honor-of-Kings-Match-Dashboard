import { prisma } from "@/lib/db";

const CST_OFFSET_MS = 8 * 60 * 60 * 1000;
const WEEK_SHIFT_MS = 12 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const NATIONAL_ATTACH_SLACK_MS = 30 * 60 * 1000;
const NATIONAL_BACKFILL_LOOKBACK_MS = 36 * 60 * 60 * 1000;

export type RegionPowerSnapshotInput = {
  provincePowers: Record<string, number>;
  minProvincePower: number | null;
  minCityPower: number | null;
};

export type PrevRegionPowerSnapshotInput = RegionPowerSnapshotInput & {
  fetchedAt: Date;
  nationalPower?: number | null;
  nationalFetchedAt?: Date | null;
};

export type SettlementHookResult = {
  recorded: boolean;
  action?: "created" | "updated";
  weekKey?: string;
};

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

/** 将 YYYY-MM-DD 周一键格式化为 "MM/DD–MM/DD" */
export function formatWeekRangeLabel(weekKey: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(weekKey.trim());
  if (!match) return weekKey;
  const start = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  if (Number.isNaN(start.getTime())) return weekKey;
  const end = new Date(start.getTime() + 6 * DAY_MS);
  return `${pad2(start.getUTCMonth() + 1)}/${pad2(start.getUTCDate())}–${pad2(end.getUTCMonth() + 1)}/${pad2(end.getUTCDate())}`;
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
  const weekKey = getSettledWeekKey(prev.fetchedAt);
  const existing = await prisma.heroPowerWeeklySettlement.findUnique({
    where: { heroId_zone_weekKey: { heroId, zone, weekKey } },
  });

  const canAttachNational =
    prev.nationalPower != null &&
    prev.nationalPower > 0 &&
    (!prev.nationalFetchedAt ||
      prev.nationalFetchedAt.getTime() <= prev.fetchedAt.getTime() + NATIONAL_ATTACH_SLACK_MS);

  if (!existing) {
    await prisma.heroPowerWeeklySettlement.create({
      data: {
        heroId,
        zone,
        weekKey,
        settledAt: prev.fetchedAt,
        nationalPower: canAttachNational ? prev.nationalPower! : null,
        provincePowersJson: JSON.stringify(prev.provincePowers),
        provincePower: prev.minProvincePower,
        cityPower: prev.minCityPower,
        trigger: "region_drop",
      },
    });
    console.info(
      `[hero-power-settlement] recorded region_drop hero=${heroId} zone=${zone} week=${weekKey} minProv=${prev.minProvincePower ?? "-"} minCity=${prev.minCityPower ?? "-"}${canAttachNational ? ` nat=${prev.nationalPower}` : ""}`,
    );
    return { recorded: true, action: "created", weekKey };
  }

  if (existing.provincePowersJson == null) {
    await prisma.heroPowerWeeklySettlement.update({
      where: { id: existing.id },
      data: {
        provincePowersJson: JSON.stringify(prev.provincePowers),
        provincePower: prev.minProvincePower,
        cityPower: prev.minCityPower,
      },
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
  const weekKey = getSettledWeekKey(settledAt);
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

  if (
    existing.nationalPower == null &&
    settledAt.getTime() <= existing.settledAt.getTime() + NATIONAL_ATTACH_SLACK_MS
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

/** 扫描历史快照表，幂等回填已发生的周结算分（不覆盖已有字段） */
export async function backfillWeeklySettlementsFromHistory(opts?: {
  resetBackfill?: boolean;
}): Promise<{
  deleted: number;
  scannedGroups: number;
  created: number;
  updated: number;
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
          provincePower: prev.provincePower,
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
      cityPower?: number | null;
      nationalPower?: number;
    } = {};
    if (existing.provincePowersJson == null) {
      patch.provincePowersJson = JSON.stringify(prevPowers);
      patch.provincePower = prev.provincePower;
      patch.cityPower = prev.cityPower;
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

  const processGroups = async (
    groups: Map<string, { heroId: string; zone: string; rows: HistorySnapPoint[] }>,
  ) => {
    for (const [key, group] of groups) {
      const { heroId, zone, rows } = group;
      const timeline = nationalTimeline.get(key);
      for (let i = 1; i < rows.length; i++) {
        const prev = rows[i - 1];
        const curr = rows[i];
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
          const resolvedNational =
            prev.nationalPower ?? findRecentNationalPower(timeline, prev.recordedAt.getTime());
          await upsertRegionSettlement(heroId, zone, prev, prevPowers, resolvedNational);
        }

        if (detectNationalSettlementDrop(prev.nationalPower, curr.nationalPower)) {
          await upsertNationalSettlement(heroId, zone, prev.recordedAt, prev.nationalPower!);
        }
      }
    }
  };

  await processGroups(regionGroups);
  await processGroups(monitorGroups);

  const uniqueKeys = new Set([...regionGroups.keys(), ...monitorGroups.keys()]);
  return {
    deleted,
    scannedGroups: uniqueKeys.size,
    created,
    updated,
  };
}
