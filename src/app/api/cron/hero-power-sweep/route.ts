import { jsonError, jsonOk } from "@/lib/api";
import {
  calibrateAnomalousHeroPowerProvinces,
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
  const rawMode = searchParams.get("mode");
  const mode =
    rawMode === "national" || rawMode === "grand_national" || rawMode === "calibrate"
      ? rawMode
      : "regions";
  const only = searchParams.get("only") === "1" || searchParams.get("only") === "true";
  const rawLimit = Number(searchParams.get("limit") || "");
  const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.floor(rawLimit) : undefined;

  if (mode === "calibrate") {
    const summary = await calibrateAnomalousHeroPowerProvinces(limit ?? 10);
    return jsonOk({ mode, ...summary });
  }

  if (mode === "grand_national") {
    const summary = await syncStaleHeroPowerNationals(limit, "grand_national");
    return jsonOk({ mode, ...summary });
  }

  if (mode === "national") {
    const summary = await syncStaleHeroPowerNationals(limit, only ? "national" : "all");
    return jsonOk({ mode, ...summary });
  }

  const summary = await syncAllHeroPowerRegions({ limit });
  return jsonOk({ mode, ...summary });
}

export async function GET(req: Request) {
  return POST(req);
}
