# Honor of Kings Match Dashboard

English | [简体中文](./README.md)

A self-hosted dashboard for looking up Honor of Kings (王者荣耀) player stats, rank curves, hero combat power, and in-app leaderboards by **Camp ID** (王者营地 ID). Visitors do not need to register an account, and can optionally sign in to King of Glory Camp via **WeChat or QQ QR code** to auto-detect their server zone and honor region, sync their own profile and hero power, and overlay their personal power curve on `/hero-power`. An admin signs in via **WeChat or QQ QR code** to maintain the multi-account pool and sync official data.

> This is an unofficial third-party project and is not affiliated with Tencent Games or Honor of Kings. Use APIs responsibly and comply with applicable terms of service and laws.

---

## Contents

- [Features](#features)
- [Tech Stack](#tech-stack)
- [Requirements](#requirements)
- [Quick Start](#quick-start)
- [Configuration](#configuration)
- [Security](#security)
- [Usage](#usage)
- [Screenshots](#screenshots)
- [Deployment](#deployment)
- [API Overview](#api-overview)
- [Project Structure](#project-structure)
- [Data Providers](#data-providers)
- [FAQ](#faq)
- [Contributing & License](#contributing--license)

---

## Features

### Public pages

| Page | Description |
|------|-------------|
| Home `/` | Look up and sync stats by Camp ID (5–15 digits) |
| Player `/p/{nickname}` | Rank / peak curves, **player deep diagnostics** (95% Wilson CI, score stability SD/IQR, MVP/SVP rate, economy conversion ratio, win-vs-loss attribution, streak & Tilt index, CST time-of-day & duration win-rate charts, blue/red z-test, solo/multi-queue breakdown, with hoverable `?` formula popovers), hero stats (economy / damage / taken / join aggregates), paginated match list (up to 1000 stored locally); official MVP/SVP icons and top / gold / silver / bronze medals; Camp battle-privacy notice when a player hides match history; likes (once per browser per day); pollable sync progress |
| Match `/matches/:id` | Single-match detail: economy / damage / taken damage (with team %), join rate, medals, MVP/SVP, equips, etc. |
| Hero power `/hero-power` | **Three tabs** for **single-hero lookup**, **all-hero power ranking**, and **meta & region insights**; covers **Grand National Top-10 / National Top-100 / Province / City** thresholds plus **estimated required peak score** (reverse-computed at full performance score `6100`); `12h` / `7d` / `30d` / `season` curves with delta comparison & average rate panel and weekly/monthly settlement markers; **settlement forecast safe lines (P50 / P80 / P90) & weekly sprint tide** (exponential time-decay weighting, auto/manual season-reset isolation & ramp-up EWMA), **deflation-adjusted meta Alpha & 34-province difficulty/bargain matrix**, hoverable `?` formula popovers, and return-position restoration with a "last viewed" highlight when navigating back from a hero detail view; signed-in visitors default to their account zone and highlighted honor region with an optional personal hero-power overlay |
| Leaderboard `/leaderboard` | Independent rankings (see below) |

**Leaderboard dimensions (independent of each other):**

- **Rating**: mode ratings (toggle ranked rating / peak rating, range 0–110)
- **Ranked**: star count and ranked rating, expandable rank curve
- **Peak**: peak score, expandable peak curve
- **Hero power**: ranked by per-match combat power from battle detail (after detail sync), expandable curve
- **Win rate / Avg score / KDA**: expandable win-rate curve; avg score & KDA require a minimum game count
- **Contribution**: economy/min, avg damage / taken / join (only matches with all four fields)
- **Medals**: counts top / gold / silver / bronze medals from synced matches; sort by total or a single tier
- **Equipment**: final-item appearance count, appearance rate, wins, and win rate; supports all, physical, magic, and defense categories
- **Hero / Activity**: hero-related and activity boards

**Optional visitor Camp QR login (WeChat / QQ):**

- When the shared pool is rate-limited or for a personalized view, visitors can sign in with their own Camp account via WeChat or QQ QR code
- Automatically resolves the bound character's server zone (`playerZone`) and honor region (`honorProvince` / `honorCity`), pre-selecting and highlighting them on `/hero-power`
- Auto-syncs the visitor's profile and recent 100-match combat power history in the background so their personal hero-power curve can be toggled on the chart
- Signing out only clears the browser cookie (`camp_user_token`) without removing the account from the admin pool

### Admin `/admin`

- **Hardened authentication**: Device Pass gate (`ADMIN_DEVICE_KEY` hides `/admin` and `/api/admin/*` with `404` for unauthorized devices), decoupled `ADMIN_SECRET` (Fail-Closed in production), per-IP & global login rate limiting, and `wzry_admin_token` session cookie
- **WeChat & QQ QR login to King of Glory Camp** (required for `camp`; multi-account pool with automatic failover on rate limits and ranklist circuit-breaker visibility)
- Create / edit / delete players manually; sync one player or all players
- Maintain ranked / peak ratings and history snapshots; maintain per-hero combat power and history (custom record time for charts)
- **Hero power monitor `/admin/hero-power`**: add, pause, collect immediately, remove, and inspect collection curves (grand national, national, per-province, min city, and required peak score), run **admin-only directed province calibration** for anomalous low or daytime-stagnant province scores, manage the **new-season cutoff switch** (isolates prior-season forecast samples and season curve baseline without deleting history; enabling or clearing requires admin password verification and two-step confirmation), and inspect per-zone automatic season-reset detection status
- **Visitor analytics `/admin/visits`**: view total PV / UV, today's PV / UV, and offline IP geolocation via `ip2region-ts`; toggle between real browser `beacon` visits and all `server` requests (including crawlers/scanners), search/filter by IP, clear logs, rolling 100k retention

### Sync & background jobs

- Manual refresh with cooldown (default 300s)
- Lookup APIs return the dashboard quickly; when a sync is needed it runs in the background and the UI can poll `syncStatus`
- `camp` mode is two-phase: persist the battle list first, then enrich each match with detail (equips, economy / damage / taken %, join rate, per-match combat power); the UI can refresh as details land
- In-process auto-sync of stale players (default hourly; can be disabled), pulling up to ~8 pages / 100 matches per run and merging incrementally up to 1000 locally
- Optional HTTP cron: `GET/POST /api/cron/auto-sync` (requires `CRON_SECRET` in production)
- **Monitored heroes** (`/api/cron/hero-power`): collects grand national, national, per-province, and minimum city thresholds every 1 hour; checked every 5 min, with failed attempts waiting for the next 1-hour window
- **All-hero two-lane background sweep** (`/api/cron/hero-power-sweep`):
  - **Fast lane**: refreshes all-hero province/city thresholds every 60 minutes; retains hourly snapshots for **30 days**
  - **Slow lane**: updates 16 items every 5 minutes by default, refreshing National Top-100 every **6 hours** and Grand National Top-10 every **24 hours** (throttled up to every **6 hours** during the month-end window: the last 2 days of the month plus 00:00–04:59 CST on the 1st); idle slots automatically calibrate anomalous low / daytime-stagnant provinces with circuit-breaker backoff
- **Settlement archiving** (`/api/cron/hero-power-settlement`): checks every 5 min alongside drop-detection hooks to archive weekly settlements (Monday `05:00` CST, retained 4 months / up to 18 weeks) and monthly grand-national settlements (1st of month `05:00` CST, retained 1 year / up to 12 months)

---

## Tech Stack

| Area | Stack |
|------|--------|
| Framework | [Next.js](https://nextjs.org/) 16 (App Router) |
| Language | TypeScript, React 19 |
| Database | SQLite + [Prisma](https://www.prisma.io/) 6 |
| Styling | Tailwind CSS 4 |
| Charts | Recharts |
| Validation / Auth | Zod, jose (JWT), bcryptjs |
| Utilities | `ip2region-ts` (offline IP geolocation), `pinyin-pro` (hero pinyin search), `date-fns` |

---

## Requirements

| Dependency | Version |
|------------|---------|
| Node.js | **18+** (20 LTS recommended) |
| npm | Bundled with Node (or pnpm / yarn) |
| Disk | Small footprint; SQLite DB and Camp auth files on disk |
| Network | `camp` needs access to `kohcamp.qq.com` (for battles and hero power) and `pvp.qq.com` (for the official hero list); QQ QR login also requires QQ OAuth domains (`ptlogin2.qq.com` / `openmobile.qq.com` / `graph.qq.com`) |

**Optional:**

- Reverse proxy (Nginx, BaoTa, etc.) for production domains or subpath hosting
- External cron if you disable in-process jobs and call `/api/cron/*` endpoints

---

## Quick Start

```bash
# 1. Clone
git clone https://gitee.com/lizupingsama/honor-of-kings-rankings.git
cd honor-of-kings-rankings

# 2. Install
npm install

# 3. Env
cp .env.example .env
# Windows PowerShell: Copy-Item .env.example .env

# 4. Database + seed
npm run db:setup

# 5. Dev server
npm run dev
```

Open [http://localhost:3000](http://localhost:3000).

**Before first use with the `camp` provider**, open [http://localhost:3000/admin](http://localhost:3000/admin), sign in (dev default password `admin`), and complete **WeChat or QQ QR login** to Camp. You can scan multiple times to add accounts; lookups automatically switch when one is rate-limited. Session data is stored in `data/camp-auth.json` (gitignored).

> In production, explicitly set `ADMIN_PASSWORD`, `ADMIN_SECRET`, and `CRON_SECRET`. When missing, the server fails closed and rejects admin logins or cron requests.

---

## Configuration

Copy `.env.example` to `.env` and adjust as needed.

### Basics & security

| Variable | Default | Description |
|----------|---------|-------------|
| `DATABASE_URL` | `file:./players.db` | Prisma SQLite path |
| `NEXT_BASE_PATH` | (empty) | Subpath deploy, e.g. `/wzry`; **rebuild after changing** |
| `ADMIN_PASSWORD` | `admin` (dev only) | **Required in production**; fails closed if missing |
| `ADMIN_SECRET` | (none in prod) | **Required in production**; dedicated JWT secret (e.g. `openssl rand -hex 32`), never falls back to `ADMIN_PASSWORD` |
| `ADMIN_DEVICE_KEY` | (empty) | Strongly recommended in production; unknown devices get `404` on `/admin` and `/api/admin/*`. Activate via `/api/admin/device-pass?key=<key>` |
| `CAMP_AUTH_SECRET` | (optional) | Secret for visitor Camp session cookie; derived from `ADMIN_SECRET` via domain separation if unset |
| `TRACK_SECRET` | (optional) | Secret for internal `/api/track` reporting; derived from `ADMIN_SECRET` via domain separation if unset |
| `CRON_SECRET` | (empty) | **Required in production** (fails closed if unset); `/api/cron/*` require `Authorization: Bearer <secret>` |
| `ADMIN_SESSION_HOURS` | `168` | Admin session cookie lifetime in hours (1–720) |
| `ADMIN_DEVICE_PASS_DAYS` | `180` | Device pass cookie lifetime in days (1–365) |
| `COOKIE_SECURE` | `true` in prod | Set `false` temporarily only for local HTTP tests with `NODE_ENV=production`; keep default on HTTPS |
| `ADMIN_LOGIN_IP_WINDOW_MINUTES` | `15` | Per-IP login failure window (minutes) |
| `ADMIN_LOGIN_MAX_IP_FAILURES` | `5` | Max login failures per IP |
| `ADMIN_LOGIN_IP_LOCK_MINUTES` | `30` | Per-IP lockout duration (minutes) |
| `ADMIN_LOGIN_GLOBAL_WINDOW_MINUTES` | `60` | Global login failure window (minutes) |
| `ADMIN_LOGIN_MAX_GLOBAL_FAILURES` | `10` | Max global login failures |
| `ADMIN_LOGIN_GLOBAL_LOCK_MINUTES` | `60` | Global lockout duration (minutes) |

### Data providers & hero power

| Variable | Default | Description |
|----------|---------|-------------|
| `WZRY_API_PROVIDER` | `camp` | `camp` \| `mock` \| `apibyte` \| `yujn` |
| `WZRY_API_BASE_URL` | provider-specific | Third-party battle API base URL |
| `WZRY_API_KEY` | (empty) | API key for third-party battle APIs |
| `HERO_POWER_REGIONS_TTL_SECONDS` | `300` | Hero power province/city cache TTL (seconds) |
| `HERO_POWER_NATIONAL_TTL_SECONDS` | `600` | Hero power National Top-100 cache TTL (seconds) |
| `HERO_POWER_GRAND_NATIONAL_TTL_SECONDS` | `600` | Hero power Grand National Top-10 cache TTL (seconds) |
| `HERO_POWER_REFRESH_COOLDOWN_SECONDS` | `300` | Hero power manual refresh cooldown (seconds) |
| `HERO_POWER_WEEKLY_RETENTION_MONTHS` | `4` | Weekly settlement retention in months (1–12) |
| `HERO_POWER_SEASON_MAX_WEEKS` | `18` | Max weekly settlement periods retained (1–52) |
| `HERO_POWER_SEASON_MAX_MONTHS` | `12` | Max monthly grand-national settlement periods retained (1–36) |
| `HERO_POWER_MONITOR_ENABLED` | `true` | Enable in-process hero-power monitoring |
| `HERO_POWER_MONITOR_INTERVAL_HOURS` | `1` | Collection interval in hours (minimum 1) |
| `HERO_POWER_MONITOR_CHECK_SECONDS` | `300` | Poll interval for due monitors in seconds (minimum 30) |
| `HERO_POWER_SWEEP_ENABLED` | `true` | Enable two-lane all-hero sweep and settlement archiving |
| `HERO_POWER_REGION_SWEEP_INTERVAL_MINUTES` | `60` | All-hero province/city fast-lane interval in minutes (minimum 15) |
| `HERO_POWER_NATIONAL_SWEEP_INTERVAL_HOURS` | `6` | All-hero National Top-100 refresh cycle in hours (minimum 1) |
| `HERO_POWER_GRAND_NATIONAL_SWEEP_INTERVAL_HOURS` | `24` | All-hero Grand National Top-10 refresh cycle in hours (minimum 1) |
| `HERO_POWER_GRAND_NATIONAL_MONTH_END_INTERVAL_HOURS` | `6` | Grand National refresh cycle during month-end window in hours (minimum 1) |
| `HERO_POWER_NATIONAL_SWEEP_BATCH_SIZE` | `16` | Slow-lane batch size per tick (1–60) |
| `HERO_POWER_NATIONAL_SWEEP_CHECK_SECONDS` | `300` | Slow-lane poll interval in seconds (minimum 60) |
| `HERO_POWER_NATIONAL_SWEEP_DELAY_MS` | `800` | Delay between slow-lane requests in ms (100–10000) |
| `HERO_POWER_CALIBRATE_MIN_PER_TICK` | `4` | Minimum anomalous/stagnant provinces calibrated per slow-lane tick |
| `HERO_POWER_CALIBRATE_IDLE_MAX_PER_TICK` | `20` | Max calibrations per tick when slow lane is idle (capped at 30) |
| `HERO_POWER_SNAPSHOT_RETENTION_DAYS` | `30` | Retention window in days for hourly all-hero snapshots (1–90) |
| `CURRENT_SEASON_START` | (empty) | Optional: fallback start timestamp (ISO string, e.g. `2026-04-02T05:00:00+08:00`) for the current season when no manual cutoff is set in admin |
| `CURRENT_SEASON_NAME` | (empty) | Optional: season label displayed alongside `CURRENT_SEASON_START` (e.g. `S43`) |
| `CAMP_BATTLE_PAGE_DELAY_MS` | `400` | Delay between Camp battle pages (ms) |
| `CAMP_ACCOUNT_COOLDOWN_MS` | `300000` | Cooldown after an account is rate-limited; other accounts are used meanwhile |

### Sync & leaderboard

| Variable | Default | Description |
|----------|---------|-------------|
| `SYNC_COOLDOWN_SECONDS` | `300` | Manual refresh cooldown (seconds) |
| `AUTO_SYNC_ENABLED` | `true` | In-process auto-sync; set `false` to disable |
| `AUTO_SYNC_INTERVAL_SECONDS` | `3600` | Auto-sync interval (seconds) |
| `AUTO_SYNC_PLAYER_DELAY_SECONDS` | `5` | Delay between players during auto-sync |
| `LEADERBOARD_MIN_GAMES` | `10` | Minimum games for leaderboard eligibility |

---

## Security

- The WeChat / QQ `AppID` and RSA public key material in `src/lib/camp/wechat-login.ts` and `src/lib/camp/qq-login.ts` are client identifiers / public encryption material. They are not an `AppSecret` and normally cannot authenticate an account by themselves.
- `data/camp-auth.json`, `.env`, and `CRON_SECRET`, `WZRY_API_KEY`, `ADMIN_PASSWORD`, `ADMIN_SECRET`, `ADMIN_DEVICE_KEY`, `CAMP_AUTH_SECRET`, `TRACK_SECRET`, and Camp login tokens are sensitive. Never commit or paste them into public issues.
- **Fail-Closed in production**: `ADMIN_PASSWORD`, `ADMIN_SECRET`, and `CRON_SECRET` must be set in production or requests are rejected. If `CAMP_AUTH_SECRET` or `TRACK_SECRET` is omitted, it is derived from `ADMIN_SECRET` via domain separation and never reuses `ADMIN_PASSWORD`.
- **Device Pass gate**: when `ADMIN_DEVICE_KEY` is configured, any device without a valid `admin_device_pass` cookie receives `404` on `/admin` and `/api/admin/*` and does not see the header link. Activate your own browser once by visiting `/api/admin/device-pass?key=<ADMIN_DEVICE_KEY>`, revoke it via `DELETE /api/admin/device-pass`, and **rotate either `ADMIN_SECRET` or `ADMIN_DEVICE_KEY` to immediately invalidate all issued passes**.
- **Rate limiting**: admin password login enforces both per-IP and global failure windows/lockouts; device-pass activation enforces per-IP rate limiting with jittered delay to deter brute force without letting scanners lock out legitimate activation.
- If GitHub Secret Scanning raises an alert, rotate or revoke the real credential at the relevant provider first, then review access logs. Deleting only the current file does not remove values from Git history.
- Keep `COOKIE_SECURE` enabled on production HTTPS deployments; set `COOKIE_SECURE=false` only when testing `NODE_ENV=production` over plain HTTP on `127.0.0.1`.

---

## Usage

### 1. Look up a player

1. Open the King of Glory Camp app → profile, copy the **Camp ID** (digits only).
2. Enter it on the home page and submit.
3. First lookup syncs from upstream, then navigates to `/p/{gameNickname}`.
4. Existing players can also be opened from the leaderboard by nickname.

If auth expires or the shared pool is rate-limited, visitors can sign in with their own Camp account via **WeChat or QQ QR code** directly in the UI. Admins can also attach more Camp accounts at `/admin` for automatic failover.

### 2. Player page

- Rank / peak curves and richer hero aggregates (economy, damage, taken damage, join rate)
- Expandable lazy-loaded **player deep diagnostics**: 95% Wilson CI win rate, score stability (SD / IQR), MVP / SVP rate, economy conversion ratio, win-vs-loss attribution, streak & Tilt index, CST time-of-day & duration win-rate bar charts, blue/red z-test, and solo/multi-queue breakdown, each paired with hoverable `?` formula popovers
- Filter / paginate matches; list and detail show equips, taken damage, join rate, etc. after detail sync
- Shows a privacy notice if the player disables public battle history in Camp
- Sync progress can be shown while a job is running
- Like: at most once per browser per player per day

### 3. Hero power, forecast & region insights

Open `/hero-power` and switch between **single-hero lookup**, **all-hero power ranking**, and **meta & region insights**:

- **Single-hero lookup**: pick a hero and server zone to view **Grand National Top-10 / National Top-100 / Province / City** thresholds and the **estimated required peak score** at full performance score `6100` (assuming net wins unlocked, excluding weekend challenge bonus). Line charts support **`12h` / `7d` / `30d` / `season`**, display a **delta comparison & average rate panel**, mark weekly/monthly settlements, and include a province selector in province mode. Also includes **settlement forecast safe lines (P50 / P80 / P90) & weekly sprint tide** (filters Monday reset jumps, weights historical weeks with exponential time decay, supports automatic/manual season-reset isolation with ramp-up EWMA), with hoverable `?` formula popovers.
- **Personalization**: after signing in to Camp via WeChat or QQ QR code, the page defaults to the account's server zone (`playerZone`), prioritizes and highlights its honor region (`honorProvince` / `honorCity`), and lets you overlay your live/historical hero power curve on the chart.
- **All-hero power ranking**: sort all heroes by Grand National / National / Province / City thresholds and required peak score across live data or historical weekly/monthly settlement periods. The single-hero leaderboard also displays zone badges. Returning from a hero detail view (browser Back, top tab switch, or `← Back to all-hero ranking`) restores scroll position and highlights the "last viewed" row.
- **Meta & region insights**: features a **deflation-adjusted Meta Alpha ranking** (`1w` / `2w` / `4w` windows with cross-season warning), **34-province competitiveness ranking**, **single-province bargain TOP list**, and **highest-gain region-switch hero list**, with the same return-position restoration and "last viewed" highlight.

The in-app hero-power leaderboard at `/leaderboard` prefers per-match `fightPower` from battle detail (by match time), which is a different source from the national threshold query.

### 4. Leaderboard

Open `/leaderboard` and switch among rating / ranked / peak / hero power / win rate / avg score / KDA / contribution / medals / equipment, etc. Some boards support expandable history curves, capped at the latest 50 points. The contribution board can sort by damage, taken damage, join rate, or economy/min. The medal board can sort by total or by top / gold / silver / bronze tier alone. The equipment board supports all, physical, magic, and defense categories.

The equipment board counts only final items from each match. The same item is counted once per match; intermediate components such as Iron Sword, Large Rod, and Meteor are excluded. The all category also includes boots, jungle items, and support items. Appearance rate uses locally synced matches with equipment data as its denominator.

### 5. Admin

1. If `ADMIN_DEVICE_KEY` is configured, visit `https://your.domain.com/api/admin/device-pass?key=<ADMIN_DEVICE_KEY>` once on your own browser (include basePath for subpath deploys) to receive the device pass cookie.
2. Visit `/admin` and log in with `ADMIN_PASSWORD`.
3. Complete **Camp QR login** (required for `WZRY_API_PROVIDER=camp`). Both **WeChat and QQ QR login** are supported; add multiple accounts to view available / cooling / invalid status, inspect the ranklist circuit breaker, and remove accounts individually.
4. Manage players, score / power snapshots, and single or full sync jobs.
5. Open **Hero power monitor** (`/admin/hero-power`) to manage hero monitors, inspect curves and required peak scores, run batched directed calibration for anomalous low / stagnant province scores, or toggle the **new-season cutoff switch** (requires admin password verification and two-step confirmation) to isolate prior-season forecast samples.
6. Open **Visitor analytics** (`/admin/visits`) to inspect real-browser (`beacon`) vs. all origin (`server`) PV/UV and offline IP geolocation.

For local demos without QR login:

```env
WZRY_API_PROVIDER=mock
```

---

## Screenshots

These screenshots are from the deployed site [lizuping.love/wzry](https://lizuping.love/wzry):

| Home | Leaderboard |
|------|-------------|
| ![Home](./public/screenshots/home.png) | ![Leaderboard](./public/screenshots/leaderboard.png) |

| Hero power lookup | Player details |
|-------------------|----------------|
| ![Hero power lookup](./public/screenshots/hero-power.png) | ![Player details](./public/screenshots/player.png) |

---

## Deployment

### Build & run

```bash
cp .env.example .env
# Edit production secrets (ADMIN_PASSWORD, ADMIN_SECRET, CRON_SECRET) and provider settings

npm install
npm run db:setup   # first deploy only
npm run build      # includes prisma generate + prisma db push; rebuild after schema changes
npm run start      # default http://0.0.0.0:3000
```

If code was updated without a rebuild, sync schema at least once:

```bash
npm run db:push && pm2 restart <app-name>   # or restart the next start process
```

Port:

```bash
PORT=3000 npm run start
```

### Subpath hosting

For `https://example.com/wzry`:

```env
NEXT_BASE_PATH=/wzry
```

Then rebuild:

```bash
npm run build && npm run start
```

Proxy `/wzry` (or your basePath) to the Node process and forward `X-Forwarded-For` / `X-Real-IP` (required for rate limiting and visit analytics). **Do not apply long CDN/proxy cache to dynamic HTML or `/api`** (the app already sets `Cache-Control: no-store` on key routes).

### Nginx example (site root)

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

### Persist these paths

| Path | Contents |
|------|----------|
| SQLite file (e.g. `prisma/players.db` depending on `DATABASE_URL`) | Players, matches, power snapshots, settlements, and visit logs |
| `data/camp-auth.json` | Camp multi-account sessions (contains tokens; never commit) |
| `data/hero-power-season.json` | Manual new-season cutoff config set in admin (optional; absent if unset) |

### External cron (optional)

When running without a persistent process or with in-process jobs disabled:

```env
AUTO_SYNC_ENABLED=false
HERO_POWER_MONITOR_ENABLED=false
HERO_POWER_SWEEP_ENABLED=false
CRON_SECRET=your-random-secret
```

```bash
# Sync stale players
curl -X POST -H "Authorization: Bearer your-random-secret" \
  "https://your.domain.com/api/cron/auto-sync?limit=20"

# Run due hero-power monitors
curl -X POST -H "Authorization: Bearer your-random-secret" \
  "https://your.domain.com/api/cron/hero-power"

# Run all-hero sweep (mode: regions | national | grand_national | calibrate)
curl -X POST -H "Authorization: Bearer your-random-secret" \
  "https://your.domain.com/api/cron/hero-power-sweep?mode=regions"

# Archive weekly/monthly settlements (mode: auto | weekly | monthly | backfill)
curl -X POST -H "Authorization: Bearer your-random-secret" \
  "https://your.domain.com/api/cron/hero-power-settlement?mode=auto"
```

### Production checklist

- [ ] Set strong random `ADMIN_PASSWORD`, `ADMIN_SECRET`, and `CRON_SECRET` (production fails closed if omitted)
- [ ] Strongly recommended: set `ADMIN_DEVICE_KEY` and activate the device pass only on trusted browsers
- [ ] With `camp`, complete WeChat / QQ QR login (prefer multiple accounts against rate limits) and ensure `data/` is writable
- [ ] Set `NEXT_BASE_PATH` correctly and rebuild with `npm run build` for subpath deploys
- [ ] Forward `X-Forwarded-For` / `X-Real-IP` and do not cache `/api` or dynamic pages at the proxy/CDN layer
- [ ] Keep `COOKIE_SECURE` enabled on HTTPS (do not set to `false`)

---

## API Overview

Full API reference: [docs/player-query-api.md](./docs/player-query-api.md) (Chinese).

```http
GET /api/players/:nickname?range=30&mode=all&result=all&page=1
```

Selected endpoints:

| Method | Path | Description |
|--------|------|-------------|
| `POST` | `/api/lookup` | Look up / sync by Camp ID |
| `GET` | `/api/players/:nickname` | Player detail, matches, series |
| `GET` | `/api/players/:nickname/diagnostics` | Player deep diagnostics (stability, economy conversion, Tilt, time/duration, side & queue) |
| `GET/POST` | `/api/players/:nickname/like` | Like status / like |
| `GET` | `/api/matches/:id` | Single-match detail |
| `GET` | `/api/leaderboard` | Leaderboard |
| `GET/DELETE` | `/api/camp-auth` | Visitor Camp login status / sign out (clears cookie only) |
| `POST/GET` | `/api/camp-auth/qr` | Start / poll visitor WeChat or QQ QR login |
| `GET` | `/api/hero-power/heroes` | Hero list |
| `GET` | `/api/hero-power/query` | Single-hero 4-tier thresholds (grand national / national / province / city) |
| `GET` | `/api/hero-power/history` | Hero power history (`heroId`, `zone`, `range=12h\|7d\|30d\|season`) |
| `GET` | `/api/hero-power/ranking` | All-hero power ranking (live & historical weekly/monthly periods) |
| `GET` | `/api/hero-power/forecast` | Single-hero settlement forecast safe lines (P50/P80/P90) & weekly sprint tide (`heroId`, `zone`, `level`, `province`) |
| `GET` | `/api/hero-power/insights` | Deflation-adjusted Meta Alpha ranking & 34-province difficulty/bargain matrix (`zone`, `level`, `window`, `province`) |
| `POST` | `/api/hero-power/calibrate` | Admin directed calibration for a single province/city rank #100 (admin auth required) |
| `POST` | `/api/track` | Page visit tracking (internal / browser beacon) |
| `GET/POST` | `/api/cron/auto-sync` | Sync stale players |
| `GET/POST` | `/api/cron/hero-power` | Run due hero-power monitors |
| `GET/POST` | `/api/cron/hero-power-sweep` | Run all-hero sweep (`mode=regions\|national\|grand_national\|calibrate`) |
| `GET/POST` | `/api/cron/hero-power-settlement` | Run settlement archiving (`mode=auto\|weekly\|monthly\|backfill`) |
| `GET/DELETE` | `/api/admin/device-pass` | Activate / revoke admin device pass |
| `GET/POST` | `/api/admin/hero-power-calibrate` | Stats / batched calibration for anomalous low & stagnant provinces (admin auth required) |
| `GET/POST/DELETE` | `/api/admin/hero-power-season` | Inspect / enable / clear new-season cutoff (writes require admin auth + password check) |
| `GET/DELETE` | `/api/admin/visits` | Query / clear visitor analytics (admin auth required) |
| — | `/api/admin/*` | Other admin APIs (device pass + admin login required) |

Typical success envelope:

```json
{ "ok": true, "data": { } }
```

Equipment leaderboard example:

```http
GET /api/leaderboard?type=equipment&category=physical&area=all&limit=50&offset=0
```

The response includes `data.totalMatches` (matches with equipment data) and `data.rows`. Each row contains `equipId`, `equipName`, `equipIcon`, `category`, `categoryLabel`, `appearances`, `appearanceRate`, `wins`, and `winRate`.

---

## Project Structure

```text
.
├── data/                 # Camp auth, manual season cutoff, etc. (gitignored)
├── docs/                 # API docs
├── prisma/
│   ├── schema.prisma     # Data model
│   └── seed.ts           # Seed data
├── public/               # Static assets & screenshots
├── scripts/              # Helper scripts (capture / backfill)
├── src/
│   ├── app/              # App Router pages & API routes
│   ├── components/       # UI components
│   ├── lib/              # Domain logic, Camp API (WeChat/QQ login), leaderboard, settlements/forecast/insights, player diagnostics & calibration
│   ├── instrumentation.ts # In-process auto-sync, hero-power monitor, two-lane sweep & settlement bootstrap
│   └── proxy.ts          # Page request interception & internal /api/track reporting
├── .env.example
├── next.config.ts
└── package.json
```

### npm scripts

| Script | Description |
|--------|-------------|
| `npm run dev` | Dev server |
| `npm run build` | `prisma generate` + `prisma db push` + production build |
| `npm run start` | Start production server |
| `npm run lint` | ESLint |
| `npm run db:push` | Push Prisma schema to DB |
| `npm run db:seed` | Run seed |
| `npm run db:setup` | `db:push` + `seed` |

---

## Data Providers

| Provider | Notes |
|----------|-------|
| `camp` (recommended) | Official Camp API (`kohcamp.qq.com`); WeChat / QQ QR login; multi-account with rate-limit failover |
| `mock` | Local demo data |
| `apibyte` / `yujn` | Third-party battle APIs; usually need `WZRY_API_KEY` |

National hero power (`/hero-power`) uses the Camp account pool directly and does not rely on any third-party power API.

Camp session file: `data/camp-auth.json` (account list). Re-scan or add another account when one expires or is rate-limited; lookups fail only when none are usable.

---

## FAQ

**Q: Visiting `/admin` returns 404?**  
A: When `ADMIN_DEVICE_KEY` is configured, your browser does not yet hold a valid device pass. Visit `https://your.domain.com/api/admin/device-pass?key=<ADMIN_DEVICE_KEY>` once (with basePath if deployed on a subpath) to activate it and redirect to login.

**Q: Lookup says session expired?**  
A: Visitors can sign in directly with WeChat or QQ QR code using their own Camp account; admins can re-scan (WeChat or QQ) or add another available account at `/admin`. Ensure `data/` is writable and not deleted.

**Q: Lookup says too frequent / rate-limited?**  
A: At `/admin`, use **Add account** to attach more Camp accounts (WeChat and QQ can be mixed). A rate-limited account cools down for a while and requests automatically switch to the next one. Tune with `CAMP_ACCOUNT_COOLDOWN_MS`.

**Q: Subpath UI loads but APIs 404?**  
A: Build with `NEXT_BASE_PATH` set, and proxy requests including the basePath to Node. Rebuild after any basePath change.

**Q: Local demo without QR login?**  
A: Set `WZRY_API_PROVIDER=mock`.

**Q: Auto-sync or hero-power sweep too frequent / want it off?**  
A: Increase the corresponding interval variables, or set `AUTO_SYNC_ENABLED=false` / `HERO_POWER_MONITOR_ENABLED=false` / `HERO_POWER_SWEEP_ENABLED=false` and drive `/api/cron/*` with external cron.

**Q: Where is the database file?**  
A: Controlled by `DATABASE_URL`. Example `file:./players.db` is relative to the Prisma working directory (typically `prisma/players.db`).

---

## Contributing & License

Issues and pull requests are welcome.

This project is licensed under the [MIT License](./LICENSE).

**Disclaimer:** For learning and personal use only. You are responsible for sync behavior, account risk, and compliance. Do not use this project for commercial gain or in ways that violate the game’s user agreement.
