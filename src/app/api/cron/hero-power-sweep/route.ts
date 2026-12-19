import { jsonError, jsonOk } from "@/lib/api";
import {
  syncAllHeroPowerRegions,
  syncStaleHeroPowerNationals,
} from "@/lib/hero-power-sweep";

export const maxDuration = 300;

export async function POST(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (secret) {
    const auth = req.headers.get("authorization") || "";
    if (auth !== `Bearer ${secret}`) {
      return jsonError("未授权", 401);
    }
  }

  const { searchParams } = new URL(req.url);
  const mode = searchParams.get("mode") === "national" ? "national" : "regions";
  const rawLimit = Number(searchParams.get("limit") || "");
  const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.floor(rawLimit) : undefined;

  if (mode === "national") {
    const summary = await syncStaleHeroPowerNationals(limit);
    return jsonOk({ mode, ...summary });
  }

  const summary = await syncAllHeroPowerRegions({ limit });
  return jsonOk({ mode, ...summary });
}

export async function GET(req: Request) {
  return POST(req);
}
