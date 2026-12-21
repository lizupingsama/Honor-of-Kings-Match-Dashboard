import { z } from "zod";
import { requireAdmin } from "@/lib/admin-auth";
import { handleRouteError, jsonOk } from "@/lib/api";
import type { PowerZone } from "@/lib/hero-power-api";
import {
  calibrateAnomalousHeroPowerProvinces,
  getAnomalousHeroPowerProvinceStats,
} from "@/lib/hero-power-sweep";

export const maxDuration = 60;

const zoneParamSchema = z.enum(["all", "aqq", "awx", "iqq", "iwx"]).default("all");

const postSchema = z.object({
  zone: zoneParamSchema,
  limit: z.number().int().min(1).max(30).default(20),
});

/** GET: 统计全英雄待校验的异常低值省标数量（仅读本地 DB） */
export async function GET(req: Request) {
  try {
    await requireAdmin();
    const { searchParams } = new URL(req.url);
    const zoneRaw = zoneParamSchema.parse(searchParams.get("zone") || "all");
    const zone = zoneRaw === "all" ? undefined : (zoneRaw as PowerZone);
    const stats = await getAnomalousHeroPowerProvinceStats(zone);
    return jsonOk(stats);
  } catch (error) {
    return handleRouteError(error);
  }
}

/** POST: 管理员分批一键校验全部英雄中的异常低值省标 */
export async function POST(req: Request) {
  try {
    await requireAdmin();
    const body = await req.json().catch(() => ({}));
    const parsed = postSchema.parse(body);
    const zone = parsed.zone === "all" ? undefined : (parsed.zone as PowerZone);
    const summary = await calibrateAnomalousHeroPowerProvinces(parsed.limit, { zone });
    const stats = await getAnomalousHeroPowerProvinceStats(zone);
    return jsonOk({ summary, stats });
  } catch (error) {
    return handleRouteError(error);
  }
}
