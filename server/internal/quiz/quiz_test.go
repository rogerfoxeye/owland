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

func (e *quizTestEnv) buildSubmit(q QuestionPayload, wantCorrect bool) SubmitRequest {
	ans := e.expectedAnswer(q.InstanceID)
	if q.QuestionType == "fill_number" {
		if wantCorrect {
			return SubmitRequest{InstanceID: q.InstanceID, AnswerText: &ans}
		}
		wrong := "999999"
		return SubmitRequest{InstanceID: q.InstanceID, AnswerText: &wrong}
	}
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

func TestAllMathTemplatesAndNumericNormalization(t *testing.T) {
	dataDir := filepath.Join("..", "..", "..", "data")
	catStore, err := catalog.Load(dataDir)
	if err != nil {
		t.Fatalf("load catalog: %v", err)
	}
	templateCount := 0
	for _, q := range catStore.Snapshot().QuizBank.Questions {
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
			if !CheckNumericMatch(rendered.ExpectedAnswer, rendered.ExpectedAnswer, 0.001) {
				t.Fatalf("invalid numeric expected answer for %s: %q", q.ID, rendered.ExpectedAnswer)
			}
		}
	}
	if templateCount < 10 {
		t.Fatalf("expected at least 10 math templates across g4/g5/g6, got %d", templateCount)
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
	env := setupQuizTest(t, "kid_focus")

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
