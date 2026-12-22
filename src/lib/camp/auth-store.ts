import fs from "node:fs";
import path from "node:path";

export type CampAuthAccount = {
  userId: string;
  token: string;
  userKey: string;
  encodeRes: string;
  openId?: string;
  gameOpenId?: string;
  gameRoleId?: string;
  gameServerId?: string;
  accessToken?: string;
  refreshToken?: string;
  appOpenid?: string;
  avatar?: string;
  nickname?: string;
  snsnickname?: string;
  expires?: string;
  loginPlatform?: string;
  lastLoginAt?: string;
  xLogUid?: string;
  /** ISO：频控冷却截止时间 */
  cooledUntil?: string;
  /** ISO：最近一次触发频控的时间 */
  lastRateLimitAt?: string;
  /** 累计触发频控次数 */
  rateLimitCount?: number;
  /** 最近一次导致跳过该号的原因 */
  lastSkipReason?: "rate_limit" | "auth";
  /** 登录态是否已失效（需重新扫码） */
  authInvalid?: boolean;
  /** 登录态失效时间 */
  invalidatedAt?: string;
  /** 账号来源：用户扫码或管理后台添加 */
  source?: "user" | "admin";
  /** 营地 IP 属地（来自 /userprofile/profile 的 profile.ipProperty） */
  ipProperty?: string;
  /** ISO：最近一次拉取 IP 属地的时间 */
  ipPropertyFetchedAt?: string;
  /** 当前绑定游戏角色所在区服 */
  playerZone?: "aqq" | "awx" | "iqq" | "iwx";
  /** ISO：最近一次解析角色区服的时间 */
  playerZoneFetchedAt?: string;
  /** 营地荣耀战区省份（来自 /game/profile/herolist honorTitle.region.provinceName） */
  honorProvince?: string;
  /** 营地荣耀战区城市（来自 /game/profile/herolist honorTitle.region.cityName） */
  honorCity?: string;
  /** ISO：最近一次解析荣耀战区的时间 */
  honorRegionFetchedAt?: string;
};

export type CampAuthAccountStatus = {
  userId: string;
  nickname?: string;
  lastLoginAt?: string;
  expires?: string;
  available: boolean;
  cooledUntil?: string;
  rateLimited?: boolean;
  lastRateLimitAt?: string;
  rateLimitCount?: number;
  lastSkipReason?: "rate_limit" | "auth";
  authInvalid?: boolean;
  source?: "user" | "admin";
  loginPlatform?: string;
};

export type CampAuthStatus = {
  loggedIn: boolean;
  count: number;
  availableCount: number;
  cooledCount: number;
  authInvalidCount: number;
  userId?: string;
  nickname?: string;
  lastLoginAt?: string;
  expires?: string;
  accounts: CampAuthAccountStatus[];
};

type CampAuthFile = {
  accounts: CampAuthAccount[];
};

const AUTH_PATH = path.join(process.cwd(), "data", "camp-auth.json");

/** 频控后账号冷却时长，默认 5 分钟 */
function cooldownMs() {
  const n = Number(process.env.CAMP_ACCOUNT_COOLDOWN_MS || "300000");
  return Number.isFinite(n) && n >= 0 ? n : 300_000;
}

export function maskCampId(value: string, keepStart = 3, keepEnd = 3) {
  if (!value) return "";
  if (value.length <= keepStart + keepEnd) return "***";
  return `${value.slice(0, keepStart)}***${value.slice(-keepEnd)}`;
}

export function isCampAuthReady(auth: CampAuthAccount | null | undefined): auth is CampAuthAccount {
  return Boolean(auth?.token && auth?.userId && (auth?.userKey || auth?.encodeRes));
}

export function isCampAccountAuthInvalid(account: CampAuthAccount | null | undefined): boolean {
  return Boolean(account?.authInvalid || account?.lastSkipReason === "auth");
}

function isCooled(account: CampAuthAccount, now = Date.now()) {
  if (!account.cooledUntil) return false;
  const until = Date.parse(account.cooledUntil);
  return Number.isFinite(until) && until > now;
}

function isAccountAvailable(account: CampAuthAccount, now = Date.now()) {
  return isCampAuthReady(account) && !isCampAccountAuthInvalid(account) && !isCooled(account, now);
}

function toStatusRow(account: CampAuthAccount, now = Date.now()): CampAuthAccountStatus {
  const authInvalid = isCampAccountAuthInvalid(account);
  const cooled = !authInvalid && isCooled(account, now);
  let lastRateLimitAt = account.lastRateLimitAt;
  if (!lastRateLimitAt && account.lastSkipReason === "rate_limit" && account.cooledUntil) {
    const untilMs = Date.parse(account.cooledUntil);
    if (Number.isFinite(untilMs)) {
      lastRateLimitAt = new Date(untilMs - cooldownMs()).toISOString();
    }
  }
  // 管理后台需要真实 userId 以便删除/切换；勿脱敏
  return {
    userId: account.userId,
    nickname: account.nickname || account.snsnickname || undefined,
    lastLoginAt: account.lastLoginAt,
    expires: account.expires || undefined,
    available: isAccountAvailable(account, now),
    cooledUntil: cooled ? account.cooledUntil : undefined,
    rateLimited: cooled && account.lastSkipReason === "rate_limit" ? true : undefined,
    lastRateLimitAt,
    rateLimitCount: account.rateLimitCount,
    lastSkipReason: account.lastSkipReason,
    authInvalid: authInvalid || undefined,
    source: account.source,
    loginPlatform: account.loginPlatform || undefined,
  };
}

function normalizeFile(raw: unknown): CampAuthFile {
  if (!raw || typeof raw !== "object") return { accounts: [] };

  const obj = raw as Record<string, unknown>;

  // 新格式：{ accounts: [...] }
  if (Array.isArray(obj.accounts)) {
    return {
      accounts: obj.accounts.filter((item): item is CampAuthAccount =>
        isCampAuthReady(item as CampAuthAccount),
      ),
    };
  }

  // 旧格式：单个账号对象
  if (isCampAuthReady(obj as unknown as CampAuthAccount)) {
    return { accounts: [obj as unknown as CampAuthAccount] };
  }

  return { accounts: [] };
}

function readAuthFile(): CampAuthFile {
  try {
    if (!fs.existsSync(AUTH_PATH)) return { accounts: [] };
    const raw = fs.readFileSync(AUTH_PATH, "utf8");
    return normalizeFile(JSON.parse(raw));
  } catch {
    return { accounts: [] };
  }
}

function writeAuthFile(file: CampAuthFile) {
  const dir = path.dirname(AUTH_PATH);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(AUTH_PATH, JSON.stringify(file, null, 2), "utf8");
}

/** 兼容旧调用：返回第一个可用账号，否则第一个账号 */
export function readCampAuth(): CampAuthAccount | null {
  const { accounts } = readAuthFile();
  if (accounts.length === 0) return null;
  return pickAvailableCampAuth() || accounts[0] || null;
}

export function listCampAuthAccounts(): CampAuthAccount[] {
  return readAuthFile().accounts;
}

export function getCampAuthAccount(userId: string): CampAuthAccount | null {
  const id = userId.trim();
  if (!id) return null;
  return readAuthFile().accounts.find((a) => a.userId === id) || null;
}

/** 扫码登录：按 userId upsert，不覆盖其它账号 */
export function writeCampAuth(
  account: CampAuthAccount,
  opts?: { source?: "user" | "admin" },
) {
  if (!isCampAuthReady(account)) {
    throw new Error("营地登录态不完整，无法保存");
  }
  const file = readAuthFile();
  const idx = file.accounts.findIndex((a) => a.userId === account.userId);
  const existing = idx >= 0 ? file.accounts[idx] : undefined;
  const source =
    existing?.source === "admin" && opts?.source !== "admin"
      ? "admin"
      : (opts?.source ?? existing?.source);
  const next: CampAuthAccount = {
    ...account,
    cooledUntil: undefined,
    lastRateLimitAt: undefined,
    rateLimitCount: undefined,
    lastSkipReason: undefined,
    authInvalid: undefined,
    invalidatedAt: undefined,
    ...(source ? { source } : {}),
  };
  if (idx >= 0) {
    file.accounts[idx] = { ...existing, ...next };
  } else {
    file.accounts.push(next);
  }
  writeAuthFile(file);
}

/** 仅更新指定账号的营地 IP 属地缓存字段，不影响其它状态 */
export function updateCampAuthIpProperty(
  userId: string,
  ipProperty: string | undefined,
) {
  const id = userId.trim();
  if (!id) return;
  const file = readAuthFile();
  const idx = file.accounts.findIndex((a) => a.userId === id);
  if (idx < 0) return;
  const normalized = ipProperty?.trim() || undefined;
  file.accounts[idx] = {
    ...file.accounts[idx],
    ipProperty: normalized,
    ipPropertyFetchedAt: new Date().toISOString(),
  };
  writeAuthFile(file);
}

/** 仅更新指定账号的游戏角色区服缓存字段，不影响其它状态 */
export function updateCampAuthPlayerZone(
  userId: string,
  playerZone: "aqq" | "awx" | "iqq" | "iwx" | undefined,
) {
  const id = userId.trim();
  if (!id) return;
  const file = readAuthFile();
  const idx = file.accounts.findIndex((a) => a.userId === id);
  if (idx < 0) return;
  file.accounts[idx] = {
    ...file.accounts[idx],
    playerZone: playerZone || undefined,
    playerZoneFetchedAt: new Date().toISOString(),
  };
  writeAuthFile(file);
}

/** 仅更新指定账号的营地荣耀战区缓存字段，不影响其它状态 */
export function updateCampAuthHonorRegion(
  userId: string,
  region: { province?: string; city?: string } | undefined,
) {
  const id = userId.trim();
  if (!id) return;
  const file = readAuthFile();
  const idx = file.accounts.findIndex((a) => a.userId === id);
  if (idx < 0) return;
  const province = region?.province?.trim() || undefined;
  const city = region?.city?.trim() || undefined;
  file.accounts[idx] = {
    ...file.accounts[idx],
    honorProvince: province,
    honorCity: city,
    honorRegionFetchedAt: new Date().toISOString(),
  };
  writeAuthFile(file);
}

export function removeCampAuth(userId: string) {
  const id = userId.trim();
  if (!id) return false;
  const file = readAuthFile();
  const before = file.accounts.length;
  file.accounts = file.accounts.filter((a) => a.userId !== id);
  if (file.accounts.length === before) return false;
  if (file.accounts.length === 0) {
    clearCampAuth();
  } else {
    writeAuthFile(file);
  }
  return true;
}

export function clearCampAuth() {
  try {
    if (fs.existsSync(AUTH_PATH)) fs.unlinkSync(AUTH_PATH);
  } catch {
    // ignore
  }
}

const globalForCampAuth = globalThis as unknown as {
  __wzryCampAuthCursor?: number;
};

export function pickAvailableCampAuth(
  excludeUserIds: Iterable<string> = [],
  preferredUserId?: string,
): CampAuthAccount | null {
  const exclude = new Set([...excludeUserIds].map(String).filter(Boolean));
  const now = Date.now();
  const { accounts } = readAuthFile();
  const avail = accounts.filter(
    (account) => !exclude.has(account.userId) && isAccountAvailable(account, now),
  );
  if (avail.length === 0) return null;

  if (preferredUserId) {
    const preferred = avail.find((account) => account.userId === preferredUserId);
    if (preferred) return preferred;
  }

  const cursor = globalForCampAuth.__wzryCampAuthCursor ?? 0;
  const picked = avail[cursor % avail.length];
  globalForCampAuth.__wzryCampAuthCursor = (cursor + 1) >>> 0;
  return picked;
}

export function markCampAuthCooldown(
  userId: string,
  reason: "rate_limit" | "auth",
  durationMs?: number,
) {
  const file = readAuthFile();
  const idx = file.accounts.findIndex((a) => a.userId === userId);
  if (idx < 0) return;

  if (reason === "auth") {
    file.accounts[idx] = {
      ...file.accounts[idx],
      authInvalid: true,
      invalidatedAt: new Date().toISOString(),
      cooledUntil: undefined,
      lastSkipReason: "auth",
    };
  } else {
    const nowIso = new Date().toISOString();
    const ms = durationMs ?? cooldownMs();
    const cooledUntil = new Date(Date.now() + ms).toISOString();
    file.accounts[idx] = {
      ...file.accounts[idx],
      cooledUntil,
      lastRateLimitAt: nowIso,
      rateLimitCount: (file.accounts[idx].rateLimitCount ?? 0) + 1,
      lastSkipReason: "rate_limit",
      authInvalid: undefined,
      invalidatedAt: undefined,
    };
  }
  writeAuthFile(file);
}

export function getCampAuthStatus(): CampAuthStatus {
  const now = Date.now();
  const accounts = readAuthFile().accounts;
  const rows = accounts.map((a) => toStatusRow(a, now));
  const available = accounts.filter((a) => isAccountAvailable(a, now));
  const cooledCount = accounts.filter(
    (a) => !isCampAccountAuthInvalid(a) && isCooled(a, now),
  ).length;
  const authInvalidCount = accounts.filter((a) => isCampAccountAuthInvalid(a)).length;
  const primary = available[0] || accounts[0];

  if (!primary) {
    return {
      loggedIn: false,
      count: 0,
      availableCount: 0,
      cooledCount: 0,
      authInvalidCount: 0,
      accounts: [],
    };
  }

  return {
    loggedIn: available.length > 0,
    count: accounts.length,
    availableCount: available.length,
    cooledCount,
    authInvalidCount,
    userId: maskCampId(primary.userId),
    nickname: primary.nickname || primary.snsnickname || undefined,
    lastLoginAt: primary.lastLoginAt,
    expires: primary.expires || undefined,
    accounts: rows,
  };
}

export function requireCampAuth(): CampAuthAccount {
  const auth = pickAvailableCampAuth();
  if (!auth) {
    const total = listCampAuthAccounts().length;
    if (total > 0) {
      throw new Error("营地账号均处于冷却或不可用，请稍后重试或添加新账号");
    }
    throw new Error("未找到可用营地登录态，请先扫码登录王者营地账号");
  }
  return auth;
}
