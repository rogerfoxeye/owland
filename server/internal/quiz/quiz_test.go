package quiz

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"owland/server/internal/auth"
	"owland/server/internal/catalog"
	"owland/server/internal/db"
)

type quizTestEnv struct {
	t        *testing.T
	ctx      context.Context
	catStore *catalog.Store
	authSvc  *auth.Service
	quizSvc  *Service
	mux      *http.ServeMux
	now      *time.Time
	token    string
	user     *auth.User
}

func setupQuizTest(t *testing.T, username string) *quizTestEnv {
	t.Helper()
	ctx := context.Background()

	dataDir := filepath.Join("..", "..", "..", "data")
	if _, err := os.Stat(filepath.Join(dataDir, "quiz_bank.json")); err != nil {
		t.Fatalf("cannot locate data dir: %v", err)
	}
	catStore, err := catalog.Load(dataDir)
	if err != nil {
		t.Fatalf("catalog.Load: %v", err)
	}

	sqlDB, err := db.Open(ctx, filepath.Join(t.TempDir(), "quiz.db"))
	if err != nil {
		t.Fatalf("db.Open: %v", err)
	}
	t.Cleanup(func() { _ = sqlDB.Close() })
	if err := db.Migrate(ctx, sqlDB); err != nil {
		t.Fatalf("db.Migrate: %v", err)
	}

	loc, _ := time.LoadLocation("Asia/Shanghai")
	curNow := time.Date(2026, 12, 21, 10, 0, 0, 0, loc)

	authSvc := auth.NewService(sqlDB, catStore, 7*24*time.Hour, 4)
	authSvc.Now = func() time.Time { return curNow }
	authHandler := auth.NewHandler(authSvc, "owland_session", false, 7*24*time.Hour)

	quizSvc := NewService(sqlDB, catStore)
	quizSvc.Now = func() time.Time { return curNow }
	quizHandler := NewHandler(quizSvc)

	mux := http.NewServeMux()
	authHandler.RegisterRoutes(mux)
	quizHandler.RegisterRoutes(mux, authHandler.RequireAuth)

	reg, err := authSvc.Register(ctx, auth.RegisterRequest{
		Username: username,
		Password: "password123",
		Grade:    "g5",
		Region:   "shenzhen",
	}, "test-agent")
	if err != nil {
		t.Fatalf("register: %v", err)
	}
	u := reg.User

	return &quizTestEnv{
		t:        t,
		ctx:      ctx,
		catStore: catStore,
		authSvc:  authSvc,
		quizSvc:  quizSvc,
		mux:      mux,
		now:      &curNow,
		token:    reg.Token,
		user:     &u,
	}
}

func (e *quizTestEnv) doReq(method, path string, body any) *httptest.ResponseRecorder {
	var r *http.Request
	if body != nil {
		b, _ := json.Marshal(body)
		r = httptest.NewRequest(method, path, bytes.NewReader(b))
	} else {
		r = httptest.NewRequest(method, path, nil)
	}
	r.Header.Set("Authorization", "Bearer "+e.token)
	rec := httptest.NewRecorder()
	e.mux.ServeHTTP(rec, r)
	return rec
}

func (e *quizTestEnv) expectedAnswer(instanceID string) string {
	var ans string
	if err := e.quizSvc.sqlDB.QueryRow(`SELECT expected_answer FROM quiz_attempts WHERE id = ?`, instanceID).Scan(&ans); err != nil {
		e.t.Fatalf("read expected_answer: %v", err)
	}
	return ans
}

func (e *quizTestEnv) attemptMeta(instanceID string) attemptMeta {
	var raw string
	if err := e.quizSvc.sqlDB.QueryRow(`SELECT meta_json FROM quiz_attempts WHERE id = ?`, instanceID).Scan(&raw); err != nil {
		e.t.Fatalf("read meta_json: %v", err)
	}
	var m attemptMeta
	if err := json.Unmarshal([]byte(raw), &m); err != nil {
		e.t.Fatalf("unmarshal meta_json: %v", err)
	}
	return m
}

func (e *quizTestEnv) buildSubmit(q QuestionPayload, wantCorrect bool) SubmitRequest {
	ans := e.expectedAnswer(q.InstanceID)
	meta := e.attemptMeta(q.InstanceID)
	switch q.QuestionType {
	case "fill_number":
		if wantCorrect {
			return SubmitRequest{InstanceID: q.InstanceID, AnswerText: &ans}
		}
		wrong := "999999"
		return SubmitRequest{InstanceID: q.InstanceID, AnswerText: &wrong}
	case "fill_text":
		if wantCorrect {
			return SubmitRequest{InstanceID: q.InstanceID, AnswerText: &ans}
		}
		wrong := "___WRONG_TEXT___"
		return SubmitRequest{InstanceID: q.InstanceID, AnswerText: &wrong}
	case "multi_choice":
		if wantCorrect {
			return SubmitRequest{InstanceID: q.InstanceID, ChosenIndices: append([]int(nil), meta.CorrectIndices...)}
		}
		if len(meta.CorrectIndices) > 0 {
			return SubmitRequest{InstanceID: q.InstanceID, ChosenIndices: []int{meta.CorrectIndices[0]}}
		}
		return SubmitRequest{InstanceID: q.InstanceID, ChosenIndices: []int{0}}
	case "multi_blank":
		vals := make([]string, len(meta.Blanks))
		for i, b := range meta.Blanks {
			if wantCorrect {
				vals[i] = b.Answer
			} else if b.Kind == "number" {
				vals[i] = "999999"
			} else {
				vals[i] = "___WRONG___"
			}
		}
		return SubmitRequest{InstanceID: q.InstanceID, AnswerTexts: vals}
	case "order_tokens":
		if wantCorrect {
			return SubmitRequest{InstanceID: q.InstanceID, OrderedTokens: append([]string(nil), meta.ExpectedTokens...)}
		}
		wrong := append([]string(nil), meta.ExpectedTokens...)
		for i, j := 0, len(wrong)-1; i < j; i, j = i+1, j-1 {
			wrong[i], wrong[j] = wrong[j], wrong[i]
		}
		if CheckOrderTokens(wrong, meta.ExpectedTokens) {
			for i := 1; i < len(wrong); i++ {
				if wrong[i] != wrong[0] {
					wrong[0], wrong[i] = wrong[i], wrong[0]
					break
				}
			}
		}
		if CheckOrderTokens(wrong, meta.ExpectedTokens) {
			wrong = append(wrong, "WRONG_EXTRA")
		}
		return SubmitRequest{InstanceID: q.InstanceID, OrderedTokens: wrong}
	case "grid_plot":
		if wantCorrect {
			return SubmitRequest{InstanceID: q.InstanceID, PlotPoints: append([][2]int(nil), meta.Grid.ExpectedPoints...)}
		}
		candidates := [][][2]int{
			{{0, 0}},
			{{0, 1}},
			{{meta.Grid.Cols, meta.Grid.Rows}},
			{{0, 0}, {1, 0}},
		}
		for _, pts := range candidates {
			if !CheckGridPlot(pts, meta.Grid) {
				return SubmitRequest{InstanceID: q.InstanceID, PlotPoints: pts}
			}
		}
		e.t.Fatalf("could not construct wrong plot_points for %s", q.QuestionKey)
		return SubmitRequest{}
	default:
		// choice, true_false, listen_choice
		correctIdx := 0
		wrongIdx := 0
		for i, opt := range q.Options {
			if opt == ans {
				correctIdx = i
			} else {
				wrongIdx = i
			}
		}
		if wantCorrect {
			return SubmitRequest{InstanceID: q.InstanceID, ChosenIndex: &correctIdx}
		}
		return SubmitRequest{InstanceID: q.InstanceID, ChosenIndex: &wrongIdx}
	}
}

func TestAllMathTemplatesAndNumericNormalization(t *testing.T) {
	dataDir := filepath.Join("..", "..", "..", "data")
	catStore, err := catalog.Load(dataDir)
	if err != nil {
		t.Fatalf("load catalog: %v", err)
	}
	templateCount := 0
	figureSyncIDs := map[string]bool{
		"g5_math_t03": true, "g5_math_t04": true, "g5_math_t05": true,
		"g5_math_t09": true, "g5_math_t10": true, "g5_math_t11": true,
		"g5_math_mb03": true, "g6_math_mb01": true,
	}
	seenFigureSync := map[string]bool{}
	var qSym01, qF11 *catalog.QuizQuestion
	for i := range catStore.Snapshot().QuizBank.Questions {
		q := catStore.Snapshot().QuizBank.Questions[i]
		if q.ID == "g5_math_sym01" {
			qq := q
			qSym01 = &qq
		}
		if q.ID == "g5_math_f11" {
			qq := q
			qF11 = &qq
		}
		if q.Template == nil {
			continue
		}
		templateCount++
		for iter := 0; iter < 15; iter++ {
			rendered, err := RenderQuestion(q)
			if err != nil {
				t.Fatalf("RenderQuestion(%s) failed: %v", q.ID, err)
			}
			if strings.Contains(rendered.Prompt, "{") || strings.Contains(rendered.Explanation, "{") {
				t.Fatalf("unreplaced placeholder in %s: prompt=%q exp=%q", q.ID, rendered.Prompt, rendered.Explanation)
			}
			if q.Type == "multi_blank" {
				if len(rendered.Blanks) < 2 {
					t.Fatalf("expected >= 2 rendered blanks for %s, got %d", q.ID, len(rendered.Blanks))
				}
				for bi, b := range rendered.Blanks {
					if !CheckNumericMatchWithUnit(b.Answer, b.Answer, b.Unit, b.Tolerance) {
						t.Fatalf("invalid numeric blank[%d] for %s: %+v", bi, q.ID, b)
					}
				}
			} else {
				if !CheckNumericMatchWithUnit(rendered.ExpectedAnswer, rendered.ExpectedAnswer, q.Unit, 0.001) {
					t.Fatalf("invalid numeric expected answer for %s: %q", q.ID, rendered.ExpectedAnswer)
				}
			}
			if figureSyncIDs[q.ID] {
				if rendered.Figure == nil {
					t.Fatalf("expected dynamic figure for %s, got nil", q.ID)
				}
				f := rendered.Figure
				switch q.Template.Kind {
				case "parallelogram_area":
					if !strings.Contains(rendered.Prompt, fmt.Sprintf("%g", f.Base)) || !strings.Contains(rendered.Prompt, fmt.Sprintf("%g", f.Height)) {
						t.Fatalf("%s figure/prompt desync: prompt=%q fig=%+v", q.ID, rendered.Prompt, f)
					}
					if f.Unit != "m" {
						t.Fatalf("%s expected unit=m, got %q", q.ID, f.Unit)
					}
				case "triangle_area":
					if !strings.Contains(rendered.Prompt, fmt.Sprintf("%g", f.Base)) || !strings.Contains(rendered.Prompt, fmt.Sprintf("%g", f.Height)) {
						t.Fatalf("%s figure/prompt desync: prompt=%q fig=%+v", q.ID, rendered.Prompt, f)
					}
					if f.Unit != "dm" {
						t.Fatalf("%s expected unit=dm, got %q", q.ID, f.Unit)
					}
				case "trapezoid_area":
					if !strings.Contains(rendered.Prompt, fmt.Sprintf("%g", f.Top)) || !strings.Contains(rendered.Prompt, fmt.Sprintf("%g", f.Bottom)) || !strings.Contains(rendered.Prompt, fmt.Sprintf("%g", f.Height)) {
						t.Fatalf("%s figure/prompt desync: prompt=%q fig=%+v", q.ID, rendered.Prompt, f)
					}
					if f.Unit != "m" {
						t.Fatalf("%s expected unit=m, got %q", q.ID, f.Unit)
					}
				case "composite_L_area":
					if !strings.Contains(rendered.Prompt, fmt.Sprintf("%g", f.W1)) || !strings.Contains(rendered.Prompt, fmt.Sprintf("%g", f.H1)) || !strings.Contains(rendered.Prompt, fmt.Sprintf("%g", f.W2)) || !strings.Contains(rendered.Prompt, fmt.Sprintf("%g", f.H2)) {
						t.Fatalf("%s figure/prompt desync: prompt=%q fig=%+v", q.ID, rendered.Prompt, f)
					}
				case "shaded_rect_triangle":
					if !strings.Contains(rendered.Prompt, fmt.Sprintf("%g", f.Width)) || !strings.Contains(rendered.Prompt, fmt.Sprintf("%g", f.Height)) || !strings.Contains(rendered.Prompt, fmt.Sprintf("%g", f.CutBase)) || !strings.Contains(rendered.Prompt, fmt.Sprintf("%g", f.CutHeight)) {
						t.Fatalf("%s figure/prompt desync: prompt=%q fig=%+v", q.ID, rendered.Prompt, f)
					}
				case "parallelogram_find_height":
					if !strings.Contains(rendered.Prompt, fmt.Sprintf("%g", f.Base)) || f.Height != 0 || f.Unit != "dm" {
						t.Fatalf("%s figure/prompt desync: prompt=%q fig=%+v", q.ID, rendered.Prompt, f)
					}
				case "rect_area_perimeter":
					if !strings.Contains(rendered.Prompt, fmt.Sprintf("%g", f.Width)) || !strings.Contains(rendered.Prompt, fmt.Sprintf("%g", f.Height)) {
						t.Fatalf("%s figure/prompt desync: prompt=%q fig=%+v", q.ID, rendered.Prompt, f)
					}
				}
				seenFigureSync[q.ID] = true
			}
		}
	}
	if templateCount < 10 {
		t.Fatalf("expected at least 10 math templates across g4/g5/g6, got %d", templateCount)
	}
	if len(seenFigureSync) != len(figureSyncIDs) {
		t.Fatalf("expected all figure-synced template questions %v, got %v", figureSyncIDs, seenFigureSync)
	}

	// 验证真实题库 g5_math_sym01 与 g5_math_f11 判分规则
	if qSym01 == nil {
		t.Fatal("missing g5_math_sym01 in real quiz_bank.json")
	}
	ignoreP := true
	if qSym01.IgnorePunctuation != nil {
		ignoreP = *qSym01.IgnorePunctuation
	}
	for _, okAns := range []string{"＜", "<"} {
		if !CheckTextMatchWithMode(okAns, qSym01.Answer, qSym01.Accept, false, ignoreP, qSym01.InputMode) {
			t.Fatalf("g5_math_sym01 should accept %q", okAns)
		}
	}
	if CheckTextMatchWithMode(">", qSym01.Answer, qSym01.Accept, false, ignoreP, qSym01.InputMode) {
		t.Fatal("g5_math_sym01 must reject '>'")
	}
	if qF11 == nil {
		t.Fatal("missing g5_math_f11 in real quiz_bank.json")
	}
	for _, okNum := range []string{"2 1/4", "9/4", "2.25"} {
		if !CheckNumericMatchWithUnit(okNum, qF11.Answer, qF11.Unit, qF11.Tolerance) {
			t.Fatalf("g5_math_f11 should accept %q", okNum)
		}
	}
	if CheckNumericMatchWithUnit("2.5", qF11.Answer, qF11.Unit, qF11.Tolerance) {
		t.Fatal("g5_math_f11 must reject 2.5")
	}

	// 验证全角数字、末尾零、分数等价判分
	if !CheckNumericMatch("12.50", "12.5", 0.001) {
		t.Fatal("expected 12.50 == 12.5")
	}
	if !CheckNumericMatch("  １２。５ ", "12.5", 0.001) {
		t.Fatal("expected full-width １２。５ == 12.5")
	}
	if !CheckNumericMatch("3/4", "0.75", 0.001) {
		t.Fatal("expected 3/4 == 0.75")
	}
	if CheckNumericMatch("abc", "12", 0.001) {
		t.Fatal("expected non-numeric to fail")
	}
}

func TestL1L2L3L6ChestAndDoubleConsume(t *testing.T) {
	env := setupQuizTest(t, "kid_chest")

	// L3: 秒点 (500ms < minThinkMs) 即使蒙对也判 too_fast，不计连对、不计首答宝箱、0 合金
	recFastNext := env.doReq(http.MethodPost, "/api/quiz/next", NextRequest{Subject: "all"})
	if recFastNext.Code != http.StatusOK {
		t.Fatalf("next failed: %d %s", recFastNext.Code, recFastNext.Body.String())
	}
	var qFast QuestionPayload
	_ = json.Unmarshal(recFastNext.Body.Bytes(), &qFast)
	*env.now = env.now.Add(500 * time.Millisecond)

	recFastSub := env.doReq(http.MethodPost, "/api/quiz/submit", env.buildSubmit(qFast, true))
	if recFastSub.Code != http.StatusOK {
		t.Fatalf("submit failed: %d %s", recFastSub.Code, recFastSub.Body.String())
	}
	var rFast SubmitResponse
	_ = json.Unmarshal(recFastSub.Body.Bytes(), &rFast)
	if rFast.Verdict != "too_fast" || !rFast.IsAnswerCorrect || rFast.Session.Streak != 0 || rFast.Session.RoundFirstTryCorrect != 0 || rFast.Reward.Alloys != 0 {
		t.Fatalf("L3 too_fast failed: %+v", rFast)
	}

	// L1: 重复提交同一个 instance_id 必须返回 409 QUIZ_INSTANCE_CONSUMED
	recDup := env.doReq(http.MethodPost, "/api/quiz/submit", env.buildSubmit(qFast, true))
	if recDup.Code != http.StatusConflict {
		t.Fatalf("expected 409 on duplicate submit, got %d: %s", recDup.Code, recDup.Body.String())
	}

	// 完成本轮剩余 4 题（全部认真答对）-> 本轮 4/5 应掉落白银宝箱 (silver)
	var silverChest *ChestSummary
	for i := 0; i < 4; i++ {
		recN := env.doReq(http.MethodPost, "/api/quiz/next", NextRequest{Subject: "all"})
		var q QuestionPayload
		_ = json.Unmarshal(recN.Body.Bytes(), &q)
		*env.now = env.now.Add(10 * time.Second)
		recS := env.doReq(http.MethodPost, "/api/quiz/submit", env.buildSubmit(q, true))
		var sr SubmitResponse
		_ = json.Unmarshal(recS.Body.Bytes(), &sr)
		if sr.Verdict != "correct" {
			t.Fatalf("expected correct on Q%d, got %+v", i+2, sr)
		}
		if i == 3 {
			silverChest = sr.ChestReward
		}
	}
	if silverChest == nil || silverChest.Tier != "silver" || silverChest.FirstTryCorrect != 4 {
		t.Fatalf("expected silver chest for 4/5, got %+v", silverChest)
	}

	// 下一轮 5 题全对 -> 黄金宝箱 (gold, tickets=1)
	var goldChest *ChestSummary
	for i := 0; i < 5; i++ {
		recN := env.doReq(http.MethodPost, "/api/quiz/next", NextRequest{Subject: "all"})
		var q QuestionPayload
		_ = json.Unmarshal(recN.Body.Bytes(), &q)
		*env.now = env.now.Add(10 * time.Second)
		recS := env.doReq(http.MethodPost, "/api/quiz/submit", env.buildSubmit(q, true))
		var sr SubmitResponse
		_ = json.Unmarshal(recS.Body.Bytes(), &sr)
		if i == 4 {
			goldChest = sr.ChestReward
		}
	}
	if goldChest == nil || goldChest.Tier != "gold" || goldChest.Tickets != 1 {
		t.Fatalf("expected gold chest with 1 ticket for 5/5, got %+v", goldChest)
	}

	// GET /api/quiz/chests + POST /api/quiz/chests/{id}/open + 二次开箱 409
	recList := env.doReq(http.MethodGet, "/api/quiz/chests", nil)
	if recList.Code != http.StatusOK {
		t.Fatalf("list chests failed: %d", recList.Code)
	}
	var listResp struct {
		Chests []ChestSummary `json:"chests"`
	}
	_ = json.Unmarshal(recList.Body.Bytes(), &listResp)
	if len(listResp.Chests) != 2 {
		t.Fatalf("expected 2 unopened chests, got %d", len(listResp.Chests))
	}

	openPath := fmt.Sprintf("/api/quiz/chests/%d/open", goldChest.ID)
	recOpen := env.doReq(http.MethodPost, openPath, nil)
	if recOpen.Code != http.StatusOK {
		t.Fatalf("open chest failed: %d %s", recOpen.Code, recOpen.Body.String())
	}
	var openRes OpenChestResult
	_ = json.Unmarshal(recOpen.Body.Bytes(), &openRes)
	if !openRes.Chest.Opened || openRes.Wallet.Tickets != 4 { // 初始 3 + 黄金箱 1 = 4
		t.Fatalf("expected wallet tickets=4 after opening gold chest, got %+v", openRes)
	}

	recOpenAgain := env.doReq(http.MethodPost, openPath, nil)
	if recOpenAgain.Code != http.StatusConflict {
		t.Fatalf("expected 409 on double chest open, got %d", recOpenAgain.Code)
	}
}

func TestL4CooldownDowngradeAndRetryL2(t *testing.T) {
	env := setupQuizTest(t, "kid_cooldown")

	// 连续答错 3 题 -> 触发 L4 10s 冷静期 + 难度降为 easy + 3 题进入回炉队列
	var lastResp SubmitResponse
	for i := 0; i < 3; i++ {
		recN := env.doReq(http.MethodPost, "/api/quiz/next", NextRequest{Subject: "math"})
		if recN.Code != http.StatusOK {
			t.Fatalf("next %d failed: %d %s", i, recN.Code, recN.Body.String())
		}
		var q QuestionPayload
		_ = json.Unmarshal(recN.Body.Bytes(), &q)
		*env.now = env.now.Add(10 * time.Second)
		recS := env.doReq(http.MethodPost, "/api/quiz/submit", env.buildSubmit(q, false))
		_ = json.Unmarshal(recS.Body.Bytes(), &lastResp)
	}

	if lastResp.CooldownCard == nil || lastResp.CooldownCard.LockMs != 10000 || lastResp.CooldownCard.DowngradedTo != "easy" {
		t.Fatalf("expected L4 cooldown card & downgrade to easy, got %+v", lastResp.CooldownCard)
	}

	// 冷静期内 (5s后) 请求 /api/quiz/next 必须返回 429
	*env.now = env.now.Add(5 * time.Second)
	rec429 := env.doReq(http.MethodPost, "/api/quiz/next", NextRequest{Subject: "math"})
	if rec429.Code != http.StatusTooManyRequests {
		t.Fatalf("expected 429 during cooldown, got %d: %s", rec429.Code, rec429.Body.String())
	}

	// 冷静期结束后继续做题，验证错题在 3~5 题内回炉且 attempt_no=2 订正对获 50% 奖励
	*env.now = env.now.Add(6 * time.Second)
	seenRetry := false
	for i := 0; i < 8; i++ {
		recN := env.doReq(http.MethodPost, "/api/quiz/next", NextRequest{Subject: "math"})
		var q QuestionPayload
		_ = json.Unmarshal(recN.Body.Bytes(), &q)
		*env.now = env.now.Add(10 * time.Second)
		recS := env.doReq(http.MethodPost, "/api/quiz/submit", env.buildSubmit(q, true))
		var sr SubmitResponse
		_ = json.Unmarshal(recS.Body.Bytes(), &sr)
		if q.IsRetry && q.AttemptNo == 2 {
			seenRetry = true
			if sr.AttemptRewardRatio != 0.5 {
				t.Fatalf("expected 50%% reward ratio on 2nd attempt retry, got %.2f", sr.AttemptRewardRatio)
			}
			break
		}
	}
	if !seenRetry {
		t.Fatal("expected queued wrong question to resurface within 3~5 questions with attempt_no=2")
	}
}

func TestL5FocusModeSameSlotAndRecovery(t *testing.T) {
	// L5 sameSlotStreak 仅对 single-choice (choice) 生效，使用独立 choice 题池确定性验证触发与恢复
	qs := make([]catalog.QuizQuestion, 0, 8)
	for i := 0; i < 6; i++ {
		q := v7Q(fmt.Sprintf("l5_en_%d", i), "english", "choice")
		q.Options = []string{"Alpha", "Beta", "Gamma", "Delta"}
		q.Answer = "Beta"
		qs = append(qs, q)
	}
	for i := 0; i < 2; i++ {
		q := v7Q(fmt.Sprintf("l5_ma_%d", i), "math", "fill_number")
		q.Answer = fmt.Sprintf("%d", 10+i)
		qs = append(qs, q)
	}
	env := setupV7FixtureEnv(t, qs)

	// 连续 5 次在英语选择题选槽位 0 -> 触发 L5 专注充能模式
	var lastResp SubmitResponse
	slotZero := 0
	for i := 0; i < 5; i++ {
		// 若连错 3 次触发冷静期，则顺延 11 秒继续测 L5
		if lastResp.CooldownCard != nil {
			*env.now = env.now.Add(11 * time.Second)
		}
		recN := env.doReq(http.MethodPost, "/api/quiz/next", NextRequest{Subject: "english"})
		var q QuestionPayload
		_ = json.Unmarshal(recN.Body.Bytes(), &q)
		*env.now = env.now.Add(10 * time.Second)
		recS := env.doReq(http.MethodPost, "/api/quiz/submit", SubmitRequest{
			InstanceID:  q.InstanceID,
			ChosenIndex: &slotZero,
		})
		_ = json.Unmarshal(recS.Body.Bytes(), &lastResp)
	}
	if !lastResp.Session.FocusMode {
		t.Fatalf("expected focus_mode=true after 5 consecutive same-slot clicks, got %+v", lastResp.Session)
	}
	if lastResp.CooldownCard != nil {
		*env.now = env.now.Add(11 * time.Second)
	}

	// 专注模式第 1 题认真答对：仍不发奖 (0)，recovery=1/2
	recN1 := env.doReq(http.MethodPost, "/api/quiz/next", NextRequest{Subject: "math"})
	var q1 QuestionPayload
	_ = json.Unmarshal(recN1.Body.Bytes(), &q1)
	*env.now = env.now.Add(10 * time.Second)
	recS1 := env.doReq(http.MethodPost, "/api/quiz/submit", env.buildSubmit(q1, true))
	var sr1 SubmitResponse
	_ = json.Unmarshal(recS1.Body.Bytes(), &sr1)
	if !sr1.Session.FocusMode || sr1.Session.FocusRecoveryStreak != 1 || sr1.Reward.Credits != 0 {
		t.Fatalf("expected focus mode active with 0 reward on 1st recovery answer, got %+v", sr1)
	}

	// 专注模式第 2 题认真答对：自动解除 focus_mode 并立即恢复奖励！
	recN2 := env.doReq(http.MethodPost, "/api/quiz/next", NextRequest{Subject: "math"})
	var q2 QuestionPayload
	_ = json.Unmarshal(recN2.Body.Bytes(), &q2)
	*env.now = env.now.Add(10 * time.Second)
	recS2 := env.doReq(http.MethodPost, "/api/quiz/submit", env.buildSubmit(q2, true))
	var sr2 SubmitResponse
	_ = json.Unmarshal(recS2.Body.Bytes(), &sr2)
	if sr2.Session.FocusMode || sr2.Reward.Credits <= 0 {
		t.Fatalf("expected focus mode cleared & reward restored on 2nd recovery answer, got %+v", sr2)
	}
}

func TestL7EyeCareCapAndAcademicYearAutoGradeSwitch(t *testing.T) {
	env := setupQuizTest(t, "kid_eyecare")

	// 直接将今日已答题数推进到 30 题，验证第 31 题 0.5x 且满 5 题宝箱停产整券
	dayKey := shanghaiDayKey(*env.now, "Asia/Shanghai")
	// 先初始化当日记录
	recSt := env.doReq(http.MethodGet, "/api/quiz/state", nil)
	if recSt.Code != http.StatusOK {
		t.Fatalf("state failed: %d", recSt.Code)
	}
	if _, err := env.quizSvc.sqlDB.Exec(`
		UPDATE user_daily_quiz SET answered_count = 30, current_set_progress = 4, current_set_first_try_correct = 4
		WHERE user_id = ? AND day_key = ?
	`, env.user.ID, dayKey); err != nil {
		t.Fatal(err)
	}

	recN := env.doReq(http.MethodPost, "/api/quiz/next", NextRequest{Subject: "all"})
	var q QuestionPayload
	_ = json.Unmarshal(recN.Body.Bytes(), &q)
	if q.Grade != "g5" {
		t.Fatalf("expected g5 question on 2026-12-21, got %s", q.Grade)
	}
	*env.now = env.now.Add(10 * time.Second)
	recS := env.doReq(http.MethodPost, "/api/quiz/submit", env.buildSubmit(q, true))
	var sr SubmitResponse
	_ = json.Unmarshal(recS.Body.Bytes(), &sr)
	if sr.ChestReward == nil || sr.ChestReward.Tier != "gold" || sr.ChestReward.Tickets != 0 {
		t.Fatalf("expected gold chest at 31st question to stop whole ticket drop (tickets=0), got %+v", sr.ChestReward)
	}

	// 推进时钟至 2027-09-01 00:00:00 -> 自动升为 g6，发出的题目自动切换为 g6！
	loc, _ := time.LoadLocation("Asia/Shanghai")
	*env.now = time.Date(2027, 9, 1, 0, 0, 0, 0, loc)
	// 重新登录拿有效未过期令牌
	loginRes, err := env.authSvc.Login(env.ctx, auth.LoginRequest{Username: "kid_eyecare", Password: "password123"}, "test")
	if err != nil {
		t.Fatalf("re-login after promotion: %v", err)
	}
	env.token = loginRes.Token

	recG6 := env.doReq(http.MethodPost, "/api/quiz/next", NextRequest{Subject: "all"})
	if recG6.Code != http.StatusOK {
		t.Fatalf("next g6 failed: %d %s", recG6.Code, recG6.Body.String())
	}
	var q6 QuestionPayload
	_ = json.Unmarshal(recG6.Body.Bytes(), &q6)
	if q6.Grade != "g6" || q6.Session.EffectiveGrade != "g6" {
		t.Fatalf("expected auto-promoted g6 question on 2027-09-01, got grade=%s eff=%s", q6.Grade, q6.Session.EffectiveGrade)
	}

	// 管理员题库热重载权限校验：普通学生 403，保留名拒绝注册，仅 OWLAND_ADMIN_USERS 白名单账号 200
	recForbid := env.doReq(http.MethodPost, "/api/admin/quiz/reload", nil)
	if recForbid.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for non-admin reload, got %d", recForbid.Code)
	}
	for _, reserved := range []string{"admin", "admin_spoof"} {
		if _, err := env.authSvc.Register(env.ctx, auth.RegisterRequest{
			Username: reserved,
			Password: "password123",
			Grade:    "g5",
			Region:   "shenzhen",
		}, "test-agent"); err == nil {
			t.Fatalf("expected reserved username %q to be rejected", reserved)
		}
	}

	adminEnv := setupQuizTest(t, "quiz_manager")
	adminEnv.quizSvc.AdminUsernames["quiz_manager"] = true
	recAdmin := adminEnv.doReq(http.MethodPost, "/api/admin/quiz/reload", nil)
	if recAdmin.Code != http.StatusOK {
		t.Fatalf("expected 200 for allowlisted admin reload, got %d: %s", recAdmin.Code, recAdmin.Body.String())
	}
}

func TestL2ThirdAttemptLockAndConsolationChest(t *testing.T) {
	env := setupQuizTest(t, "kid_third_try")

	// 完成 5 道新题首答仅对 2 题（前 2 对、后 3 错）-> 应掉落 consolation 安慰包且 0 券 0 晶核
	var consolation *ChestSummary
	for i := 0; i < 5; i++ {
		recN := env.doReq(http.MethodPost, "/api/quiz/next", NextRequest{Subject: "chinese"})
		var q QuestionPayload
		_ = json.Unmarshal(recN.Body.Bytes(), &q)
		*env.now = env.now.Add(10 * time.Second)
		recS := env.doReq(http.MethodPost, "/api/quiz/submit", env.buildSubmit(q, i < 2))
		var sr SubmitResponse
		_ = json.Unmarshal(recS.Body.Bytes(), &sr)
		if i == 4 {
			consolation = sr.ChestReward
		}
	}
	if consolation == nil || consolation.Tier != "consolation" || consolation.Tickets != 0 || consolation.Crystals != 0 || consolation.Alloys <= 0 {
		t.Fatalf("expected consolation chest with 0 tickets/0 crystals/>0 alloys, got %+v", consolation)
	}

	// 直接模拟一道第 3 次深度订正题 (attempt_count=3)，验证答对给 0% 奖励 + 5000~8000ms 解析阅读锁
	*env.now = env.now.Add(15 * time.Second)
	recN := env.doReq(http.MethodPost, "/api/quiz/next", NextRequest{Subject: "math"})
	var q3 QuestionPayload
	_ = json.Unmarshal(recN.Body.Bytes(), &q3)
	if _, err := env.quizSvc.sqlDB.Exec(`UPDATE quiz_attempts SET attempt_count = 3 WHERE id = ?`, q3.InstanceID); err != nil {
		t.Fatal(err)
	}
	*env.now = env.now.Add(10 * time.Second)
	recS3 := env.doReq(http.MethodPost, "/api/quiz/submit", env.buildSubmit(q3, true))
	var sr3 SubmitResponse
	_ = json.Unmarshal(recS3.Body.Bytes(), &sr3)
	if sr3.AttemptNo != 3 || sr3.AttemptRewardRatio != 0 || sr3.Reward.Credits != 0 || sr3.ExplanationLockMs < 5000 || sr3.ExplanationLockMs > 8000 {
		t.Fatalf("expected L2 3rd attempt 0%% reward + 5000..8000ms explanation lock, got %+v", sr3)
	}
}

// ============================================================================
// v7.0 多题型系统全面测试（使用临时目录隔离 fixture，不受 data/quiz_bank.json 编辑状态影响）
// ============================================================================

func setupV7FixtureEnv(t *testing.T, questions []catalog.QuizQuestion) *quizTestEnv {
	t.Helper()
	ctx := context.Background()
	srcData := filepath.Join("..", "..", "..", "data")
	tmpData := t.TempDir()
	for _, name := range []string{"mechas.json", "skills.json", "gacha_pools.json", "progression.json"} {
		raw, err := os.ReadFile(filepath.Join(srcData, name))
		if err != nil {
			t.Fatalf("read %s: %v", name, err)
		}
		if err := os.WriteFile(filepath.Join(tmpData, name), raw, 0o644); err != nil {
			t.Fatalf("write %s: %v", name, err)
		}
	}
	qb := catalog.QuizBankFile{
		SchemaVersion: "7.0.0",
		DefaultRegion: "shenzhen",
		DefaultGrade:  "g5",
		AcademicYear:  catalog.AcademicYearConfig{Timezone: "Asia/Shanghai", RolloverMonth: 9, RolloverDay: 1},
		Grades: []catalog.GradeDef{
			{ID: "g5", Label: "五年级", Order: 5, Region: "shenzhen", DefaultDailyFullLimit: 30, Enabled: true},
		},
		Subjects: []catalog.SubjectDef{
			{ID: "math", Label: "数学", ColorHex: "#38BDF8", Enabled: true},
			{ID: "english", Label: "英语", ColorHex: "#A855F7", Enabled: true},
			{ID: "chinese", Label: "语文", ColorHex: "#F59E0B", Enabled: true},
		},
		Questions: questions,
	}
	qbBytes, err := json.MarshalIndent(qb, "", "  ")
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(tmpData, "quiz_bank.json"), qbBytes, 0o644); err != nil {
		t.Fatal(err)
	}

	catStore, err := catalog.Load(tmpData)
	if err != nil {
		t.Fatalf("catalog.Load fixture: %v", err)
	}
	sqlDB, err := db.Open(ctx, filepath.Join(t.TempDir(), "v7.db"))
	if err != nil {
		t.Fatalf("db.Open: %v", err)
	}
	t.Cleanup(func() { _ = sqlDB.Close() })
	if err := db.Migrate(ctx, sqlDB); err != nil {
		t.Fatalf("db.Migrate: %v", err)
	}

	loc, _ := time.LoadLocation("Asia/Shanghai")
	curNow := time.Date(2026, 12, 21, 10, 0, 0, 0, loc)
	authSvc := auth.NewService(sqlDB, catStore, 7*24*time.Hour, 4)
	authSvc.Now = func() time.Time { return curNow }
	authHandler := auth.NewHandler(authSvc, "owland_session", false, 7*24*time.Hour)
	quizSvc := NewService(sqlDB, catStore)
	quizSvc.Now = func() time.Time { return curNow }
	quizHandler := NewHandler(quizSvc)

	mux := http.NewServeMux()
	authHandler.RegisterRoutes(mux)
	quizHandler.RegisterRoutes(mux, authHandler.RequireAuth)

	reg, err := authSvc.Register(ctx, auth.RegisterRequest{
		Username: "v7_student",
		Password: "password123",
		Grade:    "g5",
		Region:   "shenzhen",
	}, "test-agent")
	if err != nil {
		t.Fatalf("register: %v", err)
	}
	u := reg.User
	return &quizTestEnv{
		t:        t,
		ctx:      ctx,
		catStore: catStore,
		authSvc:  authSvc,
		quizSvc:  quizSvc,
		mux:      mux,
		now:      &curNow,
		token:    reg.Token,
		user:     &u,
	}
}

func v7Q(id, subject, qtype string) catalog.QuizQuestion {
	return catalog.QuizQuestion{
		ID:          id,
		Region:      "shenzhen",
		Grade:       "g5",
		Subject:     subject,
		Difficulty:  "medium",
		Type:        qtype,
		MinThinkSec: 2.0,
		Prompt:      "V7题干 " + id,
		Explanation: "V7解析 " + id,
		Enabled:     true,
	}
}

func TestV7NumericTextAndGeometryHelpers(t *testing.T) {
	// 带分数、全角、unicode 负号与除号
	numCases := []struct {
		in   string
		want string
		ok   bool
	}{
		{"1 1/2", "1.5", true},
		{"-2 3/4", "-2.75", true},
		{"−1 1/2", "-1.5", true},
		{"−5", "-5", true},
		{"３÷４", "0.75", true},
		{"  １ １／２ ", "1.5", true},
		{"50%", "0.5", true},
		{"25%", "25%", true},
		{"0.25", "25%", true},  // unit 为空时 25% = 0.25
		{"25", "25%", false},   // unit 为空时 25 != 0.25
		{"25%", "25", false},   // unit 为空时 25% = 0.25 != 25
		{"1e2", "100", false},  // 拒绝科学计数法
		{"0x1p2", "4", false},  // 拒绝十六进制浮点
		{"1 1.5/2.5", "1.6", false}, // 拒绝带分数内含小数
		{"3×4", "12", false},   // 禁止通过乘号表达式绕过计算
		{"1/0", "0", false},
		{"1 -1/2", "0.5", false},
	}
	for _, tc := range numCases {
		got := CheckNumericMatch(tc.in, tc.want, 0.001)
		if got != tc.ok {
			t.Fatalf("CheckNumericMatch(%q, %q) = %v, want %v", tc.in, tc.want, got, tc.ok)
		}
	}
	// unit="%" 时，"25%" 与 "25" 等价，不误折算为 0.25
	if !CheckNumericMatchWithUnit("25%", "25", "%", 0.001) {
		t.Fatal("expected 25%% == 25 when unit is %%")
	}
	if !CheckNumericMatchWithUnit("25", "25%", "%", 0.001) {
		t.Fatal("expected 25 == 25%% when unit is %%")
	}
	if CheckNumericMatchWithUnit("25%", "0.25", "%", 0.001) {
		t.Fatal("expected 25%% != 0.25 when unit is %%")
	}
	// CheckSimplifiedFraction 最简分数严格校验
	simpCases := []struct {
		sub  string
		exp  string
		want bool
	}{
		{"1/3", "1/3", true},
		{"2/6", "1/3", false},
		{"0.333", "1/3", false},
		{"3/8", "3/8", true},
		{"6/16", "3/8", false},
		{"0.375", "3/8", false},
		{"2 1/4", "2 1/4", true},
		{"9/4", "2 1/4", true},
		{"2 2/8", "2 1/4", false},
		{"2.25", "2 1/4", false},
		{"−1 1/2", "-3/2", true},
		{"−2 2/4", "-5/2", false},
		{"1 3/2", "5/2", false},
	}
	for _, tc := range simpCases {
		if got := CheckSimplifiedFraction(tc.sub, tc.exp); got != tc.want {
			t.Fatalf("CheckSimplifiedFraction(%q, %q) = %v, want %v", tc.sub, tc.exp, got, tc.want)
		}
	}
	// inputMode="math" 符号归一：<= -> ≤, >= -> ≥, != -> ≠, ~= -> ≈, : -> ∶
	if !CheckTextMatchWithMode("x <= 5", "x ≤ 5", nil, false, true, "math") {
		t.Fatal("expected <= to match ≤ in math mode")
	}
	if !CheckTextMatchWithMode("a >= b", "a ≥ b", nil, false, true, "math") {
		t.Fatal("expected >= to match ≥ in math mode")
	}
	if !CheckTextMatchWithMode("a != b", "a ≠ b", nil, false, true, "math") {
		t.Fatal("expected != to match ≠ in math mode")
	}
	if !CheckTextMatchWithMode("3.14 ~= π", "3.14 ≈ π", nil, false, true, "math") {
		t.Fatal("expected ~= to match ≈ in math mode")
	}
	if !CheckTextMatchWithMode("3/5", "3/5", nil, false, true, "math") {
		t.Fatal("expected fraction slash preserved in math mode")
	}
	if CheckTextMatchWithMode("3/5", "35", nil, false, true, "math") {
		t.Fatal("expected fraction slash not stripped in math mode")
	}
	if !CheckTextMatchWithMode("3∶4", "3:4", nil, false, true, "math") {
		t.Fatal("expected ratio symbol ∶ to match : in math mode")
	}
	if !CheckTextMatchWithMode("25 cm²", "25 cm²", nil, false, true, "math") {
		t.Fatal("expected superscript cm² preserved in math mode")
	}

	// fill_text 规范化：全角、智能引号、中英文标点与大小写
	if !CheckTextMatch("  Ｄｏｎ’ｔ  worry！ ", "Don't worry", nil, false, true) {
		t.Fatal("expected normalized fill_text match with smart quote & punctuation ignored")
	}
	if CheckTextMatch("don't worry", "Don't worry", nil, true, true) {
		t.Fatal("expected case-sensitive mismatch")
	}
	if CheckTextMatch("Hello world", "Hello, world!", nil, false, false) {
		t.Fatal("expected punctuation-sensitive mismatch")
	}
	if !CheckTextMatch("厘米", "cm", []string{"厘米"}, false, true) {
		t.Fatal("expected accept alias match")
	}

	// order_tokens 重复 token 严格顺序校验
	if !CheckOrderTokens([]string{"It", "is", "what", "it", "is", "."}, []string{"It", "is", "what", "it", "is", "."}) {
		t.Fatal("expected exact duplicate-token sequence to pass")
	}
	if CheckOrderTokens([]string{"It", "is", "what", "is", "it", "."}, []string{"It", "is", "what", "it", "is", "."}) {
		t.Fatal("expected swapped duplicate-token sequence to fail")
	}
	if disp := FormatOrderTokensDisplay([]string{"I", "like", "football", "."}, "sentence"); disp != "I like football." {
		t.Fatalf("unexpected sentence display: %q", disp)
	}
	if disp := FormatOrderTokensDisplay([]string{"a", "p", "p", "l", "e"}, "spell_chars"); disp != "apple" {
		t.Fatalf("unexpected spell_chars display: %q", disp)
	}

	// grid_plot 所有面积模式校验
	if !CheckGridPlot([][2]int{{1, 1}, {5, 1}, {7, 4}}, &catalog.GridSpec{Mode: "triangle_area", TargetArea: 6}) {
		t.Fatal("expected obtuse triangle area=6 to pass")
	}
	if CheckGridPlot([][2]int{{0, 0}, {2, 2}, {4, 4}}, &catalog.GridSpec{Mode: "triangle_area", TargetArea: 6}) {
		t.Fatal("collinear triangle must fail")
	}
	if !CheckGridPlot([][2]int{{0, 0}, {3, 1}, {4, 4}, {1, 3}}, &catalog.GridSpec{Mode: "parallelogram_area", TargetArea: 8}) {
		t.Fatal("expected rotated parallelogram area=8 to pass")
	}
	if CheckGridPlot([][2]int{{0, 0}, {6, 0}, {4, 2}, {2, 2}}, &catalog.GridSpec{Mode: "parallelogram_area", TargetArea: 8}) {
		t.Fatal("trapezoid must fail parallelogram_area")
	}
	if !CheckGridPlot([][2]int{{0, 0}, {6, 0}, {4, 2}, {2, 2}}, &catalog.GridSpec{Mode: "trapezoid_area", TargetArea: 8}) {
		t.Fatal("expected trapezoid area=8 to pass")
	}
	if CheckGridPlot([][2]int{{0, 0}, {4, 0}, {5, 2}, {1, 2}}, &catalog.GridSpec{Mode: "trapezoid_area", TargetArea: 8}) {
		t.Fatal("parallelogram must fail trapezoid_area")
	}
}

func TestV7AllNewTemplatesAndFigures(t *testing.T) {
	templates := []catalog.QuizQuestion{
		{
			ID: "t_para", Region: "shenzhen", Grade: "g5", Subject: "math", Difficulty: "easy", Type: "fill_number",
			MinThinkSec: 2, Prompt: "p", Answer: "24", Unit: "平方米", Explanation: "e", Enabled: true,
			Template: &catalog.QuizTemplate{Kind: "parallelogram_area", PromptTemplate: "底{base}高{height}", ExplanationTemplate: "{ans}", Params: map[string]int{"baseMin": 4, "baseMax": 12, "heightMin": 3, "heightMax": 9}},
		},
		{
			ID: "t_tri", Region: "shenzhen", Grade: "g5", Subject: "math", Difficulty: "easy", Type: "fill_number",
			MinThinkSec: 2, Prompt: "p", Answer: "12", Unit: "平方厘米", Explanation: "e", Enabled: true,
			Template: &catalog.QuizTemplate{Kind: "triangle_area", PromptTemplate: "底{base}高{height}", ExplanationTemplate: "{ans}", Params: map[string]int{"baseHalfMin": 2, "baseHalfMax": 8, "heightMin": 3, "heightMax": 10}},
		},
		{
			ID: "t_trap", Region: "shenzhen", Grade: "g5", Subject: "math", Difficulty: "medium", Type: "fill_number",
			MinThinkSec: 2, Prompt: "p", Answer: "20", Explanation: "e", Enabled: true,
			Template: &catalog.QuizTemplate{Kind: "trapezoid_area", PromptTemplate: "上{a}下{b}高{h}", ExplanationTemplate: "{ans}", Params: map[string]int{"aMin": 3, "aMax": 8, "diffMin": 2, "diffMax": 6, "hHalfMin": 2, "hHalfMax": 5}},
		},
		{
			ID: "t_rect", Region: "shenzhen", Grade: "g5", Subject: "math", Difficulty: "easy", Type: "fill_number",
			MinThinkSec: 2, Prompt: "p", Answer: "20", Explanation: "e", Enabled: true,
			Template: &catalog.QuizTemplate{Kind: "rect_area", PromptTemplate: "长{length}宽{width}", ExplanationTemplate: "{ans}", Params: map[string]int{"lengthMin": 4, "lengthMax": 10, "widthMin": 2, "widthMax": 8}},
		},
		{
			ID: "t_comp", Region: "shenzhen", Grade: "g5", Subject: "math", Difficulty: "medium", Type: "fill_number",
			MinThinkSec: 2, Prompt: "p", Answer: "24", Explanation: "e", Enabled: true,
			Template: &catalog.QuizTemplate{Kind: "composite_L_area", PromptTemplate: "L形{w1}×{h1}+{w2}×{h2}", ExplanationTemplate: "{a1}+{a2}={ans}", Params: map[string]int{"w1Min": 2, "w1Max": 6, "h1Min": 2, "h1Max": 6, "w2Min": 2, "w2Max": 5, "h2Min": 2, "h2Max": 4}},
		},
		{
			ID: "t_shade", Region: "shenzhen", Grade: "g5", Subject: "math", Difficulty: "hard", Type: "fill_number",
			MinThinkSec: 2, Prompt: "p", Answer: "30", Explanation: "e", Enabled: true,
			Template: &catalog.QuizTemplate{Kind: "shaded_rect_triangle", PromptTemplate: "{w}×{h}减{cutBase}×{cutHeight}/2", ExplanationTemplate: "{rectArea}-{cutArea}={ans}", Params: map[string]int{"wMin": 6, "wMax": 12, "hMin": 6, "hMax": 10, "cutBaseHalfMin": 1, "cutBaseHalfMax": 4, "cutHeightMin": 2, "cutHeightMax": 6}},
		},
		{
			ID: "t_findh", Region: "shenzhen", Grade: "g5", Subject: "math", Difficulty: "medium", Type: "fill_number",
			MinThinkSec: 2, Prompt: "p", Answer: "5", Explanation: "e", Enabled: true,
			Template: &catalog.QuizTemplate{Kind: "parallelogram_find_height", PromptTemplate: "底{base}面积{area}", ExplanationTemplate: "高={ans}", Params: map[string]int{"baseMin": 4, "baseMax": 10, "heightMin": 3, "heightMax": 8}},
		},
		{
			ID: "t_gcd", Region: "shenzhen", Grade: "g5", Subject: "math", Difficulty: "medium", Type: "multi_blank",
			MinThinkSec: 2, Prompt: "p", Explanation: "e", Enabled: true,
			Blanks:   []catalog.QuizBlankDef{{Label: "最大公因数", Kind: "number", Answer: "6"}, {Label: "最小公倍数", Kind: "number", Answer: "36"}},
			Template: &catalog.QuizTemplate{Kind: "gcd_lcm_pair", PromptTemplate: "{a}和{b}", ExplanationTemplate: "{gcd}/{lcm}", Params: map[string]int{"gMin": 2, "gMax": 8}},
		},
		{
			ID: "t_div", Region: "shenzhen", Grade: "g5", Subject: "math", Difficulty: "easy", Type: "multi_blank",
			MinThinkSec: 2, Prompt: "p", Explanation: "e", Enabled: true,
			Blanks:   []catalog.QuizBlankDef{{Label: "商", Kind: "number", Answer: "4"}, {Label: "余数", Kind: "number", Answer: "2"}},
			Template: &catalog.QuizTemplate{Kind: "div_remainder", PromptTemplate: "{dividend}÷{divisor}", ExplanationTemplate: "{quotient}余{remainder}", Params: map[string]int{"divisorMin": 3, "divisorMax": 9, "quotientMin": 2, "quotientMax": 12}},
		},
		{
			ID: "t_rap", Region: "shenzhen", Grade: "g5", Subject: "math", Difficulty: "medium", Type: "multi_blank",
			MinThinkSec: 2, Prompt: "p", Explanation: "e", Enabled: true,
			Blanks:   []catalog.QuizBlankDef{{Label: "面积", Kind: "number", Answer: "20", Unit: "cm²"}, {Label: "周长", Kind: "number", Answer: "18", Unit: "cm"}},
			Template: &catalog.QuizTemplate{Kind: "rect_area_perimeter", PromptTemplate: "长{length}宽{width}", ExplanationTemplate: "{area}/{perimeter}", Params: map[string]int{"lengthMin": 4, "lengthMax": 12, "widthMin": 2, "widthMax": 8}},
		},
	}

	for _, q := range templates {
		for iter := 0; iter < 20; iter++ {
			r, err := RenderQuestion(q)
			if err != nil {
				t.Fatalf("RenderQuestion(%s) failed: %v", q.ID, err)
			}
			if strings.Contains(r.Prompt, "{") || strings.Contains(r.Explanation, "{") {
				t.Fatalf("unreplaced placeholder in %s: %q / %q", q.ID, r.Prompt, r.Explanation)
			}
			switch q.Template.Kind {
			case "parallelogram_area":
				if r.Figure == nil || r.Figure.Kind != "parallelogram" || r.Figure.Unit != "m" || r.Figure.ShowAltitude == nil || !*r.Figure.ShowAltitude {
					t.Fatalf("t_para unexpected figure: %+v", r.Figure)
				}
			case "triangle_area":
				if r.Figure == nil || r.Figure.Kind != "triangle" || r.Figure.Unit != "cm" {
					t.Fatalf("t_tri unexpected figure: %+v", r.Figure)
				}
			case "trapezoid_area":
				if r.Figure == nil || r.Figure.Kind != "trapezoid" || r.Figure.Unit != "cm" {
					t.Fatalf("t_trap unexpected figure: %+v", r.Figure)
				}
			case "rect_area":
				if r.Figure == nil || r.Figure.Kind != "rect" || r.Figure.Unit != "cm" {
					t.Fatalf("t_rect unexpected figure: %+v", r.Figure)
				}
			case "composite_L_area":
				if r.Figure == nil || r.Figure.Kind != "composite_L" {
					t.Fatalf("t_comp unexpected figure: %+v", r.Figure)
				}
				expect := r.Figure.W1*r.Figure.H1 + r.Figure.W2*r.Figure.H2
				if !CheckNumericMatch(r.ExpectedAnswer, fmt.Sprintf("%g", expect), 0.001) {
					t.Fatalf("t_comp area mismatch: fig=%+v ans=%s", r.Figure, r.ExpectedAnswer)
				}
			case "shaded_rect_triangle":
				if r.Figure == nil || r.Figure.Kind != "shaded_rect_triangle" {
					t.Fatalf("t_shade unexpected figure: %+v", r.Figure)
				}
				if r.Figure.CutBase > r.Figure.Width || r.Figure.CutHeight > r.Figure.Height {
					t.Fatalf("t_shade cut exceeds rect: %+v", r.Figure)
				}
				expect := r.Figure.Width*r.Figure.Height - r.Figure.CutBase*r.Figure.CutHeight/2
				if !CheckNumericMatch(r.ExpectedAnswer, fmt.Sprintf("%g", expect), 0.001) {
					t.Fatalf("t_shade area mismatch: fig=%+v ans=%s", r.Figure, r.ExpectedAnswer)
				}
			case "parallelogram_find_height":
				if r.Figure == nil || r.Figure.Kind != "parallelogram" || r.Figure.Height != 0 || r.Figure.Label != "高=?" {
					t.Fatalf("t_findh unexpected figure: %+v", r.Figure)
				}
			case "gcd_lcm_pair", "div_remainder":
				if len(r.Blanks) != 2 {
					t.Fatalf("%s expected 2 blanks, got %d", q.ID, len(r.Blanks))
				}
			case "rect_area_perimeter":
				if len(r.Blanks) != 2 || r.Figure == nil || r.Figure.Kind != "rect" {
					t.Fatalf("t_rap unexpected render: %+v", r)
				}
			}
		}
	}
}

func TestV7AllNineTypesHTTPAndNoAnswerLeaks(t *testing.T) {
	axisX := 4
	qMulti := v7Q("v7_mc", "chinese", "multi_choice")
	qMulti.Options = []string{"春晓", "静夜思", "登鹳雀楼", "绝句"}
	qMulti.Answers = []string{"静夜思", "登鹳雀楼"}

	qMB := v7Q("v7_mb", "math", "multi_blank")
	qMB.Blanks = []catalog.QuizBlankDef{
		{Label: "最大公因数", Kind: "number", Answer: "6", Accept: []string{"6.0"}},
		{Label: "最小公倍数", Kind: "number", Answer: "24"},
	}

	qText := v7Q("v7_txt", "english", "fill_text")
	qText.Answer = "SECRET_PHRASE"
	qText.Accept = []string{"ALIAS_SECRET"}

	qOrder := v7Q("v7_ord", "english", "order_tokens")
	qOrder.Tokens = []string{"She", "is", "sure", "it", "is", "sunny", "."}
	qOrder.Distractors = []string{"was"}
	qOrder.OrderMode = "sentence"

	qListen := v7Q("v7_lis", "english", "listen_choice")
	qListen.AudioURL = "./audio/voice/listen/test_01.mp3"
	qListen.AudioText = "SUPER_SECRET_AUDIO_TEXT"
	qListen.Transcript = "SUPER_SECRET_TRANSCRIPT"
	qListen.Options = []string{"Sunny", "Rainy"}
	qListen.Answer = "Sunny"

	qGrid := v7Q("v7_grid", "math", "grid_plot")
	qGrid.Grid = &catalog.GridSpec{
		Cols:           8,
		Rows:           6,
		Mode:           "symmetry",
		AxisX:          &axisX,
		GivenPoints:    [][2]int{{2, 2}, {1, 4}},
		ExpectedPoints: [][2]int{{6, 2}, {7, 4}},
	}

	qNum := v7Q("v7_num", "math", "fill_number")
	qNum.Answer = "1.5"

	qTF := v7Q("v7_tf", "chinese", "true_false")
	qTF.Answer = "false"

	qChoice := v7Q("v7_ch", "chinese", "choice")
	qChoice.Options = []string{"甲", "乙", "丙"}
	qChoice.Answer = "乙"

	env := setupV7FixtureEnv(t, []catalog.QuizQuestion{qMulti, qMB, qText, qOrder, qListen, qGrid, qNum, qTF, qChoice})

	seen := map[string]bool{}
	for round := 0; round < 9; round++ {
		recN := env.doReq(http.MethodPost, "/api/quiz/next", NextRequest{Subject: "all"})
		if recN.Code != http.StatusOK {
			t.Fatalf("next %d failed: %d %s", round, recN.Code, recN.Body.String())
		}
		rawBody := recN.Body.String()
		// 严格防泄密检查：任何答案字段/原文不得出现在 QuestionPayload JSON 中
		for _, forbidden := range []string{
			"SUPER_SECRET_AUDIO_TEXT",
			"SUPER_SECRET_TRANSCRIPT",
			"SECRET_PHRASE",
			"ALIAS_SECRET",
			"expectedPoints",
			`"answer":`,
			`"answers":`,
			`"accept":`,
			`"transcript":`,
			`"audioText":`,
		} {
			if strings.Contains(rawBody, forbidden) {
				t.Fatalf("ANSWER LEAK detected (%s) in payload: %s", forbidden, rawBody)
			}
		}

		var q QuestionPayload
		if err := json.Unmarshal(recN.Body.Bytes(), &q); err != nil {
			t.Fatal(err)
		}
		seen[q.QuestionType] = true
		*env.now = env.now.Add(5 * time.Second)

		var subReq SubmitRequest
		switch q.QuestionType {
		case "choice", "true_false", "listen_choice":
			ans := env.expectedAnswer(q.InstanceID)
			idx := 0
			for i, o := range q.Options {
				if o == ans {
					idx = i
				}
			}
			subReq = SubmitRequest{InstanceID: q.InstanceID, ChosenIndex: &idx}
		case "multi_choice":
			// 从库内 meta 读取正确集合仅作测试验证
			var metaStr string
			_ = env.quizSvc.sqlDB.QueryRow(`SELECT meta_json FROM quiz_attempts WHERE id = ?`, q.InstanceID).Scan(&metaStr)
			var m attemptMeta
			_ = json.Unmarshal([]byte(metaStr), &m)
			subReq = SubmitRequest{InstanceID: q.InstanceID, ChosenIndices: m.CorrectIndices}
		case "fill_number":
			mixed := "1 1/2"
			subReq = SubmitRequest{InstanceID: q.InstanceID, AnswerText: &mixed}
		case "multi_blank":
			subReq = SubmitRequest{InstanceID: q.InstanceID, AnswerTexts: []string{"６", "24.0"}}
		case "fill_text":
			ans := "secret_phrase!"
			subReq = SubmitRequest{InstanceID: q.InstanceID, AnswerText: &ans}
		case "order_tokens":
			if len(q.Tokens) != 8 {
				t.Fatalf("expected 7 tokens + 1 distractor = 8, got %d", len(q.Tokens))
			}
			subReq = SubmitRequest{InstanceID: q.InstanceID, OrderedTokens: qOrder.Tokens}
		case "grid_plot":
			if q.Grid == nil || q.Grid.RequiredPointCount != 2 {
				t.Fatalf("expected grid.RequiredPointCount=2, got %+v", q.Grid)
			}
			// 无序提交对称点
			subReq = SubmitRequest{InstanceID: q.InstanceID, PlotPoints: [][2]int{{7, 4}, {6, 2}}}
		}

		recS := env.doReq(http.MethodPost, "/api/quiz/submit", subReq)
		if recS.Code != http.StatusOK {
			t.Fatalf("submit %s failed: %d %s", q.QuestionType, recS.Code, recS.Body.String())
		}
		var sr SubmitResponse
		if err := json.Unmarshal(recS.Body.Bytes(), &sr); err != nil {
			t.Fatal(err)
		}
		if sr.Verdict != "correct" || !sr.IsAnswerCorrect {
			t.Fatalf("expected %s to grade correct, got %+v", q.QuestionType, sr)
		}
		if q.QuestionType == "listen_choice" && sr.Transcript != "SUPER_SECRET_TRANSCRIPT" {
			t.Fatalf("expected transcript revealed after listen_choice submit, got %q", sr.Transcript)
		}
		if q.QuestionType == "multi_choice" && len(sr.CorrectIndices) != 2 {
			t.Fatalf("expected correct_indices len=2, got %+v", sr.CorrectIndices)
		}
		if q.QuestionType == "grid_plot" && len(sr.CorrectPoints) != 2 {
			t.Fatalf("expected correct_points len=2, got %+v", sr.CorrectPoints)
		}
		if q.QuestionType == "multi_blank" && sr.CorrectAnswerDisplay != "最大公因数：6；最小公倍数：24" {
			t.Fatalf("unexpected multi_blank display: %q", sr.CorrectAnswerDisplay)
		}
	}
	if len(seen) != 9 {
		t.Fatalf("expected all 9 question types exercised, got %+v", seen)
	}
}

func TestV7MultiChoicePartialWrongAndDuplicateIndex400(t *testing.T) {
	qMulti := v7Q("v7_mc_only", "math", "multi_choice")
	qMulti.Options = []string{"A", "B", "C", "D"}
	qMulti.Answers = []string{"A", "C"}
	env := setupV7FixtureEnv(t, []catalog.QuizQuestion{qMulti})

	recN := env.doReq(http.MethodPost, "/api/quiz/next", NextRequest{Subject: "math"})
	var q QuestionPayload
	_ = json.Unmarshal(recN.Body.Bytes(), &q)

	// 重复索引 -> 400
	recDup := env.doReq(http.MethodPost, "/api/quiz/submit", SubmitRequest{InstanceID: q.InstanceID, ChosenIndices: []int{0, 0}})
	if recDup.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 on duplicate chosen_indices, got %d", recDup.Code)
	}

	// 少选一项 -> verdict=wrong, 0 分
	var metaStr string
	_ = env.quizSvc.sqlDB.QueryRow(`SELECT meta_json FROM quiz_attempts WHERE id = ?`, q.InstanceID).Scan(&metaStr)
	var m attemptMeta
	_ = json.Unmarshal([]byte(metaStr), &m)
	*env.now = env.now.Add(5 * time.Second)
	recS := env.doReq(http.MethodPost, "/api/quiz/submit", SubmitRequest{InstanceID: q.InstanceID, ChosenIndices: []int{m.CorrectIndices[0]}})
	var sr SubmitResponse
	_ = json.Unmarshal(recS.Body.Bytes(), &sr)
	if sr.Verdict != "wrong" || sr.IsAnswerCorrect || sr.Reward.Credits != 0 {
		t.Fatalf("expected partial multi_choice to get wrong & 0 credits, got %+v", sr)
	}
}

func TestV7SameSlotStreakRulesForTrueFalseAndListen(t *testing.T) {
	// ① true_false 二选一：连点槽位 0 六次不得触发 FocusMode
	tfQs := make([]catalog.QuizQuestion, 0, 6)
	for i := 0; i < 6; i++ {
		q := v7Q(fmt.Sprintf("tf_%d", i), "english", "true_false")
		q.Answer = "正确"
		tfQs = append(tfQs, q)
	}
	envTF := setupV7FixtureEnv(t, tfQs)
	slotZero := 0
	var lastTF SubmitResponse
	for i := 0; i < 6; i++ {
		recN := envTF.doReq(http.MethodPost, "/api/quiz/next", NextRequest{Subject: "english"})
		var q QuestionPayload
		_ = json.Unmarshal(recN.Body.Bytes(), &q)
		*envTF.now = envTF.now.Add(5 * time.Second)
		recS := envTF.doReq(http.MethodPost, "/api/quiz/submit", SubmitRequest{InstanceID: q.InstanceID, ChosenIndex: &slotZero})
		_ = json.Unmarshal(recS.Body.Bytes(), &lastTF)
	}
	if lastTF.Session.FocusMode {
		t.Fatalf("expected true_false NOT to trigger sameSlotStreak focus_mode, got %+v", lastTF.Session)
	}

	// ② listen_choice 多选一：连点槽位 0 五次应触发 FocusMode
	lisQs := make([]catalog.QuizQuestion, 0, 6)
	for i := 0; i < 6; i++ {
		q := v7Q(fmt.Sprintf("lis_%d", i), "english", "listen_choice")
		q.AudioURL = "./audio/voice/listen/test.mp3"
		q.Transcript = "Listen carefully."
		q.Options = []string{"A", "B", "C", "D"}
		q.Answer = "B"
		lisQs = append(lisQs, q)
	}
	envLis := setupV7FixtureEnv(t, lisQs)
	var lastLis SubmitResponse
	for i := 0; i < 5; i++ {
		if lastLis.CooldownCard != nil {
			*envLis.now = envLis.now.Add(11 * time.Second)
		}
		recN := envLis.doReq(http.MethodPost, "/api/quiz/next", NextRequest{Subject: "english"})
		var q QuestionPayload
		_ = json.Unmarshal(recN.Body.Bytes(), &q)
		*envLis.now = envLis.now.Add(5 * time.Second)
		recS := envLis.doReq(http.MethodPost, "/api/quiz/submit", SubmitRequest{InstanceID: q.InstanceID, ChosenIndex: &slotZero})
		_ = json.Unmarshal(recS.Body.Bytes(), &lastLis)
	}
	if !lastLis.Session.FocusMode {
		t.Fatalf("expected listen_choice TO trigger sameSlotStreak focus_mode after 5 same-slot clicks, got %+v", lastLis.Session)
	}
}

func TestV7SimplifiedFractionAndMultiBlankIgnorePunct(t *testing.T) {
	must := true
	ignorePFalse := false
	qSimp := v7Q("v7_simp_frac", "math", "fill_number")
	qSimp.Answer = "2 1/4"
	qSimp.MustBeSimplified = &must

	qMBPunct := v7Q("v7_mb_punct", "english", "multi_blank")
	qMBPunct.IgnorePunctuation = &ignorePFalse
	qMBPunct.Blanks = []catalog.QuizBlankDef{
		{Label: "短语1", Kind: "text", Answer: "Hi!"},
		{Label: "短语2", Kind: "text", Answer: "Bye!"},
	}
	env := setupV7FixtureEnv(t, []catalog.QuizQuestion{qSimp, qMBPunct})

	// 1. 最简分数拒绝 2 2/8 与 2.25，接受 2 1/4
	recN := env.doReq(http.MethodPost, "/api/quiz/next", NextRequest{Subject: "math"})
	var q QuestionPayload
	_ = json.Unmarshal(recN.Body.Bytes(), &q)
	if q.InputHint == nil || !strings.Contains(*q.InputHint, "最简分数") {
		t.Fatalf("expected simplified fraction input hint, got %+v", q.InputHint)
	}
	*env.now = env.now.Add(5 * time.Second)
	badFrac := "2 2/8"
	recBad := env.doReq(http.MethodPost, "/api/quiz/submit", SubmitRequest{InstanceID: q.InstanceID, AnswerText: &badFrac})
	var srBad SubmitResponse
	_ = json.Unmarshal(recBad.Body.Bytes(), &srBad)
	if srBad.Verdict != "wrong" {
		t.Fatalf("expected unsimplified 2 2/8 to be wrong, got %+v", srBad)
	}
	// 再次答该题（使其到期）用 2 1/4 -> 正确
	_, _ = env.quizSvc.sqlDB.Exec(`UPDATE quiz_wrong_queue SET remaining_gap = 0 WHERE user_id = ? AND question_id = ?`, env.user.ID, "v7_simp_frac")
	recN2 := env.doReq(http.MethodPost, "/api/quiz/next", NextRequest{Subject: "math"})
	var q2 QuestionPayload
	_ = json.Unmarshal(recN2.Body.Bytes(), &q2)
	*env.now = env.now.Add(5 * time.Second)
	goodFrac := "2 1/4"
	recGood := env.doReq(http.MethodPost, "/api/quiz/submit", SubmitRequest{InstanceID: q2.InstanceID, AnswerText: &goodFrac})
	var srGood SubmitResponse
	_ = json.Unmarshal(recGood.Body.Bytes(), &srGood)
	if srGood.Verdict != "correct" {
		t.Fatalf("expected simplified 2 1/4 to be correct, got %+v", srGood)
	}

	// 2. multi_blank 文本空尊重 ignorePunctuation: false
	recMB := env.doReq(http.MethodPost, "/api/quiz/next", NextRequest{Subject: "english"})
	var qmb QuestionPayload
	_ = json.Unmarshal(recMB.Body.Bytes(), &qmb)
	*env.now = env.now.Add(5 * time.Second)
	recMBSub := env.doReq(http.MethodPost, "/api/quiz/submit", SubmitRequest{InstanceID: qmb.InstanceID, AnswerTexts: []string{"Hi", "Bye"}})
	var srMB SubmitResponse
	_ = json.Unmarshal(recMBSub.Body.Bytes(), &srMB)
	if srMB.Verdict != "wrong" {
		t.Fatalf("expected multi_blank with ignorePunctuation=false to reject missing '!', got %+v", srMB)
	}
}

func TestV7RetryPreservedAcrossRefreshAndTabSwitch(t *testing.T) {
	qMath := v7Q("retry_math_1", "math", "fill_number")
	qMath.Answer = "42"
	qChi := v7Q("other_chi_1", "chinese", "fill_text")
	qChi.Answer = "你好"
	env := setupV7FixtureEnv(t, []catalog.QuizQuestion{qMath, qChi})

	// 先答错数学题，使其进入 quiz_wrong_queue
	recN1 := env.doReq(http.MethodPost, "/api/quiz/next", NextRequest{Subject: "math"})
	var q1 QuestionPayload
	_ = json.Unmarshal(recN1.Body.Bytes(), &q1)
	*env.now = env.now.Add(5 * time.Second)
	wrong := "1"
	env.doReq(http.MethodPost, "/api/quiz/submit", SubmitRequest{InstanceID: q1.InstanceID, AnswerText: &wrong})

	// 将到期计数置 0
	if _, err := env.quizSvc.sqlDB.Exec(`UPDATE quiz_wrong_queue SET remaining_gap = 0 WHERE user_id = ? AND question_id = ?`, env.user.ID, "retry_math_1"); err != nil {
		t.Fatal(err)
	}

	// 发到期回炉题：此时不得提前删除队列记录！
	recRetry1 := env.doReq(http.MethodPost, "/api/quiz/next", NextRequest{Subject: "math"})
	var qr1 QuestionPayload
	_ = json.Unmarshal(recRetry1.Body.Bytes(), &qr1)
	if !qr1.IsRetry || qr1.QuestionKey != "retry_math_1" {
		t.Fatalf("expected retry_math_1 issued as retry, got %+v", qr1)
	}
	var cnt int
	if err := env.quizSvc.sqlDB.QueryRow(`SELECT COUNT(1) FROM quiz_wrong_queue WHERE user_id = ? AND question_id = 'retry_math_1'`, env.user.ID).Scan(&cnt); err != nil || cnt != 1 {
		t.Fatalf("expected retry row retained in quiz_wrong_queue at issue time, cnt=%d err=%v", cnt, err)
	}

	// 模拟刷新/切换学科标签到语文（放弃未作答的 retry 实例）
	recSwitch := env.doReq(http.MethodPost, "/api/quiz/next", NextRequest{Subject: "chinese"})
	if recSwitch.Code != http.StatusOK {
		t.Fatalf("switch to chinese failed: %d", recSwitch.Code)
	}
	// 再切回数学：到期错题必须依然存在并重新下发！
	recRetry2 := env.doReq(http.MethodPost, "/api/quiz/next", NextRequest{Subject: "math"})
	var qr2 QuestionPayload
	_ = json.Unmarshal(recRetry2.Body.Bytes(), &qr2)
	if !qr2.IsRetry || qr2.QuestionKey != "retry_math_1" {
		t.Fatalf("expected retry_math_1 preserved after tab switch/refresh, got %+v", qr2)
	}

	// 认真答对后才移出回炉队列
	*env.now = env.now.Add(5 * time.Second)
	okAns := "42"
	recOK := env.doReq(http.MethodPost, "/api/quiz/submit", SubmitRequest{InstanceID: qr2.InstanceID, AnswerText: &okAns})
	var srOK SubmitResponse
	_ = json.Unmarshal(recOK.Body.Bytes(), &srOK)
	if srOK.Verdict != "correct" {
		t.Fatalf("expected correct retry submit, got %+v", srOK)
	}
	if err := env.quizSvc.sqlDB.QueryRow(`SELECT COUNT(1) FROM quiz_wrong_queue WHERE user_id = ? AND question_id = 'retry_math_1'`, env.user.ID).Scan(&cnt); err != nil || cnt != 0 {
		t.Fatalf("expected retry row deleted after correct submit, cnt=%d err=%v", cnt, err)
	}
}

func TestV7PassageGroupingPreference(t *testing.T) {
	p1 := v7Q("p1_q1", "chinese", "choice")
	p1.PassageID = "p_story_1"
	p1.PassageTitle = "小猫钓鱼"
	p1.Passage = "从前有一只小猫……"
	p1.Options = []string{"A", "B"}
	p1.Answer = "A"

	p2 := v7Q("p1_q2", "chinese", "true_false")
	p2.PassageID = "p_story_1"
	p2.PassageTitle = "小猫钓鱼"
	p2.Passage = "从前有一只小猫……"
	p2.Answer = "正确"

	p3 := v7Q("p1_q3", "chinese", "fill_text")
	p3.PassageID = "p_story_1"
	p3.PassageTitle = "小猫钓鱼"
	p3.Passage = "从前有一只小猫……"
	p3.Answer = "专心"

	other := v7Q("other_q1", "math", "fill_number")
	other.Answer = "42"

	env := setupV7FixtureEnv(t, []catalog.QuizQuestion{p1, p2, p3, other})

	// 强制先拿到 p1_q1 并答完
	recN1 := env.doReq(http.MethodPost, "/api/quiz/next", NextRequest{Subject: "chinese"})
	var q1 QuestionPayload
	_ = json.Unmarshal(recN1.Body.Bytes(), &q1)
	if q1.PassageID != "p_story_1" {
		t.Fatalf("expected passage question, got %+v", q1)
	}
	*env.now = env.now.Add(5 * time.Second)
	env.doReq(http.MethodPost, "/api/quiz/submit", env.buildV7CorrectSubmit(q1))

	// 接下来切换 subject="all"，仍应优先把 p_story_1 剩余 2 题连贯出完
	gotPassage := 1
	for i := 0; i < 2; i++ {
		recN := env.doReq(http.MethodPost, "/api/quiz/next", NextRequest{Subject: "all"})
		var q QuestionPayload
		_ = json.Unmarshal(recN.Body.Bytes(), &q)
		if q.PassageID != "p_story_1" {
			t.Fatalf("step %d expected same passage p_story_1, got %s (%s)", i+2, q.QuestionKey, q.PassageID)
		}
		gotPassage++
		*env.now = env.now.Add(5 * time.Second)
		env.doReq(http.MethodPost, "/api/quiz/submit", env.buildV7CorrectSubmit(q))
	}
	if gotPassage != 3 {
		t.Fatalf("expected all 3 passage questions served consecutively")
	}
}

func (e *quizTestEnv) buildV7CorrectSubmit(q QuestionPayload) SubmitRequest {
	ans := e.expectedAnswer(q.InstanceID)
	switch q.QuestionType {
	case "fill_number", "fill_text":
		return SubmitRequest{InstanceID: q.InstanceID, AnswerText: &ans}
	default:
		idx := 0
		for i, o := range q.Options {
			if o == ans {
				idx = i
			}
		}
		return SubmitRequest{InstanceID: q.InstanceID, ChosenIndex: &idx}
	}
}

func TestV7IdempotentMetaJsonMigrationOnLegacyDB(t *testing.T) {
	ctx := context.Background()
	dbPath := filepath.Join(t.TempDir(), "legacy.db")
	sqlDB, err := db.Open(ctx, dbPath)
	if err != nil {
		t.Fatalf("db.Open: %v", err)
	}
	defer sqlDB.Close()

	// 先运行迁移建出表结构，再模拟老库移除 meta_json 列
	if err := db.Migrate(ctx, sqlDB); err != nil {
		t.Fatalf("initial migrate: %v", err)
	}
	if _, err := sqlDB.ExecContext(ctx, `ALTER TABLE quiz_attempts DROP COLUMN meta_json`); err != nil {
		// 若 SQLite 版本不支持 DROP COLUMN，则用重建老表方式模拟
		if _, err2 := sqlDB.ExecContext(ctx, `DROP TABLE quiz_attempts`); err2 != nil {
			t.Fatalf("drop quiz_attempts failed: %v / %v", err, err2)
		}
		if _, err3 := sqlDB.ExecContext(ctx, `
			CREATE TABLE quiz_attempts (
				id TEXT PRIMARY KEY, user_id INTEGER NOT NULL, question_id TEXT NOT NULL,
				grade TEXT NOT NULL, subject TEXT NOT NULL, difficulty TEXT NOT NULL, question_type TEXT NOT NULL,
				prompt_rendered TEXT NOT NULL, options_json TEXT NOT NULL DEFAULT '[]',
				shuffled_order_json TEXT NOT NULL DEFAULT '[]', expected_answer TEXT NOT NULL,
				explanation_rendered TEXT NOT NULL, min_think_ms INTEGER NOT NULL DEFAULT 2500,
				issued_at_ms INTEGER NOT NULL, submitted_at_ms INTEGER NOT NULL DEFAULT 0,
				attempt_count INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'issued',
				first_try_correct INTEGER NOT NULL DEFAULT 0, set_id TEXT NOT NULL DEFAULT '',
				set_index INTEGER NOT NULL DEFAULT 0, last_slot_index INTEGER NOT NULL DEFAULT -1,
				credits_awarded INTEGER NOT NULL DEFAULT 0, alloy_awarded INTEGER NOT NULL DEFAULT 0,
				reward_multiplier REAL NOT NULL DEFAULT 1.0, explanation_unlock_at_ms INTEGER NOT NULL DEFAULT 0,
				created_at INTEGER NOT NULL
			)
		`); err3 != nil {
			t.Fatalf("recreate legacy quiz_attempts failed: %v", err3)
		}
	}

	// 连续跑两次 Migrate 验证幂等补齐 meta_json
	if err := db.Migrate(ctx, sqlDB); err != nil {
		t.Fatalf("legacy migrate 1 failed: %v", err)
	}
	if err := db.Migrate(ctx, sqlDB); err != nil {
		t.Fatalf("legacy migrate 2 failed: %v", err)
	}

	rows, err := sqlDB.QueryContext(ctx, `PRAGMA table_info(quiz_attempts)`)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	found := false
	for rows.Next() {
		var cid, notNull, pk int
		var name, colType string
		var dflt interface{}
		if err := rows.Scan(&cid, &name, &colType, &notNull, &dflt, &pk); err != nil {
			t.Fatal(err)
		}
		if name == "meta_json" {
			found = true
		}
	}
	if !found {
		t.Fatal("expected db.Migrate to idempotently add quiz_attempts.meta_json")
	}
}
