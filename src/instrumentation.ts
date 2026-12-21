/**
 * Next.js 启动钩子：按配置间隔自动同步到期玩家。
 * @see https://nextjs.org/docs/app/api-reference/file-conventions/instrumentation
 */

export async function register() {
  if (process.env.NEXT_RUNTIME && process.env.NEXT_RUNTIME !== "nodejs") {
    return;
  }
  if (process.env.NODE_ENV === "test") {
    return;
  }

  const g = globalThis as unknown as {
    __wzryAutoSyncStarted?: boolean;
    __wzryHeroPowerMonitorStarted?: boolean;
    __wzryHeroPowerSweepStarted?: boolean;
    __wzryHeroPowerSettlementStarted?: boolean;
  };

  if (process.env.AUTO_SYNC_ENABLED !== "false" && !g.__wzryAutoSyncStarted) {
    g.__wzryAutoSyncStarted = true;
    const { getAutoSyncIntervalSeconds, autoSyncStalePlayers } =
      await import("./lib/player-service");

    const intervalMs = getAutoSyncIntervalSeconds() * 1000;
    let running = false;

    const tick = async () => {
      if (running) return;
      running = true;
      try {
        const results = await autoSyncStalePlayers();
        if (results.length) {
          const ok = results.filter((r) => r.ok).length;
          console.info(`[auto-sync] synced ${ok}/${results.length} players`);
        }
      } catch (err) {
        console.error("[auto-sync] failed", err);
      } finally {
        running = false;
      }
    };

    // 启动稍后跑一轮，再按冷却周期循环
    setTimeout(() => {
      void tick();
      setInterval(() => {
        void tick();
      }, intervalMs);
    }, 15_000);
  }

  if (
    process.env.HERO_POWER_MONITOR_ENABLED !== "false" &&
    !g.__wzryHeroPowerMonitorStarted
  ) {
    g.__wzryHeroPowerMonitorStarted = true;
    const {
      getHeroPowerMonitorCheckSeconds,
      syncDueHeroPowerMonitors,
    } = await import("./lib/hero-power-monitor");

    const checkMs = getHeroPowerMonitorCheckSeconds() * 1000;
    let running = false;

    const tick = async () => {
      if (running) return;
      running = true;
      try {
        const results = await syncDueHeroPowerMonitors();
        if (results.length) {
          const ok = results.filter((result) => result.ok).length;
          console.info(
            `[hero-power-monitor] synced ${ok}/${results.length} monitors`,
          );
        }
      } catch (error) {
        console.error("[hero-power-monitor] failed", error);
      } finally {
        running = false;
      }
    };

    // lastAttemptAt 决定是否到期；轮询只负责及时发现到期项。
    setTimeout(() => {
      void tick();
      setInterval(() => {
        void tick();
      }, checkMs);
    }, 20_000);
  }

  if (
    process.env.HERO_POWER_SWEEP_ENABLED !== "false" &&
    !g.__wzryHeroPowerSweepStarted
  ) {
    g.__wzryHeroPowerSweepStarted = true;
    const {
      getHeroPowerRegionSweepIntervalMinutes,
      getHeroPowerNationalSweepCheckSeconds,
      syncAllHeroPowerRegions,
      syncStaleHeroPowerNationals,
    } = await import("./lib/hero-power-sweep");

    const regionIntervalMs = getHeroPowerRegionSweepIntervalMinutes() * 60_000;
    const nationalCheckMs = getHeroPowerNationalSweepCheckSeconds() * 1000;

    const runRegionSweep = async () => {
      try {
        const res = await syncAllHeroPowerRegions();
        if (res.attempted > 0 || res.pruned > 0 || res.skipped) {
          console.info(
            `[hero-power-sweep:regions] ok=${res.ok}/${res.attempted} failed=${res.failed} aborted=${res.aborted} pruned=${res.pruned}${res.skipped ? ` skipped=${res.skipped}` : ""}`,
          );
        }
      } catch (error) {
        console.error("[hero-power-sweep:regions] failed", error);
      }
    };

    const runNationalSweep = async () => {
      let nextDelayMs = nationalCheckMs;
      try {
        const res = await syncStaleHeroPowerNationals(undefined, "all");
        nextDelayMs =
          res.circuitRemainingMs && res.circuitRemainingMs > 0
            ? Math.max(nationalCheckMs, res.circuitRemainingMs + 5_000)
            : nationalCheckMs;
        if (res.attempted > 0 || res.calibratedProvinces > 0 || res.skipped) {
          console.info(
            `[hero-power-sweep:national] ok=${res.ok}/${res.attempted} (grand=${res.grandNationalOk} nat=${res.nationalOk} grandInt=${res.grandNationalIntervalHours}h${res.calibratedProvinces > 0 ? ` cal=${res.calibratedProvinces}` : ""}) failed=${res.failed} remainingMissing=${res.remainingMissing} aborted=${res.aborted}${res.skipped ? ` skipped=${res.skipped}` : ""} nextIn=${Math.round(nextDelayMs / 1000)}s`,
          );
        }
      } catch (error) {
        console.error("[hero-power-sweep:national] failed", error);
      } finally {
        setTimeout(() => {
          void runNationalSweep();
        }, nextDelayMs);
      }
    };

    // 快通道：启动 30s 后首跑，此后每小时刷新全英雄省/市标缓存与小时快照
    setTimeout(() => {
      void runRegionSweep();
      setInterval(() => {
        void runRegionSweep();
      }, regionIntervalMs);
    }, 30_000);

    // 慢通道：启动 90s 后开始，默认每 5 分钟滚动更新 16 项（小国标 6h，大国标平时 24h / 月末最后 2 天 6h）；触发熔断时自动按退避时长休眠
    setTimeout(() => {
      void runNationalSweep();
    }, 90_000);
  }

  if (
    process.env.HERO_POWER_SWEEP_ENABLED !== "false" &&
    !g.__wzryHeroPowerSettlementStarted
  ) {
    g.__wzryHeroPowerSettlementStarted = true;
    const { captureDueSettlements } = await import("./lib/hero-power-settlement");

    const checkMs = 5 * 60_000;
    let running = false;

    const tickSettlement = async () => {
      if (running) return;
      running = true;
      try {
        const res = await captureDueSettlements();
        if (res.weekly) {
          console.info(
            `[hero-power-settlement:weekly] week=${res.weekly.weekKey} created=${res.weekly.created} updated=${res.weekly.updated} skipped=${res.weekly.skipped} prunedW=${res.weekly.prunedWeeks} prunedM=${res.weekly.prunedMonths}`,
          );
        }
        if (res.monthly) {
          console.info(
            `[hero-power-settlement:monthly] month=${res.monthly.monthKey} created=${res.monthly.created} updated=${res.monthly.updated} skipped=${res.monthly.skipped} prunedW=${res.monthly.prunedWeeks} prunedM=${res.monthly.prunedMonths}`,
          );
        }
      } catch (error) {
        console.error("[hero-power-settlement] failed", error);
      } finally {
        running = false;
      }
    };

    setTimeout(() => {
      void tickSettlement();
      setInterval(() => {
        void tickSettlement();
      }, checkMs);
    }, 45_000);
  }
}
