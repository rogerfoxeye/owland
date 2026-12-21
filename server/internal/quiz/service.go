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
	ErrNoQuestionsForGrade  = errors.New("NO_QUESTIONS_FOR_GRADE")
	ErrCooldownActive       = errors.New("QUIZ_COOLDOWN_ACTIVE")
	ErrInstanceNotFound     = errors.New("QUIZ_INSTANCE_NOT_FOUND")
	ErrInstanceConsumed     = errors.New("QUIZ_INSTANCE_CONSUMED")
	ErrInvalidPayload       = errors.New("QUIZ_INVALID_PAYLOAD")
	ErrChestNotFound        = errors.New("CHEST_NOT_FOUND")
	ErrChestAlreadyOpened   = errors.New("CHEST_ALREADY_OPENED")
	ErrAdminOnly            = errors.New("ADMIN_ONLY")
)

type CooldownError struct {
	RetryAfterMs    int64
	CooldownUntilMs int64
}

func (e *CooldownError) Error() string {
	return fmt.Sprintf("%s (retry_after_ms=%d)", ErrCooldownActive.Error(), e.RetryAfterMs)
}

func (e *CooldownError) Unwrap() error { return ErrCooldownActive }

// SessionState 对应 GET /api/quiz/state 以及发题/判题同步返回的会话状态。
type SessionState struct {
	EffectiveGrade       string   `json:"effectiveGrade"`
	DailyAnsweredCount   int      `json:"daily_answered_count"`
	DailyFullLimit       int      `json:"daily_full_limit"`
	DailyHalfLimit       int      `json:"daily_half_limit"`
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
	Session       SessionState        `json:"session"`
}

type NextRequest struct {
	Subject string `json:"subject"`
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
}

// dailyMeta 持久化在 user_daily_quiz.recent_fast_json，免改表结构完整支撑 7 层防乱选状态机。
type dailyMeta struct {
	RecentWindow        []recentEvent `json:"recentWindow"`
	Streak              int           `json:"streak"`
	RoundSlots          []string      `json:"roundSlots"`
	FocusMode           bool          `json:"focusMode"`
	FocusRecoveryStreak int           `json:"focusRecoveryStreak"`
	CurrentDifficulty   string        `json:"currentDifficulty"`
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

// GetState 返回当前有效年级与当日 7 层防乱选会话状态。
func (s *Service) GetState(ctx context.Context, user *auth.User) (*SessionState, error) {
	snap := s.catalog.Snapshot()
	now := s.Now()
	nowMs := now.UnixMilli()
	dayKey := shanghaiDayKey(now, snap.QuizBank.AcademicYear.Timezone)
	effGrade := s.resolveGrade(user, nowMs, snap)

	var out SessionState
	err := withImmediateTx(ctx, s.sqlDB, func(conn *sql.Conn) error {
		dr, err := loadOrInitDailyRow(ctx, conn, user.ID, dayKey, nowMs, snap)
		if err != nil {
			return err
		}
		pendingRetry, err := countPendingRetries(ctx, conn, user.ID, effGrade, snap)
		if err != nil {
			return err
		}
		unopenedChests, err := countUnopenedChests(ctx, conn, user.ID)
		if err != nil {
			return err
		}
		out = buildSessionState(dr, effGrade, pendingRetry, unopenedChests, snap)
		return nil
	})
	if err != nil {
		return nil, err
	}
	return &out, nil
}

// NextQuestion 按有效年级过滤题库，优先调度到期错题回炉变体，并签发一次性 quiz_attempt。
func (s *Service) NextQuestion(ctx context.Context, user *auth.User, subjectFilter string) (*QuestionPayload, error) {
	snap := s.catalog.Snapshot()
	now := s.Now()
	nowMs := now.UnixMilli()
	dayKey := shanghaiDayKey(now, snap.QuizBank.AcademicYear.Timezone)
	effGrade := s.resolveGrade(user, nowMs, snap)

	subjectFilter = strings.TrimSpace(strings.ToLower(subjectFilter))
	if subjectFilter == "" {
		subjectFilter = "all"
	}
	if subjectFilter != "all" {
		if sub, ok := snap.SubjectByID[subjectFilter]; !ok || !sub.Enabled {
			return nil, fmt.Errorf("%w: 不支持的学科 %q", ErrInvalidPayload, subjectFilter)
		}
	}

	// 过滤当前有效年级的启用题库
	eligible := make([]catalog.QuizQuestion, 0, len(snap.QuizBank.Questions))
	qByID := make(map[string]catalog.QuizQuestion, len(snap.QuizBank.Questions))
	for _, q := range snap.QuizBank.Questions {
		if !q.Enabled || q.Grade != effGrade {
			continue
		}
		if subjectFilter != "all" && q.Subject != subjectFilter {
			continue
		}
		eligible = append(eligible, q)
		qByID[q.ID] = q
	}
	if len(eligible) == 0 {
		return nil, fmt.Errorf("%w: 年级 %s 暂无可用题目", ErrNoQuestionsForGrade, effGrade)
	}

	var payload *QuestionPayload
	err := withImmediateTx(ctx, s.sqlDB, func(conn *sql.Conn) error {
		dr, err := loadOrInitDailyRow(ctx, conn, user.ID, dayKey, nowMs, snap)
		if err != nil {
			return err
		}
		// L4: 冷静期拦截 -> 429
		if dr.CooldownUntilMs > nowMs {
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
		for rows.Next() {
			var qid string
			var rc int
			if err := rows.Scan(&qid, &rc); err != nil {
				rows.Close()
				return err
			}
			if q, ok := qByID[qid]; ok {
				retryQID = qid
				requeuedCount = rc
				picked = q
				isRetry = true
				attemptNo = requeuedCount + 1
				break
			}
		}
		rows.Close()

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
				// 常规选新题：优先匹配 currentDifficulty（L4 降档引导），且尽量少重复最近刚见过的题
				candidates := filterByDifficulty(eligible, dr.Meta.CurrentDifficulty)
				if len(candidates) == 0 {
					candidates = eligible
				}
				picked, err = pickLeastRecentlySeen(ctx, conn, user.ID, candidates)
				if err != nil {
					return err
				}
			}
		}
		_ = retryQID

		rendered, err := RenderQuestion(picked)
		if err != nil {
			return fmt.Errorf("render question %s: %w", picked.ID, err)
		}

		instanceID, err := randomHexID(16)
		if err != nil {
			return err
		}

		minThinkSec := picked.MinThinkSec
		if minThinkSec <= 0 {
			if cfgSec, ok := snap.Progression.Quiz.AntiGuess.MinThinkSec[picked.Difficulty]; ok {
				minThinkSec = cfgSec
			} else {
				minThinkSec = 2.5
			}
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
		meta := attemptMeta{
			CorrectIndices:    rendered.CorrectIndices,
			Blanks:            rendered.Blanks,
			ExpectedTokens:    rendered.ExpectedTokens,
			Tokens:            rendered.Tokens,
			OrderMode:         picked.OrderMode,
			Accept:            append([]string(nil), picked.Accept...),
			CaseSensitive:     caseSens,
			IgnorePunctuation: ignorePunct,
			Transcript:        picked.Transcript,
			Grid:              rendered.Grid,
			Tolerance:         picked.Tolerance,
			Unit:              picked.Unit,
			InputMode:         picked.InputMode,
			MustBeSimplified:  picked.MustBeSimplified != nil && *picked.MustBeSimplified,
			PassageID:         picked.PassageID,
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

		// 更新题目见到次数
		if _, err := conn.ExecContext(ctx, `
			INSERT INTO quiz_questions_state (user_id, question_id, times_seen, times_correct, first_try_correct, last_seen_at, last_wrong_at, mastery_level)
			VALUES (?, ?, 1, 0, 0, ?, 0, 0)
			ON CONFLICT(user_id, question_id) DO UPDATE SET
				times_seen = times_seen + 1,
				last_seen_at = excluded.last_seen_at
		`, user.ID, picked.ID, nowMs); err != nil {
			return fmt.Errorf("upsert quiz_questions_state: %w", err)
		}

		pendingRetry, err := countPendingRetries(ctx, conn, user.ID, effGrade, snap)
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

		payload = &QuestionPayload{
			InstanceID:    instanceID,
			QuestionKey:   picked.ID,
			Grade:         picked.Grade,
			Subject:       picked.Subject,
			CurriculumTag: curriculumTagFor(picked.Grade, picked.Subject, snap),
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
			Hint:          picked.Hint,
			IssuedAtMs:    nowMs,
			MinThinkMs:    minThinkMs,
			IsRetry:       isRetry,
			AttemptNo:     attemptNo,
			Session:       buildSessionState(dr, effGrade, pendingRetry, unopenedChests, snap),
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
	effGrade := s.resolveGrade(user, nowMs, snap)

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
		// 防止提前批量预取多题绕过连错冷静期
		if dr.CooldownUntilMs > nowMs {
			return &CooldownError{
				RetryAfterMs:    dr.CooldownUntilMs - nowMs,
				CooldownUntilMs: dr.CooldownUntilMs,
			}
		}

		elapsedMs := nowMs - issuedAtMs
		if elapsedMs < 0 {
			elapsedMs = 0
		}

		// 推进其他错题的回炉间隔计数（每完成一题间隔减 1）
		if _, err := conn.ExecContext(ctx, `
			UPDATE quiz_wrong_queue
			SET remaining_gap = CASE WHEN remaining_gap > 0 THEN remaining_gap - 1 ELSE 0 END
			WHERE user_id = ? AND question_id <> ?
		`, user.ID, questionID); err != nil {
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

		// L7: 每日护眼软上限倍率（根据递增前的今日题数判定）
		nextDailyCount := dr.AnsweredCount + 1
		dailyMult := dailyMultiplierFor(nextDailyCount, quizCfg.DailyEyeCareCap)

		// 计算单题奖励与解析锁（L2 + L3 + L5 + L7）
		baseReward := quizCfg.PerCorrectRewards[difficulty]
		if baseReward.Credits == 0 {
			baseReward = catalog.QuizRewardAmount{Credits: 60, Alloy: 4}
		}

		var attemptRatio float64
		var creditsAward int
		var alloyAward int
		var explanationLockMs int64
		var cooldownCard *CooldownCard
		var notice string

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

			if dr.Meta.FocusMode && !exitedFocusThisTurn {
				attemptRatio = 0
				creditsAward = 0
				alloyAward = 0
				notice = fmt.Sprintf("专注充能模式中：已认真答对 %d/2 题，再答对 %d 题就恢复全部奖励哦！",
					dr.Meta.FocusRecoveryStreak, 2-dr.Meta.FocusRecoveryStreak)
			} else {
				streakMult := 1.0
				if attemptNo == 1 {
					dr.Meta.Streak++
					dr.FirstTryCorrectCount++
					if dr.Meta.Streak >= 5 {
						streakMult = 1.25
					} else if dr.Meta.Streak >= 3 {
						streakMult = 1.15
					}
				}
				creditsAward = int(math.Round(float64(baseReward.Credits) * attemptRatio * streakMult * dailyMult))
				alloyAward = int(math.Round(float64(baseReward.Alloy) * attemptRatio * dailyMult))

				if exitedFocusThisTurn {
					notice = "太棒啦！连续 2 题认真思考答对，全部补给奖励已恢复！"
				} else if attemptNo == 2 {
					notice = "订正成功，真棒！（获得 50% 充能奖励）"
				} else if attemptNo >= 3 {
					notice = "终于攻克这道难题啦！仔细看看解析巩固一下吧~"
				}
			}

			// 更新题目掌握度
			firstTryInc := 0
			if attemptNo == 1 {
				firstTryInc = 1
			}
			if _, err := conn.ExecContext(ctx, `
				UPDATE quiz_questions_state
				SET times_correct = times_correct + 1,
					first_try_correct = first_try_correct + ?,
					mastery_level = MIN(5, mastery_level + 1)
				WHERE user_id = ? AND question_id = ?
			`, firstTryInc, user.ID, questionID); err != nil {
				return fmt.Errorf("update mastery: %w", err)
			}
		} else if verdict == "too_fast" {
			// L3: 秒点/秒填，即使蒙对也不给连对、不给宝箱计数、不给合金，仅微鼓励币
			dr.Meta.Streak = 0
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
			dr.ConsecutiveWrong++
			if attemptNo >= 3 {
				explanationLockMs = explanationLockForDifficulty(difficulty)
			}
			if err := enqueueWrongQuestion(ctx, conn, user.ID, questionID, subject, attemptNo, ag, nowMs); err != nil {
				return err
			}
			if _, err := conn.ExecContext(ctx, `
				UPDATE quiz_questions_state SET last_wrong_at = ? WHERE user_id = ? AND question_id = ?
			`, nowMs, user.ID, questionID); err != nil {
				return fmt.Errorf("update last_wrong_at: %w", err)
			}
			notice = "差一点就对啦！看看小提示和解析，过几题再来挑战它~"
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
				dr.Meta.CurrentDifficulty = downgradeDifficulty(dr.Meta.CurrentDifficulty)
				dr.DowngradeRemaining = 2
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
				DowngradedTo: dr.Meta.CurrentDifficulty,
				LockMs:       lockMs,
			}
			notice = "连续遇到几道硬骨头啦！休息 10 秒看看小口诀，换道顺手题充充电~"
		}

		if enteredFocusThisTurn {
			notice = "已进入专注充能模式 · 静心连续答对 2 题就能恢复全部奖励哦 (0/2)"
		}

		// L7: 满 30 / 45 题温柔护眼提示（不覆盖冷静期/专注模式核心提示）
		dr.AnsweredCount = nextDailyCount
		if notice == "" && dr.AnsweredCount == quizCfg.DailyEyeCareCap.FullRewardLimit {
			notice = quizCfg.DailyEyeCareCap.ReminderMessage
		} else if notice == "" && dr.AnsweredCount == quizCfg.DailyEyeCareCap.HalfRewardLimit+1 {
			notice = "今天已经练习超过 45 题啦！快让眼睛远眺休息一下，后续练习将保持 20% 轻奖励哦~"
		}

		// 发放单题信用点 & 强化合金并写入不可变账本 currency_ledger
		if creditsAward > 0 || alloyAward > 0 {
			if err := grantWalletAndLedger(ctx, conn, user.ID, creditsAward, alloyAward, 0, 0, "quiz_answer", instanceID, nowMs); err != nil {
				return err
			}
		}

		// 答对有效题目（首答或二答订正，非专注惩戒期，且在每日 30 题护眼全额额度内）补充出击燃料
		fuelCfg := snap.Progression.Rules.NormalizedBattleFuel()
		fuelAward := 0
		if verdict == "correct" && !dr.Meta.FocusMode && attemptNo <= 2 {
			if dr.AnsweredCount > quizCfg.DailyEyeCareCap.FullRewardLimit {
				notice = appendNotice(notice, fmt.Sprintf("今日护眼燃料已达上限（%d题/%d格），继续答题可巩固知识！", quizCfg.DailyEyeCareCap.FullRewardLimit, fuelCfg.MaxFuel))
			} else {
				var fErr error
				var fuelFull bool
				fuelAward, fuelFull, fErr = chargeBattleFuel(ctx, conn, user.ID, fuelCfg, instanceID, nowMs)
				if fErr != nil {
					return fErr
				}
				if fuelAward > 0 {
					notice = appendNotice(notice, fmt.Sprintf("出击燃料 +%d（每答对 %d 题充 1 格，可出击对战！）", fuelAward, fuelCfg.QuestionsPerBattle))
				} else if fuelFull {
					notice = appendNotice(notice, fmt.Sprintf("出击燃料已满（%d/%d），先打一场避免溢出！", fuelCfg.MaxFuel, fuelCfg.MaxFuel))
				}
			}
		}

		// L6: 仅首答新题 (attemptNo == 1) 且非专注模式推进 5 题轮次进度，满 5 题原子生成 supply_chests！
		var chestReward *ChestSummary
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
			if verdict == "correct" {
				dr.CurrentSetFirstTryCorrect++
			}

			if dr.CurrentSetProgress >= setSize {
				chest, err := createSetSupplyChest(
					ctx, conn, user.ID, dr.CurrentSetID, dr.CurrentSetFirstTryCorrect, setSize,
					dr.AnsweredCount, quizCfg, nowMs,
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
				dr.Meta.RoundSlots = makePendingSlots(setSize)
			}
		}

		// 难度自然回升：降档保护结束后若连对 >= 2 则回升至 medium，连对 >= 5 可升 hard
		if dr.DowngradeRemaining > 0 && verdict == "correct" {
			dr.DowngradeRemaining--
			if dr.DowngradeRemaining == 0 && dr.Meta.CurrentDifficulty == "easy" {
				dr.Meta.CurrentDifficulty = "medium"
			}
		} else if verdict == "correct" && dr.Meta.Streak >= 4 && dr.Meta.CurrentDifficulty == "easy" {
			dr.Meta.CurrentDifficulty = "medium"
		} else if verdict == "correct" && dr.Meta.Streak >= 7 && dr.Meta.CurrentDifficulty == "medium" {
			dr.Meta.CurrentDifficulty = "hard"
		}

		// 更新 quiz_attempts 状态为已消费
		firstTryCorrectInt := 0
		if attemptNo == 1 && verdict == "correct" {
			firstTryCorrectInt = 1
		}
		unlockAtMs := int64(0)
		if explanationLockMs > 0 {
			unlockAtMs = nowMs + explanationLockMs
		}
		if _, err := conn.ExecContext(ctx, `
			UPDATE quiz_attempts
			SET submitted_at_ms = ?, status = ?, first_try_correct = ?, last_slot_index = ?,
				credits_awarded = ?, alloy_awarded = ?, reward_multiplier = ?, explanation_unlock_at_ms = ?
			WHERE id = ?
		`, nowMs, verdict, firstTryCorrectInt, chosenSlot, creditsAward, alloyAward, attemptRatio*dailyMult, unlockAtMs, instanceID); err != nil {
			return fmt.Errorf("update quiz_attempt: %w", err)
		}

		// 持久化 user_daily_quiz
		if err := saveDailyRow(ctx, conn, user.ID, dr, nowMs); err != nil {
			return err
		}

		wallet, err := loadWallet(ctx, conn, user.ID)
		if err != nil {
			return err
		}
		openFuelCfg := snap.Progression.Rules.NormalizedBattleFuel()
		wallet.MaxBattleFuel = openFuelCfg.MaxFuel
		wallet.QuestionsPerBattle = openFuelCfg.QuestionsPerBattle
		pendingRetry, err := countPendingRetries(ctx, conn, user.ID, effGrade, snap)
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
			Session:       buildSessionState(dr, effGrade, pendingRetry, unopenedChests, snap),
			Wallet:        wallet,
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

func (s *Service) resolveGrade(user *auth.User, nowMs int64, snap *catalog.Snapshot) string {
	info := catalog.ResolveEffectiveGrade(catalog.GradeAnchorInput{
		RegisteredGrade:  user.RegisteredGrade,
		GradeAnchorYear:  user.GradeAnchorYear,
		AutoPromoteGrade: user.AutoPromoteGrade,
	}, nowMs, snap.QuizBank)
	return info.EffectiveGrade
}

func shanghaiDayKey(now time.Time, tz string) string {
	if tz == "" {
		tz = "Asia/Shanghai"
	}
	loc, err := time.LoadLocation(tz)
	if err != nil {
		loc = time.FixedZone("CST", 8*3600)
	}
	return now.In(loc).Format("2006-01-02")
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
			dr.Meta.CurrentDifficulty = "medium"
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
			CurrentDifficulty: "medium",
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

	tickets := spec.Tickets
	crystals := spec.Crystals
	credits := spec.Credits
	alloy := spec.Alloy

	// <3/5 安慰包绝不掉券、绝不掉晶核
	if firstTryCorrect < 3 {
		tickets = 0
		crystals = 0
	}

	// L7: 每日护眼软上限影响宝箱产出（31~45 题停产整券并减半；46+ 题停产券与晶核且 20%）
	capCfg := quizCfg.DailyEyeCareCap
	if dailyAnswered > capCfg.HalfRewardLimit {
		tickets = 0
		crystals = 0
		credits = int(math.Round(float64(credits) * capCfg.OverCapMultiplier))
		alloy = int(math.Round(float64(alloy) * capCfg.OverCapMultiplier))
		if alloy < 1 && spec.Alloy > 0 {
			alloy = 1
		}
	} else if dailyAnswered > capCfg.FullRewardLimit {
		if tickets > 0 {
			// 31~45 题护眼期停产整券，先折算为晶核再折半，保证 5/5 (90晶核) > 4/5 (75晶核) 不倒挂
			crystals += tickets * 120
			tickets = 0
		}
		crystals = int(math.Round(float64(crystals) * capCfg.HalfRewardMultiplier))
		credits = int(math.Round(float64(credits) * capCfg.HalfRewardMultiplier))
		alloy = int(math.Round(float64(alloy) * capCfg.HalfRewardMultiplier))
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
	refID string,
	nowMs int64,
) (gained int, wasFull bool, err error) {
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
	nextProg := curProg + 1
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

func countPendingRetries(ctx context.Context, conn *sql.Conn, userID int64, effGrade string, snap *catalog.Snapshot) (int, error) {
	rows, err := conn.QueryContext(ctx, `SELECT question_id FROM quiz_wrong_queue WHERE user_id = ?`, userID)
	if err != nil {
		return 0, err
	}
	defer rows.Close()

	gradeByQ := make(map[string]string, len(snap.QuizBank.Questions))
	for _, q := range snap.QuizBank.Questions {
		gradeByQ[q.ID] = q.Grade
	}
	cnt := 0
	for rows.Next() {
		var qid string
		if err := rows.Scan(&qid); err != nil {
			return 0, err
		}
		if gradeByQ[qid] == effGrade {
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

func buildSessionState(dr *dailyRow, effGrade string, pendingRetry, unopenedChests int, snap *catalog.Snapshot) SessionState {
	capCfg := snap.Progression.Quiz.DailyEyeCareCap
	mult := dailyMultiplierFor(dr.AnsweredCount+1, capCfg)
	slotsCopy := append([]string(nil), dr.Meta.RoundSlots...)
	return SessionState{
		EffectiveGrade:       effGrade,
		DailyAnsweredCount:   dr.AnsweredCount,
		DailyFullLimit:       capCfg.FullRewardLimit,
		DailyHalfLimit:       capCfg.HalfRewardLimit,
		DailyRewardMult:      mult,
		CurrentDifficulty:    dr.Meta.CurrentDifficulty,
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

func dailyMultiplierFor(questionOrder int, cfg catalog.DailyEyeCareCapConfig) float64 {
	if questionOrder <= cfg.FullRewardLimit {
		if cfg.FullRewardMultiplier <= 0 {
			return 1.0
		}
		return cfg.FullRewardMultiplier
	}
	if questionOrder <= cfg.HalfRewardLimit {
		if cfg.HalfRewardMultiplier <= 0 {
			return 0.5
		}
		return cfg.HalfRewardMultiplier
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

func pickLeastRecentlySeen(ctx context.Context, conn *sql.Conn, userID int64, candidates []catalog.QuizQuestion) (catalog.QuizQuestion, error) {
	lastSeen := make(map[string]int64, len(candidates))
	rows, err := conn.QueryContext(ctx, `SELECT question_id, last_seen_at FROM quiz_questions_state WHERE user_id = ?`, userID)
	if err != nil {
		return catalog.QuizQuestion{}, err
	}
	for rows.Next() {
		var qid string
		var ts int64
		if err := rows.Scan(&qid, &ts); err != nil {
			rows.Close()
			return catalog.QuizQuestion{}, err
		}
		lastSeen[qid] = ts
	}
	rows.Close()

	// 找到最小 last_seen_at 的候选子集（未做过的题 last_seen_at=0 优先），再用 crypto/rand 随机挑一道
	minTs := int64(math.MaxInt64)
	for _, q := range candidates {
		ts := lastSeen[q.ID]
		if ts < minTs {
			minTs = ts
		}
	}
	pool := make([]catalog.QuizQuestion, 0, len(candidates))
	for _, q := range candidates {
		if lastSeen[q.ID] == minTs {
			pool = append(pool, q)
		}
	}
	if len(pool) == 0 {
		pool = candidates
	}
	idx, err := cryptoRandIntN(len(pool))
	if err != nil {
		return catalog.QuizQuestion{}, err
	}
	return pool[idx], nil
}

func curriculumTagFor(gradeID, subjectID string, snap *catalog.Snapshot) string {
	gLabel := gradeID
	if g, ok := snap.GradeByID[gradeID]; ok {
		gLabel = g.Label
	}
	sLabel := subjectID
	if sub, ok := snap.SubjectByID[subjectID]; ok {
		sLabel = sub.Label
	}
	return fmt.Sprintf("深圳%s%s", gLabel, sLabel)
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
