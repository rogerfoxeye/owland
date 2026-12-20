-- AEGIS ZERO // 机甲决斗 v6.0 — SQLite 初始架构迁移 (001_init.sql)
-- 涵盖账号鉴权、资源钱包、机库养成、保底抽卡、30天月度赛季榜、对局战绩与 7 层防乱选答题激励体系。

PRAGMA foreign_keys = ON;

-- 1. 玩家账号表（含可配置年级、地区与学年自动升年级锚点）
CREATE TABLE IF NOT EXISTS users (
    id                 INTEGER PRIMARY KEY AUTOINCREMENT,
    username           TEXT    NOT NULL UNIQUE,
    display_name       TEXT    NOT NULL,
    password_hash      TEXT    NOT NULL,
    grade              TEXT    NOT NULL DEFAULT 'g5',
    region             TEXT    NOT NULL DEFAULT 'shenzhen',
    grade_anchor_year  INTEGER NOT NULL,
    auto_promote_grade INTEGER NOT NULL DEFAULT 1 CHECK (auto_promote_grade IN (0, 1)),
    created_at         INTEGER NOT NULL,
    updated_at         INTEGER NOT NULL,
    last_login_at      INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_users_grade_region ON users (grade, region);

-- 2. 会话令牌表（仅存 32B 随机令牌的 SHA-256 摘要，绝不落盘明文）
CREATE TABLE IF NOT EXISTS sessions (
    token_hash   TEXT    PRIMARY KEY,
    user_id      INTEGER NOT NULL,
    expires_at   INTEGER NOT NULL,
    created_at   INTEGER NOT NULL,
    last_seen_at INTEGER NOT NULL,
    user_agent   TEXT    NOT NULL DEFAULT '',
    FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_sessions_user_id ON sessions (user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_expires_at ON sessions (expires_at);

-- 3. 玩家资产钱包（信用点 / 强化合金 / 晶核 / 抽卡券）
CREATE TABLE IF NOT EXISTS wallets (
    user_id    INTEGER PRIMARY KEY,
    credits    INTEGER NOT NULL DEFAULT 0 CHECK (credits >= 0),
    alloy      INTEGER NOT NULL DEFAULT 0 CHECK (alloy >= 0),
    crystals   INTEGER NOT NULL DEFAULT 0 CHECK (crystals >= 0),
    tickets    INTEGER NOT NULL DEFAULT 0 CHECK (tickets >= 0),
    updated_at INTEGER NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
);

-- 4. 玩家机库（Lv.1~30 / 0★~5★ / 碎片 / 双芯片槽位）
CREATE TABLE IF NOT EXISTS user_mechas (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id     INTEGER NOT NULL,
    mecha_id    TEXT    NOT NULL,
    level       INTEGER NOT NULL DEFAULT 1 CHECK (level >= 1 AND level <= 30),
    star        INTEGER NOT NULL DEFAULT 0 CHECK (star >= 0 AND star <= 5),
    shards      INTEGER NOT NULL DEFAULT 0 CHECK (shards >= 0),
    chip_slot_1 TEXT    NOT NULL DEFAULT '',
    chip_slot_2 TEXT    NOT NULL DEFAULT '',
    is_equipped INTEGER NOT NULL DEFAULT 0 CHECK (is_equipped IN (0, 1)),
    obtained_at INTEGER NOT NULL,
    updated_at  INTEGER NOT NULL,
    UNIQUE (user_id, mecha_id),
    FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_user_mechas_user ON user_mechas (user_id);

-- 4b. 玩家芯片仓库（配合双芯片槽位装备）
CREATE TABLE IF NOT EXISTS user_chips (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id     INTEGER NOT NULL,
    chip_id     TEXT    NOT NULL,
    quantity    INTEGER NOT NULL DEFAULT 1 CHECK (quantity >= 0),
    obtained_at INTEGER NOT NULL,
    updated_at  INTEGER NOT NULL,
    UNIQUE (user_id, chip_id),
    FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
);

-- 5. 抽卡卡池配置快照表（与 data/gacha_pools.json 同步）
CREATE TABLE IF NOT EXISTS gacha_pools (
    id           TEXT    PRIMARY KEY,
    name         TEXT    NOT NULL,
    active       INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
    ticket_cost  INTEGER NOT NULL DEFAULT 1,
    crystal_cost INTEGER NOT NULL DEFAULT 160,
    config_json  TEXT    NOT NULL,
    updated_at   INTEGER NOT NULL
);

-- 6. 玩家卡池保底进度（10 抽 SR+ / 30 抽软保底 / 40 抽硬保底）
CREATE TABLE IF NOT EXISTS gacha_pity (
    user_id        INTEGER NOT NULL,
    pool_id        TEXT    NOT NULL,
    sr_pity_count  INTEGER NOT NULL DEFAULT 0 CHECK (sr_pity_count >= 0),
    ssr_pity_count INTEGER NOT NULL DEFAULT 0 CHECK (ssr_pity_count >= 0),
    total_pulls    INTEGER NOT NULL DEFAULT 0 CHECK (total_pulls >= 0),
    updated_at     INTEGER NOT NULL,
    PRIMARY KEY (user_id, pool_id),
    FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
);

-- 7. 抽卡流水记录（含重复自动转碎片与合金审计）
CREATE TABLE IF NOT EXISTS gacha_logs (
    id               INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id          INTEGER NOT NULL,
    pool_id          TEXT    NOT NULL,
    batch_id         TEXT    NOT NULL,
    pull_index       INTEGER NOT NULL,
    rarity           TEXT    NOT NULL,
    item_type        TEXT    NOT NULL,
    ref_id           TEXT    NOT NULL,
    amount           INTEGER NOT NULL DEFAULT 1,
    was_duplicate    INTEGER NOT NULL DEFAULT 0 CHECK (was_duplicate IN (0, 1)),
    converted_shards INTEGER NOT NULL DEFAULT 0,
    bonus_alloy      INTEGER NOT NULL DEFAULT 0,
    cost_type        TEXT    NOT NULL,
    cost_amount      INTEGER NOT NULL DEFAULT 0,
    created_at       INTEGER NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_gacha_logs_user_created ON gacha_logs (user_id, created_at DESC);

-- 8. 30 天月度赛季表
CREATE TABLE IF NOT EXISTS seasons (
    id            TEXT    PRIMARY KEY,
    name          TEXT    NOT NULL,
    starts_at     INTEGER NOT NULL,
    ends_at       INTEGER NOT NULL,
    duration_days INTEGER NOT NULL DEFAULT 30,
    status        TEXT    NOT NULL DEFAULT 'active',
    created_at    INTEGER NOT NULL
);

-- 9. 赛季天梯榜统计（所有对局统一入榜）
CREATE TABLE IF NOT EXISTS season_stats (
    season_id       TEXT    NOT NULL,
    user_id         INTEGER NOT NULL,
    rating          INTEGER NOT NULL DEFAULT 1000,
    peak_rating     INTEGER NOT NULL DEFAULT 1000,
    wins            INTEGER NOT NULL DEFAULT 0,
    losses          INTEGER NOT NULL DEFAULT 0,
    matches_played  INTEGER NOT NULL DEFAULT 0,
    win_streak      INTEGER NOT NULL DEFAULT 0,
    best_win_streak INTEGER NOT NULL DEFAULT 0,
    updated_at      INTEGER NOT NULL,
    PRIMARY KEY (season_id, user_id),
    FOREIGN KEY (season_id) REFERENCES seasons (id) ON DELETE CASCADE,
    FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_season_stats_rank ON season_stats (season_id, rating DESC, wins DESC);

-- 10. 对局战报记录（100% 全属性生效 & 统一入榜）
CREATE TABLE IF NOT EXISTS matches (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    season_id      TEXT    NOT NULL,
    user_id        INTEGER NOT NULL,
    p1_mecha_id    TEXT    NOT NULL,
    p2_mecha_id    TEXT    NOT NULL,
    p1_level       INTEGER NOT NULL DEFAULT 1,
    p1_star        INTEGER NOT NULL DEFAULT 0,
    winner_slot    TEXT    NOT NULL,
    user_won       INTEGER NOT NULL CHECK (user_won IN (0, 1)),
    reason         TEXT    NOT NULL,
    duration_sec   REAL    NOT NULL DEFAULT 0,
    seed           INTEGER NOT NULL DEFAULT 0,
    rating_before  INTEGER NOT NULL DEFAULT 1000,
    rating_after   INTEGER NOT NULL DEFAULT 1000,
    rating_delta   INTEGER NOT NULL DEFAULT 0,
    credits_reward INTEGER NOT NULL DEFAULT 0,
    alloy_reward   INTEGER NOT NULL DEFAULT 0,
    stats_json     TEXT    NOT NULL DEFAULT '{}',
    created_at     INTEGER NOT NULL,
    FOREIGN KEY (season_id) REFERENCES seasons (id) ON DELETE CASCADE,
    FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_matches_user_created ON matches (user_id, created_at DESC);

-- 11. 机甲升级/升星/芯片装卸日志
CREATE TABLE IF NOT EXISTS upgrade_logs (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id       INTEGER NOT NULL,
    mecha_id      TEXT    NOT NULL,
    action_type   TEXT    NOT NULL,
    from_value    TEXT    NOT NULL DEFAULT '',
    to_value      TEXT    NOT NULL DEFAULT '',
    credits_spent INTEGER NOT NULL DEFAULT 0,
    alloy_spent   INTEGER NOT NULL DEFAULT 0,
    shards_spent  INTEGER NOT NULL DEFAULT 0,
    detail_json   TEXT    NOT NULL DEFAULT '{}',
    created_at    INTEGER NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_upgrade_logs_user ON upgrade_logs (user_id, created_at DESC);

-- 12. 货币与碎片不可变账本（审计每一笔收入与支出）
CREATE TABLE IF NOT EXISTS currency_ledger (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id       INTEGER NOT NULL,
    currency      TEXT    NOT NULL,
    delta         INTEGER NOT NULL,
    balance_after INTEGER NOT NULL,
    reason        TEXT    NOT NULL,
    ref_id        TEXT    NOT NULL DEFAULT '',
    created_at    INTEGER NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_currency_ledger_user ON currency_ledger (user_id, created_at DESC);

-- 13. 题目掌握度与作答历史状态表
CREATE TABLE IF NOT EXISTS quiz_questions_state (
    user_id           INTEGER NOT NULL,
    question_id       TEXT    NOT NULL,
    times_seen        INTEGER NOT NULL DEFAULT 0,
    times_correct     INTEGER NOT NULL DEFAULT 0,
    first_try_correct INTEGER NOT NULL DEFAULT 0,
    last_seen_at      INTEGER NOT NULL DEFAULT 0,
    last_wrong_at     INTEGER NOT NULL DEFAULT 0,
    mastery_level     INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (user_id, question_id),
    FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
);

-- 14. 服务端签发答题实例表（含 quiz_attempt_id、issued_at_ms、随机打乱选项、动态参数答案、防乱选校验）
CREATE TABLE IF NOT EXISTS quiz_attempts (
    id                       TEXT    PRIMARY KEY,
    user_id                  INTEGER NOT NULL,
    question_id              TEXT    NOT NULL,
    grade                    TEXT    NOT NULL,
    subject                  TEXT    NOT NULL,
    difficulty               TEXT    NOT NULL,
    question_type            TEXT    NOT NULL,
    prompt_rendered          TEXT    NOT NULL,
    options_json             TEXT    NOT NULL DEFAULT '[]',
    shuffled_order_json      TEXT    NOT NULL DEFAULT '[]',
    expected_answer          TEXT    NOT NULL,
    explanation_rendered     TEXT    NOT NULL,
    min_think_ms             INTEGER NOT NULL DEFAULT 2500,
    issued_at_ms             INTEGER NOT NULL,
    submitted_at_ms          INTEGER NOT NULL DEFAULT 0,
    attempt_count            INTEGER NOT NULL DEFAULT 0,
    status                   TEXT    NOT NULL DEFAULT 'issued',
    first_try_correct        INTEGER NOT NULL DEFAULT 0 CHECK (first_try_correct IN (0, 1)),
    set_id                   TEXT    NOT NULL DEFAULT '',
    set_index                INTEGER NOT NULL DEFAULT 0,
    last_slot_index          INTEGER NOT NULL DEFAULT -1,
    credits_awarded          INTEGER NOT NULL DEFAULT 0,
    alloy_awarded            INTEGER NOT NULL DEFAULT 0,
    reward_multiplier        REAL    NOT NULL DEFAULT 1.0,
    explanation_unlock_at_ms INTEGER NOT NULL DEFAULT 0,
    created_at               INTEGER NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_quiz_attempts_user_status ON quiz_attempts (user_id, status, created_at DESC);

-- 15. 错题回炉队列（间隔 3~5 题自动重新调度）
CREATE TABLE IF NOT EXISTS quiz_wrong_queue (
    id                    INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id               INTEGER NOT NULL,
    question_id           TEXT    NOT NULL,
    subject               TEXT    NOT NULL,
    due_after_n_questions INTEGER NOT NULL DEFAULT 3,
    remaining_gap         INTEGER NOT NULL DEFAULT 3,
    requeued_count        INTEGER NOT NULL DEFAULT 0,
    created_at            INTEGER NOT NULL,
    UNIQUE (user_id, question_id),
    FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_quiz_wrong_queue_due ON quiz_wrong_queue (user_id, remaining_gap);

-- 16. 5 题一组空投补给宝箱（黄金/白银/青铜/安慰合金）
CREATE TABLE IF NOT EXISTS supply_chests (
    id                INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id           INTEGER NOT NULL,
    set_id            TEXT    NOT NULL,
    tier              TEXT    NOT NULL,
    first_try_correct INTEGER NOT NULL DEFAULT 0,
    set_size          INTEGER NOT NULL DEFAULT 5,
    tickets           INTEGER NOT NULL DEFAULT 0,
    crystals          INTEGER NOT NULL DEFAULT 0,
    credits           INTEGER NOT NULL DEFAULT 0,
    alloy             INTEGER NOT NULL DEFAULT 0,
    opened            INTEGER NOT NULL DEFAULT 0 CHECK (opened IN (0, 1)),
    opened_at         INTEGER NOT NULL DEFAULT 0,
    created_at        INTEGER NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_supply_chests_user_open ON supply_chests (user_id, opened, created_at DESC);

-- 17. 玩家每日答题护眼限额、分组进度与防盲点状态表
CREATE TABLE IF NOT EXISTS user_daily_quiz (
    user_id                       INTEGER NOT NULL,
    day_key                       TEXT    NOT NULL,
    answered_count                INTEGER NOT NULL DEFAULT 0,
    correct_count                 INTEGER NOT NULL DEFAULT 0,
    first_try_correct_count       INTEGER NOT NULL DEFAULT 0,
    current_set_id                TEXT    NOT NULL DEFAULT '',
    current_set_progress          INTEGER NOT NULL DEFAULT 0,
    current_set_first_try_correct INTEGER NOT NULL DEFAULT 0,
    consecutive_wrong             INTEGER NOT NULL DEFAULT 0,
    cooldown_until_ms             INTEGER NOT NULL DEFAULT 0,
    same_slot_last                INTEGER NOT NULL DEFAULT -1,
    same_slot_streak              INTEGER NOT NULL DEFAULT 0,
    recent_fast_json              TEXT    NOT NULL DEFAULT '[]',
    downgrade_remaining           INTEGER NOT NULL DEFAULT 0,
    updated_at                    INTEGER NOT NULL,
    PRIMARY KEY (user_id, day_key),
    FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
);
