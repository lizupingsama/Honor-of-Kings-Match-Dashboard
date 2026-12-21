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
  "https://openmobile.qq.com/oauth2.0/m_authorize?client_id=1105200115&response_type=token&scope=all&redirect_uri=auth%3A%2F%2Ftauth.qq.com%2F&style=qr";
const PTQR_SHOW_URL = "https://ssl.ptlogin2.qq.com/ptqrshow";
const PTQR_LOGIN_URL = "https://ssl.ptlogin2.qq.com/ptqrlogin";
const QQ_OAUTH_AUTHORIZE_URL = "https://graph.qq.com/oauth2.0/authorize";
const QQ_OAUTH_ME_URL = "https://graph.qq.com/oauth2.0/me";
const BROWSER_UA =
  "Mozilla/5.0 (Linux; Android 14; PHK110) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36";

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
const MAX_QR_SESSIONS = 200;

export type QqLoginSession = {
  taskId: string;
  platform: "qq";
  xLogUid: string;
  xloginUrl: string;
  xloginQuery: string;
  qrsig: string;
  cookies: Record<string, string>;
  qrcodeBase64: string;
  createdAt: string;
  expiresAt: string;
  completingPromise?: Promise<QrPollResult>;
};

type ExtractedOAuthParams = {
  accessToken?: string;
  openId?: string;
  expiresIn?: string;
  payToken?: string;
};

type QqOAuthCredentials = {
  accessToken: string;
  openId: string;
  expiresIn?: string;
  payToken?: string;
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

function mergeResponseCookies(jar: Record<string, string>, headers: Headers) {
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
    const pair = raw.split(";")[0]?.trim();
    if (!pair) continue;
    const eqIdx = pair.indexOf("=");
    if (eqIdx <= 0) continue;
    const name = pair.slice(0, eqIdx).trim();
    const value = pair.slice(eqIdx + 1).trim();
    if (!name || !value || value.toLowerCase() === "deleted") continue;
    jar[name] = value;
  }
}

function formatCookieHeader(jar: Record<string, string>) {
  return Object.entries(jar)
    .filter(([, value]) => Boolean(value))
    .map(([name, value]) => `${name}=${value}`)
    .join("; ");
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
}

function parseParamsFromQueryLike(raw: string): ExtractedOAuthParams {
  const params = new URLSearchParams(raw.replace(/^[?#]+/, ""));
  return {
    accessToken: params.get("access_token") || undefined,
    openId: params.get("openid") || undefined,
    expiresIn: params.get("expires_in") || undefined,
    payToken: params.get("pay_token") || undefined,
  };
}

function extractOAuthParams(input: string): ExtractedOAuthParams {
  const result: ExtractedOAuthParams = {};
  if (!input) return result;

  // Handle URL fragment / query (e.g. auth://tauth.qq.com/?#access_token=... or ?access_token=...)
  const hashIdx = input.indexOf("#");
  if (hashIdx >= 0) {
    const hashPart = input.slice(hashIdx + 1).split(/[\s"'<>]/)[0] || "";
    mergeOAuthParams(result, parseParamsFromQueryLike(hashPart));
  }
  const qIdx = input.indexOf("?");
  if (qIdx >= 0) {
    const qPart = input.slice(qIdx + 1).split(/[#"'\s<>]/)[0] || "";
    mergeOAuthParams(result, parseParamsFromQueryLike(qPart));
  }

  // Handle inline setKey({...}) callback payload
  const setKeyMatch = input.match(/setKey\s*\(\s*(\{[\s\S]*?\})\s*\)/);
  if (setKeyMatch) {
    try {
      const parsed = JSON.parse(setKeyMatch[1]) as Record<string, unknown>;
      mergeOAuthParams(result, {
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
      const accessToken = body.match(/["']?access_token["']?\s*:\s*["']([^"']+)["']/)?.[1];
      const openId = body.match(/["']?openid["']?\s*:\s*["']([^"']+)["']/)?.[1];
      const expiresIn = body.match(/["']?expires_in["']?\s*:\s*["']?([^"',}\s]+)["']?/)?.[1];
      const payToken = body.match(/["']?pay_token["']?\s*:\s*["']([^"']+)["']/)?.[1];
      mergeOAuthParams(result, { accessToken, openId, expiresIn, payToken });
    }
  }

  // Fallback direct key-value scan inside HTML/redirect snippets
  if (!result.accessToken) {
    const m = input.match(/access_token=([A-Za-z0-9_-]+)/);
    if (m) result.accessToken = m[1];
  }
  if (!result.openId) {
    const m = input.match(/openid=([A-Za-z0-9_-]+)/i);
    if (m) result.openId = m[1];
  }
  if (!result.expiresIn) {
    const m = input.match(/expires_in=(\d+)/);
    if (m) result.expiresIn = m[1];
  }
  if (!result.payToken) {
    const m = input.match(/pay_token=([A-Za-z0-9_-]+)/);
    if (m) result.payToken = m[1];
  }

  return result;
}

function unescapeJsHex(input: string) {
  return input
    .replace(/\\x([0-9a-fA-F]{2})/g, (_, hex: string) =>
      String.fromCharCode(parseInt(hex, 16)),
    )
    .replace(/\\\//g, "/");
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

  const jar: Record<string, string> = {};

  // Step 1: Fetch mobile OAuth authorize page and extract xlogin URL
  const authRes = await fetch(MOBILE_AUTH_URL, {
    headers: { "User-Agent": BROWSER_UA },
    cache: "no-store",
  });
  mergeResponseCookies(jar, authRes.headers);
  const authHtml = await authRes.text();
  const srcMatch = authHtml.match(/var\s+src\s*=\s*"([^"]+)"/);
  if (!authRes.ok || !srcMatch) {
    throw new Error("获取 QQ 授权登录页失败，请稍后再试");
  }
  const xloginUrl = unescapeJsHex(srcMatch[1]);
  const xloginQuery = new URL(xloginUrl).search.slice(1);

  // Step 2: Load xlogin page to populate pt_login_sig and session cookies
  const xloginRes = await fetch(xloginUrl, {
    headers: {
      "User-Agent": BROWSER_UA,
      Referer: MOBILE_AUTH_URL,
      ...(Object.keys(jar).length > 0 ? { Cookie: formatCookieHeader(jar) } : {}),
    },
    cache: "no-store",
  });
  mergeResponseCookies(jar, xloginRes.headers);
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

  const qrRes = await fetch(qrUrl.toString(), {
    headers: {
      "User-Agent": BROWSER_UA,
      Referer: xloginUrl,
      ...(Object.keys(jar).length > 0 ? { Cookie: formatCookieHeader(jar) } : {}),
    },
    cache: "no-store",
  });
  mergeResponseCookies(jar, qrRes.headers);
  const qrsig = jar.qrsig;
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

async function fetchOpenIdByAccessToken(accessToken: string): Promise<string | undefined> {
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

async function exchangeQqJumpUrlForToken(
  jumpUrl: string,
  jar: Record<string, string>,
  xloginUrl: string,
): Promise<QqOAuthCredentials> {
  const collected: ExtractedOAuthParams = {};
  let currentUrl = jumpUrl;
  let referer = xloginUrl;

  for (let hop = 0; hop < 8; hop++) {
    const res = await fetch(currentUrl, {
      redirect: "manual",
      cache: "no-store",
      headers: {
        "User-Agent": BROWSER_UA,
        Referer: referer,
        ...(Object.keys(jar).length > 0 ? { Cookie: formatCookieHeader(jar) } : {}),
      },
    });
    mergeResponseCookies(jar, res.headers);

    const location = res.headers.get("location");
    if (location) {
      mergeOAuthParams(collected, extractOAuthParams(location));
      if (collected.accessToken) break;
    }

    if (!location || res.status < 300 || res.status >= 400) {
      const text = await res.text();
      if (text.length <= 200_000) {
        mergeOAuthParams(collected, extractOAuthParams(text));
        if (collected.accessToken) break;
      }
    }

    if (!location) break;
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

  // Fallback 1: re-request mobile authorize URL with authenticated cookies
  if (!collected.accessToken) {
    const res = await fetch(MOBILE_AUTH_URL, {
      redirect: "manual",
      cache: "no-store",
      headers: {
        "User-Agent": BROWSER_UA,
        Referer: xloginUrl,
        ...(Object.keys(jar).length > 0 ? { Cookie: formatCookieHeader(jar) } : {}),
      },
    });
    mergeResponseCookies(jar, res.headers);
    const location = res.headers.get("location");
    if (location) {
      mergeOAuthParams(collected, extractOAuthParams(location));
    }
    if (!collected.accessToken) {
      const text = await res.text();
      mergeOAuthParams(collected, extractOAuthParams(text));
    }
  }

  // Fallback 2: confirm OAuth2 authorize POST directly with p_skey / skey
  if (!collected.accessToken) {
    const skeyForGtk = jar.p_skey || jar.skey || "";
    const form = new URLSearchParams({
      response_type: "token",
      client_id: APPID_QQ,
      redirect_uri: "auth://tauth.qq.com/",
      scope: "all",
      isConfirm: "1",
      from_ptlogin: "1",
      src: "1",
      update_auth: "1",
      openapi: "80901010",
      g_tk: String(calcGtk(skeyForGtk)),
    });
    const res = await fetch(QQ_OAUTH_AUTHORIZE_URL, {
      method: "POST",
      redirect: "manual",
      cache: "no-store",
      headers: {
        "User-Agent": BROWSER_UA,
        "Content-Type": "application/x-www-form-urlencoded",
        Referer: "https://graph.qq.com/",
        ...(Object.keys(jar).length > 0 ? { Cookie: formatCookieHeader(jar) } : {}),
      },
      body: form.toString(),
    });
    mergeResponseCookies(jar, res.headers);
    const location = res.headers.get("location");
    if (location) {
      mergeOAuthParams(collected, extractOAuthParams(location));
    }
    if (!collected.accessToken) {
      const text = await res.text();
      mergeOAuthParams(collected, extractOAuthParams(text));
    }
  }

  if (!collected.accessToken) {
    throw new Error("QQ 登录授权成功，但未获取到 access_token，请重试");
  }

  if (!collected.openId) {
    collected.openId = await fetchOpenIdByAccessToken(collected.accessToken);
  }
  if (!collected.openId) {
    throw new Error("QQ 登录授权成功，但未获取到 openId，请重试");
  }

  return {
    accessToken: collected.accessToken,
    openId: collected.openId,
    expiresIn: collected.expiresIn,
    payToken: collected.payToken,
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
  const variants: Record<string, string>[] = [
    {
      loginType: "qq",
      openId: creds.openId,
      accessToken: creds.accessToken,
      ...expiresField,
    },
    {
      loginType: "qq",
      openid: creds.openId,
      accessToken: creds.accessToken,
      ...expiresField,
    },
    {
      loginType: "qq",
      appOpenid: creds.openId,
      accessToken: creds.accessToken,
      ...expiresField,
    },
    {
      loginType: "qq",
      openId: creds.openId,
      access_token: creds.accessToken,
      ...expiresField,
    },
  ];

  let lastResponseText = "";
  for (const variant of variants) {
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

    const data = result.json?.data as Record<string, unknown> | undefined;
    if (result.ok && result.json?.returnCode === 0 && data?.userId && data?.token) {
      return result.json as { data: Record<string, unknown> };
    }
    if (result.json?.returnCode !== -30003) {
      break;
    }
  }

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
    const openloginData = `${session.xloginQuery}&pt_flex=1`;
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

    const res = await fetch(pollUrl.toString(), {
      headers: {
        "User-Agent": BROWSER_UA,
        Referer: session.xloginUrl,
        ...(Object.keys(session.cookies).length > 0
          ? { Cookie: formatCookieHeader(session.cookies) }
          : {}),
      },
      cache: "no-store",
    });
    mergeResponseCookies(session.cookies, res.headers);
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
        return { status: "error", message: "QQ 登录成功，但缺少回调地址，请重试" };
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
            message: err instanceof Error ? err.message : "QQ 登录换取营地凭证失败",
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
