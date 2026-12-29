package auth

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"

	"owland/server/internal/catalog"
	"owland/server/internal/db"
)

func setupAuthTest(t *testing.T) (*Service, *Handler, *http.ServeMux, func() *time.Time) {
	t.Helper()
	ctx := context.Background()

	dataDir := filepath.Join("..", "..", "..", "data")
	if _, err := os.Stat(filepath.Join(dataDir, "quiz_bank.json")); err != nil {
		t.Fatalf("cannot locate data dir: %v", err)
	}
	catStore, err := catalog.Load(dataDir)
	if err != nil {
		t.Fatalf("catalog.Load failed: %v", err)
	}

	dbPath := filepath.Join(t.TempDir(), "test.db")
	sqlDB, err := db.Open(ctx, dbPath)
	if err != nil {
		t.Fatalf("db.Open failed: %v", err)
	}
	t.Cleanup(func() { _ = sqlDB.Close() })

	if err := db.Migrate(ctx, sqlDB); err != nil {
		t.Fatalf("db.Migrate failed: %v", err)
	}
	if err := catStore.SyncPoolsToDB(ctx, sqlDB); err != nil {
		t.Fatalf("SyncPoolsToDB failed: %v", err)
	}

	loc, err := time.LoadLocation("Asia/Shanghai")
	if err != nil {
		t.Fatalf("load Asia/Shanghai: %v", err)
	}
	curNow := time.Date(2026, 12, 21, 10, 0, 0, 0, loc)

	// 测试环境用较低 bcrypt cost 提速，生产默认配置为 cost=12（见 config.Default()）。
	svc := NewService(sqlDB, catStore, 0, 4)
	svc.Now = func() time.Time { return curNow }

	handler := NewHandler(svc, "owland_session", false, 0)
	mux := http.NewServeMux()
	handler.RegisterRoutes(mux)

	return svc, handler, mux, func() *time.Time { return &curNow }
}

func TestUsernameCaseInsensitive(t *testing.T) {
	svc, _, _, _ := setupAuthTest(t)
	ctx := context.Background()
	req := RegisterRequest{Username: "BluePilot", Password: "TestPass123", DisplayName: "机师甲"}
	first, err := svc.Register(ctx, req, "")
	if err != nil {
		t.Fatal(err)
	}
	req.Username, req.DisplayName = "bluepilot", "机师乙"
	if _, err := svc.Register(ctx, req, ""); err != ErrUsernameTaken {
		t.Fatalf("duplicate username: %v", err)
	}
	login := func(name string) (*AuthResult, error) {
		return svc.Login(ctx, LoginRequest{Username: name, Password: req.Password}, "")
	}
	got, err := login("BLUEPILOT")
	if err != nil || got.User.ID != first.User.ID || got.User.Username != "BluePilot" {
		t.Fatalf("case-insensitive login or spelling failed: %v", err)
	}
	// 模拟升级前已有两个仅大小写不同的账号。
	if _, err := svc.sqlDB.Exec("DROP TRIGGER users_username_insert"); err != nil {
		t.Fatal(err)
	}
	second, err := svc.Register(ctx, req, "")
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []*AuthResult{first, second} {
		got, err := login(want.User.Username)
		if err != nil || got.User.ID != want.User.ID {
			t.Fatalf("exact login %q failed: %v", want.User.Username, err)
		}
	}
	if _, err := login("BLUEPILOT"); err != ErrInvalidCredential {
		t.Fatalf("ambiguous login: %v", err)
	}
}

func TestDisplayNameConflict(t *testing.T) {
	_, _, mux, _ := setupAuthTest(t)
	for _, tc := range []struct {
		username, name string
		status         int
	}{
		{"pilot01", "星辉死神", 201},
		{"pilot02", " 星辉死神 ", 409},
		{"pilot02", "BluePilot", 201},
		{"bluepilot", "", 409},
	} {
		body, _ := json.Marshal(map[string]string{"username": tc.username, "password": "password123", "displayName": tc.name})
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/api/auth/register", bytes.NewReader(body)))
		if rec.Code != tc.status || (tc.status == 409 && !bytes.Contains(rec.Body.Bytes(), []byte("display_name_taken"))) {
			t.Fatalf("%s: %d %s", tc.username, rec.Code, rec.Body.String())
		}
	}
}

func TestAuthRegisterLoginMeLogoutAndAutoPromote(t *testing.T) {
	svc, _, mux, nowPtr := setupAuthTest(t)

	// 1. 注册时传入非法年级应返回 400
	badBody, _ := json.Marshal(map[string]any{
		"username": "bad_grade_kid",
		"password": "password123",
		"grade":    "g99",
	})
	recBad := httptest.NewRecorder()
	mux.ServeHTTP(recBad, httptest.NewRequest(http.MethodPost, "/api/auth/register", bytes.NewReader(badBody)))
	if recBad.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for invalid grade, got %d: %s", recBad.Code, recBad.Body.String())
	}

	// 2. 正常注册：2026-12-21 选择五年级 g5
	regBody, _ := json.Marshal(map[string]any{
		"username":    "sz_pilot01",
		"password":    "pilot2026",
		"displayName": "深圳小机师",
		"grade":       "g5",
		"region":      "shenzhen",
	})
	recReg := httptest.NewRecorder()
	mux.ServeHTTP(recReg, httptest.NewRequest(http.MethodPost, "/api/auth/register", bytes.NewReader(regBody)))
	if recReg.Code != http.StatusCreated {
		t.Fatalf("expected 201 on register, got %d: %s", recReg.Code, recReg.Body.String())
	}

	var regResp AuthResult
	if err := json.Unmarshal(recReg.Body.Bytes(), &regResp); err != nil {
		t.Fatalf("decode register response: %v", err)
	}
	// 校验原子新手大礼包：valkyrie + 1 券 + 300 信用点 + 15 强化合金 + 1 燃料
	if regResp.Wallet.Tickets != 1 || regResp.Wallet.Credits != 300 || regResp.Wallet.Alloy != 15 || regResp.Wallet.BattleFuel != 1 {
		t.Fatalf("unexpected starter wallet: %+v", regResp.Wallet)
	}
	// 校验 currency_ledger 初始账本行与 starter wallet 完全一致
	ledgerRows, err := svc.sqlDB.Query(`SELECT currency, delta, balance_after, reason, ref_id FROM currency_ledger WHERE user_id = ?`, regResp.User.ID)
	if err != nil {
		t.Fatalf("query starter currency_ledger: %v", err)
	}
	defer ledgerRows.Close()
	gotLedger := make(map[string][2]int)
	ledgerCount := 0
	for ledgerRows.Next() {
		var currency, reason, refID string
		var delta, balanceAfter int
		if err := ledgerRows.Scan(&currency, &delta, &balanceAfter, &reason, &refID); err != nil {
			t.Fatalf("scan starter ledger: %v", err)
		}
		if reason != "starter_kit" || refID != "register" {
			t.Fatalf("unexpected starter ledger metadata: currency=%s reason=%s ref_id=%s", currency, reason, refID)
		}
		gotLedger[currency] = [2]int{delta, balanceAfter}
		ledgerCount++
	}
	if err := ledgerRows.Err(); err != nil {
		t.Fatalf("iterate starter ledger: %v", err)
	}
	wantLedger := map[string]int{
		"credits":     regResp.Wallet.Credits,
		"alloy":       regResp.Wallet.Alloy,
		"tickets":     regResp.Wallet.Tickets,
		"battle_fuel": regResp.Wallet.BattleFuel,
	}
	if ledgerCount != len(wantLedger) {
		t.Fatalf("expected %d starter ledger rows, got %d (%+v)", len(wantLedger), ledgerCount, gotLedger)
	}
	for currency, want := range wantLedger {
		pair, ok := gotLedger[currency]
		if !ok || pair[0] != want || pair[1] != want {
			t.Fatalf("starter ledger mismatch for %s: got %+v want (%d, %d)", currency, pair, want, want)
		}
	}
	if len(regResp.Mechas) != 1 || regResp.Mechas[0].MechaID != "valkyrie" || !regResp.Mechas[0].IsEquipped {
		t.Fatalf("unexpected starter mechas: %+v", regResp.Mechas)
	}
	if regResp.Token == "" || len(regResp.Token) != 64 {
		t.Fatalf("expected 64-hex (32B) token, got len=%d", len(regResp.Token))
	}

	// 校验数据库仅存 SHA-256 哈希，不存明文令牌
	var storedCount int
	if err := svc.sqlDB.QueryRow(`SELECT COUNT(1) FROM sessions WHERE token_hash = ?`, regResp.Token).Scan(&storedCount); err != nil {
		t.Fatal(err)
	}
	if storedCount != 0 {
		t.Fatal("raw session token must NEVER be stored in database")
	}
	if err := svc.sqlDB.QueryRow(`SELECT COUNT(1) FROM sessions WHERE token_hash = ?`, HashToken(regResp.Token)).Scan(&storedCount); err != nil {
		t.Fatal(err)
	}
	if storedCount != 1 {
		t.Fatal("expected SHA-256 hashed session token in database")
	}

	// 校验 HttpOnly Cookie 已下发
	cookies := recReg.Result().Cookies()
	var sessionCookie *http.Cookie
	for _, c := range cookies {
		if c.Name == "owland_session" {
			sessionCookie = c
		}
	}
	if sessionCookie == nil || !sessionCookie.HttpOnly || sessionCookie.Value != regResp.Token {
		t.Fatalf("expected HttpOnly session cookie, got %+v", sessionCookie)
	}
	if sessionCookie.MaxAge != 30*24*3600 || regResp.ExpiresAt != svc.Now().Add(30*24*time.Hour).UnixMilli() {
		t.Fatal("expected both cookie and session to last 30 days by default")
	}

	// 3. Cookie 通道请求 /api/auth/me（2026-12-21 -> effectiveGrade=g5, nextPromoteAt=2027-09-01）
	reqMeCookie := httptest.NewRequest(http.MethodGet, "/api/auth/me", nil)
	reqMeCookie.AddCookie(sessionCookie)
	recMeCookie := httptest.NewRecorder()
	mux.ServeHTTP(recMeCookie, reqMeCookie)
	if recMeCookie.Code != http.StatusOK {
		t.Fatalf("expected 200 on /api/auth/me via cookie, got %d", recMeCookie.Code)
	}
	var meResp MeResponse
	if err := json.Unmarshal(recMeCookie.Body.Bytes(), &meResp); err != nil {
		t.Fatal(err)
	}
	if meResp.EffectiveGrade != "g5" || meResp.RegisteredGrade != "g5" || meResp.GradeAnchorYear != 2026 || meResp.NextPromoteAt != "2027-09-01" {
		t.Fatalf("unexpected me grade info: %+v", meResp)
	}
	if len(meResp.Grades) < 3 || len(meResp.Subjects) < 3 {
		t.Fatalf("expected grades and subjects in /api/auth/me, got grades=%d subjects=%d", len(meResp.Grades), len(meResp.Subjects))
	}

	// 4. 推进时钟到 2027-09-01 00:00:00（同时重新登录续期会话），验证 Bearer 通道自动升至 g6！
	loc, _ := time.LoadLocation("Asia/Shanghai")
	*nowPtr() = time.Date(2027, 9, 1, 0, 0, 0, 0, loc)

	loginBody, _ := json.Marshal(map[string]any{
		"username": "sz_pilot01",
		"password": "pilot2026",
	})
	recLogin := httptest.NewRecorder()
	mux.ServeHTTP(recLogin, httptest.NewRequest(http.MethodPost, "/api/auth/login", bytes.NewReader(loginBody)))
	if recLogin.Code != http.StatusOK {
		t.Fatalf("expected 200 on login, got %d: %s", recLogin.Code, recLogin.Body.String())
	}
	var loginResp AuthResult
	_ = json.Unmarshal(recLogin.Body.Bytes(), &loginResp)
	if loginResp.GradeInfo.EffectiveGrade != "g6" || loginResp.GradeInfo.PromotedCount != 1 {
		t.Fatalf("expected auto promotion to g6 on 2027-09-01, got %+v", loginResp.GradeInfo)
	}

	reqMeBearer := httptest.NewRequest(http.MethodGet, "/api/auth/me", nil)
	reqMeBearer.Header.Set("Authorization", "Bearer "+loginResp.Token)
	recMeBearer := httptest.NewRecorder()
	mux.ServeHTTP(recMeBearer, reqMeBearer)
	if recMeBearer.Code != http.StatusOK {
		t.Fatalf("expected 200 on /api/auth/me via bearer, got %d", recMeBearer.Code)
	}
	var mePromoted MeResponse
	_ = json.Unmarshal(recMeBearer.Body.Bytes(), &mePromoted)
	if mePromoted.EffectiveGrade != "g6" || mePromoted.PromotedCount != 1 {
		t.Fatalf("expected effectiveGrade=g6 after 2027-09-01, got %+v", mePromoted)
	}

	// 5. Logout 后再持旧 Bearer 请求 /api/auth/me 应返回 401
	reqLogout := httptest.NewRequest(http.MethodPost, "/api/auth/logout", nil)
	reqLogout.Header.Set("Authorization", "Bearer "+loginResp.Token)
	recLogout := httptest.NewRecorder()
	mux.ServeHTTP(recLogout, reqLogout)
	if recLogout.Code != http.StatusOK {
		t.Fatalf("expected 200 on logout, got %d", recLogout.Code)
	}

	recAfterLogout := httptest.NewRecorder()
	mux.ServeHTTP(recAfterLogout, reqMeBearer)
	if recAfterLogout.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 after logout, got %d", recAfterLogout.Code)
	}
}

func TestSessionStorageFailure(t *testing.T) {
	svc, _, mux, _ := setupAuthTest(t)
	if err := svc.sqlDB.Close(); err != nil {
		t.Fatal(err)
	}
	for method, path := range map[string]string{"GET": "/api/auth/me", "POST": "/api/auth/logout"} {
		req := httptest.NewRequest(method, path, nil)
		req.AddCookie(&http.Cookie{Name: "owland_session", Value: "test-session"})
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, req)
		if rec.Code != http.StatusInternalServerError || len(rec.Result().Cookies()) != 0 {
			t.Fatalf("%s: expected storage error without cookie changes, got %d", path, rec.Code)
		}
	}
}

func TestSlidingSessionExpiry(t *testing.T) {
	svc, _, mux, now := setupAuthTest(t)
	reg, err := svc.Register(context.Background(), RegisterRequest{
		Username: "active_pilot", Password: "password123", Grade: "g5",
	}, "test")
	if err != nil {
		t.Fatal(err)
	}
	const day = 24 * time.Hour
	start := svc.Now()
	for _, days := range []int{29, 31, 61} {
		*now() = start.Add(time.Duration(days) * day)
		req := httptest.NewRequest(http.MethodGet, "/api/auth/me", nil)
		req.AddCookie(&http.Cookie{Name: "owland_session", Value: reg.Token})
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, req)
		cookies := rec.Result().Cookies()
		if days == 61 {
			if rec.Code != http.StatusUnauthorized || len(cookies) != 0 {
				t.Fatal("session must expire after 30 inactive days")
			}
			continue
		}
		if rec.Code != http.StatusOK || len(cookies) != 1 || cookies[0].MaxAge != 30*86400 ||
			!cookies[0].HttpOnly || cookies[0].Value != reg.Token {
			t.Fatalf("expected renewed session cookie on day %d, status %d", days, rec.Code)
		}
	}
}

func TestUpdateGradeTermAndUnitProgress(t *testing.T) {
	svc, _, mux, _ := setupAuthTest(t)

	reg, err := svc.Register(context.Background(), RegisterRequest{
		Username: "term_pilot",
		Password: "password123",
		Grade:    "g5",
		Term:     "b",
	}, "test")
	if err != nil {
		t.Fatalf("register with term=b: %v", err)
	}
	if reg.User.RegisteredTerm != "b" || reg.GradeInfo.EffectiveTerm != "b" {
		t.Fatalf("expected term=b after register, got user=%+v gradeInfo=%+v", reg.User, reg.GradeInfo)
	}

	// 非法学期应返回 400
	badBody, _ := json.Marshal(map[string]any{"grade": "g5", "term": "x"})
	reqBad := httptest.NewRequest(http.MethodPatch, "/api/auth/grade", bytes.NewReader(badBody))
	reqBad.Header.Set("Authorization", "Bearer "+reg.Token)
	recBad := httptest.NewRecorder()
	mux.ServeHTTP(recBad, reqBad)
	if recBad.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for invalid term, got %d: %s", recBad.Code, recBad.Body.String())
	}

	// 更新数学单元进度到第 1 单元
	patchBody, _ := json.Marshal(map[string]any{
		"grade":        "g5",
		"term":         "a",
		"unitProgress": map[string]int{"g5_a:math": 1, "g5_a:english": 2},
	})
	reqPatch := httptest.NewRequest(http.MethodPatch, "/api/auth/grade", bytes.NewReader(patchBody))
	reqPatch.Header.Set("Authorization", "Bearer "+reg.Token)
	recPatch := httptest.NewRecorder()
	mux.ServeHTTP(recPatch, reqPatch)
	if recPatch.Code != http.StatusOK {
		t.Fatalf("expected 200 on PATCH /api/auth/grade, got %d: %s", recPatch.Code, recPatch.Body.String())
	}
	var me MeResponse
	if err := json.Unmarshal(recPatch.Body.Bytes(), &me); err != nil {
		t.Fatalf("decode me: %v", err)
	}
	if me.EffectiveTerm != "a" || me.UnitProgress["g5_a:math"] != 1 || me.UnitProgress["g5_a:english"] != 2 {
		t.Fatalf("unexpected updated term/unitProgress: %+v", me)
	}
	// 传 0 移除单科上限，且不影响另一科
	clearBody, _ := json.Marshal(map[string]any{
		"grade":        "g5",
		"unitProgress": map[string]int{"g5_a:math": 0},
	})
	reqClear := httptest.NewRequest(http.MethodPatch, "/api/auth/grade", bytes.NewReader(clearBody))
	reqClear.Header.Set("Authorization", "Bearer "+reg.Token)
	recClear := httptest.NewRecorder()
	mux.ServeHTTP(recClear, reqClear)
	if recClear.Code != http.StatusOK {
		t.Fatalf("expected 200 clearing math cap, got %d", recClear.Code)
	}
	var meCleared MeResponse
	_ = json.Unmarshal(recClear.Body.Bytes(), &meCleared)
	if meCleared.EffectiveTerm != "a" || meCleared.UnitProgress["g5_a:math"] != 0 || meCleared.UnitProgress["g5_a:english"] != 2 {
		t.Fatalf("expected math cleared and english preserved, got %+v", meCleared)
	}
}

func TestLoginLegacyFirstWeekEnrollment(t *testing.T) {
	svc, _, _, now := setupAuthTest(t)
	sqlDB := svc.sqlDB
	ctx := context.Background()

	// 1. 无 SSR 老号首次登录：自动开启一次 144h 首周保障，二次登录不顺延
	noSSR, err := svc.Register(ctx, RegisterRequest{
		Username: "legacy_nossr", Password: "password123", Grade: "g5",
	}, "test")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := sqlDB.Exec("DELETE FROM first_week_ssr WHERE user_id = ?", noSSR.User.ID); err != nil {
		t.Fatal(err)
	}

	firstLoginAt := (*now()).Add(24 * time.Hour)
	*now() = firstLoginAt
	if _, err := svc.Login(ctx, LoginRequest{Username: "legacy_nossr", Password: "password123"}, "test"); err != nil {
		t.Fatal(err)
	}
	var dueAt int64
	var resolvedAt *int64
	if err := sqlDB.QueryRow("SELECT due_at, resolved_at FROM first_week_ssr WHERE user_id = ?", noSSR.User.ID).Scan(&dueAt, &resolvedAt); err != nil {
		t.Fatalf("expected first_week_ssr row on legacy login: %v", err)
	}
	wantDue := firstLoginAt.Add(144 * time.Hour).UnixMilli()
	if dueAt != wantDue || resolvedAt != nil {
		t.Fatalf("expected active due_at=%d, got due_at=%d resolved_at=%v", wantDue, dueAt, resolvedAt)
	}

	*now() = firstLoginAt.Add(48 * time.Hour)
	if _, err := svc.Login(ctx, LoginRequest{Username: "legacy_nossr", Password: "password123"}, "test"); err != nil {
		t.Fatal(err)
	}
	var dueAtSecond int64
	if err := sqlDB.QueryRow("SELECT due_at FROM first_week_ssr WHERE user_id = ?", noSSR.User.ID).Scan(&dueAtSecond); err != nil || dueAtSecond != wantDue {
		t.Fatalf("second login must not extend due_at: got %d want %d err=%v", dueAtSecond, wantDue, err)
	}

	// 2. 已有 SSR 老号首次登录：直接记为已结束，不再获得保障
	hasSSR, err := svc.Register(ctx, RegisterRequest{
		Username: "legacy_hasssr", Password: "password123", Grade: "g5",
	}, "test")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := sqlDB.Exec("DELETE FROM first_week_ssr WHERE user_id = ?", hasSSR.User.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := sqlDB.Exec(`
		INSERT INTO user_mechas (user_id, mecha_id, level, star, shards, chip_slot_1, chip_slot_2, is_equipped, obtained_at, updated_at)
		VALUES (?, 'titan', 1, 0, 0, '', '', 0, 1, 1)
	`, hasSSR.User.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.Login(ctx, LoginRequest{Username: "legacy_hasssr", Password: "password123"}, "test"); err != nil {
		t.Fatal(err)
	}
	var giftID string
	if err := sqlDB.QueryRow("SELECT resolved_at, gift_id FROM first_week_ssr WHERE user_id = ?", hasSSR.User.ID).Scan(&resolvedAt, &giftID); err != nil || resolvedAt == nil || giftID != "" {
		t.Fatalf("expected already-SSR legacy account marked resolved without gift, got resolved=%v gift=%q err=%v", resolvedAt, giftID, err)
	}
}
