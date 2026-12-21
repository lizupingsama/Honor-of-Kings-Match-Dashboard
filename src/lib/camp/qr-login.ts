import {
  createQqLoginSession,
  getQqLoginSession,
  pollQqLoginOnce,
  type QqLoginSession,
} from "./qq-login";
import {
  createWechatLoginSession,
  getWechatLoginSession,
  pollWechatLoginOnce,
  type CampQrLoginPlatform,
  type QrPollResult,
  type WechatLoginSession,
} from "./wechat-login";

export type { CampQrLoginPlatform };
export type CampQrLoginSession = WechatLoginSession | QqLoginSession;

export function normalizeCampQrPlatform(
  value: unknown,
): CampQrLoginPlatform | null {
  if (value === undefined || value === null || value === "") {
    return "wechat";
  }
  if (value === "wechat" || value === "qq") {
    return value;
  }
  return null;
}

export async function createCampQrLoginSession(
  platform: CampQrLoginPlatform = "wechat",
): Promise<CampQrLoginSession> {
  if (platform === "qq") {
    return createQqLoginSession();
  }
  return createWechatLoginSession();
}

export async function pollCampQrLoginOnce(
  taskId: string,
): Promise<QrPollResult> {
  if (getQqLoginSession(taskId)) {
    return pollQqLoginOnce(taskId);
  }
  if (getWechatLoginSession(taskId)) {
    return pollWechatLoginOnce(taskId);
  }
  return { status: "expired" };
}
