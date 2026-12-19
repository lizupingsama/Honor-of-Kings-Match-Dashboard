import { SignJWT, jwtVerify } from "jose";
import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import {
  getCampAuthAccount,
  isCampAccountAuthInvalid,
  isCampAuthReady,
  maskCampId,
  updateCampAuthIpProperty,
  type CampAuthAccount,
} from "./camp/auth-store";
import { getCampUserProfile, withPreferredCampUser } from "./camp/camp-api";

export const CAMP_USER_COOKIE = "camp_user_token";
const MAX_AGE = 60 * 60 * 24 * 365; // 1 year; actual validity tracks Camp account state

export type UserCampAuthInfo = {
  loggedIn: boolean;
  expired?: boolean;
  userId?: string;
  nickname?: string;
  avatar?: string;
  lastLoginAt?: string;
  ipProperty?: string;
};

export type CampUserSessionResult =
  | { loggedIn: false; expired: boolean }
  | { loggedIn: true; expired: false; account: CampAuthAccount; info: UserCampAuthInfo };

export class CampUserAuthRequiredError extends Error {
  status = 401;
  code = "camp_auth_required" as const;
  expired: boolean;

  constructor(message: string, expired = false) {
    super(message);
    this.expired = expired;
  }
}

function getSecret() {
  const secret =
    process.env.CAMP_AUTH_SECRET ||
    process.env.ADMIN_SECRET ||
    process.env.ADMIN_PASSWORD ||
    "dev-admin-secret";
  return new TextEncoder().encode(secret);
}

export async function createCampUserToken(campUserId: string) {
  return new SignJWT({ role: "camp_user", campUserId })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime(`${MAX_AGE}s`)
    .sign(getSecret());
}

export async function verifyCampUserToken(token?: string | null): Promise<string | null> {
  if (!token) return null;
  try {
    const { payload } = await jwtVerify(token, getSecret());
    if (payload.role !== "camp_user") return null;
    const campUserId = typeof payload.campUserId === "string" ? payload.campUserId.trim() : "";
    return campUserId || null;
  } catch {
    return null;
  }
}

export function setCampUserCookie(res: NextResponse, token: string) {
  res.cookies.set(CAMP_USER_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: MAX_AGE,
  });
}

export function clearCampUserCookie(res: NextResponse) {
  res.cookies.set(CAMP_USER_COOKIE, "", {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 0,
  });
}

export async function getCampUserSession(): Promise<CampUserSessionResult> {
  const jar = await cookies();
  const token = jar.get(CAMP_USER_COOKIE)?.value;
  if (!token) {
    return { loggedIn: false, expired: false };
  }

  const campUserId = await verifyCampUserToken(token);
  if (!campUserId) {
    return { loggedIn: false, expired: true };
  }

  const account = getCampAuthAccount(campUserId);
  if (!account || !isCampAuthReady(account) || isCampAccountAuthInvalid(account)) {
    return { loggedIn: false, expired: true };
  }

  return {
    loggedIn: true,
    expired: false,
    account,
    info: {
      loggedIn: true,
      userId: maskCampId(account.userId),
      nickname: account.nickname || account.snsnickname || undefined,
      avatar: account.avatar || undefined,
      lastLoginAt: account.lastLoginAt,
      ipProperty: account.ipProperty || undefined,
    },
  };
}

const IP_PROPERTY_TTL_MS = 6 * 60 * 60 * 1000;
const IP_PROPERTY_ERROR_BACKOFF_MS = 10 * 60 * 1000;

const globalForIpProperty = globalThis as unknown as {
  __wzryCampIpInflight?: Map<string, Promise<string | null>>;
  __wzryCampIpErrorBackoff?: Map<string, number>;
};

const ipInflight =
  globalForIpProperty.__wzryCampIpInflight ??
  (globalForIpProperty.__wzryCampIpInflight = new Map<string, Promise<string | null>>());
const ipErrorBackoff =
  globalForIpProperty.__wzryCampIpErrorBackoff ??
  (globalForIpProperty.__wzryCampIpErrorBackoff = new Map<string, number>());

/**
 * 解析当前营地账号的 IP 属地（带 6 小时持久化缓存、并发去重、失败退避与超时保护）。
 */
export async function resolveCampUserIpProperty(
  account: CampAuthAccount,
  opts?: { force?: boolean; timeoutMs?: number },
): Promise<string | null> {
  const userId = account.userId;
  const cachedIp = account.ipProperty?.trim() || null;

  if (!opts?.force) {
    const fetchedAtMs = account.ipPropertyFetchedAt
      ? Date.parse(account.ipPropertyFetchedAt)
      : Number.NaN;
    if (Number.isFinite(fetchedAtMs) && Date.now() - fetchedAtMs < IP_PROPERTY_TTL_MS) {
      return cachedIp;
    }
    const lastErrorAt = ipErrorBackoff.get(userId);
    if (lastErrorAt && Date.now() - lastErrorAt < IP_PROPERTY_ERROR_BACKOFF_MS) {
      return cachedIp;
    }
  }

  let promise = ipInflight.get(userId);
  if (!promise) {
    promise = (async () => {
      try {
        const res = await withPreferredCampUser(userId, () =>
          getCampUserProfile(userId),
        );
        const raw = (
          res?.data as { profile?: { ipProperty?: unknown } } | undefined
        )?.profile?.ipProperty;
        const ipProperty = typeof raw === "string" ? raw.trim() : "";
        updateCampAuthIpProperty(userId, ipProperty || undefined);
        ipErrorBackoff.delete(userId);
        return ipProperty || null;
      } catch {
        ipErrorBackoff.set(userId, Date.now());
        console.warn("[camp-user-auth] 获取 IP 属地失败", maskCampId(userId));
        return cachedIp;
      } finally {
        ipInflight.delete(userId);
      }
    })();
    ipInflight.set(userId, promise);
  }

  const timeoutMs = opts?.timeoutMs ?? 4000;
  if (timeoutMs <= 0) {
    return promise;
  }

  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<string | null>((resolve) => {
        timer = setTimeout(() => resolve(cachedIp), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function requireCampUserAuth(): Promise<CampAuthAccount> {
  const session = await getCampUserSession();
  if (!session.loggedIn) {
    throw new CampUserAuthRequiredError(
      session.expired
        ? "您的王者营地登录已失效，请重新扫码登录王者营地账号"
        : "当前账号过多，查询次数不足，请先扫码登录王者营地账号",
      session.expired,
    );
  }
  return session.account;
}
