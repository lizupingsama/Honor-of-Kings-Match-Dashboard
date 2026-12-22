import { NextResponse } from "next/server";
import { z } from "zod";
import {
  clearAdminCookie,
  createAdminToken,
  isAdminAuthenticated,
  isAdminDeviceAuthorized,
  isAdminDevicePassEnabled,
  setAdminCookie,
  verifyAdminPassword,
} from "@/lib/admin-auth";
import {
  checkAdminLoginRateLimit,
  clearAdminLoginFailures,
  recordAdminLoginFailure,
} from "@/lib/admin-rate-limit";
import { handleRouteError, jsonOk } from "@/lib/api";
import { extractClientIp } from "@/lib/client-ip";
import { sleepWithJitter } from "@/lib/crypto-utils";

export const dynamic = "force-dynamic";
export const revalidate = 0;

const NO_STORE_HEADERS = {
  "Cache-Control": "no-store, no-cache, must-revalidate, proxy-revalidate",
  Pragma: "no-cache",
};

const loginSchema = z.object({
  password: z.string().min(1, "请输入密码").max(256, "密码过长"),
});

function notFoundResponse() {
  return new NextResponse("Not Found", { status: 404, headers: NO_STORE_HEADERS });
}

function rateLimitedResponse(retryAfterSeconds: number) {
  const minutes = Math.max(1, Math.ceil(retryAfterSeconds / 60));
  return NextResponse.json(
    {
      ok: false,
      error: `尝试次数过多，请 ${minutes} 分钟后再试`,
      retryAfter: retryAfterSeconds,
    },
    {
      status: 429,
      headers: {
        ...NO_STORE_HEADERS,
        "Retry-After": String(retryAfterSeconds),
      },
    },
  );
}

export async function GET() {
  try {
    if (!(await isAdminDeviceAuthorized())) {
      return notFoundResponse();
    }
    const ok = await isAdminAuthenticated();
    return jsonOk(
      { authenticated: ok, devicePassEnabled: isAdminDevicePassEnabled() },
      { headers: NO_STORE_HEADERS },
    );
  } catch (err) {
    return handleRouteError(err);
  }
}

export async function POST(req: Request) {
  try {
    if (!(await isAdminDeviceAuthorized())) {
      return notFoundResponse();
    }

    const ip = extractClientIp(req.headers.get("x-forwarded-for"), req.headers.get("x-real-ip"));
    const limit = checkAdminLoginRateLimit(ip);
    if (!limit.allowed) {
      console.warn(
        `[admin-auth] rate-limited scope=${limit.scope} ip=${ip} retryAfter=${limit.retryAfterSeconds}s`,
      );
      return rateLimitedResponse(limit.retryAfterSeconds);
    }

    const body = loginSchema.parse(await req.json());
    const verified = verifyAdminPassword(body.password);
    if (!verified.ok) {
      if (verified.misconfigured) {
        console.error("[admin-auth] ADMIN_PASSWORD is not configured in production");
        return NextResponse.json(
          { ok: false, error: "管理后台未完成安全配置，请检查环境变量" },
          { status: 503, headers: NO_STORE_HEADERS },
        );
      }

      const fail = recordAdminLoginFailure(ip);
      console.warn(
        `[admin-auth] login failed ip=${ip} ipFailures=${fail.ipFailures} globalFailures=${fail.globalFailures}${fail.lockedScope ? ` locked=${fail.lockedScope}` : ""}`,
      );
      await sleepWithJitter(1500, 300);

      if (fail.lockedScope && fail.retryAfterSeconds) {
        return rateLimitedResponse(fail.retryAfterSeconds);
      }
      return NextResponse.json(
        { ok: false, error: "密码错误" },
        { status: 401, headers: NO_STORE_HEADERS },
      );
    }

    clearAdminLoginFailures(ip);
    const token = await createAdminToken();
    console.info(`[admin-auth] login success ip=${ip}`);
    const res = NextResponse.json(
      { ok: true, data: { authenticated: true } },
      { headers: NO_STORE_HEADERS },
    );
    setAdminCookie(res, token);
    return res;
  } catch (err) {
    return handleRouteError(err);
  }
}

export async function DELETE() {
  try {
    if (!(await isAdminDeviceAuthorized())) {
      return notFoundResponse();
    }
    const res = NextResponse.json(
      { ok: true, data: { authenticated: false } },
      { headers: NO_STORE_HEADERS },
    );
    clearAdminCookie(res);
    return res;
  } catch (err) {
    return handleRouteError(err);
  }
}
