"use client";

import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { format } from "date-fns";
import type { HeroMeta, PowerZone } from "@/lib/hero-power-api";
import { apiFetch } from "@/lib/client-fetch";
import { HeroPowerHistoryChart } from "@/components/hero-power-history-chart";
import {
  formatRequiredPeakValue,
  REQUIRED_PEAK_RULE_NOTE,
} from "@/lib/hero-power-peak";

type Snapshot = {
  id: string;
  recordedAt: string;
  grandNationalPower: number | null;
  nationalPower: number | null;
  provincePower: number | null;
  cityPower: number | null;
  source: string;
};

type Monitor = {
  id: string;
  heroId: string;
  heroName: string;
  heroAvatar: string | null;
  zone: PowerZone;
  enabled: boolean;
  intervalHours: number;
  lastAttemptAt: string | null;
  lastSyncedAt: string | null;
  lastSyncError: string | null;
  createdAt: string;
  latest: Snapshot | null;
};

type AnomalousStats = {
  totalAnomalous: number;
  ratioAnomalous?: number;
  stagnantMinProvinces?: number;
  stagnantWindowHours?: number;
  stagnantMode?: "consecutive" | "hours";
  affectedHeroZones: number;
  byZone: Record<PowerZone, number>;
  ranklistCircuit: {
    open: boolean;
    openUntil: string | null;
    remainingMs: number;
    consecutiveTrips: number;
  };
};

type CalibrateZoneFilter = "all" | PowerZone;

const ZONES: { value: PowerZone; label: string }[] = [
  { value: "aqq", label: "安卓 QQ" },
  { value: "awx", label: "安卓 微信" },
  { value: "iqq", label: "iOS QQ" },
  { value: "iwx", label: "iOS 微信" },
];

function zoneLabel(zone: string) {
  return ZONES.find((item) => item.value === zone)?.label || zone;
}

function formatPower(value: number | null | undefined) {
  return value == null ? "—" : value.toLocaleString("zh-CN");
}

export default function HeroPowerAdminPage() {
  const router = useRouter();
  const [ready, setReady] = useState(false);
  const [heroes, setHeroes] = useState<HeroMeta[]>([]);
  const [monitors, setMonitors] = useState<Monitor[]>([]);
  const [intervalHours, setIntervalHours] = useState(1);
  const [heroId, setHeroId] = useState("");
  const [zone, setZone] = useState<PowerZone>("aqq");
  const [selectedMonitorId, setSelectedMonitorId] = useState("");
  const [loading, setLoading] = useState(true);
  const [adding, setAdding] = useState(false);
  const [syncingId, setSyncingId] = useState<string | null>(null);
  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [calZone, setCalZone] = useState<CalibrateZoneFilter>("all");
  const [calStats, setCalStats] = useState<AnomalousStats | null>(null);
  const [calStatsLoading, setCalStatsLoading] = useState(false);
  const [calRunning, setCalRunning] = useState(false);
  const [calProgress, setCalProgress] = useState("");
  const stopCalibrateRef = useRef(false);

  const loadCalStats = useCallback(
    async (targetZone: CalibrateZoneFilter) => {
      setCalStatsLoading(true);
      try {
        const res = await apiFetch(
          `/api/admin/hero-power-calibrate?zone=${encodeURIComponent(targetZone)}`,
        );
        const json = await res.json();
        if (res.status === 401) {
          router.replace("/admin/login");
          return;
        }
        if (json.ok) {
          setCalStats(json.data as AnomalousStats);
        }
      } catch {
        // ignore transient stats error
      } finally {
        setCalStatsLoading(false);
      }
    },
    [router],
  );

  const loadMonitors = useCallback(async () => {
    try {
      const res = await apiFetch("/api/admin/hero-power-monitors");
      const json = await res.json();
      if (res.status === 401) {
        router.replace("/admin/login");
        return;
      }
      if (!json.ok) {
        setError(json.error || "加载监测列表失败");
        return;
      }
      setMonitors(json.data.monitors || []);
      setIntervalHours(json.data.intervalHours || 1);
    } catch {
      setError("网络错误，无法加载监测列表");
    } finally {
      setLoading(false);
    }
  }, [router]);

  useEffect(() => {
    apiFetch("/api/admin/auth")
      .then((res) => res.json())
      .then((json) => {
        if (!json.ok || !json.data.authenticated) {
          router.replace("/admin/login");
          return;
        }
        setReady(true);
      })
      .catch(() => router.replace("/admin/login"));
  }, [router]);

  useEffect(() => {
    if (!ready) return;
    let cancelled = false;
    apiFetch("/api/admin/hero-power-monitors")
      .then(async (res) => {
        const json = await res.json();
        if (cancelled) return;
        if (res.status === 401) {
          router.replace("/admin/login");
          return;
        }
        if (!json.ok) {
          setError(json.error || "加载监测列表失败");
          return;
        }
        setMonitors(json.data.monitors || []);
        setIntervalHours(json.data.intervalHours || 1);
      })
      .catch(() => {
        if (!cancelled) setError("网络错误，无法加载监测列表");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    apiFetch("/api/hero-power/heroes")
      .then(async (res) => {
        const json = await res.json();
        if (cancelled) return;
        if (!json.ok) {
          setError(json.error || "加载英雄列表失败");
          return;
        }
        const list = (json.data.list || []) as HeroMeta[];
        setHeroes(
          list.slice().sort((a, b) => a.name.localeCompare(b.name, "zh-CN")),
        );
      })
      .catch(() => {
        if (!cancelled) setError("网络错误，无法加载英雄列表");
      });
    apiFetch("/api/admin/hero-power-calibrate?zone=all")
      .then(async (res) => {
        const json = await res.json();
        if (!cancelled && json.ok) {
          setCalStats(json.data as AnomalousStats);
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [ready, router]);

  const selectedHero = useMemo(
    () => heroes.find((hero) => hero.ename === heroId) || null,
    [heroes, heroId],
  );
  const selectedMonitor = useMemo(
    () =>
      monitors.find((monitor) => monitor.id === selectedMonitorId) ||
      monitors[0] ||
      null,
    [monitors, selectedMonitorId],
  );

  function showMonitorCurve(monitor: Monitor) {
    setSelectedMonitorId(monitor.id);
    requestAnimationFrame(() => {
      document
        .getElementById("hero-power-monitor-chart")
        ?.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  }

  async function onAdd(event: FormEvent) {
    event.preventDefault();
    if (!heroId) {
      setError("请选择要监测的英雄");
      return;
    }

    setAdding(true);
    setError("");
    setMessage("");
    try {
      const res = await apiFetch("/api/admin/hero-power-monitors", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          heroId,
          heroName: selectedHero?.name,
          heroAvatar: selectedHero?.avatar,
          zone,
        }),
      });
      const json = await res.json();
      if (!json.ok) {
        setError(json.error || "添加失败");
        return;
      }
      if (json.data.sync?.ok) {
        setMessage(`已添加「${selectedHero?.name || heroId}」并完成首次采集`);
      } else {
        setMessage(`已添加「${selectedHero?.name || heroId}」，首次采集失败，可稍后手动重试`);
      }
      setSelectedMonitorId(json.data.monitor.id);
      setHeroId("");
      await loadMonitors();
    } catch {
      setError("网络错误，添加失败");
    } finally {
      setAdding(false);
    }
  }

  async function onSync(monitor: Monitor) {
    setSyncingId(monitor.id);
    setError("");
    setMessage("");
    try {
      const res = await apiFetch(
        `/api/admin/hero-power-monitors/${monitor.id}/sync`,
        { method: "POST" },
      );
      const json = await res.json();
      if (!json.ok) {
        setError(json.error || `采集「${monitor.heroName}」失败`);
        await loadMonitors();
        return;
      }
      setMessage(`已采集「${monitor.heroName}」当前战力门槛`);
      await loadMonitors();
    } catch {
      setError("网络错误，采集失败");
    } finally {
      setSyncingId(null);
    }
  }

  async function onToggle(monitor: Monitor) {
    setTogglingId(monitor.id);
    setError("");
    setMessage("");
    try {
      const res = await apiFetch(`/api/admin/hero-power-monitors/${monitor.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled: !monitor.enabled }),
      });
      const json = await res.json();
      if (!json.ok) {
        setError(json.error || "更新监测状态失败");
        return;
      }
      setMessage(
        `已${json.data.monitor.enabled ? "启用" : "暂停"}「${monitor.heroName}」自动采集`,
      );
      await loadMonitors();
    } catch {
      setError("网络错误，更新状态失败");
    } finally {
      setTogglingId(null);
    }
  }

  async function onDelete(monitor: Monitor) {
    if (
      !confirm(
        `确认删除「${monitor.heroName} · ${zoneLabel(monitor.zone)}」及其全部战力曲线历史？`,
      )
    ) {
      return;
    }

    setDeletingId(monitor.id);
    setError("");
    setMessage("");
    try {
      const res = await apiFetch(`/api/admin/hero-power-monitors/${monitor.id}`, {
        method: "DELETE",
      });
      const json = await res.json();
      if (!json.ok) {
        setError(json.error || "删除失败");
        return;
      }
      setMessage(`已删除「${monitor.heroName}」监测项`);
      await loadMonitors();
    } catch {
      setError("网络错误，删除失败");
    } finally {
      setDeletingId(null);
    }
  }

  async function onCalibrateAll() {
    if (calRunning) return;
    setCalRunning(true);
    stopCalibrateRef.current = false;
    setError("");
    setMessage("");
    setCalProgress("正在开始校验异常省标…");

    let totalOk = 0;
    let totalFailed = 0;
    let stopReason = "";

    try {
      while (!stopCalibrateRef.current) {
        const res = await apiFetch("/api/admin/hero-power-calibrate", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ zone: calZone, limit: 20 }),
        });
        const json = await res.json();
        if (res.status === 401) {
          router.replace("/admin/login");
          return;
        }
        if (!json.ok) {
          setError(json.error || "批量校验失败");
          stopReason = "error";
          break;
        }

        const summary = json.data.summary as {
          attempted: number;
          ok: number;
          failed: number;
          aborted: boolean;
          remainingAnomalous: number;
          skipped?: string;
        };
        const stats = json.data.stats as AnomalousStats;
        setCalStats(stats);

        totalOk += summary.ok;
        totalFailed += summary.failed;
        setCalProgress(
          `已校验 ${totalOk}，失败 ${totalFailed}，剩余 ${summary.remainingAnomalous}`,
        );

        if (summary.skipped === "ranklist_circuit_open") {
          stopReason = "已触发营地国标接口熔断，已自动暂停";
          break;
        }
        if (summary.skipped === "no_accounts") {
          stopReason = "当前无可用营地账号，已暂停";
          break;
        }
        if (summary.skipped === "running") {
          stopReason = "已有校验任务正在执行中，请稍后再试";
          break;
        }
        if (summary.aborted) {
          stopReason = "遇到频控或熔断，已自动暂停";
          break;
        }
        if (summary.remainingAnomalous <= 0 || summary.attempted === 0) {
          break;
        }
      }

      if (stopCalibrateRef.current) {
        setMessage(`已手动停止校验：本轮已校验 ${totalOk}，失败 ${totalFailed}`);
      } else if (stopReason && stopReason !== "error") {
        setMessage(`${stopReason}（本轮已校验 ${totalOk}，失败 ${totalFailed}）`);
      } else if (stopReason !== "error") {
        setMessage(`批量校验完成：已校验 ${totalOk}，失败 ${totalFailed}`);
      }
    } catch {
      setError("网络错误，批量校验中断");
    } finally {
      setCalRunning(false);
    }
  }

  function onStopCalibrate() {
    stopCalibrateRef.current = true;
    setCalProgress((prev) => `${prev}（正在停止…）`);
  }

  if (!ready) {
    return <div className="p-8 text-center text-[var(--muted)]">校验登录…</div>;
  }

  return (
    <div className="fade-in space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold text-[var(--gold-bright)]">
            英雄战力监测
          </h1>
          <p className="mt-1 text-sm text-[var(--muted)]">
            按英雄 + 区服添加监测项，每 {intervalHours} 小时采集一次大国标、小国标、分省省标及市标最低门槛。
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Link className="btn btn-ghost !py-2" href="/hero-power">
            查看战力查询
          </Link>
          <Link className="btn btn-ghost !py-2" href="/admin">
            返回后台
          </Link>
        </div>
      </div>

      <section className="panel space-y-3 p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-lg font-medium text-[var(--gold-bright)]">
                异常省标一键校验
              </h2>
              {calStats?.ranklistCircuit?.open && (
                <span className="rounded-full border border-amber-400/45 bg-amber-500/15 px-2 py-0.5 text-xs text-amber-300">
                  国标接口熔断中
                  {calStats.ranklistCircuit.openUntil
                    ? ` · 至 ${format(new Date(calStats.ranklistCircuit.openUntil), "HH:mm")}`
                    : ""}
                </span>
              )}
            </div>
            <p className="mt-1 text-xs text-[var(--muted)]">
              包含两类待校验目标：① 异常低值省（低于中位数 70% 且低 ≥1800 分，中位数 ≥5000）；② 停滞最低省（当前最低省 12:00–24:00 前后两次无变化 / 00:00–12:00 连续 ≥6 小时战力无变化）。校验结果同周内不闪回旧低值；每次校验消耗 1 次营地 ranklist 请求，熔断时自动暂停。
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <select
              className="input !w-auto min-w-28 !py-1.5 text-xs"
              value={calZone}
              disabled={calRunning}
              onChange={(event) => {
                const next = event.target.value as CalibrateZoneFilter;
                setCalZone(next);
                void loadCalStats(next);
              }}
            >
              <option value="all">全部区服</option>
              {ZONES.map((item) => (
                <option key={item.value} value={item.value}>
                  {item.label}
                </option>
              ))}
            </select>
            <button
              type="button"
              className="btn btn-ghost !px-3 !py-1.5 text-xs"
              onClick={() => void loadCalStats(calZone)}
              disabled={calStatsLoading || calRunning}
            >
              {calStatsLoading ? "统计中…" : "刷新统计"}
            </button>
            {calRunning ? (
              <button
                type="button"
                className="btn btn-danger !px-3 !py-1.5 text-xs"
                onClick={onStopCalibrate}
              >
                停止
              </button>
            ) : (
              <button
                type="button"
                className="btn btn-primary !px-3 !py-1.5 text-xs"
                onClick={() => void onCalibrateAll()}
                disabled={
                  !calStats ||
                  calStats.totalAnomalous === 0 ||
                  Boolean(calStats.ranklistCircuit?.open)
                }
              >
                一键校验全部异常省
              </button>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-[var(--muted)]">
          <span>
            待校验省标：
            <strong className="ml-1 tabular-nums text-[var(--gold-bright)]">
              {calStats?.totalAnomalous ?? 0}
            </strong>
            （
            {calStats?.ratioAnomalous != null && calStats?.stagnantMinProvinces != null
              ? `异常低值 ${calStats.ratioAnomalous} · 停滞最低省 ${calStats.stagnantMinProvinces}${calStats.stagnantMode === "consecutive" ? "，当前规则 前后两次无变化" : calStats.stagnantWindowHours != null ? `，当前停滞窗口 ${calStats.stagnantWindowHours}h` : ""}，`
              : ""}
            涉及 {calStats?.affectedHeroZones ?? 0} 个英雄区服）
          </span>
          {calZone === "all" && calStats && (
            <span className="tabular-nums">
              安卓QQ {calStats.byZone.aqq} · 安卓微信 {calStats.byZone.awx} · iOS QQ{" "}
              {calStats.byZone.iqq} · iOS 微信 {calStats.byZone.iwx}
            </span>
          )}
          {calProgress && <span className="text-[var(--teal)]">{calProgress}</span>}
        </div>
      </section>

      <form
        onSubmit={onAdd}
        className="panel grid gap-3 p-4 sm:grid-cols-[minmax(0,1fr)_14rem_auto]"
      >
        <div>
          <label className="label">英雄</label>
          <select
            className="input"
            value={heroId}
            onChange={(event) => setHeroId(event.target.value)}
            disabled={adding || heroes.length === 0}
          >
            <option value="">{heroes.length ? "选择要监测的英雄" : "英雄列表加载中…"}</option>
            {heroes.map((hero) => (
              <option key={hero.ename} value={hero.ename}>
                {hero.name}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className="label">区服</label>
          <select
            className="input"
            value={zone}
            onChange={(event) => setZone(event.target.value as PowerZone)}
            disabled={adding}
          >
            {ZONES.map((item) => (
              <option key={item.value} value={item.value}>
                {item.label}
              </option>
            ))}
          </select>
        </div>
        <div className="flex items-end">
          <button
            type="submit"
            className="btn btn-primary w-full sm:min-w-32"
            disabled={adding || !heroId}
          >
            {adding ? "添加并采集中…" : "添加监测"}
          </button>
        </div>
      </form>

      {error && <p className="text-sm text-[var(--crimson)]">{error}</p>}
      {message && <p className="text-sm text-[var(--teal)]">{message}</p>}

      {selectedMonitor && (
        <div id="hero-power-monitor-chart" className="scroll-mt-6 space-y-2">
          <div className="flex flex-wrap items-end justify-between gap-2 px-1">
            <div>
              <h2 className="text-lg font-medium text-[var(--gold-bright)]">
                采集曲线
              </h2>
              <p className="mt-0.5 text-sm text-[var(--muted)]">
                当前查看「{selectedMonitor.heroName} · {zoneLabel(selectedMonitor.zone)}」
              </p>
            </div>
            <p className="text-xs text-[var(--muted)]">
              点击下方列表中的「查看曲线」可切换监测项
            </p>
          </div>
          <HeroPowerHistoryChart
            key={`${selectedMonitor.id}-${selectedMonitor.latest?.id || "none"}`}
            heroId={selectedMonitor.heroId}
            zone={selectedMonitor.zone}
          />
        </div>
      )}

      <div className="panel overflow-x-auto">
        {loading ? (
          <div className="p-8 text-center text-[var(--muted)]">加载中…</div>
        ) : monitors.length === 0 ? (
          <div className="p-8 text-center text-[var(--muted)]">
            暂无监测英雄，请在上方添加。
          </div>
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th>英雄</th>
                <th>区服</th>
                <th>状态</th>
                <th>大国标 / 小国标 / 省 / 市最低战力</th>
                <th>最近采集</th>
                <th>下次采集</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {monitors.map((monitor) => {
                const nextSyncAt = monitor.lastAttemptAt
                  ? new Date(
                      new Date(monitor.lastAttemptAt).getTime() +
                        monitor.intervalHours * 60 * 60 * 1000,
                    )
                  : null;
                return (
                  <tr key={monitor.id}>
                    <td>
                      <div className="flex min-w-36 items-center gap-2">
                        {monitor.heroAvatar ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img
                            src={monitor.heroAvatar}
                            alt=""
                            className="h-8 w-8 rounded-full object-cover"
                          />
                        ) : (
                          <span className="flex h-8 w-8 items-center justify-center rounded-full bg-black/25 text-xs text-[var(--muted)]">
                            英雄
                          </span>
                        )}
                        <div className="min-w-0">
                          <div className="truncate font-medium">{monitor.heroName}</div>
                          <div className="truncate text-xs text-[var(--muted)]">
                            ID {monitor.heroId}
                          </div>
                        </div>
                      </div>
                    </td>
                    <td className="text-[var(--muted)]">{zoneLabel(monitor.zone)}</td>
                    <td>
                      <span
                        className={`rounded-full border px-2 py-0.5 text-xs ${
                          monitor.enabled
                            ? "border-[rgba(61,155,143,0.45)] text-[var(--teal)]"
                            : "border-[var(--line)] text-[var(--muted)]"
                        }`}
                      >
                        {monitor.enabled ? "采集中" : "已暂停"}
                      </span>
                    </td>
                    <td>
                      <div>
                        <span className="tabular-nums text-[var(--gold-bright)]">
                          {formatPower(monitor.latest?.grandNationalPower)}
                        </span>
                        <span className="mx-1.5 text-[var(--muted)]">/</span>
                        <span className="tabular-nums">
                          {formatPower(monitor.latest?.nationalPower)}
                        </span>
                        <span className="mx-1.5 text-[var(--muted)]">/</span>
                        <span className="tabular-nums">
                          {formatPower(monitor.latest?.provincePower)}
                        </span>
                        <span className="mx-1.5 text-[var(--muted)]">/</span>
                        <span className="tabular-nums">
                          {formatPower(monitor.latest?.cityPower)}
                        </span>
                      </div>
                      <div
                        className="mt-0.5 text-xs tabular-nums text-[var(--muted)]"
                        title={REQUIRED_PEAK_RULE_NOTE}
                      >
                        需巅峰 {formatRequiredPeakValue(monitor.latest?.grandNationalPower)} /{" "}
                        {formatRequiredPeakValue(monitor.latest?.nationalPower)} /{" "}
                        {formatRequiredPeakValue(monitor.latest?.provincePower)} /{" "}
                        {formatRequiredPeakValue(monitor.latest?.cityPower)}
                      </div>
                    </td>
                    <td className="text-[var(--muted)]">
                      {monitor.lastSyncedAt
                        ? format(new Date(monitor.lastSyncedAt), "MM-dd HH:mm")
                        : "—"}
                      {monitor.lastSyncError && (
                        <div
                          className="max-w-52 truncate text-xs text-[var(--crimson)]"
                          title={monitor.lastSyncError}
                        >
                          采集异常
                        </div>
                      )}
                    </td>
                    <td className="text-[var(--muted)]">
                      {monitor.enabled && nextSyncAt
                        ? format(nextSyncAt, "MM-dd HH:mm")
                        : "—"}
                    </td>
                    <td>
                      <div className="flex flex-wrap gap-1.5">
                        <button
                          type="button"
                          className={`btn !px-3 !py-1 text-xs ${
                            selectedMonitor?.id === monitor.id
                              ? "btn-primary"
                              : "btn-ghost"
                          }`}
                          onClick={() => showMonitorCurve(monitor)}
                        >
                          查看曲线
                        </button>
                        <button
                          type="button"
                          className="btn btn-ghost !px-3 !py-1 text-xs"
                          onClick={() => onSync(monitor)}
                          disabled={syncingId === monitor.id}
                        >
                          {syncingId === monitor.id ? "采集中…" : "立即采集"}
                        </button>
                        <button
                          type="button"
                          className="btn btn-ghost !px-3 !py-1 text-xs"
                          onClick={() => onToggle(monitor)}
                          disabled={togglingId === monitor.id}
                        >
                          {togglingId === monitor.id
                            ? "更新中…"
                            : monitor.enabled
                              ? "暂停"
                              : "启用"}
                        </button>
                        <button
                          type="button"
                          className="btn btn-danger !px-3 !py-1 text-xs"
                          onClick={() => onDelete(monitor)}
                          disabled={deletingId === monitor.id}
                        >
                          {deletingId === monitor.id ? "删除中…" : "删除"}
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      <div className="panel p-4 text-sm text-[var(--muted)]">
        <p>
          自动采集在站点进程启动后生效；若部署环境不保证长期常驻进程，可配置外部 Cron 定时调用
          <code className="mx-1 rounded bg-black/25 px-1.5 py-0.5 text-xs">
            /api/cron/hero-power
          </code>
          采集监测曲线，以及
          <code className="mx-1 rounded bg-black/25 px-1.5 py-0.5 text-xs">
            /api/cron/hero-power-settlement
          </code>
          执行每周 / 每月定榜归档（周定榜保留 4 个月，月定榜保留 1 年）。
        </p>
      </div>
    </div>
  );
}
