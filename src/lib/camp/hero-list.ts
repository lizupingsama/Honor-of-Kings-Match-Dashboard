type HeroEntry = { ename: number; cname: string; title?: string; isLimitHero?: boolean };

export type OfficialHeroMeta = {
  name: string;
  title: string;
  ename: string;
  avatar: string;
};

const HEROLIST_URL = "https://pvp.qq.com/web201605/js/herolist.json";
const HERO_CACHE_TTL_MS = 24 * 60 * 60 * 1000;

let cachedList: OfficialHeroMeta[] | null = null;
let cachedMap: Map<string, string> | null = null;
let cachedAt = 0;
let loading: Promise<OfficialHeroMeta[]> | null = null;

function buildHeroAvatarUrl(ename: number | string) {
  return `https://game.gtimg.cn/images/yxzj/img201606/heroimg/${ename}/${ename}.jpg`;
}

async function loadOfficialHeroes(): Promise<OfficialHeroMeta[]> {
  if (cachedList && cachedList.length > 0 && Date.now() - cachedAt < HERO_CACHE_TTL_MS) {
    return cachedList;
  }
  if (loading) return loading;

  loading = (async () => {
    try {
      const res = await fetch(HEROLIST_URL, { cache: "no-store" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const raw = (await res.json()) as HeroEntry[];
      const list: OfficialHeroMeta[] = [];
      const map = new Map<string, string>();
      for (const h of raw) {
        if (h?.ename == null || !h?.cname) continue;
        const ename = String(h.ename);
        const name = String(h.cname).trim();
        if (!ename || !name) continue;
        map.set(ename, name);
        if (h.isLimitHero) continue;
        list.push({
          name,
          title: String(h.title || "").trim(),
          ename,
          avatar: buildHeroAvatarUrl(ename),
        });
      }
      if (list.length > 0) {
        cachedList = list;
        cachedMap = map;
        cachedAt = Date.now();
        return list;
      }
    } catch (err) {
      console.error("[camp] 加载英雄列表失败", err);
    } finally {
      loading = null;
    }
    return cachedList || [];
  })();

  return loading;
}

/** 获取腾讯官方英雄列表与头像（带 24 小时内存缓存，失败不缓存空列表；排除仅限匹配的 isLimitHero 英雄，仍可通过 resolveHeroName 解析名称） */
export async function fetchOfficialHeroList(): Promise<OfficialHeroMeta[]> {
  return loadOfficialHeroes();
}

/** 按营地 heroId 解析中文名；失败时返回空串 */
export async function resolveHeroName(heroId: string | number | undefined | null) {
  if (heroId == null || heroId === "") return "";
  await loadOfficialHeroes();
  return cachedMap?.get(String(heroId)) || "";
}

export function stripControlChars(text: string) {
  return text.replace(/[\u0000-\u001F\u007F]/g, "").trim();
}
