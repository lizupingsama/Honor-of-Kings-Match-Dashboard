# 王者战绩看板

[English](./README.en.md) | 简体中文

按**王者营地 ID**查询玩家战绩、段位曲线、英雄战力与站内排行榜的自托管看板。访客无需注册账号即可查询，也可选用**微信 / QQ 扫码登录王者营地**以自动识别所在区服与荣耀战区、同步本人战力并在战力曲线上叠加个人战力；管理员通过微信 / QQ 扫码登录王者营地后即可维护多账号池并同步官方数据。

> 本项目为非官方第三方工具，与腾讯游戏 / 王者荣耀官方无关。请合理使用接口，遵守相关服务条款与当地法律法规。

---

## 目录

- [功能特性](#功能特性)
- [技术栈](#技术栈)
- [环境要求](#环境要求)
- [快速开始](#快速开始)
- [配置说明](#配置说明)
- [安全说明](#安全说明)
- [使用方法](#使用方法)
- [功能截图](#功能截图)
- [部署方法](#部署方法)
- [API 概览](#api-概览)
- [项目结构](#项目结构)
- [数据源说明](#数据源说明)
- [常见问题](#常见问题)
- [贡献与许可](#贡献与许可)

---

## 功能特性

### 访客侧

| 页面 | 说明 |
|------|------|
| 首页 `/` | 输入营地 ID（5–15 位数字）查询并同步战绩 |
| 玩家页 `/p/王者名称` | 段位 / 巅峰曲线、**玩家深度诊断卡**（胜率 95% Wilson 置信区间、评分稳定性 SD/IQR、MVP/SVP 率、经济转化率、胜败局归因对比、连胜/连败上头指数 Tilt、时段与时长胜率柱图、蓝红方 z 检验与单/多排统计，各项统计卡片均带悬浮 `?` 公式说明）、英雄统计（含分均经济 / 场均输出承伤参团等）、对局列表（分页，本地最多保留 1000 场）；展示官方 MVP/SVP 图标与顶级 / 金 / 银 / 铜牌；营地未开放战绩权限时展示提示；支持点赞（每浏览器每天一次）；同步进度可轮询展示 |
| 对局详情 `/matches/:id` | 单场明细：经济 / 输出 / 承伤（含占比）、参团率、奖牌、MVP/SVP、出装等 |
| 英雄战力 `/hero-power` | 支持「单英雄查询」/「全英雄战力榜」/「版本与战区分析」**三 Tab**；覆盖**大国标 / 小国标 / 省标 / 市标**四档门槛与**需巅峰分估算**（按满表现分 6100 反推）；提供 `12h` / `7d` / `30d` / `season` 曲线、区间涨跌对比与均速面板、周/月定榜结算线标记；内置**定榜预测安全线（P50 / P80 / P90）与周内冲刺潮汐**（指数衰减加权历史周、自动/手动新赛季断点隔离与爬坡期 EWMA）、**去通胀版本黑马榜（Alpha）与 34 省战区卷度/捡漏矩阵**及悬浮 `?` 公式浮层；从「全英雄战力榜」或「版本与战区分析」进入英雄主页后返回原位并高亮「上次查看」；扫码登录后默认选中账号区服与荣耀战区并高亮，可叠加个人战力曲线 |
| 站内排行榜 `/leaderboard` | 多维度独立榜单（见下） |

**排行榜维度（相互独立）：**

- **评分**：模式评分（可切换排位评分 / 巅峰评分，范围 0–110）
- **排位**：段位星数、当前排位评分，可展开段位曲线
- **巅峰**：巅峰分，可展开巅峰分曲线
- **英雄战力**：按对局详情中的英雄战力排名（需同步补全详情），可展开曲线
- **胜率 / 均分 / KDA**：可展开胜率曲线；均分与 KDA 有最低场次门槛
- **贡献**：分均经济 / 场均输出 / 承伤 / 参团（仅统计四项均有数据的对局）
- **奖牌**：按本地已同步对局统计顶级 / 金 / 银 / 铜牌数量，可按总数或单档排序
- **装备**：按最终合成装备统计出场次数、出场率、胜场与胜率；支持总榜及物攻装 / 法装 / 防装分类
- **英雄 / 活跃**：英雄相关与活跃度榜

**访客可选营地扫码登录（微信 / QQ）：**

- 当公共账号池频控或需要个性化视图时，访客可通过微信或 QQ 扫码登录自己的王者营地账号
- 自动识别绑定角色所在区服（`playerZone`）与荣耀战区省/市（`honorProvince` / `honorCity`），在 `/hero-power` 默认选中并高亮对应省市
- 登录成功后后台自动同步本人档案与近 100 场对局战力历史，并可在战力曲线上开关叠加个人英雄战力
- 退出仅清除当前浏览器 Cookie（`camp_user_token`），不会从后台备用账号池移除

### 管理侧 `/admin`

- **加固鉴权**：支持设备通行证门禁（配置 `ADMIN_DEVICE_KEY` 后，未激活设备访问 `/admin` 与 `/api/admin/*` 直接返回 `404`）、独立 `ADMIN_SECRET`（生产环境 Fail-Closed）、单 IP + 全局双维度登录限流、`wzry_admin_token` 会话 Cookie
- **微信 / QQ 扫码登录王者营地**（使用 `camp` 数据源时必需；支持多账号池、频控自动切换与榜单熔断器状态查看）
- 手动新增 / 编辑 / 删除玩家，单玩家同步、全量同步
- 维护排位评分、巅峰评分与历史快照；按英雄维护战力与历史快照（指定录入时间，用于曲线图）
- **战力监测 `/admin/hero-power`**：添加、暂停、立即采集或删除“英雄 + 区服”战力监测项（同时采集大国标 / 小国标 / 分省省标 / 最低市标及需巅峰分），查看采集曲线，执行管理端**异常低值 / 白天停滞省标定向校验**；支持**新赛季断点开关**（不删除历史数据，自动隔离旧赛季预测样本与赛季曲线基线，开启/清除均需校验管理员密码并二次确认）及查看各区服自动赛季重置检测状态
- **访客统计 `/admin/visits`**：查看总 PV / UV、今日 PV / UV、基于 `ip2region-ts` 的离线 IP 归属地；可切换 `beacon`（真实浏览器上报）与 `server`（含爬虫扫描器的源站请求），支持按 IP 搜索筛选与清空，滚动保留最近 10 万条记录

### 同步与后台任务

- 手动刷新战绩（带冷却，默认 300 秒）
- 查询接口快速返回看板；需要同步时后台异步拉取，前端可轮询 `syncStatus`
- `camp` 模式两阶段：先拉战绩列表入库，再逐场补全详情（出装、经济 / 输出 / 承伤占比、参团、对局战力等），详情写库后页面可逐步刷新
- 进程内定时自动同步到期玩家（默认每小时，可关闭），每次向上游拉取最多约 8 页 / 100 条；增量与旧数据合并，本地最多保留 1000 条
- 可选 HTTP Cron：`GET/POST /api/cron/auto-sync`（生产环境需 `CRON_SECRET` 鉴权）
- **重点监测英雄**（`/api/cron/hero-power`）：默认每 1 小时采集大国标、小国标、分省省标及最低市标门槛，进程内每 5 分钟检查到期项，失败后同样等待 1 小时再重试
- **全英雄后台双通道采集**（`/api/cron/hero-power-sweep`）：
  - **快通道**：默认每 60 分钟刷新全英雄省/市标缓存与小时快照，小时快照滚动保留 **30 天**
  - **慢通道**：默认每 5 分钟滚动更新 16 项，小国标每 **6 小时**刷新，大国标平时每 **24 小时**刷新（东八区月末最后 2 天及次月 1 日 `00:00–04:59` 锁榜前自动加密至每 **6 小时**）；空闲配额顺带自动校验异常低值 / 白天停滞省标，遇风控触发熔断退避
- **定榜结算归档**（`/api/cron/hero-power-settlement`）：进程内每 5 分钟检查并配合骤降检测钩子归档每周定榜（周一 `05:00` CST，保留 4 个月 / 最多 18 期）与每月大国标定榜（每月 1 日 `05:00` CST，保留 1 年 / 最多 12 期）

---

## 技术栈

| 类别 | 技术 |
|------|------|
| 框架 | [Next.js](https://nextjs.org/) 16（App Router） |
| 语言 | TypeScript、React 19 |
| 数据库 | SQLite + [Prisma](https://www.prisma.io/) 6 |
| 样式 | Tailwind CSS 4 |
| 图表 | Recharts |
| 校验 / 认证 | Zod、jose（JWT）、bcryptjs |
| 辅助工具 | `ip2region-ts`（离线 IP 归属地）、`pinyin-pro`（英雄拼音搜索）、`date-fns` |

---

## 环境要求

| 依赖 | 版本要求 |
|------|----------|
| Node.js | **18+**（推荐 20 LTS） |
| npm | 随 Node 附带即可（或 pnpm / yarn） |
| 磁盘 | 少量空间即可；SQLite 数据库与营地登录态落盘 |
| 网络 | 使用 `camp` 时需能访问 `kohcamp.qq.com`（战绩与英雄战力统一走营地直连）、`pvp.qq.com`（官方英雄列表），QQ 扫码还需访问 QQ 开放登录域名（`ptlogin2.qq.com` / `openmobile.qq.com` / `graph.qq.com`） |

**可选：**

- 反向代理（Nginx / 宝塔等）用于生产域名或子路径部署
- 外部 Cron（若关闭进程内自动同步，改用 `/api/cron/*` 系列端点）

---

## 快速开始

```bash
# 1. 克隆仓库
git clone https://gitee.com/lizupingsama/honor-of-kings-rankings.git
cd honor-of-kings-rankings

# 2. 安装依赖
npm install

# 3. 配置环境变量
cp .env.example .env
# Windows PowerShell: Copy-Item .env.example .env

# 4. 初始化数据库并写入种子数据
npm run db:setup

# 5. 启动开发服务器
npm run dev
```

打开 [http://localhost:3000](http://localhost:3000)。

**首次使用 `camp` 数据源前**，请到 [http://localhost:3000/admin](http://localhost:3000/admin) 登录（本地开发环境默认密码 `admin`），并通过**微信或 QQ 扫码**登录王者营地。可多次扫码添加多个账号；查询遇频控时会自动切换。登录态写入 `data/camp-auth.json`（已 gitignore）。

> 生产环境启动前务必显式配置 `ADMIN_PASSWORD`、`ADMIN_SECRET` 与 `CRON_SECRET`，缺失时服务端会按 Fail-Closed 策略拒绝登录或定时任务请求。

---

## 配置说明

复制 `.env.example` 为 `.env` 后按需修改。主要变量如下：

### 基础与安全

| 变量 | 默认值 | 说明 |
|------|--------|------|
| `DATABASE_URL` | `file:./players.db` | Prisma SQLite 路径 |
| `NEXT_BASE_PATH` | （空） | 子路径部署，如 `/wzry`；**修改后需重新 build** |
| `ADMIN_PASSWORD` | 开发环境 `admin` | **生产环境必填**，缺失时 Fail-Closed 拒绝登录 |
| `ADMIN_SECRET` | （无生产默认） | **生产环境必填**，独立 JWT 签名密钥（建议 `openssl rand -hex 32`），绝不复用 `ADMIN_PASSWORD` |
| `ADMIN_DEVICE_KEY` | （空） | 生产环境强烈推荐；配置后陌生设备访问 `/admin` 与 `/api/admin/*` 直接返回 `404`，本人通过 `/api/admin/device-pass?key=<key>` 激活通行证 |
| `CAMP_AUTH_SECRET` | （可选） | 营地用户会话 Cookie 签名密钥；不填则基于 `ADMIN_SECRET` 做域分离派生 |
| `TRACK_SECRET` | （可选） | 内部 `/api/track` 上报密钥；不填则基于 `ADMIN_SECRET` 做域分离派生 |
| `CRON_SECRET` | （空） | **生产环境必填**，缺失时生产环境拒绝 `/api/cron/*`；调用需 `Authorization: Bearer <secret>` |
| `ADMIN_SESSION_HOURS` | `168` | 管理会话 Cookie 有效期（小时，1–720） |
| `ADMIN_DEVICE_PASS_DAYS` | `180` | 设备通行证 Cookie 有效期（天，1–365） |
| `COOKIE_SECURE` | 生产为 `true` | 本地以 `NODE_ENV=production` + HTTP 验证时可临时设 `false`；线上 HTTPS 务必保持默认 |
| `ADMIN_LOGIN_IP_WINDOW_MINUTES` | `15` | 单 IP 登录失败统计窗口（分钟） |
| `ADMIN_LOGIN_MAX_IP_FAILURES` | `5` | 单 IP 最大失败次数 |
| `ADMIN_LOGIN_IP_LOCK_MINUTES` | `30` | 单 IP 触发锁定时间（分钟） |
| `ADMIN_LOGIN_GLOBAL_WINDOW_MINUTES` | `60` | 全局登录失败统计窗口（分钟） |
| `ADMIN_LOGIN_MAX_GLOBAL_FAILURES` | `10` | 全局最大失败次数 |
| `ADMIN_LOGIN_GLOBAL_LOCK_MINUTES` | `60` | 全局触发锁定时间（分钟） |

### 数据源与英雄战力

| 变量 | 默认值 | 说明 |
|------|--------|------|
| `WZRY_API_PROVIDER` | `camp` | `camp` \| `mock` \| `apibyte` \| `yujn` |
| `WZRY_API_BASE_URL` | 随 provider 变化 | 第三方备用战绩接口基址 |
| `WZRY_API_KEY` | （空） | 第三方备用战绩接口密钥 |
| `HERO_POWER_REGIONS_TTL_SECONDS` | `300` | 英雄战力省标 / 市标缓存时长（秒） |
| `HERO_POWER_NATIONAL_TTL_SECONDS` | `600` | 英雄战力小国标缓存时长（秒） |
| `HERO_POWER_GRAND_NATIONAL_TTL_SECONDS` | `600` | 英雄战力大国标缓存时长（秒） |
| `HERO_POWER_REFRESH_COOLDOWN_SECONDS` | `300` | 英雄战力手动刷新冷却（秒） |
| `HERO_POWER_WEEKLY_RETENTION_MONTHS` | `4` | 周定榜保留月数（1–12） |
| `HERO_POWER_SEASON_MAX_WEEKS` | `18` | 周定榜最多保留期数（1–52） |
| `HERO_POWER_SEASON_MAX_MONTHS` | `12` | 月定榜（大国标）最多保留期数（1–36） |
| `HERO_POWER_MONITOR_ENABLED` | `true` | 是否启用进程内重点英雄战力监测 |
| `HERO_POWER_MONITOR_INTERVAL_HOURS` | `1` | 重点监测采集间隔（小时，最小 1） |
| `HERO_POWER_MONITOR_CHECK_SECONDS` | `300` | 检查到期监测项的轮询间隔（秒，最小 30） |
| `HERO_POWER_SWEEP_ENABLED` | `true` | 是否启用全英雄后台双通道采集与定榜归档 |
| `HERO_POWER_REGION_SWEEP_INTERVAL_MINUTES` | `60` | 全英雄省/市标快通道采集间隔（分钟，最小 15） |
| `HERO_POWER_NATIONAL_SWEEP_INTERVAL_HOURS` | `6` | 全英雄小国标滚动更新周期（小时，最小 1） |
| `HERO_POWER_GRAND_NATIONAL_SWEEP_INTERVAL_HOURS` | `24` | 全英雄大国标平时更新周期（小时，最小 1） |
| `HERO_POWER_GRAND_NATIONAL_MONTH_END_INTERVAL_HOURS` | `6` | 大国标月末加密窗口更新周期（小时，最小 1） |
| `HERO_POWER_NATIONAL_SWEEP_BATCH_SIZE` | `16` | 慢通道每轮批量更新数量（1–60） |
| `HERO_POWER_NATIONAL_SWEEP_CHECK_SECONDS` | `300` | 慢通道轮询间隔（秒，最小 60） |
| `HERO_POWER_NATIONAL_SWEEP_DELAY_MS` | `800` | 慢通道请求间隔（毫秒，100–10000） |
| `HERO_POWER_CALIBRATE_MIN_PER_TICK` | `4` | 每轮慢通道至少顺带校验的异常/停滞省标数 |
| `HERO_POWER_CALIBRATE_IDLE_MAX_PER_TICK` | `20` | 慢通道空闲时单轮校验上限（最高 30） |
| `HERO_POWER_SNAPSHOT_RETENTION_DAYS` | `30` | 全英雄小时快照保留天数（1–90，自动清理） |
| `CURRENT_SEASON_START` | （空） | 可选：手动兜底当前赛季起始时间（ISO 字符串，如 `2026-04-02T05:00:00+08:00`），未在后台设置新赛季断点时生效 |
| `CURRENT_SEASON_NAME` | （空） | 可选：配合 `CURRENT_SEASON_START` 显示的赛季名称（如 `S43`） |
| `CAMP_BATTLE_PAGE_DELAY_MS` | `400` | 营地战绩翻页间隔（毫秒，防频控） |
| `CAMP_ACCOUNT_COOLDOWN_MS` | `300000` | 单账号被频控后的冷却毫秒；冷却期间自动换其它账号 |

### 同步与排行榜

| 变量 | 默认值 | 说明 |
|------|--------|------|
| `SYNC_COOLDOWN_SECONDS` | `300` | 手动刷新冷却（秒） |
| `AUTO_SYNC_ENABLED` | `true` | 进程内定时同步；设 `false` 关闭 |
| `AUTO_SYNC_INTERVAL_SECONDS` | `3600` | 自动同步间隔（秒） |
| `AUTO_SYNC_PLAYER_DELAY_SECONDS` | `5` | 每位玩家同步间隔（秒） |
| `LEADERBOARD_MIN_GAMES` | `10` | 排行榜最低场次门槛 |

---

## 安全说明

- `src/lib/camp/wechat-login.ts` 与 `src/lib/camp/qq-login.ts` 中的微信 / QQ `AppID` 与 RSA 公钥属于客户端标识 / 加密公钥，不等同于 `AppSecret`，单独公开通常不能直接登录账号。
- `data/camp-auth.json`、`.env` 以及 `CRON_SECRET`、`WZRY_API_KEY`、`ADMIN_PASSWORD`、`ADMIN_SECRET`、`ADMIN_DEVICE_KEY`、`CAMP_AUTH_SECRET`、`TRACK_SECRET` 和营地登录 Token 属于敏感信息，禁止提交到 Git 或粘贴到公开 Issue。
- **生产环境 Fail-Closed**：`ADMIN_PASSWORD`、`ADMIN_SECRET` 与 `CRON_SECRET` 在生产环境未配置时一律拒绝请求；`CAMP_AUTH_SECRET`、`TRACK_SECRET` 未显式配置时会基于 `ADMIN_SECRET` 做域分离派生，绝不复用 `ADMIN_PASSWORD`。
- **设备通行证门禁**：配置 `ADMIN_DEVICE_KEY` 后，未持有有效 `admin_device_pass` Cookie 的设备访问 `/admin` 与 `/api/admin/*` 统一返回 `404` 且隐藏顶部「后台」入口。本人浏览器访问一次 `/api/admin/device-pass?key=<ADMIN_DEVICE_KEY>` 即可激活；调用 `DELETE /api/admin/device-pass` 可注销本机通行证；**轮换 `ADMIN_SECRET` 或 `ADMIN_DEVICE_KEY` 任意一个会立即吊销所有已签发的设备通行证**。
- **登录与激活限流**：后台密码登录采用单 IP + 全局双维度失败计数与锁定；设备通行证激活采用单 IP 失败限流与随机延时，防止爆破同时避免扫描器锁死本人激活入口。
- 如果 GitHub Secret Scanning 报警，先在对应平台轮换 / 撤销真实凭据，再检查访问日志；仅删除当前文件不能清除 Git 历史中的旧值。
- 线上 HTTPS 部署请保持默认 `COOKIE_SECURE`（即 `true`）；仅在本地以 `NODE_ENV=production` + `http://127.0.0.1` 验证时临时设为 `false`。

---

## 使用方法

### 1. 查询玩家战绩

1. 打开王者营地 App → 个人主页，查看**营地 ID**（纯数字）。
2. 在首页输入营地 ID，点击「查询战绩」。
3. 首次查询会从上游同步并入库，随后跳转到 `/p/游戏昵称`。
4. 已入库玩家也可从排行榜按昵称进入。

若提示登录态失效或账号池频控，访客可直接使用页面上的**微信 / QQ 扫码登录**用本人营地账号查询；管理员也可到 `/admin` 补充多个营地账号以自动换号。

### 2. 浏览玩家页

- 查看段位曲线、巅峰分曲线、英雄统计（含经济 / 输出 / 承伤 / 参团等聚合）
- 展开懒加载的**玩家深度诊断卡**：涵盖胜率 95% Wilson 置信区间、评分稳定性（SD / IQR）、MVP / SVP 率、经济转化率、胜败局归因对比、连胜 / 连败上头指数（Tilt）、东八区时段与时长胜率柱图、蓝红方 z 检验与单 / 多排统计，并附悬浮 `?` 公式说明
- 筛选 / 翻页对局列表；列表与详情展示出装、承伤、参团等（详情同步完成后可见）
- 若该玩家在王者营地关闭了战绩公开权限，页面会显示对应隐私提示
- 同步进行中时页面可展示进度；完成后刷新即可看到补全字段
- 点赞：同一浏览器对同一玩家每天最多一次

### 3. 英雄战力查询、预测与战区分析

打开 `/hero-power`，在「单英雄查询」/「全英雄战力榜」/「版本与战区分析」三个 Tab 之间切换：

- **单英雄查询**：选择英雄与区服，查看**大国标（前 10）/ 小国标（前 100）/ 省标 / 市标**四档门槛以及基于满表现分 `6100` 反推的**需巅峰分估算**（假设净胜场已解锁且不含周末挑战赛临时加成）。曲线支持 **`12h` / `7d` / `30d` / `season`**，展示**区间涨跌对比与均速面板**以及周/月定榜结算标记；附带**预计定榜安全线（P50 / P80 / P90）与周内冲刺潮汐**（自动剔除周一清榜跳变、支持指数时间衰减加权历史周、自动/手动跨赛季断点隔离与新赛季爬坡期 EWMA），图表右侧 `?` 图标可悬浮查看完整公式。省标模式下可选择具体省份。
- **个性化联动**：访客通过微信或 QQ 扫码登录营地后，默认切换至账号绑定区服（`playerZone`），优先选择并高亮其荣耀战区省/市（`honorProvince` / `honorCity`），并可开关叠加自己的实时/历史英雄战力曲线。
- **全英雄战力榜**：按区服与榜单级别（大国标 / 小国标 / 省标 / 市标）排序展示全英雄门槛与需巅峰分；支持切换实时榜与历史周/月定榜期；单英雄榜单同时显示区服角标；进入英雄主页后通过浏览器返回、顶部切换 Tab 或点击「`← 返回全英雄战力榜`」均可恢复原滚动位置并高亮「上次查看」。
- **版本与战区分析**：提供**去通胀版本黑马榜（Alpha 增速）**（支持 `1w` / `2w` / `4w` 窗口与跨赛季提示）、**34 省战区卷度排名**、**单省冷门捡漏 TOP 榜**与**改战区收益最高英雄榜**，同样支持进入英雄主页后返回定位并高亮「上次查看」。

站内排行榜 `/leaderboard` 中的「英雄战力榜」与曲线优先使用对局详情里的 `fightPower`（按对局时间），与全国门槛查询是不同数据源。

### 4. 站内排行榜

打开 `/leaderboard`，切换评分 / 排位 / 巅峰 / 英雄战力 / 胜率 / 均分 / KDA / 贡献 / 奖牌 / 装备等维度；部分榜单可展开历史曲线，最多展示最近 50 个记录点。贡献榜可按输出、承伤、参团、分均经济排序；奖牌榜可按总数或顶级 / 金 / 银 / 铜单独排序；装备榜可切换总榜、物攻装、法装和防装。

装备榜只统计每场最终出装中的大装备，同一场同一装备只计一次；铁剑、大棒、陨星等中间件不计入。总榜还包含鞋子、打野装和辅助装，出场率以有出装数据的本地对局为分母。

### 5. 管理后台

1. 若配置了 `ADMIN_DEVICE_KEY`，本人浏览器先访问一次 `https://your.domain.com/api/admin/device-pass?key=<ADMIN_DEVICE_KEY>`（子路径部署则加 basePath 前缀）种下设备通行证 Cookie。
2. 访问 `/admin`，使用 `ADMIN_PASSWORD` 登录。
3. **营地扫码登录**（`WZRY_API_PROVIDER=camp` 时必需）。支持**微信与 QQ 扫码**，可多次扫码挂多个号；列表展示可用 / 冷却 / 失效状态及榜单熔断器状态，并支持单独移除。
4. 按需增删改玩家、维护评分 / 战力快照、触发单人或全量同步。
5. 进入「战力监测」（`/admin/hero-power`）添加英雄监测项、查看曲线与需巅峰分、执行异常低值 / 停滞省标的定向分批校验，或通过**新赛季断点开关**（需校验管理员密码并二次确认）标记 / 清除新赛季起点以隔离旧赛季预测样本。
6. 进入「访客统计」（`/admin/visits`）查看真实访客与源站请求 PV/UV 及离线 IP 归属地。

本地演示可改用 mock，无需扫码：

```env
WZRY_API_PROVIDER=mock
```

---

## 功能截图

以下截图来自线上部署站点 [lizuping.love/wzry](https://lizuping.love/wzry)：

| 首页 | 站内排行榜 |
|------|------------|
| ![首页](./public/screenshots/home.png) | ![站内排行榜](./public/screenshots/leaderboard.png) |

| 英雄战力查询 | 玩家详情 |
|--------------|----------|
| ![英雄战力查询](./public/screenshots/hero-power.png) | ![玩家详情](./public/screenshots/player.png) |

---

## 部署方法

### 生产构建与启动

```bash
# 配置生产环境变量（含 ADMIN_PASSWORD、ADMIN_SECRET、CRON_SECRET 等）
cp .env.example .env
# 编辑 .env

npm install
npm run db:setup   # 首次部署
npm run build      # 含 prisma generate + prisma db push，schema 变更后务必重新 build
npm run start      # 默认 http://0.0.0.0:3000
```

若只更新了代码、未重新 build，schema 变更后至少执行一次：

```bash
npm run db:push && pm2 restart <app-name>   # 或重启 next start 进程
```

可用环境变量指定端口：

```bash
PORT=3000 npm run start
```

### 子路径部署

若挂载到 `https://example.com/wzry`：

```env
NEXT_BASE_PATH=/wzry
```

然后重新构建：

```bash
npm run build && npm run start
```

反向代理需把 `/wzry`（或你的 basePath）转发到 Node 进程，并正确透传 `X-Forwarded-For` / `X-Real-IP`（登录限流与访客统计依赖）；同时**不要对动态 HTML / API 做长时间 CDN 缓存**（项目已为关键页面与 `/api` 设置 `Cache-Control: no-store`）。

### Nginx 示例（根路径）

```nginx
server {
    listen 80;
    server_name your.domain.com;

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

### 数据持久化

部署时请持久化以下路径（容器 / 多机时尤其重要）：

| 路径 | 内容 |
|------|------|
| SQLite 文件（如 `prisma/players.db`，取决于 `DATABASE_URL`） | 玩家、对局、战力快照、定榜结算与访客记录 |
| `data/camp-auth.json` | 营地多账号登录态（含 token，勿提交到 Git） |
| `data/hero-power-season.json` | 后台手动标记的新赛季断点配置（如无手动标记可不存在） |

### 外部 Cron（可选）

无常驻进程或关闭进程内定时任务时，配置：

```env
AUTO_SYNC_ENABLED=false
HERO_POWER_MONITOR_ENABLED=false
HERO_POWER_SWEEP_ENABLED=false
CRON_SECRET=your-random-secret
```

由系统 crontab 或外部调度器定期带鉴权请求对应端点：

```bash
# 到期玩家自动同步
curl -X POST -H "Authorization: Bearer your-random-secret" \
  "https://your.domain.com/api/cron/auto-sync?limit=20"

# 重点英雄战力监测
curl -X POST -H "Authorization: Bearer your-random-secret" \
  "https://your.domain.com/api/cron/hero-power"

# 全英雄战力采集（mode: regions | national | grand_national | calibrate）
curl -X POST -H "Authorization: Bearer your-random-secret" \
  "https://your.domain.com/api/cron/hero-power-sweep?mode=regions"

# 周/月定榜结算归档（mode: auto | weekly | monthly | backfill）
curl -X POST -H "Authorization: Bearer your-random-secret" \
  "https://your.domain.com/api/cron/hero-power-settlement?mode=auto"
```

### 生产检查清单

- [ ] 显式配置强随机 `ADMIN_PASSWORD`、`ADMIN_SECRET` 与 `CRON_SECRET`（生产环境缺失将 Fail-Closed 拒绝）
- [ ] 强烈推荐配置 `ADMIN_DEVICE_KEY` 并仅在本人常用浏览器激活设备通行证
- [ ] `WZRY_API_PROVIDER=camp` 时完成微信 / QQ 营地扫码（建议多账号防频控），并确认 `data/` 可写
- [ ] 子路径部署时正确设置 `NEXT_BASE_PATH` 并重新 `npm run build`
- [ ] 反向代理透传 `X-Forwarded-For` / `X-Real-IP`，且勿缓存 `/api` 与动态页面
- [ ] 线上 HTTPS 保持 `COOKIE_SECURE` 默认开启（勿设为 `false`）

---

## API 概览

完整接口文档见：[docs/player-query-api.md](./docs/player-query-api.md)

```http
GET /api/players/:nickname?range=30&mode=all&result=all&page=1
```

常用端点（节选）：

| 方法 | 路径 | 说明 |
|------|------|------|
| `POST` | `/api/lookup` | 按营地 ID 查询 / 同步并返回玩家 |
| `GET` | `/api/players/:nickname` | 玩家详情、对局、曲线数据 |
| `GET` | `/api/players/:nickname/diagnostics` | 玩家深度诊断统计（稳定度、经济转化、Tilt、时段/时长、阵营与组排） |
| `GET/POST` | `/api/players/:nickname/like` | 点赞状态 / 点赞 |
| `GET` | `/api/matches/:id` | 单场对局详情 |
| `GET` | `/api/leaderboard` | 排行榜 |
| `GET/DELETE` | `/api/camp-auth` | 访客营地扫码登录态查询 / 退出（仅清本地 Cookie） |
| `POST/GET` | `/api/camp-auth/qr` | 访客发起 / 轮询微信或 QQ 扫码登录 |
| `GET` | `/api/hero-power/heroes` | 英雄列表 |
| `GET` | `/api/hero-power/query` | 单英雄四档战力门槛查询（大国标 / 小国标 / 省标 / 市标） |
| `GET` | `/api/hero-power/history` | 英雄战力历史曲线（`heroId`、`zone`、`range=12h\|7d\|30d\|season`） |
| `GET` | `/api/hero-power/ranking` | 全英雄战力榜（支持实时榜与历史周/月定榜期） |
| `GET` | `/api/hero-power/forecast` | 单英雄预计定榜安全线（P50/P80/P90）与周内冲刺潮汐（`heroId`、`zone`、`level`、`province`） |
| `GET` | `/api/hero-power/insights` | 全英雄去通胀版本黑马榜（Alpha）与 34 省卷度/捡漏矩阵（`zone`、`level`、`window`、`province`） |
| `POST` | `/api/hero-power/calibrate` | 管理员定向直查单个省/市战区第 100 名并覆盖缓存（需管理端鉴权） |
| `POST` | `/api/track` | 页面访问统计上报（内部 / 浏览器 Beacon） |
| `GET/POST` | `/api/cron/auto-sync` | 触发到期玩家自动同步 |
| `GET/POST` | `/api/cron/hero-power` | 触发到期的重点英雄战力采集 |
| `GET/POST` | `/api/cron/hero-power-sweep` | 触发全英雄战力采集（`mode=regions\|national\|grand_national\|calibrate`） |
| `GET/POST` | `/api/cron/hero-power-settlement` | 触发周/月定榜结算归档（`mode=auto\|weekly\|monthly\|backfill`） |
| `GET/DELETE` | `/api/admin/device-pass` | 激活 / 注销管理后台设备通行证 |
| `GET/POST` | `/api/admin/hero-power-calibrate` | 统计 / 分批校验异常低值与停滞省标（需管理端鉴权） |
| `GET/POST/DELETE` | `/api/admin/hero-power-season` | 查询 / 开启 / 清除新赛季断点（写操作需管理端鉴权 + 密码二次校验） |
| `GET/DELETE` | `/api/admin/visits` | 访客统计查询 / 清空（需管理端鉴权） |
| — | `/api/admin/*` | 其它管理端接口（需设备通行证 + 管理员登录） |

成功响应外层一般为：

```json
{ "ok": true, "data": { } }
```

装备榜示例：

```http
GET /api/leaderboard?type=equipment&category=physical&area=all&limit=50&offset=0
```

返回 `data.totalMatches`（有出装数据的对局数）及 `data.rows`；每行包含 `equipId`、`equipName`、`equipIcon`、`category`、`categoryLabel`、`appearances`、`appearanceRate`、`wins` 和 `winRate`。

---

## 项目结构

```text
.
├── data/                 # 营地登录态、手动赛季断点等（gitignore）
├── docs/                 # API 等文档
├── prisma/
│   ├── schema.prisma     # 数据模型
│   └── seed.ts           # 种子数据
├── public/               # 静态资源与截图
├── scripts/              # 辅助脚本（抓包 / 回填等）
├── src/
│   ├── app/              # Next.js App Router 页面与 API
│   ├── components/       # UI 组件
│   ├── lib/              # 业务逻辑、营地 API（含微信/QQ 登录）、排行榜、战力定榜/预测/版本与战区分析、玩家诊断与校验等
│   ├── instrumentation.ts # 进程内自动同步、重点监测、全英雄双通道采集与定榜归档注册
│   └── proxy.ts          # 访客页面请求拦截与内部 /api/track 上报
├── .env.example
├── next.config.ts
└── package.json
```

### npm 脚本

| 命令 | 说明 |
|------|------|
| `npm run dev` | 开发服务器 |
| `npm run build` | `prisma generate` + `prisma db push` + 生产构建 |
| `npm run start` | 启动生产服务 |
| `npm run lint` | ESLint |
| `npm run db:push` | 同步 Prisma schema 到数据库 |
| `npm run db:seed` | 执行种子 |
| `npm run db:setup` | `db:push` + `seed` |

---

## 数据源说明

| Provider | 说明 |
|----------|------|
| `camp`（推荐） | 直连王者营地官方接口（`kohcamp.qq.com`），支持微信 / QQ 扫码登录与多账号池自动切换 |
| `mock` | 本地演示，可用昵称等模拟数据 |
| `apibyte` / `yujn` | 第三方备用战绩接口，通常需 `WZRY_API_KEY` |

全国英雄战力（`/hero-power`）统一使用营地账号池直连查询，不依赖第三方战力 API。

营地登录态路径：`data/camp-auth.json`（账号列表）。某号失效或被频控后可重新扫码添加；全部不可用时才会查询失败。

---

## 常见问题

**Q: 访问 `/admin` 直接返回 404？**  
A: 若配置了 `ADMIN_DEVICE_KEY`，说明当前设备尚未激活通行证。在本人浏览器访问一次 `https://your.domain.com/api/admin/device-pass?key=<ADMIN_DEVICE_KEY>`（子路径部署需带 basePath）即可激活并跳转到登录页。

**Q: 查询提示登录态失效？**  
A: 访客可在页面直接用微信或 QQ 扫码登录本人营地账号；管理员请到 `/admin` 重新微信 / QQ 扫码登录或补充其它可用账号，并确认 `data/` 目录可写且未被误删。

**Q: 查询提示操作频繁 / 被风控？**  
A: 在 `/admin` 用「添加账号」挂多个营地号（支持微信 / QQ 混挂）。单个账号触发频控后会冷却一段时间并自动换号继续查询；可用 `CAMP_ACCOUNT_COOLDOWN_MS` 调整冷却时长。

**Q: 子路径下页面能开但 API 404？**  
A: 确认构建时设置了 `NEXT_BASE_PATH`，且反向代理把带 basePath 的请求转到 Node。修改 basePath 后必须重新 `npm run build`。

**Q: 只想本地演示，不想扫码？**  
A: 设置 `WZRY_API_PROVIDER=mock`。

**Q: 自动同步或全英雄采集太频繁 / 想关掉？**  
A: 调大对应间隔变量，或设 `AUTO_SYNC_ENABLED=false` / `HERO_POWER_MONITOR_ENABLED=false` / `HERO_POWER_SWEEP_ENABLED=false`，改用外部 Cron 调用 `/api/cron/*`。

**Q: 数据库文件在哪？**  
A: 由 `DATABASE_URL` 决定。示例 `file:./players.db` 相对 Prisma 工作目录，一般为 `prisma/players.db`。

---

## 贡献与许可

欢迎提交 Issue 与 Pull Request。

本项目采用 [MIT License](./LICENSE)。

**免责声明：** 本工具仅供学习与交流。使用产生的数据同步、账号风险与合规问题由使用者自行承担。请勿用于商业牟利或任何违反游戏用户协议的行为。
