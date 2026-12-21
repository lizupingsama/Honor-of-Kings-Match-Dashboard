import { requireAdmin } from "@/lib/admin-auth";
import { handleRouteError, jsonError, jsonOk } from "@/lib/api";
import {
  createCampQrLoginSession,
  getCampAuthStatus,
  normalizeCampQrPlatform,
  pollCampQrLoginOnce,
  writeCampAuth,
} from "@/lib/camp";

/** POST: 发起扫码登录（支持微信 / QQ），返回二维码 */
export async function POST(req: Request) {
  try {
    await requireAdmin();
    const raw = await req.text();
    let requestedPlatform: unknown;
    if (raw.trim()) {
      try {
        const body = JSON.parse(raw) as { platform?: unknown };
        requestedPlatform = body?.platform;
      } catch {
        return jsonError("请求参数格式错误", 400);
      }
    }
    const platform = normalizeCampQrPlatform(requestedPlatform);
    if (!platform) {
      return jsonError("不支持的登录方式", 400);
    }

    const session = await createCampQrLoginSession(platform);
    return jsonOk({
      taskId: session.taskId,
      platform: session.platform,
      qrcodeBase64: session.qrcodeBase64,
      expiresAt: session.expiresAt,
    });
  } catch (err) {
    return handleRouteError(err);
  }
}

/** GET: 轮询扫码状态 ?taskId= */
export async function GET(req: Request) {
  try {
    await requireAdmin();
    const taskId = new URL(req.url).searchParams.get("taskId")?.trim();
    if (!taskId) {
      return jsonError("缺少 taskId", 400);
    }

    const result = await pollCampQrLoginOnce(taskId);

    if (result.status === "success") {
      // upsert：多账号并存，同 userId 则更新
      writeCampAuth(result.account, { source: "admin" });
      return jsonOk({
        status: "success" as const,
        auth: getCampAuthStatus(),
        addedUserId: result.account.userId,
      });
    }

    return jsonOk({
      status: result.status,
      statusCode: "statusCode" in result ? result.statusCode : undefined,
      message: "message" in result ? result.message : undefined,
    });
  } catch (err) {
    return handleRouteError(err);
  }
}
