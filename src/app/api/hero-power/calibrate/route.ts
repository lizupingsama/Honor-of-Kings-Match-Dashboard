import { z } from "zod";
import { requireAdmin } from "@/lib/admin-auth";
import { handleRouteError, jsonOk } from "@/lib/api";
import { calibrateHeroPowerRegion } from "@/lib/hero-power-api";

export const maxDuration = 30;

const schema = z.object({
  heroId: z.string().trim().min(1, "请指定英雄"),
  zone: z.enum(["aqq", "awx", "iqq", "iwx"]),
  adcode: z.string().trim().regex(/^\d+$/, "战区编码无效"),
});

/** POST: 管理员定向直查单个省/市战区的实时榜第 100 名并覆盖缓存 */
export async function POST(req: Request) {
  try {
    await requireAdmin();
    const body = await req.json();
    const parsed = schema.parse(body);
    const data = await calibrateHeroPowerRegion(parsed);
    return jsonOk(data);
  } catch (err) {
    return handleRouteError(err);
  }
}
