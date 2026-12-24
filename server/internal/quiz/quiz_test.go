package quiz

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"math"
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

func TestBracketExpansionPreservesValue(t *testing.T) {
	for i := 0; i < 200; i++ {
		q := catalog.QuizQuestion{UnitID: "brackets"}
		if err := generateMathPractice(&q); err != nil {
			t.Fatal(err)
		}
		var a, b, c, x, y, z int
		var op rune
		if _, err := fmt.Sscanf(q.Prompt, "%d%c(%d%d)", &a, &op, &b, &c); err != nil {
			t.Fatal(err)
		}
		want := a + (b + c)
		if op == '-' {
			want = a - (b + c)
		}
		for _, option := range q.Options {
			if _, err := fmt.Sscanf(option, "%d%d%d", &x, &y, &z); err != nil {
				t.Fatal(err)
			}
			if (x+y+z == want) != (option == q.Answer) {
				t.Fatalf("%s: option %s, expected %s", q.Prompt, option, q.Answer)
			}
		}
	}
}

func TestMathPracticeTopics(t *testing.T) {
	env := setupQuizTest(t, "math_pilot")
	for _, topic := range []string{"brackets", "distribute", "commute", "fraction", "proper", "improper", "mixed", "to_decimal", "to_fraction", "division", "equation"} {
		rec := env.doReq(http.MethodPost, "/api/quiz/next", NextRequest{Subject: "math_practice", Topic: topic})
		var q QuestionPayload
		if err := json.Unmarshal(rec.Body.Bytes(), &q); err != nil || q.UnitID != topic || len(q.Options) != 4 {
			t.Fatalf("topic %s: %s", topic, rec.Body.String())
		}
		*env.now = env.now.Add(10 * time.Second)
		sub := env.doReq(http.MethodPost, "/api/quiz/submit", env.buildSubmit(q, true))
		var sr SubmitResponse
		if err := json.Unmarshal(sub.Body.Bytes(), &sr); err != nil || sr.Verdict != "correct" || sr.ChestReward != nil || sr.Session.DailyAnsweredCount != 0 {
			t.Fatalf("submit %s: %s", topic, sub.Body.String())
		}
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
		if catalog.IsVocabTemplateKind(q.Template.Kind) {
			vr, err := RenderVocabQuestion(q, catStore.Snapshot(), nil)
			if err != nil {
				t.Fatalf("RenderVocabQuestion(%s) failed: %v", q.ID, err)
			}
			if strings.Contains(vr.Prompt, "{") || strings.Contains(vr.Explanation, "{") {
				t.Fatalf("unreplaced placeholder in vocab %s: prompt=%q exp=%q", q.ID, vr.Prompt, vr.Explanation)
			}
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
			if q.Type == "choice" {
				seen := map[string]bool{}
				for _, opt := range rendered.Options {
					if seen[opt] || opt == "" {
						t.Fatalf("invalid options for %s: %v", q.ID, rendered.Options)
					}
					seen[opt] = true
				}
				if len(seen) != 4 || rendered.Options[rendered.CorrectIndex] != rendered.ExpectedAnswer {
					t.Fatalf("invalid answer for %s: %+v", q.ID, rendered)
				}
			} else if q.Type == "multi_blank" {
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
	if !openRes.Chest.Opened || openRes.Wallet.Tickets != 2 { // 初始 1 + 黄金箱 1 = 2
		t.Fatalf("expected wallet tickets=2 after opening gold chest, got %+v", openRes)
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

	// 工作日（2026-12-21 周一）：先在 29 题时预取一题，再推进到 30 题，验证 /next 与 /submit 均触发 403 硬拦截
	dayKey := shanghaiDayKey(*env.now, "Asia/Shanghai")
	recSt := env.doReq(http.MethodGet, "/api/quiz/state", nil)
	if recSt.Code != http.StatusOK {
		t.Fatalf("state failed: %d", recSt.Code)
	}
	recPre := env.doReq(http.MethodPost, "/api/quiz/next", NextRequest{Subject: "all"})
	if recPre.Code != http.StatusOK {
		t.Fatalf("pre-cap next failed: %d %s", recPre.Code, recPre.Body.String())
	}
	var qPre QuestionPayload
	_ = json.Unmarshal(recPre.Body.Bytes(), &qPre)
	if qPre.Grade != "g5" {
		t.Fatalf("expected g5 question on 2026-12-21, got %s", qPre.Grade)
	}

	if _, err := env.quizSvc.sqlDB.Exec(`
		UPDATE user_daily_quiz SET answered_count = 30, current_set_progress = 0, current_set_first_try_correct = 0
		WHERE user_id = ? AND day_key = ?
	`, env.user.ID, dayKey); err != nil {
		t.Fatal(err)
	}

	// 1. /api/quiz/submit 对满 30 题后的常规预取题直接返回 403 QUIZ_DAILY_LIMIT_REACHED
	*env.now = env.now.Add(10 * time.Second)
	recSubBlocked := env.doReq(http.MethodPost, "/api/quiz/submit", env.buildSubmit(qPre, true))
	if recSubBlocked.Code != http.StatusForbidden {
		t.Fatalf("expected 403 on submit after 30 weekday questions, got %d %s", recSubBlocked.Code, recSubBlocked.Body.String())
	}
	if !strings.Contains(recSubBlocked.Body.String(), "QUIZ_DAILY_LIMIT_REACHED") {
		t.Fatalf("expected QUIZ_DAILY_LIMIT_REACHED on submit, got %s", recSubBlocked.Body.String())
	}

	// 2. /api/quiz/next 对常规科目直接返回 403 QUIZ_DAILY_LIMIT_REACHED
	recN := env.doReq(http.MethodPost, "/api/quiz/next", NextRequest{Subject: "all"})
	if recN.Code != http.StatusForbidden || !strings.Contains(recN.Body.String(), "QUIZ_DAILY_LIMIT_REACHED") {
		t.Fatalf("expected 403 QUIZ_DAILY_LIMIT_REACHED on next after 30 weekday questions, got %d %s", recN.Code, recN.Body.String())
	}

	// 3. 纯学专项（数学专项）不受 30 题限制，且 0 奖励、不累加每日计数
	recPureNext := env.doReq(http.MethodPost, "/api/quiz/next", NextRequest{Subject: "math_practice", Topic: "brackets"})
	if recPureNext.Code != http.StatusOK {
		t.Fatalf("expected pure-study math_practice next to succeed after daily cap, got %d %s", recPureNext.Code, recPureNext.Body.String())
	}
	var qPure QuestionPayload
	_ = json.Unmarshal(recPureNext.Body.Bytes(), &qPure)
	*env.now = env.now.Add(10 * time.Second)
	recPureSub := env.doReq(http.MethodPost, "/api/quiz/submit", env.buildSubmit(qPure, true))
	if recPureSub.Code != http.StatusOK {
		t.Fatalf("expected pure-study math_practice submit to succeed after daily cap, got %d %s", recPureSub.Code, recPureSub.Body.String())
	}
	var pureResp SubmitResponse
	_ = json.Unmarshal(recPureSub.Body.Bytes(), &pureResp)
	if pureResp.Reward.Credits != 0 || pureResp.Reward.Alloys != 0 || pureResp.Reward.BattleFuel != 0 || pureResp.Session.DailyAnsweredCount != 30 {
		t.Fatalf("expected pure-study submit to award 0 and keep daily_answered_count=30, got reward=%+v session=%+v", pureResp.Reward, pureResp.Session)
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

func TestTermAndUnitProgressionAndHardPoolAntiLock(t *testing.T) {
	env := setupQuizTest(t, "term_unit_kid")

	// 1. 切换到五年级下学期，并限制数学只学到第 1 单元（分数加减法）
	updated, err := env.authSvc.UpdateGrade(env.ctx, env.user.ID, auth.UpdateGradeRequest{
		Grade:        "g5",
		Term:         "b",
		UnitProgress: map[string]int{"g5_b:math": 1},
	})
	if err != nil {
		t.Fatalf("UpdateGrade: %v", err)
	}
	for i := 0; i < 6; i++ {
		q, err := env.quizSvc.NextQuestion(env.ctx, updated, "math")
		if err != nil {
			t.Fatalf("NextQuestion g5b math u1: %v", err)
		}
		if q.Term != "b" || q.UnitOrder != 1 {
			t.Fatalf("expected g5b unit 1 math question, got key=%s term=%s unitOrder=%d", q.QuestionKey, q.Term, q.UnitOrder)
		}
	}

	// 2. 五下语文限制只学到第 1 单元时，绝不漏出第 2+ 单元或五上题目（无第 1 单元题则返回 NO_QUESTIONS_FOR_GRADE）
	updatedChn, err := env.authSvc.UpdateGrade(env.ctx, env.user.ID, auth.UpdateGradeRequest{
		Grade:        "g5",
		Term:         "b",
		UnitProgress: map[string]int{"g5_b:chinese": 1},
	})
	if err != nil {
		t.Fatalf("UpdateGrade chn: %v", err)
	}
	hasG5BChnU1 := false
	for _, qq := range env.catStore.Snapshot().QuizBank.Questions {
		if qq.Enabled && qq.Grade == "g5" && qq.Term == "b" && qq.Subject == "chinese" && qq.UnitOrder == 1 {
			hasG5BChnU1 = true
			break
		}
	}
	qChn, errChn := env.quizSvc.NextQuestion(env.ctx, updatedChn, "chinese")
	if !hasG5BChnU1 {
		if errChn == nil {
			t.Fatal("expected NO_QUESTIONS_FOR_GRADE when g5b chinese unit 1 has no questions")
		}
	} else {
		if errChn != nil {
			t.Fatalf("NextQuestion g5b chinese u1: %v", errChn)
		}
		if qChn.Term != "b" || qChn.UnitOrder != 1 {
			t.Fatalf("expected g5b unit 1 chinese question, got key=%s term=%s unitOrder=%d", qChn.QuestionKey, qChn.Term, qChn.UnitOrder)
		}
	}

	// 3. 切回五上并限制数学只学到第 1 单元（前置衔接：5 easy + 1 medium），验证从 easy 起步、绝不出第 2+ 单元
	updatedA, err := env.authSvc.UpdateGrade(env.ctx, env.user.ID, auth.UpdateGradeRequest{
		Grade:        "g5",
		Term:         "a",
		UnitProgress: map[string]int{"g5_a:math": 1},
	})
	if err != nil {
		t.Fatalf("UpdateGrade g5a: %v", err)
	}
	qFirst, err := env.quizSvc.NextQuestion(env.ctx, updatedA, "math")
	if err != nil {
		t.Fatalf("NextQuestion g5a math u1: %v", err)
	}
	if qFirst.UnitOrder != 1 || qFirst.Difficulty != "easy" {
		t.Fatalf("expected unit 1 easy question first (progressive), got key=%s unit=%d diff=%s", qFirst.QuestionKey, qFirst.UnitOrder, qFirst.Difficulty)
	}

	// 4. 验证五上语文处于 hard 时（全册仅 3~4 道 hard），自动扩池混入 medium，不锁死在极小难题池
	dayKey := shanghaiDayKey(*env.now, "Asia/Shanghai")
	_, _ = env.quizSvc.sqlDB.ExecContext(env.ctx, `
		INSERT INTO user_daily_quiz (user_id, day_key, recent_fast_json, updated_at)
		VALUES (?, ?, ?, ?)
		ON CONFLICT(user_id, day_key) DO UPDATE SET recent_fast_json = excluded.recent_fast_json
	`, env.user.ID, dayKey, `{"currentDifficulty":"hard","roundSlots":["pending","pending","pending","pending","pending"]}`, env.now.UnixMilli())

	seenDiffs := map[string]bool{}
	seenKeys := map[string]bool{}
	for i := 0; i < 8; i++ {
		q, err := env.quizSvc.NextQuestion(env.ctx, updatedA, "chinese")
		if err != nil {
			t.Fatalf("NextQuestion g5a chinese hard: %v", err)
		}
		seenDiffs[q.Difficulty] = true
		seenKeys[q.QuestionKey] = true
		// 标记已见时间戳，模拟连续做题
		_, _ = env.quizSvc.sqlDB.ExecContext(env.ctx, `
			INSERT INTO quiz_attempts (id, user_id, question_id, grade, subject, difficulty, question_type, prompt_rendered, expected_answer, explanation_rendered, issued_at_ms, submitted_at_ms, status, created_at)
			VALUES (?, ?, ?, 'g5', 'chinese', ?, ?, 's', 'a', 'e', ?, ?, 'correct', ?)
			ON CONFLICT(id) DO UPDATE SET status='correct', submitted_at_ms=excluded.submitted_at_ms
		`, q.InstanceID, env.user.ID, q.QuestionKey, q.Difficulty, q.QuestionType, env.now.UnixMilli(), env.now.UnixMilli()+int64(i), env.now.UnixMilli())
		_, _ = env.quizSvc.sqlDB.ExecContext(env.ctx, `
			UPDATE quiz_questions_state SET mastery_level = 1, last_seen_at = ? WHERE user_id = ? AND question_id = ?
		`, env.now.UnixMilli()+int64(i), env.user.ID, q.QuestionKey)
	}
	if !seenDiffs["medium"] && len(seenKeys) < 5 {
		t.Fatalf("expected hard chinese pool to auto-expand into medium instead of looping 3-4 questions; seenDiffs=%+v seenKeys=%+v", seenDiffs, seenKeys)
	}
}

func setupCrossGradeAndVocabEnv(t *testing.T, questions []catalog.QuizQuestion, vocab *catalog.VocabFile) *quizTestEnv {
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
	boolFalse := false
	qb := catalog.QuizBankFile{
		SchemaVersion: "7.2.0",
		DefaultRegion: "shenzhen",
		DefaultGrade:  "g5",
		DefaultTerm:   "b",
		AcademicYear:  catalog.AcademicYearConfig{Timezone: "Asia/Shanghai", RolloverMonth: 9, RolloverDay: 1},
		Grades: []catalog.GradeDef{
			{ID: "g5", Label: "五年级", Order: 5, Region: "shenzhen", DefaultDailyFullLimit: 30, Enabled: true},
		},
		Subjects: []catalog.SubjectDef{
			{ID: "math", Label: "数学", ColorHex: "#38BDF8", Enabled: true},
			{ID: "english", Label: "英语", ColorHex: "#A855F7", Enabled: true},
			{ID: "chinese", Label: "语文", ColorHex: "#F59E0B", Enabled: true},
			{ID: "english_vocab", Label: "单词1000", ColorHex: "#10B981", Enabled: true, RewardEnabled: &boolFalse},
			{ID: "english_grammar", Label: "英语语法", ColorHex: "#EC4899", Enabled: true, RewardEnabled: &boolFalse},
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
	if vocab != nil {
		vb, err := json.MarshalIndent(vocab, "", "  ")
		if err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(tmpData, "en_vocab_1000.json"), vb, 0o644); err != nil {
			t.Fatal(err)
		}
	}

	catStore, err := catalog.Load(tmpData)
	if err != nil {
		t.Fatalf("catalog.Load fixture: %v", err)
	}
	sqlDB, err := db.Open(ctx, filepath.Join(t.TempDir(), "vocab.db"))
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
		Username: "vocab_kid",
		Password: "password123",
		Grade:    "g5",
		Term:     "b",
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

func TestSixNewG5BMathTemplatesInvariants(t *testing.T) {
	openTop := true
	tpls := []catalog.QuizQuestion{
		{
			ID: "m_frac_addsub", Region: "shenzhen", Grade: "g5", Term: "b", Subject: "math", Difficulty: "easy",
			Type: "fill_number", MinThinkSec: 2, Prompt: "p", Answer: "5/6", Explanation: "e", Enabled: true,
			Template: &catalog.QuizTemplate{
				Kind:                "fraction_add_sub",
				PromptTemplate:      "{a}/{d1} {op} {b}/{d2}",
				ExplanationTemplate: "通分({lcm}): {na}/{lcm} {op} {nb}/{lcm} = {rawNum}/{lcm} = {ans}",
				Params:              map[string]int{"opMode": 0},
			},
		},
		{
			ID: "m_frac_sub", Region: "shenzhen", Grade: "g5", Term: "b", Subject: "math", Difficulty: "medium",
			Type: "fill_number", MinThinkSec: 2, Prompt: "p", Answer: "1/6", Explanation: "e", Enabled: true,
			Template: &catalog.QuizTemplate{
				Kind:                "fraction_add_sub",
				PromptTemplate:      "{a}/{d1} {op} {b}/{d2}",
				ExplanationTemplate: "{ans}",
				Params:              map[string]int{"opMode": 2},
			},
		},
		{
			ID: "m_frac_mul_ff", Region: "shenzhen", Grade: "g5", Term: "b", Subject: "math", Difficulty: "medium",
			Type: "fill_number", MinThinkSec: 2, Prompt: "p", Answer: "1/4", Explanation: "e", Enabled: true,
			Template: &catalog.QuizTemplate{
				Kind: "fraction_mul", PromptTemplate: "{a}/{d1} × {b}/{d2}", ExplanationTemplate: "{ans}",
				Params: map[string]int{"mode": 0},
			},
		},
		{
			ID: "m_frac_mul_if", Region: "shenzhen", Grade: "g5", Term: "b", Subject: "math", Difficulty: "easy",
			Type: "fill_number", MinThinkSec: 2, Prompt: "p", Answer: "3/2", Explanation: "e", Enabled: true,
			Template: &catalog.QuizTemplate{
				Kind: "fraction_mul", PromptTemplate: "{n} × {a}/{d1}", ExplanationTemplate: "{ans}",
				Params: map[string]int{"mode": 1},
			},
		},
		{
			ID: "m_frac_div_fi", Region: "shenzhen", Grade: "g5", Term: "b", Subject: "math", Difficulty: "easy",
			Type: "fill_number", MinThinkSec: 2, Prompt: "p", Answer: "1/6", Explanation: "e", Enabled: true,
			Template: &catalog.QuizTemplate{
				Kind: "fraction_div", PromptTemplate: "{a}/{d1} ÷ {n}", ExplanationTemplate: "{ans}",
				Params: map[string]int{"mode": 0},
			},
		},
		{
			ID: "m_frac_div_ff", Region: "shenzhen", Grade: "g5", Term: "b", Subject: "math", Difficulty: "medium",
			Type: "fill_number", MinThinkSec: 2, Prompt: "p", Answer: "3/2", Explanation: "e", Enabled: true,
			Template: &catalog.QuizTemplate{
				Kind: "fraction_div", PromptTemplate: "{a}/{d1} ÷ {b}/{d2}", ExplanationTemplate: "{ans}",
				Params: map[string]int{"mode": 1},
			},
		},
		{
			ID: "m_frac_div_if", Region: "shenzhen", Grade: "g5", Term: "b", Subject: "math", Difficulty: "hard",
			Type: "fill_number", MinThinkSec: 2, Prompt: "p", Answer: "6", Explanation: "e", Enabled: true,
			Template: &catalog.QuizTemplate{
				Kind: "fraction_div", PromptTemplate: "{n} ÷ {a}/{d1}", ExplanationTemplate: "{ans}",
				Params: map[string]int{"mode": 2},
			},
		},
		{
			ID: "m_cuboid_sa_open", Region: "shenzhen", Grade: "g5", Term: "b", Subject: "math", Difficulty: "medium",
			Type: "fill_number", MinThinkSec: 2, Prompt: "p", Answer: "40", Unit: "cm²", Explanation: "e", Enabled: true,
			Figure: &catalog.QuizFigure{Kind: "cuboid", Length: 4, Width: 3, Height: 2, OpenTop: &openTop, Unit: "cm"},
			Template: &catalog.QuizTemplate{
				Kind: "cuboid_surface_area", PromptTemplate: "长{l}宽{w}高{h}",
				ExplanationTemplate: "{lw}+2×{lh}+2×{wh}={ans}",
				Params:              map[string]int{"minLen": 2, "maxLen": 9, "openTop": 1},
			},
		},
		{
			ID: "m_cuboid_sa_closed", Region: "shenzhen", Grade: "g5", Term: "b", Subject: "math", Difficulty: "medium",
			Type: "fill_number", MinThinkSec: 2, Prompt: "p", Answer: "52", Unit: "dm²", Explanation: "e", Enabled: true,
			Template: &catalog.QuizTemplate{
				Kind: "cuboid_surface_area", PromptTemplate: "长{l}宽{w}高{h}",
				ExplanationTemplate: "2×({lw}+{lh}+{wh})={ans}",
				Params:              map[string]int{"minLen": 2, "maxLen": 9, "openTop": 0},
			},
		},
		{
			ID: "m_cuboid_vol", Region: "shenzhen", Grade: "g5", Term: "b", Subject: "math", Difficulty: "easy",
			Type: "fill_number", MinThinkSec: 2, Prompt: "p", Answer: "24", Unit: "m³", Explanation: "e", Enabled: true,
			Figure: &catalog.QuizFigure{Kind: "cuboid", Length: 4, Width: 3, Height: 2, Unit: "m"},
			Template: &catalog.QuizTemplate{
				Kind: "cuboid_volume", PromptTemplate: "长{l}宽{w}高{h}",
				ExplanationTemplate: "底面积{baseArea}×{h}={ans}",
				Params:              map[string]int{"minLen": 2, "maxLen": 10},
			},
		},
		{
			ID: "m_ax_add", Region: "shenzhen", Grade: "g5", Term: "b", Subject: "math", Difficulty: "easy",
			Type: "fill_number", MinThinkSec: 2, Prompt: "p", Answer: "5", Explanation: "e", Enabled: true,
			Template: &catalog.QuizTemplate{
				Kind: "ax_plus_bx_eq", PromptTemplate: "{a}x {op} {b}x = {rhs}",
				ExplanationTemplate: "{coef}x = {rhs}, x = {ans}",
				Params:              map[string]int{"aMin": 2, "aMax": 7, "bMin": 1, "bMax": 5, "xMin": 2, "xMax": 12, "sub": 0},
			},
		},
		{
			ID: "m_ax_sub", Region: "shenzhen", Grade: "g5", Term: "b", Subject: "math", Difficulty: "medium",
			Type: "fill_number", MinThinkSec: 2, Prompt: "p", Answer: "5", Explanation: "e", Enabled: true,
			Template: &catalog.QuizTemplate{
				Kind: "ax_plus_bx_eq", PromptTemplate: "{a}x {op} {b}x = {rhs}",
				ExplanationTemplate: "{coef}x = {rhs}, x = {ans}",
				Params:              map[string]int{"aMin": 4, "aMax": 9, "bMin": 1, "bMax": 5, "xMin": 2, "xMax": 12, "sub": 1},
			},
		},
	}

	for _, q := range tpls {
		for iter := 0; iter < 30; iter++ {
			r, err := RenderQuestion(q)
			if err != nil {
				t.Fatalf("RenderQuestion(%s) iter=%d: %v", q.ID, iter, err)
			}
			if strings.Contains(r.Prompt, "{") || strings.Contains(r.Explanation, "{") {
				t.Fatalf("unreplaced placeholder in %s: %q / %q", q.ID, r.Prompt, r.Explanation)
			}
			if !CheckSimplifiedFraction(r.ExpectedAnswer, r.ExpectedAnswer) {
				t.Fatalf("expected reduced fraction/int for %s, got %q (prompt=%q)", q.ID, r.ExpectedAnswer, r.Prompt)
			}
			val, ok := ParseNumericAnswer(r.ExpectedAnswer)
			if !ok || val <= 0 {
				t.Fatalf("expected positive numeric answer for %s, got %q", q.ID, r.ExpectedAnswer)
			}
			switch q.Template.Kind {
			case "fraction_add_sub":
				if val > 2.0+1e-9 {
					t.Fatalf("fraction_add_sub exceeded 2: %s -> %s", r.Prompt, r.ExpectedAnswer)
				}
			case "cuboid_surface_area":
				if r.Figure == nil || r.Figure.Kind != "cuboid" || r.Figure.OpenTop == nil {
					t.Fatalf("%s missing cuboid figure/openTop: %+v", q.ID, r.Figure)
				}
				l, w, h := r.Figure.Length, r.Figure.Width, r.Figure.Height
				want := 2 * (l*w + l*h + w*h)
				if *r.Figure.OpenTop {
					want = l*w + 2*l*h + 2*w*h
				}
				if !CheckNumericMatch(r.ExpectedAnswer, fmt.Sprintf("%g", want), 1e-6) {
					t.Fatalf("%s surface area mismatch: fig=%+v ans=%s want=%g", q.ID, r.Figure, r.ExpectedAnswer, want)
				}
			case "cuboid_volume":
				if r.Figure == nil || r.Figure.Kind != "cuboid" {
					t.Fatalf("%s missing cuboid figure", q.ID)
				}
				want := r.Figure.Length * r.Figure.Width * r.Figure.Height
				if !CheckNumericMatch(r.ExpectedAnswer, fmt.Sprintf("%g", want), 1e-6) {
					t.Fatalf("%s volume mismatch: fig=%+v ans=%s want=%g", q.ID, r.Figure, r.ExpectedAnswer, want)
				}
			case "ax_plus_bx_eq":
				var a, b, rhs int
				var op string
				if _, err := fmt.Sscanf(r.Prompt, "%dx %s %dx = %d", &a, &op, &b, &rhs); err != nil {
					t.Fatalf("parse ax_plus_bx_eq prompt %q: %v", r.Prompt, err)
				}
				coef := a + b
				if op == "−" {
					if a <= b {
						t.Fatalf("expected a > b for sub: %q", r.Prompt)
					}
					coef = a - b
				}
				if float64(rhs) != float64(coef)*val {
					t.Fatalf("equation mismatch: %q, ans=%s", r.Prompt, r.ExpectedAnswer)
				}
			}
		}
	}
}

func TestCrossGradeFilteringVocabTemplatesAndOverviewPersistence(t *testing.T) {
	vocab := &catalog.VocabFile{
		SchemaVersion: "1.0.0",
		Units: []catalog.VocabUnitDef{
			{ID: "u1", Order: 1, Label: "日常高频"},
			{ID: "u2", Order: 2, Label: "校园动作"},
		},
		Words: []catalog.VocabWord{
			{ID: "w1", Word: "apple", Phonetic: "/ˈæpl/", POS: "n.", Zh: "苹果", UnitID: "u1", UnitOrder: 1, Example: "I eat an apple.", ExampleZh: "我吃一个苹果。"},
			{ID: "w2", Word: "banana", Phonetic: "/bəˈnɑːnə/", POS: "n.", Zh: "香蕉", UnitID: "u1", UnitOrder: 1, Example: "The banana is yellow.", ExampleZh: "香蕉是黄色的。"},
			{ID: "w3", Word: "orange", Phonetic: "/ˈɒrɪndʒ/", POS: "n.", Zh: "橙子", UnitID: "u1", UnitOrder: 1},
			{ID: "w4", Word: "grape", Phonetic: "/ɡreɪp/", POS: "n.", Zh: "葡萄", UnitID: "u1", UnitOrder: 1},
			{ID: "w5", Word: "Sunday", Phonetic: "/ˈsʌndeɪ/", POS: "n.", Zh: "星期日", UnitID: "u2", UnitOrder: 2},
			{ID: "w6", Word: "Monday", Phonetic: "/ˈmʌndeɪ/", POS: "n.", Zh: "星期一", UnitID: "u2", UnitOrder: 2},
		},
	}

	g5Math := catalog.QuizQuestion{
		ID: "g5b_math_only", Region: "shenzhen", Grade: "g5", Term: "b", Subject: "math",
		Difficulty: "easy", Type: "fill_number", MinThinkSec: 2, Prompt: "1+1=?", Answer: "2", Explanation: "2", Enabled: true,
	}
	vEnZh := catalog.QuizQuestion{
		ID: "v_u1_enzh", Region: "shenzhen", Grade: "all", Term: "all", Subject: "english_vocab",
		UnitID: "u1", UnitOrder: 1, Difficulty: "easy", Type: "choice", MinThinkSec: 2,
		Prompt: "英译中", Explanation: "解析", Enabled: true,
		Template: &catalog.QuizTemplate{Kind: "vocab_en_to_zh", Params: map[string]int{"unitOrder": 1}},
	}
	vZhEn := catalog.QuizQuestion{
		ID: "v_u1_zhen", Region: "shenzhen", Grade: "all", Term: "all", Subject: "english_vocab",
		UnitID: "u1", UnitOrder: 1, Difficulty: "easy", Type: "choice", MinThinkSec: 2,
		Prompt: "中译英", Explanation: "解析", Enabled: true,
		Template: &catalog.QuizTemplate{Kind: "vocab_zh_to_en", Params: map[string]int{"unitOrder": 1}},
	}
	vOrder := catalog.QuizQuestion{
		ID: "v_u2_ord", Region: "shenzhen", Grade: "all", Term: "all", Subject: "english_vocab",
		UnitID: "u2", UnitOrder: 2, Difficulty: "medium", Type: "order_tokens", MinThinkSec: 2,
		Prompt: "拼词排序", Explanation: "解析", Enabled: true,
		Template: &catalog.QuizTemplate{Kind: "vocab_spell_order", Params: map[string]int{"unitOrder": 2}},
	}
	vSpell := catalog.QuizQuestion{
		ID: "v_u1_spell", Region: "shenzhen", Grade: "all", Term: "all", Subject: "english_vocab",
		UnitID: "u1", UnitOrder: 1, Difficulty: "hard", Type: "fill_text", MinThinkSec: 2,
		Prompt: "拼写", Explanation: "解析", Enabled: true,
		Template: &catalog.QuizTemplate{Kind: "vocab_spell_en", Params: map[string]int{"unitOrder": 1}},
	}
	gGram := catalog.QuizQuestion{
		ID: "gram_u1", Region: "shenzhen", Grade: "all", Term: "all", Subject: "english_grammar",
		UnitID: "gr1", UnitOrder: 1, Difficulty: "easy", Type: "choice", MinThinkSec: 2,
		Prompt: "She ___ happy.", Options: []string{"is", "are"}, Answer: "is", Explanation: "三单用is", Enabled: true,
	}

	env := setupCrossGradeAndVocabEnv(t, []catalog.QuizQuestion{g5Math, vEnZh, vZhEn, vOrder, vSpell, gGram}, vocab)

	// 1. subject="all" 必须排除所有 grade="all" 专项题
	for i := 0; i < 4; i++ {
		q, err := env.quizSvc.NextQuestion(env.ctx, env.user, "all")
		if err != nil {
			t.Fatalf("NextQuestion all: %v", err)
		}
		if q.Grade == "all" || q.QuestionKey != "g5b_math_only" {
			t.Fatalf("expected subject=all to exclude cross-grade questions, got %+v", q)
		}
	}

	// 2. unitProgress["all:english_vocab"] = 1 必须阻断 unitOrder=2 的 v_u2_ord
	cappedUser, err := env.authSvc.UpdateGrade(env.ctx, env.user.ID, auth.UpdateGradeRequest{
		Grade:        "g5",
		Term:         "b",
		UnitProgress: map[string]int{"all:english_vocab": 1},
	})
	if err != nil {
		t.Fatalf("UpdateGrade: %v", err)
	}
	for i := 0; i < 6; i++ {
		q, err := env.quizSvc.NextQuestion(env.ctx, cappedUser, "english_vocab")
		if err != nil {
			t.Fatalf("NextQuestion vocab capped: %v", err)
		}
		if q.UnitOrder > 1 || q.Term != "all" || !strings.Contains(q.CurriculumTag, "全年级专项") {
			t.Fatalf("unexpected capped vocab payload: %+v", q)
		}
	}

	// 3. 验证 4 种 vocab_* 渲染不泄密且能完整判题写入 vocab_word_state
	snap := env.catStore.Snapshot()
	wApple := vocab.Words[0]
	rEnZh, err := RenderVocabQuestion(vEnZh, snap, &wApple)
	if err != nil || strings.Contains(rEnZh.Prompt, wApple.Zh) || len(rEnZh.Options) != 4 || !strings.Contains(rEnZh.Explanation, "I eat an apple.") {
		t.Fatalf("unexpected vocab_en_to_zh render: err=%v r=%+v", err, rEnZh)
	}
	rZhEn, err := RenderVocabQuestion(vZhEn, snap, &wApple)
	if err != nil || strings.Contains(rZhEn.Prompt, wApple.Word) || len(rZhEn.Options) != 4 {
		t.Fatalf("unexpected vocab_zh_to_en render: err=%v r=%+v", err, rZhEn)
	}
	wSunday := vocab.Words[4]
	rOrder, err := RenderVocabQuestion(vOrder, snap, &wSunday)
	if err != nil || len(rOrder.ExpectedTokens) != 6 || rOrder.ExpectedTokens[0] != "S" || len(rOrder.Tokens) != 8 {
		t.Fatalf("unexpected vocab_spell_order render (proper noun casing + 2 distractors): err=%v r=%+v", err, rOrder)
	}
	rSpell, err := RenderVocabQuestion(vSpell, snap, &wApple)
	if err != nil || !strings.Contains(rSpell.Prompt, "a _ _ _ _") || strings.Contains(strings.ToLower(rSpell.Prompt), "apple") {
		t.Fatalf("unexpected vocab_spell_en render: err=%v r=%+v", err, rSpell)
	}

	// 4. 提交 2 次正确答题（经过足够思考时间），校验 vocab_word_state 与 GET /api/vocab/overview?unit=1
	qNext, err := env.quizSvc.NextQuestion(env.ctx, cappedUser, "english_vocab")
	if err != nil {
		t.Fatalf("NextQuestion vocab: %v", err)
	}
	meta := env.attemptMeta(qNext.InstanceID)
	if meta.WordID == "" {
		t.Fatal("expected attemptMeta.WordID populated for vocab question")
	}
	*env.now = env.now.Add(5 * time.Second)
	subRes, err := env.quizSvc.SubmitAnswer(env.ctx, cappedUser, env.buildSubmit(*qNext, true))
	if err != nil || subRes.Verdict != "correct" {
		t.Fatalf("submit vocab failed: err=%v res=%+v", err, subRes)
	}

	// 再模拟纯学错题与奖励错题同时在队列中：M1 验证 GetState / 奖励模式只统计奖励模式待重练数，M2 验证 vocab 模板 ID 不进入 quiz_wrong_queue 也不被 GetState 计入
	_, _ = env.quizSvc.sqlDB.ExecContext(env.ctx, `
		INSERT INTO quiz_wrong_queue (user_id, question_id, subject, due_after_n_questions, remaining_gap, requeued_count, created_at)
		VALUES
			(?, 'v_u1_enzh', 'english_vocab', 0, 0, 1, ?),
			(?, 'gram_u1', 'english_grammar', 0, 0, 1, ?),
			(?, 'g5b_math_only', 'math', 0, 0, 1, ?)
	`, env.user.ID, env.now.UnixMilli(), env.user.ID, env.now.UnixMilli(), env.user.ID, env.now.UnixMilli())
	st, err := env.quizSvc.GetState(env.ctx, cappedUser)
	if err != nil || st.PendingRetryCount != 1 {
		t.Fatalf("expected rewarded GetState PendingRetryCount=1 (excluding pure-study/vocab), st=%+v err=%v", st, err)
	}
	// M2：切换 english_vocab 取题应自动清理遗留 vocab_* quiz_wrong_queue 行，且返回 attemptNo=1
	qVocabRetryCheck, err := env.quizSvc.NextQuestion(env.ctx, cappedUser, "english_vocab")
	if err != nil {
		t.Fatalf("NextQuestion english_vocab: %v", err)
	}
	if qVocabRetryCheck.IsRetry || qVocabRetryCheck.AttemptNo != 1 || qVocabRetryCheck.Session.PendingRetryCount != 0 {
		t.Fatalf("expected vocab template never retried via quiz_wrong_queue, got %+v", qVocabRetryCheck)
	}
	var legacyVocabCnt int
	_ = env.quizSvc.sqlDB.QueryRow(`SELECT COUNT(1) FROM quiz_wrong_queue WHERE user_id = ? AND question_id = 'v_u1_enzh'`, env.user.ID).Scan(&legacyVocabCnt)
	if legacyVocabCnt != 0 {
		t.Fatalf("expected stale vocab template row deleted from quiz_wrong_queue, got cnt=%d", legacyVocabCnt)
	}

	// HTTP /api/vocab/overview?unit=999 应返回 400
	recBadUnit := env.doReq(http.MethodGet, "/api/vocab/overview?unit=999", nil)
	if recBadUnit.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 on /api/vocab/overview?unit=999, got %d", recBadUnit.Code)
	}
	recUnknownUnit := env.doReq(http.MethodGet, "/api/vocab/overview?unit=50", nil)
	if recUnknownUnit.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 on unknown vocab unit=50, got %d", recUnknownUnit.Code)
	}

	// HTTP /api/vocab/overview?unit=1
	recOv := env.doReq(http.MethodGet, "/api/vocab/overview?unit=1", nil)
	if recOv.Code != http.StatusOK {
		t.Fatalf("expected 200 on /api/vocab/overview?unit=1, got %d: %s", recOv.Code, recOv.Body.String())
	}
	var ov VocabOverview
	if err := json.Unmarshal(recOv.Body.Bytes(), &ov); err != nil {
		t.Fatal(err)
	}
	if ov.TotalWords != 6 || ov.LearnedWords != 1 || len(ov.Units) != 2 || len(ov.Words) != 4 {
		t.Fatalf("unexpected vocab overview: %+v", ov)
	}
	foundSeen := false
	for _, w := range ov.Words {
		if w.ID == meta.WordID && w.TimesSeen == 1 && w.TimesCorrect == 1 {
			foundSeen = true
		}
	}
	if !foundSeen {
		t.Fatalf("expected wordId=%q to show timesSeen=1 timesCorrect=1 in overview, words=%+v", meta.WordID, ov.Words)
	}

	// 未鉴权请求 /api/vocab/overview 应返回 401
	recUnauth := httptest.NewRecorder()
	env.mux.ServeHTTP(recUnauth, httptest.NewRequest(http.MethodGet, "/api/vocab/overview", nil))
	if recUnauth.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 for unauth /api/vocab/overview, got %d", recUnauth.Code)
	}
}

func TestNoRewardPureStudySubjects(t *testing.T) {
	vocab := &catalog.VocabFile{
		SchemaVersion: "1.0.0",
		Units:         []catalog.VocabUnitDef{{ID: "u1", Order: 1, Label: "基础1"}},
		Words: []catalog.VocabWord{
			{ID: "w1", Word: "cat", POS: "n.", Zh: "猫", UnitID: "u1", UnitOrder: 1},
			{ID: "w2", Word: "dog", POS: "n.", Zh: "狗", UnitID: "u1", UnitOrder: 1},
			{ID: "w3", Word: "bird", POS: "n.", Zh: "鸟", UnitID: "u1", UnitOrder: 1},
			{ID: "w4", Word: "fish", POS: "n.", Zh: "鱼", UnitID: "u1", UnitOrder: 1},
		},
	}
	vQ := catalog.QuizQuestion{
		ID: "pure_v1", Region: "shenzhen", Grade: "all", Term: "all", Subject: "english_vocab",
		UnitID: "u1", UnitOrder: 1, Difficulty: "easy", Type: "choice", MinThinkSec: 2,
		Prompt: "p", Explanation: "e", Enabled: true,
		Template: &catalog.QuizTemplate{Kind: "vocab_en_to_zh", Params: map[string]int{"unitOrder": 1}},
	}
	gQ := catalog.QuizQuestion{
		ID: "pure_g1", Region: "shenzhen", Grade: "all", Term: "all", Subject: "english_grammar",
		UnitID: "gr1", UnitOrder: 1, Difficulty: "easy", Type: "choice", MinThinkSec: 2,
		Prompt: "He ___ happy.", Options: []string{"is", "are"}, Answer: "is", Explanation: "三单用 is", Enabled: true,
	}
	mathQ := catalog.QuizQuestion{
		ID: "rew_m1", Region: "shenzhen", Grade: "g5", Term: "b", Subject: "math",
		Difficulty: "easy", Type: "fill_number", MinThinkSec: 2, Prompt: "2+2=?", Answer: "4", Explanation: "4", Enabled: true,
	}
	env := setupCrossGradeAndVocabEnv(t, []catalog.QuizQuestion{vQ, gQ, mathQ}, vocab)

	var beforeCredits, beforeAlloy, beforeFuel, beforeProg int
	if err := env.quizSvc.sqlDB.QueryRow(`SELECT credits, alloy, battle_fuel, battle_fuel_progress FROM wallets WHERE user_id = ?`, env.user.ID).Scan(&beforeCredits, &beforeAlloy, &beforeFuel, &beforeProg); err != nil {
		t.Fatal(err)
	}

	// 连续答对 6 题纯学（英语词汇 + 英语语法），不得发奖/燃料/宝箱、不得增加 DailyAnsweredCount 或 RoundProgress
	for i := 0; i < 6; i++ {
		sub := "english_vocab"
		if i%2 == 1 {
			sub = "english_grammar"
		}
		q, err := env.quizSvc.NextQuestion(env.ctx, env.user, sub)
		if err != nil {
			t.Fatalf("NextQuestion %s: %v", sub, err)
		}
		if q.RewardEnabled {
			t.Fatalf("expected RewardEnabled=false for %s", sub)
		}
		*env.now = env.now.Add(5 * time.Second)
		res, err := env.quizSvc.SubmitAnswer(env.ctx, env.user, env.buildSubmit(*q, true))
		if err != nil {
			t.Fatalf("SubmitAnswer %s: %v", sub, err)
		}
		if res.RewardEnabled || res.Verdict != "correct" {
			t.Fatalf("expected pure-study correct with RewardEnabled=false, got %+v", res)
		}
		if res.Reward.Credits != 0 || res.Reward.Alloys != 0 || res.Reward.Tickets != 0 || res.Reward.BattleFuel != 0 || res.ChestReward != nil {
			t.Fatalf("pure-study must grant zero reward/chest, got %+v", res)
		}
		if res.Session.DailyAnsweredCount != 0 || res.Session.RoundProgress != 0 || res.Session.Streak != 0 {
			t.Fatalf("pure-study must not mutate daily/round/streak, got %+v", res.Session)
		}
	}

	var afterCredits, afterAlloy, afterFuel, afterProg, chestCnt, ledgerCnt int
	_ = env.quizSvc.sqlDB.QueryRow(`SELECT credits, alloy, battle_fuel, battle_fuel_progress FROM wallets WHERE user_id = ?`, env.user.ID).Scan(&afterCredits, &afterAlloy, &afterFuel, &afterProg)
	_ = env.quizSvc.sqlDB.QueryRow(`SELECT COUNT(1) FROM supply_chests WHERE user_id = ?`, env.user.ID).Scan(&chestCnt)
	_ = env.quizSvc.sqlDB.QueryRow(`SELECT COUNT(1) FROM currency_ledger WHERE user_id = ? AND reason IN ('quiz_answer','quiz_charge')`, env.user.ID).Scan(&ledgerCnt)
	if afterCredits != beforeCredits || afterAlloy != beforeAlloy || afterFuel != beforeFuel || afterProg != beforeProg || chestCnt != 0 || ledgerCnt != 0 {
		t.Fatalf("pure-study leaked wallet/chest/ledger mutations: credits=%d->%d alloy=%d->%d fuel=%d->%d prog=%d->%d chests=%d ledger=%d",
			beforeCredits, afterCredits, beforeAlloy, afterAlloy, beforeFuel, afterFuel, beforeProg, afterProg, chestCnt, ledgerCnt)
	}

	// 答错一题语法题：仍应进入错题回炉队列且不污染数学的下一题或奖励模式的 PendingRetryCount
	qWrong, err := env.quizSvc.NextQuestion(env.ctx, env.user, "english_grammar")
	if err != nil {
		t.Fatal(err)
	}
	*env.now = env.now.Add(5 * time.Second)
	resWrong, err := env.quizSvc.SubmitAnswer(env.ctx, env.user, env.buildSubmit(*qWrong, false))
	if err != nil || resWrong.Verdict != "wrong" {
		t.Fatalf("expected grammar wrong verdict, err=%v res=%+v", err, resWrong)
	}
	if resWrong.Session.PendingRetryCount != 1 {
		t.Fatalf("expected grammar pure-study PendingRetryCount=1, got %+v", resWrong.Session)
	}
	// M1: 奖励模式 GetState 与 math 下题不得统计纯学语法错题
	stRew, err := env.quizSvc.GetState(env.ctx, env.user)
	if err != nil || stRew.PendingRetryCount != 0 {
		t.Fatalf("expected rewarded GetState PendingRetryCount=0, got st=%+v err=%v", stRew, err)
	}
	var gqCnt, mastery, srDays int
	_ = env.quizSvc.sqlDB.QueryRow(`SELECT COUNT(1) FROM quiz_wrong_queue WHERE user_id = ? AND question_id = 'pure_g1'`, env.user.ID).Scan(&gqCnt)
	_ = env.quizSvc.sqlDB.QueryRow(`SELECT mastery_level, sr_interval_days FROM quiz_questions_state WHERE user_id = ? AND question_id = 'pure_g1'`, env.user.ID).Scan(&mastery, &srDays)
	if gqCnt != 1 || mastery != 1 || srDays != 0 {
		t.Fatalf("expected pure_g1 queued & decayed from 3 -> 1 with sr_interval_days=0, gqCnt=%d mastery=%d srDays=%d", gqCnt, mastery, srDays)
	}
	// 点击数学时绝不会弹出语法错题
	_, _ = env.quizSvc.sqlDB.Exec(`UPDATE quiz_wrong_queue SET remaining_gap = 0 WHERE user_id = ?`, env.user.ID)
	qMath, err := env.quizSvc.NextQuestion(env.ctx, env.user, "math")
	if err != nil || qMath.QuestionKey != "rew_m1" || !qMath.RewardEnabled || qMath.Session.PendingRetryCount != 0 {
		t.Fatalf("expected math tab to serve rewarded rew_m1 without pure-study retry leak, err=%v q=%+v", err, qMath)
	}
	// M2: 答错 vocab_en_to_zh 后不得写入 quiz_wrong_queue，且下一次新词答对依然按首答推进 1d->3d 曲线
	qVWrong, err := env.quizSvc.NextQuestion(env.ctx, env.user, "english_vocab")
	if err != nil {
		t.Fatal(err)
	}
	*env.now = env.now.Add(5 * time.Second)
	resVWrong, err := env.quizSvc.SubmitAnswer(env.ctx, env.user, env.buildSubmit(*qVWrong, false))
	if err != nil || resVWrong.Verdict != "wrong" {
		t.Fatalf("expected vocab wrong verdict, err=%v res=%+v", err, resVWrong)
	}
	var vQueueCnt int
	_ = env.quizSvc.sqlDB.QueryRow(`SELECT COUNT(1) FROM quiz_wrong_queue WHERE user_id = ? AND question_id = 'pure_v1'`, env.user.ID).Scan(&vQueueCnt)
	if vQueueCnt != 0 {
		t.Fatalf("vocab template must NEVER be queued in quiz_wrong_queue, got cnt=%d", vQueueCnt)
	}
}

func TestEbbinghausAndWeakTagScheduling(t *testing.T) {
	// 1. 直接检验艾宾浩斯间隔序列 1 -> 3 -> 7 -> 15 -> 30 天及答错衰减 2 档
	now0 := int64(1_700_000_000_000)
	wantDays := []int{1, 3, 7, 15, 30}
	m := 0
	for i, wantD := range wantDays {
		nextM, days, nextAt := computeNextEbbinghausState(m, "correct", 1, now0)
		wantM := i + 1
		if nextM != wantM || days != wantD || nextAt != now0+int64(wantD)*ebbinghausDayMs {
			t.Fatalf("step %d: got (m=%d,d=%d,at=%d) want (%d,%d,%d)", i, nextM, days, nextAt, wantM, wantD, now0+int64(wantD)*ebbinghausDayMs)
		}
		m = nextM
	}
	// 重试答对保持至少 1 且安排 1 天后复习
	rm, rd, rat := computeNextEbbinghausState(0, "correct", 2, now0)
	if rm != 1 || rd != 1 || rat != now0+ebbinghausDayMs {
		t.Fatalf("retry correct unexpected: (%d,%d,%d)", rm, rd, rat)
	}
	// 从 mastery=4 答错应衰减为 2 并立即到期
	dm, dd, dat := computeNextEbbinghausState(4, "wrong", 1, now0)
	if dm != 2 || dd != 0 || dat != now0 {
		t.Fatalf("wrong decay from 4 unexpected: (%d,%d,%d)", dm, dd, dat)
	}

	// 2. 弱标签提权 + 未到期已掌握题延后 + 推进时钟 +1d 后到期复习回流
	qA1 := v7Q("tag_a_1", "math", "fill_number")
	qA1.UnitOrder = 1
	qA1.Answer = "10"
	qA1.Tags = []string{"fraction"}

	qA2 := v7Q("tag_a_2", "math", "fill_number")
	qA2.UnitOrder = 1
	qA2.Answer = "20"
	qA2.Tags = []string{"fraction"}

	qB1 := v7Q("tag_b_1", "math", "fill_number")
	qB1.UnitOrder = 1
	qB1.Answer = "30"
	qB1.Tags = []string{"geometry"}

	env := setupV7FixtureEnv(t, []catalog.QuizQuestion{qA1, qA2, qB1})

	// 标记 tag_a_1 曾答错且 mastery=0（形成 fraction 薄弱标签），同时标记 tag_b_1 已掌握且 3 天后才到期
	t0 := env.now.UnixMilli()
	_, err := env.quizSvc.sqlDB.Exec(`
		INSERT INTO quiz_questions_state (user_id, question_id, times_seen, times_correct, first_try_correct, last_seen_at, last_wrong_at, mastery_level, next_review_at, sr_interval_days)
		VALUES
			(?, 'tag_a_1', 1, 0, 0, ?, ?, 0, ?, 0),
			(?, 'tag_b_1', 2, 2, 2, ?, 0, 2, ?, 3)
	`, env.user.ID, t0, t0, t0, env.user.ID, t0, t0+3*ebbinghausDayMs)
	if err != nil {
		t.Fatal(err)
	}
	// 将 tag_a_1 记入最近提交列表，迫使选新题时必须挑选 tag_a_2（弱标签兄弟）而非 tag_b_1
	_, err = env.quizSvc.sqlDB.Exec(`
		INSERT INTO quiz_attempts (id, user_id, question_id, grade, subject, difficulty, question_type, prompt_rendered, expected_answer, explanation_rendered, issued_at_ms, submitted_at_ms, status, created_at)
		VALUES ('att_recent_a1', ?, 'tag_a_1', 'g5', 'math', 'medium', 'fill_number', 'p', '10', 'e', ?, ?, 'wrong', ?)
	`, env.user.ID, t0, t0, t0)
	if err != nil {
		t.Fatal(err)
	}

	pickedWeak, err := env.quizSvc.NextQuestion(env.ctx, env.user, "math")
	if err != nil {
		t.Fatal(err)
	}
	if pickedWeak.QuestionKey != "tag_a_2" {
		t.Fatalf("expected weak-tag sibling tag_a_2 boosted ahead of mastered tag_b_1, got %s", pickedWeak.QuestionKey)
	}

	// 将所有 3 题设为已掌握：tag_a_1=1d, tag_a_2=7d, tag_b_1=15d；推进时钟 +25h 后必须优先回流到期的 tag_a_1
	_, _ = env.quizSvc.sqlDB.Exec(`
		INSERT INTO quiz_questions_state (user_id, question_id, times_seen, times_correct, first_try_correct, last_seen_at, last_wrong_at, mastery_level, next_review_at, sr_interval_days)
		VALUES (?, 'tag_a_2', 1, 1, 1, ?, 0, 3, ?, 7)
		ON CONFLICT(user_id, question_id) DO UPDATE SET mastery_level=3, next_review_at=excluded.next_review_at, sr_interval_days=7
	`, env.user.ID, t0, t0+7*ebbinghausDayMs)
	_, _ = env.quizSvc.sqlDB.Exec(`UPDATE quiz_questions_state SET mastery_level=1, next_review_at=?, sr_interval_days=1 WHERE user_id=? AND question_id='tag_a_1'`, t0+ebbinghausDayMs, env.user.ID)
	_, _ = env.quizSvc.sqlDB.Exec(`UPDATE quiz_questions_state SET mastery_level=4, next_review_at=?, sr_interval_days=15 WHERE user_id=? AND question_id='tag_b_1'`, t0+15*ebbinghausDayMs, env.user.ID)

	*env.now = env.now.Add(25 * time.Hour)
	pickedDue, err := env.quizSvc.NextQuestion(env.ctx, env.user, "math")
	if err != nil {
		t.Fatal(err)
	}
	if pickedDue.QuestionKey != "tag_a_1" {
		t.Fatalf("expected overdue Ebbinghaus review tag_a_1 after +25h, got %s", pickedDue.QuestionKey)
	}
}

func TestBalanceOverhaulFuelCapDiffAndMinThink(t *testing.T) {
	qMathHardTF := v7Q("bal_math_hard_tf", "math", "true_false")
	qMathHardTF.Difficulty = "hard"
	qMathHardTF.MinThinkSec = 1.0 // lower than config floor 5.5s
	qMathHardTF.UnitOrder = 1
	qMathHardTF.Options = []string{"正确", "错误"}
	qMathHardTF.Answer = "正确"

	qEnEasy := v7Q("bal_en_easy", "english", "choice")
	qEnEasy.Difficulty = "easy"
	qEnEasy.MinThinkSec = 1.0
	qEnEasy.UnitOrder = 1
	qEnEasy.Options = []string{"A", "B"}
	qEnEasy.Answer = "A"

	env := setupV7FixtureEnv(t, []catalog.QuizQuestion{qMathHardTF, qEnEasy})

	// 1. minThinkSec floor enforced: math hard >= 5500ms
	picked, err := env.quizSvc.NextQuestion(env.ctx, env.user, "math")
	if err != nil {
		t.Fatal(err)
	}
	if picked.MinThinkMs < 5500 {
		t.Fatalf("expected math hard minThinkMs floor >= 5500, got %d", picked.MinThinkMs)
	}

	// 2. Submit after 6s -> math(1.25) * true_false(0.75) * hard(150/11) = 141/10, fuelPoints=round(3*1.25*0.75)=3/10
	*env.now = env.now.Add(6 * time.Second)
	res, err := env.quizSvc.SubmitAnswer(env.ctx, env.user, env.buildSubmit(*picked, true))
	if err != nil {
		t.Fatal(err)
	}
	if res.Verdict != "correct" {
		t.Fatalf("expected correct verdict, got %+v", res)
	}
	if res.Reward.Credits != 141 || res.Reward.Alloys != 10 {
		t.Fatalf("expected math hard TF credits=141 alloys=10, got %+v", res.Reward)
	}
	if res.Wallet.BattleFuelProgress != 3 || res.Wallet.QuestionsPerBattle != 10 {
		t.Fatalf("expected fuelProgress=3/10, got %d/%d", res.Wallet.BattleFuelProgress, res.Wallet.QuestionsPerBattle)
	}
	var rm1 float64
	if err := env.quizSvc.sqlDB.QueryRow(`SELECT reward_multiplier FROM quiz_attempts WHERE id = ?`, picked.InstanceID).Scan(&rm1); err != nil {
		t.Fatal(err)
	}
	if math.Abs(rm1-0.9375) > 1e-9 {
		t.Fatalf("expected Q1 reward_multiplier=0.9375, got %v", rm1)
	}

	// 3. Per-subject daily full cap (15): update existing row for today -> math shows DailyRewardMult=0.5 while english stays 1.0
	_, err = env.quizSvc.sqlDB.Exec(`
		UPDATE user_daily_quiz SET answered_count = 15, recent_fast_json = '{"subjectAnswered":{"math":15}}' WHERE user_id = ?
	`, env.user.ID)
	if err != nil {
		t.Fatal(err)
	}
	pickedEn, err := env.quizSvc.NextQuestion(env.ctx, env.user, "english")
	if err != nil {
		t.Fatal(err)
	}
	if pickedEn.Session.DailyRewardMult != 1.0 {
		t.Fatalf("expected uncapped english DailyRewardMult=1.0, got %v", pickedEn.Session.DailyRewardMult)
	}
	picked2, err := env.quizSvc.NextQuestion(env.ctx, env.user, "math")
	if err != nil {
		t.Fatal(err)
	}
	if picked2.Session.DailyRewardMult != 0.5 {
		t.Fatalf("expected capped math DailyRewardMult=0.5, got %v", picked2.Session.DailyRewardMult)
	}
	*env.now = env.now.Add(6 * time.Second)
	res2, err := env.quizSvc.SubmitAnswer(env.ctx, env.user, env.buildSubmit(*picked2, true))
	if err != nil {
		t.Fatal(err)
	}
	if res2.Reward.Credits != 70 || res2.Reward.Alloys != 5 {
		t.Fatalf("expected per-subject cap half reward (credits=70 alloys=5) on 16th math Q, got %+v (prev=%+v)", res2.Reward, res.Reward)
	}
	if res2.Wallet.BattleFuelProgress != 4 { // 3 + floor(3/2)=1 => 4
		t.Fatalf("expected half fuel points (+1 -> 4/10) when math hard TF subject capped, got %d/%d",
			res2.Wallet.BattleFuelProgress, res2.Wallet.QuestionsPerBattle)
	}
	var rm2 float64
	if err := env.quizSvc.sqlDB.QueryRow(`SELECT reward_multiplier FROM quiz_attempts WHERE id = ?`, picked2.InstanceID).Scan(&rm2); err != nil {
		t.Fatal(err)
	}
	if math.Abs(rm2-0.46875) > 1e-9 {
		t.Fatalf("expected Q2 reward_multiplier=0.46875, got %v", rm2)
	}
}

func setupV7FixtureEnvWithProgMutator(t *testing.T, questions []catalog.QuizQuestion, mutateProg func(*catalog.ProgressionFile)) *quizTestEnv {
	t.Helper()
	ctx := context.Background()
	srcData := filepath.Join("..", "..", "..", "data")
	tmpData := t.TempDir()
	for _, name := range []string{"mechas.json", "skills.json", "gacha_pools.json", "progression.json"} {
		raw, err := os.ReadFile(filepath.Join(srcData, name))
		if err != nil {
			t.Fatalf("read %s: %v", name, err)
		}
		if name == "progression.json" && mutateProg != nil {
			var pf catalog.ProgressionFile
			if err := json.Unmarshal(raw, &pf); err != nil {
				t.Fatalf("unmarshal progression.json: %v", err)
			}
			mutateProg(&pf)
			raw, err = json.MarshalIndent(pf, "", "  ")
			if err != nil {
				t.Fatalf("marshal mutated progression.json: %v", err)
			}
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
	sqlDB, err := db.Open(ctx, filepath.Join(t.TempDir(), "v7mut.db"))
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
		Username: "v7_mut_student",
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

func assertWalletMatchesLedger(t *testing.T, env *quizTestEnv) {
	t.Helper()
	var credits, alloys, crystals, tickets, fuel int
	if err := env.quizSvc.sqlDB.QueryRow(`
		SELECT credits, alloy, crystals, tickets, battle_fuel FROM wallets WHERE user_id = ?
	`, env.user.ID).Scan(&credits, &alloys, &crystals, &tickets, &fuel); err != nil {
		t.Fatal(err)
	}
	want := map[string]int{
		"credits":     credits,
		"alloy":       alloys,
		"crystals":    crystals,
		"tickets":     tickets,
		"battle_fuel": fuel,
	}
	for cur, got := range want {
		var sum int
		if err := env.quizSvc.sqlDB.QueryRow(`
			SELECT COALESCE(SUM(delta), 0) FROM currency_ledger WHERE user_id = ? AND currency = ?
		`, env.user.ID, cur).Scan(&sum); err != nil {
			t.Fatal(err)
		}
		if sum != got {
			t.Fatalf("ledger invariant violated for %s: wallet=%d ledger_sum=%d", cur, got, sum)
		}
	}
}

func TestReviewFixesHalfMultZeroAndLegacyRoundDiff(t *testing.T) {
	qMathHardTF := v7Q("hm_math_hard_tf", "math", "true_false")
	qMathHardTF.Difficulty = "hard"
	qMathHardTF.UnitOrder = 1
	qMathHardTF.Options = []string{"正确", "错误"}
	qMathHardTF.Answer = "正确"

	qEnMed := v7Q("hm_en_med", "english", "fill_text")
	qEnMed.Difficulty = "medium"
	qEnMed.UnitOrder = 1
	qEnMed.Answer = "star"

	env := setupV7FixtureEnvWithProgMutator(t, []catalog.QuizQuestion{qMathHardTF, qEnMed}, func(pf *catalog.ProgressionFile) {
		hardOff := false
		pf.Quiz.DailyEyeCareCap.HardLimitEnabled = &hardOff
		pf.Quiz.DailyEyeCareCap.HalfRewardMultiplier = 0
		pf.Quiz.DailyEyeCareCap.OverCapMultiplier = 0.2
	})

	// 1. HalfRewardMultiplier = 0 时，46+ 题的 0.2x 绝不可被错误抬升至 0.5x
	_, err := env.quizSvc.GetState(env.ctx, env.user)
	if err != nil {
		t.Fatal(err)
	}
	dayKey := shanghaiDayKey(*env.now, "Asia/Shanghai")
	if _, err := env.quizSvc.sqlDB.Exec(`
		UPDATE user_daily_quiz
		SET answered_count = 45, current_set_progress = 4, current_set_first_try_correct = 4,
		    recent_fast_json = '{"roundSlots":["correct","correct","correct","correct","pending"],"roundDiffSum":12,"subjectAnswered":{"math":45}}'
		WHERE user_id = ? AND day_key = ?
	`, env.user.ID, dayKey); err != nil {
		t.Fatal(err)
	}
	q46, err := env.quizSvc.NextQuestion(env.ctx, env.user, "math")
	if err != nil {
		t.Fatal(err)
	}
	if math.Abs(q46.Session.DailyRewardMult-0.2) > 1e-9 {
		t.Fatalf("expected 46th Q DailyRewardMult=0.2 even with HalfRewardMultiplier=0, got %v", q46.Session.DailyRewardMult)
	}
	*env.now = env.now.Add(10 * time.Second)
	r46, err := env.quizSvc.SubmitAnswer(env.ctx, env.user, env.buildSubmit(*q46, true))
	if err != nil {
		t.Fatal(err)
	}
	// 150 * 1.25 * 0.75 * 0.2 = 28.125 -> 28；11 * 1.25 * 0.75 * 0.2 = 2.0625 -> 2
	if r46.Reward.Credits != 28 || r46.Reward.Alloys != 2 {
		t.Fatalf("expected 46th Q over-cap reward credits=28 alloys=2, got %+v", r46.Reward)
	}
	var rm46 float64
	if err := env.quizSvc.sqlDB.QueryRow(`SELECT reward_multiplier FROM quiz_attempts WHERE id = ?`, q46.InstanceID).Scan(&rm46); err != nil {
		t.Fatal(err)
	}
	if math.Abs(rm46-0.1875) > 1e-9 {
		t.Fatalf("expected 46th Q reward_multiplier=0.1875, got %v", rm46)
	}
	if r46.ChestReward == nil || r46.ChestReward.Tickets != 0 || r46.ChestReward.Crystals != 0 {
		t.Fatalf("expected 46th Q chest tickets=0 crystals=0, got %+v", r46.ChestReward)
	}

	// 2. 31~45 题整券折算 160 晶核/券再乘 halfMult=0.5：(40 + 160) * 0.5 = 100
	if _, err := env.quizSvc.sqlDB.Exec(`
		UPDATE user_daily_quiz
		SET answered_count = 30, current_set_progress = 4, current_set_first_try_correct = 4,
		    recent_fast_json = '{"roundSlots":["correct","correct","correct","correct","pending"],"roundDiffSum":8,"subjectAnswered":{"english":5}}'
		WHERE user_id = ? AND day_key = ?
	`, env.user.ID, dayKey); err != nil {
		t.Fatal(err)
	}
	q31, err := env.quizSvc.NextQuestion(env.ctx, env.user, "english")
	if err != nil {
		t.Fatal(err)
	}
	*env.now = env.now.Add(10 * time.Second)
	r31, err := env.quizSvc.SubmitAnswer(env.ctx, env.user, env.buildSubmit(*q31, true))
	if err != nil {
		t.Fatal(err)
	}
	// roundDiffSum=8+2=10 -> 1.0x; (40+160)*0.5=100, credits=130, alloy=9
	if r31.ChestReward == nil || r31.ChestReward.Tickets != 0 || r31.ChestReward.Crystals != 100 || r31.ChestReward.Credits != 130 || r31.ChestReward.Alloys != 9 {
		t.Fatalf("expected 31st Q gold chest tickets=0 crystals=100 credits=130 alloys=9, got %+v", r31.ChestReward)
	}

	// 3. 旧版半轮 roundDiffSum=3 (小于 setSize=5) 应保持 1.0x；精确整数边界 7->0.8x, 8->1.0x, 11->1.0x, 12->1.25x
	cases := []struct {
		name         string
		roundDiffSum int
		wantCredits  int
		wantCrystals int
		wantAlloys   int
	}{
		{"legacy_half_round_3", 3, 260, 40, 18},
		{"easy_upper_7", 7, 208, 32, 14},
		{"normal_lower_8", 8, 260, 40, 18},
		{"normal_upper_11", 11, 260, 40, 18},
		{"hard_lower_12", 12, 325, 50, 23},
	}
	quizCfg := env.catStore.Snapshot().Progression.Quiz
	if err := withImmediateTx(env.ctx, env.quizSvc.sqlDB, func(conn *sql.Conn) error {
		for i, tc := range cases {
			chest, err := createSetSupplyChest(env.ctx, conn, env.user.ID, fmt.Sprintf("set_%d", i), 5, 5, 5, tc.roundDiffSum, 0, quizCfg, env.now.UnixMilli())
			if err != nil {
				return err
			}
			if chest.Tickets != 1 || chest.Credits != tc.wantCredits || chest.Crystals != tc.wantCrystals || chest.Alloys != tc.wantAlloys {
				return fmt.Errorf("%s: got tickets=%d credits=%d crystals=%d alloys=%d, want 1/%d/%d/%d",
					tc.name, chest.Tickets, chest.Credits, chest.Crystals, chest.Alloys, tc.wantCredits, tc.wantCrystals, tc.wantAlloys)
			}
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	assertWalletMatchesLedger(t, env)
}

func TestSingleSubjectCapChestFuelAndNotice(t *testing.T) {
	var qs []catalog.QuizQuestion
	for i := 0; i < 8; i++ {
		q := v7Q(fmt.Sprintf("en_easy_%d", i), "english", "fill_text")
		q.Difficulty = "easy"
		q.UnitOrder = 1
		q.Answer = fmt.Sprintf("word%d", i)
		qs = append(qs, q)
	}
	qMathHard := v7Q("math_hard_ch", "math", "choice")
	qMathHard.Difficulty = "hard"
	qMathHard.UnitOrder = 1
	qMathHard.Options = []string{"10", "20", "30", "40"}
	qMathHard.Answer = "20"
	qs = append(qs, qMathHard)

	env := setupV7FixtureEnv(t, qs)
	_, err := env.quizSvc.GetState(env.ctx, env.user)
	if err != nil {
		t.Fatal(err)
	}
	dayKey := shanghaiDayKey(*env.now, "Asia/Shanghai")

	// 1. 英语已满 15 题，继续刷 6 道 easy 题（第 16~21 题）：燃料按 1/0 交替（偶数+1，奇数+0，均值 0.5）；
	// 第 20 题结算的宝箱 roundSubCappedCount=5 > 0 -> 停产整券并按 160*0.5 折算！
	if _, err := env.quizSvc.sqlDB.Exec(`
		UPDATE user_daily_quiz
		SET answered_count = 15, current_set_progress = 0, current_set_first_try_correct = 0,
		    recent_fast_json = '{"roundSlots":["pending","pending","pending","pending","pending"],"roundDiffSum":0,"roundSubCappedCount":0,"subjectAnswered":{"english":15}}'
		WHERE user_id = ? AND day_key = ?
	`, env.user.ID, dayKey); err != nil {
		t.Fatal(err)
	}
	prevProg := 0
	var gotDeltas []int
	var chest20 *ChestSummary
	for i := 0; i < 6; i++ {
		q, err := env.quizSvc.NextQuestion(env.ctx, env.user, "english")
		if err != nil {
			t.Fatal(err)
		}
		*env.now = env.now.Add(10 * time.Second)
		res, err := env.quizSvc.SubmitAnswer(env.ctx, env.user, env.buildSubmit(*q, true))
		if err != nil {
			t.Fatal(err)
		}
		if res.NoticeMessage == nil || !strings.Contains(*res.NoticeMessage, "换一科练习拿全额奖励更划算哦~") {
			t.Fatalf("expected cross-subject hint notice on correct capped Q%d, got %v", 16+i, res.NoticeMessage)
		}
		gotDeltas = append(gotDeltas, res.Wallet.BattleFuelProgress-prevProg)
		prevProg = res.Wallet.BattleFuelProgress
		if i == 4 {
			chest20 = res.ChestReward
		}
	}
	wantDeltas := []int{1, 0, 1, 0, 1, 0}
	for i := range wantDeltas {
		if gotDeltas[i] != wantDeltas[i] {
			t.Fatalf("easy capped fuel alternation mismatch: got=%v want=%v", gotDeltas, wantDeltas)
		}
	}
	// 5 easy -> diffMult=0.8; crystals=round((round(40*0.8)+160)*0.5)=96; credits=round(round(260*0.8)*0.5)=104; alloy=round(round(18*0.8)*0.5)=7
	if chest20 == nil || chest20.Tickets != 0 || chest20.Crystals != 96 || chest20.Credits != 104 || chest20.Alloys != 7 {
		t.Fatalf("expected sub-capped easy gold chest tickets=0 crystals=96 credits=104 alloys=7, got %+v", chest20)
	}

	// 2. 答错单科超额题时不得附加"换一科练习拿全额奖励更划算哦~"，且 reward_multiplier 必须为 0
	qWrong, err := env.quizSvc.NextQuestion(env.ctx, env.user, "english")
	if err != nil {
		t.Fatal(err)
	}
	*env.now = env.now.Add(10 * time.Second)
	resWrong, err := env.quizSvc.SubmitAnswer(env.ctx, env.user, env.buildSubmit(*qWrong, false))
	if err != nil {
		t.Fatal(err)
	}
	if resWrong.NoticeMessage != nil && strings.Contains(*resWrong.NoticeMessage, "换一科练习拿全额奖励更划算哦~") {
		t.Fatalf("wrong answer must not show cross-subject reward hint, got %q", *resWrong.NoticeMessage)
	}
	var rmWrong float64
	if err := env.quizSvc.sqlDB.QueryRow(`SELECT reward_multiplier FROM quiz_attempts WHERE id = ?`, qWrong.InstanceID).Scan(&rmWrong); err != nil {
		t.Fatal(err)
	}
	if rmWrong != 0 {
		t.Fatalf("expected wrong attempt reward_multiplier=0, got %v", rmWrong)
	}

	// 3. 部分超额轮次（前 4 题未超额，第 5 题超额 -> roundSubCappedCount=1）同样停产整券并折半
	if _, err := env.quizSvc.sqlDB.Exec(`
		UPDATE user_daily_quiz
		SET answered_count = 15, current_set_progress = 4, current_set_first_try_correct = 4,
		    recent_fast_json = '{"roundSlots":["correct","correct","correct","correct","pending"],"roundDiffSum":8,"roundSubCappedCount":0,"subjectAnswered":{"english":15}}'
		WHERE user_id = ? AND day_key = ?
	`, env.user.ID, dayKey); err != nil {
		t.Fatal(err)
	}
	qPart, err := env.quizSvc.NextQuestion(env.ctx, env.user, "english")
	if err != nil {
		t.Fatal(err)
	}
	*env.now = env.now.Add(10 * time.Second)
	resPart, err := env.quizSvc.SubmitAnswer(env.ctx, env.user, env.buildSubmit(*qPart, true))
	if err != nil {
		t.Fatal(err)
	}
	// roundDiffSum = 8+1=9 -> 1.0x; roundSubCappedCount=1 -> tickets=0, crystals=(40+160)*0.5=100
	if resPart.ChestReward == nil || resPart.ChestReward.Tickets != 0 || resPart.ChestReward.Crystals != 100 {
		t.Fatalf("expected partial sub-capped round chest tickets=0 crystals=100, got %+v", resPart.ChestReward)
	}

	// 4. attemptNo == 2 订正燃料减半：math hard choice 未超额 4->2；超额 4->2->1
	if _, err := env.quizSvc.sqlDB.Exec(`
		UPDATE wallets SET battle_fuel_progress = 0 WHERE user_id = ?
	`, env.user.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := env.quizSvc.sqlDB.Exec(`
		UPDATE user_daily_quiz
		SET answered_count = 5, current_set_progress = 0, current_set_first_try_correct = 0,
		    recent_fast_json = '{"roundSlots":["pending","pending","pending","pending","pending"],"subjectAnswered":{"math":2}}'
		WHERE user_id = ? AND day_key = ?
	`, env.user.ID, dayKey); err != nil {
		t.Fatal(err)
	}
	qRetry1, err := env.quizSvc.NextQuestion(env.ctx, env.user, "math")
	if err != nil {
		t.Fatal(err)
	}
	_, _ = env.quizSvc.sqlDB.Exec(`UPDATE quiz_attempts SET attempt_count = 2 WHERE id = ?`, qRetry1.InstanceID)
	*env.now = env.now.Add(10 * time.Second)
	rRetry1, err := env.quizSvc.SubmitAnswer(env.ctx, env.user, env.buildSubmit(*qRetry1, true))
	if err != nil {
		t.Fatal(err)
	}
	if rRetry1.Wallet.BattleFuelProgress != 2 {
		t.Fatalf("expected uncapped math hard choice retry fuel=+2, got %d", rRetry1.Wallet.BattleFuelProgress)
	}

	if _, err := env.quizSvc.sqlDB.Exec(`
		UPDATE user_daily_quiz
		SET answered_count = 16, current_set_progress = 0, current_set_first_try_correct = 0,
		    recent_fast_json = '{"roundSlots":["pending","pending","pending","pending","pending"],"subjectAnswered":{"math":15}}'
		WHERE user_id = ? AND day_key = ?
	`, env.user.ID, dayKey); err != nil {
		t.Fatal(err)
	}
	qRetry2, err := env.quizSvc.NextQuestion(env.ctx, env.user, "math")
	if err != nil {
		t.Fatal(err)
	}
	_, _ = env.quizSvc.sqlDB.Exec(`UPDATE quiz_attempts SET attempt_count = 2 WHERE id = ?`, qRetry2.InstanceID)
	*env.now = env.now.Add(10 * time.Second)
	rRetry2, err := env.quizSvc.SubmitAnswer(env.ctx, env.user, env.buildSubmit(*qRetry2, true))
	if err != nil {
		t.Fatal(err)
	}
	if rRetry2.Wallet.BattleFuelProgress != 3 { // 2 + 1
		t.Fatalf("expected capped math hard choice retry fuel=+1 (total 3), got %d", rRetry2.Wallet.BattleFuelProgress)
	}

	// 5. chargeBattleFuel(points=0) 不得把 0 改为 1
	if err := withImmediateTx(env.ctx, env.quizSvc.sqlDB, func(conn *sql.Conn) error {
		gained, _, err := chargeBattleFuel(env.ctx, conn, env.user.ID, env.catStore.Snapshot().Progression.Rules.NormalizedBattleFuel(), 0, "zero_check", env.now.UnixMilli())
		if err != nil || gained != 0 {
			return fmt.Errorf("expected gained=0 err=nil for points=0, got %d %v", gained, err)
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	var progAfterZero int
	_ = env.quizSvc.sqlDB.QueryRow(`SELECT battle_fuel_progress FROM wallets WHERE user_id = ?`, env.user.ID).Scan(&progAfterZero)
	if progAfterZero != 3 {
		t.Fatalf("chargeBattleFuel(0) mutated fuel progress from 3 to %d", progAfterZero)
	}

	assertWalletMatchesLedger(t, env)
}

func TestPerSubjectStreakDowngradeAndSoftTargetDiff(t *testing.T) {
	var qs []catalog.QuizQuestion
	for i := 0; i < 8; i++ {
		q := v7Q(fmt.Sprintf("iso_en_%d", i), "english", "fill_text")
		q.Difficulty = "easy"
		q.UnitOrder = 1
		q.Answer = fmt.Sprintf("en%d", i)
		qs = append(qs, q)
	}
	for i := 0; i < 6; i++ {
		q := v7Q(fmt.Sprintf("iso_ma_e_%d", i), "math", "fill_number")
		q.Difficulty = "easy"
		q.UnitOrder = 1
		q.Answer = fmt.Sprintf("%d", 10+i)
		qs = append(qs, q)
	}
	qMaHard := v7Q("iso_ma_h", "math", "fill_number")
	qMaHard.Difficulty = "hard"
	qMaHard.UnitOrder = 1
	qMaHard.Answer = "99"
	qs = append(qs, qMaHard)

	env := setupV7FixtureEnv(t, qs)

	// 1. 英语连续首答正确 6 题 -> 全局 Streak=6, english 升至 hard，但 math 仍须为 easy
	for i := 0; i < 6; i++ {
		q, err := env.quizSvc.NextQuestion(env.ctx, env.user, "english")
		if err != nil {
			t.Fatal(err)
		}
		*env.now = env.now.Add(10 * time.Second)
		if _, err := env.quizSvc.SubmitAnswer(env.ctx, env.user, env.buildSubmit(*q, true)); err != nil {
			t.Fatal(err)
		}
	}
	qMath1, err := env.quizSvc.NextQuestion(env.ctx, env.user, "math")
	if err != nil {
		t.Fatal(err)
	}
	if qMath1.Session.CurrentDifficulty != "easy" || qMath1.Session.Streak != 6 {
		t.Fatalf("expected math still easy despite english streak=6, got %+v", qMath1.Session)
	}
	*env.now = env.now.Add(10 * time.Second)
	resMath1, err := env.quizSvc.SubmitAnswer(env.ctx, env.user, env.buildSubmit(*qMath1, true))
	if err != nil {
		t.Fatal(err)
	}
	if resMath1.Session.CurrentDifficulty != "easy" {
		t.Fatalf("1st math correct must NOT jump math to medium/hard using global english streak, got %s", resMath1.Session.CurrentDifficulty)
	}

	// 2. 数学触发降档保护 (SubjectDowngrade["math"]=2, DowngradeRemaining=2, CurrentDifficulty="easy")
	//    期间答对英语不得扣减 math 保护计数，也不得覆盖全局 CurrentDifficulty
	dayKey := shanghaiDayKey(*env.now, "Asia/Shanghai")
	if _, err := env.quizSvc.sqlDB.Exec(`
		UPDATE user_daily_quiz
		SET downgrade_remaining = 2,
		    recent_fast_json = '{"streak":2,"currentDifficulty":"easy","subjectDifficulty":{"english":"easy","math":"easy"},"subjectDowngrade":{"math":2},"subjectStreak":{"english":2},"roundSlots":["pending","pending","pending","pending","pending"]}'
		WHERE user_id = ? AND day_key = ?
	`, env.user.ID, dayKey); err != nil {
		t.Fatal(err)
	}
	qEnBoost, err := env.quizSvc.NextQuestion(env.ctx, env.user, "english")
	if err != nil {
		t.Fatal(err)
	}
	*env.now = env.now.Add(10 * time.Second)
	if _, err := env.quizSvc.SubmitAnswer(env.ctx, env.user, env.buildSubmit(*qEnBoost, true)); err != nil {
		t.Fatal(err)
	}
	var rawMeta string
	var downRem int
	if err := env.quizSvc.sqlDB.QueryRow(`SELECT recent_fast_json, downgrade_remaining FROM user_daily_quiz WHERE user_id = ? AND day_key = ?`, env.user.ID, dayKey).Scan(&rawMeta, &downRem); err != nil {
		t.Fatal(err)
	}
	var dm dailyMeta
	_ = json.Unmarshal([]byte(rawMeta), &dm)
	if dm.SubjectDowngrade["math"] != 2 || downRem != 2 || dm.CurrentDifficulty != "easy" || dm.SubjectDifficulty["english"] != "medium" {
		t.Fatalf("english upgrade polluted math downgrade or CurrentDifficulty: downRem=%d meta=%+v", downRem, dm)
	}

	// 3. 数学 retry (attempt_count=2) 答对不得扣减 SubjectDowngrade["math"]
	qMaRetry, err := env.quizSvc.NextQuestion(env.ctx, env.user, "math")
	if err != nil {
		t.Fatal(err)
	}
	_, _ = env.quizSvc.sqlDB.Exec(`UPDATE quiz_attempts SET attempt_count = 2 WHERE id = ?`, qMaRetry.InstanceID)
	*env.now = env.now.Add(10 * time.Second)
	if _, err := env.quizSvc.SubmitAnswer(env.ctx, env.user, env.buildSubmit(*qMaRetry, true)); err != nil {
		t.Fatal(err)
	}
	_ = env.quizSvc.sqlDB.QueryRow(`SELECT recent_fast_json, downgrade_remaining FROM user_daily_quiz WHERE user_id = ? AND day_key = ?`, env.user.ID, dayKey).Scan(&rawMeta, &downRem)
	dm = dailyMeta{}
	_ = json.Unmarshal([]byte(rawMeta), &dm)
	if dm.SubjectDowngrade["math"] != 2 || downRem != 2 {
		t.Fatalf("math retry must NOT decrement SubjectDowngrade, got downRem=%d meta=%+v", downRem, dm)
	}

	// 4. 数学连续 2 次首答正确后解除降档保护并回升到 medium
	for i := 0; i < 2; i++ {
		q, err := env.quizSvc.NextQuestion(env.ctx, env.user, "math")
		if err != nil {
			t.Fatal(err)
		}
		*env.now = env.now.Add(10 * time.Second)
		if _, err := env.quizSvc.SubmitAnswer(env.ctx, env.user, env.buildSubmit(*q, true)); err != nil {
			t.Fatal(err)
		}
	}
	_ = env.quizSvc.sqlDB.QueryRow(`SELECT recent_fast_json, downgrade_remaining FROM user_daily_quiz WHERE user_id = ? AND day_key = ?`, env.user.ID, dayKey).Scan(&rawMeta, &downRem)
	dm = dailyMeta{}
	_ = json.Unmarshal([]byte(rawMeta), &dm)
	if dm.SubjectDowngrade["math"] != 0 || downRem != 0 || dm.SubjectDifficulty["math"] != "medium" {
		t.Fatalf("expected math recovered to medium after 2 first-try correct, downRem=%d meta=%+v", downRem, dm)
	}

	// 5. pickProgressiveQuestion 在 strictDowngrade=false 时软偏好 targetDiff（使用全新未掌握同单元 easy+hard 池）
	freshEasy := v7Q("iso_fresh_e", "math", "fill_number")
	freshEasy.Difficulty = "easy"
	freshEasy.UnitOrder = 1
	freshEasy.Answer = "1"
	freshHard := v7Q("iso_fresh_h", "math", "fill_number")
	freshHard.Difficulty = "hard"
	freshHard.UnitOrder = 1
	freshHard.Answer = "2"
	if err := withImmediateTx(env.ctx, env.quizSvc.sqlDB, func(conn *sql.Conn) error {
		pool := []catalog.QuizQuestion{freshEasy, freshHard}
		pHard, err := pickProgressiveQuestion(env.ctx, conn, env.user.ID, pool, "hard", false, env.now.UnixMilli())
		if err != nil {
			return err
		}
		if pHard.Difficulty != "hard" {
			return fmt.Errorf("expected soft preference for hard, got %s (%s)", pHard.Difficulty, pHard.ID)
		}
		pMedFallback, err := pickProgressiveQuestion(env.ctx, conn, env.user.ID, pool, "medium", false, env.now.UnixMilli())
		if err != nil {
			return err
		}
		if pMedFallback.Difficulty != "easy" {
			return fmt.Errorf("expected fallback to easy when medium unavailable, got %s (%s)", pMedFallback.Difficulty, pMedFallback.ID)
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
}

func TestCatalogBalanceDefaultsAndGachaDifferentiation(t *testing.T) {
	// 1. 默认 battleFuel.questionsPerBattle = 10 & FuelPointsForType 判断题折扣
	if got := (catalog.ProgressionRules{}).NormalizedBattleFuel().QuestionsPerBattle; got != 10 {
		t.Fatalf("expected default QuestionsPerBattle=10, got %d", got)
	}
	dataDir := filepath.Join("..", "..", "..", "data")
	catStore, err := catalog.Load(dataDir)
	if err != nil {
		t.Fatalf("catalog.Load: %v", err)
	}
	snap := catStore.Snapshot()
	qCfg := snap.Progression.Quiz
	if got := qCfg.FuelPointsForType("math", "hard", "true_false"); got != 3 {
		t.Fatalf("expected math hard true_false fuel=3, got %d", got)
	}
	if got := qCfg.FuelPointsForType("math", "hard", "choice"); got != 4 {
		t.Fatalf("expected math hard choice fuel=4, got %d", got)
	}
	if got := qCfg.FuelPointsForType("english", "hard", "true_false"); got != 2 {
		t.Fatalf("expected english hard true_false fuel=2, got %d", got)
	}
	if got := qCfg.FuelPointsForType("english", "easy", "true_false"); got != 1 {
		t.Fatalf("expected english easy true_false fuel=1 (min 1), got %d", got)
	}

	// 2. gacha_pools.json 权重总和与卡池定位差异化校验
	if snap.GachaPools.CrystalCostPerPull != 160 {
		t.Fatalf("expected crystalCostPerPull=160, got %d", snap.GachaPools.CrystalCostPerPull)
	}
	stdPool, ok := snap.PoolByID["standard_hangar"]
	if !ok {
		t.Fatal("missing standard_hangar pool")
	}
	upPool, ok := snap.PoolByID["stellar_up_titan_phantom"]
	if !ok {
		t.Fatal("missing stellar_up_titan_phantom pool")
	}
	for _, p := range []catalog.GachaPoolDef{stdPool, upPool} {
		rateSum := p.Rates["SSR"] + p.Rates["SR"] + p.Rates["R"]
		if math.Abs(rateSum-1.0) > 1e-9 || p.Rates["SSR"] != 0.025 || p.Rates["SR"] != 0.155 || p.Rates["R"] != 0.82 {
			t.Fatalf("unexpected rates for %s: %+v (sum=%v)", p.ID, p.Rates, rateSum)
		}
		weightSums := map[string]int{}
		for _, e := range p.Entries {
			weightSums[e.Rarity] += e.Weight
		}
		for _, r := range []string{"SSR", "SR", "R"} {
			if weightSums[r] != 100 {
				t.Fatalf("pool %s rarity %s weights sum=%d, want 100", p.ID, r, weightSums[r])
			}
		}
	}
	if upPool.FeaturedRateUp <= stdPool.FeaturedRateUp {
		t.Fatalf("expected limited pool featuredRateUpShare (%v) > standard (%v)", upPool.FeaturedRateUp, stdPool.FeaturedRateUp)
	}
	findAmount := func(p catalog.GachaPoolDef, id string) int {
		for _, e := range p.Entries {
			if e.ID == id {
				return e.Amount
			}
		}
		return 0
	}
	if findAmount(stdPool, "pack_r_alloy") != 22 || findAmount(upPool, "pack_r_alloy_up") != 16 {
		t.Fatalf("expected R alloy standard=22 limited=16, got std=%d up=%d",
			findAmount(stdPool, "pack_r_alloy"), findAmount(upPool, "pack_r_alloy_up"))
	}
	if findAmount(stdPool, "pack_r_credits") != 380 || findAmount(upPool, "pack_r_credits_up") != 300 {
		t.Fatalf("expected R credits standard=380 limited=300, got std=%d up=%d",
			findAmount(stdPool, "pack_r_credits"), findAmount(upPool, "pack_r_credits_up"))
	}
}

func TestG5AExpandedBankAndNewTemplates(t *testing.T) {
	store, err := catalog.Load(filepath.Join("..", "..", "..", "data"))
	if err != nil {
		t.Fatalf("catalog.Load failed: %v", err)
	}
	snap := store.Snapshot()

	var g5aMath, g5aChn, g5aEng, irrCount, curtainCount, lcmCount, mathTplCount int
	for _, q := range snap.QuizBank.Questions {
		if !q.Enabled || q.Grade != "g5" || q.Term != "a" {
			continue
		}
		switch q.Subject {
		case "math":
			g5aMath++
			if q.Template != nil {
				mathTplCount++
			}
		case "chinese":
			g5aChn++
		case "english":
			g5aEng++
		}
		if q.Figure != nil {
			if q.Figure.Kind == "irregular_blob" {
				irrCount++
			}
			if q.Figure.Kind == "curtain_pull" {
				curtainCount++
			}
		}
		for _, tag := range q.Tags {
			if tag == "公倍数" {
				lcmCount++
				break
			}
		}
		runs := 1
		if q.Template != nil {
			runs = 15
		}
		for i := 0; i < runs; i++ {
			rq, err := RenderQuestion(q)
			if err != nil {
				t.Fatalf("RenderQuestion(%s) iter %d failed: %v", q.ID, i, err)
			}
			if strings.TrimSpace(rq.Prompt) == "" || strings.TrimSpace(rq.Explanation) == "" {
				t.Fatalf("RenderQuestion(%s) produced empty prompt/explanation", q.ID)
			}
			if strings.Contains(rq.Prompt, "{") || strings.Contains(rq.Explanation, "{") {
				t.Fatalf("RenderQuestion(%s) left unresolved placeholder: prompt=%q exp=%q", q.ID, rq.Prompt, rq.Explanation)
			}
		}
	}

	if g5aMath < 200 || g5aChn < 220 || g5aEng < 190 || mathTplCount < 40 {
		t.Fatalf("expected full-semester g5a counts (math>=200, chn>=220, eng>=190, mathTpl>=40), got math=%d chn=%d eng=%d mathTpl=%d", g5aMath, g5aChn, g5aEng, mathTplCount)
	}
	if irrCount < 4 || curtainCount < 15 || lcmCount < 15 {
		t.Fatalf("expected new math topics (irregular_blob>=4, curtain_pull>=15, lcm>=15), got irr=%d curtain=%d lcm=%d", irrCount, curtainCount, lcmCount)
	}
}

func TestG5BStrengthenedBankAndNewTemplates(t *testing.T) {
	store, err := catalog.Load(filepath.Join("..", "..", "..", "data"))
	if err != nil {
		t.Fatalf("catalog.Load failed: %v", err)
	}
	snap := store.Snapshot()

	var g5bMath, g5bChn, g5bEng, g5bMathHard, g5bMathTpl, g5bEngMultiBlank int
	seenNewKinds := map[string]bool{}
	for _, q := range snap.QuizBank.Questions {
		if !q.Enabled || q.Grade != "g5" || q.Term != "b" {
			continue
		}
		switch q.Subject {
		case "math":
			g5bMath++
			if q.Difficulty == "hard" {
				g5bMathHard++
			}
			if q.Template != nil {
				g5bMathTpl++
				seenNewKinds[q.Template.Kind] = true
			}
		case "chinese":
			g5bChn++
		case "english":
			g5bEng++
			if q.Type == "multi_blank" {
				g5bEngMultiBlank++
			}
		}
		runs := 1
		if q.Template != nil {
			runs = 15
		}
		for i := 0; i < runs; i++ {
			rq, err := RenderQuestion(q)
			if err != nil {
				t.Fatalf("RenderQuestion(%s) iter %d failed: %v", q.ID, i, err)
			}
			if strings.TrimSpace(rq.Prompt) == "" || strings.TrimSpace(rq.Explanation) == "" {
				t.Fatalf("RenderQuestion(%s) produced empty prompt/explanation", q.ID)
			}
			if strings.Contains(rq.Prompt, "{") || strings.Contains(rq.Explanation, "{") {
				t.Fatalf("RenderQuestion(%s) left unresolved placeholder: prompt=%q exp=%q", q.ID, rq.Prompt, rq.Explanation)
			}
		}
	}

	if g5bMath < 220 || g5bChn < 215 || g5bEng < 200 || g5bMathTpl < 42 || g5bMathHard < 85 || g5bEngMultiBlank < 10 {
		t.Fatalf("expected strengthened g5b counts (math>=220, chn>=215, eng>=200, mathTpl>=42, mathHard>=85, engMultiBlank>=10), got math=%d chn=%d eng=%d mathTpl=%d mathHard=%d engMultiBlank=%d",
			g5bMath, g5bChn, g5bEng, g5bMathTpl, g5bMathHard, g5bEngMultiBlank)
	}
	wantKinds := []string{
		"frac_clever_cancel", "cuboid_cut_surface", "cuboid_exposed_corner", "cuboid_wrap_min",
		"frac_discount_multi", "cuboid_water_rise", "cuboid_water_overflow", "cuboid_forging_melt",
		"cuboid_pack_cubes", "frac_unit1_reverse", "frac_work_collab", "pos_reverse_bearing",
		"eq_chase_travel", "eq_surplus_deficit", "eq_age_multiple", "avg_trim_score",
	}
	for _, k := range wantKinds {
		if !seenNewKinds[k] {
			t.Fatalf("expected g5b math bank to include dynamic template kind %q", k)
		}
	}

	// Regression checks from Codex math audit:
	// 1) equal_height_split must set exact geometric Height = 2*a1/w1
	// 2) curtain_twin_squares_small must honor w1HalfMin..w1HalfMax and w2Min..w2Max
	// 3) irr01/irr03 must accept both strict half-grid count (16/20) and exact curve area (19/23)
	for _, q := range snap.QuizBank.Questions {
		switch q.ID {
		case "g5_math_dyn11":
			for i := 0; i < 25; i++ {
				rq, err := RenderQuestion(q)
				if err != nil {
					t.Fatalf("RenderQuestion(g5_math_dyn11): %v", err)
				}
				if rq.Figure == nil || rq.Figure.W1 <= 0 || rq.Figure.Height <= 0 {
					t.Fatalf("g5_math_dyn11 missing valid figure: %+v", rq.Figure)
				}
				gotArea := 0.5 * rq.Figure.W1 * rq.Figure.Height
				if !CheckNumericMatch(fmt.Sprintf("%.6f", gotArea), rq.ExpectedAnswer, 1e-4) {
					t.Fatalf("g5_math_dyn11 figure area %v != expected answer %s", gotArea, rq.ExpectedAnswer)
				}
			}
		case "g5_math_dyn06":
			for i := 0; i < 25; i++ {
				rq, err := RenderQuestion(q)
				if err != nil {
					t.Fatalf("RenderQuestion(g5_math_dyn06): %v", err)
				}
				w1Min := float64(q.Template.Params["w1HalfMin"] * 2)
				w1Max := float64(q.Template.Params["w1HalfMax"] * 2)
				w2Min := float64(q.Template.Params["w2Min"])
				w2Max := float64(q.Template.Params["w2Max"])
				if rq.Figure == nil || rq.Figure.W1 < w1Min || rq.Figure.W1 > w1Max || rq.Figure.W2 < w2Min || rq.Figure.W2 > w2Max || rq.Figure.W1 <= rq.Figure.W2 {
					t.Fatalf("g5_math_dyn06 figure bounds violated: %+v", rq.Figure)
				}
			}
		case "g5_math_irr01":
			if !CheckNumericMatch("16", q.Answer, q.Tolerance) || !CheckNumericMatch("19", q.Answer, q.Tolerance) {
				t.Fatalf("g5_math_irr01 should accept both 16 and 19 (answer=%s tol=%v)", q.Answer, q.Tolerance)
			}
		case "g5_math_irr03":
			if !CheckNumericMatch("20", q.Answer, q.Tolerance) || !CheckNumericMatch("23", q.Answer, q.Tolerance) {
				t.Fatalf("g5_math_irr03 should accept both 20 and 23 (answer=%s tol=%v)", q.Answer, q.Tolerance)
			}
		}
	}
}

func TestWeekday30Weekend60HardLimitAndPureStudyBypass(t *testing.T) {
	env := setupQuizTest(t, "kid_hardcap")
	loc, err := time.LoadLocation("Asia/Shanghai")
	if err != nil {
		t.Fatal(err)
	}

	// 1. 周五（2026-12-25，工作日）上限 30 题：第 30 题成功结算并可开箱，第 31 题 /next 与 /submit 硬拦截 403
	*env.now = time.Date(2026, 12, 25, 19, 0, 0, 0, loc)
	dayFri := shanghaiDayKey(*env.now, "Asia/Shanghai")
	recSt := env.doReq(http.MethodGet, "/api/quiz/state", nil)
	if recSt.Code != http.StatusOK {
		t.Fatalf("friday state failed: %d", recSt.Code)
	}
	var stFri SessionState
	_ = json.Unmarshal(recSt.Body.Bytes(), &stFri)
	if stFri.DailyFullLimit != 30 || stFri.IsWeekendLimit || stFri.DailyLimitReached {
		t.Fatalf("expected Friday limit=30 isWeekend=false reached=false, got %+v", stFri)
	}

	if _, err := env.quizSvc.sqlDB.Exec(`
		UPDATE user_daily_quiz
		SET answered_count = 29, current_set_progress = 4, current_set_first_try_correct = 4,
		    recent_fast_json = '{"roundSlots":["correct","correct","correct","correct","pending"],"roundDiffSum":8,"subjectAnswered":{"math":10,"english":10,"chinese":9}}'
		WHERE user_id = ? AND day_key = ?
	`, env.user.ID, dayFri); err != nil {
		t.Fatal(err)
	}

	// 第 30 题应正常出题与提交，结算黄金宝箱且标记 daily_limit_reached=true
	rec30N := env.doReq(http.MethodPost, "/api/quiz/next", NextRequest{Subject: "math"})
	if rec30N.Code != http.StatusOK {
		t.Fatalf("expected 30th weekday question to succeed, got %d %s", rec30N.Code, rec30N.Body.String())
	}
	var q30 QuestionPayload
	_ = json.Unmarshal(rec30N.Body.Bytes(), &q30)
	*env.now = env.now.Add(10 * time.Second)
	rec30S := env.doReq(http.MethodPost, "/api/quiz/submit", env.buildSubmit(q30, true))
	if rec30S.Code != http.StatusOK {
		t.Fatalf("expected 30th weekday submit to succeed, got %d %s", rec30S.Code, rec30S.Body.String())
	}
	var r30 SubmitResponse
	_ = json.Unmarshal(rec30S.Body.Bytes(), &r30)
	if r30.Session.DailyAnsweredCount != 30 || r30.Session.DailyFullLimit != 30 || !r30.Session.DailyLimitReached || r30.Session.DailyRewardMult != 0 {
		t.Fatalf("expected 30th weekday submit to reach hard limit, got %+v", r30.Session)
	}
	if r30.ChestReward == nil || r30.ChestReward.Tier != "gold" || r30.ChestReward.Tickets != 1 {
		t.Fatalf("expected 30th weekday gold chest with 1 ticket, got %+v", r30.ChestReward)
	}

	// 满 30 题后仍可正常开启已获得的宝箱
	recOpen := env.doReq(http.MethodPost, fmt.Sprintf("/api/quiz/chests/%d/open", r30.ChestReward.ID), nil)
	if recOpen.Code != http.StatusOK {
		t.Fatalf("expected chest open to remain allowed after daily cap, got %d %s", recOpen.Code, recOpen.Body.String())
	}

	// 满 30 题后常规科目全部被 /api/quiz/next 403 拒绝
	for _, sub := range []string{"all", "math", "english", "chinese"} {
		recBlk := env.doReq(http.MethodPost, "/api/quiz/next", NextRequest{Subject: sub})
		if recBlk.Code != http.StatusForbidden || !strings.Contains(recBlk.Body.String(), "QUIZ_DAILY_LIMIT_REACHED") {
			t.Fatalf("expected 403 QUIZ_DAILY_LIMIT_REACHED for subject=%s on Friday cap, got %d %s", sub, recBlk.Code, recBlk.Body.String())
		}
	}

	// 满 30 题后三个纯学专项均可正常出题与作答（0 奖励、不加每日计数）
	for _, pure := range []NextRequest{
		{Subject: "english_vocab"},
		{Subject: "english_grammar"},
		{Subject: "math_practice", Topic: "brackets"},
	} {
		recPN := env.doReq(http.MethodPost, "/api/quiz/next", pure)
		if recPN.Code != http.StatusOK {
			t.Fatalf("expected pure subject %+v next 200 after weekday cap, got %d %s", pure, recPN.Code, recPN.Body.String())
		}
		var qp QuestionPayload
		_ = json.Unmarshal(recPN.Body.Bytes(), &qp)
		*env.now = env.now.Add(10 * time.Second)
		recPS := env.doReq(http.MethodPost, "/api/quiz/submit", env.buildSubmit(qp, true))
		if recPS.Code != http.StatusOK {
			t.Fatalf("expected pure subject %+v submit 200 after weekday cap, got %d %s", pure, recPS.Code, recPS.Body.String())
		}
		var rp SubmitResponse
		_ = json.Unmarshal(recPS.Body.Bytes(), &rp)
		if rp.RewardEnabled || rp.Reward.Credits != 0 || rp.Reward.Alloys != 0 || rp.Session.DailyAnsweredCount != 30 {
			t.Fatalf("expected pure subject %+v zero reward & daily=30, got %+v", pure, rp)
		}
	}

	// 2. 周六（2026-12-26）开放到 60 题（单科全额上限 30 题）
	*env.now = time.Date(2026, 12, 26, 10, 0, 0, 0, loc)
	daySat := shanghaiDayKey(*env.now, "Asia/Shanghai")
	recSatSt := env.doReq(http.MethodGet, "/api/quiz/state", nil)
	if recSatSt.Code != http.StatusOK {
		t.Fatalf("saturday state failed: %d", recSatSt.Code)
	}
	var stSat SessionState
	_ = json.Unmarshal(recSatSt.Body.Bytes(), &stSat)
	if stSat.DailyFullLimit != 60 || !stSat.IsWeekendLimit || stSat.DailyLimitReached {
		t.Fatalf("expected Saturday limit=60 isWeekend=true reached=false, got %+v", stSat)
	}

	// 周六答满 30 题后（第 31 题）仍可继续且拿全额倍率 1.0x（数学本学科第 21 题 <= 周末单科上限 30）
	if _, err := env.quizSvc.sqlDB.Exec(`
		UPDATE user_daily_quiz
		SET answered_count = 30, current_set_progress = 0, current_set_first_try_correct = 0,
		    recent_fast_json = '{"roundSlots":["pending","pending","pending","pending","pending"],"roundDiffSum":0,"subjectAnswered":{"math":20,"english":10}}'
		WHERE user_id = ? AND day_key = ?
	`, env.user.ID, daySat); err != nil {
		t.Fatal(err)
	}
	recSat31N := env.doReq(http.MethodPost, "/api/quiz/next", NextRequest{Subject: "math"})
	if recSat31N.Code != http.StatusOK {
		t.Fatalf("expected Saturday 31st question to succeed, got %d %s", recSat31N.Code, recSat31N.Body.String())
	}
	var qSat31 QuestionPayload
	_ = json.Unmarshal(recSat31N.Body.Bytes(), &qSat31)
	if math.Abs(qSat31.Session.DailyRewardMult-1.0) > 1e-9 {
		t.Fatalf("expected Saturday 31st math question full multiplier 1.0, got %v", qSat31.Session.DailyRewardMult)
	}

	// 周六第 60 题（59 -> 60）正常结算黄金宝箱（含 1 券），之后第 61 题硬拦截 403
	if _, err := env.quizSvc.sqlDB.Exec(`
		UPDATE user_daily_quiz
		SET answered_count = 59, current_set_progress = 4, current_set_first_try_correct = 4,
		    recent_fast_json = '{"roundSlots":["correct","correct","correct","correct","pending"],"roundDiffSum":8,"subjectAnswered":{"math":20,"english":20,"chinese":19}}'
		WHERE user_id = ? AND day_key = ?
	`, env.user.ID, daySat); err != nil {
		t.Fatal(err)
	}
	recSat60N := env.doReq(http.MethodPost, "/api/quiz/next", NextRequest{Subject: "chinese"})
	if recSat60N.Code != http.StatusOK {
		t.Fatalf("expected Saturday 60th question to succeed, got %d %s", recSat60N.Code, recSat60N.Body.String())
	}
	var qSat60 QuestionPayload
	_ = json.Unmarshal(recSat60N.Body.Bytes(), &qSat60)
	*env.now = env.now.Add(10 * time.Second)
	recSat60S := env.doReq(http.MethodPost, "/api/quiz/submit", env.buildSubmit(qSat60, true))
	if recSat60S.Code != http.StatusOK {
		t.Fatalf("expected Saturday 60th submit to succeed, got %d %s", recSat60S.Code, recSat60S.Body.String())
	}
	var rSat60 SubmitResponse
	_ = json.Unmarshal(recSat60S.Body.Bytes(), &rSat60)
	if rSat60.Session.DailyAnsweredCount != 60 || rSat60.Session.DailyFullLimit != 60 || !rSat60.Session.DailyLimitReached || !rSat60.Session.IsWeekendLimit {
		t.Fatalf("expected Saturday 60th submit to reach weekend cap, got %+v", rSat60.Session)
	}
	if rSat60.ChestReward == nil || rSat60.ChestReward.Tier != "gold" || rSat60.ChestReward.Tickets != 1 {
		t.Fatalf("expected Saturday 60th gold chest with 1 ticket, got %+v", rSat60.ChestReward)
	}

	// 周六第 61 题被硬拦截 403，纯学专项仍放行
	recSat61 := env.doReq(http.MethodPost, "/api/quiz/next", NextRequest{Subject: "all"})
	if recSat61.Code != http.StatusForbidden || !strings.Contains(recSat61.Body.String(), "QUIZ_DAILY_LIMIT_REACHED") {
		t.Fatalf("expected 403 QUIZ_DAILY_LIMIT_REACHED on Saturday 61st question, got %d %s", recSat61.Code, recSat61.Body.String())
	}
	recSatPure := env.doReq(http.MethodPost, "/api/quiz/next", NextRequest{Subject: "english_vocab"})
	if recSatPure.Code != http.StatusOK {
		t.Fatalf("expected pure-study vocab to succeed after Saturday 60 cap, got %d %s", recSatPure.Code, recSatPure.Body.String())
	}

	// 3. 周日（2026-12-27）同样开放到 60 题并按新日期清零计数
	*env.now = time.Date(2026, 12, 27, 9, 0, 0, 0, loc)
	recSunSt := env.doReq(http.MethodGet, "/api/quiz/state", nil)
	if recSunSt.Code != http.StatusOK {
		t.Fatalf("sunday state failed: %d", recSunSt.Code)
	}
	var stSun SessionState
	_ = json.Unmarshal(recSunSt.Body.Bytes(), &stSun)
	if stSun.DailyFullLimit != 60 || !stSun.IsWeekendLimit || stSun.DailyLimitReached || stSun.DailyAnsweredCount != 0 {
		t.Fatalf("expected Sunday fresh limit=60 isWeekend=true reached=false answered=0, got %+v", stSun)
	}
}
