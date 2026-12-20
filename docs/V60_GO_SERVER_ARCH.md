# v6.0 Go 后端架构专项：帐号 · 抽卡 · 卡包养成 · 多榜赛季排行榜蓝图

> **文档状态**：Backend Architecture Blueprint v6.0（零外部数据库依赖 · 零 CGO 单二进制 · 与 v5.0 `mechas/skills` 单源同构）  
> **运行环境基准**：`go version go1.26.3 windows/amd64`，`GOPROXY=https://goproxy.cn,direct`，前端 Vite 产物输出至 `dist/`。

---

## 1. 技术栈选型与工程取舍

| 维度 | 选型方案 | 为什么选它（对比取舍） |
|---|---|---|
| **Web / HTTP 层** | **Go 1.26 标准库 `net/http`（1.22+ 增强 `ServeMux`）** | 原生支持 `POST /api/mecha/{id}/upgrade` 路径参数与方法级路由；零外部框架依赖（不引 Gin/Echo/Fiber）、二进制极小、长久无破坏性升级。 |
| **持久化存储** | **纯 Go SQLite：`modernc.org/sqlite` + 标准库 `database/sql`** | **`CGO_ENABLED=0` 零 gcc/MinGW 编译坑**，Windows / Linux / macOS 均一条 `go build` 出单二进制；零 MySQL/Postgres/Redis 运维负担；开启 `WAL` + `busy_timeout=5000` + `foreign_keys=ON` + 单写池（`SetMaxOpenConns(1)`）根除 `SQLITE_BUSY` 并发锁冲突。 |
| **密码哈希** | **`golang.org/x/crypto/bcrypt`（cost = 12）** | 官方扩展库、审计充分、内置随机盐与常量时间校验；相比 `argon2id` 无需手调内存/并发参数且跨低配机内存占用极稳（单次 ~250ms 防离线暴力破解，仍预留 `password_hash` 前缀位以便日后无缝平滑升级 `argon2id`）。 |
| **会话鉴权** | **服务端 `crypto/rand` 32B 不透明 Session Token + SQLite `sessions`（存 `SHA-256(token)`）** | 相比无状态 JWT：**支持即时登出、强制踢线、防令牌泄露后无法吊销**；同时支持 **`HttpOnly; SameSite=Lax; Path=/` Cookie（Web 浏览器）** 与 **`Authorization: Bearer <token>`（移动端 / 自动化脚本 / 调试）** 双通道读取，优先读 Bearer，其次读 Cookie。 |
| **静态前端托管** | **Go 单二进制直接托管 `dist/`（`-web-dir ./dist`，生产可选 `//go:embed`）** | 局域网仅需暴露**一个端口（如 `:8080`）**同时提供 `/api/*` 与前端 SPA 页面，天然同源（免 CORS 烦恼），手机浏览器打开局域网 IP 即可直连游玩。 |
| **数据校验与配置同构** | **纯 JSON 契约 `data/mechas.json` + `data/skills.json`（由 v5.0 TS 真源导出）** | 避免 Go/TS 两份配置手写漂移；前端构建前一键导出 JSON，Go 启动时 `internal/catalog` 全量校验并计算 `catalogHash`，保证机甲 ID、稀有度、基础属性、养成上限 100% 同构。 |

---

## 2. 核心目录结构（`server/`）与 v5.0 单源同构流

```text
owland/
├── data/                           # v5.0 TS 配置导出的共享只读 JSON（前后端单源真源）
│   ├── mechas.json                 # 由 src/config/mechas.ts 导出（含 schemaVersion / catalogHash）
│   ├── skills.json                 # 由 src/config/skills.ts 导出
│   ├── gacha_pools.json            # 卡池权重、保底阈值、定价、转碎片规则
│   └── progression.json            # 升级经验/消耗曲线、升星碎片表、模块词条表、赛季规则
├── dist/                           # Vite 前端构建产物（Go 单二进制直接托管）
└── server/
    ├── go.mod                      # module owland/server (go 1.26)
    ├── go.sum
    ├── cmd/
    │   └── server/
    │       └── main.go             # CLI 参数解析、DB 迁移、Catalog 加载、依赖装配、优雅关机 (SIGINT/SIGTERM)
    └── internal/
        ├── config/
        │   └── config.go           # 环境变量/命令行配置 (Addr, DBPath, DataDir, WebDir, AllowedOrigins, RateLimits)
        ├── db/
        │   ├── sqlite.go           # 打开 modernc.org/sqlite、PRAGMA WAL/FK/busy_timeout、Tx 事务封装 (WithImmediateTx)
        │   ├── migrate.go          # 版本化 SQL 迁移执行器 (schema_migrations)
        │   └── migrations/
        │       └── 001_init.sql    # 初始完整 DDL
        ├── catalog/
        │   ├── types.go            # 与 v5.0 MechaDef/SkillDef 对齐的只读 Go 结构体
        │   └── loader.go           # 加载 data/*.json、执行严格校验（对齐 validator.ts）、计算 catalogHash
        ├── auth/
        │   ├── service.go          # 注册/登录/登出/Token 校验、bcrypt 哈希、新用户初始化赠送机甲与钱包
        │   └── middleware.go       # Cookie + Bearer 双解析鉴权中间件、Context User 注入
        ├── gacha/
        │   ├── rng.go              # crypto/rand 密码学安全加权抽签（严禁 math/rand）
        │   └── service.go          # 卡池查询、单抽/十连、软/硬保底、重复机甲转碎片、全事务落库
        ├── roster/
        │   └── service.go          # 玩家背包 (/api/bag)、已拥有机甲与碎片清单、设置出战机甲
        ├── progression/
        │   └── service.go          # 升级 (upgrade)、升星 (star-up)、装备模块 (equip)、战斗属性加成计算器
        ├── match/
        │   └── service.go          # 签发 match_ticket + seed、核销战报、防刷校验、发放奖励并推进赛季战绩
        ├── leaderboard/
        │   └── service.go          # 赛季状态机（current/list）、胜场榜/败场榜（含个人排名 myRank）查询
        └── httpapi/
            ├── router.go           # net/http ServeMux 路由表 + 中间件链 (Recover -> RequestID -> RateLimit -> CORS/CSRF -> Auth)
            ├── response.go         # 统一 JSON 响应信封 & 错误码定义
            ├── ratelimit.go        # 内存 Token Bucket 限流器（按 IP + UserID 分级）
            ├── static.go           # dist/ 静态资源服务 + SPA index.html 回退
            └── handlers_*.go       # auth / catalog / lobby / gacha / bag / mecha / match / season / leaderboard 处理器
```

### 2.1 v5.0 ↔ v6.0 单一数据源同构机制

```mermaid
flowchart LR
  TS["src/config/{mechas,skills}.ts<br/>(v5.0 唯一配置真源)"]
  EXP["scripts/export-catalog.ts<br/>(校验 + 导出 JSON)"]
  DATA["data/{mechas,skills,gacha_pools,progression}.json"]
  GO["Go internal/catalog<br/>(启动校验 + 内存只读索引)"]
  API["GET /api/catalog<br/>(返回 catalogHash + 展示元数据)"]
  FE["前端 3D / HUD / 机库 UI"]

  TS --> EXP --> DATA --> GO --> API --> FE
  TS --> FE
```

- **同构铁律**：`MECHA_REGISTRY` 中的 `id`、`rarity`、`stats`、`skillIds`、`themeCss` 仅在 TS 源维护；新增第 5 台机甲后执行导出命令，Go 服务端重启即自动识别该机甲（可进卡池、进背包、升级、出战、记战绩），**零修改 Go 业务代码**。

---

## 3. 完整 SQLite 数据库 Schema（DDL）

> 所有时间统一使用 **Unix 毫秒整数 `*_ms`**（比较与复合索引排序最快、零时区歧义）；所有写事务使用 `BEGIN IMMEDIATE` 避免读写升级死锁。

```sql
PRAGMA foreign_keys = ON;
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
PRAGMA busy_timeout = 5000;

-- 1. 玩家帐号表
CREATE TABLE IF NOT EXISTS users (
  id                TEXT PRIMARY KEY,                    -- ULID / UUIDv7
  username          TEXT NOT NULL UNIQUE COLLATE NOCASE, -- 3~24 位字母数字下划线
  password_hash     TEXT NOT NULL,                       -- bcrypt(cost=12)
  display_name      TEXT NOT NULL,                       -- 1~20 字显示昵称
  active_mecha_id   TEXT NOT NULL DEFAULT 'valkyrie',    -- 当前出战机甲 ID（须已拥有）
  avatar_mecha_id   TEXT NOT NULL DEFAULT 'valkyrie',
  role              TEXT NOT NULL DEFAULT 'player' CHECK (role IN ('player', 'admin')),
  created_at_ms     INTEGER NOT NULL,
  updated_at_ms     INTEGER NOT NULL,
  last_login_at_ms  INTEGER NOT NULL
);

-- 2. 服务端会话表（仅保存 SHA-256(token)，严禁明文存库）
CREATE TABLE IF NOT EXISTS sessions (
  token_hash        TEXT PRIMARY KEY,
  user_id           TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  user_agent        TEXT NOT NULL DEFAULT '',
  ip                TEXT NOT NULL DEFAULT '',
  created_at_ms     INTEGER NOT NULL,
  expires_at_ms     INTEGER NOT NULL,
  revoked_at_ms     INTEGER                              -- NULL 表示有效
);
CREATE INDEX IF NOT EXISTS idx_sessions_user_id ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at_ms);

-- 3. 玩家多货币钱包表
CREATE TABLE IF NOT EXISTS wallets (
  user_id           TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  credits           INTEGER NOT NULL DEFAULT 0 CHECK (credits >= 0), -- 常规信用点（升级/商店）
  tickets           INTEGER NOT NULL DEFAULT 0 CHECK (tickets >= 0), -- 抽卡核心券
  alloy             INTEGER NOT NULL DEFAULT 0 CHECK (alloy >= 0),   -- 强化合金（等级突破）
  updated_at_ms     INTEGER NOT NULL
);

-- 4. 玩家机甲卡包与养成表
CREATE TABLE IF NOT EXISTS user_mechas (
  user_id               TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  mecha_id              TEXT NOT NULL,                   -- 对齐 data/mechas.json 的 MechaId
  owned                 INTEGER NOT NULL DEFAULT 1 CHECK (owned IN (0, 1)),
  level                 INTEGER NOT NULL DEFAULT 1 CHECK (level >= 1),
  stars                 INTEGER NOT NULL DEFAULT 1 CHECK (stars >= 1 AND stars <= 6),
  shards                INTEGER NOT NULL DEFAULT 0 CHECK (shards >= 0),
  equipped_modules_json TEXT NOT NULL DEFAULT '[]',      -- 例: ["mod_reactor_mk1","mod_gyro_mk2"]
  total_wins            INTEGER NOT NULL DEFAULT 0 CHECK (total_wins >= 0),
  total_losses          INTEGER NOT NULL DEFAULT 0 CHECK (total_losses >= 0),
  acquired_at_ms        INTEGER,                         -- 首次解锁时间
  updated_at_ms         INTEGER NOT NULL,
  PRIMARY KEY (user_id, mecha_id)
);
CREATE INDEX IF NOT EXISTS idx_user_mechas_user_owned ON user_mechas(user_id, owned);

-- 5. 抽卡卡池配置快照表（启动时由 data/gacha_pools.json 同步 upsert）
CREATE TABLE IF NOT EXISTS gacha_pools (
  pool_id           TEXT PRIMARY KEY,
  name              TEXT NOT NULL,
  banner_type       TEXT NOT NULL CHECK (banner_type IN ('standard', 'limited', 'beginner')),
  cost_currency     TEXT NOT NULL CHECK (cost_currency IN ('tickets', 'credits')),
  single_cost       INTEGER NOT NULL CHECK (single_cost > 0),
  ten_cost          INTEGER NOT NULL CHECK (ten_cost > 0),
  sr_pity_cap       INTEGER NOT NULL DEFAULT 10,         -- 10 抽必出 SR+
  ssr_soft_pity     INTEGER NOT NULL DEFAULT 50,         -- 软保底起点
  ssr_hard_pity     INTEGER NOT NULL DEFAULT 70,         -- 硬保底上限
  config_json       TEXT NOT NULL,                       -- 池内概率表/UP机甲/重复转碎片配置
  starts_at_ms      INTEGER NOT NULL,
  ends_at_ms        INTEGER,                             -- NULL 表示常驻
  is_active         INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1))
);

-- 6. 玩家卡池保底进度表（按 user_id + pool_id 隔离）
CREATE TABLE IF NOT EXISTS gacha_pity (
  user_id           TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  pool_id           TEXT NOT NULL REFERENCES gacha_pools(pool_id) ON DELETE CASCADE,
  pity_count        INTEGER NOT NULL DEFAULT 0 CHECK (pity_count >= 0),     -- 距上次 SR+ 抽数
  ssr_pity_count    INTEGER NOT NULL DEFAULT 0 CHECK (ssr_pity_count >= 0), -- 距上次 SSR 抽数
  total_pulls       INTEGER NOT NULL DEFAULT 0 CHECK (total_pulls >= 0),
  updated_at_ms     INTEGER NOT NULL,
  PRIMARY KEY (user_id, pool_id)
);

-- 7. 抽卡审计日志表（全量可回溯，支持前端历史记录分页）
CREATE TABLE IF NOT EXISTS gacha_logs (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id           TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  pool_id           TEXT NOT NULL REFERENCES gacha_pools(pool_id),
  batch_id          TEXT NOT NULL,                       -- 单抽/十连同批次 ID
  pull_index        INTEGER NOT NULL,                    -- 1..10
  mecha_id          TEXT NOT NULL,
  rarity            TEXT NOT NULL CHECK (rarity IN ('R', 'SR', 'SSR')),
  is_duplicate      INTEGER NOT NULL CHECK (is_duplicate IN (0, 1)),
  shards_granted    INTEGER NOT NULL DEFAULT 0,
  was_pity          INTEGER NOT NULL DEFAULT 0 CHECK (was_pity IN (0, 1)),
  created_at_ms     INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_gacha_logs_user_time ON gacha_logs(user_id, created_at_ms DESC, id DESC);

-- 8. 赛季表
CREATE TABLE IF NOT EXISTS seasons (
  season_id         TEXT PRIMARY KEY,                    -- 例: 'S1_2026'
  name              TEXT NOT NULL,                       -- 例: 'S1 · 霓虹天台启幕季'
  status            TEXT NOT NULL CHECK (status IN ('upcoming', 'active', 'settling', 'ended')),
  starts_at_ms      INTEGER NOT NULL,
  ends_at_ms        INTEGER NOT NULL,
  rewards_settled   INTEGER NOT NULL DEFAULT 0 CHECK (rewards_settled IN (0, 1)),
  config_json       TEXT NOT NULL DEFAULT '{}',          -- 赛季段位/奖励配置
  created_at_ms     INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_seasons_status_time ON seasons(status, starts_at_ms DESC);

-- 9. 赛季排行榜统计表（多榜覆盖索引 + 未来扩展列/JSON 预留）
CREATE TABLE IF NOT EXISTS season_stats (
  season_id          TEXT NOT NULL REFERENCES seasons(season_id) ON DELETE CASCADE,
  user_id            TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  wins               INTEGER NOT NULL DEFAULT 0 CHECK (wins >= 0),
  losses             INTEGER NOT NULL DEFAULT 0 CHECK (losses >= 0),
  matches_played     INTEGER NOT NULL DEFAULT 0 CHECK (matches_played >= 0),
  current_win_streak INTEGER NOT NULL DEFAULT 0 CHECK (current_win_streak >= 0),
  best_win_streak    INTEGER NOT NULL DEFAULT 0 CHECK (best_win_streak >= 0),
  total_parries      INTEGER NOT NULL DEFAULT 0 CHECK (total_parries >= 0),
  total_damage_dealt INTEGER NOT NULL DEFAULT 0 CHECK (total_damage_dealt >= 0),
  extra_stats_json   TEXT NOT NULL DEFAULT '{}',         -- 任意扩展指标 JSON 预留
  updated_at_ms      INTEGER NOT NULL,
  PRIMARY KEY (season_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_season_stats_wins
  ON season_stats(season_id, wins DESC, losses ASC, updated_at_ms ASC);
CREATE INDEX IF NOT EXISTS idx_season_stats_losses
  ON season_stats(season_id, losses DESC, updated_at_ms ASC);

-- 10. 对局票据与战报记录表
CREATE TABLE IF NOT EXISTS matches (
  match_id               TEXT PRIMARY KEY,               -- ULID
  ticket_hash            TEXT NOT NULL UNIQUE,           -- SHA-256(matchTicket)，一次性核销
  season_id              TEXT NOT NULL REFERENCES seasons(season_id),
  p1_user_id             TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  p1_mecha_id            TEXT NOT NULL,
  p2_mecha_id            TEXT NOT NULL,
  p1_level               INTEGER NOT NULL,
  p1_stars               INTEGER NOT NULL,
  p1_power_snapshot_json TEXT NOT NULL,                  -- 开局时玩家机甲养成属性快照（供未来权威复算）
  seed                   INTEGER NOT NULL,               -- 服务端签发的 32-bit 确定性种子
  status                 TEXT NOT NULL CHECK (status IN ('pending', 'finished', 'expired', 'rejected')),
  winner_slot            TEXT CHECK (winner_slot IN ('p1', 'p2')),
  end_reason             TEXT CHECK (end_reason IN ('ko', 'timeout')),
  duration_sec           REAL,
  client_summary_json    TEXT,
  rewards_json           TEXT,
  created_at_ms          INTEGER NOT NULL,
  expires_at_ms          INTEGER NOT NULL,
  finished_at_ms         INTEGER
);
CREATE INDEX IF NOT EXISTS idx_matches_user_time ON matches(p1_user_id, created_at_ms DESC);
CREATE INDEX IF NOT EXISTS idx_matches_status_exp ON matches(status, expires_at_ms);

-- 11. 养成操作审计日志表
CREATE TABLE IF NOT EXISTS upgrade_logs (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id           TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  mecha_id          TEXT NOT NULL,
  action_type       TEXT NOT NULL CHECK (action_type IN ('level_up', 'star_up', 'equip_module')),
  before_json       TEXT NOT NULL,
  after_json        TEXT NOT NULL,
  cost_json         TEXT NOT NULL,
  created_at_ms     INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_upgrade_logs_user_time ON upgrade_logs(user_id, created_at_ms DESC);

-- 12. 货币与资源原子流水表（防重复领奖、防双花、全链路可审计）
CREATE TABLE IF NOT EXISTS currency_ledger (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id           TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  idempotency_key   TEXT UNIQUE,
  currency          TEXT NOT NULL CHECK (currency IN ('credits', 'tickets', 'alloy', 'shards')),
  mecha_id          TEXT,                                -- 仅 currency='shards' 时非空
  delta             INTEGER NOT NULL,
  balance_after     INTEGER NOT NULL CHECK (balance_after >= 0),
  source_type       TEXT NOT NULL,                       -- 'register_grant' | 'gacha_pull' | 'match_reward' | 'mecha_upgrade' | 'mecha_star_up' | 'season_reward'
  source_id         TEXT NOT NULL,
  created_at_ms     INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ledger_user_time ON currency_ledger(user_id, created_at_ms DESC);
```

---

## 4. REST API 契约清单

### 4.1 统一响应信封与约定
- **Content-Type**：全部 `/api/*` 请求/响应均为 `application/json; charset=utf-8`。
- **响应格式**：
  ```json
  { "ok": true, "data": { ... } }
  { "ok": false, "error": { "code": "INSUFFICIENT_TICKETS", "message": "抽卡券不足" } }
  ```
- **鉴权方式**：同时接受 `Authorization: Bearer <token>` 或 `Cookie: owland_sid=<token>`；未登录返回 `401 UNAUTHORIZED`。
- **幂等性**：写接口支持客户端可选传入 `Idempotency-Key` 请求头（或 Body `idempotencyKey`）防网络重试双扣/重复结算。

### 4.2 接口一览表

| 模块 | 方法与路径 | 鉴权 | 请求要点 | 响应要点 (`data`) |
|---|---|---|---|---|
| **认证** | `POST /api/auth/register` | 公开 | `{ username, password, displayName }` | 创建用户、初始化钱包与新手默认机甲、写 `Set-Cookie` 并返回 `{ user, token }` |
| **认证** | `POST /api/auth/login` | 公开 | `{ username, password }` | bcrypt 校验，生成新 Session，写 `Set-Cookie` 并返回 `{ user, token }` |
| **认证** | `POST /api/auth/logout` | Auth | `{}` | 吊销当前 `token_hash` 并清 Cookie |
| **认证** | `GET /api/auth/me` | Auth | — | `{ user, wallet, activeMechaId }` |
| **目录** | `GET /api/catalog` | 公开 | — | `{ catalogHash, schemaVersion, mechas, skills, progressionRules }`（支持 `ETag` / `304`） |
| **大厅** | `GET /api/lobby` | Auth | — | 首屏聚合：`{ user, wallet, activeMecha, ownedCount, totalMechaCount, currentSeason, mySeasonStats, activePoolCount }` |
| **抽卡** | `GET /api/gacha/pools` | Auth | — | 全部活跃卡池 + 当前用户在各池的 `{ pityCount, ssrPityCount, totalPulls }` |
| **抽卡** | `POST /api/gacha/pull` | Auth | `{ poolId, count: 1 \| 10, idempotencyKey? }` | 服务端全事务执行：`{ batchId, results, pity, wallet }` |
| **抽卡** | `GET /api/gacha/history` | Auth | `?poolId=&limit=20&offset=0` | `{ items, total }` |
| **卡包** | `GET /api/bag` | Auth | — | `{ wallet, mechas, modulesInventory }` |
| **养成** | `POST /api/mecha/{id}/upgrade` | Auth | `{ targetLevels?: number }` | 原子扣费升级并写流水，返回 `{ mecha, wallet }` |
| **养成** | `POST /api/mecha/{id}/star-up` | Auth | `{}` | 原子消耗碎片升星，返回 `{ mecha, wallet }` |
| **养成** | `POST /api/mecha/{id}/equip` | Auth | `{ slotIndex, moduleId \| null }` | 更新 `equipped_modules_json`，返回 `{ mecha }` |
| **养成** | `POST /api/mecha/{id}/select-active` | Auth | `{}` | 校验 `owned = 1`，更新出战机甲 |
| **对局** | `POST /api/match/start` | Auth | `{ p1MechaId?, p2MechaId, mode?: 'ranked' \| 'exhibition' }` | 签发 `{ matchId, matchTicket, seed, seasonId, p1MechaId, p2MechaId, p1CombatModifiers, expiresAtMs }` |
| **对局** | `POST /api/match/finish` | Auth | `{ matchId, matchTicket, winnerSlot, endReason, durationSec, summary }` | 一次性核销票据 + 防刷校验 + 原子发放奖励并记榜 |
| **赛季** | `GET /api/seasons/current` | 公开 | — | 当前 `active` 赛季信息（含倒计时） |
| **赛季** | `GET /api/seasons` | 公开 | — | 全部历史与当前赛季列表 |
| **排行** | `GET /api/leaderboards` | 可选 Auth | `?type=wins\|losses&season=<id\|current>&limit=50&offset=0` | `{ season, type, totalEntries, entries, myRank }` |

> Top-N 分页与 `myRank` 条件计数均精确命中 `idx_season_stats_wins` / `idx_season_stats_losses` 复合索引，无需全表扫描。

---

## 5. 安全与防作弊边界设计

1. **基础 Web 安全**：`bcrypt(cost=12)`、用户名白名单校验、统一 `INVALID_CREDENTIALS` 防枚举；内存 Token Bucket 分级限流（登录/注册 `10/min/IP`、抽卡 `30/min/User`、对局 `20/10min/User`）；默认同源部署，Cookie 写操作强制校验 `Origin/Referer` + `Content-Type: application/json` 防 CSRF。
2. **经济与抽卡 100% 服务端原子权威**：全部在 `BEGIN IMMEDIATE` 事务内执行，使用 `crypto/rand.Int` 抽签；严禁信任客户端传入的概率、扣费、碎片与升级后属性。
3. **对局结算防刷与诚实取舍边界**：一次性 `matchTicket` + `seed` + 真实挂钟耗时（`>= 10s`）+ 每日全额奖励上限 + 战报物理上界校验，可阻挡绝大多数重放/篡改/脚本速刷；**100% 权威反作弊需未来在服务端按 `seed` + 属性快照挂入无头复算 Worker**（`matches` 表已预留完整字段）。

---

## 6. 需要制作人 / 用户拍板的 3 个关键决策

1. **部署形态**：仅本机/局域网单二进制自托管，还是计划部署公网云服务器（需 HTTPS 反代、`Secure` Cookie 与更严格注册防刷）？
2. **并发规模预期**：亲友/中小规模（≤ 200 同时在线，纯 Go SQLite WAL 轻松胜任），还是公开大并发压测？
3. **养成属性与战斗公平策略**：双轨推荐（`ranked` 排位公平压缩 ≤15%，`exhibition` 演武全属性生效） vs 全对局直接生效？
