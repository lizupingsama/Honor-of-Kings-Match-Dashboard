import { handleRouteError, jsonError, jsonOk } from "@/lib/api";
import { prisma } from "@/lib/db";
import { computePlayerDiagnostics } from "@/lib/player-diagnostics";
import { cached } from "@/lib/ttl-cache";

const VALID_RANGES = new Set(["7", "30", "all"]);
const VALID_MODES = new Set(["all", "ranked", "peak", "fun"]);

/** GET: 玩家深度统计诊断卡 */
export async function GET(
  req: Request,
  ctx: { params: Promise<{ nickname: string }> },
) {
  try {
    const { nickname: raw } = await ctx.params;
    const nickname = decodeURIComponent(raw);
    const { searchParams } = new URL(req.url);

    const rawRange = searchParams.get("range") || "30";
    const range = VALID_RANGES.has(rawRange) ? rawRange : "30";
    const rawMode = searchParams.get("mode") || "all";
    const mode = VALID_MODES.has(rawMode) ? rawMode : "all";
    const hero = (searchParams.get("hero") || "").trim();

    const player = await prisma.player.findUnique({
      where: { gameNickname: nickname },
      select: { id: true, lastSyncAt: true },
    });
    if (!player) return jsonError("未找到该玩家", 404);

    const cacheKey = `player-diagnostics:${player.id}:${player.lastSyncAt?.getTime() ?? 0}:${range}:${mode}:${hero}`;

    const diagnostics = await cached(cacheKey, 60_000, async () => {
      const now = Date.now();
      const since =
        range === "7"
          ? new Date(now - 7 * 86400_000)
          : range === "30"
            ? new Date(now - 30 * 86400_000)
            : null;

      const matches = await prisma.match.findMany({
        where: {
          playerId: player.id,
          ...(since ? { playedAt: { gte: since } } : {}),
          ...(mode !== "all" ? { mode } : {}),
          ...(hero ? { heroName: hero } : {}),
        },
        orderBy: { playedAt: "asc" },
        take: 1000,
        select: {
          playedAt: true,
          mode: true,
          result: true,
          kills: true,
          deaths: true,
          assists: true,
          score: true,
          durationSec: true,
          side: true,
          economy: true,
          economyPct: true,
          damage: true,
          damagePct: true,
          takenDamage: true,
          takenDamagePct: true,
          joinPct: true,
          mvpType: true,
          peakDelta: true,
          heroName: true,
          rawJson: true,
        },
      });

      return computePlayerDiagnostics(matches, { mode });
    });

    return jsonOk({
      nickname,
      range,
      mode,
      hero: hero || null,
      diagnostics,
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
