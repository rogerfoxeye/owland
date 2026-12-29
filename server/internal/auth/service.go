package auth

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"strings"
	"time"

	"golang.org/x/crypto/bcrypt"

	"owland/server/internal/catalog"
	"owland/server/internal/config"
	"owland/server/internal/db"
)

var (
	ErrInvalidInput      = errors.New("输入参数不合法")
	ErrUsernameTaken     = errors.New("该用户名已被注册")
	ErrDisplayNameTaken  = errors.New("该机师昵称已被使用，请换一个昵称")
	ErrInvalidCredential = errors.New("用户名或密码错误")
	ErrUnauthorized      = errors.New("未登录或登录已过期")
	ErrInvalidGrade      = errors.New("所选年级不存在或暂未开放")
)

var usernameRegexp = regexp.MustCompile(`^[a-zA-Z0-9_-]{3,24}$`)

type User struct {
	ID               int64          `json:"id"`
	Username         string         `json:"username"`
	DisplayName      string         `json:"displayName"`
	RegisteredGrade  string         `json:"registeredGrade"`
	RegisteredTerm   string         `json:"registeredTerm"`
	UnitProgress     map[string]int `json:"unitProgress,omitempty"`
	Region           string         `json:"region"`
	GradeAnchorYear  int            `json:"gradeAnchorYear"`
	AutoPromoteGrade bool           `json:"autoPromoteGrade"`
	CreatedAt        int64          `json:"createdAt"`
	LastLoginAt      int64          `json:"lastLoginAt"`
}

func parseUnitProgressJSON(raw string) map[string]int {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" || trimmed == "{}" {
		return map[string]int{}
	}
	var out map[string]int
	if err := json.Unmarshal([]byte(trimmed), &out); err != nil || out == nil {
		return map[string]int{}
	}
	clean := make(map[string]int, len(out))
	for k, v := range out {
		kk := strings.TrimSpace(k)
		if kk != "" && v > 0 && v <= 100 {
			clean[kk] = v
		}
	}
	return clean
}

func sanitizeUnitProgressUpdate(base, patch map[string]int) map[string]int {
	out := make(map[string]int, len(base)+len(patch))
	for k, v := range base {
		if v > 0 && v <= 100 {
			out[k] = v
		}
	}
	for k, v := range patch {
		kk := strings.TrimSpace(k)
		if kk == "" || len(kk) > 64 {
			continue
		}
		if v <= 0 {
			delete(out, kk)
			continue
		}
		if v > 100 {
			v = 100
		}
		if len(out) >= 64 {
			if _, exists := out[kk]; !exists {
				continue
			}
		}
		out[kk] = v
	}
	return out
}

type Wallet struct {
	Credits            int `json:"credits"`
	Alloy              int `json:"alloy"`
	Crystals           int `json:"crystals"`
	Tickets            int `json:"tickets"`
	BattleFuel         int `json:"battleFuel"`
	MaxBattleFuel      int `json:"maxBattleFuel"`
	BattleFuelProgress int `json:"battleFuelProgress"`
	QuestionsPerBattle int `json:"questionsPerBattle"`
}

type UserMecha struct {
	MechaID    string `json:"mechaId"`
	Level      int    `json:"level"`
	Star       int    `json:"star"`
	Shards     int    `json:"shards"`
	ChipSlot1  string `json:"chipSlot1"`
	ChipSlot2  string `json:"chipSlot2"`
	IsEquipped bool   `json:"isEquipped"`
}

type RegisterRequest struct {
	Username         string `json:"username"`
	Password         string `json:"password"`
	DisplayName      string `json:"displayName"`
	Grade            string `json:"grade"`
	Term             string `json:"term"`
	Region           string `json:"region"`
	AutoPromoteGrade *bool  `json:"autoPromoteGrade"`
}

type LoginRequest struct {
	Username string `json:"username"`
	Password string `json:"password"`
}

type UpdateGradeRequest struct {
	Grade            string         `json:"grade"`
	Term             string         `json:"term"`
	UnitProgress     map[string]int `json:"unitProgress"`
	Region           string         `json:"region"`
	AutoPromoteGrade *bool          `json:"autoPromoteGrade"`
}

type AuthResult struct {
	Token     string                     `json:"token"`
	ExpiresAt int64                      `json:"expiresAt"`
	User      User                       `json:"user"`
	GradeInfo catalog.EffectiveGradeInfo `json:"gradeInfo"`
	Wallet    Wallet                     `json:"wallet"`
	Mechas    []UserMecha                `json:"mechas"`
}

type MeResponse struct {
	User             User                 `json:"user"`
	EffectiveGrade   string               `json:"effectiveGrade"`
	RegisteredGrade  string               `json:"registeredGrade"`
	EffectiveTerm    string               `json:"effectiveTerm"`
	RegisteredTerm   string               `json:"registeredTerm"`
	UnitProgress     map[string]int       `json:"unitProgress"`
	GradeAnchorYear  int                  `json:"gradeAnchorYear"`
	AutoPromoteGrade bool                 `json:"autoPromoteGrade"`
	PromotedCount    int                  `json:"promotedCount"`
	NextPromoteAt    string               `json:"nextPromoteAt"`
	Region           string               `json:"region"`
	Wallet           Wallet               `json:"wallet"`
	Mechas           []UserMecha          `json:"mechas"`
	Grades           []catalog.GradeDef   `json:"grades"`
	Subjects         []catalog.SubjectDef `json:"subjects"`
	CatalogHash      string               `json:"catalogHash"`
}

type Service struct {
	sqlDB      *sql.DB
	catalog    *catalog.Store
	sessionTTL time.Duration
	bcryptCost int
	Now        func() time.Time
}

func NewService(sqlDB *sql.DB, cat *catalog.Store, sessionTTL time.Duration, bcryptCost int) *Service {
	if sessionTTL <= 0 {
		sessionTTL = config.DefaultSessionTTL
	}
	if bcryptCost < bcrypt.MinCost || bcryptCost > bcrypt.MaxCost {
		bcryptCost = 12
	}
	return &Service{
		sqlDB:      sqlDB,
		catalog:    cat,
		sessionTTL: sessionTTL,
		bcryptCost: bcryptCost,
		Now:        time.Now,
	}
}

// HashToken 对 32B 随机令牌执行 SHA-256 摘要，数据库仅落盘哈希值。
func HashToken(rawToken string) string {
	sum := sha256.Sum256([]byte(rawToken))
	return hex.EncodeToString(sum[:])
}

func generateSessionToken() (raw string, hash string, err error) {
	buf := make([]byte, 32)
	if _, err := rand.Read(buf); err != nil {
		return "", "", fmt.Errorf("generate crypto/rand session token: %w", err)
	}
	raw = hex.EncodeToString(buf)
	return raw, HashToken(raw), nil
}

// Register 注册新玩家并原子发放初始礼包（valkyrie + 1 抽卡券 + 300 信用点 + 15 强化合金 + 1 燃料，以 data/progression.json 为准）。
func (s *Service) Register(ctx context.Context, req RegisterRequest, userAgent string) (*AuthResult, error) {
	username := strings.TrimSpace(req.Username)
	if !usernameRegexp.MatchString(username) {
		return nil, fmt.Errorf("%w: 用户名须为 3~24 位字母、数字、下划线或连字符", ErrInvalidInput)
	}
	lowerUser := strings.ToLower(username)
	if lowerUser == "admin" || strings.HasPrefix(lowerUser, "admin_") {
		return nil, fmt.Errorf("%w: 该用户名为系统保留名称", ErrInvalidInput)
	}
	if len(req.Password) < 6 || len(req.Password) > 72 {
		return nil, fmt.Errorf("%w: 密码长度须为 6~72 位", ErrInvalidInput)
	}
	displayName := strings.TrimSpace(req.DisplayName)
	if displayName == "" {
		displayName = username
	}
	if len([]rune(displayName)) > 24 {
		return nil, fmt.Errorf("%w: 昵称不能超过 24 个字符", ErrInvalidInput)
	}

	snap := s.catalog.Snapshot()
	gradeID := strings.TrimSpace(req.Grade)
	if gradeID == "" {
		gradeID = snap.QuizBank.DefaultGrade
	}
	gradeDef, ok := snap.EnabledGrade(gradeID)
	if !ok {
		return nil, fmt.Errorf("%w: %s", ErrInvalidGrade, gradeID)
	}

	termID := strings.ToLower(strings.TrimSpace(req.Term))
	if termID == "" {
		termID = catalog.NormalizeTerm(snap.QuizBank.DefaultTerm)
	}
	if !catalog.IsValidTerm(termID) {
		return nil, fmt.Errorf("%w: 学期必须为 a（上学期）或 b（下学期）", ErrInvalidInput)
	}

	region := strings.TrimSpace(req.Region)
	if region == "" {
		region = gradeDef.Region
	}
	if region == "" {
		region = snap.QuizBank.DefaultRegion
	}

	autoPromote := true
	if req.AutoPromoteGrade != nil {
		autoPromote = *req.AutoPromoteGrade
	}
	autoPromoteInt := 0
	if autoPromote {
		autoPromoteInt = 1
	}

	now := s.Now()
	nowMs := now.UnixMilli()
	anchorYear := catalog.CurrentAcademicYear(now, snap.QuizBank.AcademicYear)

	pwHash, err := bcrypt.GenerateFromPassword([]byte(req.Password), s.bcryptCost)
	if err != nil {
		return nil, fmt.Errorf("hash password: %w", err)
	}

	rawToken, tokenHash, err := generateSessionToken()
	if err != nil {
		return nil, err
	}
	expiresAt := now.Add(s.sessionTTL).UnixMilli()

	season, err := db.EnsureActiveSeason(ctx, s.sqlDB, now, snap.Progression.Season.DurationDays)
	if err != nil {
		return nil, fmt.Errorf("ensure active season: %w", err)
	}

	starter := snap.Progression.StarterKit

	tx, err := s.sqlDB.BeginTx(ctx, nil)
	if err != nil {
		return nil, fmt.Errorf("begin register tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	res, err := tx.ExecContext(ctx, `
		INSERT INTO users (username, display_name, password_hash, grade, term, unit_progress_json, region, grade_anchor_year, auto_promote_grade, created_at, updated_at, last_login_at)
		VALUES (?, ?, ?, ?, ?, '{}', ?, ?, ?, ?, ?, ?)
	`, username, displayName, string(pwHash), gradeDef.ID, termID, region, anchorYear, autoPromoteInt, nowMs, nowMs, nowMs)
	if err != nil {
		if strings.Contains(err.Error(), "display_name_taken") {
			return nil, ErrDisplayNameTaken
		}
		if strings.Contains(err.Error(), "username_taken") || isUniqueConstraintErr(err) {
			return nil, ErrUsernameTaken
		}
		return nil, fmt.Errorf("insert user: %w", err)
	}
	userID, err := res.LastInsertId()
	if err != nil {
		return nil, fmt.Errorf("get user id: %w", err)
	}
	if _, err := tx.ExecContext(ctx, "INSERT INTO first_week_ssr(user_id,due_at) VALUES (?,?)", userID, now.Add(144*time.Hour).UnixMilli()); err != nil {
		return nil, fmt.Errorf("enroll first week: %w", err)
	}

	fuelCfg := snap.Progression.Rules.NormalizedBattleFuel()
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO wallets (user_id, credits, alloy, crystals, tickets, battle_fuel, battle_fuel_progress, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, 0, ?)
	`, userID, starter.Credits, starter.Alloy, starter.Crystals, starter.Tickets, fuelCfg.StarterFuel, nowMs); err != nil {
		return nil, fmt.Errorf("insert starter wallet: %w", err)
	}

	if _, err := tx.ExecContext(ctx, `
		INSERT INTO user_mechas (user_id, mecha_id, level, star, shards, chip_slot_1, chip_slot_2, is_equipped, obtained_at, updated_at)
		VALUES (?, ?, 1, 0, 0, '', '', 1, ?, ?)
	`, userID, starter.MechaID, nowMs, nowMs); err != nil {
		return nil, fmt.Errorf("insert starter mecha: %w", err)
	}

	ledgerRows := []struct {
		currency string
		amount   int
	}{
		{"credits", starter.Credits},
		{"alloy", starter.Alloy},
		{"tickets", starter.Tickets},
		{"battle_fuel", fuelCfg.StarterFuel},
	}
	if starter.Crystals > 0 {
		ledgerRows = append(ledgerRows, struct {
			currency string
			amount   int
		}{"crystals", starter.Crystals})
	}
	for _, row := range ledgerRows {
		if row.amount <= 0 {
			continue
		}
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO currency_ledger (user_id, currency, delta, balance_after, reason, ref_id, created_at)
			VALUES (?, ?, ?, ?, 'starter_kit', 'register', ?)
		`, userID, row.currency, row.amount, row.amount, nowMs); err != nil {
			return nil, fmt.Errorf("insert starter ledger %s: %w", row.currency, err)
		}
	}

	initRating := snap.Progression.Season.InitialRating
	if initRating <= 0 {
		initRating = 1000
	}
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO season_stats (season_id, user_id, rating, peak_rating, wins, losses, matches_played, win_streak, best_win_streak, updated_at)
		VALUES (?, ?, ?, ?, 0, 0, 0, 0, 0, ?)
	`, season.ID, userID, initRating, initRating, nowMs); err != nil {
		return nil, fmt.Errorf("insert initial season stats: %w", err)
	}

	if _, err := tx.ExecContext(ctx, `
		INSERT INTO sessions (token_hash, user_id, expires_at, created_at, last_seen_at, user_agent)
		VALUES (?, ?, ?, ?, ?, ?)
	`, tokenHash, userID, expiresAt, nowMs, nowMs, truncateString(userAgent, 200)); err != nil {
		return nil, fmt.Errorf("insert session: %w", err)
	}

	if err := tx.Commit(); err != nil {
		return nil, fmt.Errorf("commit register tx: %w", err)
	}

	user := User{
		ID:               userID,
		Username:         username,
		DisplayName:      displayName,
		RegisteredGrade:  gradeDef.ID,
		RegisteredTerm:   termID,
		UnitProgress:     map[string]int{},
		Region:           region,
		GradeAnchorYear:  anchorYear,
		AutoPromoteGrade: autoPromote,
		CreatedAt:        nowMs,
		LastLoginAt:      nowMs,
	}
	gradeInfo := catalog.ResolveEffectiveGrade(catalog.GradeAnchorInput{
		RegisteredGrade:  user.RegisteredGrade,
		RegisteredTerm:   user.RegisteredTerm,
		GradeAnchorYear:  user.GradeAnchorYear,
		AutoPromoteGrade: user.AutoPromoteGrade,
	}, nowMs, snap.QuizBank)

	return &AuthResult{
		Token:     rawToken,
		ExpiresAt: expiresAt,
		User:      user,
		GradeInfo: gradeInfo,
		Wallet: Wallet{
			Credits:            starter.Credits,
			Alloy:              starter.Alloy,
			Crystals:           starter.Crystals,
			Tickets:            starter.Tickets,
			BattleFuel:         fuelCfg.StarterFuel,
			MaxBattleFuel:      fuelCfg.MaxFuel,
			BattleFuelProgress: 0,
			QuestionsPerBattle: fuelCfg.QuestionsPerBattle,
		},
		Mechas: []UserMecha{
			{
				MechaID:    starter.MechaID,
				Level:      1,
				Star:       0,
				Shards:     0,
				IsEquipped: true,
			},
		},
	}, nil
}

// Login 校验账号密码并签发新会话令牌（32B 随机令牌，数据库存 SHA-256）。
func (s *Service) Login(ctx context.Context, req LoginRequest, userAgent string) (*AuthResult, error) {
	username := strings.TrimSpace(req.Username)
	if username == "" || req.Password == "" {
		return nil, ErrInvalidCredential
	}

	var u User
	var pwHash string
	var autoInt int
	var unitProgJSON string
	err := s.sqlDB.QueryRowContext(ctx, `
		SELECT id, username, display_name, password_hash, grade, term, unit_progress_json, region, grade_anchor_year, auto_promote_grade, created_at, last_login_at
		FROM users
		WHERE username = ?1 COLLATE NOCASE
		  AND (username = ?1 COLLATE BINARY
		       OR (SELECT COUNT(*) FROM users WHERE username = ?1 COLLATE NOCASE) = 1)
	`, username).Scan(
		&u.ID, &u.Username, &u.DisplayName, &pwHash,
		&u.RegisteredGrade, &u.RegisteredTerm, &unitProgJSON, &u.Region, &u.GradeAnchorYear, &autoInt,
		&u.CreatedAt, &u.LastLoginAt,
	)
	if err == sql.ErrNoRows {
		return nil, ErrInvalidCredential
	}
	if err != nil {
		return nil, fmt.Errorf("query user: %w", err)
	}
	u.RegisteredTerm = catalog.NormalizeTerm(u.RegisteredTerm)
	u.UnitProgress = parseUnitProgressJSON(unitProgJSON)
	u.AutoPromoteGrade = autoInt == 1

	if err := bcrypt.CompareHashAndPassword([]byte(pwHash), []byte(req.Password)); err != nil {
		return nil, ErrInvalidCredential
	}

	rawToken, tokenHash, err := generateSessionToken()
	if err != nil {
		return nil, err
	}
	now := s.Now()
	nowMs := now.UnixMilli()
	expiresAt := now.Add(s.sessionTTL).UnixMilli()

	tx, err := s.sqlDB.BeginTx(ctx, nil)
	if err != nil {
		return nil, fmt.Errorf("begin login tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	if _, err := tx.ExecContext(ctx, `UPDATE users SET last_login_at = ?, updated_at = ? WHERE id = ?`, nowMs, nowMs, u.ID); err != nil {
		return nil, fmt.Errorf("update last_login_at: %w", err)
	}
	if err := enrollLegacyFirstWeekTx(ctx, tx, u.ID, now); err != nil {
		return nil, fmt.Errorf("enroll legacy first week: %w", err)
	}
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO sessions (token_hash, user_id, expires_at, created_at, last_seen_at, user_agent)
		VALUES (?, ?, ?, ?, ?, ?)
	`, tokenHash, u.ID, expiresAt, nowMs, nowMs, truncateString(userAgent, 200)); err != nil {
		return nil, fmt.Errorf("insert login session: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return nil, fmt.Errorf("commit login tx: %w", err)
	}
	u.LastLoginAt = nowMs

	wallet, mechas, err := s.loadWalletAndMechas(ctx, u.ID)
	if err != nil {
		return nil, err
	}
	snap := s.catalog.Snapshot()
	gradeInfo := catalog.ResolveEffectiveGrade(catalog.GradeAnchorInput{
		RegisteredGrade:  u.RegisteredGrade,
		RegisteredTerm:   u.RegisteredTerm,
		GradeAnchorYear:  u.GradeAnchorYear,
		AutoPromoteGrade: u.AutoPromoteGrade,
	}, nowMs, snap.QuizBank)

	return &AuthResult{
		Token:     rawToken,
		ExpiresAt: expiresAt,
		User:      u,
		GradeInfo: gradeInfo,
		Wallet:    wallet,
		Mechas:    mechas,
	}, nil
}

// Logout 注销指定会话令牌。
func (s *Service) Logout(ctx context.Context, rawToken string) error {
	rawToken = strings.TrimSpace(rawToken)
	if rawToken == "" {
		return nil
	}
	_, err := s.sqlDB.ExecContext(ctx, `DELETE FROM sessions WHERE token_hash = ?`, HashToken(rawToken))
	return err
}

// Authenticate 校验会话令牌并返回对应玩家信息。
func (s *Service) Authenticate(ctx context.Context, rawToken string) (*User, error) {
	rawToken = strings.TrimSpace(rawToken)
	if rawToken == "" {
		return nil, ErrUnauthorized
	}

	nowMs := s.Now().UnixMilli()
	tokenHash := HashToken(rawToken)

	var u User
	var autoInt int
	var unitProgJSON string
	var expiresAt int64
	err := s.sqlDB.QueryRowContext(ctx, `
		SELECT u.id, u.username, u.display_name, u.grade, u.term, u.unit_progress_json, u.region, u.grade_anchor_year, u.auto_promote_grade, u.created_at, u.last_login_at, s.expires_at
		FROM sessions s
		INNER JOIN users u ON u.id = s.user_id
		WHERE s.token_hash = ?
	`, tokenHash).Scan(
		&u.ID, &u.Username, &u.DisplayName, &u.RegisteredGrade, &u.RegisteredTerm, &unitProgJSON, &u.Region,
		&u.GradeAnchorYear, &autoInt, &u.CreatedAt, &u.LastLoginAt, &expiresAt,
	)
	if err == sql.ErrNoRows {
		return nil, ErrUnauthorized
	}
	if err != nil {
		return nil, fmt.Errorf("authenticate session: %w", err)
	}
	if expiresAt <= nowMs {
		_, _ = s.sqlDB.ExecContext(ctx, `DELETE FROM sessions WHERE token_hash = ? AND expires_at <= ?`, tokenHash, nowMs)
		return nil, ErrUnauthorized
	}
	u.RegisteredTerm = catalog.NormalizeTerm(u.RegisteredTerm)
	u.UnitProgress = parseUnitProgressJSON(unitProgJSON)
	u.AutoPromoteGrade = autoInt == 1

	// 并发请求可能乱序完成，较早的请求不能缩短已续期的会话。
	result, err := s.sqlDB.ExecContext(ctx, `
		UPDATE sessions SET last_seen_at = MAX(last_seen_at, ?), expires_at = MAX(expires_at, ?)
		WHERE token_hash = ? AND expires_at > ?
	`, nowMs, nowMs+s.sessionTTL.Milliseconds(), tokenHash, nowMs)
	if err != nil {
		return nil, fmt.Errorf("renew session: %w", err)
	}
	n, err := result.RowsAffected()
	if err != nil {
		return nil, fmt.Errorf("check session renewal: %w", err)
	}
	if n == 0 {
		return nil, ErrUnauthorized
	}
	return &u, nil
}

// UpdateGrade 手动调整玩家年级/学期/单元进度/地区/自动升年级开关，同时将 grade_anchor_year 重置为当前学年。
func (s *Service) UpdateGrade(ctx context.Context, userID int64, req UpdateGradeRequest) (*User, error) {
	snap := s.catalog.Snapshot()
	var curGrade, curTerm, curUnitJSON string
	if err := s.sqlDB.QueryRowContext(ctx, `
		SELECT grade, term, unit_progress_json FROM users WHERE id = ?
	`, userID).Scan(&curGrade, &curTerm, &curUnitJSON); err != nil {
		return nil, fmt.Errorf("load current grade: %w", err)
	}

	gradeID := strings.TrimSpace(req.Grade)
	if gradeID == "" {
		gradeID = curGrade
	}
	gradeDef, ok := snap.EnabledGrade(gradeID)
	if !ok {
		return nil, fmt.Errorf("%w: %s", ErrInvalidGrade, gradeID)
	}

	termID := strings.ToLower(strings.TrimSpace(req.Term))
	if termID == "" {
		termID = catalog.NormalizeTerm(curTerm)
	}
	if !catalog.IsValidTerm(termID) {
		return nil, fmt.Errorf("%w: 学期必须为 a（上学期）或 b（下学期）", ErrInvalidInput)
	}

	nextProg := parseUnitProgressJSON(curUnitJSON)
	if req.UnitProgress != nil {
		nextProg = sanitizeUnitProgressUpdate(nextProg, req.UnitProgress)
	}
	nextProgBytes, err := json.Marshal(nextProg)
	if err != nil {
		return nil, fmt.Errorf("marshal unit_progress_json: %w", err)
	}

	region := strings.TrimSpace(req.Region)
	if region == "" {
		region = gradeDef.Region
	}
	if region == "" {
		region = snap.QuizBank.DefaultRegion
	}

	now := s.Now()
	nowMs := now.UnixMilli()
	anchorYear := catalog.CurrentAcademicYear(now, snap.QuizBank.AcademicYear)

	if req.AutoPromoteGrade != nil {
		autoInt := 0
		if *req.AutoPromoteGrade {
			autoInt = 1
		}
		if _, err := s.sqlDB.ExecContext(ctx, `
			UPDATE users SET grade = ?, term = ?, unit_progress_json = ?, region = ?, grade_anchor_year = ?, auto_promote_grade = ?, updated_at = ?
			WHERE id = ?
		`, gradeDef.ID, termID, string(nextProgBytes), region, anchorYear, autoInt, nowMs, userID); err != nil {
			return nil, fmt.Errorf("update user grade: %w", err)
		}
	} else {
		if _, err := s.sqlDB.ExecContext(ctx, `
			UPDATE users SET grade = ?, term = ?, unit_progress_json = ?, region = ?, grade_anchor_year = ?, updated_at = ?
			WHERE id = ?
		`, gradeDef.ID, termID, string(nextProgBytes), region, anchorYear, nowMs, userID); err != nil {
			return nil, fmt.Errorf("update user grade: %w", err)
		}
	}

	var u User
	var autoInt int
	var unitProgJSON string
	if err := s.sqlDB.QueryRowContext(ctx, `
		SELECT id, username, display_name, grade, term, unit_progress_json, region, grade_anchor_year, auto_promote_grade, created_at, last_login_at
		FROM users WHERE id = ?
	`, userID).Scan(
		&u.ID, &u.Username, &u.DisplayName, &u.RegisteredGrade, &u.RegisteredTerm, &unitProgJSON, &u.Region,
		&u.GradeAnchorYear, &autoInt, &u.CreatedAt, &u.LastLoginAt,
	); err != nil {
		return nil, fmt.Errorf("reload updated user: %w", err)
	}
	u.RegisteredTerm = catalog.NormalizeTerm(u.RegisteredTerm)
	u.UnitProgress = parseUnitProgressJSON(unitProgJSON)
	u.AutoPromoteGrade = autoInt == 1
	return &u, nil
}

// BuildMeResponse 构造 /api/auth/me 完整视图（含自动升年级解算结果与可用年级/学科配置）。
func (s *Service) BuildMeResponse(ctx context.Context, u *User) (*MeResponse, error) {
	wallet, mechas, err := s.loadWalletAndMechas(ctx, u.ID)
	if err != nil {
		return nil, err
	}
	snap := s.catalog.Snapshot()
	nowMs := s.Now().UnixMilli()
	gradeInfo := catalog.ResolveEffectiveGrade(catalog.GradeAnchorInput{
		RegisteredGrade:  u.RegisteredGrade,
		RegisteredTerm:   u.RegisteredTerm,
		GradeAnchorYear:  u.GradeAnchorYear,
		AutoPromoteGrade: u.AutoPromoteGrade,
	}, nowMs, snap.QuizBank)
	unitProg := u.UnitProgress
	if unitProg == nil {
		unitProg = map[string]int{}
	}

	return &MeResponse{
		User:             *u,
		EffectiveGrade:   gradeInfo.EffectiveGrade,
		RegisteredGrade:  gradeInfo.RegisteredGrade,
		EffectiveTerm:    gradeInfo.EffectiveTerm,
		RegisteredTerm:   gradeInfo.RegisteredTerm,
		UnitProgress:     unitProg,
		GradeAnchorYear:  gradeInfo.GradeAnchorYear,
		AutoPromoteGrade: gradeInfo.AutoPromoteGrade,
		PromotedCount:    gradeInfo.PromotedCount,
		NextPromoteAt:    gradeInfo.NextPromoteAt,
		Region:           u.Region,
		Wallet:           wallet,
		Mechas:           mechas,
		Grades:           snap.QuizBank.Grades,
		Subjects:         snap.QuizBank.Subjects,
		CatalogHash:      snap.CatalogHash,
	}, nil
}

func (s *Service) loadWalletAndMechas(ctx context.Context, userID int64) (Wallet, []UserMecha, error) {
	var w Wallet
	if err := s.sqlDB.QueryRowContext(ctx, `
		SELECT credits, alloy, crystals, tickets, battle_fuel, battle_fuel_progress FROM wallets WHERE user_id = ?
	`, userID).Scan(&w.Credits, &w.Alloy, &w.Crystals, &w.Tickets, &w.BattleFuel, &w.BattleFuelProgress); err != nil {
		return Wallet{}, nil, fmt.Errorf("load wallet: %w", err)
	}
	fuelCfg := s.catalog.Snapshot().Progression.Rules.NormalizedBattleFuel()
	w.MaxBattleFuel = fuelCfg.MaxFuel
	w.QuestionsPerBattle = fuelCfg.QuestionsPerBattle

	rows, err := s.sqlDB.QueryContext(ctx, `
		SELECT mecha_id, level, star, shards, chip_slot_1, chip_slot_2, is_equipped
		FROM user_mechas
		WHERE user_id = ?
		ORDER BY is_equipped DESC, obtained_at ASC
	`, userID)
	if err != nil {
		return Wallet{}, nil, fmt.Errorf("load user_mechas: %w", err)
	}
	defer rows.Close()

	mechas := make([]UserMecha, 0, 4)
	for rows.Next() {
		var m UserMecha
		var eq int
		if err := rows.Scan(&m.MechaID, &m.Level, &m.Star, &m.Shards, &m.ChipSlot1, &m.ChipSlot2, &eq); err != nil {
			return Wallet{}, nil, fmt.Errorf("scan user_mecha: %w", err)
		}
		m.IsEquipped = eq == 1
		mechas = append(mechas, m)
	}
	if err := rows.Err(); err != nil {
		return Wallet{}, nil, fmt.Errorf("iterate user_mechas: %w", err)
	}
	return w, mechas, nil
}

func isUniqueConstraintErr(err error) bool {
	if err == nil {
		return false
	}
	msg := err.Error()
	return strings.Contains(msg, "UNIQUE constraint failed") || strings.Contains(msg, "constraint failed")
}

func enrollLegacyFirstWeekTx(ctx context.Context, tx *sql.Tx, userID int64, now time.Time) error {
	var exists int
	err := tx.QueryRowContext(ctx, "SELECT 1 FROM first_week_ssr WHERE user_id = ?", userID).Scan(&exists)
	if err == nil {
		return nil
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return err
	}
	rows, err := tx.QueryContext(ctx, "SELECT mecha_id FROM user_mechas WHERE user_id = ?", userID)
	if err != nil {
		return err
	}
	defer rows.Close()
	owned := false
	for rows.Next() {
		var mechaID string
		if err := rows.Scan(&mechaID); err != nil {
			return err
		}
		if catalog.IsWeeklySSR(mechaID) {
			owned = true
			break
		}
	}
	if err := rows.Err(); err != nil {
		return err
	}
	if err := rows.Close(); err != nil {
		return err
	}
	nowMs := now.UnixMilli()
	if owned {
		_, err = tx.ExecContext(ctx, "INSERT OR IGNORE INTO first_week_ssr(user_id, due_at, resolved_at, gift_id) VALUES (?, ?, ?, '')", userID, nowMs, nowMs)
		return err
	}
	_, err = tx.ExecContext(ctx, "INSERT OR IGNORE INTO first_week_ssr(user_id, due_at) VALUES (?, ?)", userID, now.Add(144*time.Hour).UnixMilli())
	return err
}

func truncateString(s string, maxLen int) string {
	if len(s) <= maxLen {
		return s
	}
	return s[:maxLen]
}
