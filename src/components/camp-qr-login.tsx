"use client";

import { useCallback, useEffect, useState } from "react";
import { apiFetch } from "@/lib/client-fetch";
import type { UserCampAuthInfo } from "@/lib/camp-user-auth";

type QrPlatform = "wechat" | "qq";

type CampQrLoginProps = {
  onSuccess: (auth: UserCampAuthInfo) => void;
  autoStart?: boolean;
  expired?: boolean;
  buttonLabel?: string;
};

export function CampQrLogin({
  onSuccess,
  autoStart = false,
  expired = false,
  buttonLabel = "微信扫码登录王者营地",
}: CampQrLoginProps) {
  const [platform, setPlatform] = useState<QrPlatform>("wechat");
  const [loading, setLoading] = useState(false);
  const [taskId, setTaskId] = useState<string | null>(null);
  const [qrcodeBase64, setQrcodeBase64] = useState<string | null>(null);
  const [statusText, setStatusText] = useState("");
  const [errorText, setErrorText] = useState("");

  const startQr = useCallback(
    async (nextPlatform?: QrPlatform) => {
      const targetPlatform = nextPlatform ?? platform;
      setPlatform(targetPlatform);
      setLoading(true);
      setErrorText("");
      setTaskId(null);
      setQrcodeBase64(null);
      setStatusText(
        targetPlatform === "qq" ? "正在获取 QQ 二维码…" : "正在获取微信二维码…",
      );
      try {
        const res = await apiFetch("/api/camp-auth/qr", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ platform: targetPlatform }),
        });
        const json = await res.json();
        if (!json.ok) {
          setErrorText(json.error || "获取二维码失败");
          setStatusText("");
          setLoading(false);
          return;
        }
        setTaskId(json.data.taskId);
        setQrcodeBase64(json.data.qrcodeBase64);
        setStatusText(
          targetPlatform === "qq"
            ? "请使用手机 QQ 扫描二维码登录王者营地"
            : "请使用微信扫描二维码登录王者营地",
        );
      } catch {
        setErrorText("网络错误，获取二维码失败");
        setStatusText("");
        setLoading(false);
      }
    },
    [platform],
  );

  useEffect(() => {
    if (!autoStart || taskId || qrcodeBase64 || loading) return;
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) void startQr();
    });
    return () => {
      cancelled = true;
    };
  }, [autoStart, taskId, qrcodeBase64, loading, startQr]);

  useEffect(() => {
    if (!taskId) return;
    let cancelled = false;
    const timer = setInterval(async () => {
      try {
        const res = await apiFetch(
          `/api/camp-auth/qr?taskId=${encodeURIComponent(taskId)}`,
        );
        const json = await res.json();
        if (cancelled || !json.ok) return;

        const status = json.data.status as string;
        if (status === "waiting") {
          setStatusText("等待扫码…");
        } else if (status === "scanned") {
          setStatusText("已扫码，请在手机上确认登录");
        } else if (status === "success") {
          setStatusText("登录成功");
          setTaskId(null);
          setQrcodeBase64(null);
          setLoading(false);
          onSuccess(json.data.auth as UserCampAuthInfo);
        } else if (status === "expired") {
          setStatusText("二维码已过期，请重新获取");
          setTaskId(null);
          setQrcodeBase64(null);
          setLoading(false);
        } else if (status === "canceled") {
          setStatusText("已取消登录");
          setTaskId(null);
          setQrcodeBase64(null);
          setLoading(false);
        } else if (status === "error") {
          setErrorText(json.data.message || "登录失败，请重试");
          setTaskId(null);
          setQrcodeBase64(null);
          setLoading(false);
        }
      } catch {
        // ignore transient polling errors
      }
    }, 2000);

    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [taskId, onSuccess]);

  return (
    <div className="space-y-3">
      {expired && (
        <p className="text-xs text-[var(--crimson)]">
          上次营地登录已失效，请重新扫码登录。
        </p>
      )}

      {!qrcodeBase64 && (
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            className="btn btn-primary !py-2 text-sm"
            onClick={() => void startQr("wechat")}
            disabled={loading}
          >
            {loading && platform === "wechat"
              ? "等待微信扫码…"
              : statusText.includes("过期") || statusText.includes("取消")
                ? "重新获取微信二维码"
                : buttonLabel}
          </button>
          <button
            type="button"
            className="btn btn-ghost !py-2 text-sm"
            onClick={() => void startQr("qq")}
            disabled={loading}
          >
            {loading && platform === "qq"
              ? "等待 QQ 扫码…"
              : statusText.includes("过期") || statusText.includes("取消")
                ? "重新获取 QQ 二维码"
                : "QQ 扫码登录王者营地"}
          </button>
          {statusText && !loading && (
            <span className="text-xs text-[var(--muted)]">{statusText}</span>
          )}
        </div>
      )}

      {qrcodeBase64 && (
        <div className="flex flex-col items-start gap-3 rounded-xl border border-[var(--line)] bg-black/25 p-3 sm:flex-row sm:items-center">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={`data:image/png;base64,${qrcodeBase64}`}
            alt={platform === "qq" ? "王者营地 QQ 登录二维码" : "王者营地微信登录二维码"}
            className="h-44 w-44 shrink-0 rounded-lg border border-[var(--line)] bg-white p-2"
          />
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                className={`btn !px-3 !py-1 text-xs ${platform === "wechat" ? "btn-primary" : "btn-ghost"}`}
                onClick={() => void startQr("wechat")}
              >
                微信扫码
              </button>
              <button
                type="button"
                className={`btn !px-3 !py-1 text-xs ${platform === "qq" ? "btn-primary" : "btn-ghost"}`}
                onClick={() => void startQr("qq")}
              >
                QQ 扫码
              </button>
            </div>
            <p className="text-sm text-[var(--text)]">{statusText}</p>
            <p className="text-xs text-[var(--muted)]">
              扫码登录后即可查询战绩；登录态有效期内下次访问无需再扫码。
            </p>
            <button
              type="button"
              className="btn btn-ghost !px-3 !py-1.5 text-xs"
              onClick={() => void startQr(platform)}
            >
              刷新二维码
            </button>
          </div>
        </div>
      )}

      {errorText && <p className="text-xs text-[var(--crimson)]">{errorText}</p>}
    </div>
  );
}
