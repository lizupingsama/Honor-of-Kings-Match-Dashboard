import { handleRouteError, jsonOk } from "@/lib/api";
import { getCampAuthAccount } from "@/lib/camp/auth-store";
import {
  clearCampUserCookie,
  getCampUserSession,
  resolveCampUserHonorRegion,
  resolveCampUserZone,
} from "@/lib/camp-user-auth";

/** GET: 查询当前访客的营地扫码登录态（不泄露任何敏感凭证） */
export async function GET() {
  try {
    const session = await getCampUserSession();
    if (!session.loggedIn) {
      const res = jsonOk({ loggedIn: false, expired: session.expired });
      if (session.expired) clearCampUserCookie(res);
      return res;
    }
    const honorRegion = await resolveCampUserHonorRegion(session.account, { timeoutMs: 2500 });
    const latestAccount = getCampAuthAccount(session.account.userId) ?? session.account;
    const playerZone = await resolveCampUserZone(latestAccount, { timeoutMs: 2500 });
    return jsonOk({
      ...session.info,
      honorProvince: honorRegion.province || undefined,
      honorCity: honorRegion.city || undefined,
      playerZone: playerZone || undefined,
    });
  } catch (err) {
    return handleRouteError(err);
  }
}

/** DELETE: 仅清除当前浏览器登录 cookie，不从后台备用账号池删除 */
export async function DELETE() {
  try {
    const res = jsonOk({ loggedIn: false, expired: false });
    clearCampUserCookie(res);
    return res;
  } catch (err) {
    return handleRouteError(err);
  }
}
