import { autoSyncStalePlayers } from "@/lib/player-service";
import { isCronAuthorized } from "@/lib/cron-auth";
import { jsonOk, jsonError } from "@/lib/api";

export async function POST(req: Request) {
  if (!(await isCronAuthorized(req))) {
    return jsonError("未授权", 401);
  }

  const { searchParams } = new URL(req.url);
  const limitParam = Number(searchParams.get("limit") || "");
  const limit =
    Number.isFinite(limitParam) && limitParam > 0 ? Math.min(50, limitParam) : undefined;

  const results = await autoSyncStalePlayers(limit);
  return jsonOk({
    synced: results.length,
    ok: results.filter((r) => r.ok).length,
    failed: results.filter((r) => !r.ok).length,
    results,
  });
}

export async function GET(req: Request) {
  return POST(req);
}
