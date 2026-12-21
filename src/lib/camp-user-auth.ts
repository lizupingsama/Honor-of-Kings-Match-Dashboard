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
import {
  getCampUserProfile,
  getProfile,
  getProfileHeroList,
  withPreferredCampUser,
} from "./camp/camp-api";
import type { PowerZone } from "./hero-power-api";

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

export type CampUserLiveHeroPower = {
  heroId: string;
  heroName: string;
  combatPower: number;
  honorDesc?: string;
};

export type CampUserLiveHeroProfile = {
  roleId: string;
  roleName: string | null;
  playerZone: PowerZone | null;
  fetchedAt: string;
  heroPowers: Record<string, CampUserLiveHeroPower>;
};

const LIVE_HERO_POWER_TTL_MS = 5 * 60 * 1000;
const LIVE_HERO_POWER_ERROR_BACKOFF_MS = 5 * 60 * 1000;
const SELF_SYNC_COOLDOWN_MS = 10 * 60 * 1000;

const globalForCampUserLive = globalThis as unknown as {
  __wzryCampLiveHeroCache?: Map<string, { data: CampUserLiveHeroProfile; expiresAt: number }>;
  __wzryCampLiveHeroInflight?: Map<string, Promise<CampUserLiveHeroProfile | null>>;
  __wzryCampLiveHeroErrorBackoff?: Map<string, number>;
  __wzryCampSelfSyncRunning?: Set<string>;
  __wzryCampSelfSyncAttemptedAt?: Map<string, number>;
};

const liveHeroCache =
  globalForCampUserLive.__wzryCampLiveHeroCache ??
  (globalForCampUserLive.__wzryCampLiveHeroCache = new Map());
const liveHeroInflight =
  globalForCampUserLive.__wzryCampLiveHeroInflight ??
  (globalForCampUserLive.__wzryCampLiveHeroInflight = new Map());
const liveHeroErrorBackoff =
  globalForCampUserLive.__wzryCampLiveHeroErrorBackoff ??
  (globalForCampUserLive.__wzryCampLiveHeroErrorBackoff = new Map());
const selfSyncRunning =
  globalForCampUserLive.__wzryCampSelfSyncRunning ??
  (globalForCampUserLive.__wzryCampSelfSyncRunning = new Set());
const selfSyncAttemptedAt =
  globalForCampUserLive.__wzryCampSelfSyncAttemptedAt ??
  (globalForCampUserLive.__wzryCampSelfSyncAttemptedAt = new Map());

function mapAreaIdToPowerZone(areaId: unknown): PowerZone | null {
  const num = Number(areaId);
  if (num === 1) return "aqq";
  if (num === 2) return "iqq";
  if (num === 3) return "awx";
  if (num === 4) return "iwx";
  return null;
}

/**
 * 实时拉取当前登录营地账号主页常用英雄的英雄战力（5 分钟内存缓存、并发去重、失败退避与超时保护）。
 */
export async function resolveCampUserHeroPowers(
  account: CampAuthAccount,
  opts?: { force?: boolean; timeoutMs?: number },
): Promise<CampUserLiveHeroProfile | null> {
  const userId = account.userId;
  const cachedEntry = liveHeroCache.get(userId);
  const cachedData = cachedEntry?.data ?? null;

  if (!opts?.force) {
    if (cachedEntry && Date.now() < cachedEntry.expiresAt) {
      return cachedEntry.data;
    }
    const lastErrorAt = liveHeroErrorBackoff.get(userId);
    if (lastErrorAt && Date.now() - lastErrorAt < LIVE_HERO_POWER_ERROR_BACKOFF_MS) {
      return cachedData;
    }
  }

  let promise = liveHeroInflight.get(userId);
  if (!promise) {
    promise = (async () => {
      try {
        const res = await withPreferredCampUser(userId, async () => {
          const profileRes = await getProfile(userId);
          const profileData = (
            profileRes && typeof profileRes === "object" && "data" in profileRes && profileRes.data
              ? profileRes.data
              : profileRes
          ) as {
            targetRoleId?: string | number;
            roleList?: Array<{
              roleId?: string | number;
              roleName?: string;
              areaId?: string | number;
            }>;
          };
          const roleList = Array.isArray(profileData?.roleList) ? profileData.roleList : [];
          const targetRoleId =
            profileData?.targetRoleId != null && String(profileData.targetRoleId) !== "0"
              ? String(profileData.targetRoleId)
              : "";
          const role =
            (targetRoleId
              ? roleList.find((r) => String(r?.roleId) === targetRoleId)
              : undefined) || roleList[0];
          const roleId = role?.roleId != null ? String(role.roleId).trim() : targetRoleId;
          if (!roleId || roleId === "0") {
            return null;
          }

          const heroRes = await getProfileHeroList(userId, roleId);
          const heroData = (
            heroRes && typeof heroRes === "object" && "data" in heroRes && heroRes.data
              ? heroRes.data
              : heroRes
          ) as {
            heroList?: Array<{
              basicInfo?: {
                heroId?: number | string;
                title?: string;
                heroFightPower?: number | string;
              };
              honorTitle?: {
                desc?: {
                  abbr?: string;
                  full?: string;
                };
              };
            }>;
          };

          const heroPowers: Record<string, CampUserLiveHeroPower> = {};
          const list = Array.isArray(heroData?.heroList) ? heroData.heroList : [];
          for (const item of list) {
            const heroIdNum = Number(item?.basicInfo?.heroId);
            const power = Number(item?.basicInfo?.heroFightPower);
            if (!Number.isFinite(heroIdNum) || heroIdNum <= 0) continue;
            if (!Number.isFinite(power) || power <= 0) continue;
            const key = String(Math.round(heroIdNum));
            const honorDesc =
              item?.honorTitle?.desc?.abbr?.trim() ||
              item?.honorTitle?.desc?.full?.trim() ||
              undefined;
            heroPowers[key] = {
              heroId: key,
              heroName: String(item?.basicInfo?.title || key).trim(),
              combatPower: Math.round(power),
              ...(honorDesc ? { honorDesc } : {}),
            };
          }

          const profile: CampUserLiveHeroProfile = {
            roleId,
            roleName: typeof role?.roleName === "string" ? role.roleName.trim() || null : null,
            playerZone: mapAreaIdToPowerZone(role?.areaId),
            fetchedAt: new Date().toISOString(),
            heroPowers,
          };
          return profile;
        });

        if (res) {
          liveHeroCache.set(userId, {
            data: res,
            expiresAt: Date.now() + LIVE_HERO_POWER_TTL_MS,
          });
          liveHeroErrorBackoff.delete(userId);
          return res;
        }
        liveHeroErrorBackoff.set(userId, Date.now());
        return cachedData;
      } catch {
        liveHeroErrorBackoff.set(userId, Date.now());
        console.warn("[camp-user-auth] 获取常用英雄战力失败", maskCampId(userId));
        return cachedData;
      } finally {
        liveHeroInflight.delete(userId);
      }
    })();
    liveHeroInflight.set(userId, promise);
  }

  const timeoutMs = opts?.timeoutMs ?? 3500;
  if (timeoutMs <= 0) {
    return promise;
  }

  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<CampUserLiveHeroProfile | null>((resolve) => {
        timer = setTimeout(() => resolve(cachedData), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function isCampUserSelfSyncRunning(userId: string): boolean {
  return selfSyncRunning.has(userId.trim());
}

/** 防重判定：同一营地账号在运行中或 10 分钟冷却期内不重复触发后台自同步 */
export function tryScheduleCampUserSelfSync(userId: string): boolean {
  const id = userId.trim();
  if (!id) return false;
  if (selfSyncRunning.has(id)) return false;
  const lastAt = selfSyncAttemptedAt.get(id);
  if (lastAt && Date.now() - lastAt < SELF_SYNC_COOLDOWN_MS) {
    return false;
  }
  selfSyncRunning.add(id);
  selfSyncAttemptedAt.set(id, Date.now());
  return true;
}

/** 后台自动同步当前登录营地账号的个人档案与近 100 场对局战力历史（吞错防阻断） */
export async function runCampUserSelfSync(userId: string): Promise<void> {
  const id = userId.trim();
  if (!id) return;
  selfSyncRunning.add(id);
  try {
    const { lookupPlayerByCampId, startPlayerSync } = await import("./player-service");
    await withPreferredCampUser(id, async () => {
      const { pendingSync } = await lookupPlayerByCampId(id);
      if (pendingSync) {
        await startPlayerSync(pendingSync);
      }
    });
  } catch (err) {
    console.warn(
      "[camp-user-auth] 自动同步个人战绩失败",
      maskCampId(id),
      err instanceof Error ? err.message : String(err),
    );
  } finally {
    selfSyncRunning.delete(id);
  }
}
