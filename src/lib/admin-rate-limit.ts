/**
 * 管理后台登录与设备通行证激活的内存限流器。
 * - 登录：单 IP + 全局双维度限制（抵御单 IP 爆破与代理池轮换撞库）。
 * - 设备通行证激活：仅单 IP 限制（避免公网扫描器触发全局锁影响本人激活新设备）。
 */

const MAX_IP_ENTRIES = 2000;
const PRUNE_INTERVAL_MS = 5 * 60 * 1000;

type FailureBucket = {
  count: number;
  windowStart: number;
  lockedUntil: number;
  lastSeen: number;
};

type RateLimitState = {
  loginByIp: Map<string, FailureBucket>;
  loginGlobal: FailureBucket;
  deviceByIp: Map<string, FailureBucket>;
  lastPruneAt: number;
};

const globalForRateLimit = globalThis as unknown as {
  __wzryAdminRateLimitState?: RateLimitState;
};

function getState(): RateLimitState {
  if (!globalForRateLimit.__wzryAdminRateLimitState) {
    globalForRateLimit.__wzryAdminRateLimitState = {
      loginByIp: new Map(),
      loginGlobal: { count: 0, windowStart: 0, lockedUntil: 0, lastSeen: 0 },
      deviceByIp: new Map(),
      lastPruneAt: 0,
    };
  }
  return globalForRateLimit.__wzryAdminRateLimitState;
}

function readPositiveIntEnv(name: string, fallback: number, min: number, max: number): number {
  const raw = Number(process.env[name]);
  if (!Number.isFinite(raw) || raw <= 0) return fallback;
  return Math.min(max, Math.max(min, Math.floor(raw)));
}

function getLoginConfig() {
  return {
    ipWindowMs: readPositiveIntEnv("ADMIN_LOGIN_IP_WINDOW_MINUTES", 15, 1, 1440) * 60_000,
    ipMaxFailures: readPositiveIntEnv("ADMIN_LOGIN_MAX_IP_FAILURES", 5, 1, 100),
    ipLockMs: readPositiveIntEnv("ADMIN_LOGIN_IP_LOCK_MINUTES", 30, 1, 1440) * 60_000,
    globalWindowMs: readPositiveIntEnv("ADMIN_LOGIN_GLOBAL_WINDOW_MINUTES", 60, 1, 1440) * 60_000,
    globalMaxFailures: readPositiveIntEnv("ADMIN_LOGIN_MAX_GLOBAL_FAILURES", 10, 1, 500),
    globalLockMs: readPositiveIntEnv("ADMIN_LOGIN_GLOBAL_LOCK_MINUTES", 60, 1, 1440) * 60_000,
  };
}

function getDeviceConfig() {
  return {
    ipWindowMs: 15 * 60_000,
    ipMaxFailures: 5,
    ipLockMs: 60 * 60_000,
  };
}

function normalizeIp(ip: string): string {
  const trimmed = ip.trim();
  return trimmed ? trimmed.slice(0, 64) : "unknown";
}

function pruneMap(map: Map<string, FailureBucket>, windowMs: number, now: number) {
  for (const [key, bucket] of map.entries()) {
    const windowExpired = now - bucket.windowStart >= windowMs;
    const lockExpired = bucket.lockedUntil <= now;
    if (windowExpired && lockExpired) {
      map.delete(key);
    }
  }
  if (map.size <= MAX_IP_ENTRIES) return;
  const entries = [...map.entries()].sort((a, b) => a[1].lastSeen - b[1].lastSeen);
  const toRemove = map.size - MAX_IP_ENTRIES;
  for (let i = 0; i < toRemove; i++) {
    map.delete(entries[i][0]);
  }
}

function maybePrune(state: RateLimitState, now: number) {
  if (now - state.lastPruneAt < PRUNE_INTERVAL_MS && state.loginByIp.size <= MAX_IP_ENTRIES && state.deviceByIp.size <= MAX_IP_ENTRIES) {
    return;
  }
  state.lastPruneAt = now;
  const loginCfg = getLoginConfig();
  const deviceCfg = getDeviceConfig();
  pruneMap(state.loginByIp, loginCfg.ipWindowMs, now);
  pruneMap(state.deviceByIp, deviceCfg.ipWindowMs, now);
}

function recordBucketFailure(
  bucket: FailureBucket,
  windowMs: number,
  maxFailures: number,
  lockMs: number,
  now: number,
): boolean {
  if (bucket.lockedUntil <= now && now - bucket.windowStart >= windowMs) {
    bucket.count = 0;
    bucket.windowStart = now;
  }
  if (bucket.windowStart === 0) {
    bucket.windowStart = now;
  }
  bucket.count += 1;
  bucket.lastSeen = now;
  if (bucket.count >= maxFailures) {
    bucket.lockedUntil = now + lockMs;
    return true;
  }
  return false;
}

function getOrCreateBucket(map: Map<string, FailureBucket>, key: string): FailureBucket {
  let bucket = map.get(key);
  if (!bucket) {
    bucket = { count: 0, windowStart: 0, lockedUntil: 0, lastSeen: 0 };
    map.set(key, bucket);
  }
  return bucket;
}

function remainingSeconds(lockedUntil: number, now: number): number {
  return Math.max(1, Math.ceil((lockedUntil - now) / 1000));
}

export type AdminLoginRateLimitResult =
  | { allowed: true }
  | { allowed: false; retryAfterSeconds: number; scope: "ip" | "global" };

export function checkAdminLoginRateLimit(ip: string): AdminLoginRateLimitResult {
  const now = Date.now();
  const state = getState();
  maybePrune(state, now);

  const key = normalizeIp(ip);
  const ipBucket = state.loginByIp.get(key);
  const globalBucket = state.loginGlobal;

  const ipLocked = ipBucket && ipBucket.lockedUntil > now;
  const globalLocked = globalBucket.lockedUntil > now;

  if (globalLocked && (!ipLocked || globalBucket.lockedUntil >= ipBucket.lockedUntil)) {
    return {
      allowed: false,
      scope: "global",
      retryAfterSeconds: remainingSeconds(globalBucket.lockedUntil, now),
    };
  }
  if (ipLocked) {
    return {
      allowed: false,
      scope: "ip",
      retryAfterSeconds: remainingSeconds(ipBucket.lockedUntil, now),
    };
  }
  return { allowed: true };
}

export function recordAdminLoginFailure(ip: string): {
  ipFailures: number;
  globalFailures: number;
  lockedScope?: "ip" | "global";
  retryAfterSeconds?: number;
} {
  const now = Date.now();
  const state = getState();
  const cfg = getLoginConfig();
  maybePrune(state, now);

  const key = normalizeIp(ip);
  const ipBucket = getOrCreateBucket(state.loginByIp, key);
  const ipLockedNow = recordBucketFailure(ipBucket, cfg.ipWindowMs, cfg.ipMaxFailures, cfg.ipLockMs, now);
  const globalLockedNow = recordBucketFailure(
    state.loginGlobal,
    cfg.globalWindowMs,
    cfg.globalMaxFailures,
    cfg.globalLockMs,
    now,
  );

  let lockedScope: "ip" | "global" | undefined;
  let retryAfterSeconds: number | undefined;
  if (globalLockedNow) {
    lockedScope = "global";
    retryAfterSeconds = remainingSeconds(state.loginGlobal.lockedUntil, now);
  } else if (ipLockedNow) {
    lockedScope = "ip";
    retryAfterSeconds = remainingSeconds(ipBucket.lockedUntil, now);
  }

  return {
    ipFailures: ipBucket.count,
    globalFailures: state.loginGlobal.count,
    ...(lockedScope ? { lockedScope, retryAfterSeconds } : {}),
  };
}

export function clearAdminLoginFailures(ip: string): void {
  const state = getState();
  state.loginByIp.delete(normalizeIp(ip));
}

export function checkDevicePassRateLimit(ip: string):
  | { allowed: true }
  | { allowed: false; retryAfterSeconds: number } {
  const now = Date.now();
  const state = getState();
  maybePrune(state, now);

  const bucket = state.deviceByIp.get(normalizeIp(ip));
  if (bucket && bucket.lockedUntil > now) {
    return {
      allowed: false,
      retryAfterSeconds: remainingSeconds(bucket.lockedUntil, now),
    };
  }
  return { allowed: true };
}

export function recordDevicePassFailure(ip: string): { ipFailures: number; locked: boolean } {
  const now = Date.now();
  const state = getState();
  const cfg = getDeviceConfig();
  maybePrune(state, now);

  const bucket = getOrCreateBucket(state.deviceByIp, normalizeIp(ip));
  const locked = recordBucketFailure(bucket, cfg.ipWindowMs, cfg.ipMaxFailures, cfg.ipLockMs, now);
  return { ipFailures: bucket.count, locked };
}

export function clearDevicePassFailures(ip: string): void {
  const state = getState();
  state.deviceByIp.delete(normalizeIp(ip));
}
