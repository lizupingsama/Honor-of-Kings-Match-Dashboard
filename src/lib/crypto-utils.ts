import { createHash, randomInt, timingSafeEqual } from "crypto";

/**
 * 恒定时间字符串比对。
 * 先对两侧做 SHA-256 摘要得到等长 32 字节 Buffer，避免长度泄露与 Buffer 长度异常。
 */
export function timingSafeEqualString(a: string, b: string): boolean {
  const hashA = createHash("sha256").update(a, "utf8").digest();
  const hashB = createHash("sha256").update(b, "utf8").digest();
  return timingSafeEqual(hashA, hashB);
}

/**
 * 带域分离的密钥派生（SHA-256）。
 * 用于从主密钥派生不同用途的子密钥，避免跨组件签名混淆。
 */
export function deriveSecretBytes(domain: string, ...parts: string[]): Uint8Array {
  const digest = createHash("sha256")
    .update([domain, ...parts].join("\0"), "utf8")
    .digest();
  return new Uint8Array(digest);
}

export function deriveSecretHex(domain: string, ...parts: string[]): string {
  return createHash("sha256")
    .update([domain, ...parts].join("\0"), "utf8")
    .digest("hex");
}

/**
 * 人工失败延迟（带随机抖动），拉高在线爆破与时序探测成本。
 */
export async function sleepWithJitter(baseMs: number, jitterMs: number): Promise<void> {
  const extra = jitterMs > 0 ? randomInt(0, jitterMs + 1) : 0;
  const total = Math.max(0, baseMs + extra);
  if (total === 0) return;
  await new Promise<void>((resolve) => setTimeout(resolve, total));
}
