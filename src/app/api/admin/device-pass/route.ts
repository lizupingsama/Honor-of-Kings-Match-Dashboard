import { NextResponse } from "next/server";
import {
  clearAdminCookie,
  clearAdminDevicePassCookies,
  createAdminDevicePassToken,
  isAdminDeviceAuthorized,
  isAdminDevicePassEnabled,
  setAdminDevicePassCookies,
  verifyAdminDeviceKey,
} from "@/lib/admin-auth";
import {
  checkDevicePassRateLimit,
  clearDevicePassFailures,
  recordDevicePassFailure,
} from "@/lib/admin-rate-limit";
import { extractClientIp } from "@/lib/client-ip";
import { sleepWithJitter } from "@/lib/crypto-utils";

export const dynamic = "force-dynamic";
export const revalidate = 0;

const NO_STORE_HEADERS = {
  "Cache-Control": "no-store, no-cache, must-revalidate, proxy-revalidate",
  Pragma: "no-cache",
  "Referrer-Policy": "no-referrer",
};

function notFoundResponse() {
  return new NextResponse("Not Found", { status: 404, headers: NO_STORE_HEADERS });
}

export async function GET(req: Request) {
  if (!isAdminDevicePassEnabled()) {
    return notFoundResponse();
  }

  const ip = extractClientIp(req.headers.get("x-forwarded-for"), req.headers.get("x-real-ip"));
  const limit = checkDevicePassRateLimit(ip);
  if (!limit.allowed) {
    console.warn(`[admin-device-pass] blocked ip=${ip} retryAfter=${limit.retryAfterSeconds}s`);
    return notFoundResponse();
  }

  const key = new URL(req.url).searchParams.get("key")?.trim() || "";
  if (!key || !verifyAdminDeviceKey(key)) {
    const fail = recordDevicePassFailure(ip);
    console.warn(
      `[admin-device-pass] invalid key ip=${ip} ipFailures=${fail.ipFailures} locked=${fail.locked}`,
    );
    await sleepWithJitter(1000, 250);
    return notFoundResponse();
  }

  try {
    clearDevicePassFailures(ip);
    const token = await createAdminDevicePassToken();
    const base = (process.env.NEXT_BASE_PATH || process.env.NEXT_PUBLIC_BASE_PATH || "").replace(
      /\/$/,
      "",
    );
    const target = `${base}/admin/login`;
    // 必须使用相对 Location，避免反向代理下 req.url 暴露 127.0.0.1:3000
    const res = new NextResponse(null, {
      status: 303,
      headers: {
        Location: target,
        ...NO_STORE_HEADERS,
      },
    });
    setAdminDevicePassCookies(res, token);
    console.info(`[admin-device-pass] activated ip=${ip}`);
    return res;
  } catch (err) {
    console.error("[admin-device-pass] activation error:", err instanceof Error ? err.message : err);
    return NextResponse.json(
      { ok: false, error: "管理后台未完成安全配置，请检查环境变量" },
      { status: 503, headers: NO_STORE_HEADERS },
    );
  }
}

export async function DELETE() {
  if (!(await isAdminDeviceAuthorized())) {
    return notFoundResponse();
  }
  const res = NextResponse.json(
    { ok: true, data: { revoked: true } },
    { headers: NO_STORE_HEADERS },
  );
  clearAdminDevicePassCookies(res);
  clearAdminCookie(res);
  return res;
}
