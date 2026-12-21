import crypto from "node:crypto";
import {
  CAMP_BASE_URL,
  DEFAULT_PUBLIC_KEY,
  buildAccountFromLoginResponse,
  buildCampLoginCommonParams,
  buildCampLoginHeaders,
  buildSpecialEncodeParam,
  buildUuid,
  requestJson,
  type QrPollResult,
} from "./wechat-login";

const APPID_QQ = "1105200115";
const PTLOGIN_APPID = "716027609";
const PTLOGIN_DAID = "381";
const CONNECT_S_URL = "http://connect.qq.com";
const MOBILE_AUTH_URL =
  "https://openmobile.qq.com/oauth2.0/m_authorize?client_id=1105200115&response_type=token&scope=all%2Cserver_side&redirect_uri=auth%3A%2F%2Ftauth.qq.com%2F&style=qr&sdkp=a";
const MOBILE_AUTH_NO_QR_URL =
  "https://openmobile.qq.com/oauth2.0/m_authorize?client_id=1105200115&response_type=token&scope=all%2Cserver_side&redirect_uri=auth%3A%2F%2Ftauth.qq.com%2F&browser_error=1&sdkp=a";
const MOBILE_AUTH_POST_URL = "https://openmobile.qq.com/oauth2.0/m_authorize";
const MOBILE_GET_REDIRECT_URL =
  "https://openmobile.qq.com/oauth2.0/m_get_redirect_url";
const PTQR_SHOW_URL = "https://ssl.ptlogin2.qq.com/ptqrshow";
const PTQR_LOGIN_URL = "https://ssl.ptlogin2.qq.com/ptqrlogin";
const QQ_OAUTH_AUTHORIZE_URL = "https://graph.qq.com/oauth2.0/authorize";
const QQ_OAUTH_ME_URL = "https://graph.qq.com/oauth2.0/me";
const BROWSER_UA =
  "Mozilla/5.0 (Linux; Android 14; PHK110) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36";

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
const MAX_QR_SESSIONS = 200;

type CookieEntry = {
  name: string;
  value: string;
  domain: string;
};

export type QqLoginSession = {
  taskId: string;
  platform: "qq";
  xLogUid: string;
  xloginUrl: string;
  xloginQuery: string;
  qrsig: string;
  cookies: CookieEntry[];
  qrcodeBase64: string;
  createdAt: string;
  expiresAt: string;
  completingPromise?: Promise<QrPollResult>;
};

type ExtractedOAuthParams = {
  code?: string;
  serverSide?: string;
  accessToken?: string;
  openId?: string;
  expiresIn?: string;
  payToken?: string;
  pf?: string;
  pfKey?: string;
  redirectUriKey?: string;
};

type QqOAuthCredentials = {
  code?: string;
  serverSide?: string;
  accessToken?: string;
  openId?: string;
  expiresIn?: string;
  payToken?: string;
  pf?: string;
  pfKey?: string;
  jumpUrlSanitized?: string;
};

const globalForQqLogin = globalThis as unknown as {
  __wzryQqQrSessions?: Map<string, QqLoginSession>;
};
const sessions =
  globalForQqLogin.__wzryQqQrSessions ??
  (globalForQqLogin.__wzryQqQrSessions = new Map<string, QqLoginSession>());

function hash33(input: string): number {
  let e = 0;
  for (let i = 0; i < input.length; i++) {
    e += (e << 5) + input.charCodeAt(i);
  }
  return e & 2147483647;
}

function calcGtk(skey: string): number {
  let hash = 5381;
  for (let i = 0; i < skey.length; i++) {
    hash += (hash << 5) + skey.charCodeAt(i);
  }
  return hash & 2147483647;
}

function normalizeDomain(rawDomain: string) {
  return rawDomain.trim().replace(/^\.+/, "").toLowerCase();
}

function extractHost(targetUrl: string) {
  try {
    return new URL(targetUrl).hostname.toLowerCase();
  } catch {
    return "";
  }
}

function mergeResponseCookies(
  jar: CookieEntry[],
  headers: Headers,
  requestUrl: string,
) {
  const defaultDomain = extractHost(requestUrl);
  let rawCookies: string[] = [];
  if (typeof headers.getSetCookie === "function") {
    rawCookies = headers.getSetCookie();
  } else {
    const header = headers.get("set-cookie");
    if (header) {
      rawCookies = header.split(/,\s*(?=[^;,\s]+=)/);
    }
  }

  for (const raw of rawCookies) {
    const segments = raw.split(";").map((s) => s.trim()).filter(Boolean);
    const pair = segments[0];
    if (!pair) continue;
    const eqIdx = pair.indexOf("=");
    if (eqIdx <= 0) continue;
    const name = pair.slice(0, eqIdx).trim();
    const value = pair.slice(eqIdx + 1).trim();
    if (!name) continue;

    let domain = defaultDomain;
    for (let i = 1; i < segments.length; i++) {
      const attr = segments[i];
      const attrEq = attr.indexOf("=");
      if (attrEq > 0 && attr.slice(0, attrEq).trim().toLowerCase() === "domain") {
        const parsed = normalizeDomain(attr.slice(attrEq + 1));
        if (parsed) domain = parsed;
      }
    }
    if (!domain) continue;

    const existingIdx = jar.findIndex(
      (entry) => entry.domain === domain && entry.name === name,
    );
    if (!value || value.toLowerCase() === "deleted") {
      if (existingIdx >= 0) jar.splice(existingIdx, 1);
      continue;
    }

    if (existingIdx >= 0) {
      jar[existingIdx] = { name, value, domain };
    } else {
      jar.push({ name, value, domain });
    }
  }
}

function getCookiesMapForUrl(jar: CookieEntry[], targetUrl: string) {
  const targetHost = extractHost(targetUrl);
  const map = new Map<string, string>();
  if (!targetHost) return map;

  const matched = jar
    .filter(
      (entry) =>
        Boolean(entry.value) &&
        (targetHost === entry.domain || targetHost.endsWith(`.${entry.domain}`)),
    )
    .sort((a, b) => a.domain.length - b.domain.length);

  for (const entry of matched) {
    map.set(entry.name, entry.value);
  }
  return map;
}

function formatCookieHeader(jar: CookieEntry[], targetUrl: string) {
  const map = getCookiesMapForUrl(jar, targetUrl);
  return [...map.entries()].map(([name, value]) => `${name}=${value}`).join("; ");
}

function getCookieForUrl(
  jar: CookieEntry[],
  targetUrl: string,
  name: string,
): string | undefined {
  return getCookiesMapForUrl(jar, targetUrl).get(name);
}

function sanitizeUrlForLog(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    const keys = [...new Set([...parsed.searchParams.keys()])];
    const hashKeys = parsed.hash
      ? [
          ...new Set(
            [...new URLSearchParams(parsed.hash.replace(/^[?#]+/, "")).keys()],
          ),
        ]
      : [];
    const base = `${parsed.protocol}//${parsed.host}${parsed.pathname}`;
    const parts: string[] = [];
    if (keys.length > 0) parts.push(`keys=${keys.join(",")}`);
    if (hashKeys.length > 0) parts.push(`hashKeys=${hashKeys.join(",")}`);
    return parts.length > 0 ? `${base}?${parts.join("&")}` : base;
  } catch {
    const schemeMatch = rawUrl.match(/^([a-z][a-z0-9+.-]*:\/\/[^/?#\s]+)/i);
    return schemeMatch ? schemeMatch[1] : "<invalid-url>";
  }
}

function parsePtuiCb(body: string): string[] | null {
  const match = body.match(/ptuiCB\(([\s\S]*?)\)/);
  if (!match) return null;
  const args: string[] = [];
  const argRe = /'([^']*)'/g;
  let m: RegExpExecArray | null;
  while ((m = argRe.exec(match[1])) !== null) {
    args.push(m[1]);
  }
  return args.length > 0 ? args : null;
}

function mergeOAuthParams(
  target: ExtractedOAuthParams,
  source: ExtractedOAuthParams,
) {
  if (!target.code && source.code) {
    target.code = source.code;
  }
  if (!target.serverSide && source.serverSide) {
    target.serverSide = source.serverSide;
  }
  if (!target.accessToken && source.accessToken) {
    target.accessToken = source.accessToken;
  }
  if (!target.openId && source.openId) {
    target.openId = source.openId;
  }
  if (!target.expiresIn && source.expiresIn) {
    target.expiresIn = source.expiresIn;
  }
  if (!target.payToken && source.payToken) {
    target.payToken = source.payToken;
  }
  if (!target.pf && source.pf) {
    target.pf = source.pf;
  }
  if (!target.pfKey && source.pfKey) {
    target.pfKey = source.pfKey;
  }
  if (!target.redirectUriKey && source.redirectUriKey) {
    target.redirectUriKey = source.redirectUriKey;
  }
}

function parseParamsFromQueryLike(raw: string): ExtractedOAuthParams {
  const params = new URLSearchParams(raw.replace(/^[?#]+/, ""));
  return {
    code: params.get("code") || undefined,
    serverSide: params.get("server_side") || undefined,
    accessToken: params.get("access_token") || undefined,
    openId: params.get("openid") || undefined,
    expiresIn: params.get("expires_in") || undefined,
    payToken: params.get("pay_token") || undefined,
    pf: params.get("pf") || undefined,
    pfKey: params.get("pfkey") || params.get("pfKey") || undefined,
    redirectUriKey: params.get("redirect_uri_key") || undefined,
  };
}

function unescapeJsHex(input: string) {
  return input
    .replace(/\\x([0-9a-fA-F]{2})/g, (_, hex: string) =>
      String.fromCharCode(parseInt(hex, 16)),
    )
    .replace(/\\u([0-9a-fA-F]{4})/g, (_, hex: string) =>
      String.fromCharCode(parseInt(hex, 16)),
    )
    .replace(/\\\//g, "/");
}

function extractOAuthParams(input: string): ExtractedOAuthParams {
  const result: ExtractedOAuthParams = {};
  if (!input) return result;

  const candidates = [input, unescapeJsHex(input)];
  for (const text of candidates) {
    // Handle URL fragment / query (e.g. auth://tauth.qq.com/?#access_token=... or ?access_token=...)
    const hashIdx = text.indexOf("#");
    if (hashIdx >= 0) {
      const hashPart = text.slice(hashIdx + 1).split(/[\s"'<>]/)[0] || "";
      mergeOAuthParams(result, parseParamsFromQueryLike(hashPart));
    }
    const qIdx = text.indexOf("?");
    if (qIdx >= 0) {
      const qPart = text.slice(qIdx + 1).split(/[#"'\s<>]/)[0] || "";
      mergeOAuthParams(result, parseParamsFromQueryLike(qPart));
    }

    // Handle inline setKey({...}) callback payload
    const setKeyMatch = text.match(/setKey\s*\(\s*(\{[\s\S]*?\})\s*\)/);
    if (setKeyMatch) {
      try {
        const parsed = JSON.parse(setKeyMatch[1]) as Record<string, unknown>;
        mergeOAuthParams(result, {
          code: typeof parsed.code === "string" ? parsed.code : undefined,
          serverSide:
            parsed.server_side != null ? String(parsed.server_side) : undefined,
          accessToken:
            typeof parsed.access_token === "string"
              ? parsed.access_token
              : undefined,
          openId: typeof parsed.openid === "string" ? parsed.openid : undefined,
          expiresIn:
            parsed.expires_in != null ? String(parsed.expires_in) : undefined,
          payToken:
            typeof parsed.pay_token === "string" ? parsed.pay_token : undefined,
        });
      } catch {
        const body = setKeyMatch[1];
        const code = body.match(/["']?code["']?\s*:\s*["']([^"']+)["']/)?.[1];
        const serverSide = body.match(
          /["']?server_side["']?\s*:\s*["']?([^"',}\s]+)["']?/,
        )?.[1];
        const accessToken = body.match(
          /["']?access_token["']?\s*:\s*["']([^"']+)["']/,
        )?.[1];
        const openId = body.match(/["']?openid["']?\s*:\s*["']([^"']+)["']/)?.[1];
        const expiresIn = body.match(
          /["']?expires_in["']?\s*:\s*["']?([^"',}\s]+)["']?/,
        )?.[1];
        const payToken = body.match(
          /["']?pay_token["']?\s*:\s*["']([^"']+)["']/,
        )?.[1];
        mergeOAuthParams(result, {
          code,
          serverSide,
          accessToken,
          openId,
          expiresIn,
          payToken,
        });
      }
    }

    // Direct query / URL-encoded / JSON field scans
    if (!result.code) {
      const m =
        text.match(/(?:^|[?&#\s"'])code=([A-Za-z0-9_-]+)/) ||
        text.match(/code%3D([A-Za-z0-9_-]+)/i) ||
        text.match(/["']code["']\s*:\s*["']([A-Za-z0-9_-]+)["']/);
      if (m) result.code = m[1];
    }
    if (!result.accessToken) {
      const m =
        text.match(/(?:^|[?&#\s"'])access_token=([A-Za-z0-9_-]+)/) ||
        text.match(/access_token%3D([A-Za-z0-9_-]+)/i) ||
        text.match(/["']access_token["']\s*:\s*["']([A-Za-z0-9_-]+)["']/);
      if (m) result.accessToken = m[1];
    }
    if (!result.openId) {
      const m =
        text.match(/(?:^|[?&#\s"'])openid=([A-Za-z0-9_-]+)/i) ||
        text.match(/openid%3D([A-Za-z0-9_-]+)/i) ||
        text.match(/["']openid["']\s*:\s*["']([A-Za-z0-9_-]+)["']/i);
      if (m) result.openId = m[1];
    }
    if (!result.expiresIn) {
      const m =
        text.match(/(?:^|[?&#\s"'])expires_in=(\d+)/) ||
        text.match(/expires_in%3D(\d+)/i) ||
        text.match(/["']expires_in["']\s*:\s*["']?(\d+)["']?/);
      if (m) result.expiresIn = m[1];
    }
    if (!result.payToken) {
      const m =
        text.match(/(?:^|[?&#\s"'])pay_token=([A-Za-z0-9_-]+)/) ||
        text.match(/pay_token%3D([A-Za-z0-9_-]+)/i) ||
        text.match(/["']pay_token["']\s*:\s*["']([A-Za-z0-9_-]+)["']/);
      if (m) result.payToken = m[1];
    }

    if (result.accessToken && result.openId) break;
  }

  return result;
}

function isIgnoredNextUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.startsWith("#")) return true;
  if (/^javascript:/i.test(trimmed)) return true;
  if (/qzsjump\.html/i.test(trimmed)) return true;
  if (/xui\.ptlogin2\.qq\.com\/cgi-bin\/xlogin/i.test(trimmed)) return true;
  return false;
}

function resolveCandidateUrl(raw: string, baseUrl: string): string | null {
  const cleaned = unescapeJsHex(raw)
    .replace(/&amp;/g, "&")
    .trim();
  if (isIgnoredNextUrl(cleaned)) return null;
  if (/^(?:auth|tencent1105200115):\/\//i.test(cleaned)) return cleaned;
  try {
    const resolved = new URL(cleaned, baseUrl).toString();
    if (isIgnoredNextUrl(resolved)) return null;
    if (!/^https?:\/\//i.test(resolved)) return null;
    return resolved;
  } catch {
    return null;
  }
}

function extractHtmlNextUrl(html: string, baseUrl: string): string | null {
  const decoded = unescapeJsHex(html);

  const metaRefresh = decoded.match(
    /<meta[^>]+http-equiv=["']?refresh["']?[^>]+content=["'][^"']*url=([^"'>\s]+)[^"']*["']/i,
  );
  if (metaRefresh) {
    const resolved = resolveCandidateUrl(metaRefresh[1], baseUrl);
    if (resolved) return resolved;
  }

  const patterns = [
    /(?:window|self|top)?\.?location\.replace\s*\(\s*["']([^"']+)["']\s*\)/i,
    /(?:window|self|top)?\.?location(?:\.href)?\s*=\s*["']([^"']+)["']/i,
    /window\.open\s*\(\s*["']([^"']+)["']/i,
    /var\s+src\s*=\s*["']([^"']+)["']/i,
  ];
  for (const pattern of patterns) {
    const match = decoded.match(pattern);
    if (!match) continue;
    const resolved = resolveCandidateUrl(match[1], baseUrl);
    if (resolved) return resolved;
  }

  return null;
}

function extractAuthForm(
  html: string,
  baseUrl: string,
): { action: string; method: string; fields: Record<string, string> } | null {
  const formRe = /<form\b([^>]*)>([\s\S]*?)<\/form>/gi;
  let match: RegExpExecArray | null;
  while ((match = formRe.exec(html)) !== null) {
    const attrs = match[1];
    const body = match[2];
    const actionRaw =
      attrs.match(/\baction\s*=\s*["']([^"']*)["']/i)?.[1] ?? "";
    const methodRaw =
      attrs.match(/\bmethod\s*=\s*["']([^"']*)["']/i)?.[1] ?? "POST";
    let action: string;
    try {
      action = new URL(actionRaw.replace(/&amp;/g, "&") || baseUrl, baseUrl).toString();
    } catch {
      continue;
    }
    let parsed: URL;
    try {
      parsed = new URL(action);
    } catch {
      continue;
    }
    if (
      parsed.hostname !== "openmobile.qq.com" &&
      parsed.hostname !== "graph.qq.com"
    ) {
      continue;
    }
    if (/xlogin/i.test(parsed.pathname)) continue;

    const fields: Record<string, string> = {};
    const inputRe = /<input\b([^>]*)>/gi;
    let inputMatch: RegExpExecArray | null;
    while ((inputMatch = inputRe.exec(body)) !== null) {
      const iAttrs = inputMatch[1];
      const name = iAttrs.match(/\bname\s*=\s*["']([^"']+)["']/i)?.[1];
      if (!name) continue;
      const value = iAttrs.match(/\bvalue\s*=\s*["']([^"']*)["']/i)?.[1] ?? "";
      fields[name] = value;
    }
    return { action, method: methodRaw.toUpperCase(), fields };
  }
  return null;
}

function pruneExpiredSessions() {
  const now = Date.now();
  for (const [id, session] of sessions) {
    if (new Date(session.expiresAt).getTime() < now) {
      sessions.delete(id);
    }
  }
}

export async function createQqLoginSession(): Promise<QqLoginSession> {
  pruneExpiredSessions();
  while (sessions.size >= MAX_QR_SESSIONS) {
    const oldestKey = sessions.keys().next().value;
    if (!oldestKey) break;
    sessions.delete(oldestKey);
  }

  const jar: CookieEntry[] = [];

  // Step 1: Fetch mobile OAuth authorize page and extract xlogin URL
  const authRes = await fetch(MOBILE_AUTH_URL, {
    headers: { "User-Agent": BROWSER_UA },
    cache: "no-store",
  });
  mergeResponseCookies(jar, authRes.headers, MOBILE_AUTH_URL);
  const authHtml = await authRes.text();
  const srcMatch = authHtml.match(/var\s+src\s*=\s*"([^"]+)"/);
  if (!authRes.ok || !srcMatch) {
    throw new Error("获取 QQ 授权登录页失败，请稍后再试");
  }
  const xloginUrl = unescapeJsHex(srcMatch[1]);
  const xloginQuery = new URL(xloginUrl).search.slice(1);

  // Step 2: Load xlogin page to populate pt_login_sig and session cookies
  const xloginCookie = formatCookieHeader(jar, xloginUrl);
  const xloginRes = await fetch(xloginUrl, {
    headers: {
      "User-Agent": BROWSER_UA,
      Referer: MOBILE_AUTH_URL,
      ...(xloginCookie ? { Cookie: xloginCookie } : {}),
    },
    cache: "no-store",
  });
  mergeResponseCookies(jar, xloginRes.headers, xloginUrl);
  if (!xloginRes.ok) {
    throw new Error(`初始化 QQ 登录会话失败 (HTTP ${xloginRes.status})`);
  }

  // Step 3: Fetch QR code PNG via ptqrshow
  const qrUrl = new URL(PTQR_SHOW_URL);
  qrUrl.searchParams.set("s", "8");
  qrUrl.searchParams.set("e", "0");
  qrUrl.searchParams.set("appid", PTLOGIN_APPID);
  qrUrl.searchParams.set("type", "0");
  qrUrl.searchParams.set("t", String(Math.random()));
  qrUrl.searchParams.set("u1", CONNECT_S_URL);
  qrUrl.searchParams.set("daid", PTLOGIN_DAID);
  qrUrl.searchParams.set("pt_3rd_aid", APPID_QQ);

  const qrUrlStr = qrUrl.toString();
  const qrCookie = formatCookieHeader(jar, qrUrlStr);
  const qrRes = await fetch(qrUrlStr, {
    headers: {
      "User-Agent": BROWSER_UA,
      Referer: xloginUrl,
      ...(qrCookie ? { Cookie: qrCookie } : {}),
    },
    cache: "no-store",
  });
  mergeResponseCookies(jar, qrRes.headers, qrUrlStr);
  const qrsig = getCookieForUrl(jar, qrUrlStr, "qrsig");
  const qrBuf = Buffer.from(await qrRes.arrayBuffer());
  if (
    !qrRes.ok ||
    !qrsig ||
    qrBuf.length < 8 ||
    !qrBuf.subarray(0, 4).equals(PNG_MAGIC)
  ) {
    throw new Error("获取 QQ 登录二维码失败，请稍后再试");
  }

  const taskId = crypto.randomUUID();
  const session: QqLoginSession = {
    taskId,
    platform: "qq",
    xLogUid: buildUuid(),
    xloginUrl,
    xloginQuery,
    qrsig,
    cookies: jar,
    qrcodeBase64: qrBuf.toString("base64"),
    createdAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 3 * 60 * 1000).toISOString(),
  };
  sessions.set(taskId, session);
  return session;
}

export function getQqLoginSession(taskId: string): QqLoginSession | null {
  pruneExpiredSessions();
  return sessions.get(taskId) || null;
}

export function removeQqLoginSession(taskId: string) {
  sessions.delete(taskId);
}

async function fetchOpenIdByAccessToken(
  accessToken: string,
): Promise<string | undefined> {
  const url = `${QQ_OAUTH_ME_URL}?access_token=${encodeURIComponent(accessToken)}&fmt=json`;
  const res = await fetch(url, {
    headers: { "User-Agent": BROWSER_UA },
    cache: "no-store",
  });
  const text = await res.text();
  try {
    const parsed = JSON.parse(text) as { openid?: unknown };
    return typeof parsed.openid === "string" && parsed.openid
      ? parsed.openid
      : undefined;
  } catch {
    const jsonpMatch = text.match(/callback\s*\(\s*(\{[\s\S]*?\})\s*\)/);
    if (!jsonpMatch) return undefined;
    try {
      const parsed = JSON.parse(jsonpMatch[1]) as { openid?: unknown };
      return typeof parsed.openid === "string" && parsed.openid
        ? parsed.openid
        : undefined;
    } catch {
      return undefined;
    }
  }
}

async function followAuthResponseChain(
  startUrl: string,
  jar: CookieEntry[],
  startReferer: string,
  collected: ExtractedOAuthParams,
  trace: string[],
  label: string,
  maxHops = 10,
) {
  let currentUrl = startUrl;
  let referer = startReferer;
  const visited = new Set<string>();

  for (let hop = 0; hop < maxHops; hop++) {
    if (visited.has(currentUrl)) {
      trace.push(`${label}#${hop}:loop(${sanitizeUrlForLog(currentUrl)})`);
      break;
    }
    visited.add(currentUrl);

    const cookieHeader = formatCookieHeader(jar, currentUrl);
    const res = await fetch(currentUrl, {
      redirect: "manual",
      cache: "no-store",
      headers: {
        "User-Agent": BROWSER_UA,
        Referer: referer,
        ...(cookieHeader ? { Cookie: cookieHeader } : {}),
      },
    });
    mergeResponseCookies(jar, res.headers, currentUrl);

    const location = res.headers.get("location");
    trace.push(
      `${label}#${hop}:${res.status}:${sanitizeUrlForLog(currentUrl)}${location ? `->${sanitizeUrlForLog(location)}` : ""}`,
    );

    if (location) {
      mergeOAuthParams(collected, extractOAuthParams(location));
      if (collected.accessToken) break;
      if (/^(?:auth|tencent1105200115):\/\//i.test(location)) {
        break;
      }
      if (/^https?:\/\//i.test(location) || location.startsWith("/")) {
        referer = currentUrl;
        currentUrl = new URL(location, currentUrl).toString();
        continue;
      }
      break;
    }

    const text = await res.text();
    if (text.length <= 250_000) {
      mergeOAuthParams(collected, extractOAuthParams(text));
      if (collected.accessToken) break;

      const form = extractAuthForm(text, currentUrl);
      if (form) {
        const fields = { ...form.fields };
        if (!fields.isConfirm) fields.isConfirm = "1";
        if (!fields.g_tk) {
          const skey =
            getCookieForUrl(jar, form.action, "p_skey") ||
            getCookieForUrl(jar, form.action, "skey") ||
            "";
          if (skey) fields.g_tk = String(calcGtk(skey));
        }
        const formCookie = formatCookieHeader(jar, form.action);
        const formParams = new URLSearchParams(fields);
        const formRes = await fetch(
          form.method === "GET"
            ? `${form.action}${form.action.includes("?") ? "&" : "?"}${formParams.toString()}`
            : form.action,
          {
            method: form.method === "GET" ? "GET" : "POST",
            redirect: "manual",
            cache: "no-store",
            headers: {
              "User-Agent": BROWSER_UA,
              Referer: currentUrl,
              ...(form.method === "GET"
                ? {}
                : { "Content-Type": "application/x-www-form-urlencoded" }),
              ...(formCookie ? { Cookie: formCookie } : {}),
            },
            body: form.method === "GET" ? undefined : formParams.toString(),
          },
        );
        mergeResponseCookies(jar, formRes.headers, form.action);
        const formLoc = formRes.headers.get("location");
        trace.push(
          `${label}#${hop}:form:${form.method}:${formRes.status}:${sanitizeUrlForLog(form.action)}${formLoc ? `->${sanitizeUrlForLog(formLoc)}` : ""}`,
        );
        if (formLoc) {
          mergeOAuthParams(collected, extractOAuthParams(formLoc));
          if (collected.accessToken) break;
          if (/^(?:auth|tencent1105200115):\/\//i.test(formLoc)) break;
          if (/^https?:\/\//i.test(formLoc) || formLoc.startsWith("/")) {
            referer = form.action;
            currentUrl = new URL(formLoc, form.action).toString();
            continue;
          }
        }
        const formText = await formRes.text();
        mergeOAuthParams(collected, extractOAuthParams(formText));
        if (collected.accessToken) break;
        const formNext = extractHtmlNextUrl(formText, form.action);
        if (formNext) {
          mergeOAuthParams(collected, extractOAuthParams(formNext));
          if (collected.accessToken) break;
          if (/^(?:auth|tencent1105200115):\/\//i.test(formNext)) break;
          referer = form.action;
          currentUrl = formNext;
          continue;
        }
      }

      const nextUrl = extractHtmlNextUrl(text, currentUrl);
      if (nextUrl) {
        trace.push(`${label}#${hop}:html->${sanitizeUrlForLog(nextUrl)}`);
        mergeOAuthParams(collected, extractOAuthParams(nextUrl));
        if (collected.accessToken) break;
        if (/^(?:auth|tencent1105200115):\/\//i.test(nextUrl)) break;
        if (!visited.has(nextUrl)) {
          referer = currentUrl;
          currentUrl = nextUrl;
          continue;
        }
      }
    }
    break;
  }
}

async function fetchRedirectUrlByKey(
  keystr: string,
  jar: CookieEntry[],
  referer: string,
): Promise<string | null> {
  const url = `${MOBILE_GET_REDIRECT_URL}?keystr=${encodeURIComponent(keystr)}`;
  const cookieHeader = formatCookieHeader(jar, url);
  const res = await fetch(url, {
    headers: {
      "User-Agent": BROWSER_UA,
      Referer: referer,
      ...(cookieHeader ? { Cookie: cookieHeader } : {}),
    },
    cache: "no-store",
  });
  const text = await res.text();
  const match = text.match(/_Callback\s*\(\s*(\{[\s\S]*?\})\s*\)/);
  if (!match) return null;
  try {
    const parsed = JSON.parse(match[1]) as { ret?: unknown; url?: unknown };
    if (parsed.ret === 0 && typeof parsed.url === "string" && parsed.url) {
      return parsed.url;
    }
    return null;
  } catch {
    return null;
  }
}

async function exchangeQqJumpUrlForToken(
  jumpUrl: string,
  jar: CookieEntry[],
  xloginUrl: string,
): Promise<QqOAuthCredentials> {
  const collected: ExtractedOAuthParams = {};
  const trace: string[] = [];

  // Extract OAuth params directly from jumpUrl's #hash / query (HTTP requests strip #hash)
  mergeOAuthParams(collected, extractOAuthParams(jumpUrl));
  const jumpUrlSanitized = sanitizeUrlForLog(jumpUrl);
  trace.push(`jumpUrl:${jumpUrlSanitized}`);

  if (
    collected.redirectUriKey &&
    !collected.code &&
    (!collected.accessToken || !collected.openId || !collected.expiresIn)
  ) {
    try {
      const rUrl = await fetchRedirectUrlByKey(
        collected.redirectUriKey,
        jar,
        jumpUrl,
      );
      if (rUrl) {
        trace.push(`m_get_redirect_url:${sanitizeUrlForLog(rUrl)}`);
        mergeOAuthParams(collected, extractOAuthParams(rUrl));
      }
    } catch {
      trace.push("m_get_redirect_url:error");
    }
  }

  // Primary: follow ptqrlogin jump URL chain only if neither code nor access_token was already extracted
  if (!collected.code && !collected.accessToken) {
    await followAuthResponseChain(
      jumpUrl,
      jar,
      xloginUrl,
      collected,
      trace,
      "jump",
      10,
    );
  }

  // Fallback 1: GET mobile authorize URL without style=qr using authenticated cookies
  if (!collected.code && !collected.accessToken) {
    await followAuthResponseChain(
      MOBILE_AUTH_NO_QR_URL,
      jar,
      xloginUrl,
      collected,
      trace,
      "fb1",
      6,
    );
  }

  // Fallback 2: POST openmobile m_authorize confirmation directly
  if (!collected.code && !collected.accessToken) {
    const skey =
      getCookieForUrl(jar, MOBILE_AUTH_POST_URL, "p_skey") ||
      getCookieForUrl(jar, MOBILE_AUTH_POST_URL, "skey") ||
      "";
    const form = new URLSearchParams({
      response_type: "token",
      client_id: APPID_QQ,
      redirect_uri: "auth://tauth.qq.com/",
      scope: "all,server_side",
      sdkp: "a",
      browser_error: "1",
      isConfirm: "1",
      from_ptlogin: "1",
      src: "1",
      update_auth: "1",
      openapi: "80901010",
      g_tk: String(calcGtk(skey)),
    });
    try {
      const h5sig = new URL(xloginUrl).searchParams.get("h5sig");
      if (h5sig) form.set("h5sig", h5sig);
    } catch {
      // ignore invalid xloginUrl
    }

    const cookieHeader = formatCookieHeader(jar, MOBILE_AUTH_POST_URL);
    const res = await fetch(MOBILE_AUTH_POST_URL, {
      method: "POST",
      redirect: "manual",
      cache: "no-store",
      headers: {
        "User-Agent": BROWSER_UA,
        "Content-Type": "application/x-www-form-urlencoded",
        Referer: "https://openmobile.qq.com/",
        ...(cookieHeader ? { Cookie: cookieHeader } : {}),
      },
      body: form.toString(),
    });
    mergeResponseCookies(jar, res.headers, MOBILE_AUTH_POST_URL);
    const location = res.headers.get("location");
    trace.push(
      `fb2:POST:${res.status}:${sanitizeUrlForLog(MOBILE_AUTH_POST_URL)}${location ? `->${sanitizeUrlForLog(location)}` : ""}`,
    );
    if (location) {
      mergeOAuthParams(collected, extractOAuthParams(location));
    }
    if (!collected.code && !collected.accessToken) {
      const text = await res.text();
      mergeOAuthParams(collected, extractOAuthParams(text));
    }
  }

  // Fallback 3: POST graph.qq.com/oauth2.0/authorize confirmation directly
  if (!collected.code && !collected.accessToken) {
    const skey =
      getCookieForUrl(jar, QQ_OAUTH_AUTHORIZE_URL, "p_skey") ||
      getCookieForUrl(jar, QQ_OAUTH_AUTHORIZE_URL, "skey") ||
      "";
    const form = new URLSearchParams({
      response_type: "token",
      client_id: APPID_QQ,
      redirect_uri: "auth://tauth.qq.com/",
      scope: "all,server_side",
      isConfirm: "1",
      from_ptlogin: "1",
      src: "1",
      update_auth: "1",
      openapi: "80901010",
      g_tk: String(calcGtk(skey)),
    });
    const cookieHeader = formatCookieHeader(jar, QQ_OAUTH_AUTHORIZE_URL);
    const res = await fetch(QQ_OAUTH_AUTHORIZE_URL, {
      method: "POST",
      redirect: "manual",
      cache: "no-store",
      headers: {
        "User-Agent": BROWSER_UA,
        "Content-Type": "application/x-www-form-urlencoded",
        Referer: "https://graph.qq.com/",
        ...(cookieHeader ? { Cookie: cookieHeader } : {}),
      },
      body: form.toString(),
    });
    mergeResponseCookies(jar, res.headers, QQ_OAUTH_AUTHORIZE_URL);
    const location = res.headers.get("location");
    trace.push(
      `fb3:POST:${res.status}:${sanitizeUrlForLog(QQ_OAUTH_AUTHORIZE_URL)}${location ? `->${sanitizeUrlForLog(location)}` : ""}`,
    );
    if (location) {
      mergeOAuthParams(collected, extractOAuthParams(location));
    }
    if (!collected.code && !collected.accessToken) {
      const text = await res.text();
      mergeOAuthParams(collected, extractOAuthParams(text));
    }
  }

  if (collected.code) {
    return {
      code: collected.code,
      serverSide: collected.serverSide,
      accessToken: collected.accessToken,
      openId: collected.openId,
      expiresIn: collected.expiresIn,
      payToken: collected.payToken,
      pf: collected.pf,
      pfKey: collected.pfKey,
      jumpUrlSanitized,
    };
  }

  if (!collected.accessToken) {
    console.warn("[camp-qq-login] missing auth code/token", {
      cookies: jar.map((c) => `${c.domain}:${c.name}`),
      trace,
    });
    throw new Error("QQ 登录授权成功，但未获取到授权凭证，请重试");
  }

  if (!collected.openId) {
    collected.openId = await fetchOpenIdByAccessToken(collected.accessToken);
  }
  if (!collected.openId) {
    throw new Error("QQ 登录授权成功，但未获取到 openId，请重试");
  }

  return {
    code: collected.code,
    serverSide: collected.serverSide,
    accessToken: collected.accessToken,
    openId: collected.openId,
    expiresIn: collected.expiresIn,
    payToken: collected.payToken,
    pf: collected.pf,
    pfKey: collected.pfKey,
    jumpUrlSanitized,
  };
}

async function loginWithQqAuth(
  creds: QqOAuthCredentials,
  xLogUid: string,
  publicKey = DEFAULT_PUBLIC_KEY,
) {
  const expiresField: Record<string, string> = creds.expiresIn
    ? { expires: creds.expiresIn }
    : {};
  const extraQqFields: Record<string, string> = {
    ...(creds.payToken ? { payToken: creds.payToken } : {}),
    ...(creds.pf ? { pf: creds.pf } : {}),
    ...(creds.pfKey ? { pfKey: creds.pfKey } : {}),
  };
  const variants: Record<string, string>[] = [];
  if (creds.code) {
    variants.push({
      loginType: "qq",
      code: creds.code,
    });
    if (creds.openId) {
      variants.push({
        loginType: "qq",
        code: creds.code,
        openId: creds.openId,
      });
    }
  }
  if (creds.accessToken && creds.openId) {
    variants.push({
      loginType: "qq",
      openId: creds.openId,
      accessToken: creds.accessToken,
      ...expiresField,
    });
    variants.push({
      loginType: "qq",
      openId: creds.openId,
      accessToken: creds.accessToken,
      appId: APPID_QQ,
      ...expiresField,
      ...extraQqFields,
    });
  }

  let lastResponseText = "";
  let lastReturnCode: unknown;
  let lastReturnMsg: unknown;
  let attempts = 0;
  for (const variant of variants) {
    attempts += 1;
    const specialEncodeParam = buildSpecialEncodeParam(publicKey);
    const form = new URLSearchParams({
      ...variant,
      ...buildCampLoginCommonParams(specialEncodeParam),
    });

    const result = await requestJson(`${CAMP_BASE_URL}/user/login`, {
      method: "POST",
      headers: buildCampLoginHeaders(xLogUid, specialEncodeParam),
      body: form.toString(),
    });
    lastResponseText = result.text;
    lastReturnCode = result.json?.returnCode;
    lastReturnMsg = result.json?.returnMsg;

    const data = result.json?.data as Record<string, unknown> | undefined;
    if (result.ok && result.json?.returnCode === 0 && data?.userId && data?.token) {
      return result.json as { data: Record<string, unknown> };
    }
    if (result.json?.returnCode !== -30003) {
      break;
    }
  }

  console.warn("[camp-qq-login] /user/login failed", {
    hasCode: Boolean(creds.code),
    serverSide: creds.serverSide,
    hasAccessToken: Boolean(creds.accessToken),
    hasOpenId: Boolean(creds.openId),
    jumpUrl: creds.jumpUrlSanitized,
    returnCode: lastReturnCode,
    returnMsg: lastReturnMsg,
    attempts,
  });
  throw new Error(`营地 QQ 登录失败: ${lastResponseText}`);
}

/** 单次轮询（供 API 调用），成功时返回账号并移除会话 */
export async function pollQqLoginOnce(taskId: string): Promise<QrPollResult> {
  const session = getQqLoginSession(taskId);
  if (!session) {
    return { status: "expired" };
  }
  if (new Date(session.expiresAt).getTime() < Date.now()) {
    sessions.delete(taskId);
    return { status: "expired" };
  }
  if (session.completingPromise) {
    return session.completingPromise;
  }

  try {
    const openloginData = `${session.xloginQuery}&openapi=${encodeURIComponent("#,server_side")}&pt_flex=1`;
    const pollUrl = new URL(PTQR_LOGIN_URL);
    pollUrl.searchParams.set("u1", CONNECT_S_URL);
    pollUrl.searchParams.set("from_ui", "1");
    pollUrl.searchParams.set("type", "1");
    pollUrl.searchParams.set("ptlang", "2052");
    pollUrl.searchParams.set("ptqrtoken", String(hash33(session.qrsig)));
    pollUrl.searchParams.set("daid", PTLOGIN_DAID);
    pollUrl.searchParams.set("aid", PTLOGIN_APPID);
    pollUrl.searchParams.set("pt_3rd_aid", APPID_QQ);
    pollUrl.searchParams.set("pt_openlogin_data", openloginData);
    pollUrl.searchParams.set("device", "2");
    pollUrl.searchParams.set("ptopt", "1");
    pollUrl.searchParams.set("pt_uistyle", "35");
    pollUrl.searchParams.set("r", String(Math.random()));

    const pollUrlStr = pollUrl.toString();
    const cookieHeader = formatCookieHeader(session.cookies, pollUrlStr);
    const res = await fetch(pollUrlStr, {
      headers: {
        "User-Agent": BROWSER_UA,
        Referer: session.xloginUrl,
        ...(cookieHeader ? { Cookie: cookieHeader } : {}),
      },
      cache: "no-store",
    });
    mergeResponseCookies(session.cookies, res.headers, pollUrlStr);
    const body = await res.text();
    const args = parsePtuiCb(body);
    if (!args) {
      return { status: "error", message: "QQ 登录状态解析失败，请稍后再试" };
    }

    const code = args[0];
    const jumpUrl = args[2] || "";
    const msg = args[4] || "";

    if (code === "66") {
      return { status: "waiting", statusCode: 66 };
    }
    if (code === "67") {
      return { status: "scanned", statusCode: 67 };
    }
    if (code === "65") {
      sessions.delete(taskId);
      return { status: "expired" };
    }
    if (code === "68") {
      sessions.delete(taskId);
      return { status: "canceled" };
    }
    if (code === "0") {
      if (!jumpUrl) {
        sessions.delete(taskId);
        return {
          status: "error",
          message: "QQ 登录成功，但缺少回调地址，请重试",
        };
      }

      session.completingPromise = (async (): Promise<QrPollResult> => {
        try {
          const creds = await exchangeQqJumpUrlForToken(
            jumpUrl,
            session.cookies,
            session.xloginUrl,
          );
          const loginResponse = await loginWithQqAuth(creds, session.xLogUid);
          const account = buildAccountFromLoginResponse(
            loginResponse,
            session.xLogUid,
            DEFAULT_PUBLIC_KEY,
            "qq",
            { openId: creds.openId, accessToken: creds.accessToken },
          );
          return { status: "success", account };
        } catch (err) {
          return {
            status: "error",
            message:
              err instanceof Error ? err.message : "QQ 登录换取营地凭证失败",
          };
        } finally {
          sessions.delete(taskId);
        }
      })();

      return session.completingPromise;
    }

    sessions.delete(taskId);
    return {
      status: "error",
      message: msg || "QQ 扫码登录异常，请重试",
    };
  } catch (err) {
    return {
      status: "error",
      message: err instanceof Error ? err.message : "轮询 QQ 登录状态失败",
    };
  }
}
