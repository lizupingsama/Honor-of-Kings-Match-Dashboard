import { after } from "next/server";
import { handleRouteError, jsonError, jsonOk } from "@/lib/api";
import {
  createCampQrLoginSession,
  getCampAuthAccount,
  maskCampId,
  normalizeCampQrPlatform,
  pollCampQrLoginOnce,
  writeCampAuth,
} from "@/lib/camp";
import {
  createCampUserToken,
  resolveCampUserHonorRegion,
  resolveCampUserIpProperty,
  resolveCampUserZone,
  runCampUserSelfSync,
  setCampUserCookie,
  tryScheduleCampUserSelfSync,
} from "@/lib/camp-user-auth";
import { extractClientIp } from "@/lib/client-ip";

const QR_RATE_WINDOW_MS = 60_000;
const QR_RATE_MAX_REQUESTS = 8;

const globalForQrRate = globalThis as unknown as {
  __wzryPublicQrHits?: Map<string, number[]>;
};
const qrHitsByIp =
  globalForQrRate.__wzryPublicQrHits ??
  (globalForQrRate.__wzryPublicQrHits = new Map<string, number[]>());

function isQrRateLimited(ip: string, now = Date.now()) {
  const recent = (qrHitsByIp.get(ip) || []).filter((ts) => now - ts < QR_RATE_WINDOW_MS);
  if (recent.length >= QR_RATE_MAX_REQUESTS) {
    qrHitsByIp.set(ip, recent);
    return true;
  }
  recent.push(now);
  qrHitsByIp.set(ip, recent);
  if (qrHitsByIp.size > 1000) {
    for (const [key, timestamps] of qrHitsByIp) {
      const active = timestamps.filter((ts) => now - ts < QR_RATE_WINDOW_MS);
      if (active.length === 0) qrHitsByIp.delete(key);
    }
  }
  return false;
}

/** POST: 发起公开扫码登录（支持微信 / QQ），返回二维码 */
export async function POST(req: Request) {
  try {
    const ip = extractClientIp(
      req.headers.get("x-forwarded-for"),
      req.headers.get("x-real-ip"),
    );
    if (isQrRateLimited(ip)) {
      return jsonError("获取二维码过于频繁，请稍后再试", 429);
    }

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

/** GET: 轮询扫码状态 ?taskId=；成功后写入后台账号池并下发长期 cookie */
export async function GET(req: Request) {
  try {
    const taskId = new URL(req.url).searchParams.get("taskId")?.trim();
    if (!taskId) {
      return jsonError("缺少 taskId", 400);
    }

    const result = await pollCampQrLoginOnce(taskId);

    if (result.status === "success") {
      writeCampAuth(result.account, { source: "user" });
      const [ipProperty, honorRegion] = await Promise.all([
        resolveCampUserIpProperty(result.account, {
          force: true,
          timeoutMs: 3000,
        }),
        resolveCampUserHonorRegion(result.account, {
          force: true,
          timeoutMs: 3000,
        }),
      ]);
      const latestAccount = getCampAuthAccount(result.account.userId) ?? result.account;
      const playerZone =
        latestAccount.playerZone ||
        (await resolveCampUserZone(latestAccount, {
          force: true,
          timeoutMs: 2500,
        }));
      const token = await createCampUserToken(result.account.userId);
      const res = jsonOk({
        status: "success" as const,
        auth: {
          loggedIn: true,
          userId: maskCampId(result.account.userId),
          nickname: result.account.nickname || result.account.snsnickname || undefined,
          avatar: result.account.avatar || undefined,
          lastLoginAt: result.account.lastLoginAt,
          ipProperty: ipProperty || undefined,
          honorProvince: honorRegion.province || undefined,
          honorCity: honorRegion.city || undefined,
          playerZone: playerZone || undefined,
        },
      });
      setCampUserCookie(res, token);
      if (tryScheduleCampUserSelfSync(result.account.userId)) {
        after(() => runCampUserSelfSync(result.account.userId));
      }
      return res;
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
