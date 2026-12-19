"use client";

import { useEffect, useState } from "react";
import { format } from "date-fns";
import type { HeroMeta, PowerZone } from "@/lib/hero-power-api";
import { apiFetch } from "@/lib/client-fetch";

type RankingLevel = "national" | "province" | "city";
type RankingSort = "desc" | "asc";

type RankingRow = {
  rank: number;
  hero: HeroMeta;
  power: number;
  regionLabel: string;
  nationalPower: number | null;
  minProvincePower: number | null;
  minProvinceName: string | null;
  minCityPower: number | null;
  minCityName: string | null;
  updatedAt: string | null;
};

type RankingResponse = {
  zone: PowerZone;
  level: RankingLevel;
  province: string;
  city: string;
  sort: RankingSort;
  totalHeroes: number;
  coveredRegions: number;
  coveredNational: number;
  latestRegionsAt: string | null;
  latestNationalAt: string | null;
  provinces: string[];
  cities: string[];
  rows: RankingRow[];
};

const ZONES: { value: PowerZone; label: string }[] = [
  { value: "aqq", label: "安卓 QQ" },
  { value: "awx", label: "安卓 微信" },
  { value: "iqq", label: "iOS QQ" },
  { value: "iwx", label: "iOS 微信" },
];

const LEVEL_OPTIONS: { value: RankingLevel; label: string }[] = [
  { value: "national", label: "小国标" },
  { value: "province", label: "省标" },
  { value: "city", label: "市标" },
];

function formatPower(value: number | null | undefined) {
  return value == null ? "—" : value.toLocaleString("zh-CN");
}

function formatTime(iso: string | null | undefined) {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return format(d, "MM-dd HH:mm");
}

export function HeroPowerRanking({
  zone,
  onZoneChange,
  onSelectHero,
}: {
  zone: PowerZone;
  onZoneChange: (zone: PowerZone) => void;
  onSelectHero: (hero: { ename: string; name: string }, zone: PowerZone) => void;
}) {
  const [level, setLevel] = useState<RankingLevel>("province");
  const [sort, setSort] = useState<RankingSort>("desc");
  const [province, setProvince] = useState("");
  const [city, setCity] = useState("");
  const [search, setSearch] = useState("");
  const [debouncedQ, setDebouncedQ] = useState("");
  const [data, setData] = useState<RankingResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedQ(search.trim()), 200);
    return () => clearTimeout(timer);
  }, [search]);

  useEffect(() => {
    let cancelled = false;
    const params = new URLSearchParams({ zone, level, sort });
    if (level !== "national" && province) params.set("province", province);
    if (level === "city" && province && city) params.set("city", city);
    if (debouncedQ) params.set("q", debouncedQ);

    apiFetch(`/api/hero-power/ranking?${params}`)
      .then(async (res) => {
        const json = await res.json();
        if (cancelled) return;
        if (!json.ok) {
          setError(json.error || "加载全英雄战力榜失败");
          setData(null);
          return;
        }
        setError("");
        setData(json.data as RankingResponse);
      })
      .catch(() => {
        if (!cancelled) setError("网络错误，无法加载战力榜");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [zone, level, province, city, sort, debouncedQ]);

  const activeLevelLabel =
    LEVEL_OPTIONS.find((item) => item.value === level)?.label || "省标";
  const provinces = data?.provinces || [];
  const cities = data?.cities || [];
  const rows = data?.rows || [];

  function changeZone(next: PowerZone) {
    setLoading(true);
    onZoneChange(next);
  }

  function changeLevel(next: RankingLevel) {
    if (next === level) return;
    setLoading(true);
    setLevel(next);
    if (next === "national") {
      setProvince("");
      setCity("");
    } else if (next === "province") {
      setCity("");
    }
  }

  function changeProvince(next: string) {
    setLoading(true);
    setProvince(next);
    setCity("");
  }

  function changeCity(next: string) {
    setLoading(true);
    setCity(next);
  }

  function changeSort(next: RankingSort) {
    if (next === sort) return;
    setLoading(true);
    setSort(next);
  }

  return (
    <section className="fade-in space-y-4">
      <div className="panel space-y-4 p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap gap-2">
            {LEVEL_OPTIONS.map((item) => (
              <button
                key={item.value}
                type="button"
                onClick={() => changeLevel(item.value)}
                className={`rounded-full px-4 py-1.5 text-sm transition ${
                  level === item.value
                    ? "bg-[var(--gold)] text-[#1a1408]"
                    : "border border-[var(--line)] text-[var(--muted)] hover:text-[var(--text)]"
                }`}
              >
                {item.label}
              </button>
            ))}
          </div>

          <div className="flex rounded-full border border-[var(--line)] p-1 text-xs">
            <button
              type="button"
              onClick={() => changeSort("desc")}
              className={`rounded-full px-3 py-1 transition ${
                sort === "desc"
                  ? "bg-[var(--gold)] text-[#1a1408]"
                  : "text-[var(--muted)] hover:text-[var(--text)]"
              }`}
            >
              最卷（高 → 低）
            </button>
            <button
              type="button"
              onClick={() => changeSort("asc")}
              className={`rounded-full px-3 py-1 transition ${
                sort === "asc"
                  ? "bg-[var(--teal)] text-[#071512]"
                  : "text-[var(--muted)] hover:text-[var(--text)]"
              }`}
            >
              好拿标（低 → 高）
            </button>
          </div>
        </div>

        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div>
            <label className="label">区服</label>
            <select
              className="input"
              value={zone}
              onChange={(e) => changeZone(e.target.value as PowerZone)}
            >
              {ZONES.map((z) => (
                <option key={z.value} value={z.value}>
                  {z.label}
                </option>
              ))}
            </select>
          </div>

          {level !== "national" && (
            <div>
              <label className="label">省份</label>
              <select
                className="input"
                value={province}
                onChange={(e) => changeProvince(e.target.value)}
              >
                <option value="">全国最低</option>
                {provinces.map((p) => (
                  <option key={p} value={p}>
                    {p}
                  </option>
                ))}
              </select>
            </div>
          )}

          {level === "city" && (
            <div>
              <label className="label">城市</label>
              <select
                className="input"
                value={city}
                onChange={(e) => changeCity(e.target.value)}
                disabled={!province || cities.length === 0}
              >
                <option value="">{province ? "全省最低" : "先选择省份"}</option>
                {cities.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>
          )}

          <div className={level === "national" ? "sm:col-span-1 lg:col-span-3" : level === "province" ? "lg:col-span-2" : ""}>
            <label className="label">搜索英雄</label>
            <input
              className="input"
              value={search}
              onChange={(e) => {
                setLoading(true);
                setSearch(e.target.value);
              }}
              placeholder="名称 / 拼音 / 首字母，如：赵云、zy"
              autoComplete="off"
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--line)]/60 pt-3 text-xs text-[var(--muted)]">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
            <span>
              省/市标已覆盖{" "}
              <strong className="tabular-nums text-[var(--text)]">
                {data?.coveredRegions ?? 0}/{data?.totalHeroes ?? 0}
              </strong>
              （最近更新 {formatTime(data?.latestRegionsAt)}）
            </span>
            <span>
              小国标已覆盖{" "}
              <strong className="tabular-nums text-[var(--text)]">
                {data?.coveredNational ?? 0}/{data?.totalHeroes ?? 0}
              </strong>
              （最近更新 {formatTime(data?.latestNationalAt)}）
            </span>
          </div>
          {level === "national" &&
            data &&
            data.coveredNational < data.totalHeroes && (
              <span className="text-[var(--gold)]">
                小国标后台低速滚动补齐中（约 24 小时完成一轮），点击单英雄也可立即查询
              </span>
            )}
        </div>
      </div>

      {error && <p className="text-sm text-[var(--crimson)]">{error}</p>}

      <div className="panel overflow-hidden">
        {loading && !data ? (
          <div className="py-12 text-center text-sm text-[var(--muted)]">加载排行榜中…</div>
        ) : rows.length === 0 ? (
          <div className="py-12 text-center text-sm text-[var(--muted)]">
            {debouncedQ
              ? "未找到匹配的英雄战力数据"
              : level === "national"
                ? "暂无已缓存的小国标数据，等待后台慢通道同步或在「单英雄查询」中直接查询"
                : "暂无战力缓存数据，后台采集完成后将自动显示"}
          </div>
        ) : (
          <>
            <div className="space-y-2.5 p-3 sm:hidden">
              {rows.map((row) => (
                <button
                  key={`m-${row.hero.ename}`}
                  type="button"
                  onClick={() =>
                    onSelectHero({ ename: row.hero.ename, name: row.hero.name }, zone)
                  }
                  className="flex w-full items-center gap-3 rounded-2xl border border-[var(--line)] bg-black/15 p-3 text-left transition hover:border-[var(--gold)]"
                >
                  <span
                    className={`w-7 shrink-0 text-center text-sm font-semibold tabular-nums ${
                      row.rank <= 3 ? "text-[var(--gold-bright)]" : "text-[var(--muted)]"
                    }`}
                  >
                    #{row.rank}
                  </span>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={row.hero.avatar}
                    alt={row.hero.name}
                    className="h-10 w-10 shrink-0 rounded-xl object-cover ring-1 ring-[var(--line)]"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-medium text-[var(--text)]">
                      {row.hero.name}
                    </div>
                    <div className="truncate text-xs text-[var(--muted)]">
                      {row.regionLabel}
                    </div>
                  </div>
                  <div className="shrink-0 text-right">
                    <div className="text-base font-semibold tabular-nums text-[var(--gold-bright)]">
                      {formatPower(row.power)}
                    </div>
                    <div className="text-[11px] text-[var(--muted)]">{activeLevelLabel}</div>
                  </div>
                </button>
              ))}
            </div>

            <table className="w-full text-left text-sm max-sm:hidden">
              <thead>
                <tr className="border-b border-[var(--line)] text-[var(--muted)]">
                  <th className="w-16 px-4 py-3 font-medium">排名</th>
                  <th className="px-4 py-3 font-medium">英雄</th>
                  <th className="px-4 py-3 font-medium">{activeLevelLabel}战力</th>
                  <th className="px-4 py-3 font-medium">对应战区</th>
                  <th className="px-4 py-3 font-medium">小国标</th>
                  <th className="px-4 py-3 font-medium">最低省标</th>
                  <th className="px-4 py-3 font-medium">最低市标</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr
                    key={row.hero.ename}
                    onClick={() =>
                      onSelectHero({ ename: row.hero.ename, name: row.hero.name }, zone)
                    }
                    className="cursor-pointer border-b border-[var(--line)]/60 transition last:border-0 hover:bg-white/[0.03]"
                  >
                    <td
                      className={`px-4 py-2.5 tabular-nums ${
                        row.rank <= 3
                          ? "font-semibold text-[var(--gold-bright)]"
                          : "text-[var(--muted)]"
                      }`}
                    >
                      #{row.rank}
                    </td>
                    <td className="px-4 py-2.5">
                      <div className="flex items-center gap-2.5">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={row.hero.avatar}
                          alt={row.hero.name}
                          className="h-8 w-8 shrink-0 rounded-lg object-cover ring-1 ring-[var(--line)]"
                        />
                        <div className="min-w-0">
                          <div className="truncate font-medium text-[var(--text)]">
                            {row.hero.name}
                          </div>
                          {row.hero.title && (
                            <div className="truncate text-xs text-[var(--muted)]">
                              {row.hero.title}
                            </div>
                          )}
                        </div>
                      </div>
                    </td>
                    <td className="px-4 py-2.5 font-semibold tabular-nums text-[var(--gold-bright)]">
                      {formatPower(row.power)}
                    </td>
                    <td className="px-4 py-2.5 text-[var(--muted)]">{row.regionLabel}</td>
                    <td className="px-4 py-2.5 tabular-nums text-[var(--text)]">
                      {formatPower(row.nationalPower)}
                    </td>
                    <td className="px-4 py-2.5 tabular-nums text-[var(--muted)]">
                      {formatPower(row.minProvincePower)}
                    </td>
                    <td className="px-4 py-2.5 tabular-nums text-[var(--muted)]">
                      {formatPower(row.minCityPower)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        )}
      </div>
    </section>
  );
}
