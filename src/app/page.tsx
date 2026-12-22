"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { apiFetch } from "@/lib/client-fetch";
import { CampQrLogin } from "@/components/camp-qr-login";
import { PlayerAvatar } from "@/components/player-avatar";
import type { UserCampAuthInfo } from "@/lib/camp-user-auth";
import type { CampPlayerSearchCandidate, CampSearchZone } from "@/lib/camp";

type SearchScope = "role" | "camp" | "local";
type SearchZone = "all" | CampSearchZone;

const ZONE_OPTIONS: Array<{ key: SearchZone; label: string }> = [
  { key: "all", label: "全部大区" },
  { key: "aqq", label: "安卓 QQ" },
  { key: "iqq", label: "iOS QQ" },
  { key: "awx", label: "安卓 微信" },
  { key: "iwx", label: "iOS 微信" },
];

type PendingAction =
  | { kind: "lookup"; campId: string }
  | { kind: "search"; query: string; scope: "role" | "camp"; zone: SearchZone }
  | null;

const isCampIdQuery = (s: string) => /^\d{5,15}$/.test(s.trim());

function formatFans(n: number) {
  if (n >= 10000) return `${(n / 10000).toFixed(n >= 100000 ? 0 : 1)}万粉丝`;
  return `${n}粉丝`;
}

export default function HomePage() {
  const router = useRouter();
  const [query, setQuery] = useState("");
  const [lookingUpCampId, setLookingUpCampId] = useState<string | null>(null);
  const [searching, setSearching] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState("");
  const [fallbackNotice, setFallbackNotice] = useState("");
  const [authChecking, setAuthChecking] = useState(true);
  const [campAuth, setCampAuth] = useState<UserCampAuthInfo | null>(null);
  const [showQr, setShowQr] = useState(false);

  const [localSuggestions, setLocalSuggestions] = useState<CampPlayerSearchCandidate[]>([]);
  const [hasSearched, setHasSearched] = useState(false);
  const [submittedQuery, setSubmittedQuery] = useState("");
  const [activeScope, setActiveScope] = useState<SearchScope>("role");
  const [zone, setZone] = useState<SearchZone>("all");
  const [results, setResults] = useState<CampPlayerSearchCandidate[]>([]);
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);
  const [total, setTotal] = useState(0);

  const pendingActionRef = useRef<PendingAction>(null);
  const localSeqRef = useRef(0);
  const searchSeqRef = useRef(0);

  useEffect(() => {
    let cancelled = false;
    apiFetch("/api/camp-auth")
      .then((res) => res.json())
      .then((json) => {
        if (cancelled) return;
        if (json.ok) {
          setCampAuth(json.data as UserCampAuthInfo);
        }
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setAuthChecking(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // 输入昵称时即时防抖联想站内已入库玩家（无需登录）
  useEffect(() => {
    const q = query.trim();
    if (!q || isCampIdQuery(q)) {
      localSeqRef.current += 1;
      return;
    }
    const seq = ++localSeqRef.current;
    const timer = window.setTimeout(async () => {
      try {
        const res = await apiFetch(
          `/api/search?q=${encodeURIComponent(q)}&scope=local&zone=${zone}`,
        );
        const json = await res.json();
        if (seq !== localSeqRef.current) return;
        if (json.ok && Array.isArray(json.data?.items)) {
          setLocalSuggestions(json.data.items as CampPlayerSearchCandidate[]);
        } else {
          setLocalSuggestions([]);
        }
      } catch {
        if (seq === localSeqRef.current) setLocalSuggestions([]);
      }
    }, 250);
    return () => {
      window.clearTimeout(timer);
    };
  }, [query, zone]);

  async function executeLookup(id: string) {
    setLookingUpCampId(id);
    setError("");
    try {
      const res = await apiFetch("/api/lookup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ campId: id }),
      });
      const json = await res.json();
      if (!json.ok) {
        if (res.status === 401 || json.code === "camp_auth_required") {
          pendingActionRef.current = { kind: "lookup", campId: id };
          setCampAuth({ loggedIn: false, expired: Boolean(json.expired) });
          setShowQr(true);
          setError(
            json.error || "当前账号过多，查询次数不足，请先扫码登录王者营地账号",
          );
          return;
        }
        setError(json.error || "查询失败");
        return;
      }
      const resolved = json.data.player.gameNickname as string;
      router.push(`/p/${encodeURIComponent(resolved)}`);
    } catch {
      setError("网络错误");
    } finally {
      setLookingUpCampId(null);
    }
  }

  async function fetchSearchPage(
    q: string,
    scope: SearchScope,
    targetPage: number,
    targetZone: SearchZone,
  ) {
    const res = await apiFetch(
      `/api/search?q=${encodeURIComponent(q)}&scope=${scope}&zone=${targetZone}&page=${targetPage}`,
    );
    const json = await res.json();
    return { res, json };
  }

  async function executeSearch(
    qRaw: string,
    scope: SearchScope,
    targetPage = 1,
    opts?: { autoFallback?: boolean; zone?: SearchZone },
  ) {
    const q = qRaw.trim();
    if (!q) return;
    const effectiveZone = opts?.zone ?? zone;
    const seq = ++searchSeqRef.current;
    const isAppend = targetPage > 1;
    if (isAppend) {
      setLoadingMore(true);
    } else {
      setSearching(true);
      setFallbackNotice("");
    }
    setError("");
    setSubmittedQuery(q);
    setHasSearched(true);
    setActiveScope(scope);

    try {
      const { res, json } = await fetchSearchPage(q, scope, targetPage, effectiveZone);
      if (seq !== searchSeqRef.current) return;

      if (!json.ok) {
        if (
          scope !== "local" &&
          (res.status === 401 || json.code === "camp_auth_required")
        ) {
          pendingActionRef.current = {
            kind: "search",
            query: q,
            scope,
            zone: effectiveZone,
          };
          setCampAuth({ loggedIn: false, expired: Boolean(json.expired) });
          setShowQr(true);
          setResults([]);
          setHasMore(false);
          setError(
            json.error ||
              "已入库玩家可直接点选进入；搜索全网未入库玩家请先扫码登录王者营地账号",
          );
          return;
        }
        if (!isAppend) {
          setResults([]);
          setHasMore(false);
          setTotal(0);
        }
        setError(json.error || "搜索失败");
        return;
      }

      let finalItems = (json.data?.items || []) as CampPlayerSearchCandidate[];
      let finalScope: SearchScope = scope;
      let finalPage = Number(json.data?.page || targetPage);
      let finalHasMore = Boolean(json.data?.hasMore);
      let finalTotal = Number(json.data?.total || finalItems.length);

      // 游戏角色名无命中时，自动回退尝试营地昵称一次
      if (
        opts?.autoFallback &&
        scope === "role" &&
        targetPage === 1 &&
        finalItems.length === 0
      ) {
        const fb = await fetchSearchPage(q, "camp", 1, effectiveZone);
        if (seq !== searchSeqRef.current) return;
        if (fb.json.ok && Array.isArray(fb.json.data?.items) && fb.json.data.items.length > 0) {
          finalItems = fb.json.data.items as CampPlayerSearchCandidate[];
          finalScope = "camp";
          finalPage = Number(fb.json.data?.page || 1);
          finalHasMore = Boolean(fb.json.data?.hasMore);
          finalTotal = Number(fb.json.data?.total || finalItems.length);
          setActiveScope("camp");
          setFallbackNotice("游戏角色名暂无匹配，已自动切换至营地昵称结果");
        }
      }

      if (scope === "local") {
        setLocalSuggestions(finalItems);
      }

      if (isAppend) {
        setResults((prev) => {
          const seen = new Set(prev.map((item) => item.campId));
          const merged = [...prev];
          for (const item of finalItems) {
            if (!seen.has(item.campId)) {
              seen.add(item.campId);
              merged.push(item);
            }
          }
          return merged;
        });
      } else {
        setResults(finalItems);
      }
      setPage(finalPage);
      setHasMore(finalHasMore);
      setTotal(finalTotal);
      setActiveScope(finalScope);
    } catch {
      if (seq === searchSeqRef.current) {
        setError("网络错误");
      }
    } finally {
      if (seq === searchSeqRef.current) {
        setSearching(false);
        setLoadingMore(false);
      }
    }
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    const q = query.trim();
    if (!q) {
      setError("请输入王者名称或营地 ID");
      return;
    }

    if (isCampIdQuery(q)) {
      if (!campAuth?.loggedIn) {
        pendingActionRef.current = { kind: "lookup", campId: q };
        setShowQr(true);
        setError("请先扫码登录王者营地账号后再查询战绩");
        return;
      }
      await executeLookup(q);
      return;
    }

    const targetScope: "role" | "camp" =
      activeScope === "camp" ? "camp" : "role";
    if (!campAuth?.loggedIn) {
      pendingActionRef.current = {
        kind: "search",
        query: q,
        scope: targetScope,
        zone,
      };
      setShowQr(true);
      setError(
        "已入库玩家可直接点选进入；搜索全网未入库玩家请先扫码登录王者营地账号",
      );
      return;
    }

    await executeSearch(q, targetScope, 1, { autoFallback: true, zone });
  }

  function handleSelectZone(nextZone: SearchZone) {
    if (nextZone === zone) return;
    setZone(nextZone);
    if (!hasSearched) return;
    const q = (submittedQuery || query).trim();
    if (!q || isCampIdQuery(q)) return;
    if (activeScope === "local") {
      void executeSearch(q, "local", 1, { zone: nextZone, autoFallback: false });
      return;
    }
    if (!campAuth?.loggedIn) {
      pendingActionRef.current = {
        kind: "search",
        query: q,
        scope: activeScope,
        zone: nextZone,
      };
      return;
    }
    void executeSearch(q, activeScope, 1, { zone: nextZone, autoFallback: false });
  }

  function handleSelectCandidate(item: CampPlayerSearchCandidate) {
    if (lookingUpCampId !== null) return;
    if (item.matchedBy === "local" && !campAuth?.loggedIn) {
      const name = item.localNickname || item.roleName || item.campNickname;
      router.push(`/p/${encodeURIComponent(name)}`);
      return;
    }
    void executeLookup(item.campId);
  }

  function handleSwitchScope(nextScope: SearchScope) {
    if (nextScope === activeScope) return;
    const q = (submittedQuery || query).trim();
    if (nextScope === "local") {
      setFallbackNotice("");
      setActiveScope("local");
      setResults(localSuggestions);
      setHasMore(false);
      setPage(1);
      setTotal(localSuggestions.length);
      if (q && !isCampIdQuery(q)) {
        void executeSearch(q, "local", 1, { autoFallback: false });
      }
      return;
    }
    if (!q || isCampIdQuery(q)) {
      setActiveScope(nextScope);
      return;
    }
    if (!campAuth?.loggedIn) {
      pendingActionRef.current = {
        kind: "search",
        query: q,
        scope: nextScope,
        zone,
      };
      setActiveScope(nextScope);
      setResults([]);
      setHasMore(false);
      setShowQr(true);
      setError(
        "已入库玩家可直接点选进入；搜索全网未入库玩家请先扫码登录王者营地账号",
      );
      return;
    }
    void executeSearch(q, nextScope, 1, { autoFallback: false });
  }

  async function switchAccount() {
    try {
      await apiFetch("/api/camp-auth", { method: "DELETE" });
    } catch {
      // ignore
    }
    setCampAuth({ loggedIn: false, expired: false });
    setShowQr(true);
    setError("");
  }

  const trimmedQuery = query.trim();
  const numericMode = isCampIdQuery(trimmedQuery);
  const busy = lookingUpCampId !== null;
  const showLocalChips =
    !numericMode && trimmedQuery.length >= 1 && localSuggestions.length > 0;

  return (
    <div className="space-y-12">
      <section className="fade-in relative overflow-hidden rounded-3xl border border-[var(--line)] px-6 py-14 sm:px-12">
        <div
          className="pointer-events-none absolute inset-0 opacity-40"
          style={{
            background:
              "radial-gradient(ellipse at 70% 30%, rgba(212,175,106,0.25), transparent 55%), radial-gradient(ellipse at 20% 80%, rgba(61,155,143,0.18), transparent 50%)",
          }}
        />
        <div className="relative mx-auto max-w-2xl text-center">
          <p
            className="text-4xl font-normal tracking-wide text-[var(--gold-bright)] sm:text-5xl"
            style={{ fontFamily: "var(--font-title), serif" }}
          >
            王者战绩看板
          </p>
          <p className="mt-4 text-[var(--muted)]">
            输入游戏昵称、营地昵称或营地 ID，查看段位、英雄与近期对局
          </p>

          <form onSubmit={onSubmit} className="mt-8 space-y-3 text-left">
            <label className="label">王者名称 / 营地 ID</label>
            <div className="flex flex-col gap-3 sm:flex-row">
              <input
                className="input flex-1"
                value={query}
                onChange={(e) => {
                  const next = e.target.value.slice(0, 40);
                  setQuery(next);
                  const nextTrimmed = next.trim();
                  if (!nextTrimmed || isCampIdQuery(nextTrimmed)) {
                    localSeqRef.current += 1;
                    setLocalSuggestions([]);
                  }
                  if (error) setError("");
                }}
                placeholder="输入游戏角色名、营地昵称或 5–15 位营地 ID"
                maxLength={40}
                autoFocus
              />
              <button
                className="btn btn-primary sm:min-w-28"
                disabled={searching || busy}
              >
                {numericMode
                  ? busy
                    ? "跳转中…"
                    : "查询战绩"
                  : searching
                    ? "搜索中…"
                    : "搜索玩家"}
              </button>
            </div>
            <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
              <span className="mr-1 text-[11px] text-[var(--muted)]">大区筛选</span>
              {ZONE_OPTIONS.map((opt) => {
                const active = zone === opt.key;
                return (
                  <button
                    key={opt.key}
                    type="button"
                    onClick={() => handleSelectZone(opt.key)}
                    className={`rounded-full px-2.5 py-1 text-xs font-medium transition ${
                      active
                        ? "bg-[var(--gold)] text-[#1a1408]"
                        : "border border-[var(--line)] bg-black/20 text-[var(--muted)] hover:border-[var(--gold)] hover:text-[var(--text)]"
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
            {error && <p className="text-sm text-[var(--crimson)]">{error}</p>}

            {showLocalChips && (
              <div className="rounded-2xl border border-[var(--line)] bg-black/25 px-3.5 py-2.5">
                <p className="mb-2 text-[11px] text-[var(--muted)]">
                  站内已入库（点击直达，无需扫码）
                </p>
                <div className="flex flex-wrap gap-2">
                  {localSuggestions.slice(0, 6).map((item) => {
                    const name =
                      item.localNickname || item.roleName || item.campNickname;
                    return (
                      <Link
                        key={`local-${item.campId}`}
                        href={`/p/${encodeURIComponent(name)}`}
                        className="inline-flex items-center gap-1.5 rounded-full border border-[rgba(61,155,143,0.4)] bg-[rgba(61,155,143,0.12)] px-2.5 py-1 text-xs text-[var(--text)] transition hover:border-[var(--teal)] hover:bg-[rgba(61,155,143,0.22)]"
                      >
                        <PlayerAvatar
                          src={item.roleIcon || item.campAvatar}
                          name={name}
                          size={18}
                        />
                        <span className="max-w-32 truncate">{name}</span>
                        {item.rankName && (
                          <span className="text-[10px] text-[var(--muted)]">
                            {item.rankName}
                          </span>
                        )}
                      </Link>
                    );
                  })}
                </div>
              </div>
            )}

            <p className="text-xs text-[var(--muted)]">
              支持按游戏角色名、营地昵称模糊搜索全网玩家，也支持直接输入 5–15 位纯数字营地 ID（王者营地 App → 个人主页）。登录未失效期间下次访问无需再次扫码。
            </p>

            {authChecking ? (
              <p className="text-xs text-[var(--muted)]">正在检查营地登录状态…</p>
            ) : campAuth?.loggedIn ? (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--line)] bg-black/25 px-3 py-2 text-xs">
                <span className="text-[var(--text)]">
                  已登录营地账号：
                  <strong className="text-[var(--gold-bright)]">
                    {campAuth.nickname || campAuth.userId || "已授权"}
                  </strong>
                  <span className="ml-2 text-[var(--muted)]">
                    （登录未失效期间下次无需重复扫码）
                  </span>
                </span>
                <button
                  type="button"
                  className="text-[var(--gold)] hover:underline"
                  onClick={() => void switchAccount()}
                >
                  切换账号
                </button>
              </div>
            ) : (
              <CampQrLogin
                autoStart={showQr}
                expired={campAuth?.expired}
                onSuccess={(auth) => {
                  setCampAuth(auth);
                  setShowQr(false);
                  setError("");
                  const pending = pendingActionRef.current;
                  pendingActionRef.current = null;
                  if (pending?.kind === "lookup") {
                    void executeLookup(pending.campId);
                  } else if (pending?.kind === "search") {
                    void executeSearch(pending.query, pending.scope, 1, {
                      autoFallback: true,
                      zone: pending.zone,
                    });
                  }
                }}
              />
            )}
          </form>

          {hasSearched && (
            <div className="mt-8 rounded-2xl border border-[var(--line)] bg-[rgba(11,18,32,0.55)] p-4 text-left">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--line)] pb-3">
                <div className="flex flex-wrap items-center gap-2">
                  {(
                    [
                      { key: "role", label: "游戏角色名" },
                      { key: "camp", label: "营地昵称" },
                      {
                        key: "local",
                        label:
                          localSuggestions.length > 0
                            ? `站内已入库 (${localSuggestions.length})`
                            : "站内已入库",
                      },
                    ] as Array<{ key: SearchScope; label: string }>
                  ).map((tab) => {
                    const active = activeScope === tab.key;
                    return (
                      <button
                        key={tab.key}
                        type="button"
                        onClick={() => handleSwitchScope(tab.key)}
                        className={`rounded-full px-3 py-1 text-xs font-medium transition ${
                          active
                            ? "bg-[var(--gold)] text-[#1a1408]"
                            : "border border-[var(--line)] text-[var(--muted)] hover:border-[var(--gold)] hover:text-[var(--text)]"
                        }`}
                      >
                        {tab.label}
                      </button>
                    );
                  })}
                </div>
                {submittedQuery && (
                  <span className="text-xs text-[var(--muted)]">
                    关键词「{submittedQuery}」
                    {total > 0 ? ` · 约 ${total} 条` : ""}
                  </span>
                )}
              </div>

              {fallbackNotice && (
                <p className="mt-3 rounded-xl border border-[rgba(212,175,106,0.28)] bg-[rgba(212,175,106,0.08)] px-3 py-2 text-xs text-[var(--gold-bright)]">
                  {fallbackNotice}
                </p>
              )}

              {activeScope === "local" && zone !== "all" && (
                <p className="mt-2.5 text-[11px] text-[var(--muted)]">
                  站内已入库仅区分 QQ / 微信大区，当前筛选会显示同平台（{zone === "aqq" || zone === "iqq" ? "QQ" : "微信"}）玩家。
                </p>
              )}

              {searching ? (
                <p className="py-8 text-center text-sm text-[var(--muted)]">
                  正在搜索匹配玩家…
                </p>
              ) : results.length === 0 ? (
                <div className="space-y-2 py-8 text-center text-sm text-[var(--muted)]">
                  <p>
                    {zone !== "all" ? `「${ZONE_OPTIONS.find((o) => o.key === zone)?.label}」` : ""}
                    未找到匹配的{activeScope === "role" ? "游戏角色" : activeScope === "camp" ? "营地用户" : "站内玩家"}
                  </p>
                  <p className="text-xs">
                    {zone !== "all"
                      ? "可切换「全部大区」或其他大区试试，也可切换搜索维度或直接输入 5–15 位营地 ID。"
                      : activeScope === "role"
                        ? "部分玩家隐藏了游戏角色信息，可切换「营地昵称」试试，或直接输入 5–15 位营地 ID。"
                        : activeScope === "camp"
                          ? "可切换「游戏角色名」试试，或直接输入 5–15 位营地 ID。"
                          : "可切换「游戏角色名」或「营地昵称」搜索全网玩家。"}
                  </p>
                </div>
              ) : (
                <ul className="mt-3 space-y-2.5">
                  {results.map((item) => {
                    const primary = item.roleName || item.campNickname;
                    const showCampName =
                      Boolean(item.roleName) &&
                      Boolean(item.campNickname) &&
                      item.campNickname !== item.roleName;
                    const areaText = [item.areaName, item.serverName]
                      .filter(Boolean)
                      .join(" · ");
                    const isRowLoading = lookingUpCampId === item.campId;

                    return (
                      <li key={`${item.matchedBy}-${item.campId}`}>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => handleSelectCandidate(item)}
                          className="flex w-full items-center gap-3 rounded-xl border border-[var(--line)] bg-[rgba(24,35,56,0.65)] px-3.5 py-3 text-left transition hover:border-[var(--gold)] hover:bg-[rgba(24,35,56,0.92)] disabled:opacity-60"
                        >
                          <PlayerAvatar
                            src={item.roleIcon || item.campAvatar}
                            name={primary}
                            size={42}
                          />
                          <div className="min-w-0 flex-1 space-y-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="truncate text-sm font-semibold text-[var(--text)]">
                                {primary}
                              </span>
                              {item.inDatabase && (
                                <span className="rounded-full bg-[rgba(61,155,143,0.18)] px-2 py-0.5 text-[10px] font-medium text-[var(--teal)]">
                                  已入库
                                </span>
                              )}
                              {item.confirmDesc && (
                                <span className="max-w-52 truncate rounded-full bg-[rgba(212,175,106,0.16)] px-2 py-0.5 text-[10px] font-medium text-[var(--gold-bright)]">
                                  {item.confirmDesc}
                                </span>
                              )}
                            </div>
                            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-xs text-[var(--muted)]">
                              {showCampName && (
                                <span className="truncate">
                                  营地：{item.campNickname}
                                </span>
                              )}
                              {item.roleHidden && !item.roleName && (
                                <span>未授权游戏角色</span>
                              )}
                              {areaText && <span>{areaText}</span>}
                              {item.rankName && (
                                <span className="text-[var(--text)]">
                                  {item.rankName}
                                </span>
                              )}
                              {item.ipProperty && (
                                <span>IP {item.ipProperty}</span>
                              )}
                              {item.fansNum != null && (
                                <span>{formatFans(item.fansNum)}</span>
                              )}
                              <span className="font-mono text-[11px] opacity-80">
                                ID {item.campId}
                              </span>
                            </div>
                          </div>
                          <span className="btn btn-ghost shrink-0 px-3 py-1.5 text-xs">
                            {isRowLoading ? "跳转中…" : "查看战绩"}
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}

              {hasMore && activeScope !== "local" && page < 10 && !searching && (
                <div className="mt-4 text-center">
                  <button
                    type="button"
                    disabled={loadingMore}
                    className="btn btn-ghost text-xs"
                    onClick={() =>
                      void executeSearch(submittedQuery, activeScope, page + 1, {
                        autoFallback: false,
                      })
                    }
                  >
                    {loadingMore ? "加载中…" : "加载更多"}
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      </section>

      <section className="fade-in flex flex-wrap items-center justify-center gap-6 text-center">
        <Link href="/hero-power" className="btn btn-primary text-sm">
          英雄战力查询
        </Link>
        <Link href="/leaderboard" className="text-sm text-[var(--gold)] hover:underline">
          查看站内排行榜 →
        </Link>
      </section>
    </div>
  );
}
