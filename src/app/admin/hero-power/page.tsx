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

type SeasonAutoStatus = {
  active: boolean;
  source: "manual" | "env" | "auto" | null;
  seasonStartAt: string | null;
  seasonName: string | null;
  daysSinceReset: number | null;
  inRampUpPeriod: boolean;
  medianRatioVsLastSettlement: number | null;
  comparableHeroes: number;
};

type SeasonApiState = {
  config: {
    seasonStartAt: string | null;
    seasonName: string | null;
    updatedAt: string | null;
    history: Array<{
      seasonStartAt: string;
      seasonName: string | null;
      markedAt: string;
    }>;
  };
  effective: {
    startAt: string | null;
    seasonName: string | null;
    source: "manual" | "env" | null;
  };
  autoByZone: Record<PowerZone, SeasonAutoStatus>;
  confirmPhrases: {
    set: string;
    clear: string;
  };
};

type SeasonModalMode = "set" | "clear" | null;

function toLocalDatetimeInputValue(date = new Date()) {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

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

  const [seasonState, setSeasonState] = useState<SeasonApiState | null>(null);
  const [seasonModalMode, setSeasonModalMode] = useState<SeasonModalMode>(null);
  const [seasonModalStep, setSeasonModalStep] = useState<1 | 2>(1);
  const [seasonNameInput, setSeasonNameInput] = useState("");
  const [seasonStartInput, setSeasonStartInput] = useState("");
  const [seasonPassword, setSeasonPassword] = useState("");
  const [seasonConfirmed, setSeasonConfirmed] = useState(false);
  const [seasonSubmitting, setSeasonSubmitting] = useState(false);
  const [seasonModalError, setSeasonModalError] = useState("");

  const loadSeasonState = useCallback(async () => {
    try {
      const res = await apiFetch("/api/admin/hero-power-season");
      const json = await res.json();
      if (res.status === 401) {
        router.replace("/admin/login");
        return;
      }
      if (json.ok) {
        setSeasonState(json.data as SeasonApiState);
      }
    } catch {
      // ignore transient error
    }
  }, [router]);

  function openSeasonModal(mode: "set" | "clear") {
    setSeasonModalMode(mode);
    setSeasonModalStep(mode === "set" ? 1 : 2);
    setSeasonNameInput("");
    setSeasonStartInput(toLocalDatetimeInputValue(new Date()));
    setSeasonPassword("");
    setSeasonConfirmed(false);
    setSeasonModalError("");
  }

  function closeSeasonModal() {
    if (seasonSubmitting) return;
    setSeasonModalMode(null);
    setSeasonPassword("");
    setSeasonConfirmed(false);
    setSeasonModalError("");
  }

  async function submitSeasonAction(event: FormEvent) {
    event.preventDefault();
    if (!seasonModalMode || !seasonState) return;
    if (!seasonPassword.trim()) {
      setSeasonModalError("请输入管理员密码");
      return;
    }
    if (!seasonConfirmed) {
      setSeasonModalError("请先勾选二次确认选项");
      return;
    }

    setSeasonSubmitting(true);
    setSeasonModalError("");
    setError("");
    setMessage("");
    try {
      if (seasonModalMode === "set") {
        let startAtIso: string | undefined;
        if (seasonStartInput) {
          const parsed = new Date(seasonStartInput);
          if (Number.isNaN(parsed.getTime())) {
            setSeasonModalError("新赛季开始时间格式无效");
            setSeasonSubmitting(false);
            return;
          }
          startAtIso = parsed.toISOString();
        }
        const res = await apiFetch("/api/admin/hero-power-season", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            password: seasonPassword,
            confirmed: true,
            confirmPhrase: seasonState.confirmPhrases.set,
            seasonName: seasonNameInput.trim() || undefined,
            startAt: startAtIso,
          }),
        });
        const json = await res.json();
        if (!json.ok) {
          setSeasonModalError(json.error || "开启新赛季标记失败");
          return;
        }
        setMessage("已标记新赛季断点，预测与本赛季曲线已隔离旧赛季样本（未删除任何历史数据）");
      } else {
        const res = await apiFetch("/api/admin/hero-power-season", {
          method: "DELETE",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            password: seasonPassword,
            confirmed: true,
            confirmPhrase: seasonState.confirmPhrases.clear,
          }),
        });
        const json = await res.json();
        if (!json.ok) {
          setSeasonModalError(json.error || "清除手动标记失败");
          return;
        }
        setMessage("已清除手动赛季断点标记，恢复自动检测模式");
      }
      setSeasonPassword("");
      setSeasonConfirmed(false);
      setSeasonModalMode(null);
      await loadSeasonState();
    } catch {
      setSeasonModalError("网络错误，请稍后重试");
    } finally {
      setSeasonSubmitting(false);
    }
  }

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
    apiFetch("/api/admin/hero-power-season")
      .then(async (res) => {
        const json = await res.json();
        if (!cancelled && json.ok) {
          setSeasonState(json.data as SeasonApiState);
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

      <section className="panel space-y-3 p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-lg font-medium text-[var(--gold-bright)]">
                新赛季断点开关
              </h2>
              {seasonState?.effective.startAt ? (
                <span className="rounded-full border border-amber-400/45 bg-amber-500/15 px-2.5 py-0.5 text-xs text-amber-200">
                  {seasonState.effective.source === "manual" ? "手动标记生效" : "环境变量生效"}
                  {seasonState.effective.seasonName ? ` · ${seasonState.effective.seasonName}` : ""}
                </span>
              ) : (
                <span className="rounded-full border border-[rgba(61,155,143,0.45)] bg-[rgba(61,155,143,0.12)] px-2.5 py-0.5 text-xs text-[var(--teal)]">
                  自动检测运行中
                </span>
              )}
            </div>
            <p className="mt-1 text-xs text-[var(--muted)]">
              新赛季大更新后标记起始时间，用于隔离旧赛季预测样本与「本赛季」曲线；
              <strong className="text-[var(--text)]">不删除任何历史快照或定榜记录</strong>
              ，操作需输入管理员密码并完成二次确认。
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {seasonState?.config.seasonStartAt && (
              <button
                type="button"
                className="btn btn-ghost !px-3 !py-1.5 text-xs"
                onClick={() => openSeasonModal("clear")}
              >
                清除手动标记
              </button>
            )}
            <button
              type="button"
              className="btn btn-danger !px-3 !py-1.5 text-xs"
              onClick={() => openSeasonModal("set")}
              disabled={!seasonState}
            >
              标记新赛季开始
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-[var(--muted)]">
          <span>
            当前断点：
            <strong className="ml-1 tabular-nums text-[var(--text)]">
              {seasonState?.effective.startAt
                ? format(new Date(seasonState.effective.startAt), "yyyy-MM-dd HH:mm")
                : "未手动设置"}
            </strong>
          </span>
          {seasonState && (
            <div className="flex flex-wrap items-center gap-1.5">
              {ZONES.map((z) => {
                const auto = seasonState.autoByZone?.[z.value];
                const triggered = Boolean(auto?.active);
                return (
                  <span
                    key={z.value}
                    className={`rounded-full border px-2 py-0.5 text-[11px] tabular-nums ${
                      triggered
                        ? "border-amber-400/45 bg-amber-500/15 text-amber-200"
                        : "border-[var(--line)] bg-black/20 text-[var(--muted)]"
                    }`}
                    title={
                      auto?.medianRatioVsLastSettlement != null
                        ? `中位比值 ${(auto.medianRatioVsLastSettlement * 100).toFixed(1)}% (${auto.comparableHeroes}英雄)`
                        : "暂无可比定榜"
                    }
                  >
                    {z.label}：{triggered ? "检测到断层" : "正常"}
                  </span>
                );
              })}
            </div>
          )}
        </div>

        {seasonState?.config.history && seasonState.config.history.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 border-t border-white/10 pt-2.5 text-[11px] text-[var(--muted)]">
            <span>历史标记：</span>
            {seasonState.config.history.slice(0, 5).map((item, idx) => (
              <span
                key={`${item.markedAt}-${idx}`}
                className="rounded-full border border-[var(--line)] bg-black/20 px-2 py-0.5 tabular-nums"
              >
                {item.seasonName ? `${item.seasonName} · ` : ""}
                {format(new Date(item.seasonStartAt), "yyyy-MM-dd HH:mm")}
              </span>
            ))}
          </div>
        )}
      </section>

      {seasonModalMode && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
          aria-labelledby="season-modal-title"
        >
          <div className="panel w-full max-w-md space-y-4 p-5 shadow-2xl">
            <div className="flex items-start justify-between gap-2">
              <div>
                <h3
                  id="season-modal-title"
                  className="text-lg font-semibold text-[var(--gold-bright)]"
                >
                  {seasonModalMode === "set" ? "标记新赛季开始" : "清除手动赛季标记"}
                </h3>
                <p className="mt-0.5 text-xs text-[var(--muted)]">
                  {seasonModalMode === "set"
                    ? `第 ${seasonModalStep} / 2 步：${seasonModalStep === 1 ? "填写赛季信息" : "密码与二次确认"}`
                    : "需管理员密码验证并二次确认"}
                </p>
              </div>
              <button
                type="button"
                className="text-sm text-[var(--muted)] hover:text-[var(--text)]"
                onClick={closeSeasonModal}
                disabled={seasonSubmitting}
              >
                ✕
              </button>
            </div>

            {seasonModalMode === "set" && seasonModalStep === 1 ? (
              <div className="space-y-3">
                <div>
                  <label className="label">赛季名称（选填）</label>
                  <input
                    className="input"
                    value={seasonNameInput}
                    onChange={(e) => setSeasonNameInput(e.target.value)}
                    placeholder="例如：S44"
                    maxLength={40}
                  />
                </div>
                <div>
                  <label className="label">新赛季开始时间（本地时间）</label>
                  <input
                    type="datetime-local"
                    className="input"
                    value={seasonStartInput}
                    onChange={(e) => setSeasonStartInput(e.target.value)}
                  />
                </div>
                <p className="text-[11px] leading-relaxed text-[var(--muted)]">
                  开启后，定榜预测与「本赛季」曲线将仅使用该时间之后的样本，避免旧赛季高战力锚点污染新赛季估算。历史数据完整保留。
                </p>
                <div className="flex justify-end gap-2 pt-2">
                  <button
                    type="button"
                    className="btn btn-ghost !py-2 text-sm"
                    onClick={closeSeasonModal}
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    className="btn btn-primary !py-2 text-sm"
                    onClick={() => {
                      setSeasonModalError("");
                      setSeasonModalStep(2);
                    }}
                  >
                    下一步：安全验证
                  </button>
                </div>
              </div>
            ) : (
              <form onSubmit={submitSeasonAction} className="space-y-3.5">
                <div className="rounded-xl border border-amber-400/40 bg-amber-500/10 p-3 text-xs leading-relaxed text-amber-100">
                  {seasonModalMode === "set" ? (
                    <>
                      即将把新赛季统计断点设置为{" "}
                      <strong className="tabular-nums text-amber-200">
                        {seasonStartInput
                          ? seasonStartInput.replace("T", " ")
                          : "当前时间"}
                      </strong>
                      {seasonNameInput.trim() ? `（${seasonNameInput.trim()}）` : ""}
                      。切换后将立即清空预测/潮汐/Alpha 缓存并隔离旧赛季样本（不删除数据库记录）。
                    </>
                  ) : (
                    <>
                      即将清除当前手动赛季断点标记，系统将恢复基于全区中位比值的自动检测模式。历史标记记录仍保留。
                    </>
                  )}
                </div>

                <div>
                  <label className="label">管理员密码</label>
                  <input
                    type="password"
                    className="input"
                    value={seasonPassword}
                    onChange={(e) => setSeasonPassword(e.target.value)}
                    placeholder="请输入管理员密码以确认操作"
                    autoComplete="current-password"
                    autoFocus
                  />
                </div>

                <label className="flex cursor-pointer items-start gap-2.5 rounded-xl border border-[var(--line)] bg-black/20 p-3 text-xs text-[var(--text)]">
                  <input
                    type="checkbox"
                    className="mt-0.5 accent-[var(--gold)]"
                    checked={seasonConfirmed}
                    onChange={(e) => setSeasonConfirmed(e.target.checked)}
                  />
                  <span>
                    {seasonModalMode === "set"
                      ? "我已二次确认：新赛季已开启，立即切换赛季统计断点"
                      : "我已二次确认：清除手动赛季标记并恢复自动检测"}
                  </span>
                </label>

                {seasonModalError && (
                  <p className="text-xs text-[var(--crimson)]">{seasonModalError}</p>
                )}

                <div className="flex justify-end gap-2 pt-1">
                  {seasonModalMode === "set" && (
                    <button
                      type="button"
                      className="btn btn-ghost !py-2 text-sm"
                      onClick={() => {
                        setSeasonModalError("");
                        setSeasonModalStep(1);
                      }}
                      disabled={seasonSubmitting}
                    >
                      上一步
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn btn-ghost !py-2 text-sm"
                    onClick={closeSeasonModal}
                    disabled={seasonSubmitting}
                  >
                    取消
                  </button>
                  <button
                    type="submit"
                    className="btn btn-danger !py-2 text-sm"
                    disabled={seasonSubmitting || !seasonPassword.trim() || !seasonConfirmed}
                  >
                    {seasonSubmitting
                      ? "验证中…"
                      : seasonModalMode === "set"
                        ? "确认开启新赛季"
                        : "确认清除标记"}
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      )}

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
