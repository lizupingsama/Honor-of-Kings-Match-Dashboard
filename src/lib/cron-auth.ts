import { isAdminAuthenticated } from "./admin-auth";
import { timingSafeEqualString } from "./crypto-utils";

/**
 * 定时任务接口鉴权（生产环境 Fail-Closed）。
 * - 若配置了 CRON_SECRET：严格校验 Authorization: Bearer <CRON_SECRET>（恒定时间比对）。
 * - 若 allowAdmin 为 true：已通过设备通行证 + 管理员登录的会话也可手动触发。
 * - 若未配置 CRON_SECRET：生产环境默认拒绝，仅非生产环境放行以便本地调试。
 */
export async function isCronAuthorized(
  req: Request,
  opts?: { allowAdmin?: boolean },
): Promise<boolean> {
  const secret = process.env.CRON_SECRET?.trim() || "";
  if (secret) {
    const auth = req.headers.get("authorization") || "";
    const expected = `Bearer ${secret}`;
    if (timingSafeEqualString(auth, expected)) {
      return true;
    }
  }

  if (opts?.allowAdmin && (await isAdminAuthenticated())) {
    return true;
  }

  if (!secret) {
    return process.env.NODE_ENV !== "production";
  }

  return false;
}
