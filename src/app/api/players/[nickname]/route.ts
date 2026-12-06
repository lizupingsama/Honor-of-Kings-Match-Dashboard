import {
  getPlayerDashboard,
  lookupPlayerByNickname,
  startPlayerSync,
} from "@/lib/player-service";
import { handleRouteError, jsonError, jsonOk } from "@/lib/api";
import { getCampAuthAccount, isCampAccountAuthInvalid, withPreferredCampUser } from "@/lib/camp";
import { CampUserAuthRequiredError, requireCampUserAuth } from "@/lib/camp-user-auth";

export async function GET(
  req: Request,
  ctx: { params: Promise<{ nickname: string }> },
) {
  try {
    const { nickname: raw } = await ctx.params;
    const nickname = decodeURIComponent(raw);
    const { searchParams } = new URL(req.url);
    const refresh = searchParams.get("refresh") === "1";

    const filters = {
      range: searchParams.get("range") || "30",
      mode: searchParams.get("mode") || "all",
      result: searchParams.get("result") || "all",
      side: searchParams.get("side") || "all",
      hero: searchParams.get("hero") || "",
      page: Number(searchParams.get("page") || "1"),
    };

    if (refresh) {
      const campAccount = await requireCampUserAuth();
      let lookupRes;
      try {
        lookupRes = await withPreferredCampUser(campAccount.userId, () =>
          lookupPlayerByNickname(nickname, {
            forceRefresh: true,
          }),
        );
      } catch (err) {
        const latest = getCampAuthAccount(campAccount.userId);
        if (!latest || isCampAccountAuthInvalid(latest)) {
          throw new CampUserAuthRequiredError(
            "您的王者营地登录已失效，请重新扫码登录王者营地账号",
            true,
          );
        }
        throw err;
      }

      const { data, pendingSync } = lookupRes;
      if (pendingSync) {
        await startPlayerSync(pendingSync);
        const refreshed = await getPlayerDashboard(pendingSync.nickname, filters);
        return jsonOk(refreshed || data);
      }
      return jsonOk(data);
    }

    const data = await getPlayerDashboard(nickname, filters);
    if (!data) return jsonError("未找到该玩家", 404);
    return jsonOk(data);
  } catch (err) {
    return handleRouteError(err);
  }
}
