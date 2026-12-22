package leaderboard

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"math"
	"sort"
	"strings"
	"sync"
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

// DefaultBoardRegistry 定义一期上线（wins/best_streak/vocab_mastery/grammar_mastery）与二期预留的完整可扩展榜型注册表。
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
			Description:        "本赛季百折不挠败场榜（已下线，避免鼓励故意送分）",
			Enabled:            false,
			OrderBySQL:         "ss.losses DESC, ss.wins ASC, ss.user_id ASC",
			BetterRankWhereSQL: "(ss.losses > ? OR (ss.losses = ? AND ss.wins < ?) OR (ss.losses = ? AND ss.wins = ? AND ss.user_id < ?))",
			BetterRankArgs: func(r rawStatsRow) []any {
				return []any{r.Losses, r.Losses, r.Wins, r.Losses, r.Wins, r.UserID}
			},
		},
		"vocab_mastery": {
			Type:        "vocab_mastery",
			Label:       "单词量榜",
			Description: "小学 1000 词累计掌握量（进入 3 天+复习区间计为掌握，纯学不计箱、不限赛季）",
			Enabled:     true,
		},
		"grammar_mastery": {
			Type:        "grammar_mastery",
			Label:       "语法榜",
			Description: "小学英语语法专项累计掌握题数（进入 3 天+复习区间计为掌握，纯学不计箱、不限赛季）",
			Enabled:     true,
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
			Enabled:            true,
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
	VocabMastered    *int    `json:"vocabMastered,omitempty"`
	VocabLearned     *int    `json:"vocabLearned,omitempty"`
	VocabDue         *int    `json:"vocabDue,omitempty"`
	VocabTotal       *int    `json:"vocabTotal,omitempty"`
	GrammarMastered  *int    `json:"grammarMastered,omitempty"`
	GrammarSeen      *int    `json:"grammarSeen,omitempty"`
	GrammarCorrect   *int    `json:"grammarCorrect,omitempty"`
	GrammarTotal     *int    `json:"grammarTotal,omitempty"`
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
	sqlDB       *sql.DB
	catalog     *catalog.Store
	boards      map[string]BoardSpec
	Now         func() time.Time
	schemaMu    sync.Mutex
	schemaReady bool
}

func NewService(sqlDB *sql.DB, cat *catalog.Store) *Service {
	s := &Service{
		sqlDB:   sqlDB,
		catalog: cat,
		boards:  DefaultBoardRegistry(),
		Now:     time.Now,
	}
	if err := s.ensureSchemaOnce(context.Background()); err != nil {
		// 保留 schemaReady=false 以便后续查询重试
		_ = err
	}
	return s
}

func (s *Service) ensureSchemaOnce(ctx context.Context) error {
	s.schemaMu.Lock()
	defer s.schemaMu.Unlock()
	if s.schemaReady {
		return nil
	}
	if err := EnsureSchema(ctx, s.sqlDB); err != nil {
		return err
	}
	s.schemaReady = true
	return nil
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
	if _, err := sqlDB.ExecContext(ctx, `
		CREATE TABLE IF NOT EXISTS vocab_word_state (
			user_id          INTEGER NOT NULL,
			word_id          TEXT    NOT NULL,
			times_seen       INTEGER NOT NULL DEFAULT 0,
			times_correct    INTEGER NOT NULL DEFAULT 0,
			last_seen_at     INTEGER NOT NULL DEFAULT 0,
			mastery_level    INTEGER NOT NULL DEFAULT 0,
			next_review_at   INTEGER NOT NULL DEFAULT 0,
			sr_interval_days INTEGER NOT NULL DEFAULT 0,
			PRIMARY KEY (user_id, word_id),
			FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
		)
	`); err != nil {
		return fmt.Errorf("create vocab_word_state table: %w", err)
	}
	if err := ensureColumnsIfTableExists(ctx, sqlDB, "vocab_word_state", []columnDef{
		{name: "mastery_level", ddl: `ALTER TABLE vocab_word_state ADD COLUMN mastery_level INTEGER NOT NULL DEFAULT 0`},
		{name: "next_review_at", ddl: `ALTER TABLE vocab_word_state ADD COLUMN next_review_at INTEGER NOT NULL DEFAULT 0`},
		{name: "sr_interval_days", ddl: `ALTER TABLE vocab_word_state ADD COLUMN sr_interval_days INTEGER NOT NULL DEFAULT 0`},
	}); err != nil {
		return err
	}
	if err := ensureColumnsIfTableExists(ctx, sqlDB, "quiz_questions_state", []columnDef{
		{name: "mastery_level", ddl: `ALTER TABLE quiz_questions_state ADD COLUMN mastery_level INTEGER NOT NULL DEFAULT 0`},
		{name: "next_review_at", ddl: `ALTER TABLE quiz_questions_state ADD COLUMN next_review_at INTEGER NOT NULL DEFAULT 0`},
		{name: "sr_interval_days", ddl: `ALTER TABLE quiz_questions_state ADD COLUMN sr_interval_days INTEGER NOT NULL DEFAULT 0`},
	}); err != nil {
		return err
	}
	return nil
}

type columnDef struct {
	name string
	ddl  string
}

func ensureColumnsIfTableExists(ctx context.Context, sqlDB *sql.DB, table string, defs []columnDef) error {
	rows, err := sqlDB.QueryContext(ctx, `PRAGMA table_info(`+table+`)`)
	if err != nil {
		return fmt.Errorf("pragma table_info(%s): %w", table, err)
	}
	existing := make(map[string]bool)
	for rows.Next() {
		var cid int
		var name, colType string
		var notNull, pk int
		var dflt any
		if err := rows.Scan(&cid, &name, &colType, &notNull, &dflt, &pk); err != nil {
			rows.Close()
			return fmt.Errorf("scan table_info(%s): %w", table, err)
		}
		existing[name] = true
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return fmt.Errorf("iterate table_info(%s): %w", table, err)
	}
	rows.Close()
	if len(existing) == 0 {
		return nil
	}
	for _, d := range defs {
		if existing[d.name] {
			continue
		}
		if _, err := sqlDB.ExecContext(ctx, d.ddl); err != nil {
			return fmt.Errorf("alter %s add %s: %w", table, d.name, err)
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
	if err := s.ensureSchemaOnce(ctx); err != nil {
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

	snap := s.catalog.Snapshot()
	nowMs := s.Now().UnixMilli()
	starterMecha := snap.Progression.StarterKit.MechaID
	avail := availableBoards(s.boards)

	if boardType == "vocab_mastery" || boardType == "grammar_mastery" {
		return s.queryStudyMasteryLeaderboard(ctx, spec, avail, seasonView, snap, nowMs, starterMecha, limit, offset, q.ViewerID)
	}

	var total int
	if err := s.sqlDB.QueryRowContext(ctx, `
		SELECT COUNT(1) FROM season_stats WHERE season_id = ?
	`, seasonView.ID).Scan(&total); err != nil {
		return nil, fmt.Errorf("count season_stats: %w", err)
	}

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

type studyStatsRow struct {
	UserID           int64
	Username         string
	DisplayName      string
	RegisteredGrade  string
	GradeAnchorYear  int
	AutoPromoteGrade bool
	ActiveMechaID    string
	Mastered         int
	Secondary        int // vocab: learned; grammar: seen
	Extra            int // vocab: due; grammar: 0
	TotalCorrect     int
}

func (s *Service) queryStudyMasteryLeaderboard(
	ctx context.Context,
	spec BoardSpec,
	avail []BoardSpec,
	seasonView *SeasonView,
	snap *catalog.Snapshot,
	nowMs int64,
	starterMecha string,
	limit int,
	offset int,
	viewerID int64,
) (*LeaderboardResponse, error) {
	isVocab := spec.Type == "vocab_mastery"
	var vocabIDs []string
	var grammarIDs []string
	if isVocab {
		vocabIDs = activeVocabWordIDs(snap)
	} else {
		grammarIDs = enabledGrammarQuestionIDs(snap)
	}
	vocabTotal := len(vocabIDs)
	grammarTotal := len(grammarIDs)

	buildAgg := func(filterUserID int64) (string, []any) {
		if isVocab {
			return buildVocabAggSQL(vocabIDs, nowMs, filterUserID)
		}
		return buildGrammarAggSQL(grammarIDs, filterUserID)
	}

	var total int
	if err := s.sqlDB.QueryRowContext(ctx, `SELECT COUNT(1) FROM users`).Scan(&total); err != nil {
		return nil, fmt.Errorf("count users: %w", err)
	}

	aggSQL, aggArgs := buildAgg(0)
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
			COALESCE(st.mastered, 0) AS mastered,
			COALESCE(st.secondary, 0) AS secondary,
			COALESCE(st.extra, 0) AS extra,
			COALESCE(st.total_correct, 0) AS total_correct
		FROM users u
		LEFT JOIN (%s) st ON st.user_id = u.id
		ORDER BY mastered DESC, secondary DESC, total_correct DESC, u.id ASC
		LIMIT ? OFFSET ?
	`, aggSQL)

	args := make([]any, 0, 3+len(aggArgs))
	args = append(args, starterMecha)
	args = append(args, aggArgs...)
	args = append(args, limit, offset)

	rows, err := s.sqlDB.QueryContext(ctx, querySQL, args...)
	if err != nil {
		return nil, fmt.Errorf("query %s entries: %w", spec.Type, err)
	}
	defer rows.Close()

	entries := make([]LeaderboardEntry, 0, limit)
	idx := 0
	for rows.Next() {
		raw, err := scanStudyStatsRow(rows)
		if err != nil {
			return nil, fmt.Errorf("scan %s row: %w", spec.Type, err)
		}
		entries = append(entries, buildStudyEntry(offset+idx+1, raw, isVocab, vocabTotal, grammarTotal, nowMs, snap.QuizBank))
		idx++
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate %s rows: %w", spec.Type, err)
	}

	var myRank *int
	var myEntry *LeaderboardEntry
	if viewerID > 0 {
		selfAggSQL, selfAggArgs := buildAgg(viewerID)
		selfSQL := fmt.Sprintf(`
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
				COALESCE(st.mastered, 0) AS mastered,
				COALESCE(st.secondary, 0) AS secondary,
				COALESCE(st.extra, 0) AS extra,
				COALESCE(st.total_correct, 0) AS total_correct
			FROM users u
			LEFT JOIN (%s) st ON st.user_id = u.id
			WHERE u.id = ?
		`, selfAggSQL)
		selfArgs := make([]any, 0, 2+len(selfAggArgs))
		selfArgs = append(selfArgs, starterMecha)
		selfArgs = append(selfArgs, selfAggArgs...)
		selfArgs = append(selfArgs, viewerID)

		rawSelf, err := scanStudyStatsRow(s.sqlDB.QueryRowContext(ctx, selfSQL, selfArgs...))
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return nil, fmt.Errorf("load %s viewer row: %w", spec.Type, err)
		}
		if err == nil {
			countSQL := fmt.Sprintf(`
				SELECT COUNT(1)
				FROM users u
				LEFT JOIN (%s) st ON st.user_id = u.id
				WHERE (
					COALESCE(st.mastered, 0) > ?
					OR (COALESCE(st.mastered, 0) = ? AND COALESCE(st.secondary, 0) > ?)
					OR (COALESCE(st.mastered, 0) = ? AND COALESCE(st.secondary, 0) = ? AND COALESCE(st.total_correct, 0) > ?)
					OR (COALESCE(st.mastered, 0) = ? AND COALESCE(st.secondary, 0) = ? AND COALESCE(st.total_correct, 0) = ? AND u.id < ?)
				)
			`, aggSQL)
			countArgs := make([]any, 0, len(aggArgs)+10)
			countArgs = append(countArgs, aggArgs...)
			countArgs = append(countArgs,
				rawSelf.Mastered,
				rawSelf.Mastered, rawSelf.Secondary,
				rawSelf.Mastered, rawSelf.Secondary, rawSelf.TotalCorrect,
				rawSelf.Mastered, rawSelf.Secondary, rawSelf.TotalCorrect, rawSelf.UserID,
			)
			var ahead int
			if err := s.sqlDB.QueryRowContext(ctx, countSQL, countArgs...).Scan(&ahead); err != nil {
				return nil, fmt.Errorf("count %s myRank: %w", spec.Type, err)
			}
			rankVal := ahead + 1
			myRank = &rankVal
			entry := buildStudyEntry(rankVal, rawSelf, isVocab, vocabTotal, grammarTotal, nowMs, snap.QuizBank)
			myEntry = &entry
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

func availableBoards(boards map[string]BoardSpec) []BoardSpec {
	ordered := []string{"wins", "best_streak", "vocab_mastery", "grammar_mastery", "net_wins", "win_rate", "total_parries", "losses"}
	seen := make(map[string]bool, len(ordered))
	avail := make([]BoardSpec, 0, 4)
	for _, key := range ordered {
		seen[key] = true
		if b, ok := boards[key]; ok && b.Enabled {
			avail = append(avail, b)
		}
	}
	var extras []string
	for key, b := range boards {
		if !seen[key] && b.Enabled {
			extras = append(extras, key)
		}
	}
	sort.Strings(extras)
	for _, key := range extras {
		avail = append(avail, boards[key])
	}
	return avail
}

func enabledGrammarQuestionIDs(snap *catalog.Snapshot) []string {
	if snap == nil || snap.QuizBank == nil {
		return nil
	}
	ids := make([]string, 0, 256)
	for _, q := range snap.QuizBank.Questions {
		if q.Enabled && q.Subject == "english_grammar" && q.ID != "" {
			ids = append(ids, q.ID)
		}
	}
	return ids
}

func activeVocabWordIDs(snap *catalog.Snapshot) []string {
	if snap == nil || snap.Vocab == nil {
		return nil
	}
	ids := make([]string, 0, len(snap.Vocab.Words))
	for _, w := range snap.Vocab.Words {
		if w.ID != "" {
			ids = append(ids, w.ID)
		}
	}
	return ids
}

func buildVocabAggSQL(wordIDs []string, nowMs int64, filterUserID int64) (string, []any) {
	if len(wordIDs) == 0 {
		return `SELECT 0 AS user_id, 0 AS mastered, 0 AS secondary, 0 AS extra, 0 AS total_correct WHERE 1 = 0`, nil
	}
	ph := makePlaceholders(len(wordIDs))
	args := make([]any, 0, len(wordIDs)+2)
	args = append(args, nowMs)
	where := "WHERE word_id IN (" + ph + ")"
	for _, id := range wordIDs {
		args = append(args, id)
	}
	if filterUserID > 0 {
		where += " AND user_id = ?"
		args = append(args, filterUserID)
	}
	q := fmt.Sprintf(`
		SELECT
			user_id,
			SUM(CASE WHEN mastery_level >= 2 THEN 1 ELSE 0 END) AS mastered,
			SUM(CASE WHEN times_seen > 0 THEN 1 ELSE 0 END) AS secondary,
			SUM(CASE WHEN mastery_level > 0 AND next_review_at > 0 AND next_review_at <= ? THEN 1 ELSE 0 END) AS extra,
			SUM(times_correct) AS total_correct
		FROM vocab_word_state
		%s
		GROUP BY user_id
	`, where)
	return q, args
}

func buildGrammarAggSQL(grammarIDs []string, filterUserID int64) (string, []any) {
	if len(grammarIDs) == 0 {
		return `SELECT 0 AS user_id, 0 AS mastered, 0 AS secondary, 0 AS extra, 0 AS total_correct WHERE 1 = 0`, nil
	}
	ph := makePlaceholders(len(grammarIDs))
	args := make([]any, 0, len(grammarIDs)+1)
	where := "WHERE question_id IN (" + ph + ")"
	for _, id := range grammarIDs {
		args = append(args, id)
	}
	if filterUserID > 0 {
		where += " AND user_id = ?"
		args = append(args, filterUserID)
	}
	q := fmt.Sprintf(`
		SELECT
			user_id,
			SUM(CASE WHEN mastery_level >= 2 THEN 1 ELSE 0 END) AS mastered,
			SUM(CASE WHEN times_seen > 0 THEN 1 ELSE 0 END) AS secondary,
			0 AS extra,
			SUM(times_correct) AS total_correct
		FROM quiz_questions_state
		%s
		GROUP BY user_id
	`, where)
	return q, args
}

func makePlaceholders(n int) string {
	if n <= 0 {
		return ""
	}
	return strings.TrimRight(strings.Repeat("?,", n), ",")
}

func scanStudyStatsRow(sc rowScanner) (studyStatsRow, error) {
	var r studyStatsRow
	var autoInt int
	err := sc.Scan(
		&r.UserID, &r.Username, &r.DisplayName,
		&r.RegisteredGrade, &r.GradeAnchorYear, &autoInt,
		&r.ActiveMechaID,
		&r.Mastered, &r.Secondary, &r.Extra, &r.TotalCorrect,
	)
	r.AutoPromoteGrade = autoInt == 1
	return r, err
}

func buildStudyEntry(rank int, r studyStatsRow, isVocab bool, vocabTotal, grammarTotal int, nowMs int64, qb *catalog.QuizBankFile) LeaderboardEntry {
	gradeInfo := catalog.ResolveEffectiveGrade(catalog.GradeAnchorInput{
		RegisteredGrade:  r.RegisteredGrade,
		GradeAnchorYear:  r.GradeAnchorYear,
		AutoPromoteGrade: r.AutoPromoteGrade,
	}, nowMs, qb)

	entry := LeaderboardEntry{
		Rank:           rank,
		UserID:         r.UserID,
		Username:       r.Username,
		DisplayName:    r.DisplayName,
		EffectiveGrade: gradeInfo.EffectiveGrade,
		ActiveMechaID:  r.ActiveMechaID,
	}
	if isVocab {
		vm, vl, vd, vt := r.Mastered, r.Secondary, r.Extra, vocabTotal
		entry.VocabMastered = &vm
		entry.VocabLearned = &vl
		entry.VocabDue = &vd
		entry.VocabTotal = &vt
	} else {
		gm, gs, gc, gt := r.Mastered, r.Secondary, r.TotalCorrect, grammarTotal
		entry.GrammarMastered = &gm
		entry.GrammarSeen = &gs
		entry.GrammarCorrect = &gc
		entry.GrammarTotal = &gt
	}
	return entry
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
