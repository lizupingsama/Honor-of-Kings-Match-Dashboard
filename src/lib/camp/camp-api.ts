import crypto from "node:crypto";
import { AsyncLocalStorage } from "node:async_hooks";
import { decrypt as xxteaDecrypt, encrypt as xxteaEncrypt } from "./xxtea";
import {
  listCampAuthAccounts,
  markCampAuthCooldown,
  pickAvailableCampAuth,
  type CampAuthAccount,
} from "./auth-store";
import { DEFAULT_PUBLIC_KEY } from "./wechat-login";

const MAIN_BASE = "https://kohcamp.qq.com";

type AuthDefaults = {
  gameAreaId: string;
  gameUserSex: string;
  kohDimGender: string;
  serverTimeOffsetMs: number;
  userAgent: string;
  xClientProto: string;
  contentEncrypt: string;
  acceptEncrypt: string;
  noEncrypt: string;
  isTrpcRequest: string;
  cChannelId: string;
  cClientVersionCode: string;
  cClientVersionName: string;
  cCurrentGameId: string;
  cGameId: string;
  cGzip: string;
  cIsArm64: string;
  cSupportArm64: string;
  cSystem: string;
  cSystemVersionCode: string;
  cSystemVersionName: string;
  cpuHardware: string;
  tinkerId: string;
  publicKey: string;
};

const DEFAULTS: AuthDefaults = {
  gameAreaId: "1",
  gameUserSex: "1",
  kohDimGender: "2",
  serverTimeOffsetMs: 0,
  userAgent: "okhttp/4.9.1",
  xClientProto: "https",
  contentEncrypt: "",
  acceptEncrypt: "",
  noEncrypt: "1",
  isTrpcRequest: "true",
  cChannelId: "10003391",
  cClientVersionCode: "2057981110",
  cClientVersionName: "10.121.1111",
  cCurrentGameId: "20001",
  cGameId: "20001",
  cGzip: "1",
  cIsArm64: "true",
  cSupportArm64: "true",
  cSystem: "android",
  cSystemVersionCode: "34",
  cSystemVersionName: "14",
  cpuHardware: "qcom",
  tinkerId: "2057981110_64_0",
  publicKey: DEFAULT_PUBLIC_KEY,
};

export class CampApiError extends Error {
  code: "auth" | "hidden" | "rate_limit" | "upstream" | "not_found";
  constructor(message: string, code: CampApiError["code"] = "upstream") {
    super(message);
    this.code = code;
  }
}

type ResolvedAuth = CampAuthAccount & AuthDefaults & { xLogUid: string };

function str(value: unknown, fallback = "") {
  if (value === null || value === undefined || value === "") return fallback;
  return String(value);
}

function buildPublicKeyPem(publicKey: string) {
  const chunks = publicKey.match(/.{1,64}/g) || [publicKey];
  return `-----BEGIN PUBLIC KEY-----\n${chunks.join("\n")}\n-----END PUBLIC KEY-----`;
}

function resolveAuth(account: CampAuthAccount): ResolvedAuth {
  return {
    ...DEFAULTS,
    ...account,
    xLogUid: account.xLogUid || crypto.randomUUID().toUpperCase(),
    publicKey: DEFAULTS.publicKey,
    gameAreaId: DEFAULTS.gameAreaId,
    gameUserSex: DEFAULTS.gameUserSex,
    kohDimGender: DEFAULTS.kohDimGender,
  };
}

function decodeEncodeRes(auth: ResolvedAuth) {
  if (!auth.encodeRes) return null;
  try {
    const decrypted = crypto.publicDecrypt(
      {
        key: buildPublicKeyPem(auth.publicKey),
        padding: crypto.constants.RSA_PKCS1_PADDING,
      },
      Buffer.from(auth.encodeRes, "base64"),
    );
    return JSON.parse(decrypted.toString("utf8")) as { userKey?: string };
  } catch {
    return null;
  }
}

function resolveUserKey(auth: ResolvedAuth) {
  if (auth.userKey) return auth.userKey;
  return decodeEncodeRes(auth)?.userKey || "";
}

function getTimestamp(auth: ResolvedAuth) {
  return Date.now() + auth.serverTimeOffsetMs;
}

function buildNonce(prefix: string, timestamp: number) {
  return `${prefix}${crypto.randomUUID().replace(/-/g, "")}:${timestamp}`;
}

function generateEncodeParam(auth: ResolvedAuth) {
  const userKey = resolveUserKey(auth);
  if (!userKey) return "";
  const timestamp = getTimestamp(auth);
  const payload = JSON.stringify({
    timestamp,
    nonce: buildNonce(`${auth.userId}:`, timestamp),
  });
  return xxteaEncrypt(Buffer.from(payload, "utf8"), Buffer.from(userKey, "utf8")).toString(
    "base64",
  );
}

function generateSpecialEncodeParam(auth: ResolvedAuth) {
  const timestamp = getTimestamp(auth);
  const payload = JSON.stringify({
    timestamp,
    nonce: buildNonce(":", timestamp),
  });
  return crypto
    .publicEncrypt(
      {
        key: buildPublicKeyPem(auth.publicKey),
        padding: crypto.constants.RSA_PKCS1_PADDING,
      },
      Buffer.from(payload, "utf8"),
    )
    .toString("base64");
}

function buildTraceparent() {
  const traceId = crypto.randomBytes(16).toString("hex");
  const spanId = crypto.randomBytes(8).toString("hex");
  return `00-${traceId}-${spanId}-01`;
}

function getAuthHeaders(auth: ResolvedAuth): Record<string, string> {
  const headers: Record<string, string> = {
    Host: "kohcamp.qq.com",
    "Content-Type": "application/json; charset=UTF-8",
    "User-Agent": auth.userAgent,
    "Content-Encrypt": auth.contentEncrypt,
    "Accept-Encrypt": auth.acceptEncrypt,
    NOENCRYPT: auth.noEncrypt,
    "X-Client-Proto": auth.xClientProto,
    "x-log-uid": auth.xLogUid,
    traceparent: buildTraceparent(),
    istrpcrequest: auth.isTrpcRequest,
    cchannelid: auth.cChannelId,
    cclientversioncode: auth.cClientVersionCode,
    cclientversionname: auth.cClientVersionName,
    ccurrentgameid: auth.cCurrentGameId,
    cgameid: auth.cGameId,
    cgzip: auth.cGzip,
    cisarm64: auth.cIsArm64,
    crand: String(Date.now()),
    csupportarm64: auth.cSupportArm64,
    csystem: auth.cSystem,
    csystemversioncode: auth.cSystemVersionCode,
    csystemversionname: auth.cSystemVersionName,
    cpuhardware: auth.cpuHardware,
    gameareaid: auth.gameAreaId,
    gameid: auth.cGameId,
    gameusersex: auth.gameUserSex,
    tinkerid: auth.tinkerId,
    token: auth.token,
    userid: auth.userId,
    kohdimgender: auth.kohDimGender,
  };

  if (auth.openId) headers.openid = auth.openId;
  if (auth.gameOpenId) headers.gameopenid = auth.gameOpenId;
  if (auth.gameRoleId) headers.gameroleid = auth.gameRoleId;
  if (auth.gameServerId) headers.gameserverid = auth.gameServerId;

  const encodeParam = generateEncodeParam(auth);
  if (encodeParam) {
    headers.encodeParam = encodeParam;
  } else {
    headers.specialEncodeParam = generateSpecialEncodeParam(auth);
  }

  return headers;
}

function decryptCampResponse(text: string, auth: ResolvedAuth) {
  const userKey = resolveUserKey(auth);
  if (!userKey) {
    throw new CampApiError("接口响应已加密，但登录态缺少 userKey", "auth");
  }
  const decrypted = xxteaDecrypt(Buffer.from(text.trim(), "base64"), Buffer.from(userKey, "utf8"));
  return decrypted.toString("utf8").replace(/\0+$/g, "");
}

async function parseResponse(response: Response, auth: ResolvedAuth) {
  const encryptParamErr =
    response.headers.get("encryptparamerr") || response.headers.get("encryptParamErr");
  if (encryptParamErr) {
    throw new CampApiError(
      `营地安全参数校验失败 (${encryptParamErr})，请重新扫码登录`,
      "auth",
    );
  }

  const returnCode = response.headers.get("returncode") || response.headers.get("returnCode");
  const returnMsgRaw = response.headers.get("returnmsg") || response.headers.get("returnMsg") || "";
  let returnMsg = returnMsgRaw;
  try {
    returnMsg = decodeURIComponent(returnMsgRaw);
  } catch {
    // keep raw
  }

  const text = await response.text();
  const payloadText =
    response.headers.get("campencrypt") === "true" ? decryptCampResponse(text, auth) : text;

  if (!payloadText && returnCode) {
    return { returnCode: Number(returnCode) || returnCode, returnMsg };
  }

  try {
    return JSON.parse(payloadText) as Record<string, unknown>;
  } catch {
    if (!response.ok && response.headers.get("campencrypt") !== "true") {
      throw new CampApiError(`营地接口响应异常 (HTTP ${response.status})`, "upstream");
    }
    throw new CampApiError("营地接口返回无法解析，请重新扫码登录", "auth");
  }
}

function isAuthFailure(data: Record<string, unknown>) {
  const msg = str(data.returnMsg || data.message || data.msg);
  return /登录|登录态|token|鉴权|安全参数|重新登录/i.test(msg);
}

const preferredCampUserStorage = new AsyncLocalStorage<string>();

export function withPreferredCampUser<T>(userId: string, fn: () => Promise<T>): Promise<T> {
  return preferredCampUserStorage.run(userId, fn);
}

async function requestOnce(account: CampAuthAccount, endpoint: string, body: Record<string, unknown>) {
  const auth = resolveAuth(account);
  if (!auth.token || !auth.userId || (!auth.userKey && !auth.encodeRes)) {
    throw new CampApiError("营地登录态不完整，请重新扫码登录王者营地账号", "auth");
  }

  const url = `${MAIN_BASE}${endpoint}`;
  const headers = getAuthHeaders(auth);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);

  try {
    const response = await fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal: controller.signal,
      cache: "no-store",
    });
    clearTimeout(timer);
    const data = await parseResponse(response, auth);

    const code = Number(data.returnCode ?? 0);
    const message = str(data.returnMsg || data.message || data.msg);
    if (
      code === -10107 ||
      code === -30408 ||
      message.includes("隐藏了个人战绩") ||
      message.includes("隐藏了战绩")
    ) {
      throw new CampApiError("召唤师隐藏了个人战绩，请在王者营地开放战绩后重试", "hidden");
    }
    if (code === -30107 || message.includes("操作频繁") || message.includes("请求频繁")) {
      throw new CampApiError("操作频繁，请稍后重试", "rate_limit");
    }
    if (code !== 0 && code !== 200) {
      if (isAuthFailure(data)) {
        throw new CampApiError(
          message || "营地登录态已失效，请重新扫码登录",
          "auth",
        );
      }
      throw new CampApiError(
        message || `营地接口错误 (${code})`,
        "upstream",
      );
    }

    return data;
  } catch (err) {
    clearTimeout(timer);
    if (err instanceof CampApiError) throw err;
    if (err instanceof Error && err.name === "AbortError") {
      throw new CampApiError("营地接口请求超时", "upstream");
    }
    throw new CampApiError(
      err instanceof Error ? err.message : "营地接口请求失败",
      "upstream",
    );
  }
}

type RequestOptions = {
  /** 频控最多尝试多少个不同账号（默认不限制） */
  maxRateLimitAttempts?: number;
  /** 频控时是否标记账号全局冷却（默认 true；ranklist 设为 false 避免 IP 限流连累全池） */
  cooldownAccountOnRateLimit?: boolean;
};

/** 遇频控 / 登录失效时冷却当前账号并自动换号重试 */
async function request(
  endpoint: string,
  body: Record<string, unknown>,
  options?: RequestOptions,
) {
  const tried = new Set<string>();
  const preferredUserId = preferredCampUserStorage.getStore();
  let lastError: CampApiError | null = null;
  let rateLimitAttempts = 0;

  while (true) {
    const account = pickAvailableCampAuth(tried, preferredUserId);
    if (!account) break;

    tried.add(account.userId);
    try {
      return await requestOnce(account, endpoint, body);
    } catch (err) {
      if (!(err instanceof CampApiError)) throw err;
      lastError = err;
      if (err.code === "auth") {
        markCampAuthCooldown(account.userId, "auth");
        if (preferredUserId && account.userId === preferredUserId) {
          throw err;
        }
        continue;
      }
      if (err.code === "rate_limit") {
        if (options?.cooldownAccountOnRateLimit !== false) {
          markCampAuthCooldown(account.userId, "rate_limit");
        }
        rateLimitAttempts += 1;
        if (
          options?.maxRateLimitAttempts &&
          rateLimitAttempts >= options.maxRateLimitAttempts
        ) {
          break;
        }
        continue;
      }
      throw err;
    }
  }

  if (lastError) throw lastError;

  const total = listCampAuthAccounts().length;
  if (total > 0) {
    throw new CampApiError("营地账号均处于冷却或不可用，请稍后重试或添加新账号", "rate_limit");
  }
  throw new CampApiError("未找到可用营地登录态，请先扫码登录王者营地账号", "auth");
}

export async function getProfile(friendUserId: string) {
  return request("/game/koh/profile", {
    targetUserId: friendUserId,
    targetRoleId: "0",
    resVersion: "3",
    recommendPrivacy: "0",
    apiVersion: "2",
  });
}

export async function getMoreBattleList(
  friendUserId: string,
  options?: { lastTime?: number | string },
) {
  return request("/game/morebattlelist", {
    lastTime: options?.lastTime ?? 0,
    recommendPrivacy: 0,
    apiVersion: 5,
    friendUserId,
    option: 0,
  });
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 刷新固定：8 页、最多 100 条；不开放给玩家自行加拉 */
export const CAMP_BATTLE_SYNC_MAX_PAGES = 8;
export const CAMP_BATTLE_SYNC_MAX_MATCHES = 100;

/**
 * 翻页拉取 morebattlelist。
 * 官方接口不返回总页数，用 hasMore + lastTime 翻页。
 * - 全量：最多 8 页 / 100 条
 * - 增量：传入 stopAtExternalIds，从最新页往下拉，撞到已知对局即停
 */
export async function fetchMoreBattleListPages(
  friendUserId: string,
  options?: {
    maxPages?: number;
    maxMatches?: number;
    delayMs?: number;
    stopAtExternalIds?: Iterable<string>;
  },
) {
  const maxPages = Math.max(
    1,
    options?.maxPages ?? CAMP_BATTLE_SYNC_MAX_PAGES,
  );
  const delayMs = Math.max(
    0,
    options?.delayMs ??
      (Number(process.env.CAMP_BATTLE_PAGE_DELAY_MS || "400") || 400),
  );
  const maxMatches = Math.max(
    1,
    options?.maxMatches ?? CAMP_BATTLE_SYNC_MAX_MATCHES,
  );
  const stopAt = options?.stopAtExternalIds
    ? new Set(
        [...options.stopAtExternalIds]
          .map((id) => String(id || "").trim())
          .filter(Boolean),
      )
    : null;
  const incremental = Boolean(stopAt && stopAt.size > 0);

  const list: Record<string, unknown>[] = [];
  const seen = new Set<string>();
  let lastTime: number | string = 0;
  let pagesFetched = 0;
  let hasMore = true;
  let stoppedAtKnown = false;
  let invisible = false;

  while (hasMore && pagesFetched < maxPages) {
    if (pagesFetched > 0 && delayMs > 0) {
      await sleep(delayMs);
    }

    const res = await getMoreBattleList(friendUserId, { lastTime });
    const data =
      res && typeof res === "object" && "data" in res && res.data && typeof res.data === "object"
        ? (res.data as Record<string, unknown>)
        : (res as Record<string, unknown>);
    const pageList = Array.isArray(data.list)
      ? (data.list as Record<string, unknown>[])
      : Array.isArray(data.battle_list)
        ? (data.battle_list as Record<string, unknown>[])
        : [];
    const invisDes = str(data.invisDes);
    if (
      Boolean(data.invisible) ||
      (pageList.length === 0 && /隐藏|未开放/.test(invisDes))
    ) {
      invisible = true;
      hasMore = false;
      break;
    }

    for (const row of pageList) {
      const id = String(row.gameSeq || row.battleId || row.battle_id || "");
      const key =
        id ||
        [
          row.dtEventTime ?? row.dteventtime ?? "",
          row.heroId ?? "",
          row.killcnt ?? row.kills ?? "",
          row.deadcnt ?? row.deaths ?? "",
          row.assistcnt ?? row.assists ?? "",
        ].join("-");

      if (incremental && id && stopAt!.has(id)) {
        stoppedAtKnown = true;
        break;
      }
      if (seen.has(key)) continue;
      seen.add(key);
      list.push(row);
      if (list.length >= maxMatches) break;
    }

    pagesFetched += 1;
    if (stoppedAtKnown || list.length >= maxMatches) {
      hasMore = false;
      break;
    }

    hasMore = Boolean(data.hasMore);
    const nextLast = data.lastTime;
    if (nextLast == null || nextLast === "" || nextLast === lastTime) {
      hasMore = false;
    } else {
      lastTime = nextLast as number | string;
    }
  }

  return {
    list,
    pagesFetched,
    hasMore,
    maxPages,
    incremental,
    stoppedAtKnown,
    invisible,
  };
}

export async function getSeasonpage(roleId: string) {
  return request("/game/seasonpage", {
    recommendPrivacy: 0,
    seasonId: 0,
    roleId,
  });
}

export type BattleDetailParams = {
  gameSeq: string;
  gameSvr: string;
  relaySvr: string;
  battleType: number;
  targetRoleId: string;
};

/** 单场对局详情（含十人面板、出装等） */
export async function getBattleDetail(params: BattleDetailParams) {
  return request("/game/battledetail", {
    recommendPrivacy: 0,
    battleType: params.battleType,
    gameSvr: params.gameSvr,
    relaySvr: params.relaySvr,
    targetRoleId: params.targetRoleId,
    gameSeq: params.gameSeq,
  });
}

/** 荣耀战区树（一次请求返回 34 省 + 下级市/区县及 lowestRankScore） */
export async function getHonorDistricts(params: {
  heroId: number;
  areaId: number;
  includeMinScore?: boolean;
}) {
  return request("/game/honor/districts", {
    heroId: params.heroId,
    areaId: params.areaId,
    includeMinScore: params.includeMinScore ?? true,
  });
}

const RANKLIST_BACKOFF_MS = [
  30 * 60 * 1000, // 第 1 次熔断：30 分钟
  60 * 60 * 1000, // 第 2 次熔断：1 小时
  120 * 60 * 1000, // 第 3 次及以后：2 小时
] as const;

type RanklistCircuitState = {
  openUntil: number;
  consecutiveTrips: number;
};

const globalForRanklistCircuit = globalThis as unknown as {
  __wzryRanklistCircuit?: RanklistCircuitState;
};
const ranklistCircuit =
  globalForRanklistCircuit.__wzryRanklistCircuit ??
  (globalForRanklistCircuit.__wzryRanklistCircuit = {
    openUntil: 0,
    consecutiveTrips: 0,
  });

export type HonorRankListCircuitStatus = {
  open: boolean;
  openUntil: string | null;
  remainingMs: number;
  consecutiveTrips: number;
};

/** 查询 /game/honor/ranklist 接口级熔断状态 */
export function getHonorRankListCircuitStatus(): HonorRankListCircuitStatus {
  const now = Date.now();
  const remainingMs = Math.max(0, ranklistCircuit.openUntil - now);
  const open = remainingMs > 0;
  return {
    open,
    openUntil: open ? new Date(ranklistCircuit.openUntil).toISOString() : null,
    remainingMs,
    consecutiveTrips: ranklistCircuit.consecutiveTrips,
  };
}

/** 荣耀战力榜（adcode 支持省/市/区编码及全国编码：1561 全国百强小国标、156 国服最强榜；返回前 100 名；带接口级熔断与指数退避，避免连累账号池） */
export async function getHonorRankList(params: {
  heroId: number;
  areaId: number;
  adcode: number;
  roleId?: string;
}) {
  if (Date.now() < ranklistCircuit.openUntil) {
    throw new CampApiError("国标接口频控冷却中，请稍后再试", "rate_limit");
  }

  try {
    const res = await request(
      "/game/honor/ranklist",
      {
        recommendPrivacy: 0,
        areaId: params.areaId,
        adcode: params.adcode,
        roleId: params.roleId ?? "0",
        heroId: params.heroId,
      },
      {
        maxRateLimitAttempts: 2,
        cooldownAccountOnRateLimit: false,
      },
    );
    ranklistCircuit.consecutiveTrips = 0;
    ranklistCircuit.openUntil = 0;
    return res;
  } catch (err) {
    if (err instanceof CampApiError && err.code === "rate_limit") {
      ranklistCircuit.consecutiveTrips += 1;
      const backoffMs =
        RANKLIST_BACKOFF_MS[
          Math.min(
            ranklistCircuit.consecutiveTrips - 1,
            RANKLIST_BACKOFF_MS.length - 1,
          )
        ];
      ranklistCircuit.openUntil = Date.now() + backoffMs;
      console.warn(
        `[camp] /game/honor/ranklist 触发接口熔断（第 ${ranklistCircuit.consecutiveTrips} 次），暂停 ${Math.round(backoffMs / 60000)} 分钟（不影响省/市标与战绩同步）`,
      );
    }
    throw err;
  }
}

/** 获取营地用户主页基础资料（含 IP 属地 profile.ipProperty） */
export async function getCampUserProfile(targetUserId: string) {
  return request("/userprofile/profile", {
    targetUserId,
    friendUserId: targetUserId,
  });
}

/** 获取营地主页常用英雄列表（含实时 heroFightPower 与荣誉称号；targetRoleId 不可传 "0"） */
export async function getProfileHeroList(targetUserId: string, targetRoleId: string) {
  return request("/game/profile/herolist", {
    targetUserId,
    targetRoleId,
    recommendPrivacy: 0,
    apiVersion: 2,
  });
}

export const CAMP_SEARCH_TYPE = {
  /** 按王者营地昵称模糊搜索（data.data[0].userList） */
  CAMP_USER: 1005,
  /** 按王者荣耀游戏角色名模糊搜索（data.data[0].userRoleList） */
  USER_ROLE: 1011,
} as const;

export type CampSearchType =
  (typeof CAMP_SEARCH_TYPE)[keyof typeof CAMP_SEARCH_TYPE];

/** 王者营地模糊搜索（1011=游戏角色名，1005=营地昵称；areaId: 0=全部 1=安卓QQ 2=iOS QQ 3=安卓微信 4=iOS微信） */
export async function searchCampByType(params: {
  keyword: string;
  type: CampSearchType;
  page?: number;
  num?: number;
  areaId?: number;
}) {
  return request("/search/getbytype", {
    type: params.type,
    keyWord: params.keyword,
    page: Math.max(1, Math.floor(params.page ?? 1)),
    num: Math.min(20, Math.max(1, Math.floor(params.num ?? 10))),
    // 必须为 boolean，传数字 0 会触发上游 Go unmarshal 错误
    correct: false,
    sessionId: "",
    option: "",
    // 必须为 0，传 20001 上游返回空结果
    mGameId: 0,
    areaId: params.areaId && params.areaId > 0 ? Math.floor(params.areaId) : 0,
  });
}
