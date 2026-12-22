import { z } from "zod";
import { handleRouteError, jsonOk } from "@/lib/api";
import {
  getCampAuthAccount,
  isCampAccountAuthInvalid,
  searchCampPlayers,
  withPreferredCampUser,
  type CampPlayerSearchCandidate,
  type CampSearchZone,
} from "@/lib/camp";
import { CampUserAuthRequiredError, requireCampUserAuth } from "@/lib/camp-user-auth";
import { prisma } from "@/lib/db";
import { PlayerServiceError } from "@/lib/player-service";
import { formatRankLabel } from "@/lib/rank";
import { cached } from "@/lib/ttl-cache";
import { nicknameToCampId, WzryApiError } from "@/lib/wzry-api";

const querySchema = z.object({
  q: z
    .string()
    .trim()
    .min(1, "请输入搜索关键词")
    .max(40, "关键词最多 40 个字符"),
  scope: z.enum(["role", "camp", "local"]).default("role"),
  zone: z.enum(["all", "aqq", "iqq", "awx", "iwx"]).default("all"),
  page: z.coerce.number().int().min(1).max(10).default(1),
});

const MOCK_ZONE_META: Record<
  CampSearchZone,
  { area: "qq" | "wechat"; areaName: string; serverPrefix: string }
> = {
  aqq: { area: "qq", areaName: "手Q安卓", serverPrefix: "手Q" },
  iqq: { area: "qq", areaName: "手Q苹果", serverPrefix: "手Q" },
  awx: { area: "wechat", areaName: "微信安卓", serverPrefix: "微信" },
  iwx: { area: "wechat", areaName: "微信苹果", serverPrefix: "微信" },
};

function buildMockCandidates(
  q: string,
  scope: "role" | "camp",
  zone: "all" | CampSearchZone,
): CampPlayerSearchCandidate[] {
  const zones: CampSearchZone[] = ["aqq", "iqq", "awx", "iwx"];
  const all = [
    { name: q, zone: zones[0], rankName: "荣耀王者" },
    { name: `${q}の星河`, zone: zones[1], rankName: "非凡王者" },
    { name: `${q}Pro`, zone: zones[2], rankName: "至尊星耀I" },
    { name: `${q}同学`, zone: zones[3], rankName: "永恒钻石I" },
  ].map((entry, idx) => {
    const meta = MOCK_ZONE_META[entry.zone];
    return {
      campId: nicknameToCampId(`${scope}:${entry.name}:${idx}`),
      campNickname: scope === "camp" ? entry.name : `${entry.name}(营地)`,
      roleName: entry.name,
      zone: entry.zone,
      area: meta.area,
      areaName: meta.areaName,
      serverName: `${meta.serverPrefix}${10 + idx}区`,
      rankName: entry.rankName,
      matchedBy: scope,
    } satisfies CampPlayerSearchCandidate;
  });
  return zone === "all" ? all : all.filter((item) => item.zone === zone);
}

async function enrichWithLocalStatus(items: CampPlayerSearchCandidate[]) {
  if (!items.length) return items;
  const campIds = items.map((item) => item.campId);
  const localMatches = await prisma.player.findMany({
    where: { campId: { in: campIds } },
    select: { campId: true, gameNickname: true },
  });
  const localByCampId = new Map(
    localMatches.map((p) => [p.campId, p.gameNickname]),
  );
  return items.map((item) => {
    const localNickname = localByCampId.get(item.campId);
    return localNickname
      ? { ...item, inDatabase: true, localNickname }
      : { ...item, inDatabase: false };
  });
}

/** GET: 按名称模糊搜索玩家（local 查站内免登录；role/camp 查王者营地需扫码） */
export async function GET(req: Request) {
  try {
    const { searchParams } = new URL(req.url);
    const parsed = querySchema.parse({
      q: searchParams.get("q") ?? "",
      scope: searchParams.get("scope") ?? "role",
      zone: searchParams.get("zone") ?? "all",
      page: searchParams.get("page") ?? "1",
    });

    const { q, scope, zone, page } = parsed;

    if (scope === "local") {
      const areaFilter =
        zone === "all"
          ? undefined
          : zone === "aqq" || zone === "iqq"
            ? "qq"
            : "wechat";
      const players = await prisma.player.findMany({
        where: {
          ...(areaFilter ? { area: areaFilter } : {}),
          OR: [
            { gameNickname: { contains: q } },
            { campId: { contains: q } },
          ],
        },
        orderBy: [{ queryCount: "desc" }, { updatedAt: "desc" }],
        take: 12,
        select: {
          gameNickname: true,
          campId: true,
          area: true,
          gameAvatarUrl: true,
          currentRank: true,
          currentStars: true,
        },
      });

      const items: CampPlayerSearchCandidate[] = players.map((p) => {
        const area = p.area === "qq" ? "qq" : "wechat";
        return {
          campId: p.campId,
          campNickname: p.gameNickname,
          roleName: p.gameNickname,
          roleIcon: p.gameAvatarUrl || undefined,
          area,
          areaName: area === "qq" ? "手Q区" : "微信区",
          rankName: p.currentRank
            ? formatRankLabel(p.currentRank, p.currentStars)
            : undefined,
          inDatabase: true,
          localNickname: p.gameNickname,
          matchedBy: "local",
        };
      });

      return jsonOk({
        items,
        page: 1,
        hasMore: false,
        total: items.length,
        scope: "local" as const,
        zone,
      });
    }

    const provider = (process.env.WZRY_API_PROVIDER || "mock").toLowerCase();
    if (provider === "mock") {
      const mockItems = await enrichWithLocalStatus(
        buildMockCandidates(q, scope, zone),
      );
      return jsonOk({
        items: mockItems,
        page: 1,
        hasMore: false,
        total: mockItems.length,
        scope,
        zone,
      });
    }

    const campAccount = await requireCampUserAuth();

    let result;
    try {
      // role(1011) 支持上游服务端按 areaId 精确筛选；camp(1005) 上游忽略 areaId，统一按 all 缓存后再按绑定角色过滤
      const cacheKey =
        scope === "role"
          ? `camp-search:role:${zone}:${page}:${q.toLowerCase()}`
          : `camp-search:camp:all:${page}:${q.toLowerCase()}`;
      result = await cached(cacheKey, 60_000, () =>
        withPreferredCampUser(campAccount.userId, () =>
          searchCampPlayers(q, {
            scope,
            page,
            num: 10,
            zone: scope === "role" && zone !== "all" ? zone : undefined,
          }),
        ),
      );
    } catch (err) {
      const latest = getCampAuthAccount(campAccount.userId);
      if (!latest || isCampAccountAuthInvalid(latest)) {
        throw new CampUserAuthRequiredError(
          "您的王者营地登录已失效，请重新扫码登录王者营地账号",
          true,
        );
      }
      if (err instanceof WzryApiError) {
        const status =
          err.code === "rate_limit"
            ? 429
            : err.code === "config"
              ? 503
              : err.code === "invalid_id"
                ? 400
                : 502;
        throw new PlayerServiceError(err.message, status);
      }
      throw err;
    }

    const filteredItems =
      scope === "camp" && zone !== "all"
        ? result.items.filter((item) => item.zone === zone)
        : result.items;
    const items = await enrichWithLocalStatus(filteredItems);
    return jsonOk({
      ...result,
      zone,
      items,
    });
  } catch (err) {
    return handleRouteError(err);
  }
}
