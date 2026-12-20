package leaderboard

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"math"
	"strings"
	"time"

	"owland/server/internal/catalog"
	"owland/server/internal/db"
	"owland/server/internal/match"
)

var (
	ErrUnknownBoardType  = errors.New("不支持的排行榜类型")
	ErrDisabledBoardType = errors.New("该排行榜类型暂未开放")
	ErrSeasonNotFound    = errors.New("指定赛季不存在")
)

// BoardSpec 描述一种可扩展榜单的排序规则与精确排名条件。
type BoardSpec struct {
	Type        string `json:"type"`
	Label       string `json:"label"`
	Description string `json:"description"`
	Enabled     bool   `json:"enabled"`
	OrderBySQL  string `json:"-"`
	// BetterRankWhereSQL 与 BetterRankArgs 配合使用，用于精确计算 myRank = COUNT(严格排在前面的人) + 1。
	BetterRankWhereSQL string                                         `json:"-"`
	BetterRankArgs     func(row rawStatsRow) []any                    `json:"-"`
}

type rawStatsRow struct {
	UserID           int64
	Username         string
	DisplayName      string
	RegisteredGrade  string
	GradeAnchorYear  int
	AutoPromoteGrade bool
	ActiveMechaID    string
	Rating           int
	PeakRating       int
	Wins             int
	Losses           int
	MatchesPlayed    int
	WinStreak        int
	BestWinStreak    int
	TotalParries     int
	TotalDamageDealt int
}

// DefaultBoardRegistry 定义一期上线（wins/losses）与二期预留的完整可扩展榜型注册表。
func DefaultBoardRegistry() map[string]BoardSpec {
	return map[string]BoardSpec{
		"wins": {
			Type:               "wins",
			Label:              "胜场榜",
			Description:        "本赛季累计胜场最多机师排名（同胜场按少败场优先）",
			Enabled:            true,
			OrderBySQL:         "ss.wins DESC, ss.losses ASC, ss.user_id ASC",
			BetterRankWhereSQL: "(ss.wins > ? OR (ss.wins = ? AND ss.losses < ?) OR (ss.wins = ? AND ss.losses = ? AND ss.user_id < ?))",
			BetterRankArgs: func(r rawStatsRow) []any {
				return []any{r.Wins, r.Wins, r.Losses, r.Wins, r.Losses, r.UserID}
			},
		},
		"losses": {
			Type:               "losses",
			Label:              "败场榜",
			Description:        "本赛季百折不挠败场榜（同败场按少胜场优先）",
			Enabled:            true,
			OrderBySQL:         "ss.losses DESC, ss.wins ASC, ss.user_id ASC",
			BetterRankWhereSQL: "(ss.losses > ? OR (ss.losses = ? AND ss.wins < ?) OR (ss.losses = ? AND ss.wins = ? AND ss.user_id < ?))",
			BetterRankArgs: func(r rawStatsRow) []any {
				return []any{r.Losses, r.Losses, r.Wins, r.Losses, r.Wins, r.UserID}
			},
		},
		// 以下 4 种为可扩展预留榜型（只需将 Enabled 置 true 即可零改 SQL 上线）
		"net_wins": {
			Type:               "net_wins",
			Label:              "净胜榜",
			Description:        "胜场减败场净胜差排名",
			Enabled:            false,
			OrderBySQL:         "(ss.wins - ss.losses) DESC, ss.wins DESC, ss.user_id ASC",
			BetterRankWhereSQL: "((ss.wins - ss.losses) > ? OR ((ss.wins - ss.losses) = ? AND ss.wins > ?) OR ((ss.wins - ss.losses) = ? AND ss.wins = ? AND ss.user_id < ?))",
			BetterRankArgs: func(r rawStatsRow) []any {
				net := r.Wins - r.Losses
				return []any{net, net, r.Wins, net, r.Wins, r.UserID}
			},
		},
		"win_rate": {
			Type:               "win_rate",
			Label:              "胜率榜",
			Description:        "按赛季胜率由高到低排名",
			Enabled:            false,
			OrderBySQL:         "(CASE WHEN ss.matches_played > 0 THEN CAST(ss.wins AS REAL) / ss.matches_played ELSE 0.0 END) DESC, ss.wins DESC, ss.user_id ASC",
			BetterRankWhereSQL: "((CASE WHEN ss.matches_played > 0 THEN CAST(ss.wins AS REAL) / ss.matches_played ELSE 0.0 END) > ? OR ((CASE WHEN ss.matches_played > 0 THEN CAST(ss.wins AS REAL) / ss.matches_played ELSE 0.0 END) = ? AND ss.wins > ?) OR ((CASE WHEN ss.matches_played > 0 THEN CAST(ss.wins AS REAL) / ss.matches_played ELSE 0.0 END) = ? AND ss.wins = ? AND ss.user_id < ?))",
			BetterRankArgs: func(r rawStatsRow) []any {
				wr := 0.0
				if r.MatchesPlayed > 0 {
					wr = float64(r.Wins) / float64(r.MatchesPlayed)
				}
				return []any{wr, wr, r.Wins, wr, r.Wins, r.UserID}
			},
		},
		"best_streak": {
			Type:               "best_streak",
			Label:              "最高连胜榜",
			Description:        "本赛季最长连胜纪录排名",
			Enabled:            false,
			OrderBySQL:         "ss.best_win_streak DESC, ss.wins DESC, ss.user_id ASC",
			BetterRankWhereSQL: "(ss.best_win_streak > ? OR (ss.best_win_streak = ? AND ss.wins > ?) OR (ss.best_win_streak = ? AND ss.wins = ? AND ss.user_id < ?))",
			BetterRankArgs: func(r rawStatsRow) []any {
				return []any{r.BestWinStreak, r.BestWinStreak, r.Wins, r.BestWinStreak, r.Wins, r.UserID}
			},
		},
		"total_parries": {
			Type:               "total_parries",
			Label:              "弹反大师榜",
			Description:        "本赛季累计完美弹反次数排名",
			Enabled:            false,
			OrderBySQL:         "ss.total_parries DESC, ss.wins DESC, ss.user_id ASC",
			BetterRankWhereSQL: "(ss.total_parries > ? OR (ss.total_parries = ? AND ss.wins > ?) OR (ss.total_parries = ? AND ss.wins = ? AND ss.user_id < ?))",
			BetterRankArgs: func(r rawStatsRow) []any {
				return []any{r.TotalParries, r.TotalParries, r.Wins, r.TotalParries, r.Wins, r.UserID}
			},
		},
	}
}

type SeasonView struct {
	ID               string `json:"id"`
	Name             string `json:"name"`
	StartsAt         int64  `json:"startsAt"`
	EndsAt           int64  `json:"endsAt"`
	DurationDays     int    `json:"durationDays"`
	Status           string `json:"status"`
	RemainingSeconds int64  `json:"remainingSeconds"`
}

type LeaderboardEntry struct {
	Rank             int     `json:"rank"`
	UserID           int64   `json:"userId"`
	Username         string  `json:"username"`
	DisplayName      string  `json:"displayName"`
	EffectiveGrade   string  `json:"effectiveGrade"`
	ActiveMechaID    string  `json:"activeMechaId"`
	Wins             int     `json:"wins"`
	Losses           int     `json:"losses"`
	MatchesPlayed    int     `json:"matchesPlayed"`
	WinRate          float64 `json:"winRate"`
	CurrentWinStreak int     `json:"currentWinStreak"`
	BestWinStreak    int     `json:"bestWinStreak"`
	Rating           int     `json:"rating"`
	PeakRating       int     `json:"peakRating"`
	TotalParries     int     `json:"totalParries"`
	TotalDamageDealt int     `json:"totalDamageDealt"`
}

type LeaderboardQuery struct {
	Type     string
	SeasonID string // "" or "current" 表示当前活跃赛季
	Limit    int
	Offset   int
	ViewerID int64 // >0 时精确计算 myRank 与 myEntry
}

type LeaderboardResponse struct {
	BoardType       string             `json:"boardType"`
	BoardLabel      string             `json:"boardLabel"`
	AvailableBoards []BoardSpec        `json:"availableBoards"`
	Season          SeasonView         `json:"season"`
	Total           int                `json:"total"`
	Limit           int                `json:"limit"`
	Offset          int                `json:"offset"`
	Entries         []LeaderboardEntry `json:"entries"`
	MyRank          *int               `json:"myRank"`
	MyEntry         *LeaderboardEntry  `json:"myEntry"`
}

type Service struct {
	sqlDB   *sql.DB
	catalog *catalog.Store
	boards  map[string]BoardSpec
	Now     func() time.Time
}

func NewService(sqlDB *sql.DB, cat *catalog.Store) *Service {
	_ = EnsureSchema(context.Background(), sqlDB)
	return &Service{
		sqlDB:   sqlDB,
		catalog: cat,
		boards:  DefaultBoardRegistry(),
		Now:     time.Now,
	}
}

// RegisterBoard 支持运行期扩展或启用新的排行榜类型。
func (s *Service) RegisterBoard(spec BoardSpec) {
	s.boards[spec.Type] = spec
}

// EnsureSchema 幂等确保排行榜所需的扩展列与复合索引就绪。
func EnsureSchema(ctx context.Context, sqlDB *sql.DB) error {
	if sqlDB == nil {
		return nil
	}
	if err := match.EnsureSchema(ctx, sqlDB); err != nil {
		return err
	}
	indexes := []string{
		`CREATE INDEX IF NOT EXISTS idx_season_stats_wins ON season_stats (season_id, wins DESC, losses ASC, user_id ASC)`,
		`CREATE INDEX IF NOT EXISTS idx_season_stats_losses ON season_stats (season_id, losses DESC, wins ASC, user_id ASC)`,
		`CREATE INDEX IF NOT EXISTS idx_season_stats_streak ON season_stats (season_id, best_win_streak DESC, wins DESC, user_id ASC)`,
		`CREATE INDEX IF NOT EXISTS idx_season_stats_parries ON season_stats (season_id, total_parries DESC, wins DESC, user_id ASC)`,
	}
	for _, ddl := range indexes {
		if _, err := sqlDB.ExecContext(ctx, ddl); err != nil {
			return fmt.Errorf("create leaderboard index: %w", err)
		}
	}
	return nil
}

// CurrentSeason 返回当前活跃的 30 天月度赛季。
func (s *Service) CurrentSeason(ctx context.Context) (*SeasonView, error) {
	snap := s.catalog.Snapshot()
	now := s.Now()
	info, err := db.EnsureActiveSeason(ctx, s.sqlDB, now, snap.Progression.Season.DurationDays)
	if err != nil {
		return nil, err
	}
	return toSeasonView(*info, now.UnixMilli()), nil
}

// ListSeasons 返回当前及全部历史赛季列表（按开始时间倒序）。
func (s *Service) ListSeasons(ctx context.Context) ([]SeasonView, error) {
	if _, err := s.CurrentSeason(ctx); err != nil {
		return nil, err
	}
	nowMs := s.Now().UnixMilli()
	rows, err := s.sqlDB.QueryContext(ctx, `
		SELECT id, name, starts_at, ends_at, duration_days, status
		FROM seasons
		ORDER BY starts_at DESC
	`)
	if err != nil {
		return nil, fmt.Errorf("list seasons: %w", err)
	}
	defer rows.Close()

	out := make([]SeasonView, 0, 4)
	for rows.Next() {
		var info db.SeasonInfo
		if err := rows.Scan(&info.ID, &info.Name, &info.StartsAt, &info.EndsAt, &info.DurationDays, &info.Status); err != nil {
			return nil, fmt.Errorf("scan season: %w", err)
		}
		out = append(out, *toSeasonView(info, nowMs))
	}
	return out, rows.Err()
}

// QueryLeaderboard 按指定榜型与赛季执行 Top-N 复合索引查询并精确计算 myRank。
func (s *Service) QueryLeaderboard(ctx context.Context, q LeaderboardQuery) (*LeaderboardResponse, error) {
	if err := EnsureSchema(ctx, s.sqlDB); err != nil {
		return nil, err
	}

	boardType := strings.ToLower(strings.TrimSpace(q.Type))
	if boardType == "" {
		boardType = "wins"
	}
	spec, ok := s.boards[boardType]
	if !ok {
		return nil, fmt.Errorf("%w: %s", ErrUnknownBoardType, boardType)
	}
	if !spec.Enabled {
		return nil, fmt.Errorf("%w: %s", ErrDisabledBoardType, boardType)
	}

	limit := q.Limit
	if limit <= 0 {
		limit = 50
	}
	if limit > 100 {
		limit = 100
	}
	offset := q.Offset
	if offset < 0 {
		offset = 0
	}

	seasonView, err := s.resolveSeason(ctx, q.SeasonID)
	if err != nil {
		return nil, err
	}

	var total int
	if err := s.sqlDB.QueryRowContext(ctx, `
		SELECT COUNT(1) FROM season_stats WHERE season_id = ?
	`, seasonView.ID).Scan(&total); err != nil {
		return nil, fmt.Errorf("count season_stats: %w", err)
	}

	snap := s.catalog.Snapshot()
	nowMs := s.Now().UnixMilli()
	starterMecha := snap.Progression.StarterKit.MechaID

	querySQL := fmt.Sprintf(`
		SELECT
			u.id,
			u.username,
			u.display_name,
			u.grade,
			u.grade_anchor_year,
			u.auto_promote_grade,
			COALESCE(
				NULLIF(u.active_mecha_id, ''),
				(SELECT um.mecha_id FROM user_mechas um WHERE um.user_id = u.id AND um.is_equipped = 1 LIMIT 1),
				?
			) AS active_mecha_id,
			ss.rating,
			ss.peak_rating,
			ss.wins,
			ss.losses,
			ss.matches_played,
			ss.win_streak,
			ss.best_win_streak,
			ss.total_parries,
			ss.total_damage_dealt
		FROM season_stats ss
		INNER JOIN users u ON u.id = ss.user_id
		WHERE ss.season_id = ?
		ORDER BY %s
		LIMIT ? OFFSET ?
	`, spec.OrderBySQL)

	rows, err := s.sqlDB.QueryContext(ctx, querySQL, starterMecha, seasonView.ID, limit, offset)
	if err != nil {
		return nil, fmt.Errorf("query leaderboard entries: %w", err)
	}
	defer rows.Close()

	entries := make([]LeaderboardEntry, 0, limit)
	idx := 0
	for rows.Next() {
		raw, err := scanRawStatsRow(rows)
		if err != nil {
			return nil, fmt.Errorf("scan leaderboard row: %w", err)
		}
		entries = append(entries, buildEntry(offset+idx+1, raw, nowMs, snap.QuizBank))
		idx++
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate leaderboard rows: %w", err)
	}

	var myRank *int
	var myEntry *LeaderboardEntry
	if q.ViewerID > 0 {
		rawSelf, found, err := s.loadUserSeasonRow(ctx, seasonView.ID, q.ViewerID, starterMecha)
		if err != nil {
			return nil, err
		}
		if found {
			countSQL := fmt.Sprintf(`
				SELECT COUNT(1)
				FROM season_stats ss
				WHERE ss.season_id = ? AND %s
			`, spec.BetterRankWhereSQL)
			args := append([]any{seasonView.ID}, spec.BetterRankArgs(rawSelf)...)
			var ahead int
			if err := s.sqlDB.QueryRowContext(ctx, countSQL, args...).Scan(&ahead); err != nil {
				return nil, fmt.Errorf("count myRank: %w", err)
			}
			rankVal := ahead + 1
			myRank = &rankVal
			entry := buildEntry(rankVal, rawSelf, nowMs, snap.QuizBank)
			myEntry = &entry
		}
	}

	avail := make([]BoardSpec, 0, 2)
	for _, key := range []string{"wins", "losses", "net_wins", "win_rate", "best_streak", "total_parries"} {
		if b, ok := s.boards[key]; ok && b.Enabled {
			avail = append(avail, b)
		}
	}

	return &LeaderboardResponse{
		BoardType:       spec.Type,
		BoardLabel:      spec.Label,
		AvailableBoards: avail,
		Season:          *seasonView,
		Total:           total,
		Limit:           limit,
		Offset:          offset,
		Entries:         entries,
		MyRank:          myRank,
		MyEntry:         myEntry,
	}, nil
}

func (s *Service) resolveSeason(ctx context.Context, seasonID string) (*SeasonView, error) {
	sid := strings.TrimSpace(seasonID)
	if sid == "" || strings.EqualFold(sid, "current") {
		return s.CurrentSeason(ctx)
	}
	var info db.SeasonInfo
	err := s.sqlDB.QueryRowContext(ctx, `
		SELECT id, name, starts_at, ends_at, duration_days, status
		FROM seasons
		WHERE id = ?
	`, sid).Scan(&info.ID, &info.Name, &info.StartsAt, &info.EndsAt, &info.DurationDays, &info.Status)
	if err == sql.ErrNoRows {
		return nil, fmt.Errorf("%w: %s", ErrSeasonNotFound, sid)
	}
	if err != nil {
		return nil, fmt.Errorf("query season %s: %w", sid, err)
	}
	return toSeasonView(info, s.Now().UnixMilli()), nil
}

func (s *Service) loadUserSeasonRow(ctx context.Context, seasonID string, userID int64, starterMecha string) (rawStatsRow, bool, error) {
	row := s.sqlDB.QueryRowContext(ctx, `
		SELECT
			u.id,
			u.username,
			u.display_name,
			u.grade,
			u.grade_anchor_year,
			u.auto_promote_grade,
			COALESCE(
				NULLIF(u.active_mecha_id, ''),
				(SELECT um.mecha_id FROM user_mechas um WHERE um.user_id = u.id AND um.is_equipped = 1 LIMIT 1),
				?
			) AS active_mecha_id,
			ss.rating,
			ss.peak_rating,
			ss.wins,
			ss.losses,
			ss.matches_played,
			ss.win_streak,
			ss.best_win_streak,
			ss.total_parries,
			ss.total_damage_dealt
		FROM season_stats ss
		INNER JOIN users u ON u.id = ss.user_id
		WHERE ss.season_id = ? AND ss.user_id = ?
	`, starterMecha, seasonID, userID)

	raw, err := scanRawStatsRow(row)
	if err == sql.ErrNoRows {
		return rawStatsRow{}, false, nil
	}
	if err != nil {
		return rawStatsRow{}, false, fmt.Errorf("load user season row: %w", err)
	}
	return raw, true, nil
}

type rowScanner interface {
	Scan(dest ...any) error
}

func scanRawStatsRow(sc rowScanner) (rawStatsRow, error) {
	var r rawStatsRow
	var autoInt int
	err := sc.Scan(
		&r.UserID, &r.Username, &r.DisplayName,
		&r.RegisteredGrade, &r.GradeAnchorYear, &autoInt,
		&r.ActiveMechaID,
		&r.Rating, &r.PeakRating, &r.Wins, &r.Losses, &r.MatchesPlayed,
		&r.WinStreak, &r.BestWinStreak, &r.TotalParries, &r.TotalDamageDealt,
	)
	r.AutoPromoteGrade = autoInt == 1
	return r, err
}

func buildEntry(rank int, r rawStatsRow, nowMs int64, qb *catalog.QuizBankFile) LeaderboardEntry {
	gradeInfo := catalog.ResolveEffectiveGrade(catalog.GradeAnchorInput{
		RegisteredGrade:  r.RegisteredGrade,
		GradeAnchorYear:  r.GradeAnchorYear,
		AutoPromoteGrade: r.AutoPromoteGrade,
	}, nowMs, qb)

	winRate := 0.0
	if r.MatchesPlayed > 0 {
		winRate = math.Round((float64(r.Wins)/float64(r.MatchesPlayed))*10000) / 10000
	}

	return LeaderboardEntry{
		Rank:             rank,
		UserID:           r.UserID,
		Username:         r.Username,
		DisplayName:      r.DisplayName,
		EffectiveGrade:   gradeInfo.EffectiveGrade,
		ActiveMechaID:    r.ActiveMechaID,
		Wins:             r.Wins,
		Losses:           r.Losses,
		MatchesPlayed:    r.MatchesPlayed,
		WinRate:          winRate,
		CurrentWinStreak: r.WinStreak,
		BestWinStreak:    r.BestWinStreak,
		Rating:           r.Rating,
		PeakRating:       r.PeakRating,
		TotalParries:     r.TotalParries,
		TotalDamageDealt: r.TotalDamageDealt,
	}
}

func toSeasonView(info db.SeasonInfo, nowMs int64) *SeasonView {
	remSec := (info.EndsAt - nowMs) / 1000
	if remSec < 0 {
		remSec = 0
	}
	return &SeasonView{
		ID:               info.ID,
		Name:             info.Name,
		StartsAt:         info.StartsAt,
		EndsAt:           info.EndsAt,
		DurationDays:     info.DurationDays,
		Status:           info.Status,
		RemainingSeconds: remSec,
	}
}
