import { after } from "next/server";
import { z } from "zod";
import { getPlayerDashboard, lookupPlayerByCampId, startPlayerSync } from "@/lib/player-service";
import { handleRouteError, jsonOk } from "@/lib/api";
import { getCampAuthAccount, isCampAccountAuthInvalid, withPreferredCampUser } from "@/lib/camp";
import { CampUserAuthRequiredError, requireCampUserAuth } from "@/lib/camp-user-auth";

const schema = z.object({
  campId: z
    .string()
    .min(1, "请输入营地 ID")
    .regex(/^\d{5,15}$/, "营地 ID 应为 5–15 位数字"),
  forceRefresh: z.boolean().optional(),
});

/** POST: 按营地 ID 查询；需先扫码登录营地，后台同步复用所有有效备用账号 */
export async function POST(req: Request) {
  try {
    const campAccount = await requireCampUserAuth();
    const body = schema.parse(await req.json());

    let lookupRes;
    try {
      lookupRes = await withPreferredCampUser(campAccount.userId, () =>
        lookupPlayerByCampId(body.campId, {
          forceRefresh: body.forceRefresh,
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
      if (body.forceRefresh) {
        await startPlayerSync(pendingSync);
        const refreshed = await getPlayerDashboard(pendingSync.nickname);
        return jsonOk(refreshed || data);
      }

      after(async () => {
        try {
          await startPlayerSync(pendingSync);
        } catch {
          // 错误已写入 SyncJob / lastSyncError，前端轮询可见
        }
      });
    }

    return jsonOk(data);
  } catch (err) {
    return handleRouteError(err);
  }
}
