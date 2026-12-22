import { NextResponse } from "next/server";
import { z } from "zod";
import { requireAdmin, verifyAdminPassword } from "@/lib/admin-auth";
import {
  checkAdminLoginRateLimit,
  clearAdminLoginFailures,
  recordAdminLoginFailure,
} from "@/lib/admin-rate-limit";
import { handleRouteError, jsonOk } from "@/lib/api";
import { extractClientIp } from "@/lib/client-ip";
import { sleepWithJitter } from "@/lib/crypto-utils";
import { POWER_ZONES_LIST, type PowerZone } from "@/lib/hero-power-api";
import {
  clearManualSeasonStart,
  getEffectiveSeasonStart,
  getSeasonConfig,
  getZoneAutoSeasonReset,
  setManualSeasonStart,
} from "@/lib/hero-power-season";

export const dynamic = "force-dynamic";
export const revalidate = 0;

const NO_STORE_HEADERS = {
  "Cache-Control": "no-store, no-cache, must-revalidate, proxy-revalidate",
  Pragma: "no-cache",
};

const CONFIRM_SET_PHRASE = "确认开启新赛季";
const CONFIRM_CLEAR_PHRASE = "确认清除赛季标记";
const MAX_FUTURE_MS = 24 * 60 * 60 * 1000;
const MAX_PAST_MS = 730 * 24 * 60 * 60 * 1000;

const setSchema = z.object({
  password: z.string().min(1, "请输入管理员密码").max(256, "密码过长"),
  confirmed: z.literal(true, { message: "请勾选完成二次确认" }),
  confirmPhrase: z.literal(CONFIRM_SET_PHRASE, { message: "二次确认校验失败" }),
  seasonName: z.string().trim().max(40, "赛季名称过长").optional(),
  startAt: z.string().datetime({ message: "时间格式无效" }).optional(),
});

const clearSchema = z.object({
  password: z.string().min(1, "请输入管理员密码").max(256, "密码过长"),
  confirmed: z.literal(true, { message: "请勾选完成二次确认" }),
  confirmPhrase: z.literal(CONFIRM_CLEAR_PHRASE, { message: "二次确认校验失败" }),
});

function rateLimitedResponse(retryAfterSeconds: number) {
  const minutes = Math.max(1, Math.ceil(retryAfterSeconds / 60));
  return NextResponse.json(
    {
      ok: false,
      error: `密码错误次数过多，请 ${minutes} 分钟后再试`,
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

async function verifyPasswordOrRespond(req: Request, password: string) {
  const ip = extractClientIp(
    req.headers.get("x-forwarded-for"),
    req.headers.get("x-real-ip"),
  );
  const limit = checkAdminLoginRateLimit(ip);
  if (!limit.allowed) {
    console.warn(
      `[admin-hero-power-season] rate-limited scope=${limit.scope} ip=${ip} retryAfter=${limit.retryAfterSeconds}s`,
    );
    return { ok: false as const, ip, response: rateLimitedResponse(limit.retryAfterSeconds) };
  }

  const verified = verifyAdminPassword(password);
  if (!verified.ok) {
    if (verified.misconfigured) {
      return {
        ok: false as const,
        ip,
        response: NextResponse.json(
          { ok: false, error: "管理后台未完成安全配置，请检查环境变量" },
          { status: 503, headers: NO_STORE_HEADERS },
        ),
      };
    }
    const fail = recordAdminLoginFailure(ip);
    console.warn(
      `[admin-hero-power-season] password check failed ip=${ip} ipFailures=${fail.ipFailures} globalFailures=${fail.globalFailures}`,
    );
    await sleepWithJitter(1200, 300);
    if (fail.lockedScope && fail.retryAfterSeconds) {
      return { ok: false as const, ip, response: rateLimitedResponse(fail.retryAfterSeconds) };
    }
    return {
      ok: false as const,
      ip,
      response: NextResponse.json(
        { ok: false, error: "管理员密码错误" },
        { status: 401, headers: NO_STORE_HEADERS },
      ),
    };
  }

  clearAdminLoginFailures(ip);
  return { ok: true as const, ip };
}

function serializeEffective() {
  const effective = getEffectiveSeasonStart();
  return {
    startAt: effective.startAt ? effective.startAt.toISOString() : null,
    seasonName: effective.seasonName,
    source: effective.source,
  };
}

export async function GET() {
  try {
    await requireAdmin();
    const config = getSeasonConfig();
    const autoEntries = await Promise.all(
      POWER_ZONES_LIST.map(async (zone: PowerZone) => [zone, await getZoneAutoSeasonReset(zone)] as const),
    );
    const autoByZone = Object.fromEntries(autoEntries) as Record<
      PowerZone,
      Awaited<ReturnType<typeof getZoneAutoSeasonReset>>
    >;

    return jsonOk(
      {
        config,
        effective: serializeEffective(),
        autoByZone,
        confirmPhrases: {
          set: CONFIRM_SET_PHRASE,
          clear: CONFIRM_CLEAR_PHRASE,
        },
      },
      { headers: NO_STORE_HEADERS },
    );
  } catch (err) {
    return handleRouteError(err);
  }
}

export async function POST(req: Request) {
  try {
    await requireAdmin();
    const body = setSchema.parse(await req.json());
    const authCheck = await verifyPasswordOrRespond(req, body.password);
    if (!authCheck.ok) return authCheck.response;

    const nowMs = Date.now();
    const startAt = body.startAt ? new Date(body.startAt) : new Date(nowMs);
    if (
      Number.isNaN(startAt.getTime()) ||
      startAt.getTime() > nowMs + MAX_FUTURE_MS ||
      startAt.getTime() < nowMs - MAX_PAST_MS
    ) {
      return NextResponse.json(
        { ok: false, error: "新赛季开始时间超出允许范围（最多提前 24 小时或回溯 2 年）" },
        { status: 400, headers: NO_STORE_HEADERS },
      );
    }

    const config = setManualSeasonStart({
      startAt,
      seasonName: body.seasonName || null,
    });
    console.info(
      `[admin-hero-power-season] set seasonStartAt=${startAt.toISOString()} seasonName=${body.seasonName || "-"} ip=${authCheck.ip}`,
    );

    return jsonOk(
      {
        config,
        effective: serializeEffective(),
      },
      { headers: NO_STORE_HEADERS },
    );
  } catch (err) {
    return handleRouteError(err);
  }
}

export async function DELETE(req: Request) {
  try {
    await requireAdmin();
    const body = clearSchema.parse(await req.json());
    const authCheck = await verifyPasswordOrRespond(req, body.password);
    if (!authCheck.ok) return authCheck.response;

    const config = clearManualSeasonStart();
    console.info(`[admin-hero-power-season] cleared manual season marker ip=${authCheck.ip}`);

    return jsonOk(
      {
        config,
        effective: serializeEffective(),
      },
      { headers: NO_STORE_HEADERS },
    );
  } catch (err) {
    return handleRouteError(err);
  }
}
