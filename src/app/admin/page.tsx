"use client";

import { FormEvent, useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { format } from "date-fns";
import { apiFetch } from "@/lib/client-fetch";
import { withBasePath } from "@/lib/base-path";

type PlayerRow = {
  id: string;
  gameNickname: string;
  area: string;
  currentRank: string | null;
  currentStars: number;
  rankScore: number;
  peakRating: number;
  peakScore: number;
  seasonGames: number;
  seasonWins: number;
  updatedAt: string;
  _count: { matches: number; scoreHistories: number; heroStats: number };
};

type CampAuthAccountStatus = {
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

type CampAuthStatus = {
  loggedIn: boolean;
  count?: number;
  availableCount?: number;
  cooledCount?: number;
  authInvalidCount?: number;
  ranklistCircuit?: {
    open: boolean;
    openUntil: string | null;
    remainingMs: number;
    consecutiveTrips: number;
  };
  userId?: string;
  nickname?: string;
  lastLoginAt?: string;
  expires?: string;
  accounts?: CampAuthAccountStatus[];
};

function maskCampUserId(userId: string) {
  if (!userId) return "";
  if (userId.length <= 6) return "***";
  return `${userId.slice(0, 3)}***${userId.slice(-3)}`;
}

function adminAuthUrl() {
  return "/api/admin/auth";
}

type SyncSummary = {
  synced: number;
  ok: number;
  failed: number;
};

const emptyForm = {
  gameNickname: "",
  area: "wechat",
  currentRank: "",
  currentStars: 0,
  rankScore: 0,
  peakRating: 0,
  peakScore: 0,
  seasonWins: 0,
  seasonGames: 0,
};

function SelectionCheckbox({
  checked,
  indeterminate = false,
  disabled = false,
  label,
  onChange,
}: {
  checked: boolean;
  indeterminate?: boolean;
  disabled?: boolean;
  label: string;
  onChange: () => void;
}) {
  const active = checked || indeterminate;

  return (
    <label
      className={`group inline-flex h-6 w-6 items-center justify-center ${
        disabled ? "cursor-not-allowed opacity-50" : "cursor-pointer"
      }`}
    >
      <input
        ref={(input) => {
          if (input) input.indeterminate = indeterminate;
        }}
        type="checkbox"
        className="peer sr-only"
        checked={checked}
        disabled={disabled}
        onChange={onChange}
        aria-label={label}
      />
      <span
        aria-hidden="true"
        className={`flex h-[18px] w-[18px] items-center justify-center rounded-[5px] border transition-colors duration-150 peer-focus-visible:ring-2 peer-focus-visible:ring-[rgba(212,175,106,0.35)] ${
          active
            ? "border-[var(--gold)] bg-[var(--gold)] text-[#171207]"
            : "border-white/20 bg-[rgba(8,15,26,0.55)] group-hover:border-[rgba(212,175,106,0.55)]"
        }`}
      >
        {indeterminate ? (
          <span className="h-0.5 w-2 rounded-full bg-current" />
        ) : checked ? (
          <svg
            aria-hidden="true"
            viewBox="0 0 12 12"
            className="h-3 w-3"
            fill="none"
          >
            <path
              d="m2.2 6.2 2.3 2.3 5.3-5.2"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        ) : null}
      </span>
    </label>
  );
}

export default function AdminPage() {
  const router = useRouter();
  const [ready, setReady] = useState(false);
  const [devicePassEnabled, setDevicePassEnabled] = useState(false);
  const [players, setPlayers] = useState<PlayerRow[]>([]);
  const [q, setQ] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [form, setForm] = useState(emptyForm);
  const [creating, setCreating] = useState(false);
  const [showCreate, setShowCreate] = useState(false);
  const [selectionMode, setSelectionMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [deletingSelected, setDeletingSelected] = useState(false);

  const [campAuth, setCampAuth] = useState<CampAuthStatus | null>(null);
  const [campLoading, setCampLoading] = useState(false);
  const [qrPlatform, setQrPlatform] = useState<"wechat" | "qq">("wechat");
  const [qrTaskId, setQrTaskId] = useState<string | null>(null);
  const [qrcodeBase64, setQrcodeBase64] = useState<string | null>(null);
  const [qrStatus, setQrStatus] = useState("");
  const [syncingAll, setSyncingAll] = useState(false);
  const [syncingId, setSyncingId] = useState<string | null>(null);
  const [syncSummary, setSyncSummary] = useState<SyncSummary | null>(null);
  const [syncMessage, setSyncMessage] = useState("");

  const load = useCallback(async (query = q) => {
    setLoading(true);
    setError("");
    try {
      const qs = new URLSearchParams();
      if (query.trim()) qs.set("q", query.trim());
      const res = await apiFetch(`/api/admin/players?${qs}`);
      const json = await res.json();
      if (res.status === 401) {
        router.replace("/admin/login");
        return;
      }
      if (!json.ok) {
        setError(json.error || "加载失败");
        return;
      }
      setPlayers(json.data.players || []);
      setSelectedIds(new Set());
    } catch {
      setError("网络错误");
    } finally {
      setLoading(false);
    }
  }, [q, router]);

  const loadCampAuth = useCallback(async () => {
    try {
      const res = await apiFetch("/api/admin/camp-auth");
      const json = await res.json();
      if (res.status === 401) {
        router.replace("/admin/login");
        return;
      }
      if (json.ok) setCampAuth(json.data);
    } catch {
      // ignore
    }
  }, [router]);

  useEffect(() => {
    apiFetch(adminAuthUrl(), {
      cache: "no-store",
      headers: { "Cache-Control": "no-cache" },
    })
      .then((r) => r.json())
      .then((json) => {
        if (!json.ok || !json.data.authenticated) {
          router.replace("/admin/login");
          return;
        }
        setDevicePassEnabled(Boolean(json.data.devicePassEnabled));
        setReady(true);
      })
      .catch(() => router.replace("/admin/login"));
  }, [router]);

  useEffect(() => {
    if (ready) {
      load("");
      loadCampAuth();
    }
  }, [ready]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!qrTaskId) return;
    let cancelled = false;
    const timer = setInterval(async () => {
      try {
        const res = await apiFetch(
          `/api/admin/camp-auth/qr?taskId=${encodeURIComponent(qrTaskId)}`,
        );
        const json = await res.json();
        if (cancelled || !json.ok) return;
        const status = json.data.status as string;
        if (status === "waiting") {
          setQrStatus("等待扫码…");
        } else if (status === "scanned") {
          setQrStatus("已扫码，请在手机上确认登录");
        } else if (status === "success") {
          setQrStatus("登录成功");
          setCampAuth(json.data.auth);
          setQrTaskId(null);
          setQrcodeBase64(null);
          setCampLoading(false);
        } else if (status === "expired") {
          setQrStatus("二维码已过期，请重新获取");
          setQrTaskId(null);
          setQrcodeBase64(null);
          setCampLoading(false);
        } else if (status === "canceled") {
          setQrStatus("已取消登录");
          setQrTaskId(null);
          setQrcodeBase64(null);
          setCampLoading(false);
        } else if (status === "error") {
          setQrStatus(json.data.message || "登录失败");
          setCampLoading(false);
        }
      } catch {
        // ignore transient errors
      }
    }, 2000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [qrTaskId]);

  const selectedPlayers = players.filter((player) => selectedIds.has(player.id));
  const allVisibleSelected =
    players.length > 0 && selectedPlayers.length === players.length;
  const someVisibleSelected = selectedPlayers.length > 0 && !allVisibleSelected;

  async function startCampLogin(platform: "wechat" | "qq") {
    setQrPlatform(platform);
    setCampLoading(true);
    setQrTaskId(null);
    setQrcodeBase64(null);
    setQrStatus(
      platform === "qq" ? "正在获取 QQ 二维码…" : "正在获取微信二维码…",
    );
    setError("");
    try {
      const res = await apiFetch("/api/admin/camp-auth/qr", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ platform }),
      });
      const json = await res.json();
      if (!json.ok) {
        setError(json.error || "获取二维码失败");
        setQrStatus("");
        setCampLoading(false);
        return;
      }
      setQrTaskId(json.data.taskId);
      setQrcodeBase64(json.data.qrcodeBase64);
      setQrStatus(
        platform === "qq"
          ? "请使用手机 QQ 扫描二维码登录王者营地"
          : "请使用微信扫描二维码登录王者营地",
      );
    } catch {
      setError("网络错误");
      setQrStatus("");
      setCampLoading(false);
    }
  }

  async function removeCampAccount(userId: string) {
    if (!confirm("确认移除该营地账号？")) return;
    setCampLoading(true);
    try {
      const res = await apiFetch(
        `/api/admin/camp-auth?userId=${encodeURIComponent(userId)}`,
        { method: "DELETE" },
      );
      const json = await res.json();
      if (!json.ok) {
        setError(json.error || "移除失败");
        return;
      }
      setCampAuth(json.data);
    } catch {
      setError("网络错误");
    } finally {
      setCampLoading(false);
    }
  }

  async function clearCampLogin() {
    if (!confirm("确认清除全部营地账号？清除后将无法同步战绩，需重新扫码。")) return;
    setCampLoading(true);
    try {
      const res = await apiFetch("/api/admin/camp-auth", { method: "DELETE" });
      const json = await res.json();
      if (!json.ok) {
        setError(json.error || "清除失败");
        return;
      }
      setCampAuth(json.data || { loggedIn: false, accounts: [] });
      setQrTaskId(null);
      setQrcodeBase64(null);
      setQrStatus("");
    } catch {
      setError("网络错误");
    } finally {
      setCampLoading(false);
    }
  }

  async function syncAll() {
    if (!confirm("确认刷新所有玩家数据？玩家之间会间隔 5 秒，账号较多时会等待较久。")) {
      return;
    }
    setSyncingAll(true);
    setSyncSummary(null);
    setSyncMessage("正在刷新所有玩家，请不要重复点击…");
    setError("");
    try {
      const res = await apiFetch("/api/admin/sync-all", { method: "POST" });
      const json = await res.json();
      if (!json.ok) {
        setSyncMessage(json.error || "刷新失败");
        return;
      }
      setSyncSummary({
        synced: json.data.synced ?? 0,
        ok: json.data.ok ?? 0,
        failed: json.data.failed ?? 0,
      });
      setSyncMessage("刷新完成");
      await load();
    } catch {
      setSyncMessage("网络错误");
    } finally {
      setSyncingAll(false);
    }
  }

  async function logout() {
    await apiFetch(adminAuthUrl(), {
      method: "DELETE",
      cache: "no-store",
      headers: { "Cache-Control": "no-cache" },
    });
    router.replace("/admin/login");
  }

  async function revokeDeviceTrust() {
    if (!confirm("确认取消本机信任？取消后此浏览器需重新打开激活链接才能访问后台。")) {
      return;
    }
    const res = await apiFetch("/api/admin/device-pass", {
      method: "DELETE",
      cache: "no-store",
      headers: { "Cache-Control": "no-cache" },
    });
    if (!res.ok) {
      setError("取消本机信任失败");
      return;
    }
    window.location.assign(withBasePath("/"));
  }

  async function onCreate(e: FormEvent) {
    e.preventDefault();
    setCreating(true);
    setError("");
    try {
      const res = await apiFetch("/api/admin/players", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...form,
          currentRank: form.currentRank || null,
          recordHistory: true,
        }),
      });
      const json = await res.json();
      if (!json.ok) {
        setError(json.error || "创建失败");
        return;
      }
      setForm(emptyForm);
      setShowCreate(false);
      await load();
    } catch {
      setError("网络错误");
    } finally {
      setCreating(false);
    }
  }

  async function syncOne(id: string, name: string) {
    if (!campAuth?.loggedIn) {
      setError("请先登录营地");
      return;
    }
    setSyncingId(id);
    setError("");
    setSyncMessage("");
    try {
      const res = await apiFetch(`/api/admin/players/${id}/sync`, {
        method: "POST",
      });
      const json = await res.json();
      if (!json.ok) {
        setError(json.error || `刷新「${name}」失败`);
        return;
      }
      setSyncMessage(`已刷新「${name}」（不受冷却限制）`);
      await load();
    } catch {
      setError("网络错误");
    } finally {
      setSyncingId(null);
    }
  }

  async function onDelete(id: string, name: string) {
    if (!confirm(`确认删除玩家「${name}」及其全部对局与评分历史？`)) return;
    const res = await apiFetch(`/api/admin/players/${id}`, { method: "DELETE" });
    const json = await res.json();
    if (!json.ok) {
      setError(json.error || "删除失败");
      return;
    }
    await load();
  }

  function togglePlayer(id: string) {
    setSelectedIds((current) => {
      const next = new Set(current);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  }

  function toggleSelectionMode() {
    setSelectionMode((current) => !current);
    setSelectedIds(new Set());
  }

  function toggleAllVisible() {
    setSelectedIds((current) => {
      if (allVisibleSelected) return new Set();
      const next = new Set(current);
      players.forEach((player) => next.add(player.id));
      return next;
    });
  }

  async function onDeleteSelected() {
    const playersToDelete = players.filter((player) => selectedIds.has(player.id));
    if (!playersToDelete.length) return;

    const names = playersToDelete.map((player) => `「${player.gameNickname}」`);
    const preview = names.slice(0, 5).join("、");
    const suffix = names.length > 5 ? ` 等 ${names.length} 名玩家` : "";
    if (
      !confirm(
        `确认删除${preview}${suffix}及其全部对局、评分历史和英雄战力数据？\n\n此操作不可恢复。`,
      )
    ) {
      return;
    }

    setDeletingSelected(true);
    setError("");
    setSyncMessage("");
    try {
      const res = await apiFetch("/api/admin/players", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ids: playersToDelete.map((player) => player.id) }),
      });
      const json = await res.json();
      if (res.status === 401) {
        router.replace("/admin/login");
        return;
      }
      if (!json.ok) {
        setError(json.error || "批量删除失败");
        return;
      }
      setSyncMessage(`已删除 ${json.data.deleted ?? 0} 名玩家`);
      await load();
    } catch {
      setError("网络错误");
    } finally {
      setDeletingSelected(false);
    }
  }

  if (!ready) {
    return <div className="p-8 text-center text-[var(--muted)]">校验登录…</div>;
  }

  return (
    <div className="space-y-6 fade-in">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold text-[var(--gold-bright)]">管理后台</h1>
          <p className="mt-1 text-sm text-[var(--muted)]">
            手动增加、修改、删除玩家数据；改评分会写入历史快照供排行榜曲线使用。
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button className="btn btn-ghost !py-2" onClick={() => setShowCreate((v) => !v)}>
            {showCreate ? "收起表单" : "新增玩家"}
          </button>
          <Link className="btn btn-ghost !py-2" href="/admin/visits">
            IP 统计
          </Link>
          <Link className="btn btn-ghost !py-2" href="/admin/hero-power">
            战力监测
          </Link>
          {devicePassEnabled && (
            <button className="btn btn-ghost !py-2" onClick={revokeDeviceTrust}>
              取消本机信任
            </button>
          )}
          <button className="btn btn-ghost !py-2" onClick={logout}>
            退出
          </button>
        </div>
      </div>

      <div className="panel space-y-3 p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-lg font-medium text-[var(--gold-bright)]">营地登录</h2>
            <p className="mt-1 text-sm text-[var(--muted)]">
              可登录多个营地账号，访客在首页扫码的账号也会自动加入此处作为备用池。查询遇频控时会自动切换到下一个可用账号。
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              className="btn btn-primary !py-2"
              onClick={() => void startCampLogin("wechat")}
              disabled={campLoading}
            >
              {campAuth?.loggedIn ? "微信添加账号" : "微信扫码登录"}
            </button>
            <button
              className="btn btn-ghost !py-2"
              onClick={() => void startCampLogin("qq")}
              disabled={campLoading}
            >
              {campAuth?.loggedIn ? "QQ 添加账号" : "QQ 扫码登录"}
            </button>
            {(campAuth?.count ?? 0) > 0 && (
              <button
                className="btn btn-ghost !py-2"
                onClick={clearCampLogin}
                disabled={campLoading}
              >
                清除全部
              </button>
            )}
            <button
              className="btn btn-ghost !py-2"
              onClick={syncAll}
              disabled={syncingAll || !campAuth?.loggedIn}
              title={!campAuth?.loggedIn ? "请先登录营地" : undefined}
            >
              {syncingAll ? "刷新中…" : "刷新所有玩家"}
            </button>
          </div>
        </div>

        {(campAuth?.accounts?.length ?? 0) > 0 ? (
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-[var(--muted)]">
              <div className="flex flex-wrap items-center gap-2">
                <span>
                  已登录 {campAuth?.count ?? 0} 个账号
                  {typeof campAuth?.availableCount === "number"
                    ? ` · 可用 ${campAuth.availableCount}`
                    : ""}
                </span>
                {(campAuth?.cooledCount ?? 0) > 0 && (
                  <span className="rounded-full border border-amber-400/45 bg-amber-500/15 px-2 py-0.5 text-xs text-amber-300">
                    频控冷却中 {campAuth?.cooledCount}
                  </span>
                )}
                {(campAuth?.authInvalidCount ?? 0) > 0 && (
                  <span className="rounded-full border border-[rgba(220,38,38,0.45)] bg-[rgba(220,38,38,0.12)] px-2 py-0.5 text-xs text-[var(--crimson)]">
                    登录失效 {campAuth?.authInvalidCount}
                  </span>
                )}
                {campAuth?.ranklistCircuit?.open && (
                  <span
                    className="rounded-full border border-amber-400/45 bg-amber-500/15 px-2 py-0.5 text-xs text-amber-300"
                    title="仅暂停小国标榜探测，不影响省/市标与战绩同步"
                  >
                    小国标接口熔断中
                    {campAuth.ranklistCircuit.openUntil
                      ? ` · 至 ${format(new Date(campAuth.ranklistCircuit.openUntil), "HH:mm")}`
                      : ""}
                  </span>
                )}
              </div>
              <button
                type="button"
                className="btn btn-ghost !px-2.5 !py-1 !text-xs"
                onClick={() => void loadCampAuth()}
              >
                刷新状态
              </button>
            </div>
            <ul className="space-y-2">
              {(campAuth?.accounts || []).map((acc) => {
                const isInvalid =
                  !acc.available &&
                  Boolean(acc.authInvalid || acc.lastSkipReason === "auth");
                const isRateLimited =
                  !acc.available &&
                  !isInvalid &&
                  Boolean(
                    acc.rateLimited ||
                      acc.cooledUntil ||
                      acc.lastSkipReason === "rate_limit",
                  );
                const rowClass = isInvalid
                  ? "border-[rgba(220,38,38,0.4)] bg-[rgba(220,38,38,0.06)]"
                  : isRateLimited
                    ? "border-amber-400/45 bg-amber-500/10"
                    : "border-[var(--line)]";
                const hadRateLimit =
                  acc.available &&
                  Boolean(acc.lastRateLimitAt || acc.lastSkipReason === "rate_limit");
                return (
                  <li
                    key={acc.userId}
                    className={`flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 text-sm ${rowClass}`}
                  >
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[var(--muted)]">
                      <span className="text-[var(--foreground)]">
                        {acc.nickname || "未命名账号"}
                      </span>
                      {acc.loginPlatform === "qq" ? (
                        <span className="rounded-full border border-sky-400/40 bg-sky-500/12 px-2 py-0.5 text-xs text-sky-300">
                          QQ
                        </span>
                      ) : acc.loginPlatform === "wechat" ? (
                        <span className="rounded-full border border-emerald-400/40 bg-emerald-500/12 px-2 py-0.5 text-xs text-emerald-300">
                          微信
                        </span>
                      ) : null}
                      {isInvalid ? (
                        <span className="rounded-full border border-[rgba(220,38,38,0.45)] bg-[rgba(220,38,38,0.12)] px-2 py-0.5 text-xs text-[var(--crimson)]">
                          登录失效 · 需重登
                        </span>
                      ) : isRateLimited ? (
                        <span className="rounded-full border border-amber-400/45 bg-amber-500/15 px-2 py-0.5 text-xs text-amber-300">
                          频控中
                          {acc.cooledUntil
                            ? ` · 冷却至 ${format(new Date(acc.cooledUntil), "HH:mm:ss")}`
                            : ""}
                        </span>
                      ) : (
                        <span className="rounded-full border border-[rgba(61,155,143,0.45)] bg-[rgba(61,155,143,0.12)] px-2 py-0.5 text-xs text-[var(--teal)]">
                          可用
                        </span>
                      )}
                      {hadRateLimit && (
                        <span className="rounded-full border border-amber-400/35 bg-amber-500/10 px-2 py-0.5 text-xs text-amber-300">
                          曾频控
                          {acc.lastRateLimitAt
                            ? ` · ${format(new Date(acc.lastRateLimitAt), "MM-dd HH:mm")}`
                            : ""}
                          {(acc.rateLimitCount ?? 0) > 1 ? ` ×${acc.rateLimitCount}` : ""}
                        </span>
                      )}
                      <span className="text-xs">
                        {`ID ${maskCampUserId(acc.userId)}`}
                        {acc.lastLoginAt
                          ? ` · ${format(new Date(acc.lastLoginAt), "yyyy-MM-dd HH:mm")}`
                          : ""}
                        {acc.source === "user"
                          ? " · 用户扫码"
                          : acc.source === "admin"
                            ? " · 后台添加"
                            : ""}
                      </span>
                    </div>
                    <button
                      className="btn btn-ghost !py-1 !text-xs"
                      onClick={() => removeCampAccount(acc.userId)}
                      disabled={campLoading}
                    >
                      移除
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
        ) : (
          <p className="text-sm text-[var(--crimson)]">未登录营地，查询战绩前请先扫码。</p>
        )}

        {qrcodeBase64 && (
          <div className="flex flex-col items-start gap-2 sm:flex-row sm:items-center">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={`data:image/png;base64,${qrcodeBase64}`}
              alt={qrPlatform === "qq" ? "王者营地 QQ 登录二维码" : "王者营地微信登录二维码"}
              className="h-44 w-44 rounded-lg border border-[var(--line)] bg-white p-2"
            />
            <p className="text-sm text-[var(--muted)]">{qrStatus}</p>
          </div>
        )}
        {!qrcodeBase64 && qrStatus && (
          <p className="text-sm text-[var(--muted)]">{qrStatus}</p>
        )}
        {syncMessage && (
          <p className="text-sm text-[var(--muted)]">
            {syncMessage}
            {syncSummary
              ? `：成功 ${syncSummary.ok} / ${syncSummary.synced}，失败 ${syncSummary.failed}`
              : ""}
          </p>
        )}
      </div>

      {showCreate && (
        <form onSubmit={onCreate} className="panel grid gap-3 p-4 sm:grid-cols-2 lg:grid-cols-3">
          <div>
            <label className="label">王者名称 *</label>
            <input
              className="input"
              required
              value={form.gameNickname}
              onChange={(e) => setForm({ ...form, gameNickname: e.target.value })}
            />
          </div>
          <div>
            <label className="label">区服</label>
            <select
              className="input"
              value={form.area}
              onChange={(e) => setForm({ ...form, area: e.target.value })}
            >
              <option value="wechat">微信</option>
              <option value="qq">QQ</option>
            </select>
          </div>
          <div>
            <label className="label">当前段位</label>
            <input
              className="input"
              placeholder="如 王者 / 星耀I"
              value={form.currentRank}
              onChange={(e) => setForm({ ...form, currentRank: e.target.value })}
            />
          </div>
          <div>
            <label className="label">星数</label>
            <input
              className="input"
              type="number"
              min={0}
              value={form.currentStars}
              onChange={(e) => setForm({ ...form, currentStars: Number(e.target.value) || 0 })}
            />
          </div>
          <div>
            <label className="label">排位评分（0–110）</label>
            <input
              className="input"
              type="number"
              min={0}
              max={110}
              value={form.rankScore}
              onChange={(e) => setForm({ ...form, rankScore: Number(e.target.value) || 0 })}
            />
          </div>
          <div>
            <label className="label">巅峰评分（0–110）</label>
            <input
              className="input"
              type="number"
              min={0}
              max={110}
              value={form.peakRating}
              onChange={(e) => setForm({ ...form, peakRating: Number(e.target.value) || 0 })}
            />
          </div>
          <div>
            <label className="label">巅峰分</label>
            <input
              className="input"
              type="number"
              min={0}
              value={form.peakScore}
              onChange={(e) => setForm({ ...form, peakScore: Number(e.target.value) || 0 })}
            />
          </div>
          <div>
            <label className="label">赛季胜场</label>
            <input
              className="input"
              type="number"
              min={0}
              value={form.seasonWins}
              onChange={(e) => setForm({ ...form, seasonWins: Number(e.target.value) || 0 })}
            />
          </div>
          <div>
            <label className="label">赛季场次</label>
            <input
              className="input"
              type="number"
              min={0}
              value={form.seasonGames}
              onChange={(e) => setForm({ ...form, seasonGames: Number(e.target.value) || 0 })}
            />
          </div>
          <div className="sm:col-span-2 lg:col-span-3">
            <button type="submit" className="btn btn-primary" disabled={creating}>
              {creating ? "创建中…" : "创建并写入快照"}
            </button>
          </div>
        </form>
      )}

      <div className="flex flex-wrap gap-2">
        <input
          className="input !w-auto min-w-[200px] flex-1"
          placeholder="搜索王者名称 / 营地 ID"
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setSelectedIds(new Set());
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") load();
          }}
        />
        <button className="btn btn-ghost !py-2" onClick={() => load()}>
          搜索
        </button>
        <button
          className={`btn !py-2 ${selectionMode ? "btn-primary" : "btn-ghost"}`}
          onClick={toggleSelectionMode}
          disabled={loading || deletingSelected}
        >
          {selectionMode ? "退出多选" : "多选"}
        </button>
      </div>

      {selectionMode && (
        <div className="panel flex flex-wrap items-center justify-between gap-3 px-4 py-3">
          <p className="text-sm text-[var(--muted)]">
            {selectedIds.size > 0 ? (
              <>
                已选择{" "}
                <span className="font-medium text-[var(--gold-bright)]">
                  {selectedIds.size}
                </span>{" "}
                名玩家
              </>
            ) : (
              "多选模式：请选择要删除的玩家"
            )}
          </p>
          <div className="flex flex-wrap gap-2">
            {selectedIds.size > 0 && (
              <button
                className="btn btn-ghost !px-3 !py-1.5 text-xs"
                onClick={() => setSelectedIds(new Set())}
                disabled={deletingSelected}
              >
                清空选择
              </button>
            )}
            <button
              className="btn btn-danger !px-3 !py-1.5 text-xs"
              onClick={onDeleteSelected}
              disabled={selectedIds.size === 0 || deletingSelected}
            >
              {deletingSelected
                ? "删除中…"
                : selectedIds.size > 0
                  ? `删除所选（${selectedIds.size}）`
                  : "删除所选"}
            </button>
          </div>
        </div>
      )}

      {error && <p className="text-sm text-[var(--crimson)]">{error}</p>}

      <div className="panel overflow-x-auto">
        {loading ? (
          <div className="p-8 text-center text-[var(--muted)]">加载中…</div>
        ) : players.length === 0 ? (
          <div className="p-8 text-center text-[var(--muted)]">暂无玩家</div>
        ) : (
          <table className="table">
            <thead>
              <tr>
                {selectionMode && (
                  <th className="table-selection-cell">
                    <SelectionCheckbox
                      checked={allVisibleSelected}
                      indeterminate={someVisibleSelected}
                      onChange={toggleAllVisible}
                      disabled={deletingSelected}
                      label="全选当前列表玩家"
                    />
                  </th>
                )}
                <th>王者名称</th>
                <th>区服</th>
                <th>排位评分</th>
                <th>巅峰评分</th>
                <th>巅峰分</th>
                <th>英雄数</th>
                <th>快照</th>
                <th>更新</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {players.map((p) => (
                <tr key={p.id}>
                  {selectionMode && (
                    <td className="table-selection-cell">
                      <SelectionCheckbox
                        checked={selectedIds.has(p.id)}
                        onChange={() => togglePlayer(p.id)}
                        disabled={deletingSelected}
                        label={`选择玩家 ${p.gameNickname}`}
                      />
                    </td>
                  )}
                  <td>
                    <Link
                      href={`/admin/players/${p.id}`}
                      className="hover:text-[var(--gold-bright)]"
                    >
                      {p.gameNickname}
                    </Link>
                  </td>
                  <td className="text-[var(--muted)]">
                    {p.area === "qq" ? "QQ" : "微信"}
                  </td>
                  <td>{p.rankScore}</td>
                  <td>{p.peakRating}</td>
                  <td>{p.peakScore}</td>
                  <td className="text-[var(--muted)]">{p._count.heroStats}</td>
                  <td className="text-[var(--muted)]">{p._count.scoreHistories}</td>
                  <td className="text-[var(--muted)]">
                    {format(new Date(p.updatedAt), "MM-dd HH:mm")}
                  </td>
                  <td>
                    <div className="flex gap-2">
                      <button
                        className="btn btn-ghost !px-3 !py-1 text-xs"
                        onClick={() => syncOne(p.id, p.gameNickname)}
                        disabled={
                          syncingId === p.id || syncingAll || !campAuth?.loggedIn
                        }
                        title={
                          !campAuth?.loggedIn
                            ? "请先登录营地"
                            : "强制同步战绩（忽略冷却）"
                        }
                      >
                        {syncingId === p.id ? "刷新中…" : "刷新"}
                      </button>
                      <Link
                        href={`/admin/players/${p.id}`}
                        className="btn btn-ghost !px-3 !py-1 text-xs"
                      >
                        编辑
                      </Link>
                      <button
                        className="btn btn-danger !px-3 !py-1 text-xs"
                        onClick={() => onDelete(p.id, p.gameNickname)}
                        disabled={deletingSelected}
                      >
                        删除
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
