import { SignJWT, jwtVerify } from "jose";
import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { deriveSecretBytes, timingSafeEqualString } from "./crypto-utils";

export const ADMIN_TOKEN_COOKIE = "wzry_admin_token";
const LEGACY_ADMIN_TOKEN_COOKIE = "admin_token";
export const ADMIN_DEVICE_COOKIE = "admin_device_pass";
export const ADMIN_DEVICE_HINT_COOKIE = "admin_device_hint";

function readBoundedIntEnv(name: string, fallback: number, min: number, max: number): number {
  const raw = Number(process.env[name]);
  if (!Number.isFinite(raw) || raw <= 0) return fallback;
  return Math.min(max, Math.max(min, Math.floor(raw)));
}

function getAdminCookiePath(): string {
  return (process.env.NEXT_BASE_PATH || process.env.NEXT_PUBLIC_BASE_PATH || "").replace(
    /\/$/,
    "",
  ) || "/";
}

function isSecureCookie(): boolean {
  if (process.env.COOKIE_SECURE === "false") return false;
  return process.env.NODE_ENV === "production";
}

function getAdminSessionMaxAge(): number {
  return readBoundedIntEnv("ADMIN_SESSION_HOURS", 168, 1, 720) * 60 * 60;
}

function getDevicePassMaxAge(): number {
  return readBoundedIntEnv("ADMIN_DEVICE_PASS_DAYS", 180, 1, 365) * 60 * 60 * 24;
}

function createStatusError(message: string, status: number): Error & { status: number } {
  const err = new Error(message) as Error & { status: number };
  err.status = status;
  return err;
}

/**
 * 读取独立的 ADMIN_SECRET（绝不复用 ADMIN_PASSWORD）。
 * 生产环境缺失时直接 Fail-Closed 抛 503。
 */
function getRawAdminSecret(): string {
  const secret = process.env.ADMIN_SECRET?.trim() || "";
  if (secret) return secret;
  if (process.env.NODE_ENV === "production") {
    throw createStatusError("管理后台签名密钥 ADMIN_SECRET 未配置", 503);
  }
  return "dev-only-admin-secret";
}

function getAdminTokenSecret(): Uint8Array {
  const secret = process.env.ADMIN_SECRET?.trim() || "";
  if (secret) {
    return deriveSecretBytes("admin-session-jwt:v1", secret);
  }
  if (process.env.NODE_ENV === "production") {
    throw createStatusError("管理后台签名密钥 ADMIN_SECRET 未配置", 503);
  }
  return deriveSecretBytes("admin-session-jwt:dev", "dev-only-admin-secret");
}

function getConfiguredDeviceKey(): string {
  return process.env.ADMIN_DEVICE_KEY?.trim() || "";
}

export function isAdminDevicePassEnabled(): boolean {
  return Boolean(getConfiguredDeviceKey());
}

export function verifyAdminDeviceKey(candidate: string): boolean {
  const configured = getConfiguredDeviceKey();
  if (!configured || !candidate) return false;
  return timingSafeEqualString(candidate, configured);
}

/**
 * 设备通行证签名密钥同时绑定 ADMIN_SECRET 与 ADMIN_DEVICE_KEY：
 * 轮换任意一个环境变量即可立即吊销所有已签发的设备通行证。
 */
function getDevicePassSigningKey(): Uint8Array {
  const deviceKey = getConfiguredDeviceKey();
  if (!deviceKey) {
    throw createStatusError("设备通行证密钥 ADMIN_DEVICE_KEY 未配置", 503);
  }
  const adminSecret = getRawAdminSecret();
  return deriveSecretBytes("admin-device-pass:v1", adminSecret, deviceKey);
}

export function getAdminPassword(): string | null {
  const configured = process.env.ADMIN_PASSWORD;
  if (configured !== undefined && configured.length > 0) {
    return configured;
  }
  if (process.env.NODE_ENV === "production") {
    return null;
  }
  return "admin";
}

export function verifyAdminPassword(input: string): { ok: true } | { ok: false; misconfigured: boolean } {
  const expected = getAdminPassword();
  if (expected === null) {
    return { ok: false, misconfigured: true };
  }
  if (timingSafeEqualString(input, expected)) {
    return { ok: true };
  }
  return { ok: false, misconfigured: false };
}

export async function createAdminToken() {
  const maxAge = getAdminSessionMaxAge();
  return new SignJWT({ role: "admin" })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime(`${maxAge}s`)
    .sign(getAdminTokenSecret());
}

export async function verifyAdminToken(token: string | undefined | null) {
  if (!token) return false;
  try {
    const { payload } = await jwtVerify(token, getAdminTokenSecret());
    return payload.role === "admin";
  } catch {
    return false;
  }
}

export async function createAdminDevicePassToken() {
  const maxAge = getDevicePassMaxAge();
  return new SignJWT({ role: "admin_device", v: 1 })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime(`${maxAge}s`)
    .sign(getDevicePassSigningKey());
}

export async function verifyAdminDevicePassToken(token: string | undefined | null): Promise<boolean> {
  if (!isAdminDevicePassEnabled()) return true;
  if (!token) return false;
  try {
    const { payload } = await jwtVerify(token, getDevicePassSigningKey());
    return payload.role === "admin_device";
  } catch {
    return false;
  }
}

export async function isAdminDeviceAuthorized(): Promise<boolean> {
  if (!isAdminDevicePassEnabled()) return true;
  const jar = await cookies();
  return verifyAdminDevicePassToken(jar.get(ADMIN_DEVICE_COOKIE)?.value);
}

export async function isAdminAuthenticated() {
  if (!(await isAdminDeviceAuthorized())) return false;
  const jar = await cookies();
  return verifyAdminToken(jar.get(ADMIN_TOKEN_COOKIE)?.value);
}

function appendExpireCookieHeader(
  res: NextResponse,
  name: string,
  path: string,
  opts: { httpOnly: boolean; sameSite: "lax" | "strict" },
) {
  const parts = [
    `${name}=`,
    `Path=${path}`,
    "Max-Age=0",
    "Expires=Thu, 01 Jan 1970 00:00:00 GMT",
    `SameSite=${opts.sameSite === "strict" ? "Strict" : "Lax"}`,
  ];
  if (opts.httpOnly) parts.push("HttpOnly");
  if (isSecureCookie()) parts.push("Secure");
  res.headers.append("Set-Cookie", parts.join("; "));
}

function expireCookieOnPaths(
  res: NextResponse,
  name: string,
  opts: { httpOnly: boolean; sameSite: "lax" | "strict" },
) {
  const secure = isSecureCookie();
  const basePath = getAdminCookiePath();
  res.cookies.set(name, "", {
    httpOnly: opts.httpOnly,
    sameSite: opts.sameSite,
    secure,
    path: basePath,
    maxAge: 0,
  });
  // 使用 headers.append 追加根路径清理头，避免 ResponseCookies 按 name 去重覆盖
  if (basePath !== "/") {
    appendExpireCookieHeader(res, name, "/", opts);
  }
}

function expireLegacyAdminTokenCookies(res: NextResponse) {
  const basePath = getAdminCookiePath();
  appendExpireCookieHeader(res, LEGACY_ADMIN_TOKEN_COOKIE, "/", {
    httpOnly: true,
    sameSite: "lax",
  });
  if (basePath !== "/") {
    appendExpireCookieHeader(res, LEGACY_ADMIN_TOKEN_COOKIE, basePath, {
      httpOnly: true,
      sameSite: "strict",
    });
  }
}

export function setAdminDevicePassCookies(res: NextResponse, token: string) {
  const maxAge = getDevicePassMaxAge();
  const secure = isSecureCookie();
  const path = getAdminCookiePath();
  res.cookies.set(ADMIN_DEVICE_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure,
    path,
    maxAge,
  });
  // 仅用于控制前端导航栏是否显示「后台」入口，真正的鉴权只认 HttpOnly 签名 Cookie
  res.cookies.set(ADMIN_DEVICE_HINT_COOKIE, "1", {
    httpOnly: false,
    sameSite: "lax",
    secure,
    path,
    maxAge,
  });
}

export function clearAdminDevicePassCookies(res: NextResponse) {
  expireCookieOnPaths(res, ADMIN_DEVICE_COOKIE, { httpOnly: true, sameSite: "lax" });
  expireCookieOnPaths(res, ADMIN_DEVICE_HINT_COOKIE, { httpOnly: false, sameSite: "lax" });
}

export function setAdminCookie(res: NextResponse, token: string) {
  res.cookies.set(ADMIN_TOKEN_COOKIE, token, {
    httpOnly: true,
    sameSite: "strict",
    secure: isSecureCookie(),
    path: getAdminCookiePath(),
    maxAge: getAdminSessionMaxAge(),
  });
  // 主动清理旧版 admin_token（Path=/ 与 Path=/wzry），避免浏览器残留旧 Cookie
  expireLegacyAdminTokenCookies(res);
}

export function clearAdminCookie(res: NextResponse) {
  expireCookieOnPaths(res, ADMIN_TOKEN_COOKIE, { httpOnly: true, sameSite: "strict" });
  expireLegacyAdminTokenCookies(res);
}

export async function requireAdmin() {
  if (!(await isAdminDeviceAuthorized())) {
    throw createStatusError("Not Found", 404);
  }
  const ok = await isAdminAuthenticated();
  if (!ok) {
    throw createStatusError("未登录或无权限", 401);
  }
}
