package match

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"database/sql"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"owland/server/internal/catalog"
	"owland/server/internal/db"
	"owland/server/internal/progression"
	"owland/server/internal/roster"
)

var (
	ErrInvalidInput         = errors.New("对局参数不合法")
	ErrMechaNotOwned        = errors.New("尚未拥有所选出战机甲")
	ErrInvalidMecha         = errors.New("对手或出战机甲配置不存在")
	ErrMatchNotFound        = errors.New("对局记录不存在")
	ErrInvalidTicket          = errors.New("对局票据校验失败")
	ErrMatchAlreadyFinished   = errors.New("该对局已核销结算，禁止重复提交")
	ErrTicketExpired          = errors.New("对局票据已过期")
	ErrTooFastFinish          = errors.New("对局真实耗时不足 10 秒，疑似异常上报")
	ErrStatsOutOfBounds       = errors.New("战报数值超出合理安全上界")
	ErrInsufficientBattleFuel = errors.New("出击燃料不足，先去做题充能吧！")
)

const (
	DefaultTicketTTL        = 15 * time.Minute
	DefaultMinWallElapsedMs = 10_000 // 真实挂钟流逝 >= 10s（兼容 1.5x 倍速）
	MaxDurationSec          = 120.0
	MinDurationSec          = 10.0
	MaxParriesPerMatch      = 60
	MaxDamagePerMatch       = 50_000
	MaxComboPerMatch        = 100
	MaxUltsPerMatch         = 10
	MaxArmorBreaksPerMatch  = 30
)

type StartRequest struct {
	P1MechaID string `json:"p1MechaId"`
	P2MechaID string `json:"p2MechaId"`
	P2Level   int    `json:"p2Level,omitempty"`
	P2Star    int    `json:"p2Star,omitempty"`
}

type StartResponse struct {
	MatchID                   int64                       `json:"matchId"`
	MatchTicket               string                      `json:"matchTicket"`
	Seed                      int64                       `json:"seed"`
	SeasonID                  string                      `json:"seasonId"`
	P1MechaID                 string                      `json:"p1MechaId"`
	P2MechaID                 string                      `json:"p2MechaId"`
	P1Level                   int                         `json:"p1Level"`
	P1Star                    int                         `json:"p1Star"`
	P1CombatModifiers         progression.CombatModifiers `json:"p1CombatModifiers"`
	P2CombatModifiers         progression.CombatModifiers `json:"p2CombatModifiers"`
	AllMatchesFullStatsActive bool                        `json:"allMatchesFullStatsActive"`
	AllMatchesRanked          bool                        `json:"allMatchesRanked"`
	ExpiresAtMs               int64                       `json:"expiresAtMs"`
	BattleFuel                int                         `json:"battleFuel"`
	MaxBattleFuel             int                         `json:"maxBattleFuel"`
	BattleFuelProgress        int                         `json:"battleFuelProgress"`
	QuestionsPerBattle        int                         `json:"questionsPerBattle"`
}

type FinishRequest struct {
	MatchID          int64           `json:"matchId"`
	MatchTicket      string          `json:"matchTicket"`
	WinnerSlot       string          `json:"winnerSlot"` // "p1" | "p2"
	Reason           string          `json:"reason"`     // "ko" | "timeout"
	DurationSec      float64         `json:"durationSec"`
	TotalParries     int             `json:"totalParries"`
	TotalDamageDealt int             `json:"totalDamageDealt"`
	MaxCombo         int             `json:"maxCombo"`
	UltsUsed         int             `json:"ultsUsed"`
	ArmorBreaks      int             `json:"armorBreaks"`
	Stats            json.RawMessage `json:"stats,omitempty"`
}

type SeasonStatsSnapshot struct {
	SeasonID         string  `json:"seasonId"`
	Rating           int     `json:"rating"`
	PeakRating       int     `json:"peakRating"`
	Wins             int     `json:"wins"`
	Losses           int     `json:"losses"`
	MatchesPlayed    int     `json:"matchesPlayed"`
	WinRate          float64 `json:"winRate"`
	CurrentWinStreak int     `json:"currentWinStreak"`
	BestWinStreak    int     `json:"bestWinStreak"`
	TotalParries     int     `json:"totalParries"`
	TotalDamageDealt int     `json:"totalDamageDealt"`
}

type FinishResponse struct {
	MatchID                   int64                      `json:"matchId"`
	SeasonID                  string                     `json:"seasonId"`
	P1MechaID                 string                     `json:"p1MechaId"`
	P2MechaID                 string                     `json:"p2MechaId"`
	WinnerSlot                string                     `json:"winnerSlot"`
	UserWon                   bool                       `json:"userWon"`
	Reason                    string                     `json:"reason"`
	DurationSec               float64                    `json:"durationSec"`
	CreditsReward             int                        `json:"creditsReward"`
	AlloyReward               int                        `json:"alloyReward"`
	RatingBefore              int                        `json:"ratingBefore"`
	RatingAfter               int                        `json:"ratingAfter"`
	RatingDelta               int                        `json:"ratingDelta"`
	AllMatchesFullStatsActive bool                       `json:"allMatchesFullStatsActive"`
	AllMatchesRanked          bool                       `json:"allMatchesRanked"`
	Wallet                    progression.WalletSnapshot `json:"wallet"`
	SeasonStats               SeasonStatsSnapshot        `json:"seasonStats"`
}

type Service struct {
	sqlDB            *sql.DB
	catalog          *catalog.Store
	TicketTTL        time.Duration
	MinWallElapsedMs int64
	Now              func() time.Time
}

func NewService(sqlDB *sql.DB, cat *catalog.Store) *Service {
	_ = EnsureSchema(context.Background(), sqlDB)
	return &Service{
		sqlDB:            sqlDB,
		catalog:          cat,
		TicketTTL:        DefaultTicketTTL,
		MinWallElapsedMs: DefaultMinWallElapsedMs,
		Now:              time.Now,
	}
}

// EnsureSchema 幂等补齐对局防重放票据列、赛季累计弹反/伤害列以及生涯胜负列。
func EnsureSchema(ctx context.Context, sqlDB *sql.DB) error {
	if sqlDB == nil {
		return nil
	}
	if err := roster.EnsureSchema(ctx, sqlDB); err != nil {
		return err
	}

	cols := []struct {
		table string
		col   string
		ddl   string
	}{
		{"matches", "status", "ALTER TABLE matches ADD COLUMN status TEXT NOT NULL DEFAULT 'finished'"},
		{"matches", "ticket_hash", "ALTER TABLE matches ADD COLUMN ticket_hash TEXT NOT NULL DEFAULT ''"},
		{"matches", "started_at_ms", "ALTER TABLE matches ADD COLUMN started_at_ms INTEGER NOT NULL DEFAULT 0"},
		{"matches", "expires_at_ms", "ALTER TABLE matches ADD COLUMN expires_at_ms INTEGER NOT NULL DEFAULT 0"},
		{"matches", "finished_at_ms", "ALTER TABLE matches ADD COLUMN finished_at_ms INTEGER NOT NULL DEFAULT 0"},
		{"matches", "p1_modifiers_json", "ALTER TABLE matches ADD COLUMN p1_modifiers_json TEXT NOT NULL DEFAULT '{}'"},
		{"matches", "p2_modifiers_json", "ALTER TABLE matches ADD COLUMN p2_modifiers_json TEXT NOT NULL DEFAULT '{}'"},
		{"matches", "total_parries", "ALTER TABLE matches ADD COLUMN total_parries INTEGER NOT NULL DEFAULT 0"},
		{"matches", "total_damage_dealt", "ALTER TABLE matches ADD COLUMN total_damage_dealt INTEGER NOT NULL DEFAULT 0"},
		{"season_stats", "total_parries", "ALTER TABLE season_stats ADD COLUMN total_parries INTEGER NOT NULL DEFAULT 0"},
		{"season_stats", "total_damage_dealt", "ALTER TABLE season_stats ADD COLUMN total_damage_dealt INTEGER NOT NULL DEFAULT 0"},
	}
	for _, c := range cols {
		has, err := tableHasColumn(ctx, sqlDB, c.table, c.col)
		if err != nil {
			return err
		}
		if !has {
			if _, err := sqlDB.ExecContext(ctx, c.ddl); err != nil {
				return fmt.Errorf("add column %s.%s: %w", c.table, c.col, err)
			}
		}
	}

	indexes := []string{
		`CREATE UNIQUE INDEX IF NOT EXISTS idx_matches_ticket_hash_unique ON matches (ticket_hash) WHERE ticket_hash != ''`,
		`CREATE INDEX IF NOT EXISTS idx_matches_user_status ON matches (user_id, status, created_at DESC)`,
	}
	for _, ddl := range indexes {
		if _, err := sqlDB.ExecContext(ctx, ddl); err != nil {
			return fmt.Errorf("create match index: %w", err)
		}
	}
	return nil
}

// HashTicket 对 32B 随机对局票据执行 SHA-256 摘要，数据库仅落盘哈希值。
func HashTicket(raw string) string {
	sum := sha256.Sum256([]byte(raw))
	return hex.EncodeToString(sum[:])
}

func generateMatchTicket() (raw string, hash string, err error) {
	buf := make([]byte, 32)
	if _, err := rand.Read(buf); err != nil {
		return "", "", fmt.Errorf("generate match ticket: %w", err)
	}
	raw = hex.EncodeToString(buf)
	return raw, HashTicket(raw), nil
}

func generateSeed() int64 {
	var b [8]byte
	if _, err := rand.Read(b[:]); err != nil {
		return time.Now().UnixNano() & 0x7fffffff
	}
	v := int64(binary.LittleEndian.Uint64(b[:]) & 0x7fffffff)
	if v == 0 {
		return 1
	}
	return v
}

// Start 开启一场 100% 全属性生效且统一入榜的对局，签发一次性 32B 防重放 ticket（仅落盘 SHA-256）。
func (s *Service) Start(ctx context.Context, userID int64, req StartRequest) (*StartResponse, error) {
	snap := s.catalog.Snapshot()
	prog := snap.Progression

	p1ID := strings.TrimSpace(req.P1MechaID)
	if p1ID == "" {
		activeID, err := s.resolveActiveMechaID(ctx, userID, prog.StarterKit.MechaID)
		if err != nil {
			return nil, err
		}
		p1ID = activeID
	}
	if _, ok := snap.Mechas.Mechas[p1ID]; !ok {
		return nil, fmt.Errorf("%w: p1MechaId=%s", ErrInvalidMecha, p1ID)
	}

	p2ID := strings.TrimSpace(req.P2MechaID)
	if p2ID == "" {
		p2ID = snap.Mechas.DefaultP2MechaID
		if p2ID == "" {
			p2ID = "ronin"
		}
	}
	if _, ok := snap.Mechas.Mechas[p2ID]; !ok {
		return nil, fmt.Errorf("%w: p2MechaId=%s", ErrInvalidMecha, p2ID)
	}

	now := s.Now()
	nowMs := now.UnixMilli()
	ttl := s.TicketTTL
	if ttl <= 0 {
		ttl = DefaultTicketTTL
	}
	expiresAtMs := now.Add(ttl).UnixMilli()

	season, err := db.EnsureActiveSeason(ctx, s.sqlDB, now, prog.Season.DurationDays)
	if err != nil {
		return nil, fmt.Errorf("ensure active season: %w", err)
	}

	rawTicket, ticketHash, err := generateMatchTicket()
	if err != nil {
		return nil, err
	}
	seed := generateSeed()
	fuelCfg := prog.Rules.NormalizedBattleFuel()

	tx, err := s.sqlDB.BeginTx(ctx, nil)
	if err != nil {
		return nil, fmt.Errorf("begin start match tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	// 在事务内读取出战机甲快照，确保并发升级时战斗倍率一致
	var p1Level, p1Star int
	var chip1, chip2 string
	err = tx.QueryRowContext(ctx, `
		SELECT level, star, chip_slot_1, chip_slot_2
		FROM user_mechas
		WHERE user_id = ? AND mecha_id = ?
	`, userID, p1ID).Scan(&p1Level, &p1Star, &chip1, &chip2)
	if err == sql.ErrNoRows {
		return nil, ErrMechaNotOwned
	}
	if err != nil {
		return nil, fmt.Errorf("query owned p1 mecha: %w", err)
	}
	p1Mods := progression.ComputeCombatModifiers(prog, p1Level, p1Star, []string{chip1, chip2})
	p2Lv := req.P2Level
	if p2Lv <= 0 {
		p2Lv = 1
	}
	p2St := req.P2Star
	if p2St < 0 {
		p2St = 0
	}
	p2Mods := progression.ComputeCombatModifiers(prog, p2Lv, p2St, nil)
	p1ModJSON, _ := json.Marshal(p1Mods)
	p2ModJSON, _ := json.Marshal(p2Mods)

	// 原子扣除 1 格出击燃料（严禁未答题无限免费开战）
	deductRes, err := tx.ExecContext(ctx, `
		UPDATE wallets
		SET battle_fuel = battle_fuel - 1, updated_at = ?
		WHERE user_id = ? AND battle_fuel >= 1
	`, nowMs, userID)
	if err != nil {
		return nil, fmt.Errorf("deduct battle fuel: %w", err)
	}
	deducted, err := deductRes.RowsAffected()
	if err != nil {
		return nil, fmt.Errorf("fuel rows affected: %w", err)
	}
	if deducted != 1 {
		return nil, fmt.Errorf("%w（每答对 %d 题补充 1 格）", ErrInsufficientBattleFuel, fuelCfg.QuestionsPerBattle)
	}

	var fuelAfter, fuelProgress int
	if err := tx.QueryRowContext(ctx, `
		SELECT battle_fuel, battle_fuel_progress FROM wallets WHERE user_id = ?
	`, userID).Scan(&fuelAfter, &fuelProgress); err != nil {
		return nil, fmt.Errorf("query fuel after deduct: %w", err)
	}

	res, err := tx.ExecContext(ctx, `
		INSERT INTO matches (
			season_id, user_id, p1_mecha_id, p2_mecha_id, p1_level, p1_star,
			winner_slot, user_won, reason, duration_sec, seed,
			rating_before, rating_after, rating_delta, credits_reward, alloy_reward,
			stats_json, created_at, status, ticket_hash, started_at_ms, expires_at_ms,
			finished_at_ms, p1_modifiers_json, p2_modifiers_json, total_parries, total_damage_dealt
		)
		VALUES (?, ?, ?, ?, ?, ?, '', 0, 'pending', 0, ?, 0, 0, 0, 0, 0, '{}', ?, 'pending', ?, ?, ?, 0, ?, ?, 0, 0)
	`, season.ID, userID, p1ID, p2ID, p1Level, p1Star, seed, nowMs, ticketHash, nowMs, expiresAtMs, string(p1ModJSON), string(p2ModJSON))
	if err != nil {
		return nil, fmt.Errorf("insert pending match: %w", err)
	}
	matchID, err := res.LastInsertId()
	if err != nil {
		return nil, fmt.Errorf("get match id: %w", err)
	}

	if _, err := tx.ExecContext(ctx, `
		INSERT INTO currency_ledger (user_id, currency, delta, balance_after, reason, ref_id, created_at)
		VALUES (?, 'battle_fuel', -1, ?, 'match_start', ?, ?)
	`, userID, fuelAfter, fmt.Sprintf("match:%d", matchID), nowMs); err != nil {
		return nil, fmt.Errorf("insert battle_fuel ledger: %w", err)
	}

	if err := tx.Commit(); err != nil {
		return nil, fmt.Errorf("commit start match tx: %w", err)
	}

	return &StartResponse{
		MatchID:                   matchID,
		MatchTicket:               rawTicket,
		Seed:                      seed,
		SeasonID:                  season.ID,
		P1MechaID:                 p1ID,
		P2MechaID:                 p2ID,
		P1Level:                   p1Level,
		P1Star:                    p1Star,
		P1CombatModifiers:         p1Mods,
		P2CombatModifiers:         p2Mods,
		AllMatchesFullStatsActive: true,
		AllMatchesRanked:          true,
		ExpiresAtMs:               expiresAtMs,
		BattleFuel:                fuelAfter,
		MaxBattleFuel:             fuelCfg.MaxFuel,
		BattleFuelProgress:        fuelProgress,
		QuestionsPerBattle:        fuelCfg.QuestionsPerBattle,
	}, nil
}

// Finish 一次性核销 matchTicket（RowsAffected==1 防重放）、校验真实耗时 >= 10s 与战报上界，
// 原子发放温和对局奖励、无条件写入赛季榜统计与机甲生涯胜负，并记录不可变货币账本。
func (s *Service) Finish(ctx context.Context, userID int64, req FinishRequest) (*FinishResponse, error) {
	if req.MatchID <= 0 || strings.TrimSpace(req.MatchTicket) == "" {
		return nil, fmt.Errorf("%w: 缺少 matchId 或 matchTicket", ErrInvalidInput)
	}
	winnerSlot := strings.ToLower(strings.TrimSpace(req.WinnerSlot))
	if winnerSlot != "p1" && winnerSlot != "p2" {
		return nil, fmt.Errorf("%w: winnerSlot 必须为 p1 或 p2", ErrInvalidInput)
	}
	reason := strings.ToLower(strings.TrimSpace(req.Reason))
	if reason != "ko" && reason != "timeout" {
		return nil, fmt.Errorf("%w: reason 必须为 ko 或 timeout", ErrInvalidInput)
	}

	if req.DurationSec < MinDurationSec || req.DurationSec > MaxDurationSec {
		return nil, fmt.Errorf("%w: 对局时长 %.2fs 超出 [%v, %v]", ErrStatsOutOfBounds, req.DurationSec, MinDurationSec, MaxDurationSec)
	}
	if req.TotalParries < 0 || req.TotalParries > MaxParriesPerMatch {
		return nil, fmt.Errorf("%w: 弹反次数 %d 超出上界", ErrStatsOutOfBounds, req.TotalParries)
	}
	if req.TotalDamageDealt < 0 || req.TotalDamageDealt > MaxDamagePerMatch {
		return nil, fmt.Errorf("%w: 伤害量 %d 超出上界", ErrStatsOutOfBounds, req.TotalDamageDealt)
	}
	if req.MaxCombo < 0 || req.MaxCombo > MaxComboPerMatch ||
		req.UltsUsed < 0 || req.UltsUsed > MaxUltsPerMatch ||
		req.ArmorBreaks < 0 || req.ArmorBreaks > MaxArmorBreaksPerMatch {
		return nil, fmt.Errorf("%w: 战报统计字段越界", ErrStatsOutOfBounds)
	}

	snap := s.catalog.Snapshot()
	seasonCfg := snap.Progression.Season
	nowMs := s.Now().UnixMilli()
	providedHash := HashTicket(strings.TrimSpace(req.MatchTicket))

	tx, err := s.sqlDB.BeginTx(ctx, nil)
	if err != nil {
		return nil, fmt.Errorf("begin finish match tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	var seasonID, p1MechaID, p2MechaID, status, storedHash string
	var startedAtMs, expiresAtMs int64
	err = tx.QueryRowContext(ctx, `
		SELECT season_id, p1_mecha_id, p2_mecha_id, status, ticket_hash, started_at_ms, expires_at_ms
		FROM matches
		WHERE id = ? AND user_id = ?
	`, req.MatchID, userID).Scan(&seasonID, &p1MechaID, &p2MechaID, &status, &storedHash, &startedAtMs, &expiresAtMs)
	if err == sql.ErrNoRows {
		return nil, ErrMatchNotFound
	}
	if err != nil {
		return nil, fmt.Errorf("query match: %w", err)
	}

	if status != "pending" {
		return nil, ErrMatchAlreadyFinished
	}
	if storedHash == "" || subtle.ConstantTimeCompare([]byte(providedHash), []byte(storedHash)) != 1 {
		return nil, ErrInvalidTicket
	}
	if expiresAtMs > 0 && nowMs > expiresAtMs {
		_, _ = tx.ExecContext(ctx, `UPDATE matches SET status = 'expired' WHERE id = ? AND status = 'pending'`, req.MatchID)
		_ = tx.Commit()
		return nil, ErrTicketExpired
	}
	if nowMs-startedAtMs < s.MinWallElapsedMs {
		return nil, ErrTooFastFinish
	}

	userWon := winnerSlot == "p1"
	userWonInt := 0
	creditsReward := seasonCfg.MatchCreditsLos
	alloyReward := seasonCfg.MatchAlloyLoss
	ratingDelta := seasonCfg.LossDeltaBase
	ledgerReason := "match_loss"
	if userWon {
		userWonInt = 1
		creditsReward = seasonCfg.MatchCreditsWin
		alloyReward = seasonCfg.MatchAlloyWin
		ratingDelta = seasonCfg.WinDeltaBase
		ledgerReason = "match_win"
	}

	// 读取或初始化本赛季统计
	initRating := seasonCfg.InitialRating
	if initRating <= 0 {
		initRating = 1000
	}
	minRating := seasonCfg.MinRating
	if minRating <= 0 {
		minRating = 800
	}

	var curRating, peakRating, wins, losses, matchesPlayed, winStreak, bestWinStreak, totalParries, totalDamage int
	err = tx.QueryRowContext(ctx, `
		SELECT rating, peak_rating, wins, losses, matches_played, win_streak, best_win_streak, total_parries, total_damage_dealt
		FROM season_stats
		WHERE season_id = ? AND user_id = ?
	`, seasonID, userID).Scan(&curRating, &peakRating, &wins, &losses, &matchesPlayed, &winStreak, &bestWinStreak, &totalParries, &totalDamage)
	if err == sql.ErrNoRows {
		curRating = initRating
		peakRating = initRating
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO season_stats (season_id, user_id, rating, peak_rating, wins, losses, matches_played, win_streak, best_win_streak, total_parries, total_damage_dealt, updated_at)
			VALUES (?, ?, ?, ?, 0, 0, 0, 0, 0, 0, 0, ?)
		`, seasonID, userID, initRating, initRating, nowMs); err != nil {
			return nil, fmt.Errorf("init season_stats: %w", err)
		}
	} else if err != nil {
		return nil, fmt.Errorf("query season_stats: %w", err)
	}

	ratingBefore := curRating
	ratingAfter := curRating + ratingDelta
	if ratingAfter < minRating {
		ratingAfter = minRating
	}
	actualDelta := ratingAfter - ratingBefore
	if ratingAfter > peakRating {
		peakRating = ratingAfter
	}

	matchesPlayed++
	if userWon {
		wins++
		winStreak++
		if winStreak > bestWinStreak {
			bestWinStreak = winStreak
		}
	} else {
		losses++
		winStreak = 0
	}
	totalParries += req.TotalParries
	totalDamage += req.TotalDamageDealt

	statsStr := "{}"
	if len(req.Stats) > 0 && json.Valid(req.Stats) {
		statsStr = string(req.Stats)
	} else {
		raw, _ := json.Marshal(map[string]any{
			"totalParries":     req.TotalParries,
			"totalDamageDealt": req.TotalDamageDealt,
			"maxCombo":         req.MaxCombo,
			"ultsUsed":         req.UltsUsed,
			"armorBreaks":      req.ArmorBreaks,
		})
		statsStr = string(raw)
	}

	// 一次性原子核销 matchTicket（RowsAffected == 1 防并发重放！）
	updRes, err := tx.ExecContext(ctx, `
		UPDATE matches
		SET status = 'finished',
		    winner_slot = ?,
		    user_won = ?,
		    reason = ?,
		    duration_sec = ?,
		    rating_before = ?,
		    rating_after = ?,
		    rating_delta = ?,
		    credits_reward = ?,
		    alloy_reward = ?,
		    total_parries = ?,
		    total_damage_dealt = ?,
		    stats_json = ?,
		    finished_at_ms = ?
		WHERE id = ? AND user_id = ? AND ticket_hash = ? AND status = 'pending'
	`, winnerSlot, userWonInt, reason, req.DurationSec, ratingBefore, ratingAfter, actualDelta,
		creditsReward, alloyReward, req.TotalParries, req.TotalDamageDealt, statsStr, nowMs,
		req.MatchID, userID, storedHash)
	if err != nil {
		return nil, fmt.Errorf("consume match ticket: %w", err)
	}
	affected, err := updRes.RowsAffected()
	if err != nil {
		return nil, fmt.Errorf("rows affected: %w", err)
	}
	if affected != 1 {
		return nil, ErrMatchAlreadyFinished
	}

	// 无条件更新赛季榜统计（allMatchesRanked = true）
	if _, err := tx.ExecContext(ctx, `
		UPDATE season_stats
		SET rating = ?,
		    peak_rating = ?,
		    wins = ?,
		    losses = ?,
		    matches_played = ?,
		    win_streak = ?,
		    best_win_streak = ?,
		    total_parries = ?,
		    total_damage_dealt = ?,
		    updated_at = ?
		WHERE season_id = ? AND user_id = ?
	`, ratingAfter, peakRating, wins, losses, matchesPlayed, winStreak, bestWinStreak, totalParries, totalDamage, nowMs, seasonID, userID); err != nil {
		return nil, fmt.Errorf("update season_stats: %w", err)
	}

	// 更新出战机甲生涯胜负
	if userWon {
		if _, err := tx.ExecContext(ctx, `
			UPDATE user_mechas SET total_wins = total_wins + 1, updated_at = ? WHERE user_id = ? AND mecha_id = ?
		`, nowMs, userID, p1MechaID); err != nil {
			return nil, fmt.Errorf("update user_mechas total_wins: %w", err)
		}
	} else {
		if _, err := tx.ExecContext(ctx, `
			UPDATE user_mechas SET total_losses = total_losses + 1, updated_at = ? WHERE user_id = ? AND mecha_id = ?
		`, nowMs, userID, p1MechaID); err != nil {
			return nil, fmt.Errorf("update user_mechas total_losses: %w", err)
		}
	}

	// 发放温和对局奖励并写不可变账本
	var w progression.WalletSnapshot
	if err := tx.QueryRowContext(ctx, `
		SELECT credits, alloy, crystals, tickets, battle_fuel, battle_fuel_progress FROM wallets WHERE user_id = ?
	`, userID).Scan(&w.Credits, &w.Alloy, &w.Crystals, &w.Tickets, &w.BattleFuel, &w.BattleFuelProgress); err != nil {
		return nil, fmt.Errorf("query wallet: %w", err)
	}
	fuelCfg := snap.Progression.Rules.NormalizedBattleFuel()
	w.MaxBattleFuel = fuelCfg.MaxFuel
	w.QuestionsPerBattle = fuelCfg.QuestionsPerBattle
	w.Credits += creditsReward
	w.Alloy += alloyReward
	if _, err := tx.ExecContext(ctx, `
		UPDATE wallets SET credits = ?, alloy = ?, updated_at = ? WHERE user_id = ?
	`, w.Credits, w.Alloy, nowMs, userID); err != nil {
		return nil, fmt.Errorf("credit match reward: %w", err)
	}

	refID := fmt.Sprintf("match:%d", req.MatchID)
	if creditsReward > 0 {
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO currency_ledger (user_id, currency, delta, balance_after, reason, ref_id, created_at)
			VALUES (?, 'credits', ?, ?, ?, ?, ?)
		`, userID, creditsReward, w.Credits, ledgerReason, refID, nowMs); err != nil {
			return nil, fmt.Errorf("insert credits ledger: %w", err)
		}
	}
	if alloyReward > 0 {
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO currency_ledger (user_id, currency, delta, balance_after, reason, ref_id, created_at)
			VALUES (?, 'alloy', ?, ?, ?, ?, ?)
		`, userID, alloyReward, w.Alloy, ledgerReason, refID, nowMs); err != nil {
			return nil, fmt.Errorf("insert alloy ledger: %w", err)
		}
	}

	if err := tx.Commit(); err != nil {
		return nil, fmt.Errorf("commit finish match tx: %w", err)
	}

	winRate := 0.0
	if matchesPlayed > 0 {
		winRate = float64(wins) / float64(matchesPlayed)
	}

	return &FinishResponse{
		MatchID:                   req.MatchID,
		SeasonID:                  seasonID,
		P1MechaID:                 p1MechaID,
		P2MechaID:                 p2MechaID,
		WinnerSlot:                winnerSlot,
		UserWon:                   userWon,
		Reason:                    reason,
		DurationSec:               req.DurationSec,
		CreditsReward:             creditsReward,
		AlloyReward:               alloyReward,
		RatingBefore:              ratingBefore,
		RatingAfter:               ratingAfter,
		RatingDelta:               actualDelta,
		AllMatchesFullStatsActive: true,
		AllMatchesRanked:          true,
		Wallet:                    w,
		SeasonStats: SeasonStatsSnapshot{
			SeasonID:         seasonID,
			Rating:           ratingAfter,
			PeakRating:       peakRating,
			Wins:             wins,
			Losses:           losses,
			MatchesPlayed:    matchesPlayed,
			WinRate:          winRate,
			CurrentWinStreak: winStreak,
			BestWinStreak:    bestWinStreak,
			TotalParries:     totalParries,
			TotalDamageDealt: totalDamage,
		},
	}, nil
}

func (s *Service) resolveActiveMechaID(ctx context.Context, userID int64, fallback string) (string, error) {
	var active string
	if err := s.sqlDB.QueryRowContext(ctx, `SELECT active_mecha_id FROM users WHERE id = ?`, userID).Scan(&active); err == nil && active != "" {
		return active, nil
	}
	var equipped string
	if err := s.sqlDB.QueryRowContext(ctx, `
		SELECT mecha_id FROM user_mechas WHERE user_id = ? ORDER BY is_equipped DESC, obtained_at ASC LIMIT 1
	`, userID).Scan(&equipped); err == nil && equipped != "" {
		return equipped, nil
	}
	return fallback, nil
}

func tableHasColumn(ctx context.Context, sqlDB *sql.DB, table, column string) (bool, error) {
	rows, err := sqlDB.QueryContext(ctx, fmt.Sprintf("PRAGMA table_info(%s)", table))
	if err != nil {
		return false, fmt.Errorf("pragma table_info(%s): %w", table, err)
	}
	defer rows.Close()
	for rows.Next() {
		var cid int
		var name, colType string
		var notNull, pk int
		var dflt sql.NullString
		if err := rows.Scan(&cid, &name, &colType, &notNull, &dflt, &pk); err != nil {
			return false, err
		}
		if strings.EqualFold(name, column) {
			return true, nil
		}
	}
	return false, rows.Err()
}
