import { SignJWT, jwtVerify } from "jose";
import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import {
  getCampAuthAccount,
  isCampAccountAuthInvalid,
  isCampAuthReady,
  maskCampId,
  type CampAuthAccount,
} from "./camp/auth-store";

export const CAMP_USER_COOKIE = "camp_user_token";
const MAX_AGE = 60 * 60 * 24 * 365; // 1 year; actual validity tracks Camp account state

export type UserCampAuthInfo = {
  loggedIn: boolean;
  expired?: boolean;
  userId?: string;
  nickname?: string;
  avatar?: string;
  lastLoginAt?: string;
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
    },
  };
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
