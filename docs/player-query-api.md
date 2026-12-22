# 接口文档（API Reference）

本文档覆盖本项目 `src/app/api/` 下的全部公开接口、访客营地扫码登录接口、排行榜接口、英雄战力与定榜接口、访问统计上报接口、定时任务接口及管理后台接口。

## 目录

- [通用约定](#通用约定)
- [玩家与对局接口](#玩家与对局接口)
- [访客营地扫码登录接口](#访客营地扫码登录接口)
- [站内排行榜接口](#站内排行榜接口)
- [全国英雄战力与定榜接口](#全国英雄战力与定榜接口)
- [访问统计上报接口](#访问统计上报接口)
- [定时任务 Cron 接口](#定时任务-cron-接口)
- [管理后台接口](#管理后台接口)

---

## 通用约定

### Base Path

若部署时配置了 `NEXT_BASE_PATH`（例如 `/wzry`），所有接口路径均需加上该前缀，例如 `/wzry/api/leaderboard`。

### 响应格式

除特别说明外，响应外层统一为：

- **成功响应**

  ```json
  { "ok": true, "data": { ... } }
  ```

- **错误响应**

  ```json
  { "ok": false, "error": "错误信息" }
  ```

  部分错误响应会附带额外字段（与 `ok`、`error` 同级）：

  | 状态码 / 场景 | 额外字段 | 说明 |
  |------|------|------|
  | `401` 未扫码或营地登录失效 | `code: "camp_auth_required"`, `expired: boolean` | 失效时服务端同时清除 `camp_user_token` Cookie |
  | `429` / 冷却限制 | `retryAfter: number` | 建议等待的秒数（`/api/admin/auth` 同时返回 `Retry-After` 响应头） |
  | `409` 当日重复点赞 | `likeCount`, `likedToday: true`, `dayKey` | 当前点赞总数与今日状态 |
  | `502` 监测采集失败 | `sync` | 管理端手动采集失败时附带执行结果对象 |

- **特殊返回**
  - `POST /api/track`：固定返回 `204 No Content`（无响应体）。
  - `GET /api/admin/device-pass?key=...`：激活成功时返回 `303 See Other` 跳转至 `<basePath>/admin/login`。

### 鉴权方式

| 鉴权方式 | 凭证 | 适用范围 |
|------|------|------|
| 访客营地会话 | HttpOnly Cookie `camp_user_token`（通过 `/api/camp-auth/qr` 扫码获取） | `POST /api/lookup`、`GET /api/players/:nickname?refresh=1` |
| 定时任务鉴权 | 请求头 `Authorization: Bearer <CRON_SECRET>` | `/api/cron/*`（生产环境未配置 `CRON_SECRET` 时 Fail-Closed 拒绝请求；`/api/cron/hero-power-settlement` 同时允许已登录管理端调用） |
| 管理端鉴权 | Cookie `admin_device_pass`（仅当配置 `ADMIN_DEVICE_KEY` 时启用）+ `wzry_admin_token` | `/api/admin/*` 与 `POST /api/hero-power/calibrate`。未通过设备通行证时返回 `404`；通过设备通行证但未登录时返回 `401` |

---

## 玩家与对局接口

### `GET /api/search` — 按名称模糊搜索玩家

支持三种搜索维度：
- `scope=local`：**无需登录**，模糊匹配站内已入库玩家的 `gameNickname` 与 `campId`（最多返回 12 条）。
- `scope=role`（默认）/ `scope=camp`：**需携带有效 `camp_user_token` Cookie**（`WZRY_API_PROVIDER=mock` 时返回演示候选）。直连王者营地 `POST /search/getbytype`（`role` → `type: 1011` 游戏角色名，`camp` → `type: 1005` 营地昵称），服务端内存缓存 **60 秒**，并自动关联本地库状态（`inDatabase` / `localNickname`）。

#### 查询参数

| 参数 | 默认值 | 说明 |
|------|--------|------|
| `q` | 必填 | 搜索关键词（1–40 个字符） |
| `scope` | `role` | `role`（游戏角色名）/ `camp`（营地昵称）/ `local`（站内已入库） |
| `zone` | `all` | 大区筛选：`all` / `aqq`（安卓 QQ）/ `iqq`（iOS QQ）/ `awx`（安卓 微信）/ `iwx`（iOS 微信）。`role` 透传营地 `areaId`（`1..4`）服务端筛选；`camp` 按绑定角色 `areaId` 过滤；`local` 仅区分 QQ / 微信大区 |
| `page` | `1` | 页码（1–10；`local` 固定第 1 页） |

#### 响应 `data`

| 字段 | 类型 | 说明 |
|------|------|------|
| `items` | array | 候选玩家列表（每项含 `campId`、`campNickname`、`campAvatar?`、`roleName?`、`roleIcon?`、`roleId?`、`zone?`、`areaName?`、`serverName?`、`area`、`rankName?`、`ipProperty?`、`confirmDesc?`、`fansNum?`、`roleHidden?`、`inDatabase?`、`localNickname?`、`matchedBy`） |
| `page` | number | 当前页码 |
| `hasMore` | boolean | 是否还有下一页（`role`/`camp` 基于上游 `data.data[0].common.more` 判断） |
| `total` | number | 估算/返回的匹配总数 |
| `scope` | string | 实际执行的维度（`role` / `camp` / `local`） |
| `zone` | string | 当前生效的大区筛选值（`all` / `aqq` / `iqq` / `awx` / `iwx`） |

选中候选玩家后，将 `campId` 传入 `POST /api/lookup` 拉取完整战绩看板。

---

### `POST /api/lookup` — 按营地 ID 查询 / 同步玩家

需携带有效 `camp_user_token` Cookie（访客营地扫码会话），后台同步会优先使用当前登录账号并复用账号池中其它有效账号。

**请求体（JSON）：**

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `campId` | string | 是 | 王者营地 ID（5–15 位纯数字） |
| `forceRefresh` | boolean | 否 | `true` 时同步完成后再返回最新看板；否则先返回当前数据，后台通过 `after()` 异步同步 |

**响应：** 与 `GET /api/players/:nickname` 的 `data` 结构一致。

---

### `GET /api/players/:nickname` — 玩家详情与看板数据

`:nickname` 为 URL 编码后的游戏昵称。当 `refresh=1` 时**需携带 `camp_user_token` Cookie**。

#### 查询参数

| 参数 | 默认值 | 说明 |
|------|--------|------|
| `range` | `30` | 对局时间范围：`7` / `30` / 其它（不限） |
| `mode` | `all` | 模式：`all` / `ranked` / `peak` 等 |
| `result` | `all` | 结果：`all` / `win` / `lose` |
| `side` | `all` | 阵营：`all` / `blue`（蓝方） / `red`（红方） |
| `hero` | 空 | 按英雄名筛选对局 |
| `page` | `1` | 对局分页，每页 20 条 |
| `refresh` | — | `1` 时强制重新同步上游后再返回（需 `camp_user_token`） |

#### `data` 字段一览

##### `player` — 玩家概况

| 字段 | 类型 | 说明 |
|------|------|------|
| `gameNickname` | string | 游戏昵称 |
| `campId` | string | 营地 ID |
| `area` | string | 区服，如 `wechat` / `qq` |
| `gameAvatarUrl` | string \| null | 营地头像 URL |
| `currentRank` | string \| null | 当前段位名 |
| `currentStars` | number | 当前星数 |
| `rankScore` | number | 排位评分（0–110） |
| `peakRating` | number | 巅峰评分（0–110） |
| `peakScore` | number | 巅峰分（巅峰赛积分） |
| `seasonGames` | number | 本赛季排位场次（来自营地赛季页） |
| `seasonWins` | number | 本赛季排位胜场 |
| `winRate` | number | 赛季胜率（%），由场次/胜场计算 |
| `mvpCount` | number | MVP 数 |
| `goldCount` | number | 金牌数 |
| `lastSyncAt` | string \| null | 最近同步时间 |
| `lastSyncError` | string \| null | 最近同步错误 |
| `battleHidden` | boolean | 营地战绩权限未开放（隐藏了个人战绩） |
| `queryCount` | number | 查询次数 |
| `likeCount` | number | 点赞总数 |

##### `matches` — 对局列表（当前筛选 + 分页，不含 `rawJson`）

| 字段 | 类型 | 说明 |
|------|------|------|
| `id` | string | 本地对局 ID |
| `playerId` | string | 玩家 ID |
| `externalId` | string | 上游对局唯一键 |
| `playedAt` | string | 对局时间 |
| `mode` | string | 模式代码，如 `ranked` / `peak` |
| `modeName` | string \| null | 模式展示名 |
| `heroId` | string \| null | 英雄 ID |
| `heroName` | string | 英雄名 |
| `heroIcon` | string \| null | 英雄头像 URL |
| `result` | string | `win` / `lose` |
| `kills` | number | 击杀 |
| `deaths` | number | 死亡 |
| `assists` | number | 助攻 |
| `score` | number \| null | 本场评分 |
| `evaluate` | string \| null | 评价文案（如 MVP / 金牌） |
| `durationSec` | number \| null | 时长（秒） |
| `rankName` | string \| null | 对局时段位名 |
| `stars` | number \| null | 对局时星数 |
| `rankCode` | number \| null | 对局段位代码（营地 `roleJob`） |
| `rankScore` | number \| null | 对局时排位换算分 |
| `peakScore` | number \| null | 对局后巅峰分 |
| `peakDelta` | number \| null | 本场巅峰分变化 |
| `rankDelta` | number \| null | 段位变动 |
| `mvp` | boolean | 是否 MVP |
| `gold` | boolean | 是否金牌 |
| `medal` | string \| null | 奖牌文案，如 `银牌打野` / `顶级中路` |
| `medalIcon` | string \| null | 官方奖牌图标 URL |
| `mvpType` | string \| null | `mvp` / `svp` |
| `mvpIcon` | string \| null | 官方 MVP/SVP 图标 URL |
| `side` | string \| null | 阵营：`blue` / `red` |
| `economy` | number \| null | 经济 |
| `economyPct` | number \| null | 经济占本队比例（0–100） |
| `damage` | number \| null | 输出 |
| `damagePct` | number \| null | 输出占本队比例（0–100） |
| `takenDamage` | number \| null | 承伤 |
| `takenDamagePct` | number \| null | 承伤占本队比例（0–100） |
| `joinPct` | number \| null | 参团率（0–100） |
| `combatPower` | number \| null | 对局时该英雄战力 |
| `equips` | array \| null | 出装列表 `[{ equipId, equipIcon, equipName }]` |
| `createdAt` | string | 入库时间 |

##### 分页、筛选与聚合元数据

| 字段 | 类型 | 说明 |
|------|------|------|
| `total` | number | 当前筛选条件下对局总数 |
| `wins` | number | 当前筛选条件下胜场数 |
| `matchWinRate` | number | 当前筛选条件下胜率（%） |
| `matchAvgKda` | number | 当前筛选条件下平均 KDA |
| `matchAvgScore` | number | 当前筛选条件下平均评分 |
| `page` | number | 当前页 |
| `pageSize` | number | 每页条数（固定 20） |
| `cooldown` | number | 强制刷新冷却秒数 |

##### `heroStats` — 英雄汇总

由本地已同步对局聚合（非官方赛季英雄榜），按场次降序。

| 字段 | 类型 | 说明 |
|------|------|------|
| `heroName` | string | 英雄名 |
| `heroIcon` | string \| null | 英雄头像 URL |
| `combatPower` | number \| null | 英雄战力（`> 0` 时返回，否则 `null`） |
| `games` | number | 场次 |
| `wins` | number | 胜场 |
| `winRate` | number | 胜率（%，计算字段） |
| `avgKda` | number | 平均 KDA（计算字段） |
| `avgKills` | number | 场均击杀 |
| `avgDeaths` | number | 场均死亡 |
| `avgAssists` | number | 场均助攻 |
| `avgScore` | number | 平均评分（计算字段） |
| `avgEconomyPerMin` | number \| null | 分均经济 |
| `avgDamage` | number \| null | 场均输出 |
| `avgTakenDamage` | number \| null | 场均承伤 |
| `avgJoinPct` | number \| null | 平均参团率（%） |

##### `rankSeries` — 排位分曲线点

当前筛选时间范围内、`mode=ranked` 且有 `rankScore` 的对局。

| 字段 | 类型 | 说明 |
|------|------|------|
| `t` | string | 时间（ISO） |
| `score` | number \| null | 排位分 |
| `label` | string \| null | 段位名 |
| `stars` | number \| null | 星数 |
| `result` | string | 胜负 |
| `hero` | string | 英雄名 |

##### `peakSeries` — 巅峰分曲线点

当前筛选时间范围内、`mode=peak` 且有 `peakScore` 的对局。

| 字段 | 类型 | 说明 |
|------|------|------|
| `t` | string | 时间（ISO） |
| `value` | number | 巅峰分 |
| `result` | string | 胜负 |
| `hero` | string | 英雄名 |

##### `syncStatus` — 同步状态

| 字段 | 类型 | 说明 |
|------|------|------|
| `status` | string | `idle` / `running` / `success` / `failed` |
| `message` | string \| undefined | 同步进度或错误信息 |
| `pulled` | number \| undefined | 已拉取对局数 |

#### 说明

- `matches` 受 `range`、`mode`、`result`、`side`、`hero`、`page` 影响；`rankSeries` / `peakSeries` 仅受 `range` 影响（分别固定筛选 `ranked` / `peak`）；`heroStats` 不受筛选影响，始终基于本地全部已同步对局。
- 玩家概况里的 `seasonGames` / `seasonWins` / `winRate` 为赛季维度；`mvpCount` / `goldCount` 来自同步写入的概况字段。
- 本地最多保留 1000 场对局；上游每次同步最多拉取约 100 条，详情字段需后台补全后才可见。
- 数据库里还有 `tierScore` 等字段，**本接口当前未返回**。

---

### `GET / POST /api/players/:nickname/like` — 玩家点赞

同一浏览器（`clientKey`）对同一玩家每天（东八区 `YYYY-MM-DD`）最多点赞一次。

- **`GET ?clientKey=<id>`**：返回 `{ likeCount, likedToday, dayKey }`。
- **`POST`**：请求体 `{ clientKey }`。成功返回 `200` 及 `{ likeCount, likedToday: true, dayKey }`；当日已赞返回 `409`（附带相同字段）；`clientKey` 无效返回 `400`。

---

### `GET /api/matches/:id` — 单场对局详情

不存在时返回 `404`。成功返回 `{ match: { ... } }`，包含 `id`、`playedAt`、`mode`、`modeName`、`heroName`、`heroIcon`、`result`、`kills`、`deaths`、`assists`、`score`、`evaluate`、`durationSec`、`rankName`、`stars`、`mvp`、`mvpType`、`mvpIcon`、`gold`、`medal`、`medalIcon`、`economy`、`economyPct`、`damage`、`damagePct`、`takenDamage`、`takenDamagePct`、`joinPct`、`equips` 及 `player: { gameNickname }`。

---

## 访客营地扫码登录接口

### `GET /api/camp-auth` — 查询访客营地登录态

不泄露敏感凭证。未登录或已失效时返回 `{ loggedIn: false, expired: boolean }`（失效时同时清除 Cookie）。已登录返回：

| 字段 | 类型 | 说明 |
|------|------|------|
| `loggedIn` | boolean | 固定 `true` |
| `expired` | boolean | 固定 `false` |
| `userId` | string | 脱敏后的营地用户 ID |
| `nickname` | string \| undefined | 营地昵称 |
| `avatar` | string \| undefined | 头像 URL |
| `lastLoginAt` | string \| undefined | 最近登录时间（ISO） |
| `ipProperty` | string \| undefined | IP 属地 |
| `honorProvince` | string \| undefined | 自动识别的荣耀战区省份 |
| `honorCity` | string \| undefined | 自动识别的荣耀战区城市 |
| `playerZone` | string \| undefined | 默认绑定角色区服（`aqq` / `awx` / `iqq` / `iwx`） |

### `DELETE /api/camp-auth` — 退出访客营地登录

仅清除当前浏览器的 `camp_user_token` Cookie，**不会**从服务端备用账号池删除该账号。返回 `{ loggedIn: false, expired: false }`。

### `POST /api/camp-auth/qr` — 发起扫码登录（微信 / QQ）

按客户端 IP 限流（每分钟最多 8 次，超限返回 `429`）。

**请求体（可选 JSON）：** `{ platform?: "wechat" | "qq" }`（默认 `"wechat"`）。

**响应：** `{ taskId, platform, qrcodeBase64, expiresAt }`。

### `GET /api/camp-auth/qr?taskId=<taskId>` — 轮询扫码状态

- 未完成时返回 `{ status, statusCode?, message? }`。
- `status === "success"` 时：将账号写入后台账号池（`source: "user"`），解析 `ipProperty` / `honorRegion` / `playerZone`，下发 1 年期 `camp_user_token` HttpOnly Cookie，并通过 `after()` 异步触发本人档案与近 100 场战力历史自同步（10 分钟冷却防重），返回 `{ status: "success", auth }`。

---

## 站内排行榜接口

### `GET /api/leaderboard` — 多维度排行榜与内联曲线

榜单结果在服务端内存缓存 **30 秒**。通用参数：`area`（默认 `all`）、`limit`（默认 `50`，最大 `100`）、`offset`（默认 `0`）。

| `type` | 必填/额外参数 | 说明 |
|------|------|------|
| `score`（默认） | `scoreMode=ranked\|peak`（默认 `ranked`） | 模式评分榜（0–110） |
| `rank` | — | 排位段位星数榜 |
| `peak` | — | 巅峰分榜 |
| `power` | `hero`（必填） | 对局英雄战力榜（基于 `fightPower`） |
| `winrate` | `sortBy=winRate\|wins`（默认 `winRate`） | 胜率榜（含最低场次门槛 `minGames`） |
| `avgscore` | — | 均分榜（含 `minGames`） |
| `kda` | `sortBy=kda\|kills\|deaths\|assists`（默认 `kda`） | KDA 榜（含 `minGames`） |
| `contribution` | `sortBy=damage\|taken\|join\|economy`（默认 `damage`） | 贡献榜（仅统计四项均齐的对局，含 `minGames`） |
| `hero` | `hero`（必填），`sortBy=composite\|winRate\|games\|avgKda\|avgScore`（默认 `composite`） | 单英雄玩家榜（`minGames: 1`） |
| `medal` | `sortBy=total\|top\|gold\|silver\|bronze`（默认 `total`） | 奖牌榜（详见下） |
| `equipment` | `category=all\|physical\|magic\|defense`（默认 `all`） | 装备榜（详见下） |
| `active` | — | 活跃榜（忽略 `offset`） |
| `series` | `nickname`（必填），`metric=rankScore\|peakRating\|winRate\|tierScore\|peakScore\|combatPower`（默认 `rankScore`），`hero`（`combatPower` 必填） | 返回该玩家指定指标最近 N 个曲线点 |

#### 奖牌榜补充

`GET /api/leaderboard?type=medal&sortBy=total`

| 参数 | 默认值 | 说明 |
|------|--------|------|
| `sortBy` | `total` | `total` / `top` / `gold` / `silver` / `bronze` |
| `area` | `all` | 区服筛选 |
| `limit` / `offset` | `50` / `0` | 分页，最多返回 100 条 |

返回 `rows` 中每项含 `topMedals`、`goldMedals`、`silverMedals`、`bronzeMedals`、`totalMedals`。

#### 装备榜补充

`GET /api/leaderboard?type=equipment&category=all`

装备榜按本地已同步对局中的最终合成装备统计。每场同一装备只计一次，铁剑、大棒、陨星等中间件不计入；`category=all` 还包含鞋子、打野装和辅助装。

| 参数 | 默认值 | 说明 |
|------|--------|------|
| `category` | `all` | `all` / `physical`（物攻装）/ `magic`（法装）/ `defense`（防装） |
| `area` | `all` | 区服筛选 |
| `limit` / `offset` | `50` / `0` | 分页，最多返回 100 条 |

响应包含：

| 字段 | 类型 | 说明 |
|------|------|------|
| `totalMatches` | number | 有出装数据的本地对局数，也是出场率的分母 |
| `rows` | array | 装备排行数据 |

`rows` 中每项包含 `rank`、`equipId`、`equipName`、`equipIcon`、`category`、`categoryLabel`、`appearances`（出场次数）、`appearanceRate`（出场率 %）、`wins`（胜场）、`winRate`（胜率 %），以及最常出该装备的玩家：`topPlayerNickname`、`topPlayerAvatarUrl`、`topPlayerAppearances`（该玩家出装次数；同次数时按昵称排序取前者）。结果默认按出场次数降序排列。

### `POST /api/leaderboard` — 可选英雄列表

**请求体：** `{ action: "heroes", forPower?: boolean }`（缓存 30 秒，最多返回 80 个英雄）。

- `forPower: true`：仅返回本地已有战力数据的英雄，按最高战力降序：`{ heroes: [{ name, combatPower, players }] }`。
- 默认：按总出场次数降序：`{ heroes: [{ name, games }] }`。

---

## 全国英雄战力与定榜接口

### `GET /api/hero-power/heroes` — 官方英雄列表

返回 `{ list: HeroMeta[] }`，供战力查询选择器使用。

### `GET /api/hero-power/query` — 单英雄四档战力门槛查询

直连王者营地账号池，省/市标、小国标与大国标分 TTL 缓存持久化。

**查询参数：**

| 参数 | 必填 | 说明 |
|------|------|------|
| `hero` / `heroId` | 二选一 | 英雄名称或 ID |
| `zone` | 是 | `aqq` / `awx` / `iqq` / `iwx` |
| `type` | 否 | `all` / `min` / `max`（校验参数，当前返回完整查询结果） |
| `refresh` | 否 | `1` 或 `true` 时触发强制刷新（受冷却限制） |

**响应 `data`：** `hero`、`zone`、`list`（省/市标 `RankItem[]`）、`grandNationalPower`（大国标前 10）、`nationalPower`（小国标前 100）、`regionsFetchedAt`、`grandNationalFetchedAt`、`grandNationalUpdatedAt`、`nationalFetchedAt`、`updatedAt`、`refreshCooldown`、`cached: { regions, national, grandNational }`。

### `GET /api/hero-power/history` — 英雄战力历史曲线

若该英雄已在 `/admin/hero-power` 加入监测，返回监测序列；否则自动回退读取全英雄每小时快照（`monitor.mode: "auto_regions"`）。

**查询参数：**

| 参数 | 默认值 | 说明 |
|------|--------|------|
| `heroId` | 必填 | 英雄 ID |
| `zone` | 必填 | `aqq` / `awx` / `iqq` / `iwx` |
| `range` | `12h` | `12h` / `7d` / `30d` / `season` |

**响应 `data`：** `monitor`（未采集且无缓存/结算时为 `null`）、`range`、`defaultProvince`（优先匹配已登录营地账号荣耀战区，否则回退 IP 归属省）、`points`（含 `grandNationalPower`、`nationalPower`、`provincePowers`、`cityPower`、`source` 及定榜标记）、`settlements`（周定榜）、`monthlySettlements`（月大国标定榜）、`playerPower`（已扫码登录访客的个人战力曲线，未登录为 `null`）。

### `GET /api/hero-power/ranking` — 全英雄战力榜

**查询参数：**

| 参数 | 默认值 | 说明 |
|------|--------|------|
| `zone` | `aqq` | `aqq` / `awx` / `iqq` / `iwx` |
| `level` | `province` | `grand_national` / `national` / `province` / `city` |
| `period` | `live` | `live`（实时榜）或历史定榜期（`weekKey` 如 `2026-12-14` / `monthKey` 如 `2026-12`） |
| `province` | 可选 | 省份筛选（省/市榜） |
| `city` | 可选 | 城市筛选（市榜） |
| `sort` | `desc` | `desc` / `asc` |
| `q` | 可选 | 按英雄名 / 拼音搜索 |

**响应 `data`：** `zone`、`level`、`cadence`（`monthly` / `weekly`）、`period`、`periodLabel`、`settledAt`、`periods`（可选历史期列表）、`trend`（各期均值/中位数/极值趋势点 + 实时点）、`province`、`city`、`sort`、`totalHeroes`、`coveredRegions`、`coveredNational`、`coveredGrandNational`、`latestRegionsAt`、`latestNationalAt`、`latestGrandNationalAt`、`provinces`、`cities`、`rows`（每行含 `rank`、`power`、`delta`、`prevRank` 等）。

### `POST /api/hero-power/calibrate` — 定向校准单个省/市战区（需管理端鉴权）

直查指定省/市实时榜第 100 名并覆盖本地缓存。**请求体：** `{ heroId, zone, adcode }`（`adcode` 为纯数字字符串）。

---

## 访问统计上报接口

### `POST /api/track`

统一返回 `204 No Content`，失败静默。

- **服务端 proxy 上报**：请求头携带有效 `x-track-secret`，请求体 `{ ip, path, userAgent?, referer?, xff? }`，记录为 `source: "server"`（含爬虫扫描器）。
- **浏览器 Beacon 上报**：无密钥，请求体仅取 `{ path }`（必须以 `/` 开头），IP / UA / Referer / XFF 一律从请求头还原，记录为 `source: "beacon"`。

---

## 定时任务 Cron 接口

所有 Cron 端点同时支持 **`GET` 与 `POST`**；生产环境必须配置 `CRON_SECRET` 并携带 `Authorization: Bearer <CRON_SECRET>`。

| 端点 | 查询参数 | 说明 |
|------|------|------|
| `/api/cron/auto-sync` | `limit`（1–50，可选） | 同步到期玩家；返回 `{ synced, ok, failed, results }` |
| `/api/cron/hero-power` | `limit`（1–50，默认 `20`） | 采集到期重点监测英雄；返回 `{ synced, ok, failed, results }` |
| `/api/cron/hero-power-sweep` | `mode=regions\|national\|grand_national\|calibrate`（默认 `regions`），`only=1`（`mode=national` 时仅扫小国标），`limit`（可选） | 全英雄后台采集 / 异常省标校准；返回 `{ mode, ...summary }` |
| `/api/cron/hero-power-settlement` | `mode=auto\|weekly\|monthly\|backfill`（默认 `auto`），`periodKey`（可选），`force=1`（可选） | 周/月定榜结算归档或从历史回填；**额外支持已登录管理端会话调用** |

---

## 管理后台接口

以下接口均受管理端鉴权保护（配置 `ADMIN_DEVICE_KEY` 时，未持有效设备通行证 Cookie 的请求统一返回 `404`）。

### 设备通行证与登录

| 方法 | 路径 | 说明 |
|------|------|------|
| `GET` | `/api/admin/device-pass?key=<ADMIN_DEVICE_KEY>` | 激活设备通行证（单 IP 失败限流 + 随机延时，失败返回 `404`；成功种下 `admin_device_pass` 与 `admin_device_hint` 并 `303` 跳转 `<basePath>/admin/login`） |
| `DELETE` | `/api/admin/device-pass` | 注销本机设备通行证与管理会话 Cookie |
| `GET` | `/api/admin/auth` | 查询登录态 `{ authenticated, devicePassEnabled }` |
| `POST` | `/api/admin/auth` | 密码登录 `{ password }`；生产环境缺失 `ADMIN_PASSWORD`/`ADMIN_SECRET` 返回 `503`；单 IP / 全局失败限流返回 `429` + `Retry-After`；成功设置 `wzry_admin_token` Cookie |
| `DELETE` | `/api/admin/auth` | 退出管理登录并清除会话 Cookie |

### 营地账号池

| 方法 | 路径 | 说明 |
|------|------|------|
| `GET` | `/api/admin/camp-auth` | 查看多账号池状态及 `ranklistCircuit` 熔断器状态 |
| `DELETE` | `/api/admin/camp-auth` | 无参数时清空全部账号；带 `?userId=<id>` 仅移除指定账号（不存在返回 `404`） |
| `POST` | `/api/admin/camp-auth/qr` | 发起扫码登录 `{ platform?: "wechat" \| "qq" }`；返回 `{ taskId, platform, qrcodeBase64, expiresAt }` |
| `GET` | `/api/admin/camp-auth/qr?taskId=<id>` | 轮询扫码状态；成功后以 `source: "admin"` 写入账号池并返回 `{ status: "success", auth, addedUserId }` |

### 玩家与历史快照管理

| 方法 | 路径 | 说明 |
|------|------|------|
| `GET` | `/api/admin/players` | 查询玩家列表（`?q=&limit=100`，最大 200），含关联计数 |
| `POST` | `/api/admin/players` | 手动新增玩家并可选记录初始评分快照（返回 `201`） |
| `DELETE` | `/api/admin/players` | 批量删除 `{ ids: string[] }`（最多 200 名） |
| `GET` | `/api/admin/players/:id` | 获取单个玩家及最近 100 条评分快照、200 条英雄战力快照 |
| `PATCH` | `/api/admin/players/:id` | 更新玩家字段，分数变更时自动可选记录快照 |
| `DELETE` | `/api/admin/players/:id` | 删除指定玩家 |
| `POST` | `/api/admin/players/:id/sync` | 强制刷新单个玩家（忽略冷却） |
| `POST` | `/api/admin/sync-all` | 同步全部玩家；返回 `{ synced, ok, failed, results }` |
| `POST` | `/api/admin/players/:id/history` | 新增评分 / 巅峰分 / 胜率快照（可选 `applyToPlayer`） |
| `DELETE` | `/api/admin/history/:id` | 删除指定评分快照 |
| `POST` | `/api/admin/players/:id/hero-power` | 新增英雄战力快照（可选 `applyToStat`） |
| `DELETE` | `/api/admin/players/:id/hero-power?hero=<name>` | 删除该玩家指定英雄的战力统计与历史快照 |
| `DELETE` | `/api/admin/hero-power-history/:id` | 删除指定英雄战力快照 |

### 英雄战力监测与异常省标校准

| 方法 | 路径 | 说明 |
|------|------|------|
| `GET` | `/api/admin/hero-power-monitors` | 监测列表及最新快照、采集间隔 `intervalHours` |
| `POST` | `/api/admin/hero-power-monitors` | 新增监测项 `{ heroId, heroName?, heroAvatar?, zone }` 并立即采集首个数据点（`201`，重复返回 `409`） |
| `PATCH` | `/api/admin/hero-power-monitors/:id` | 启用或暂停监测 `{ enabled: boolean }` |
| `DELETE` | `/api/admin/hero-power-monitors/:id` | 删除监测项及全部快照 |
| `POST` | `/api/admin/hero-power-monitors/:id/sync` | 立即采集单个监测项（失败返回 `502` + `sync`） |
| `GET` | `/api/admin/hero-power-calibrate?zone=all` | 统计待校验的异常低值 / 白天停滞省标数量与熔断器状态（`zone`: `all\|aqq\|awx\|iqq\|iwx`） |
| `POST` | `/api/admin/hero-power-calibrate` | 分批校准异常/停滞省标 `{ zone?, limit?: 1..30 (默认 20) }`；返回 `{ summary, stats }` |

### 访客统计

| 方法 | 路径 | 说明 |
|------|------|------|
| `GET` | `/api/admin/visits` | 查询参数：`source=beacon\|server\|all`、`q`（IP 模糊筛选）、`ip`（查看指定 IP 明细）、`sort=recent\|count`、`page`（每页 20 IP）。返回 `{ stats: { total, uniqueIps, todayPv, todayUv, max }, ips (含 geo), ipsTotal, page, pageSize, recent (最多 100 条) }` |
| `DELETE` | `/api/admin/visits` | 清空全部访问记录；返回 `{ cleared }` |
