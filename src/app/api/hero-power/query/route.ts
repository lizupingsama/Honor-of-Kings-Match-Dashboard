import { z } from "zod";
import { queryHeroPower } from "@/lib/hero-power-api";
import { handleRouteError, jsonOk } from "@/lib/api";

export const maxDuration = 60;

const schema = z
  .object({
    hero: z.string().trim().optional(),
    heroId: z.string().trim().optional(),
    zone: z.enum(["aqq", "awx", "iqq", "iwx"]),
    type: z.enum(["all", "min", "max"]).optional(),
    refresh: z.string().optional(),
  })
  .refine((v) => Boolean(v.hero || v.heroId), {
    message: "请指定英雄名称或 ID",
  });

/** GET: 查询全国英雄战力门槛（小国标 / 省标 / 市标） */
export async function GET(req: Request) {
  try {
    const { searchParams } = new URL(req.url);
    const parsed = schema.parse({
      hero: searchParams.get("hero") || undefined,
      heroId: searchParams.get("heroId") || undefined,
      zone: searchParams.get("zone") || undefined,
      type: searchParams.get("type") || undefined,
      refresh: searchParams.get("refresh") || undefined,
    });

    const forceRefresh = parsed.refresh === "1" || parsed.refresh === "true";

    const data = await queryHeroPower({
      hero: parsed.hero,
      heroId: parsed.heroId,
      zone: parsed.zone,
      forceRefresh,
    });
    return jsonOk(data);
  } catch (err) {
    return handleRouteError(err);
  }
}
