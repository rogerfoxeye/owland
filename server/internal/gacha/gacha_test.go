package gacha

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

	"owland/server/internal/auth"
	"owland/server/internal/catalog"
	"owland/server/internal/db"
)

// fixedRNG 仅用于单元测试确定性验证软保底、硬保底、十连SR+与重复转碎片。
type fixedRNG struct {
	floatVal float64
	intVal   int
}

func (f fixedRNG) Float64() (float64, error) { return f.floatVal, nil }
func (f fixedRNG) Intn(n int) (int, error) {
	if n <= 1 {
		return 0, nil
	}
	return f.intVal % n, nil
}

type gachaTestEnv struct {
	t        *testing.T
	ctx      context.Context
	gachaSvc *Service
	mux      *http.ServeMux
	token    string
	userID   int64
}

func setupGachaTest(t *testing.T, username string) *gachaTestEnv {
	t.Helper()
	ctx := context.Background()

	dataDir := filepath.Join("..", "..", "..", "data")
	if _, err := os.Stat(filepath.Join(dataDir, "gacha_pools.json")); err != nil {
		t.Fatalf("cannot locate data dir: %v", err)
	}
	catStore, err := catalog.Load(dataDir)
	if err != nil {
		t.Fatalf("catalog.Load: %v", err)
	}

	sqlDB, err := db.Open(ctx, filepath.Join(t.TempDir(), "gacha.db"))
	if err != nil {
		t.Fatalf("db.Open: %v", err)
	}
	t.Cleanup(func() { _ = sqlDB.Close() })
	if err := db.Migrate(ctx, sqlDB); err != nil {
		t.Fatalf("db.Migrate: %v", err)
	}
	if err := catStore.SyncPoolsToDB(ctx, sqlDB); err != nil {
		t.Fatalf("SyncPoolsToDB: %v", err)
	}

	authSvc := auth.NewService(sqlDB, catStore, 7*24*time.Hour, 4)
	authHandler := auth.NewHandler(authSvc, "owland_session", false, 7*24*time.Hour)
	gachaSvc := NewService(sqlDB, catStore)
	gachaHandler := NewHandler(gachaSvc)

	mux := http.NewServeMux()
	authHandler.RegisterRoutes(mux)
	gachaHandler.RegisterRoutes(mux, authHandler.RequireAuth)

	reg, err := authSvc.Register(ctx, auth.RegisterRequest{
		Username: username,
		Password: "password123",
		Grade:    "g5",
	}, "test")
	if err != nil {
		t.Fatalf("register: %v", err)
	}

	return &gachaTestEnv{
		t:        t,
		ctx:      ctx,
		gachaSvc: gachaSvc,
		mux:      mux,
		token:    reg.Token,
		userID:   reg.User.ID,
	}
}

func (e *gachaTestEnv) doReq(method, path string, body any) *httptest.ResponseRecorder {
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

func TestSingleTenPullInsufficientFundsAndIdempotency(t *testing.T) {
	env := setupGachaTest(t, "pilot_gacha1")

	// 新号初始 1 张招募券：直接十连必须因余额不足返回 400 且完全回滚（仍剩 1 张）
	recFail := env.doReq(http.MethodPost, "/api/gacha/pull", PullRequest{
		PoolID:         "standard_hangar",
		Count:          10,
		CostType:       "tickets",
		IdempotencyKey: "ten_fail_1",
	})
	if recFail.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 on insufficient tickets, got %d: %s", recFail.Code, recFail.Body.String())
	}
	var ticketsAfterFail int
	if err := env.gachaSvc.sqlDB.QueryRow(`SELECT tickets FROM wallets WHERE user_id = ?`, env.userID).Scan(&ticketsAfterFail); err != nil {
		t.Fatalf("query tickets after failed ten-pull: %v", err)
	}
	if ticketsAfterFail != 1 {
		t.Fatalf("expected tickets=1 in DB after failed ten-pull rollback, got %d", ticketsAfterFail)
	}

	// 单抽 + 相同 IdempotencyKey 重试：绝不双扣，返回相同结果且 idempotentReplay=true
	rec1 := env.doReq(http.MethodPost, "/api/gacha/pull", PullRequest{
		PoolID:         "standard_hangar",
		Count:          1,
		CostType:       "tickets",
		IdempotencyKey: "single_idem_001",
	})
	if rec1.Code != http.StatusOK {
		t.Fatalf("single pull failed: %d %s", rec1.Code, rec1.Body.String())
	}
	var res1 PullResponse
	_ = json.Unmarshal(rec1.Body.Bytes(), &res1)
	if res1.IdempotentReplay || res1.Wallet.Tickets != 0 || len(res1.Items) != 1 {
		t.Fatalf("unexpected 1st pull result: %+v", res1)
	}

	recReplay := env.doReq(http.MethodPost, "/api/gacha/pull", PullRequest{
		PoolID:         "standard_hangar",
		Count:          1,
		CostType:       "tickets",
		IdempotencyKey: "single_idem_001",
	})
	if recReplay.Code != http.StatusOK {
		t.Fatalf("idempotent replay failed: %d", recReplay.Code)
	}
	var resReplay PullResponse
	_ = json.Unmarshal(recReplay.Body.Bytes(), &resReplay)
	if !resReplay.IdempotentReplay || resReplay.Wallet.Tickets != 0 || resReplay.Items[0].RefID != res1.Items[0].RefID {
		t.Fatalf("idempotent retry must not double spend and must return same item: %+v", resReplay)
	}

	// 补 10 张券做真 crypto/rand 十连，验证至少 1 张 SR/SSR
	if _, err := env.gachaSvc.sqlDB.Exec(`UPDATE wallets SET tickets = 10 WHERE user_id = ?`, env.userID); err != nil {
		t.Fatal(err)
	}
	rec10 := env.doReq(http.MethodPost, "/api/gacha/pull", PullRequest{
		PoolID:         "standard_hangar",
		Count:          10,
		CostType:       "tickets",
		IdempotencyKey: "ten_real_001",
	})
	if rec10.Code != http.StatusOK {
		t.Fatalf("ten pull failed: %d %s", rec10.Code, rec10.Body.String())
	}
	var res10 PullResponse
	_ = json.Unmarshal(rec10.Body.Bytes(), &res10)
	if len(res10.Items) != 10 || res10.Wallet.Tickets != 0 {
		t.Fatalf("unexpected 10-pull result: len=%d tickets=%d", len(res10.Items), res10.Wallet.Tickets)
	}
	hasSRPlus := false
	for _, it := range res10.Items {
		if it.Rarity == "SR" || it.Rarity == "SSR" {
			hasSRPlus = true
		}
	}
	if !hasSRPlus {
		t.Fatalf("10-pull must guarantee at least 1 SR+: %+v", res10.Items)
	}

	// 验证历史查询与卡池列表接口
	recPools := env.doReq(http.MethodGet, "/api/gacha/pools", nil)
	if recPools.Code != http.StatusOK {
		t.Fatalf("list pools failed: %d", recPools.Code)
	}
	recHist := env.doReq(http.MethodGet, "/api/gacha/history?limit=20", nil)
	if recHist.Code != http.StatusOK {
		t.Fatalf("history failed: %d", recHist.Code)
	}
	var hist struct {
		History []HistoryEntry `json:"history"`
	}
	_ = json.Unmarshal(recHist.Body.Bytes(), &hist)
	if len(hist.History) != 11 {
		t.Fatalf("expected 11 history rows (1+10), got %d", len(hist.History))
	}
}

func TestSoftHardPityAndDuplicateToShards(t *testing.T) {
	env := setupGachaTest(t, "pilot_pity")
	// 注入极端高滚值 RNG (0.999) 验证 10 抽必出 SR、40 抽 100% 硬保底必出 SSR
	env.gachaSvc.RNG = fixedRNG{floatVal: 0.999, intVal: 0}

	if _, err := env.gachaSvc.sqlDB.Exec(`UPDATE wallets SET tickets = 80 WHERE user_id = ?`, env.userID); err != nil {
		t.Fatal(err)
	}

	// 验证软保底曲线公式：第 29 抽基础 0.025，第 30 抽 0.105 (+0.08)，第 40 抽 1.0
	pool := env.gachaSvc.catalog.Snapshot().PoolByID["standard_hangar"]
	if r29 := effectiveSSRRate(pool, 29); r29 != 0.025 {
		t.Fatalf("expected base SSR rate 0.025 at pull 29, got %.4f", r29)
	}
	if r30 := effectiveSSRRate(pool, 30); r30 < 0.104 || r30 > 0.106 {
		t.Fatalf("expected soft pity SSR rate 0.105 at pull 30, got %.4f", r30)
	}
	if r40 := effectiveSSRRate(pool, 40); r40 != 1.0 {
		t.Fatalf("expected hard pity SSR rate 1.0 at pull 40, got %.4f", r40)
	}

	// 连续 4 次十连（40 抽）：前 39 抽在 roll=0.999 下每 10 抽保底 SR，第 40 抽必然触发 SSR 硬保底拿到 titan！
	var fortieth PullItemResult
	for b := 1; b <= 4; b++ {
		rec := env.doReq(http.MethodPost, "/api/gacha/pull", PullRequest{
			PoolID:         "standard_hangar",
			Count:          10,
			CostType:       "tickets",
			IdempotencyKey: "pity_batch_" + string(rune('0'+b)),
		})
		if rec.Code != http.StatusOK {
			t.Fatalf("batch %d failed: %d %s", b, rec.Code, rec.Body.String())
		}
		var pr PullResponse
		_ = json.Unmarshal(rec.Body.Bytes(), &pr)
		if b < 4 && pr.Items[9].Rarity != "SR" {
			t.Fatalf("expected 10th pull SR guarantee in batch %d, got %s", b, pr.Items[9].Rarity)
		}
		if b == 4 {
			fortieth = pr.Items[9]
			if pr.Pity.SSRPityCount != 0 {
				t.Fatalf("expected SSR pity reset to 0 after 40th hard pity, got %d", pr.Pity.SSRPityCount)
			}
		}
	}
	if fortieth.Rarity != "SSR" || fortieth.ItemType != "mecha" || fortieth.RefID != "titan" || fortieth.WasDuplicate {
		t.Fatalf("expected 40th pull hard pity new SSR titan, got %+v", fortieth)
	}

	// 再抽 40 抽触发第 2 次 SSR 硬保底（仍是 titan）-> 必须自动转化为 40 碎片 + 150 合金！
	var eightieth PullItemResult
	for b := 5; b <= 8; b++ {
		rec := env.doReq(http.MethodPost, "/api/gacha/pull", PullRequest{
			PoolID:         "standard_hangar",
			Count:          10,
			CostType:       "tickets",
			IdempotencyKey: "pity_batch_" + string(rune('0'+b)),
		})
		if rec.Code != http.StatusOK {
			t.Fatalf("batch %d failed: %d %s", b, rec.Code, rec.Body.String())
		}
		var pr PullResponse
		_ = json.Unmarshal(rec.Body.Bytes(), &pr)
		if b == 8 {
			eightieth = pr.Items[9]
		}
	}
	if !eightieth.WasDuplicate || eightieth.ConvertedShards != 40 || eightieth.BonusAlloy != 150 {
		t.Fatalf("expected duplicate SSR conversion (40 shards + 150 alloy), got %+v", eightieth)
	}

	var titanShards int
	if err := env.gachaSvc.sqlDB.QueryRow(`SELECT shards FROM user_mechas WHERE user_id = ? AND mecha_id = 'titan'`, env.userID).Scan(&titanShards); err != nil {
		t.Fatal(err)
	}
	if titanShards != 40 {
		t.Fatalf("expected titan shards=40 in user_mechas, got %d", titanShards)
	}
}
