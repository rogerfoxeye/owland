package quiz

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"os"
	"strings"
	"time"
	_ "time/tzdata"
	"unicode/utf8"

	"owland/server/internal/auth"
	"owland/server/internal/catalog"
)

var (
	ErrNoQuestionsForGrade = errors.New("NO_QUESTIONS_FOR_GRADE")
	ErrCooldownActive      = errors.New("QUIZ_COOLDOWN_ACTIVE")
	ErrDailyLimitReached   = errors.New("QUIZ_DAILY_LIMIT_REACHED")
	ErrInstanceNotFound    = errors.New("QUIZ_INSTANCE_NOT_FOUND")
	ErrInstanceConsumed    = errors.New("QUIZ_INSTANCE_CONSUMED")
	ErrInvalidPayload      = errors.New("QUIZ_INVALID_PAYLOAD")
	ErrChestNotFound       = errors.New("CHEST_NOT_FOUND")
	ErrChestAlreadyOpened  = errors.New("CHEST_ALREADY_OPENED")
	ErrAdminOnly           = errors.New("ADMIN_ONLY")
)

type CooldownError struct {
	RetryAfterMs    int64
	CooldownUntilMs int64
}

func (e *CooldownError) Error() string {
	return fmt.Sprintf("%s (retry_after_ms=%d)", ErrCooldownActive.Error(), e.RetryAfterMs)
}

func (e *CooldownError) Unwrap() error { return ErrCooldownActive }

type DailyLimitError struct {
	AnsweredCount int
	DailyLimit    int
	IsWeekend     bool
}

func (e *DailyLimitError) Error() string {
	return fmt.Sprintf("%s (answered=%d, limit=%d)", ErrDailyLimitReached.Error(), e.AnsweredCount, e.DailyLimit)
}

func (e *DailyLimitError) Unwrap() error { return ErrDailyLimitReached }

// SessionState 对应 GET /api/quiz/state 以及发题/判题同步返回的会话状态。
type SessionState struct {
	EffectiveGrade       string   `json:"effectiveGrade"`
	EffectiveTerm        string   `json:"effectiveTerm"`
	DailyAnsweredCount   int      `json:"daily_answered_count"`
	DailyFullLimit       int      `json:"daily_full_limit"`
	DailyHalfLimit       int      `json:"daily_half_limit"`
	DailyLimitReached    bool     `json:"daily_limit_reached"`
	IsWeekendLimit       bool     `json:"is_weekend_limit"`
	DailyRewardMult      float64  `json:"daily_reward_multiplier"`
	CurrentDifficulty    string   `json:"current_difficulty"`
	Streak               int      `json:"streak"`
	ConsecutiveWrong     int      `json:"consecutive_wrong"`
	RoundProgress        int      `json:"round_progress"`
	RoundFirstTryCorrect int      `json:"round_first_try_correct"`
	RoundSlots           []string `json:"round_slots"`
	FocusMode            bool     `json:"focus_mode"`
	FocusRecoveryStreak  int      `json:"focus_recovery_streak"`
	CooldownUntilMs      int64    `json:"cooldown_until_ms"`
	PendingRetryCount    int      `json:"pending_retry_count"`
	UnopenedChests       int      `json:"unopened_chests"`
}

// PublicBlank 暴露给前端的多空题槽位元数据（严格剥离 answer/accept）。
type PublicBlank struct {
	Label       string `json:"label"`
	Kind        string `json:"kind"` // "number" | "text"
	Unit        string `json:"unit,omitempty"`
	Placeholder string `json:"placeholder,omitempty"`
}

// PublicGrid 暴露给前端的网格参数（严格剥离 expectedPoints，仅告知所需点数）。
type PublicGrid struct {
	Cols               int      `json:"cols"`
	Rows               int      `json:"rows"`
	Mode               string   `json:"mode"`
	AxisX              *int     `json:"axisX,omitempty"`
	AxisY              *int     `json:"axisY,omitempty"`
	GivenPoints        [][2]int `json:"givenPoints,omitempty"`
	TargetArea         float64  `json:"targetArea,omitempty"`
	TranslateDx        int      `json:"translateDx,omitempty"`
	TranslateDy        int      `json:"translateDy,omitempty"`
	PromptLabel        string   `json:"promptLabel,omitempty"`
	RequiredPointCount int      `json:"required_point_count,omitempty"`
}

type QuestionPayload struct {
	InstanceID    string              `json:"instance_id"`
	QuestionKey   string              `json:"question_key"`
	Grade         string              `json:"grade"`
	Term          string              `json:"term,omitempty"`
	UnitID        string              `json:"unit_id,omitempty"`
	UnitName      string              `json:"unit_name,omitempty"`
	UnitOrder     int                 `json:"unit_order,omitempty"`
	Subject       string              `json:"subject"`
	CurriculumTag string              `json:"curriculum_tag"`
	KnowledgeTag  string              `json:"knowledge_tag"`
	QuestionType  string              `json:"question_type"`
	Difficulty    string              `json:"difficulty"`
	Stem          string              `json:"stem"`
	Options       []string            `json:"options"`
	InputHint     *string             `json:"input_hint"`
	UnitLabel     *string             `json:"unit_label"`
	InputMode     string              `json:"input_mode,omitempty"`
	Blanks        []PublicBlank       `json:"blanks,omitempty"`
	Tokens        []string            `json:"tokens,omitempty"`
	OrderMode     string              `json:"order_mode,omitempty"`
	AudioURL      string              `json:"audio_url,omitempty"`
	PassageID     string              `json:"passage_id,omitempty"`
	PassageTitle  string              `json:"passage_title,omitempty"`
	Passage       string              `json:"passage,omitempty"`
	Figure        *catalog.QuizFigure `json:"figure,omitempty"`
	Grid          *PublicGrid         `json:"grid,omitempty"`
	Hint          string              `json:"hint,omitempty"`
	IssuedAtMs    int64               `json:"issued_at_ms"`
	MinThinkMs    int64               `json:"min_think_ms"`
	IsRetry       bool                `json:"is_retry"`
	AttemptNo     int                 `json:"attempt_no"`
	RewardEnabled bool                `json:"reward_enabled"`
	Session       SessionState        `json:"session"`
}

type NextRequest struct {
	Subject string `json:"subject"`
	Topic   string `json:"topic"`
}

type SubmitRequest struct {
	InstanceID    string   `json:"instance_id"`
	ChosenIndex   *int     `json:"chosen_index,omitempty"`
	ChosenIndices []int    `json:"chosen_indices,omitempty"`
	AnswerText    *string  `json:"answer_text,omitempty"`
	AnswerTexts   []string `json:"answer_texts,omitempty"`
	OrderedTokens []string `json:"ordered_tokens,omitempty"`
	PlotPoints    [][2]int `json:"plot_points,omitempty"`
}

type RewardDelta struct {
	Credits    int `json:"credits"`
	Alloys     int `json:"alloys"`
	Tickets    int `json:"tickets"`
	BattleFuel int `json:"battleFuel"`
}

type ChestSummary struct {
	ID              int64  `json:"id"`
	SetID           string `json:"set_id"`
	Tier            string `json:"tier"`
	Label           string `json:"label"`
	FirstTryCorrect int    `json:"first_try_correct"`
	SetSize         int    `json:"set_size"`
	Tickets         int    `json:"tickets"`
	Crystals        int    `json:"crystals"`
	Credits         int    `json:"credits"`
	Alloys          int    `json:"alloys"`
	Opened          bool   `json:"opened"`
	OpenedAt        int64  `json:"opened_at"`
	CreatedAt       int64  `json:"created_at"`
}

type OpenChestResult struct {
	Chest       ChestSummary  `json:"chest"`
	BonusChipID *string       `json:"bonus_chip_id"`
	Wallet      WalletSummary `json:"wallet"`
}

type CooldownCard struct {
	KnowledgeTag string `json:"knowledge_tag"`
	TipTitle     string `json:"tip_title"`
	TipBody      string `json:"tip_body"`
	DowngradedTo string `json:"downgraded_to"`
	LockMs       int64  `json:"lock_ms"`
}

type WalletSummary struct {
	Credits            int `json:"credits"`
	Alloys             int `json:"alloys"`
	Crystals           int `json:"crystals"`
	Tickets            int `json:"tickets"`
	BattleFuel         int `json:"battleFuel"`
	MaxBattleFuel      int `json:"maxBattleFuel"`
	BattleFuelProgress int `json:"battleFuelProgress"`
	QuestionsPerBattle int `json:"questionsPerBattle"`
}

type SubmitResponse struct {
	InstanceID           string        `json:"instance_id"`
	Verdict              string        `json:"verdict"`
	IsAnswerCorrect      bool          `json:"is_answer_correct"`
	CorrectIndex         *int          `json:"correct_index"`
	CorrectIndices       []int         `json:"correct_indices,omitempty"`
	Transcript           string        `json:"transcript,omitempty"`
	CorrectPoints        [][2]int      `json:"correct_points,omitempty"`
	CorrectAnswerDisplay string        `json:"correct_answer_display"`
	Explanation          string        `json:"explanation"`
	ElapsedMs            int64         `json:"elapsed_ms"`
	AttemptNo            int           `json:"attempt_no"`
	AttemptRewardRatio   float64       `json:"attempt_reward_ratio"`
	ExplanationLockMs    int64         `json:"explanation_lock_ms"`
	Reward               RewardDelta   `json:"reward"`
	ChestReward          *ChestSummary `json:"chest_reward"`
	CooldownCard         *CooldownCard `json:"cooldown_card"`
	NoticeMessage        *string       `json:"notice_message"`
	Session              SessionState  `json:"session"`
	Wallet               WalletSummary `json:"wallet"`
	RewardEnabled        bool          `json:"reward_enabled"`
}

// attemptMeta 持久化在 quiz_attempts.meta_json，支持 9 类题型判题与题库热重载免疫。
type attemptMeta struct {
	CorrectIndices    []int                  `json:"correctIndices,omitempty"`
	Blanks            []catalog.QuizBlankDef `json:"blanks,omitempty"`
	ExpectedTokens    []string               `json:"expectedTokens,omitempty"`
	Tokens            []string               `json:"tokens,omitempty"`
	OrderMode         string                 `json:"orderMode,omitempty"`
	Accept            []string               `json:"accept,omitempty"`
	CaseSensitive     bool                   `json:"caseSensitive,omitempty"`
	IgnorePunctuation bool                   `json:"ignorePunctuation"`
	Transcript        string                 `json:"transcript,omitempty"`
	Grid              *catalog.GridSpec      `json:"grid,omitempty"`
	Tolerance         float64                `json:"tolerance,omitempty"`
	Unit              string                 `json:"unit,omitempty"`
	InputMode         string                 `json:"inputMode,omitempty"`
	MustBeSimplified  bool                   `json:"mustBeSimplified,omitempty"`
	PassageID         string                 `json:"passageId,omitempty"`
	WordID            string                 `json:"wordId,omitempty"`
}

// VocabUnitProgress 表示单个词汇单元的学习与掌握统计。
type VocabUnitProgress struct {
	ID             string `json:"id"`
	Order          int    `json:"order"`
	Label          string `json:"label"`
	Total          int    `json:"total"`
	Learned        int    `json:"learned"`
	Mastered       int    `json:"mastered"`
	DueReviewCount int    `json:"dueReviewCount"`
}

// VocabWordItem 表示单词本列表中的单词及其掌握状态。
type VocabWordItem struct {
	ID             string `json:"id"`
	Word           string `json:"word"`
	Phonetic       string `json:"phonetic,omitempty"`
	POS            string `json:"pos,omitempty"`
	Zh             string `json:"zh"`
	UnitID         string `json:"unitId"`
	UnitOrder      int    `json:"unitOrder"`
	Example        string `json:"example,omitempty"`
	ExampleZh      string `json:"exampleZh,omitempty"`
	TimesSeen      int    `json:"timesSeen"`
	TimesCorrect   int    `json:"timesCorrect"`
	MasteryLevel   int    `json:"masteryLevel"`
	SRIntervalDays int    `json:"srIntervalDays"`
	NextReviewAt   int64  `json:"nextReviewAt"`
	Mastered       bool   `json:"mastered"`
}

// VocabOverview 对应 GET /api/vocab/overview?unit=N 响应。
type VocabOverview struct {
	TotalWords     int                 `json:"totalWords"`
	LearnedWords   int                 `json:"learnedWords"`
	MasteredWords  int                 `json:"masteredWords"`
	DueReviewCount int                 `json:"dueReviewCount"`
	Units          []VocabUnitProgress `json:"units"`
	Words          []VocabWordItem     `json:"words,omitempty"`
}

// dailyMeta 持久化在 user_daily_quiz.recent_fast_json，免改表结构完整支撑 7 层防乱选状态机。
type dailyMeta struct {
	RecentWindow        []recentEvent     `json:"recentWindow"`
	Streak              int               `json:"streak"`
	RoundSlots          []string          `json:"roundSlots"`
	RoundDiffSum        int               `json:"roundDiffSum,omitempty"`
	RoundSubCappedCount int               `json:"roundSubCappedCount,omitempty"`
	FocusMode           bool              `json:"focusMode"`
	FocusRecoveryStreak int               `json:"focusRecoveryStreak"`
	CurrentDifficulty   string            `json:"currentDifficulty"`
	SubjectDifficulty   map[string]string `json:"subjectDifficulty,omitempty"`
	SubjectAnswered     map[string]int    `json:"subjectAnswered,omitempty"`
	SubjectDowngrade    map[string]int    `json:"subjectDowngrade,omitempty"`
	SubjectStreak       map[string]int    `json:"subjectStreak,omitempty"`
}

func difficultyWeight(diff string) int {
	switch diff {
	case "hard":
		return 3
	case "medium":
		return 2
	default:
		return 1
	}
}

func (m *dailyMeta) difficultyForSubject(subject string) string {
	if m.SubjectDifficulty != nil {
		if d := m.SubjectDifficulty[subject]; d == "easy" || d == "medium" || d == "hard" {
			return d
		}
	}
	return "easy"
}

func (m *dailyMeta) setDifficultyForSubject(subject, diff string) {
	if m.SubjectDifficulty == nil {
		m.SubjectDifficulty = make(map[string]string)
	}
	m.SubjectDifficulty[subject] = diff
	// 若其他学科仍处于降档保护期，避免无关学科的升档覆盖全局 CurrentDifficulty
	if m.maxDowngradeRemaining() == 0 || m.downgradeForSubject(subject) > 0 {
		m.CurrentDifficulty = diff
	}
}

func (m *dailyMeta) streakForSubject(subject string) int {
	if m.SubjectStreak == nil {
		return 0
	}
	return m.SubjectStreak[subject]
}

func (m *dailyMeta) setStreakForSubject(subject string, n int) {
	if m.SubjectStreak == nil {
		m.SubjectStreak = make(map[string]int)
	}
	if n <= 0 {
		delete(m.SubjectStreak, subject)
	} else {
		m.SubjectStreak[subject] = n
	}
}

func (m *dailyMeta) downgradeForSubject(subject string) int {
	if m.SubjectDowngrade == nil {
		return 0
	}
	return m.SubjectDowngrade[subject]
}

func (m *dailyMeta) setDowngradeForSubject(subject string, n int) {
	if m.SubjectDowngrade == nil {
		m.SubjectDowngrade = make(map[string]int)
	}
	if n <= 0 {
		delete(m.SubjectDowngrade, subject)
	} else {
		m.SubjectDowngrade[subject] = n
	}
}

func (m *dailyMeta) maxDowngradeRemaining() int {
	maxV := 0
	for _, v := range m.SubjectDowngrade {
		if v > maxV {
			maxV = v
		}
	}
	return maxV
}

type recentEvent struct {
	Fast    bool `json:"fast"`
	Correct bool `json:"correct"`
}

type dailyRow struct {
	DayKey                     string
	AnsweredCount              int
	CorrectCount               int
	FirstTryCorrectCount       int
	CurrentSetID               string
	CurrentSetProgress         int
	CurrentSetFirstTryCorrect  int
	ConsecutiveWrong           int
	CooldownUntilMs            int64
	SameSlotLast               int
	SameSlotStreak             int
	Meta                       dailyMeta
	DowngradeRemaining         int
}

type Service struct {
	sqlDB          *sql.DB
	catalog        *catalog.Store
	Now            func() time.Time
	AdminUsernames map[string]bool
}

func NewService(sqlDB *sql.DB, cat *catalog.Store) *Service {
	admins := map[string]bool{}
	for _, name := range strings.Split(os.Getenv("OWLAND_ADMIN_USERS"), ",") {
		if trimmed := strings.ToLower(strings.TrimSpace(name)); trimmed != "" {
			admins[trimmed] = true
		}
	}
	return &Service{
		sqlDB:          sqlDB,
		catalog:        cat,
		Now:            time.Now,
		AdminUsernames: admins,
	}
}

func (s *Service) IsAdmin(u *auth.User) bool {
	if u == nil {
		return false
	}
	lower := strings.ToLower(strings.TrimSpace(u.Username))
	return s.AdminUsernames[u.Username] || s.AdminUsernames[lower]
}

func (s *Service) ReloadQuizBank(u *auth.User) (string, int, error) {
	if !s.IsAdmin(u) {
		return "", 0, ErrAdminOnly
	}
	if err := s.catalog.ReloadQuizBank(); err != nil {
		return "", 0, err
	}
	snap := s.catalog.Snapshot()
	return snap.CatalogHash, len(snap.QuizBank.Questions), nil
}

// GetState 返回当前有效年级、学期与当日 7 层防乱选会话状态。
func (s *Service) GetState(ctx context.Context, user *auth.User) (*SessionState, error) {
	snap := s.catalog.Snapshot()
	now := s.Now()
	nowMs := now.UnixMilli()
	dayKey := shanghaiDayKey(now, snap.QuizBank.AcademicYear.Timezone)
	isWeekend := isWeekendInTZ(now, snap.QuizBank.AcademicYear.Timezone)
	effGrade, effTerm := s.resolveGradeAndTerm(user, nowMs, snap)

	var out SessionState
	err := withImmediateTx(ctx, s.sqlDB, func(conn *sql.Conn) error {
		dr, err := loadOrInitDailyRow(ctx, conn, user.ID, dayKey, nowMs, snap)
		if err != nil {
			return err
		}
		pendingRetry, err := countPendingRetries(ctx, conn, user.ID, effGrade, effTerm, user.UnitProgress, snap, "", true)
		if err != nil {
			return err
		}
		unopenedChests, err := countUnopenedChests(ctx, conn, user.ID)
		if err != nil {
			return err
		}
		out = buildSessionState(dr, effGrade, effTerm, "", pendingRetry, unopenedChests, snap, isWeekend)
		return nil
	})
	if err != nil {
		return nil, err
	}
	return &out, nil
}

// NextQuestion 按有效年级、学期与已解锁单元上限过滤题库，优先调度到期错题回炉，并按单元/难度层层递进抽题。
func (s *Service) NextQuestion(ctx context.Context, user *auth.User, subjectFilter string) (*QuestionPayload, error) {
	return s.nextQuestion(ctx, user, subjectFilter, "")
}

func (s *Service) nextQuestion(ctx context.Context, user *auth.User, subjectFilter, topic string) (*QuestionPayload, error) {
	snap := s.catalog.Snapshot()
	now := s.Now()
	nowMs := now.UnixMilli()
	dayKey := shanghaiDayKey(now, snap.QuizBank.AcademicYear.Timezone)
	isWeekend := isWeekendInTZ(now, snap.QuizBank.AcademicYear.Timezone)
	dailyLimit := snap.Progression.Quiz.EffectiveDailyLimit(isWeekend)
	hardLimitEnabled := snap.Progression.Quiz.DailyEyeCareCap.IsHardLimitEnabled()
	effGrade, effTerm := s.resolveGradeAndTerm(user, nowMs, snap)

	subjectFilter = strings.TrimSpace(strings.ToLower(subjectFilter))
	if subjectFilter == "" {
		subjectFilter = "all"
	}
	if subjectFilter != "all" {
		if sub, ok := snap.SubjectByID[subjectFilter]; !ok || !sub.Enabled {
			return nil, fmt.Errorf("%w: 不支持的学科 %q", ErrInvalidPayload, subjectFilter)
		}
	}

	// 过滤当前有效年级、学期、已解锁单元上限内的启用题库
	eligible := make([]catalog.QuizQuestion, 0, len(snap.QuizBank.Questions))
	qByID := make(map[string]catalog.QuizQuestion, len(snap.QuizBank.Questions))
	for _, q := range snap.QuizBank.Questions {
		if subjectFilter == "math_practice" && topic != "" && q.UnitID != topic {
			continue
		}
		if !questionMatchesGradeTermUnit(q, effGrade, effTerm, user.UnitProgress) {
			continue
		}
		if subjectFilter == "all" {
			// 常规"全部"综合刷题排除跨年级专项轨与纯学无奖励学科
			if q.Grade == "all" || !isSubjectRewardEnabled(q.Subject, snap) {
				continue
			}
		} else if q.Subject != subjectFilter {
			continue
		}
		eligible = append(eligible, q)
		qByID[q.ID] = q
	}
	if len(eligible) == 0 {
		subLabel := "当前范围"
		if subjectFilter != "all" {
			if sub, ok := snap.SubjectByID[subjectFilter]; ok {
				subLabel = sub.Label
			}
		}
		if subjectFilter == "english_vocab" || subjectFilter == "english_grammar" {
			return nil, fmt.Errorf("%w: %s 暂无可用题目，可在设置中调整专项进度", ErrNoQuestionsForGrade, subLabel)
		}
		termLabel := "上学期"
		if effTerm == "b" {
			termLabel = "下学期"
		}
		gLabel := effGrade
		if g, ok := snap.GradeByID[effGrade]; ok {
			gLabel = g.Label
		}
		return nil, fmt.Errorf("%w: %s%s · %s 暂无可用题目，可在设置中调整学期或已学单元进度", ErrNoQuestionsForGrade, gLabel, termLabel, subLabel)
	}

	var payload *QuestionPayload
	err := withImmediateTx(ctx, s.sqlDB, func(conn *sql.Conn) error {
		dr, err := loadOrInitDailyRow(ctx, conn, user.ID, dayKey, nowMs, snap)
		if err != nil {
			return err
		}
		subjectIsPureStudy := subjectFilter != "all" && !isSubjectRewardEnabled(subjectFilter, snap)
		// L7: 常规有奖励科目每日硬上限拦截（周一至周五 30 题 / 周六周日 60 题；纯学专项豁免）
		if !subjectIsPureStudy && hardLimitEnabled && dr.AnsweredCount >= dailyLimit {
			return &DailyLimitError{
				AnsweredCount: dr.AnsweredCount,
				DailyLimit:    dailyLimit,
				IsWeekend:     isWeekend,
			}
		}
		// L4: 冷静期拦截 -> 429（纯学专项不受激励冷静期阻断）
		if !subjectIsPureStudy && dr.CooldownUntilMs > nowMs {
			return &CooldownError{
				RetryAfterMs:    dr.CooldownUntilMs - nowMs,
				CooldownUntilMs: dr.CooldownUntilMs,
			}
		}

		// 单用户同时仅保留 1 道活跃未作答题，防止并发预取囤题绕过逐题最小思考锁
		if _, err := conn.ExecContext(ctx, `
			UPDATE quiz_attempts SET status = 'abandoned' WHERE user_id = ? AND status = 'issued'
		`, user.ID); err != nil {
			return fmt.Errorf("abandon stale issued attempts: %w", err)
		}

		// L1: 优先检查错题回炉队列中已到期的题目（remaining_gap <= 0）
		var picked catalog.QuizQuestion
		isRetry := false
		attemptNo := 1

		var retryQID string
		var requeuedCount int
		rows, err := conn.QueryContext(ctx, `
			SELECT question_id, requeued_count
			FROM quiz_wrong_queue
			WHERE user_id = ? AND remaining_gap <= 0
			ORDER BY created_at ASC
		`, user.ID)
		if err != nil {
			return fmt.Errorf("query due wrong queue: %w", err)
		}
		var staleVocabRetryIDs []string
		for rows.Next() {
			var qid string
			var rc int
			if err := rows.Scan(&qid, &rc); err != nil {
				rows.Close()
				return err
			}
			if q, ok := qByID[qid]; ok {
				if isVocabTemplateQuestion(q) {
					staleVocabRetryIDs = append(staleVocabRetryIDs, qid)
					continue
				}
				retryQID = qid
				requeuedCount = rc
				picked = q
				isRetry = true
				attemptNo = requeuedCount + 1
				break
			}
		}
		rows.Close()
		for _, sid := range staleVocabRetryIDs {
			_, _ = conn.ExecContext(ctx, `DELETE FROM quiz_wrong_queue WHERE user_id = ? AND question_id = ?`, user.ID, sid)
		}

		if !isRetry {
			// 优先续出同一轮内已开始作答的阅读篇章（passage_id）剩余未答题
			setSize := snap.Progression.Quiz.SetSize
			if setSize <= 0 {
				setSize = 5
			}
			pickedPassage := false
			if dr.CurrentSetProgress > 0 && dr.CurrentSetProgress < setSize {
				var ok bool
				picked, ok, err = pickNextPassageQuestion(ctx, conn, user.ID, dr.CurrentSetID, eligible, qByID)
				if err != nil {
					return err
				}
				pickedPassage = ok
			}
			if !pickedPassage {
				// 常规选新题：艾宾浩斯到期复习 → 单元顺序+薄弱知识点优先 → 未掌握由易到难
				targetDiff := dr.Meta.difficultyForSubject(subjectFilter)
				strictDown := dr.Meta.downgradeForSubject(subjectFilter) > 0
				if subjectFilter == "all" {
					targetDiff = dr.Meta.CurrentDifficulty
					strictDown = dr.DowngradeRemaining > 0
				}
				picked, err = pickProgressiveQuestion(ctx, conn, user.ID, eligible, targetDiff, strictDown, nowMs)
				if err != nil {
					return err
				}
			}
		}
		_ = retryQID

		var rendered *RenderedQuestion
		if picked.Template != nil && catalog.IsVocabTemplateKind(picked.Template.Kind) {
			targetWord, err := pickTargetVocabWord(ctx, conn, user.ID, picked, snap, nowMs)
			if err != nil {
				return fmt.Errorf("pick vocab word for %s: %w", picked.ID, err)
			}
			rendered, err = RenderVocabQuestion(picked, snap, targetWord)
			if err != nil {
				return fmt.Errorf("render vocab question %s: %w", picked.ID, err)
			}
		} else {
			rendered, err = RenderQuestion(picked)
			if err != nil {
				return fmt.Errorf("render question %s: %w", picked.ID, err)
			}
		}

		instanceID, err := randomHexID(16)
		if err != nil {
			return err
		}

		minThinkSec := picked.MinThinkSec
		if cfgSec, ok := snap.Progression.Quiz.AntiGuess.MinThinkSec[picked.Difficulty]; ok && cfgSec > minThinkSec {
			minThinkSec = cfgSec
		}
		if minThinkSec <= 0 {
			minThinkSec = 2.5
		}
		minThinkMs := int64(math.Round(minThinkSec * 1000))

		optBytes, _ := json.Marshal(rendered.Options)
		orderBytes, _ := json.Marshal(rendered.ShuffledOrder)

		ignorePunct := true
		if picked.IgnorePunctuation != nil {
			ignorePunct = *picked.IgnorePunctuation
		}
		caseSens := false
		if picked.CaseSensitive != nil {
			caseSens = *picked.CaseSensitive
		}
		acceptList := append([]string(nil), picked.Accept...)
		if len(rendered.Accept) > 0 {
			acceptList = append(acceptList, rendered.Accept...)
		}
		meta := attemptMeta{
			CorrectIndices:    rendered.CorrectIndices,
			Blanks:            rendered.Blanks,
			ExpectedTokens:    rendered.ExpectedTokens,
			Tokens:            rendered.Tokens,
			OrderMode:         picked.OrderMode,
			Accept:            acceptList,
			CaseSensitive:     caseSens,
			IgnorePunctuation: ignorePunct,
			Transcript:        picked.Transcript,
			Grid:              rendered.Grid,
			Tolerance:         picked.Tolerance,
			Unit:              picked.Unit,
			InputMode:         picked.InputMode,
			MustBeSimplified:  picked.MustBeSimplified != nil && *picked.MustBeSimplified,
			PassageID:         picked.PassageID,
			WordID:            rendered.WordID,
		}
		metaBytes, err := json.Marshal(meta)
		if err != nil {
			return fmt.Errorf("marshal quiz_attempt meta_json: %w", err)
		}

		if _, err := conn.ExecContext(ctx, `
			INSERT INTO quiz_attempts (
				id, user_id, question_id, grade, subject, difficulty, question_type,
				prompt_rendered, options_json, shuffled_order_json, expected_answer, explanation_rendered,
				meta_json, min_think_ms, issued_at_ms, submitted_at_ms, attempt_count, status,
				first_try_correct, set_id, set_index, last_slot_index,
				credits_awarded, alloy_awarded, reward_multiplier, explanation_unlock_at_ms, created_at
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, 'issued', 0, ?, ?, -1, 0, 0, 1.0, 0, ?)
		`,
			instanceID, user.ID, picked.ID, picked.Grade, picked.Subject, picked.Difficulty, picked.Type,
			rendered.Prompt, string(optBytes), string(orderBytes), rendered.ExpectedAnswer, rendered.Explanation,
			string(metaBytes), minThinkMs, nowMs, attemptNo, dr.CurrentSetID, dr.CurrentSetProgress, nowMs,
		); err != nil {
			return fmt.Errorf("insert quiz_attempt: %w", err)
		}

		// 仅确保行存在，不提前递增 times_seen（避免放弃未答题目虚增 tagWeakness）
		if _, err := conn.ExecContext(ctx, `
			INSERT INTO quiz_questions_state (user_id, question_id, times_seen, times_correct, first_try_correct, last_seen_at, last_wrong_at, mastery_level)
			VALUES (?, ?, 0, 0, 0, ?, 0, 0)
			ON CONFLICT(user_id, question_id) DO NOTHING
		`, user.ID, picked.ID, nowMs); err != nil {
			return fmt.Errorf("init quiz_questions_state: %w", err)
		}

		pickedRewardEnabled := isSubjectRewardEnabled(picked.Subject, snap)
		retrySubjectFilter := ""
		if !pickedRewardEnabled {
			retrySubjectFilter = picked.Subject
		}
		pendingRetry, err := countPendingRetries(ctx, conn, user.ID, effGrade, effTerm, user.UnitProgress, snap, retrySubjectFilter, pickedRewardEnabled)
		if err != nil {
			return err
		}
		unopenedChests, err := countUnopenedChests(ctx, conn, user.ID)
		if err != nil {
			return err
		}

		var inputHint *string
		var unitLabel *string
		inputMode := picked.InputMode
		var publicBlanks []PublicBlank
		switch picked.Type {
		case "fill_number":
			h := "输入整数、小数或分数，如 12.5 或 1 1/2"
			if picked.MustBeSimplified != nil && *picked.MustBeSimplified {
				h = "请填写最简分数或最简带分数，如 3/5 或 1 1/2"
			}
			inputHint = &h
			if inputMode == "" {
				inputMode = "number"
			}
			if strings.TrimSpace(picked.Unit) != "" {
				u := picked.Unit
				unitLabel = &u
			}
		case "fill_text":
			h := "输入答案文字"
			if inputMode == "en" {
				h = "输入英文单词或短语"
			} else if inputMode == "math" {
				h = "输入数学表达式或符号（如 3/5、≤、cm²）"
			} else if inputMode == "" {
				inputMode = "text"
			}
			inputHint = &h
		case "multi_blank":
			h := "请依次填完所有空格"
			inputHint = &h
			publicBlanks = make([]PublicBlank, len(rendered.Blanks))
			for i, b := range rendered.Blanks {
				publicBlanks[i] = PublicBlank{
					Label:       b.Label,
					Kind:        b.Kind,
					Unit:        b.Unit,
					Placeholder: b.Placeholder,
				}
			}
		}

		knowledgeTag := picked.Subject
		if len(picked.Tags) > 0 {
			knowledgeTag = picked.Tags[0]
		}

		hintText := picked.Hint
		if rendered.Hint != "" {
			hintText = rendered.Hint
		}
		payloadTerm := effTerm
		if picked.Grade == "all" {
			payloadTerm = "all"
		}
		payload = &QuestionPayload{
			InstanceID:    instanceID,
			QuestionKey:   picked.ID,
			Grade:         picked.Grade,
			Term:          payloadTerm,
			UnitID:        picked.UnitID,
			UnitName:      picked.UnitLabel,
			UnitOrder:     picked.UnitOrder,
			Subject:       picked.Subject,
			CurriculumTag: curriculumTagFor(picked.Grade, effTerm, picked.Subject, snap),
			KnowledgeTag:  knowledgeTag,
			QuestionType:  picked.Type,
			Difficulty:    picked.Difficulty,
			Stem:          rendered.Prompt,
			Options:       rendered.Options,
			InputHint:     inputHint,
			UnitLabel:     unitLabel,
			InputMode:     inputMode,
			Blanks:        publicBlanks,
			Tokens:        rendered.Tokens,
			OrderMode:     picked.OrderMode,
			AudioURL:      picked.AudioURL,
			PassageID:     picked.PassageID,
			PassageTitle:  picked.PassageTitle,
			Passage:       picked.Passage,
			Figure:        rendered.Figure,
			Grid:          sanitizeGridForClient(rendered.Grid),
			Hint:          hintText,
			IssuedAtMs:    nowMs,
			MinThinkMs:    minThinkMs,
			IsRetry:       isRetry,
			AttemptNo:     attemptNo,
			RewardEnabled: isSubjectRewardEnabled(picked.Subject, snap),
			Session:       buildSessionState(dr, effGrade, effTerm, picked.Subject, pendingRetry, unopenedChests, snap, isWeekend),
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	return payload, nil
}

// SubmitAnswer 在 BEGIN IMMEDIATE 事务内原子执行 7 层防乱选判定、发奖、错题回炉与 5 题宝箱结算。
func (s *Service) SubmitAnswer(ctx context.Context, user *auth.User, req SubmitRequest) (*SubmitResponse, error) {
	instanceID := strings.TrimSpace(req.InstanceID)
	if instanceID == "" {
		return nil, fmt.Errorf("%w: instance_id 不能为空", ErrInvalidPayload)
	}

	snap := s.catalog.Snapshot()
	quizCfg := snap.Progression.Quiz
	ag := quizCfg.AntiGuess
	now := s.Now()
	nowMs := now.UnixMilli()
	dayKey := shanghaiDayKey(now, snap.QuizBank.AcademicYear.Timezone)
	isWeekend := isWeekendInTZ(now, snap.QuizBank.AcademicYear.Timezone)
	dailyLimit := quizCfg.EffectiveDailyLimit(isWeekend)
	hardLimitEnabled := quizCfg.DailyEyeCareCap.IsHardLimitEnabled()
	effGrade, effTerm := s.resolveGradeAndTerm(user, nowMs, snap)

	var resp *SubmitResponse
	err := withImmediateTx(ctx, s.sqlDB, func(conn *sql.Conn) error {
		var (
			attUserID      int64
			questionID     string
			grade          string
			subject        string
			difficulty     string
			qType          string
			optionsJSON    string
			expectedAnswer string
			explanation    string
			metaJSON       string
			minThinkMs     int64
			issuedAtMs     int64
			attemptNo      int
			status         string
		)
		err := conn.QueryRowContext(ctx, `
			SELECT user_id, question_id, grade, subject, difficulty, question_type,
				options_json, expected_answer, explanation_rendered, meta_json, min_think_ms, issued_at_ms, attempt_count, status
			FROM quiz_attempts
			WHERE id = ?
		`, instanceID).Scan(
			&attUserID, &questionID, &grade, &subject, &difficulty, &qType,
			&optionsJSON, &expectedAnswer, &explanation, &metaJSON, &minThinkMs, &issuedAtMs, &attemptNo, &status,
		)
		if err == sql.ErrNoRows {
			return ErrInstanceNotFound
		}
		if err != nil {
			return fmt.Errorf("load quiz_attempt: %w", err)
		}
		if attUserID != user.ID {
			return ErrInstanceNotFound
		}
		// L1: 一次性消费防重放与原地重选
		if status != "issued" {
			return ErrInstanceConsumed
		}

		var options []string
		_ = json.Unmarshal([]byte(optionsJSON), &options)
		meta := attemptMeta{IgnorePunctuation: true}
		if strings.HasPrefix(strings.TrimSpace(metaJSON), "{") {
			_ = json.Unmarshal([]byte(metaJSON), &meta)
		}

		// 校验提交载荷与客观正误
		var isAnswerCorrect bool
		chosenSlot := -1
		var correctIndex *int
		var correctIndices []int
		var transcript string
		var correctPoints [][2]int
		correctDisplay := expectedAnswer
		var qDef *catalog.QuizQuestion
		for i := range snap.QuizBank.Questions {
			if snap.QuizBank.Questions[i].ID == questionID {
				qDef = &snap.QuizBank.Questions[i]
				break
			}
		}

		switch qType {
		case "choice", "true_false", "listen_choice":
			if req.ChosenIndex == nil || *req.ChosenIndex < 0 || *req.ChosenIndex >= len(options) {
				return fmt.Errorf("%w: chosen_index 非法", ErrInvalidPayload)
			}
			chosenSlot = *req.ChosenIndex
			for idx, opt := range options {
				if opt == expectedAnswer {
					c := idx
					correctIndex = &c
					break
				}
			}
			isAnswerCorrect = options[chosenSlot] == expectedAnswer
			if qType == "listen_choice" {
				transcript = meta.Transcript
				if transcript == "" && qDef != nil {
					transcript = qDef.Transcript
				}
			}

		case "multi_choice":
			if len(req.ChosenIndices) == 0 {
				return fmt.Errorf("%w: 多选题请至少选择一个选项", ErrInvalidPayload)
			}
			seenIdx := make(map[int]bool, len(req.ChosenIndices))
			for _, ci := range req.ChosenIndices {
				if ci < 0 || ci >= len(options) {
					return fmt.Errorf("%w: 多选题选项索引越界", ErrInvalidPayload)
				}
				if seenIdx[ci] {
					return fmt.Errorf("%w: 多选题选项索引重复", ErrInvalidPayload)
				}
				seenIdx[ci] = true
			}
			correctIndices = append([]int(nil), meta.CorrectIndices...)
			isAnswerCorrect = CheckMultiChoice(req.ChosenIndices, correctIndices)
			parts := make([]string, 0, len(correctIndices))
			for _, ci := range correctIndices {
				if ci >= 0 && ci < len(options) {
					parts = append(parts, options[ci])
				}
			}
			if len(parts) > 0 {
				correctDisplay = strings.Join(parts, "、")
			}

		case "fill_number":
			if req.AnswerText == nil {
				return fmt.Errorf("%w: 填空题 answer_text 不能为空", ErrInvalidPayload)
			}
			rawText := strings.TrimSpace(*req.AnswerText)
			if rawText == "" || utf8.RuneCountInString(rawText) > 32 {
				return fmt.Errorf("%w: 填空题答案长度不合法", ErrInvalidPayload)
			}
			tol := 0.001
			if meta.Tolerance > 0 {
				tol = meta.Tolerance
			} else if qDef != nil && qDef.Tolerance > 0 {
				tol = qDef.Tolerance
			}
			unit := meta.Unit
			if unit == "" && qDef != nil {
				unit = qDef.Unit
			}
			if meta.MustBeSimplified {
				isAnswerCorrect = CheckSimplifiedFraction(rawText, expectedAnswer)
			} else {
				isAnswerCorrect = CheckNumericMatchWithUnit(rawText, expectedAnswer, unit, tol)
			}
			if strings.TrimSpace(unit) != "" {
				correctDisplay = expectedAnswer + " " + unit
			}

		case "multi_blank":
			blanks := meta.Blanks
			if len(blanks) == 0 && qDef != nil {
				blanks = qDef.Blanks
			}
			if len(req.AnswerTexts) != len(blanks) || len(blanks) == 0 {
				return fmt.Errorf("%w: 多空题 answer_texts 数量须等于 %d", ErrInvalidPayload, len(blanks))
			}
			allMatch := true
			for i, b := range blanks {
				raw := strings.TrimSpace(req.AnswerTexts[i])
				if raw == "" || utf8.RuneCountInString(raw) > 64 {
					return fmt.Errorf("%w: 第 %d 空答案不能为空或过长", ErrInvalidPayload, i+1)
				}
				var matched bool
				if b.Kind == "number" {
					tol := b.Tolerance
					if tol <= 0 {
						tol = 0.001
					}
					matched = CheckNumericMatchWithUnit(raw, b.Answer, b.Unit, tol)
					if !matched {
						for _, acc := range b.Accept {
							if CheckNumericMatchWithUnit(raw, acc, b.Unit, tol) {
								matched = true
								break
							}
						}
					}
				} else {
					matched = CheckTextMatchWithMode(raw, b.Answer, b.Accept, b.CaseSensitive, meta.IgnorePunctuation, meta.InputMode)
				}
				if !matched {
					allMatch = false
				}
			}
			isAnswerCorrect = allMatch
			correctDisplay = FormatMultiBlankDisplay(blanks)

		case "fill_text":
			if req.AnswerText == nil {
				return fmt.Errorf("%w: 文本填空题 answer_text 不能为空", ErrInvalidPayload)
			}
			rawText := strings.TrimSpace(*req.AnswerText)
			if rawText == "" || utf8.RuneCountInString(rawText) > 128 {
				return fmt.Errorf("%w: 文本填空题答案长度不合法", ErrInvalidPayload)
			}
			isAnswerCorrect = CheckTextMatchWithMode(rawText, expectedAnswer, meta.Accept, meta.CaseSensitive, meta.IgnorePunctuation, meta.InputMode)

		case "order_tokens":
			if len(req.OrderedTokens) == 0 || len(req.OrderedTokens) > 64 {
				return fmt.Errorf("%w: 排序题 ordered_tokens 数量不合法", ErrInvalidPayload)
			}
			for _, tok := range req.OrderedTokens {
				if strings.TrimSpace(tok) == "" || utf8.RuneCountInString(tok) > 64 {
					return fmt.Errorf("%w: 排序题片段不能为空或过长", ErrInvalidPayload)
				}
			}
			isAnswerCorrect = CheckOrderTokens(req.OrderedTokens, meta.ExpectedTokens)
			correctDisplay = FormatOrderTokensDisplay(meta.ExpectedTokens, meta.OrderMode)

		case "grid_plot":
			grid := meta.Grid
			if grid == nil && qDef != nil {
				grid = qDef.Grid
			}
			if grid == nil {
				return fmt.Errorf("%w: 网格作图题缺少网格元数据", ErrInvalidPayload)
			}
			if len(req.PlotPoints) == 0 || len(req.PlotPoints) > 64 {
				return fmt.Errorf("%w: 网格作图题 plot_points 数量不合法", ErrInvalidPayload)
			}
			seenPts := make(map[[2]int]bool, len(req.PlotPoints))
			for _, pt := range req.PlotPoints {
				if pt[0] < 0 || pt[0] > grid.Cols || pt[1] < 0 || pt[1] > grid.Rows {
					return fmt.Errorf("%w: 格点 (%d,%d) 超出网格范围 [0..%d, 0..%d]", ErrInvalidPayload, pt[0], pt[1], grid.Cols, grid.Rows)
				}
				if seenPts[pt] {
					return fmt.Errorf("%w: 格点 (%d,%d) 重复", ErrInvalidPayload, pt[0], pt[1])
				}
				seenPts[pt] = true
			}
			isAnswerCorrect = CheckGridPlot(req.PlotPoints, grid)
			if len(grid.ExpectedPoints) > 0 {
				correctPoints = append([][2]int(nil), grid.ExpectedPoints...)
			}
			correctDisplay = FormatGridPlotDisplay(grid)

		default:
			return fmt.Errorf("%w: 未知题型 %s", ErrInvalidPayload, qType)
		}

		dr, err := loadOrInitDailyRow(ctx, conn, user.ID, dayKey, nowMs, snap)
		if err != nil {
			return err
		}
		rewardEnabled := isSubjectRewardEnabled(subject, snap)
		// L7: 防止提前预取/并发绕过每日硬上限（周一至周五 30 题 / 周六周日 60 题；纯学专项豁免）
		if rewardEnabled && hardLimitEnabled && dr.AnsweredCount >= dailyLimit {
			return &DailyLimitError{
				AnsweredCount: dr.AnsweredCount,
				DailyLimit:    dailyLimit,
				IsWeekend:     isWeekend,
			}
		}
		// 防止提前批量预取多题绕过连错冷静期（纯学专项豁免）
		if rewardEnabled && dr.CooldownUntilMs > nowMs {
			return &CooldownError{
				RetryAfterMs:    dr.CooldownUntilMs - nowMs,
				CooldownUntilMs: dr.CooldownUntilMs,
			}
		}

		elapsedMs := nowMs - issuedAtMs
		if elapsedMs < 0 {
			elapsedMs = 0
		}

		// 推进同类模式其他错题的回炉间隔计数（每完成一题间隔减 1，纯学与奖励轨互不干扰）
		if err := tickWrongQueueGap(ctx, conn, user.ID, questionID, rewardEnabled, snap); err != nil {
			return fmt.Errorf("tick wrong queue gap: %w", err)
		}

		// L3: 最小思考时间锁
		isTooFast := elapsedMs < minThinkMs
		isNearFast := elapsedMs <= minThinkMs+1200

		verdict := "wrong"
		if isTooFast {
			verdict = "too_fast"
		} else if isAnswerCorrect {
			verdict = "correct"
		}

		var attemptRatio float64
		effectiveRewardMult := 0.0
		var creditsAward int
		var alloyAward int
		var fuelAward int
		var explanationLockMs int64
		var chestReward *ChestSummary
		var cooldownCard *CooldownCard
		var notice string

		if !rewardEnabled {
			// 纯学模式（english_vocab / english_grammar）：0 奖励、0 燃料、0 宝箱、不扣每日配额、不触发惩罚状态机
			// vocab_* 模板题由 vocab_word_state 按词独立调度，不把模板 ID 写入 quiz_wrong_queue
			if meta.WordID != "" {
				if _, err := conn.ExecContext(ctx, `
					DELETE FROM quiz_wrong_queue WHERE user_id = ? AND question_id = ?
				`, user.ID, questionID); err != nil {
					return fmt.Errorf("clear legacy vocab wrong queue row: %w", err)
				}
				switch verdict {
				case "correct":
					notice = "答对啦！纯学模式不计货币与配额，该单词已按艾宾浩斯曲线安排下次复习~"
				case "too_fast":
					if isAnswerCorrect {
						notice = "手速超快！慢一点看清单词，再答一次稳稳掌握哦~"
					} else {
						notice = "别着急抢答呀！慢一点看清题意，稍后为你重点复习这个单词~"
					}
				default:
					notice = "差一点就对啦！该单词已优先排入近期复习巩固~"
				}
			} else if verdict == "correct" {
				if _, err := conn.ExecContext(ctx, `
					DELETE FROM quiz_wrong_queue WHERE user_id = ? AND question_id = ?
				`, user.ID, questionID); err != nil {
					return fmt.Errorf("clear wrong question on correct: %w", err)
				}
				notice = "答对啦！纯学模式不计货币与配额，已按艾宾浩斯曲线安排下次复习~"
			} else if verdict == "too_fast" {
				if isAnswerCorrect {
					notice = "手速超快！慢一点看清题目，再答一次稳稳掌握哦~"
				} else {
					if err := enqueueWrongQuestion(ctx, conn, user.ID, questionID, subject, attemptNo, ag, nowMs); err != nil {
						return err
					}
					notice = "别着急抢答呀！慢一点看清题意，稍后为你安排巩固复习~"
				}
			} else {
				if err := enqueueWrongQuestion(ctx, conn, user.ID, questionID, subject, attemptNo, ag, nowMs); err != nil {
					return err
				}
				notice = "差一点就对啦！已加入错题回顾，按记忆曲线为你重点巩固~"
			}
			if meta.WordID == "" {
				if err := updateQuestionEbbinghausState(ctx, conn, user.ID, questionID, verdict, attemptNo, nowMs); err != nil {
					return err
				}
			}
		} else {
			// L5: 更新盲点行为窗口（同槽位连点仅统计多选一的 choice / listen_choice，不误伤二选一 true_false）
			if (qType == "choice" || qType == "listen_choice") && chosenSlot >= 0 {
				if chosenSlot == dr.SameSlotLast {
					dr.SameSlotStreak++
				} else {
					dr.SameSlotLast = chosenSlot
					dr.SameSlotStreak = 1
				}
			} else {
				dr.SameSlotLast = -1
				dr.SameSlotStreak = 0
			}

			winSize := ag.BlindTapRecentWindow
			if winSize <= 0 {
				winSize = 4
			}
			dr.Meta.RecentWindow = append(dr.Meta.RecentWindow, recentEvent{
				Fast:    isNearFast,
				Correct: isAnswerCorrect && !isTooFast,
			})
			if len(dr.Meta.RecentWindow) > winSize {
				dr.Meta.RecentWindow = dr.Meta.RecentWindow[len(dr.Meta.RecentWindow)-winSize:]
			}

			// 检查是否处于 L5 专注充能模式或解除专注充能模式
			exitedFocusThisTurn := false
			enteredFocusThisTurn := false
			if dr.Meta.FocusMode {
				if verdict == "correct" {
					dr.Meta.FocusRecoveryStreak++
					if dr.Meta.FocusRecoveryStreak >= 2 {
						dr.Meta.FocusMode = false
						dr.Meta.FocusRecoveryStreak = 0
						dr.SameSlotStreak = 0
						dr.Meta.RecentWindow = nil
						exitedFocusThisTurn = true
					}
				} else {
					dr.Meta.FocusRecoveryStreak = 0
				}
			} else {
				sameSlotTrigger := ag.BlindTapSameSlotStreak
				if sameSlotTrigger <= 0 {
					sameSlotTrigger = 5
				}
				triggeredBySlot := (qType == "choice" || qType == "listen_choice") && dr.SameSlotStreak >= sameSlotTrigger
				triggeredByFastLowAcc := false
				if len(dr.Meta.RecentWindow) >= winSize {
					allFast := true
					correctCnt := 0
					for _, ev := range dr.Meta.RecentWindow {
						if !ev.Fast {
							allFast = false
						}
						if ev.Correct {
							correctCnt++
						}
					}
					acc := float64(correctCnt) / float64(len(dr.Meta.RecentWindow))
					maxAcc := ag.BlindTapMaxAccuracy
					if maxAcc <= 0 {
						maxAcc = 0.35
					}
					if allFast && acc < maxAcc {
						triggeredByFastLowAcc = true
					}
				}
				if triggeredBySlot || triggeredByFastLowAcc {
					dr.Meta.FocusMode = true
					dr.Meta.FocusRecoveryStreak = 0
					enteredFocusThisTurn = true
				}
			}

			// L7: 每日护眼上限倍率 + 单科每日全额上限（防避开薄弱科刷满）
			focusBlocked := dr.Meta.FocusMode && !exitedFocusThisTurn
			nextDailyCount := dr.AnsweredCount + 1
			dailyMult := dailyMultiplierForLimit(nextDailyCount, dailyLimit, quizCfg.DailyEyeCareCap)
			if dr.Meta.SubjectAnswered == nil {
				dr.Meta.SubjectAnswered = make(map[string]int)
			}
			nextSubCount := dr.Meta.SubjectAnswered[subject] + 1
			dr.Meta.SubjectAnswered[subject] = nextSubCount
			maxFullPerSub := quizCfg.EffectiveMaxFullPerSubject(isWeekend)
			halfMult := normalizedHalfMultiplier(quizCfg.DailyEyeCareCap)
			subCappedThisTurn := false
			if nextSubCount > maxFullPerSub && dailyMult > halfMult {
				dailyMult = halfMult
				subCappedThisTurn = true
			}

			// 难度 + 学科耗时（数学 ×1.25）+ 题型（判断题 ×0.75 防盲猜）平衡系数
			subjectMult := quizCfg.SubjectMultFor(subject)
			typeMult := quizCfg.QuestionTypeMultFor(qType)

			// 计算单题奖励与解析锁（L2 + L3 + L5 + L7）
			baseReward := quizCfg.PerCorrectRewards[difficulty]
			if baseReward.Credits == 0 {
				baseReward = catalog.QuizRewardAmount{Credits: 50, Alloy: 3}
			}

			if verdict == "correct" {
				// 答对后才将错题移出回炉队列（避免刷新/切科目丢失到期错题）
				if _, err := conn.ExecContext(ctx, `
					DELETE FROM quiz_wrong_queue WHERE user_id = ? AND question_id = ?
				`, user.ID, questionID); err != nil {
					return fmt.Errorf("clear wrong question on correct: %w", err)
				}
				dr.ConsecutiveWrong = 0
				dr.CorrectCount++

				switch {
				case attemptNo <= 1:
					attemptRatio = quizCfg.AttemptMultipliers.FirstTry
					if attemptRatio <= 0 {
						attemptRatio = 1.0
					}
				case attemptNo == 2:
					attemptRatio = quizCfg.AttemptMultipliers.SecondTry
				default:
					attemptRatio = quizCfg.AttemptMultipliers.ThirdOrMore
					explanationLockMs = explanationLockForDifficulty(difficulty)
				}

				if focusBlocked {
					attemptRatio = 0
					creditsAward = 0
					alloyAward = 0
					notice = fmt.Sprintf("专注充能模式中：已认真答对 %d/2 题，再答对 %d 题就恢复全部奖励哦！",
						dr.Meta.FocusRecoveryStreak, 2-dr.Meta.FocusRecoveryStreak)
				} else {
					streakMult := 1.0
					if attemptNo == 1 {
						dr.Meta.Streak++
						dr.Meta.setStreakForSubject(subject, dr.Meta.streakForSubject(subject)+1)
						dr.FirstTryCorrectCount++
						if dr.Meta.Streak >= 5 {
							streakMult = 1.25
						} else if dr.Meta.Streak >= 3 {
							streakMult = 1.15
						}
					}
					effectiveRewardMult = subjectMult * typeMult * attemptRatio * streakMult * dailyMult
					creditsAward = int(math.Round(float64(baseReward.Credits) * effectiveRewardMult))
					alloyAward = int(math.Round(float64(baseReward.Alloy) * effectiveRewardMult))

					if exitedFocusThisTurn {
						notice = "太棒啦！连续 2 题认真思考答对，全部补给奖励已恢复！"
					} else if attemptNo == 2 {
						notice = "订正成功，真棒！（获得 50% 充能奖励）"
					} else if attemptNo >= 3 {
						notice = "终于攻克这道难题啦！仔细看看解析巩固一下吧~"
					}
				}
			} else if verdict == "too_fast" {
				// L3: 秒点/秒填，即使蒙对也不给连对、不给宝箱计数、不给合金，仅微鼓励币
				dr.Meta.Streak = 0
				dr.Meta.setStreakForSubject(subject, 0)
				if isAnswerCorrect {
					if !dr.Meta.FocusMode {
						attemptRatio = 0.1
						rawCredits := float64(baseReward.Credits) * 0.1 * dailyMult
						creditsAward = int(math.Round(rawCredits/5.0) * 5)
						if creditsAward < 5 && dailyMult > 0 {
							creditsAward = 5
						}
					}
					notice = "手速超快！多读两秒题干，机甲才能充满 100% 能量哦~"
				} else {
					// 秒点且错 -> 按错题入回炉队列并累计连错
					attemptRatio = 0
					dr.ConsecutiveWrong++
					if err := enqueueWrongQuestion(ctx, conn, user.ID, questionID, subject, attemptNo, ag, nowMs); err != nil {
						return err
					}
					notice = "别着急抢答呀！慢一点读清题目，过几题再来挑战它~"
				}
			} else {
				// verdict == "wrong"
				attemptRatio = 0
				dr.Meta.Streak = 0
				dr.Meta.setStreakForSubject(subject, 0)
				dr.ConsecutiveWrong++
				if attemptNo >= 3 {
					explanationLockMs = explanationLockForDifficulty(difficulty)
				}
				if err := enqueueWrongQuestion(ctx, conn, user.ID, questionID, subject, attemptNo, ag, nowMs); err != nil {
					return err
				}
				notice = "差一点就对啦！看看小提示和解析，过几题再来挑战它~"
			}

			// 统一按艾宾浩斯记忆曲线更新题目掌握度、复习间隔与下次到期时间
			if err := updateQuestionEbbinghausState(ctx, conn, user.ID, questionID, verdict, attemptNo, nowMs); err != nil {
				return err
			}

			// L4: 连错 3 题触发 10s 冷静知识卡 + 自动降一档难度
			triggerWrong := ag.ConsecutiveWrongTrigger
			if triggerWrong <= 0 {
				triggerWrong = 3
			}
			if dr.ConsecutiveWrong >= triggerWrong {
				cdSec := ag.ConsecutiveWrongCooldownSec
				if cdSec <= 0 {
					cdSec = 10
				}
				lockMs := int64(cdSec) * 1000
				dr.CooldownUntilMs = nowMs + lockMs
				dr.ConsecutiveWrong = 0
				if ag.DowngradeOnCooldown {
					nextDown := downgradeDifficulty(dr.Meta.difficultyForSubject(subject))
					dr.Meta.setDowngradeForSubject(subject, 2)
					dr.Meta.setDifficultyForSubject(subject, nextDown)
					dr.DowngradeRemaining = dr.Meta.maxDowngradeRemaining()
				}
				kTag := subject
				if qDef != nil && len(qDef.Tags) > 0 {
					kTag = qDef.Tags[0]
				}
				tipBody := explanation
				if qDef != nil && strings.TrimSpace(qDef.Hint) != "" {
					tipBody = qDef.Hint + " " + explanation
				}
				cooldownCard = &CooldownCard{
					KnowledgeTag: kTag,
					TipTitle:     "机甲维护小课堂 · 速记口诀",
					TipBody:      tipBody,
					DowngradedTo: dr.Meta.difficultyForSubject(subject),
					LockMs:       lockMs,
				}
				notice = "连续遇到几道硬骨头啦！休息 10 秒看看小口诀，换道顺手题充充电~"
			}

			if enteredFocusThisTurn {
				notice = "已进入专注充能模式 · 静心连续答对 2 题就能恢复全部奖励哦 (0/2)"
			}

			// L7: 满每日上限护眼提示（不覆盖冷静期/专注模式核心提示）
			dr.AnsweredCount = nextDailyCount
			if notice == "" && dr.AnsweredCount == dailyLimit {
				if hardLimitEnabled {
					if isWeekend {
						notice = fmt.Sprintf("周末 %d 题常规额度已完成！常规科目已锁定，去单词、语法或数学专项继续巩固吧~", dailyLimit)
					} else {
						notice = fmt.Sprintf("今日 %d 题常规额度已完成！常规科目已锁定，去单词、语法或数学专项继续巩固吧~", dailyLimit)
					}
				} else {
					notice = quizCfg.DailyEyeCareCap.ReminderMessage
				}
			} else if !hardLimitEnabled && notice == "" {
				halfLimit := quizCfg.DailyEyeCareCap.HalfRewardLimit
				if halfLimit < dailyLimit {
					halfLimit = dailyLimit
				}
				if dr.AnsweredCount == halfLimit+1 {
					notice = fmt.Sprintf("今天已经练习超过 %d 题啦！快让眼睛远眺休息一下，后续练习将保持 20%% 轻奖励哦~", halfLimit)
				}
			}

			// 发放单题信用点 & 强化合金并写入不可变账本 currency_ledger
			if creditsAward > 0 || alloyAward > 0 {
				if err := grantWalletAndLedger(ctx, conn, user.ID, creditsAward, alloyAward, 0, 0, "quiz_answer", instanceID, nowMs); err != nil {
					return err
				}
			}

			// 答对有效题目（首答或二答订正，非专注惩戒期，且在每日全额额度内）按难度、学科与题型权重补充出击燃料点数
			fuelCfg := snap.Progression.Rules.NormalizedBattleFuel()
			if verdict == "correct" && !dr.Meta.FocusMode && attemptNo <= 2 {
				if dr.AnsweredCount > dailyLimit {
					notice = appendNotice(notice, fmt.Sprintf("今日护眼燃料已达上限（%d题/%d格），继续答题可巩固知识！", dailyLimit, fuelCfg.MaxFuel))
				} else {
					fuelPoints := quizCfg.FuelPointsForType(subject, difficulty, qType)
					if subCappedThisTurn {
						if fuelPoints == 1 {
							if nextSubCount%2 == 0 {
								fuelPoints = 1
							} else {
								fuelPoints = 0
							}
						} else {
							fuelPoints = fuelPoints / 2
						}
					}
					if attemptNo == 2 {
						fuelPoints = fuelPoints / 2
						if !subCappedThisTurn && fuelPoints < 1 {
							fuelPoints = 1
						}
					}
					if fuelPoints <= 0 {
						notice = appendNotice(notice, fmt.Sprintf("燃料充能 +0/%d（单科超额隔题充能）", fuelCfg.QuestionsPerBattle))
					} else {
						var fErr error
						var fuelFull bool
						fuelAward, fuelFull, fErr = chargeBattleFuel(ctx, conn, user.ID, fuelCfg, fuelPoints, instanceID, nowMs)
						if fErr != nil {
							return fErr
						}
						if fuelAward > 0 {
							notice = appendNotice(notice, fmt.Sprintf("燃料充能 +%d，出击燃料 +%d！（满 %d 点充 1 格）", fuelPoints, fuelAward, fuelCfg.QuestionsPerBattle))
						} else if fuelFull {
							notice = appendNotice(notice, fmt.Sprintf("出击燃料已满（%d/%d），先打一场避免溢出！", fuelCfg.MaxFuel, fuelCfg.MaxFuel))
						} else {
							notice = appendNotice(notice, fmt.Sprintf("燃料充能 +%d/%d（难题/数学充能更快！）", fuelPoints, fuelCfg.QuestionsPerBattle))
						}
					}
				}
			}
			if subCappedThisTurn && verdict == "correct" && !dr.Meta.FocusMode {
				notice = appendNotice(notice, fmt.Sprintf("今日该科已满 %d 题全额，换一科练习拿全额奖励更划算哦~", maxFullPerSub))
			}

			// L6: 仅首答新题 (attemptNo == 1) 且非专注模式推进 5 题轮次进度，满 5 题按本轮平均难度加权生成 supply_chests！
			setSize := quizCfg.SetSize
			if setSize <= 0 {
				setSize = 5
			}
			if attemptNo == 1 && !dr.Meta.FocusMode {
				slotStatus := verdict
				if dr.CurrentSetProgress < len(dr.Meta.RoundSlots) {
					dr.Meta.RoundSlots[dr.CurrentSetProgress] = slotStatus
				}
				dr.CurrentSetProgress++
				dr.Meta.RoundDiffSum += difficultyWeight(difficulty)
				if subCappedThisTurn {
					dr.Meta.RoundSubCappedCount++
				}
				if verdict == "correct" {
					dr.CurrentSetFirstTryCorrect++
				}

				if dr.CurrentSetProgress >= setSize {
					chest, err := createSetSupplyChestForDay(
						ctx, conn, user.ID, dr.CurrentSetID, dr.CurrentSetFirstTryCorrect, setSize,
						dr.AnsweredCount, dailyLimit, dr.Meta.RoundDiffSum, dr.Meta.RoundSubCappedCount, quizCfg, nowMs,
					)
					if err != nil {
						return err
					}
					chestReward = chest

					// 重置下一轮 5 题槽位
					nextSetID, err := randomHexID(8)
					if err != nil {
						return err
					}
					dr.CurrentSetID = nextSetID
					dr.CurrentSetProgress = 0
					dr.CurrentSetFirstTryCorrect = 0
					dr.Meta.RoundDiffSum = 0
					dr.Meta.RoundSubCappedCount = 0
					dr.Meta.RoundSlots = makePendingSlots(setSize)
				}
			}

			// 分科独立难度升降：仅首答正确且非专注惩戒期推进本学科连对升档与降档保护计数
			if !focusBlocked && attemptNo <= 1 && verdict == "correct" {
				subDiff := dr.Meta.difficultyForSubject(subject)
				subDown := dr.Meta.downgradeForSubject(subject)
				subStreak := dr.Meta.streakForSubject(subject)
				if subDown > 0 {
					subDown--
					dr.Meta.setDowngradeForSubject(subject, subDown)
					dr.DowngradeRemaining = dr.Meta.maxDowngradeRemaining()
					if subDown == 0 && subDiff == "easy" {
						dr.Meta.setDifficultyForSubject(subject, "medium")
					}
				} else if subStreak >= 3 && subDiff == "easy" {
					dr.Meta.setDifficultyForSubject(subject, "medium")
				} else if subStreak >= 6 && subDiff == "medium" {
					dr.Meta.setDifficultyForSubject(subject, "hard")
				}
			}

			// 持久化 user_daily_quiz
			if err := saveDailyRow(ctx, conn, user.ID, dr, nowMs); err != nil {
				return err
			}
		}

		// 更新 quiz_attempts 状态为已消费（含纯学模式，保留历史记录）
		firstTryCorrectInt := 0
		if attemptNo == 1 && verdict == "correct" {
			firstTryCorrectInt = 1
		}
		unlockAtMs := int64(0)
		if explanationLockMs > 0 {
			unlockAtMs = nowMs + explanationLockMs
		}
		rewardMult := 0.0
		if rewardEnabled && verdict == "correct" {
			rewardMult = effectiveRewardMult
		}
		if _, err := conn.ExecContext(ctx, `
			UPDATE quiz_attempts
			SET submitted_at_ms = ?, status = ?, first_try_correct = ?, last_slot_index = ?,
				credits_awarded = ?, alloy_awarded = ?, reward_multiplier = ?, explanation_unlock_at_ms = ?
			WHERE id = ?
		`, nowMs, verdict, firstTryCorrectInt, chosenSlot, creditsAward, alloyAward, rewardMult, unlockAtMs, instanceID); err != nil {
			return fmt.Errorf("update quiz_attempt: %w", err)
		}

		// 持久化 1000 词艾宾浩斯间隔复习进度（每词独立计算 attemptNo=1，避免继承模板级重试号）
		if meta.WordID != "" {
			if err := updateVocabEbbinghausState(ctx, conn, user.ID, meta.WordID, verdict, 1, nowMs); err != nil {
				return err
			}
		}

		wallet, err := loadWallet(ctx, conn, user.ID)
		if err != nil {
			return err
		}
		openFuelCfg := snap.Progression.Rules.NormalizedBattleFuel()
		wallet.MaxBattleFuel = openFuelCfg.MaxFuel
		wallet.QuestionsPerBattle = openFuelCfg.QuestionsPerBattle
		retrySubjectFilter := ""
		if !rewardEnabled {
			retrySubjectFilter = subject
		}
		pendingRetry, err := countPendingRetries(ctx, conn, user.ID, effGrade, effTerm, user.UnitProgress, snap, retrySubjectFilter, rewardEnabled)
		if err != nil {
			return err
		}
		unopenedChests, err := countUnopenedChests(ctx, conn, user.ID)
		if err != nil {
			return err
		}

		var noticePtr *string
		if notice != "" {
			n := notice
			noticePtr = &n
		}

		resp = &SubmitResponse{
			InstanceID:           instanceID,
			Verdict:              verdict,
			IsAnswerCorrect:      isAnswerCorrect,
			CorrectIndex:         correctIndex,
			CorrectIndices:       correctIndices,
			Transcript:           transcript,
			CorrectPoints:        correctPoints,
			CorrectAnswerDisplay: correctDisplay,
			Explanation:          explanation,
			ElapsedMs:            elapsedMs,
			AttemptNo:            attemptNo,
			AttemptRewardRatio:   attemptRatio,
			ExplanationLockMs:    explanationLockMs,
			Reward: RewardDelta{
				Credits:    creditsAward,
				Alloys:     alloyAward,
				Tickets:    0,
				BattleFuel: fuelAward,
			},
			ChestReward:   chestReward,
			CooldownCard:  cooldownCard,
			NoticeMessage: noticePtr,
			Session:       buildSessionState(dr, effGrade, effTerm, subject, pendingRetry, unopenedChests, snap, isWeekend),
			Wallet:        wallet,
			RewardEnabled: rewardEnabled,
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	return resp, nil
}

// ListChests 查询当前玩家最近 30 个补给宝箱（未开启置顶）。
func (s *Service) ListChests(ctx context.Context, user *auth.User) ([]ChestSummary, error) {
	snap := s.catalog.Snapshot()
	rows, err := s.sqlDB.QueryContext(ctx, `
		SELECT id, set_id, tier, first_try_correct, set_size, tickets, crystals, credits, alloy, opened, opened_at, created_at
		FROM supply_chests
		WHERE user_id = ?
		ORDER BY opened ASC, created_at DESC
		LIMIT 30
	`, user.ID)
	if err != nil {
		return nil, fmt.Errorf("query supply_chests: %w", err)
	}
	defer rows.Close()

	list := make([]ChestSummary, 0, 8)
	for rows.Next() {
		var c ChestSummary
		var openedInt int
		if err := rows.Scan(
			&c.ID, &c.SetID, &c.Tier, &c.FirstTryCorrect, &c.SetSize,
			&c.Tickets, &c.Crystals, &c.Credits, &c.Alloys, &openedInt, &c.OpenedAt, &c.CreatedAt,
		); err != nil {
			return nil, err
		}
		c.Opened = openedInt == 1
		c.Label = chestLabelForTier(c.Tier, snap.Progression.Quiz)
		list = append(list, c)
	}
	return list, rows.Err()
}

// OpenChest 在 BEGIN IMMEDIATE 事务内一次性开箱，发放券/晶核/信用点/合金与黄金箱 30% 芯片掉落并记录账本。
func (s *Service) OpenChest(ctx context.Context, user *auth.User, chestID int64) (*OpenChestResult, error) {
	snap := s.catalog.Snapshot()
	nowMs := s.Now().UnixMilli()

	var result *OpenChestResult
	err := withImmediateTx(ctx, s.sqlDB, func(conn *sql.Conn) error {
		var c ChestSummary
		var ownerID int64
		var openedInt int
		err := conn.QueryRowContext(ctx, `
			SELECT id, user_id, set_id, tier, first_try_correct, set_size, tickets, crystals, credits, alloy, opened, opened_at, created_at
			FROM supply_chests
			WHERE id = ?
		`, chestID).Scan(
			&c.ID, &ownerID, &c.SetID, &c.Tier, &c.FirstTryCorrect, &c.SetSize,
			&c.Tickets, &c.Crystals, &c.Credits, &c.Alloys, &openedInt, &c.OpenedAt, &c.CreatedAt,
		)
		if err == sql.ErrNoRows || ownerID != user.ID {
			return ErrChestNotFound
		}
		if err != nil {
			return fmt.Errorf("load chest: %w", err)
		}
		if openedInt == 1 {
			return ErrChestAlreadyOpened
		}

		res, err := conn.ExecContext(ctx, `
			UPDATE supply_chests SET opened = 1, opened_at = ? WHERE id = ? AND opened = 0
		`, nowMs, chestID)
		if err != nil {
			return fmt.Errorf("mark chest opened: %w", err)
		}
		if rows, _ := res.RowsAffected(); rows != 1 {
			return ErrChestAlreadyOpened
		}
		c.Opened = true
		c.OpenedAt = nowMs
		c.Label = chestLabelForTier(c.Tier, snap.Progression.Quiz)

		refID := fmt.Sprintf("chest:%d", chestID)
		if err := grantWalletAndLedger(ctx, conn, user.ID, c.Credits, c.Alloys, c.Crystals, c.Tickets, "supply_chest_open", refID, nowMs); err != nil {
			return err
		}

		// 黄金宝箱且产券（全额护眼期）：30% 额外掉落一枚 R/SR 模组芯片
		var bonusChipID *string
		if c.Tier == "gold" && c.Tickets > 0 && len(snap.Progression.Chips.Catalog) > 0 {
			roll, err := cryptoRandIntN(100)
			if err != nil {
				return err
			}
			if roll < 30 {
				var eligibleChips []catalog.ChipDef
				for _, ch := range snap.Progression.Chips.Catalog {
					if ch.Rarity == "R" || ch.Rarity == "SR" {
						eligibleChips = append(eligibleChips, ch)
					}
				}
				if len(eligibleChips) > 0 {
					idx, err := cryptoRandIntN(len(eligibleChips))
					if err != nil {
						return err
					}
					pickedChip := eligibleChips[idx].ID
					if _, err := conn.ExecContext(ctx, `
						INSERT INTO user_chips (user_id, chip_id, quantity, obtained_at, updated_at)
						VALUES (?, ?, 1, ?, ?)
						ON CONFLICT(user_id, chip_id) DO UPDATE SET
							quantity = quantity + 1,
							updated_at = excluded.updated_at
					`, user.ID, pickedChip, nowMs, nowMs); err != nil {
						return fmt.Errorf("grant bonus chip: %w", err)
					}
					bonusChipID = &pickedChip
				}
			}
		}

		wallet, err := loadWallet(ctx, conn, user.ID)
		if err != nil {
			return err
		}
		openFuelCfg := snap.Progression.Rules.NormalizedBattleFuel()
		wallet.MaxBattleFuel = openFuelCfg.MaxFuel
		wallet.QuestionsPerBattle = openFuelCfg.QuestionsPerBattle
		result = &OpenChestResult{
			Chest:       c,
			BonusChipID: bonusChipID,
			Wallet:      wallet,
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	return result, nil
}

// ============================================================================
// 内部辅助函数（事务、日常状态、宝箱计算、账本）
// ============================================================================

func withImmediateTx(ctx context.Context, sqlDB *sql.DB, fn func(conn *sql.Conn) error) error {
	conn, err := sqlDB.Conn(ctx)
	if err != nil {
		return fmt.Errorf("acquire sqlite conn: %w", err)
	}
	defer conn.Close()

	if _, err := conn.ExecContext(ctx, "BEGIN IMMEDIATE"); err != nil {
		return fmt.Errorf("begin immediate tx: %w", err)
	}
	if err := fn(conn); err != nil {
		_, _ = conn.ExecContext(context.Background(), "ROLLBACK")
		return err
	}
	if _, err := conn.ExecContext(ctx, "COMMIT"); err != nil {
		_, _ = conn.ExecContext(context.Background(), "ROLLBACK")
		return fmt.Errorf("commit immediate tx: %w", err)
	}
	return nil
}

func (s *Service) resolveGradeAndTerm(user *auth.User, nowMs int64, snap *catalog.Snapshot) (string, string) {
	info := catalog.ResolveEffectiveGrade(catalog.GradeAnchorInput{
		RegisteredGrade:  user.RegisteredGrade,
		RegisteredTerm:   user.RegisteredTerm,
		GradeAnchorYear:  user.GradeAnchorYear,
		AutoPromoteGrade: user.AutoPromoteGrade,
	}, nowMs, snap.QuizBank)
	return info.EffectiveGrade, info.EffectiveTerm
}

const ebbinghausDayMs = int64(86400 * 1000)

func isSubjectRewardEnabled(subject string, snap *catalog.Snapshot) bool {
	if snap != nil {
		if sub, ok := snap.SubjectByID[subject]; ok {
			return sub.IsRewardEnabled()
		}
	}
	return true
}

func ebbinghausIntervalDays(mastery int) int {
	switch {
	case mastery <= 0:
		return 0
	case mastery == 1:
		return 1
	case mastery == 2:
		return 3
	case mastery == 3:
		return 7
	case mastery == 4:
		return 15
	default:
		return 30
	}
}

func isVocabTemplateQuestion(q catalog.QuizQuestion) bool {
	return q.Template != nil && catalog.IsVocabTemplateKind(q.Template.Kind)
}

func computeNextEbbinghausState(curMastery int, verdict string, attemptNo int, nowMs int64) (nextMastery, intervalDays int, nextReviewAt int64) {
	if verdict == "correct" {
		if attemptNo <= 1 {
			nextMastery = curMastery + 1
			if nextMastery < 1 {
				nextMastery = 1
			}
			if nextMastery > 5 {
				nextMastery = 5
			}
			intervalDays = ebbinghausIntervalDays(nextMastery)
			nextReviewAt = nowMs + int64(intervalDays)*ebbinghausDayMs
			return
		}
		nextMastery = curMastery
		if nextMastery < 1 {
			nextMastery = 1
		}
		if nextMastery > 5 {
			nextMastery = 5
		}
		intervalDays = 1
		nextReviewAt = nowMs + ebbinghausDayMs
		return
	}
	// wrong / too_fast：掌握度衰减 2 档，并在短期错题回炉结束后立即到期复习
	nextMastery = curMastery - 2
	if nextMastery < 0 {
		nextMastery = 0
	}
	intervalDays = 0
	nextReviewAt = nowMs
	return
}

func updateQuestionEbbinghausState(
	ctx context.Context,
	conn *sql.Conn,
	userID int64,
	questionID string,
	verdict string,
	attemptNo int,
	nowMs int64,
) error {
	var curMastery int
	err := conn.QueryRowContext(ctx, `
		SELECT mastery_level FROM quiz_questions_state WHERE user_id = ? AND question_id = ?
	`, userID, questionID).Scan(&curMastery)
	if err != nil && err != sql.ErrNoRows {
		return fmt.Errorf("load quiz_questions_state mastery: %w", err)
	}
	nextMastery, intervalDays, nextReviewAt := computeNextEbbinghausState(curMastery, verdict, attemptNo, nowMs)
	correctInc := 0
	firstTryInc := 0
	lastWrongAt := int64(0)
	if verdict == "correct" {
		correctInc = 1
		if attemptNo <= 1 {
			firstTryInc = 1
		}
	} else {
		lastWrongAt = nowMs
	}
	if _, err := conn.ExecContext(ctx, `
		INSERT INTO quiz_questions_state (
			user_id, question_id, times_seen, times_correct, first_try_correct,
			last_seen_at, last_wrong_at, mastery_level, next_review_at, sr_interval_days
		) VALUES (?, ?, 1, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(user_id, question_id) DO UPDATE SET
			times_seen = times_seen + 1,
			last_seen_at = excluded.last_seen_at,
			times_correct = times_correct + excluded.times_correct,
			first_try_correct = first_try_correct + excluded.first_try_correct,
			last_wrong_at = CASE WHEN excluded.last_wrong_at > 0 THEN excluded.last_wrong_at ELSE quiz_questions_state.last_wrong_at END,
			mastery_level = excluded.mastery_level,
			next_review_at = excluded.next_review_at,
			sr_interval_days = excluded.sr_interval_days
	`, userID, questionID, correctInc, firstTryInc, nowMs, lastWrongAt, nextMastery, nextReviewAt, intervalDays); err != nil {
		return fmt.Errorf("update quiz_questions_state ebbinghaus: %w", err)
	}
	return nil
}

func updateVocabEbbinghausState(
	ctx context.Context,
	conn *sql.Conn,
	userID int64,
	wordID string,
	verdict string,
	attemptNo int,
	nowMs int64,
) error {
	var curMastery int
	err := conn.QueryRowContext(ctx, `
		SELECT mastery_level FROM vocab_word_state WHERE user_id = ? AND word_id = ?
	`, userID, wordID).Scan(&curMastery)
	if err != nil && err != sql.ErrNoRows {
		return fmt.Errorf("load vocab_word_state mastery: %w", err)
	}
	nextMastery, intervalDays, nextReviewAt := computeNextEbbinghausState(curMastery, verdict, attemptNo, nowMs)
	correctInc := 0
	if verdict == "correct" {
		correctInc = 1
	}
	if _, err := conn.ExecContext(ctx, `
		INSERT INTO vocab_word_state (
			user_id, word_id, times_seen, times_correct, last_seen_at,
			mastery_level, next_review_at, sr_interval_days
		) VALUES (?, ?, 1, ?, ?, ?, ?, ?)
		ON CONFLICT(user_id, word_id) DO UPDATE SET
			times_seen = times_seen + 1,
			times_correct = times_correct + excluded.times_correct,
			last_seen_at = excluded.last_seen_at,
			mastery_level = excluded.mastery_level,
			next_review_at = excluded.next_review_at,
			sr_interval_days = excluded.sr_interval_days
	`, userID, wordID, correctInc, nowMs, nextMastery, nextReviewAt, intervalDays); err != nil {
		return fmt.Errorf("upsert vocab_word_state: %w", err)
	}
	return nil
}

func tickWrongQueueGap(
	ctx context.Context,
	conn *sql.Conn,
	userID int64,
	excludeQID string,
	rewardEnabled bool,
	snap *catalog.Snapshot,
) error {
	var matchingSubjects []string
	for _, sub := range snap.QuizBank.Subjects {
		if sub.IsRewardEnabled() == rewardEnabled {
			matchingSubjects = append(matchingSubjects, sub.ID)
		}
	}
	if len(matchingSubjects) == 0 {
		return nil
	}
	placeholders := make([]string, len(matchingSubjects))
	args := make([]any, 0, 2+len(matchingSubjects))
	args = append(args, userID, excludeQID)
	for i, sid := range matchingSubjects {
		placeholders[i] = "?"
		args = append(args, sid)
	}
	query := `
		UPDATE quiz_wrong_queue
		SET remaining_gap = CASE WHEN remaining_gap > 0 THEN remaining_gap - 1 ELSE 0 END
		WHERE user_id = ? AND question_id <> ? AND subject IN (` + strings.Join(placeholders, ",") + `)
	`
	_, err := conn.ExecContext(ctx, query, args...)
	return err
}

// GetVocabOverview 返回当前用户在 1000 词库中的总览统计、分关进度、待复习数及可选单关单词列表。
func (s *Service) GetVocabOverview(ctx context.Context, userID int64, unitOrder int) (*VocabOverview, error) {
	snap := s.catalog.Snapshot()
	nowMs := s.Now().UnixMilli()
	out := &VocabOverview{
		Units: []VocabUnitProgress{},
	}
	if snap.Vocab == nil || len(snap.Vocab.Words) == 0 {
		return out, nil
	}

	if unitOrder > 0 {
		foundUnit := false
		for _, u := range snap.Vocab.Units {
			if u.Order == unitOrder {
				foundUnit = true
				break
			}
		}
		if !foundUnit {
			return nil, fmt.Errorf("%w: 不存在的词汇关卡 unit=%d", ErrInvalidPayload, unitOrder)
		}
	}

	type wordStat struct {
		seen         int
		correct      int
		mastery      int
		nextReviewAt int64
		intervalDays int
	}
	stats := make(map[string]wordStat)
	rows, err := s.sqlDB.QueryContext(ctx, `
		SELECT word_id, times_seen, times_correct, mastery_level, next_review_at, sr_interval_days
		FROM vocab_word_state WHERE user_id = ?
	`, userID)
	if err != nil {
		return nil, fmt.Errorf("query vocab_word_state: %w", err)
	}
	defer rows.Close()
	for rows.Next() {
		var wid string
		var st wordStat
		if err := rows.Scan(&wid, &st.seen, &st.correct, &st.mastery, &st.nextReviewAt, &st.intervalDays); err != nil {
			return nil, err
		}
		stats[wid] = st
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}

	unitStats := make(map[int]*VocabUnitProgress, len(snap.Vocab.Units))
	units := make([]VocabUnitProgress, 0, len(snap.Vocab.Units))
	for _, u := range snap.Vocab.Units {
		units = append(units, VocabUnitProgress{
			ID:    u.ID,
			Order: u.Order,
			Label: u.Label,
		})
	}
	for i := range units {
		unitStats[units[i].Order] = &units[i]
	}

	var words []VocabWordItem
	if unitOrder > 0 {
		words = make([]VocabWordItem, 0, len(snap.VocabByUnit[unitOrder]))
	}
	for _, w := range snap.Vocab.Words {
		st := stats[w.ID]
		learned := st.seen > 0
		// 掌握门槛：mastery_level >= 2（已通过 1 天复习并进入 3 天以上艾宾浩斯间隔）
		mastered := st.mastery >= 2
		dueReview := st.mastery > 0 && st.nextReviewAt > 0 && st.nextReviewAt <= nowMs
		out.TotalWords++
		if learned {
			out.LearnedWords++
		}
		if mastered {
			out.MasteredWords++
		}
		if dueReview {
			out.DueReviewCount++
		}
		if up := unitStats[w.UnitOrder]; up != nil {
			up.Total++
			if learned {
				up.Learned++
			}
			if mastered {
				up.Mastered++
			}
			if dueReview {
				up.DueReviewCount++
			}
		}
		if unitOrder > 0 && w.UnitOrder == unitOrder {
			words = append(words, VocabWordItem{
				ID:             w.ID,
				Word:           w.Word,
				Phonetic:       w.Phonetic,
				POS:            w.POS,
				Zh:             w.Zh,
				UnitID:         w.UnitID,
				UnitOrder:      w.UnitOrder,
				Example:        w.Example,
				ExampleZh:      w.ExampleZh,
				TimesSeen:      st.seen,
				TimesCorrect:   st.correct,
				MasteryLevel:   st.mastery,
				SRIntervalDays: st.intervalDays,
				NextReviewAt:   st.nextReviewAt,
				Mastered:       mastered,
			})
		}
	}
	for i := 0; i < len(units); i++ {
		for j := i + 1; j < len(units); j++ {
			if units[j].Order < units[i].Order {
				units[i], units[j] = units[j], units[i]
			}
		}
	}
	out.Units = units
	if unitOrder > 0 {
		out.Words = words
	}
	return out, nil
}

func pickTargetVocabWord(
	ctx context.Context,
	conn *sql.Conn,
	userID int64,
	q catalog.QuizQuestion,
	snap *catalog.Snapshot,
	nowMs int64,
) (*catalog.VocabWord, error) {
	if snap == nil || snap.Vocab == nil || len(snap.Vocab.Words) == 0 {
		return nil, fmt.Errorf("vocab catalog is empty")
	}
	unitOrder := 0
	if q.Template != nil {
		unitOrder = q.Template.Params["unitOrder"]
	}
	if unitOrder <= 0 {
		unitOrder = q.UnitOrder
	}
	pool := snap.VocabByUnit[unitOrder]
	if len(pool) == 0 {
		pool = snap.Vocab.Words
	}
	if q.Template != nil && q.Template.Kind == "vocab_spell_order" {
		filtered := make([]catalog.VocabWord, 0, len(pool))
		for _, w := range pool {
			if isASCIILettersLen(w.Word, 3, 12) {
				filtered = append(filtered, w)
			}
		}
		if len(filtered) == 0 {
			for _, w := range snap.Vocab.Words {
				if isASCIILettersLen(w.Word, 3, 12) {
					filtered = append(filtered, w)
				}
			}
		}
		if len(filtered) > 0 {
			pool = filtered
		}
	}
	if len(pool) == 0 {
		return nil, fmt.Errorf("no eligible vocab words for question %q", q.ID)
	}

	type wStat struct {
		seen         int
		correct      int
		mastery      int
		lastAt       int64
		nextReviewAt int64
	}
	stats := make(map[string]wStat)
	rows, err := conn.QueryContext(ctx, `
		SELECT word_id, times_seen, times_correct, mastery_level, last_seen_at, next_review_at
		FROM vocab_word_state WHERE user_id = ?
	`, userID)
	if err != nil {
		return nil, err
	}
	for rows.Next() {
		var wid string
		var st wStat
		if err := rows.Scan(&wid, &st.seen, &st.correct, &st.mastery, &st.lastAt, &st.nextReviewAt); err != nil {
			rows.Close()
			return nil, err
		}
		stats[wid] = st
	}
	rows.Close()

	// 避开最近 3 次提交过的 word_id（防止单个答错词在 0 间隔下连续反复出现）
	recentWordSet := make(map[string]bool, 3)
	rwRows, err := conn.QueryContext(ctx, `
		SELECT meta_json FROM quiz_attempts
		WHERE user_id = ? AND subject = 'english_vocab' AND status IN ('correct', 'wrong', 'too_fast')
		ORDER BY submitted_at_ms DESC, rowid DESC
		LIMIT 3
	`, userID)
	if err == nil {
		for rwRows.Next() {
			var mj string
			if rwRows.Scan(&mj) == nil && strings.HasPrefix(strings.TrimSpace(mj), "{") {
				var m attemptMeta
				if json.Unmarshal([]byte(mj), &m) == nil && m.WordID != "" {
					recentWordSet[m.WordID] = true
				}
			}
		}
		rwRows.Close()
	}
	activePool := make([]catalog.VocabWord, 0, len(pool))
	for _, w := range pool {
		if !recentWordSet[w.ID] {
			activePool = append(activePool, w)
		}
	}
	if len(activePool) > 0 {
		pool = activePool
	}

	// 1. 艾宾浩斯到期复习词（mastery > 0 且 next_review_at <= nowMs），最久逾期优先
	var due []catalog.VocabWord
	minDue := int64(math.MaxInt64)
	for _, w := range pool {
		st := stats[w.ID]
		if st.mastery > 0 && st.nextReviewAt > 0 && st.nextReviewAt <= nowMs {
			if st.nextReviewAt < minDue {
				minDue = st.nextReviewAt
				due = due[:0]
			}
			if st.nextReviewAt == minDue {
				due = append(due, w)
			}
		}
	}
	if len(due) > 0 {
		idx, err := cryptoRandIntN(len(due))
		if err != nil {
			return nil, err
		}
		picked := due[idx]
		return &picked, nil
	}

	// 2. 已见过但尚未掌握/曾答错的薄弱词（times_seen > 0 && mastery_level == 0）
	var weakSeen []catalog.VocabWord
	minCorrect := math.MaxInt
	for _, w := range pool {
		st := stats[w.ID]
		if st.seen > 0 && st.mastery == 0 {
			if st.correct < minCorrect {
				minCorrect = st.correct
				weakSeen = weakSeen[:0]
			}
			if st.correct == minCorrect {
				weakSeen = append(weakSeen, w)
			}
		}
	}
	if len(weakSeen) > 0 {
		minTs := int64(math.MaxInt64)
		for _, w := range weakSeen {
			if ts := stats[w.ID].lastAt; ts < minTs {
				minTs = ts
			}
		}
		oldest := make([]catalog.VocabWord, 0, len(weakSeen))
		for _, w := range weakSeen {
			if stats[w.ID].lastAt == minTs {
				oldest = append(oldest, w)
			}
		}
		if len(oldest) > 0 {
			weakSeen = oldest
		}
		idx, err := cryptoRandIntN(len(weakSeen))
		if err != nil {
			return nil, err
		}
		picked := weakSeen[idx]
		return &picked, nil
	}

	// 3. 未学过的新词（times_seen == 0）
	unseen := make([]catalog.VocabWord, 0, len(pool))
	for _, w := range pool {
		if stats[w.ID].seen == 0 {
			unseen = append(unseen, w)
		}
	}
	if len(unseen) > 0 {
		idx, err := cryptoRandIntN(len(unseen))
		if err != nil {
			return nil, err
		}
		picked := unseen[idx]
		return &picked, nil
	}

	// 4. 全部已掌握且未到期：选最早到期（next_review_at 最小）的词提前复习
	minNext := int64(math.MaxInt64)
	var review []catalog.VocabWord
	for _, w := range pool {
		nr := stats[w.ID].nextReviewAt
		if nr < minNext {
			minNext = nr
			review = review[:0]
		}
		if nr == minNext {
			review = append(review, w)
		}
	}
	if len(review) == 0 {
		review = pool
	}
	idx, err := cryptoRandIntN(len(review))
	if err != nil {
		return nil, err
	}
	picked := review[idx]
	return &picked, nil
}

func questionMatchesGradeTermUnit(q catalog.QuizQuestion, effGrade, effTerm string, unitProgress map[string]int) bool {
	if !q.Enabled {
		return false
	}
	if q.Grade != "all" && q.Grade != effGrade {
		return false
	}
	qt := strings.ToLower(strings.TrimSpace(q.Term))
	if qt != "" && qt != "all" && qt != effTerm {
		return false
	}
	if len(unitProgress) > 0 && q.UnitOrder > 0 {
		key := effGrade + "_" + effTerm + ":" + q.Subject
		if q.Grade == "all" {
			key = "all:" + q.Subject
		}
		capOrder := unitProgress[key]
		if capOrder > 0 && q.UnitOrder > capOrder {
			return false
		}
	}
	return true
}

func shanghaiTime(now time.Time, tz string) time.Time {
	if tz == "" {
		tz = "Asia/Shanghai"
	}
	loc, err := time.LoadLocation(tz)
	if err != nil {
		loc = time.FixedZone("CST", 8*3600)
	}
	return now.In(loc)
}

func shanghaiDayKey(now time.Time, tz string) string {
	return shanghaiTime(now, tz).Format("2006-01-02")
}

func isWeekendInTZ(now time.Time, tz string) bool {
	wd := shanghaiTime(now, tz).Weekday()
	return wd == time.Saturday || wd == time.Sunday
}

func makePendingSlots(n int) []string {
	if n <= 0 {
		n = 5
	}
	slots := make([]string, n)
	for i := range slots {
		slots[i] = "pending"
	}
	return slots
}

func loadOrInitDailyRow(
	ctx context.Context,
	conn *sql.Conn,
	userID int64,
	dayKey string,
	nowMs int64,
	snap *catalog.Snapshot,
) (*dailyRow, error) {
	setSize := snap.Progression.Quiz.SetSize
	if setSize <= 0 {
		setSize = 5
	}

	var dr dailyRow
	var metaJSON string
	err := conn.QueryRowContext(ctx, `
		SELECT day_key, answered_count, correct_count, first_try_correct_count,
			current_set_id, current_set_progress, current_set_first_try_correct,
			consecutive_wrong, cooldown_until_ms, same_slot_last, same_slot_streak,
			recent_fast_json, downgrade_remaining
		FROM user_daily_quiz
		WHERE user_id = ? AND day_key = ?
	`, userID, dayKey).Scan(
		&dr.DayKey, &dr.AnsweredCount, &dr.CorrectCount, &dr.FirstTryCorrectCount,
		&dr.CurrentSetID, &dr.CurrentSetProgress, &dr.CurrentSetFirstTryCorrect,
		&dr.ConsecutiveWrong, &dr.CooldownUntilMs, &dr.SameSlotLast, &dr.SameSlotStreak,
		&metaJSON, &dr.DowngradeRemaining,
	)
	if err == nil {
		if strings.HasPrefix(strings.TrimSpace(metaJSON), "{") {
			_ = json.Unmarshal([]byte(metaJSON), &dr.Meta)
		}
		if len(dr.Meta.RoundSlots) != setSize {
			dr.Meta.RoundSlots = makePendingSlots(setSize)
		}
		if dr.Meta.CurrentDifficulty == "" {
			dr.Meta.CurrentDifficulty = "easy"
		}
		return &dr, nil
	}
	if err != sql.ErrNoRows {
		return nil, fmt.Errorf("load user_daily_quiz: %w", err)
	}

	setID, err := randomHexID(8)
	if err != nil {
		return nil, err
	}
	dr = dailyRow{
		DayKey:       dayKey,
		CurrentSetID: setID,
		SameSlotLast: -1,
		Meta: dailyMeta{
			RecentWindow:      []recentEvent{},
			RoundSlots:        makePendingSlots(setSize),
			CurrentDifficulty: "easy",
			SubjectDifficulty: map[string]string{},
			SubjectAnswered:   map[string]int{},
			SubjectDowngrade:  map[string]int{},
			SubjectStreak:     map[string]int{},
		},
	}
	if err := saveDailyRow(ctx, conn, userID, &dr, nowMs); err != nil {
		return nil, err
	}
	return &dr, nil
}

func saveDailyRow(ctx context.Context, conn *sql.Conn, userID int64, dr *dailyRow, nowMs int64) error {
	metaBytes, err := json.Marshal(dr.Meta)
	if err != nil {
		return err
	}
	_, err = conn.ExecContext(ctx, `
		INSERT INTO user_daily_quiz (
			user_id, day_key, answered_count, correct_count, first_try_correct_count,
			current_set_id, current_set_progress, current_set_first_try_correct,
			consecutive_wrong, cooldown_until_ms, same_slot_last, same_slot_streak,
			recent_fast_json, downgrade_remaining, updated_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(user_id, day_key) DO UPDATE SET
			answered_count = excluded.answered_count,
			correct_count = excluded.correct_count,
			first_try_correct_count = excluded.first_try_correct_count,
			current_set_id = excluded.current_set_id,
			current_set_progress = excluded.current_set_progress,
			current_set_first_try_correct = excluded.current_set_first_try_correct,
			consecutive_wrong = excluded.consecutive_wrong,
			cooldown_until_ms = excluded.cooldown_until_ms,
			same_slot_last = excluded.same_slot_last,
			same_slot_streak = excluded.same_slot_streak,
			recent_fast_json = excluded.recent_fast_json,
			downgrade_remaining = excluded.downgrade_remaining,
			updated_at = excluded.updated_at
	`,
		userID, dr.DayKey, dr.AnsweredCount, dr.CorrectCount, dr.FirstTryCorrectCount,
		dr.CurrentSetID, dr.CurrentSetProgress, dr.CurrentSetFirstTryCorrect,
		dr.ConsecutiveWrong, dr.CooldownUntilMs, dr.SameSlotLast, dr.SameSlotStreak,
		string(metaBytes), dr.DowngradeRemaining, nowMs,
	)
	return err
}

func createSetSupplyChest(
	ctx context.Context,
	conn *sql.Conn,
	userID int64,
	setID string,
	firstTryCorrect int,
	setSize int,
	dailyAnswered int,
	roundDiffSum int,
	roundSubCappedCount int,
	quizCfg catalog.QuizProgressionConfig,
	nowMs int64,
) (*ChestSummary, error) {
	return createSetSupplyChestForDay(
		ctx, conn, userID, setID, firstTryCorrect, setSize,
		dailyAnswered, quizCfg.EffectiveDailyLimit(false), roundDiffSum, roundSubCappedCount, quizCfg, nowMs,
	)
}

func createSetSupplyChestForDay(
	ctx context.Context,
	conn *sql.Conn,
	userID int64,
	setID string,
	firstTryCorrect int,
	setSize int,
	dailyAnswered int,
	dailyLimit int,
	roundDiffSum int,
	roundSubCappedCount int,
	quizCfg catalog.QuizProgressionConfig,
	nowMs int64,
) (*ChestSummary, error) {
	key := fmt.Sprintf("%d", firstTryCorrect)
	spec, ok := quizCfg.ChestsByFirstTryCorrect[key]
	if !ok {
		spec = quizCfg.ChestsByFirstTryCorrect["default"]
	}
	if spec.Tier == "" {
		spec = catalog.ChestRewardSpec{
			Tier:    "consolation",
			Label:   "鼓励补给包",
			Credits: 0,
			Alloy:   4,
		}
	}

	// 整数交叉相乘避免浮点偏差，并守卫旧版半轮 roundDiffSum < setSize 时保持 1.0x
	diffMult := 1.0
	if setSize > 0 && roundDiffSum >= setSize {
		if roundDiffSum*5 <= setSize*7 {
			diffMult = 0.8
		} else if roundDiffSum*5 >= setSize*12 {
			diffMult = 1.25
		}
	}

	tickets := spec.Tickets
	crystals := int(math.Round(float64(spec.Crystals) * diffMult))
	credits := int(math.Round(float64(spec.Credits) * diffMult))
	alloy := int(math.Round(float64(spec.Alloy) * diffMult))

	// <3/5 安慰包绝不掉券、绝不掉晶核
	if firstTryCorrect < 3 {
		tickets = 0
		crystals = 0
	}

	// L7: 每日护眼上限及本轮单科超额影响宝箱产出（超半额线停产券与晶核且 20%；超全额线或含单科超额题时停产整券，按 160 晶核/券折算后再乘 halfMult）
	capCfg := quizCfg.DailyEyeCareCap
	halfMult := normalizedHalfMultiplier(capCfg)
	overMult := capCfg.OverCapMultiplier
	if overMult <= 0 {
		overMult = 0.2
	}
	if dailyLimit <= 0 {
		dailyLimit = capCfg.FullRewardLimit
	}
	halfLimit := capCfg.HalfRewardLimit
	if halfLimit < dailyLimit {
		halfLimit = dailyLimit
	}
	if dailyAnswered > halfLimit {
		tickets = 0
		crystals = 0
		credits = int(math.Round(float64(credits) * overMult))
		alloy = int(math.Round(float64(alloy) * overMult))
		if alloy < 1 && spec.Alloy > 0 {
			alloy = 1
		}
	} else if dailyAnswered > dailyLimit || roundSubCappedCount > 0 {
		if tickets > 0 {
			// 与 data/gacha_pools.json 单抽 160 水晶对齐：先折算再乘 halfMult，保证 5/5 (100晶核) > 4/5 (45晶核) 不倒挂
			crystals += tickets * 160
			tickets = 0
		}
		crystals = int(math.Round(float64(crystals) * halfMult))
		credits = int(math.Round(float64(credits) * halfMult))
		alloy = int(math.Round(float64(alloy) * halfMult))
	}

	res, err := conn.ExecContext(ctx, `
		INSERT INTO supply_chests (
			user_id, set_id, tier, first_try_correct, set_size,
			tickets, crystals, credits, alloy, opened, opened_at, created_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?)
	`, userID, setID, spec.Tier, firstTryCorrect, setSize, tickets, crystals, credits, alloy, nowMs)
	if err != nil {
		return nil, fmt.Errorf("insert supply_chest: %w", err)
	}
	id, err := res.LastInsertId()
	if err != nil {
		return nil, err
	}

	return &ChestSummary{
		ID:              id,
		SetID:           setID,
		Tier:            spec.Tier,
		Label:           spec.Label,
		FirstTryCorrect: firstTryCorrect,
		SetSize:         setSize,
		Tickets:         tickets,
		Crystals:        crystals,
		Credits:         credits,
		Alloys:          alloy,
		Opened:          false,
		OpenedAt:        0,
		CreatedAt:       nowMs,
	}, nil
}

func enqueueWrongQuestion(
	ctx context.Context,
	conn *sql.Conn,
	userID int64,
	questionID string,
	subject string,
	prevAttemptNo int,
	ag catalog.AntiGuessConfig,
	nowMs int64,
) error {
	minGap := ag.WrongRequeueGapMin
	maxGap := ag.WrongRequeueGapMax
	if minGap <= 0 {
		minGap = 3
	}
	if maxGap < minGap {
		maxGap = 5
	}
	gap, err := cryptoRandRange(minGap, maxGap)
	if err != nil {
		return err
	}
	requeued := prevAttemptNo
	if requeued < 1 {
		requeued = 1
	}
	_, err = conn.ExecContext(ctx, `
		INSERT INTO quiz_wrong_queue (user_id, question_id, subject, due_after_n_questions, remaining_gap, requeued_count, created_at)
		VALUES (?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(user_id, question_id) DO UPDATE SET
			due_after_n_questions = excluded.due_after_n_questions,
			remaining_gap = excluded.remaining_gap,
			requeued_count = excluded.requeued_count,
			created_at = excluded.created_at
	`, userID, questionID, subject, gap, gap, requeued, nowMs)
	return err
}

func grantWalletAndLedger(
	ctx context.Context,
	conn *sql.Conn,
	userID int64,
	credits, alloy, crystals, tickets int,
	reason, refID string,
	nowMs int64,
) error {
	if _, err := conn.ExecContext(ctx, `
		UPDATE wallets
		SET credits = credits + ?,
			alloy = alloy + ?,
			crystals = crystals + ?,
			tickets = tickets + ?,
			updated_at = ?
		WHERE user_id = ?
	`, credits, alloy, crystals, tickets, nowMs, userID); err != nil {
		return fmt.Errorf("update wallet: %w", err)
	}

	w, err := loadWallet(ctx, conn, userID)
	if err != nil {
		return err
	}

	entries := []struct {
		currency string
		delta    int
		after    int
	}{
		{"credits", credits, w.Credits},
		{"alloy", alloy, w.Alloys},
		{"crystals", crystals, w.Crystals},
		{"tickets", tickets, w.Tickets},
	}
	for _, e := range entries {
		if e.delta == 0 {
			continue
		}
		if _, err := conn.ExecContext(ctx, `
			INSERT INTO currency_ledger (user_id, currency, delta, balance_after, reason, ref_id, created_at)
			VALUES (?, ?, ?, ?, ?, ?, ?)
		`, userID, e.currency, e.delta, e.after, reason, refID, nowMs); err != nil {
			return fmt.Errorf("insert currency_ledger (%s): %w", e.currency, err)
		}
	}
	return nil
}

func appendNotice(base, extra string) string {
	if base == "" {
		return extra
	}
	return base + " · " + extra
}

func chargeBattleFuel(
	ctx context.Context,
	conn *sql.Conn,
	userID int64,
	cfg catalog.BattleFuelConfig,
	points int,
	refID string,
	nowMs int64,
) (gained int, wasFull bool, err error) {
	if points <= 0 {
		return 0, false, nil
	}
	var curFuel, curProg int
	if err = conn.QueryRowContext(ctx, `
		SELECT battle_fuel, battle_fuel_progress FROM wallets WHERE user_id = ?
	`, userID).Scan(&curFuel, &curProg); err != nil {
		return 0, false, fmt.Errorf("load battle fuel: %w", err)
	}
	if curFuel >= cfg.MaxFuel {
		if curProg != 0 {
			if _, err = conn.ExecContext(ctx, `
				UPDATE wallets SET battle_fuel_progress = 0, updated_at = ? WHERE user_id = ?
			`, nowMs, userID); err != nil {
				return 0, true, fmt.Errorf("clamp battle fuel progress: %w", err)
			}
		}
		return 0, true, nil
	}
	nextProg := curProg + points
	nextFuel := curFuel
	for nextProg >= cfg.QuestionsPerBattle && nextFuel < cfg.MaxFuel {
		nextProg -= cfg.QuestionsPerBattle
		nextFuel++
		gained++
	}
	if nextFuel >= cfg.MaxFuel {
		nextProg = 0
	}
	if _, err = conn.ExecContext(ctx, `
		UPDATE wallets
		SET battle_fuel = ?, battle_fuel_progress = ?, updated_at = ?
		WHERE user_id = ?
	`, nextFuel, nextProg, nowMs, userID); err != nil {
		return 0, false, fmt.Errorf("update battle fuel: %w", err)
	}
	if gained > 0 {
		if _, err = conn.ExecContext(ctx, `
			INSERT INTO currency_ledger (user_id, currency, delta, balance_after, reason, ref_id, created_at)
			VALUES (?, 'battle_fuel', ?, ?, 'quiz_charge', ?, ?)
		`, userID, gained, nextFuel, refID, nowMs); err != nil {
			return 0, false, fmt.Errorf("insert battle_fuel ledger: %w", err)
		}
	}
	return gained, false, nil
}

func loadWallet(ctx context.Context, conn *sql.Conn, userID int64) (WalletSummary, error) {
	var w WalletSummary
	err := conn.QueryRowContext(ctx, `
		SELECT credits, alloy, crystals, tickets, battle_fuel, battle_fuel_progress FROM wallets WHERE user_id = ?
	`, userID).Scan(&w.Credits, &w.Alloys, &w.Crystals, &w.Tickets, &w.BattleFuel, &w.BattleFuelProgress)
	return w, err
}

func countPendingRetries(ctx context.Context, conn *sql.Conn, userID int64, effGrade, effTerm string, unitProgress map[string]int, snap *catalog.Snapshot, subjectFilter string, rewardEnabled bool) (int, error) {
	rows, err := conn.QueryContext(ctx, `SELECT question_id FROM quiz_wrong_queue WHERE user_id = ?`, userID)
	if err != nil {
		return 0, err
	}
	defer rows.Close()

	eligibleSet := make(map[string]bool, len(snap.QuizBank.Questions))
	for _, q := range snap.QuizBank.Questions {
		if !questionMatchesGradeTermUnit(q, effGrade, effTerm, unitProgress) {
			continue
		}
		if isSubjectRewardEnabled(q.Subject, snap) != rewardEnabled {
			continue
		}
		if isVocabTemplateQuestion(q) {
			continue
		}
		if subjectFilter != "" && subjectFilter != "all" && q.Subject != subjectFilter {
			continue
		}
		eligibleSet[q.ID] = true
	}
	cnt := 0
	for rows.Next() {
		var qid string
		if err := rows.Scan(&qid); err != nil {
			return 0, err
		}
		if eligibleSet[qid] {
			cnt++
		}
	}
	return cnt, rows.Err()
}

func countUnopenedChests(ctx context.Context, conn *sql.Conn, userID int64) (int, error) {
	var n int
	err := conn.QueryRowContext(ctx, `SELECT COUNT(1) FROM supply_chests WHERE user_id = ? AND opened = 0`, userID).Scan(&n)
	return n, err
}

func buildSessionState(dr *dailyRow, effGrade, effTerm, subject string, pendingRetry, unopenedChests int, snap *catalog.Snapshot, isWeekend bool) SessionState {
	quizCfg := snap.Progression.Quiz
	capCfg := quizCfg.DailyEyeCareCap
	dailyLimit := quizCfg.EffectiveDailyLimit(isWeekend)
	hardLimit := capCfg.IsHardLimitEnabled()
	limitReached := hardLimit && dr.AnsweredCount >= dailyLimit
	halfLimit := capCfg.HalfRewardLimit
	if hardLimit || halfLimit < dailyLimit {
		halfLimit = dailyLimit
	}
	mult := 0.0
	if !limitReached {
		mult = dailyMultiplierForLimit(dr.AnsweredCount+1, dailyLimit, capCfg)
	}
	halfMult := normalizedHalfMultiplier(capCfg)
	curDiff := dr.Meta.CurrentDifficulty
	if subject != "" && subject != "all" && isSubjectRewardEnabled(subject, snap) {
		maxFullPerSub := quizCfg.EffectiveMaxFullPerSubject(isWeekend)
		if !limitReached && dr.Meta.SubjectAnswered != nil && dr.Meta.SubjectAnswered[subject] >= maxFullPerSub && mult > halfMult {
			mult = halfMult
		}
		curDiff = dr.Meta.difficultyForSubject(subject)
	}
	slotsCopy := append([]string(nil), dr.Meta.RoundSlots...)
	return SessionState{
		EffectiveGrade:       effGrade,
		EffectiveTerm:        effTerm,
		DailyAnsweredCount:   dr.AnsweredCount,
		DailyFullLimit:       dailyLimit,
		DailyHalfLimit:       halfLimit,
		DailyLimitReached:    limitReached,
		IsWeekendLimit:       isWeekend,
		DailyRewardMult:      mult,
		CurrentDifficulty:    curDiff,
		Streak:               dr.Meta.Streak,
		ConsecutiveWrong:     dr.ConsecutiveWrong,
		RoundProgress:        dr.CurrentSetProgress,
		RoundFirstTryCorrect: dr.CurrentSetFirstTryCorrect,
		RoundSlots:           slotsCopy,
		FocusMode:            dr.Meta.FocusMode,
		FocusRecoveryStreak:  dr.Meta.FocusRecoveryStreak,
		CooldownUntilMs:      dr.CooldownUntilMs,
		PendingRetryCount:    pendingRetry,
		UnopenedChests:       unopenedChests,
	}
}

func normalizedHalfMultiplier(cfg catalog.DailyEyeCareCapConfig) float64 {
	if cfg.HalfRewardMultiplier <= 0 {
		return 0.5
	}
	return cfg.HalfRewardMultiplier
}

func dailyMultiplierFor(questionOrder int, cfg catalog.DailyEyeCareCapConfig) float64 {
	return dailyMultiplierForLimit(questionOrder, cfg.FullRewardLimit, cfg)
}

func dailyMultiplierForLimit(questionOrder, fullLimit int, cfg catalog.DailyEyeCareCapConfig) float64 {
	if fullLimit <= 0 {
		fullLimit = cfg.FullRewardLimit
	}
	if questionOrder <= fullLimit {
		if cfg.FullRewardMultiplier <= 0 {
			return 1.0
		}
		return cfg.FullRewardMultiplier
	}
	halfLimit := cfg.HalfRewardLimit
	if halfLimit < fullLimit {
		halfLimit = fullLimit
	}
	if questionOrder <= halfLimit {
		return normalizedHalfMultiplier(cfg)
	}
	if cfg.OverCapMultiplier <= 0 {
		return 0.2
	}
	return cfg.OverCapMultiplier
}

func explanationLockForDifficulty(diff string) int64 {
	switch diff {
	case "hard":
		return 8000
	case "medium":
		return 6500
	default:
		return 5000
	}
}

func downgradeDifficulty(cur string) string {
	switch cur {
	case "hard":
		return "medium"
	default:
		return "easy"
	}
}

func filterByDifficulty(all []catalog.QuizQuestion, diff string) []catalog.QuizQuestion {
	if diff == "" {
		return all
	}
	out := make([]catalog.QuizQuestion, 0, len(all))
	for _, q := range all {
		if q.Difficulty == diff {
			out = append(out, q)
		}
	}
	return out
}

func sanitizeGridForClient(g *catalog.GridSpec) *PublicGrid {
	if g == nil {
		return nil
	}
	reqPts := 0
	switch g.Mode {
	case "symmetry", "translate", "plot_points":
		reqPts = len(g.ExpectedPoints)
	case "triangle_area":
		reqPts = 3
	case "parallelogram_area", "trapezoid_area":
		reqPts = 4
	}
	var axisX, axisY *int
	if g.AxisX != nil {
		v := *g.AxisX
		axisX = &v
	}
	if g.AxisY != nil {
		v := *g.AxisY
		axisY = &v
	}
	var given [][2]int
	if g.GivenPoints != nil {
		given = append([][2]int(nil), g.GivenPoints...)
	}
	return &PublicGrid{
		Cols:               g.Cols,
		Rows:               g.Rows,
		Mode:               g.Mode,
		AxisX:              axisX,
		AxisY:              axisY,
		GivenPoints:        given,
		TargetArea:         g.TargetArea,
		TranslateDx:        g.TranslateDx,
		TranslateDy:        g.TranslateDy,
		PromptLabel:        g.PromptLabel,
		RequiredPointCount: reqPts,
	}
}

func pickNextPassageQuestion(
	ctx context.Context,
	conn *sql.Conn,
	userID int64,
	setID string,
	eligible []catalog.QuizQuestion,
	qByID map[string]catalog.QuizQuestion,
) (catalog.QuizQuestion, bool, error) {
	rows, err := conn.QueryContext(ctx, `
		SELECT question_id, meta_json
		FROM quiz_attempts
		WHERE user_id = ? AND set_id = ? AND status IN ('correct', 'wrong', 'too_fast')
		ORDER BY submitted_at_ms DESC, rowid DESC
	`, userID, setID)
	if err != nil {
		return catalog.QuizQuestion{}, false, err
	}
	answered := make(map[string]bool)
	activePassageID := ""
	first := true
	for rows.Next() {
		var qid, metaJSON string
		if err := rows.Scan(&qid, &metaJSON); err != nil {
			rows.Close()
			return catalog.QuizQuestion{}, false, err
		}
		answered[qid] = true
		if first {
			first = false
			if strings.HasPrefix(strings.TrimSpace(metaJSON), "{") {
				var m attemptMeta
				if json.Unmarshal([]byte(metaJSON), &m) == nil && m.PassageID != "" {
					activePassageID = m.PassageID
				}
			}
			if activePassageID == "" {
				if q, ok := qByID[qid]; ok && q.PassageID != "" {
					activePassageID = q.PassageID
				}
			}
		}
	}
	rows.Close()
	if activePassageID == "" {
		return catalog.QuizQuestion{}, false, nil
	}
	for _, q := range eligible {
		if q.PassageID == activePassageID && !answered[q.ID] {
			return q, true, nil
		}
	}
	return catalog.QuizQuestion{}, false, nil
}

func difficultyRank(diff string) int {
	switch diff {
	case "easy":
		return 1
	case "medium":
		return 2
	case "hard":
		return 3
	default:
		return 2
	}
}

func unitOrderOrLast(q catalog.QuizQuestion) int {
	if q.UnitOrder > 0 {
		return q.UnitOrder
	}
	return 999
}

func primaryKnowledgeTag(q catalog.QuizQuestion) string {
	if len(q.Tags) > 0 && strings.TrimSpace(q.Tags[0]) != "" {
		return strings.TrimSpace(q.Tags[0])
	}
	return q.Subject
}

// pickProgressiveQuestion 结合艾宾浩斯遗忘曲线与知识点薄弱度选出下一题：
// 1) 到期艾宾浩斯复习题（mastery_level > 0 && next_review_at <= nowMs，最久逾期优先）
// 2) 未掌握/曾答错题（最低单元 → 最高知识点标签薄弱度 → 曾错优先 → 软偏好 targetDiff，否则由易到难）
// 3) 未到期的已掌握题（仅当无到期复习且无未掌握题时兜底，最早到期优先）
func pickProgressiveQuestion(
	ctx context.Context,
	conn *sql.Conn,
	userID int64,
	eligible []catalog.QuizQuestion,
	targetDiff string,
	strictDowngrade bool,
	nowMs int64,
) (catalog.QuizQuestion, error) {
	type qStat struct {
		seen         int
		correct      int
		mastery      int
		lastTs       int64
		lastWrongAt  int64
		nextReviewAt int64
	}
	stats := make(map[string]qStat, len(eligible))
	rows, err := conn.QueryContext(ctx, `
		SELECT question_id, times_seen, times_correct, mastery_level, last_seen_at, last_wrong_at, next_review_at
		FROM quiz_questions_state WHERE user_id = ?
	`, userID)
	if err != nil {
		return catalog.QuizQuestion{}, err
	}
	for rows.Next() {
		var qid string
		var st qStat
		if err := rows.Scan(&qid, &st.seen, &st.correct, &st.mastery, &st.lastTs, &st.lastWrongAt, &st.nextReviewAt); err != nil {
			rows.Close()
			return catalog.QuizQuestion{}, err
		}
		stats[qid] = st
	}
	rows.Close()

	// 加载当前仍在 quiz_wrong_queue 等待回炉的题目（remaining_gap > 0 时常规选新题避开它们，避免提前抽中并误删队列记录）
	queuedSet := make(map[string]bool)
	qRows, err := conn.QueryContext(ctx, `
		SELECT question_id FROM quiz_wrong_queue WHERE user_id = ? AND remaining_gap > 0
	`, userID)
	if err != nil {
		return catalog.QuizQuestion{}, err
	}
	for qRows.Next() {
		var qid string
		if err := qRows.Scan(&qid); err != nil {
			qRows.Close()
			return catalog.QuizQuestion{}, err
		}
		queuedSet[qid] = true
	}
	qRows.Close()

	allEligible := eligible
	nonQueuedEligible := make([]catalog.QuizQuestion, 0, len(eligible))
	for _, q := range eligible {
		if !queuedSet[q.ID] {
			nonQueuedEligible = append(nonQueuedEligible, q)
		}
	}
	if len(nonQueuedEligible) > 0 {
		eligible = nonQueuedEligible
	}

	recentSet := make(map[string]bool, 4)
	rRows, err := conn.QueryContext(ctx, `
		SELECT question_id FROM quiz_attempts
		WHERE user_id = ? AND status IN ('correct', 'wrong', 'too_fast')
		ORDER BY submitted_at_ms DESC, rowid DESC
		LIMIT 4
	`, userID)
	if err != nil {
		return catalog.QuizQuestion{}, err
	}
	for rRows.Next() {
		var qid string
		if err := rRows.Scan(&qid); err != nil {
			rRows.Close()
			return catalog.QuizQuestion{}, err
		}
		recentSet[qid] = true
	}
	rRows.Close()

	// 计算知识点标签薄弱度（包含仍在等待回炉的错题，以便立刻提权同标签兄弟题）
	tagWeakness := make(map[string]float64)
	for _, q := range allEligible {
		st, ok := stats[q.ID]
		if !ok {
			continue
		}
		tag := primaryKnowledgeTag(q)
		if st.lastWrongAt > 0 && st.mastery < 2 {
			tagWeakness[tag] += 2.0
		}
		if st.lastWrongAt > 0 && st.seen > st.correct {
			tagWeakness[tag] += float64(st.seen - st.correct)
		}
		if st.seen > 0 && st.correct > 0 && st.mastery < 2 {
			tagWeakness[tag] += 0.5
		}
	}

	pickOldestDue := func(pool []catalog.QuizQuestion) (catalog.QuizQuestion, error) {
		minDue := int64(math.MaxInt64)
		var tier []catalog.QuizQuestion
		for _, q := range pool {
			dueAt := stats[q.ID].nextReviewAt
			if dueAt < minDue {
				minDue = dueAt
				tier = tier[:0]
			}
			if dueAt == minDue {
				tier = append(tier, q)
			}
		}
		idx, err := cryptoRandIntN(len(tier))
		if err != nil {
			return catalog.QuizQuestion{}, err
		}
		return tier[idx], nil
	}

	// 优先级 1：艾宾浩斯到期复习（strictDowngrade 时硬过滤为 targetDiff；否则在 2d 做软偏好）
	dueSource := eligible
	if strictDowngrade {
		downCands := filterByDifficulty(eligible, targetDiff)
		if len(downCands) > 0 {
			dueSource = downCands
		}
	}
	var dueReviews, dueReviewsAll []catalog.QuizQuestion
	for _, q := range dueSource {
		st := stats[q.ID]
		if st.mastery > 0 && st.nextReviewAt > 0 && st.nextReviewAt <= nowMs {
			dueReviewsAll = append(dueReviewsAll, q)
			if !recentSet[q.ID] {
				dueReviews = append(dueReviews, q)
			}
		}
	}
	if len(dueReviews) > 0 {
		return pickOldestDue(dueReviews)
	}
	if len(dueReviewsAll) > 0 {
		return pickOldestDue(dueReviewsAll)
	}

	// 优先级 2：未掌握 / 衰减题（先锁定最靠前单元，再尊重难度/薄弱标签，绝不跳过前序单元基础题）
	collectUnmastered := func(src []catalog.QuizQuestion, skipRecent bool) []catalog.QuizQuestion {
		var out []catalog.QuizQuestion
		for _, q := range src {
			st := stats[q.ID]
			if st.mastery < 1 && (!skipRecent || !recentSet[q.ID]) {
				out = append(out, q)
			}
		}
		return out
	}
	baseUnmasteredPool := eligible
	if strictDowngrade {
		downCands := filterByDifficulty(eligible, targetDiff)
		if len(downCands) > 0 {
			baseUnmasteredPool = downCands
		}
	}
	unmastered := collectUnmastered(baseUnmasteredPool, true)
	if len(unmastered) == 0 && strictDowngrade {
		unmastered = collectUnmastered(eligible, true)
	}
	if len(unmastered) == 0 {
		unmastered = collectUnmastered(baseUnmasteredPool, false)
	}
	if len(unmastered) == 0 {
		unmastered = collectUnmastered(eligible, false)
	}

	if len(unmastered) > 0 {
		// 2a. 最靠前单元
		minUnit := unitOrderOrLast(unmastered[0])
		for _, q := range unmastered[1:] {
			if uo := unitOrderOrLast(q); uo < minUnit {
				minUnit = uo
			}
		}
		var sameUnit []catalog.QuizQuestion
		for _, q := range unmastered {
			if unitOrderOrLast(q) == minUnit {
				sameUnit = append(sameUnit, q)
			}
		}
		// 2b. 同单元内最高知识点标签薄弱度优先
		maxWeak := -1.0
		var weakTier []catalog.QuizQuestion
		for _, q := range sameUnit {
			w := tagWeakness[primaryKnowledgeTag(q)]
			if w > maxWeak+1e-9 {
				maxWeak = w
				weakTier = weakTier[:0]
			}
			if math.Abs(w-maxWeak) <= 1e-9 {
				weakTier = append(weakTier, q)
			}
		}
		// 2c. 曾答错题优先于未见过的新题
		var prevWrong []catalog.QuizQuestion
		for _, q := range weakTier {
			if stats[q.ID].lastWrongAt > 0 {
				prevWrong = append(prevWrong, q)
			}
		}
		if len(prevWrong) > 0 {
			weakTier = prevWrong
		}
		// 2d. 同层内优先匹配目标难度 targetDiff（软偏好），若无匹配则由易到难
		var tier []catalog.QuizQuestion
		if targetDiff == "easy" || targetDiff == "medium" || targetDiff == "hard" {
			for _, q := range weakTier {
				if q.Difficulty == targetDiff {
					tier = append(tier, q)
				}
			}
		}
		if len(tier) == 0 {
			minDiff := difficultyRank(weakTier[0].Difficulty)
			for _, q := range weakTier[1:] {
				if dr := difficultyRank(q.Difficulty); dr < minDiff {
					minDiff = dr
				}
			}
			for _, q := range weakTier {
				if difficultyRank(q.Difficulty) == minDiff {
					tier = append(tier, q)
				}
			}
		}
		idx, err := cryptoRandIntN(len(tier))
		if err != nil {
			return catalog.QuizQuestion{}, err
		}
		return tier[idx], nil
	}

	// 优先级 3：全部已掌握且均未到期 -> 避开最近 4 题后，按最早 next_review_at 轮换巩固
	reviewBase := make([]catalog.QuizQuestion, 0, len(eligible))
	for _, q := range eligible {
		if !recentSet[q.ID] {
			reviewBase = append(reviewBase, q)
		}
	}
	if len(reviewBase) == 0 {
		reviewBase = eligible
	}
	return pickOldestDue(reviewBase)
}

func curriculumTagFor(gradeID, termID, subjectID string, snap *catalog.Snapshot) string {
	sLabel := subjectID
	if sub, ok := snap.SubjectByID[subjectID]; ok {
		sLabel = sub.Label
	}
	if gradeID == "all" {
		return fmt.Sprintf("全年级专项 · %s", sLabel)
	}
	gLabel := gradeID
	if g, ok := snap.GradeByID[gradeID]; ok {
		gLabel = g.Label
	}
	tLabel := "上"
	if termID == "b" {
		tLabel = "下"
	}
	return fmt.Sprintf("深圳%s%s%s", gLabel, tLabel, sLabel)
}

func chestLabelForTier(tier string, cfg catalog.QuizProgressionConfig) string {
	for _, spec := range cfg.ChestsByFirstTryCorrect {
		if spec.Tier == tier && spec.Label != "" {
			return spec.Label
		}
	}
	switch tier {
	case "gold":
		return "黄金空投宝箱"
	case "silver":
		return "白银空投宝箱"
	case "bronze":
		return "青铜空投宝箱"
	default:
		return "鼓励补给包"
	}
}

func randomHexID(numBytes int) (string, error) {
	b := make([]byte, numBytes)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	return hex.EncodeToString(b), nil
}
