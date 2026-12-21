import { isAdminAuthenticated } from "@/lib/admin-auth";
import { handleRouteError, jsonError, jsonOk } from "@/lib/api";
import {
  backfillMonthlySettlementsFromHistory,
  backfillWeeklySettlementsFromHistory,
  captureDueSettlements,
  captureMonthlySettlementSnapshot,
  captureWeeklySettlementSnapshot,
} from "@/lib/hero-power-settlement";

export const maxDuration = 120;

async function isAuthorized(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return true;
  const auth = req.headers.get("authorization") || "";
  if (auth === `Bearer ${secret}`) return true;
  return isAdminAuthenticated();
}

export async function POST(req: Request) {
  try {
    if (!(await isAuthorized(req))) {
      return jsonError("未授权", 401);
    }

    const { searchParams } = new URL(req.url);
    const rawMode = searchParams.get("mode") || "auto";
    const mode =
      rawMode === "weekly" || rawMode === "monthly" || rawMode === "backfill"
        ? rawMode
        : "auto";
    const periodKey = searchParams.get("periodKey")?.trim() || undefined;
    const force = searchParams.get("force") === "1" || searchParams.get("force") === "true";

    if (mode === "weekly") {
      const summary = await captureWeeklySettlementSnapshot({
        weekKey: periodKey,
        force,
      });
      return jsonOk({ mode, ...summary });
    }

    if (mode === "monthly") {
      const summary = await captureMonthlySettlementSnapshot({
        monthKey: periodKey,
        force,
      });
      return jsonOk({ mode, ...summary });
    }

    if (mode === "backfill") {
      const [weekly, monthly] = await Promise.all([
        backfillWeeklySettlementsFromHistory(),
        backfillMonthlySettlementsFromHistory(),
      ]);
      return jsonOk({ mode, weekly, monthly });
    }

    const summary = await captureDueSettlements();
    return jsonOk({ mode, ...summary });
  } catch (error) {
    return handleRouteError(error);
  }
}

export async function GET(req: Request) {
  return POST(req);
}
