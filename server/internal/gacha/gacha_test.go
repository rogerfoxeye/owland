package gacha

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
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
	gachaSvc.Now = func() time.Time { return time.Date(2026, 12, 20, 0, 0, 0, 0, time.UTC) }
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

func (e *gachaTestEnv) markFirstWeekResolved() {
	if _, err := e.gachaSvc.sqlDB.Exec("UPDATE first_week_ssr SET resolved_at = 1 WHERE user_id = ?", e.userID); err != nil {
		e.t.Fatal(err)
	}
}

func TestSSRChipPreservesMechaPity(t *testing.T) {
	env := setupGachaTest(t, "pilot_chip")
	env.markFirstWeekResolved()
	env.gachaSvc.RNG = fixedRNG{floatVal: 0, intVal: 99}
	if _, err := env.gachaSvc.sqlDB.Exec("UPDATE wallets SET tickets = 40 WHERE user_id = ?", env.userID); err != nil {
		t.Fatal(err)
	}
	for _, key := range []string{"a", "b", "c", "d"} {
		rec := env.doReq(http.MethodPost, "/api/gacha/pull", PullRequest{
			PoolID: "standard_hangar", Count: 10, CostType: "tickets", IdempotencyKey: "chip_batch_" + key,
		})
		var result PullResponse
		if rec.Code != 200 || json.Unmarshal(rec.Body.Bytes(), &result) != nil || len(result.Items) != 10 {
			t.Fatalf("pull failed: %s", rec.Body.String())
		}
		for i, item := range result.Items {
			if key == "d" && i == 9 {
				if item.ItemType != "mecha" || item.RefID != "titan" || result.Pity.SSRPityCount != 0 {
					t.Fatalf("expected guaranteed weekly mecha and reset, got %+v", result)
				}
			} else if item.Rarity != "SSR" || item.ItemType != "chip" {
				t.Fatalf("expected SSR chip, got %+v", item)
			}
		}
	}
}

func TestSoftHardPityAndDuplicateToShards(t *testing.T) {
	env := setupGachaTest(t, "pilot_pity")
	env.markFirstWeekResolved()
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

func TestWeeklyRotation(t *testing.T) {
	env := setupGachaTest(t, "rotation_pilot")
	svc := env.gachaSvc
	at := time.Date(2026, 12, 27, 0, 0, 0, 0, time.UTC)
	now := at.Add(-time.Millisecond)
	svc.Now = func() time.Time { return now }
	get := func() PoolView {
		rec := env.doReq("GET", "/api/gacha/pools", nil)
		var body struct{ Pools []PoolView }
		if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil || len(body.Pools) != 1 {
			t.Fatalf("weekly list: %s", rec.Body.String())
		}
		return body.Pools[0]
	}
	first := get()
	if first.RotatesAt != at.UnixMilli() {
		t.Fatal("wrong Sunday 08:00 boundary")
	}
	svc.RNG = fixedRNG{floatVal: 0.999}
	req := PullRequest{PoolID: first.ID, Count: 1, CostType: "tickets", IdempotencyKey: "first", RotatesAt: first.RotatesAt}
	if rec := env.doReq("POST", "/api/gacha/pull", req); rec.Code != 200 {
		t.Fatal(rec.Body.String())
	}
	now = at
	if rec := env.doReq("POST", "/api/gacha/pull", req); rec.Code != 200 {
		t.Fatal("cross-week retry rejected")
	}
	req.IdempotencyKey = "late"
	if rec := env.doReq("POST", "/api/gacha/pull", req); rec.Code != 409 {
		t.Fatal("stale draw not rejected")
	}
	req.PoolID = "stellar_up_titan_phantom"
	if rec := env.doReq("POST", "/api/gacha/pull", req); rec.Code != 400 {
		t.Fatal("old pool active")
	}
	for i, id := range []string{"phantom", "wukong", "glacier", "reaper", "raijin", "titan"} {
		now = at.Add(time.Duration(i) * 7 * 24 * time.Hour)
		pool := get()
		sr := "valkyrie"
		if i%2 == 1 {
			sr = "ronin"
		}
		if len(pool.FeaturedMechaIDs) != 2 || pool.FeaturedMechaIDs[0] != id || pool.FeaturedMechaIDs[1] != sr || pool.Pity.SSRPityCount != 1 {
			t.Fatalf("week %d: %+v", i, pool)
		}
		count := 0
		for _, e := range pool.Entries {
			if e.ItemType == "mecha" {
				count++
				if !(e.Rarity == "SSR" && e.RefID == id || e.Rarity == "SR" && e.RefID == sr) {
					t.Fatalf("unexpected entry %+v", e)
				}
			}
		}
		if count != 2 {
			t.Fatal(count)
		}
	}
}

func TestCreditShop(t *testing.T) {
	env := setupGachaTest(t, "shop_pilot")
	db := env.gachaSvc.sqlDB
	if _, err := db.Exec("UPDATE wallets SET credits=1300 WHERE user_id=?", env.userID); err != nil {
		t.Fatal(err)
	}
	buy := func(item, mecha, key string, status int) {
		rec := env.doReq("POST", "/api/shop/exchange", exchangeRequest{item, mecha, key})
		if rec.Code != status {
			t.Fatalf("%s: %d %s", item, rec.Code, rec.Body.String())
		}
	}
	buy("shards", "titan", "x", 400)
	buy("tickets", "", "t", 200)
	buy("tickets", "", "t", 200)
	buy("alloy", "", "t", 400)
	buy("shards", "valkyrie", "v", 200)
	buy("alloy", "", "a", 200)
	buy("tickets", "", "z", 400)
	var credits, tickets, alloy, shards, logs int
	err := db.QueryRow(`SELECT credits,tickets,alloy,shards,(SELECT COUNT(*) FROM currency_ledger WHERE user_id=? AND reason LIKE 'shop:%') FROM wallets JOIN user_mechas USING(user_id) WHERE user_id=? AND mecha_id='valkyrie'`, env.userID, env.userID).Scan(&credits, &tickets, &alloy, &shards, &logs)
	if err != nil || credits != 0 || tickets != 2 || alloy != 25 || shards != 5 || logs != 6 {
		t.Fatalf("got %v %d %d %d %d %d", err, credits, tickets, alloy, shards, logs)
	}
}

func TestFirstWeek(t *testing.T) {
	for _, mode := range []string{"early", "chips", "offline", "no_pulls"} {
		t.Run(mode, func(t *testing.T) {
			e := setupGachaTest(t, "pilot_"+mode)
			s := e.gachaSvc
			due := time.Date(2026, 12, 27, 0, 0, 0, 0, time.UTC)
			now := due.Add(-time.Millisecond)
			s.Now = func() time.Time { return now }
			var duration int64
			if err := s.sqlDB.QueryRow("SELECT due_at-created_at FROM first_week_ssr JOIN users ON users.id=user_id WHERE user_id=?", e.userID).Scan(&duration); err != nil || duration != (144*time.Hour).Milliseconds() {
				t.Fatal(duration, err)
			}
			if _, err := s.sqlDB.Exec("UPDATE first_week_ssr SET due_at=? WHERE user_id=?", due.UnixMilli(), e.userID); err != nil {
				t.Fatal(err)
			}
			if _, err := s.sqlDB.Exec("UPDATE wallets SET tickets=60 WHERE user_id=?", e.userID); err != nil {
				t.Fatal(err)
			}
			pull := func(key string, n int) PullResponse {
				rec := e.doReq("POST", "/api/gacha/pull", PullRequest{PoolID: "standard_hangar", CostType: "tickets", Count: n, IdempotencyKey: key})
				var p PullResponse
				if rec.Code != 200 || json.Unmarshal(rec.Body.Bytes(), &p) != nil || len(p.Items) != n {
					t.Fatal(rec.Body.String())
				}
				return p
			}
			if err := s.deliverDue(e.ctx); err != nil {
				t.Fatal(err)
			}
			s.RNG = fixedRNG{floatVal: 0.999}
			wantGift := "phantom"
			wantPity := 0
			switch mode {
			case "chips":
				s.RNG = fixedRNG{intVal: 99}
				if p := pull("batch_one", 10); p.Pity.FirstWeek.DueAt == 0 || p.Pity.SSRPityCount != 10 {
					t.Fatal(p.Pity)
				}
				p := pull("batch_two", 10)
				if p.Items[8].ItemType != "chip" || p.Items[9].RefID != "titan" || p.Pity.FirstWeek.DueAt != 0 || p.Pity.SSRPityCount != 0 {
					t.Fatal(p)
				}
				if !pull("batch_two", 10).IdempotentReplay {
					t.Fatal("replay")
				}
				wantGift = ""
			case "early":
				s.RNG = fixedRNG{}
				if p := pull("early_hit", 1); p.Items[0].RefID != "titan" || p.Pity.FirstWeek.DueAt != 0 {
					t.Fatal(p)
				}
				s.RNG = fixedRNG{floatVal: 0.999}
				pull("ten_first", 10)
				if p := pull("ten_second", 10); p.Pity.SSRPityCount != 20 {
					t.Fatal(p.Pity)
				}
				wantPity = 20
				wantGift = ""
			case "offline":
				pull("before_due", 10)
				now = due.Add(8 * 24 * time.Hour)
				p := pull("after_due", 1)
				if p.Pity.FirstWeek.GiftID != "phantom" || p.Wallet.Tickets != 49 {
					t.Fatal(p)
				}
				wantPity = 11
			}
			if now.Before(due) {
				now = due
			}
			for i := 0; i < 2; i++ {
				if err := s.deliverDue(e.ctx); err != nil {
					t.Fatal(err)
				}
			}
			var gift string
			var owned int
			if err := s.sqlDB.QueryRow("SELECT gift_id,(SELECT COUNT(*) FROM user_mechas WHERE user_id=? AND mecha_id NOT IN ('valkyrie','ronin')) FROM first_week_ssr WHERE user_id=? AND resolved_at IS NOT NULL", e.userID, e.userID).Scan(&gift, &owned); err != nil || gift != wantGift || owned != 1 {
				t.Fatal(err, gift, owned)
			}
			rec := e.doReq("GET", "/api/gacha/pools", nil)
			var body struct{ Pools []PoolView }
			if json.Unmarshal(rec.Body.Bytes(), &body) != nil || len(body.Pools) != 1 || body.Pools[0].Pity.SSRPityCount != wantPity {
				t.Fatal(rec.Body.String())
			}
		})
	}
}

func TestFirstWeekLegacyAccounts(t *testing.T) {
	baseTime := time.Date(2026, 12, 21, 0, 0, 0, 0, time.UTC) // 周一，当周 SSR 为 titan，满 144h 后为 12-27 00:00 UTC（周日 08:00 CST，已轮换至 phantom）

	makeLegacy := func(t *testing.T, name string) (*gachaTestEnv, *time.Time) {
		t.Helper()
		e := setupGachaTest(t, name)
		now := baseTime
		e.gachaSvc.Now = func() time.Time { return now }
		if _, err := e.gachaSvc.sqlDB.Exec("DELETE FROM first_week_ssr WHERE user_id = ?", e.userID); err != nil {
			t.Fatal(err)
		}
		if _, err := e.gachaSvc.sqlDB.Exec("UPDATE wallets SET tickets = 60 WHERE user_id = ?", e.userID); err != nil {
			t.Fatal(err)
		}
		return e, &now
	}

	t.Run("no_ssr_partial_pity_counts_toward_20", func(t *testing.T) {
		e, now := makeLegacy(t, "legacy_partial")
		s := e.gachaSvc
		s.RNG = fixedRNG{floatVal: 0.999}
		if _, err := s.sqlDB.Exec(`
			INSERT INTO gacha_pity (user_id, pool_id, sr_pity_count, ssr_pity_count, total_pulls, updated_at)
			VALUES (?, 'standard_hangar', 5, 15, 15, ?)
		`, e.userID, now.UnixMilli()); err != nil {
			t.Fatal(err)
		}

		// 首次访问卡池自动开启 144h 保障
		rec := e.doReq(http.MethodGet, "/api/gacha/pools", nil)
		var body struct{ Pools []PoolView }
		if rec.Code != 200 || json.Unmarshal(rec.Body.Bytes(), &body) != nil || len(body.Pools) != 1 {
			t.Fatalf("pools failed: %s", rec.Body.String())
		}
		wantDue := now.Add(144 * time.Hour).UnixMilli()
		if body.Pools[0].Pity.FirstWeek.DueAt != wantDue {
			t.Fatalf("expected legacy auto-enroll dueAt=%d, got %+v", wantDue, body.Pools[0].Pity.FirstWeek)
		}

		// 再抽 4 次未触发，第 5 次（ssr_pity_count 达 20）必得当周 SSR 机甲并结束保障
		for i := 1; i <= 5; i++ {
			rec := e.doReq(http.MethodPost, "/api/gacha/pull", PullRequest{
				PoolID: "standard_hangar", Count: 1, CostType: "tickets", IdempotencyKey: fmt.Sprintf("leg_p_%d", i),
			})
			var p PullResponse
			if rec.Code != 200 || json.Unmarshal(rec.Body.Bytes(), &p) != nil {
				t.Fatalf("pull %d failed: %s", i, rec.Body.String())
			}
			if i < 5 {
				if p.Items[0].Rarity == "SSR" || p.Pity.FirstWeek.DueAt != wantDue || p.Pity.SSRPityCount != 15+i {
					t.Fatalf("unexpected pull %d: %+v", i, p)
				}
			} else {
				if p.Items[0].ItemType != "mecha" || p.Items[0].RefID != "titan" || p.Pity.SSRPityCount != 0 || p.Pity.FirstWeek.DueAt != 0 {
					t.Fatalf("expected 20-pity SSR mecha on 5th pull, got %+v", p)
				}
			}
		}

		// 保障结束后不再享有 20 抽保底
		for _, k := range []string{"after_1", "after_2"} {
			rec := e.doReq(http.MethodPost, "/api/gacha/pull", PullRequest{
				PoolID: "standard_hangar", Count: 10, CostType: "tickets", IdempotencyKey: k,
			})
			var p PullResponse
			if rec.Code != 200 || json.Unmarshal(rec.Body.Bytes(), &p) != nil {
				t.Fatalf("post pull failed: %s", rec.Body.String())
			}
			if p.Pity.FirstWeek.DueAt != 0 {
				t.Fatalf("must not re-enroll: %+v", p.Pity)
			}
		}
		recAfter := e.doReq(http.MethodGet, "/api/gacha/pools", nil)
		var after struct{ Pools []PoolView }
		if json.Unmarshal(recAfter.Body.Bytes(), &after) != nil || after.Pools[0].Pity.SSRPityCount != 20 || after.Pools[0].Pity.FirstWeek.DueAt != 0 {
			t.Fatalf("expected normal 40-pity counting at 20 without re-enroll, got %s", recAfter.Body.String())
		}
	})

	t.Run("no_ssr_over_20_pity_triggers_next_pull", func(t *testing.T) {
		e, now := makeLegacy(t, "legacy_over20")
		s := e.gachaSvc
		s.RNG = fixedRNG{floatVal: 0.999}
		if _, err := s.sqlDB.Exec(`
			INSERT INTO gacha_pity (user_id, pool_id, sr_pity_count, ssr_pity_count, total_pulls, updated_at)
			VALUES (?, 'standard_hangar', 5, 25, 25, ?)
		`, e.userID, now.UnixMilli()); err != nil {
			t.Fatal(err)
		}

		rec := e.doReq(http.MethodPost, "/api/gacha/pull", PullRequest{
			PoolID: "standard_hangar", Count: 1, CostType: "tickets", IdempotencyKey: "over20_hit",
		})
		var p PullResponse
		if rec.Code != 200 || json.Unmarshal(rec.Body.Bytes(), &p) != nil {
			t.Fatalf("pull failed: %s", rec.Body.String())
		}
		if p.Items[0].ItemType != "mecha" || p.Items[0].RefID != "titan" || p.Pity.SSRPityCount != 0 || p.Pity.FirstWeek.DueAt != 0 {
			t.Fatalf("expected immediate guaranteed SSR mecha for >=20 pity legacy account, got %+v", p)
		}
	})

	t.Run("no_ssr_timeout_gifts_once", func(t *testing.T) {
		e, now := makeLegacy(t, "legacy_timeout")
		s := e.gachaSvc

		// 首次上线自动开启
		rec := e.doReq(http.MethodGet, "/api/gacha/pools", nil)
		var body struct{ Pools []PoolView }
		if rec.Code != 200 || json.Unmarshal(rec.Body.Bytes(), &body) != nil || body.Pools[0].Pity.FirstWeek.DueAt == 0 {
			t.Fatalf("expected active dueAt, got %s", rec.Body.String())
		}

		// 未到期不赠送
		*now = baseTime.Add(143 * time.Hour)
		if err := s.deliverDue(e.ctx); err != nil {
			t.Fatal(err)
		}
		var owned int
		if err := s.sqlDB.QueryRow("SELECT COUNT(*) FROM user_mechas WHERE user_id=? AND mecha_id NOT IN ('valkyrie','ronin')", e.userID).Scan(&owned); err != nil || owned != 0 {
			t.Fatalf("unexpected early gift: owned=%d err=%v", owned, err)
		}

		// 到期后自动赠送当周 SSR（已轮换至 phantom），重复执行幂等
		*now = baseTime.Add(144 * time.Hour)
		for i := 0; i < 2; i++ {
			if err := s.deliverDue(e.ctx); err != nil {
				t.Fatal(err)
			}
		}
		var gift string
		if err := s.sqlDB.QueryRow("SELECT gift_id,(SELECT COUNT(*) FROM user_mechas WHERE user_id=? AND mecha_id='phantom') FROM first_week_ssr WHERE user_id=? AND resolved_at IS NOT NULL", e.userID, e.userID).Scan(&gift, &owned); err != nil || gift != "phantom" || owned != 1 {
			t.Fatalf("expected single phantom gift, got gift=%q owned=%d err=%v", gift, owned, err)
		}
	})

	t.Run("already_has_ssr_marked_resolved_no_benefit", func(t *testing.T) {
		e, now := makeLegacy(t, "legacy_has_ssr")
		s := e.gachaSvc
		s.RNG = fixedRNG{floatVal: 0.999}
		if _, err := s.sqlDB.Exec(`
			INSERT INTO user_mechas (user_id, mecha_id, level, star, shards, chip_slot_1, chip_slot_2, is_equipped, obtained_at, updated_at)
			VALUES (?, 'titan', 1, 0, 0, '', '', 0, ?, ?)
		`, e.userID, now.UnixMilli(), now.UnixMilli()); err != nil {
			t.Fatal(err)
		}

		rec := e.doReq(http.MethodGet, "/api/gacha/pools", nil)
		var body struct{ Pools []PoolView }
		if rec.Code != 200 || json.Unmarshal(rec.Body.Bytes(), &body) != nil {
			t.Fatalf("pools failed: %s", rec.Body.String())
		}
		if body.Pools[0].Pity.FirstWeek.DueAt != 0 || body.Pools[0].Pity.FirstWeek.GiftID != "" {
			t.Fatalf("already-SSR legacy account must not get first-week window: %+v", body.Pools[0].Pity.FirstWeek)
		}

		// 数据库已写入 resolved_at 且无 gift_id
		var resolved sql.NullInt64
		var gift string
		if err := s.sqlDB.QueryRow("SELECT resolved_at, gift_id FROM first_week_ssr WHERE user_id=?", e.userID).Scan(&resolved, &gift); err != nil || !resolved.Valid || gift != "" {
			t.Fatalf("expected resolved empty row, got resolved=%+v gift=%q err=%v", resolved, gift, err)
		}

		// 抽 20 次不触发 20 抽保底，满 144h 也不赠送
		for _, k := range []string{"ssr_1", "ssr_2"} {
			rec := e.doReq(http.MethodPost, "/api/gacha/pull", PullRequest{
				PoolID: "standard_hangar", Count: 10, CostType: "tickets", IdempotencyKey: k,
			})
			var p PullResponse
			if rec.Code != 200 || json.Unmarshal(rec.Body.Bytes(), &p) != nil {
				t.Fatalf("pull failed: %s", rec.Body.String())
			}
			if p.Pity.FirstWeek.DueAt != 0 {
				t.Fatalf("unexpected active firstWeek: %+v", p.Pity)
			}
		}
		*now = baseTime.Add(144 * time.Hour)
		if err := s.deliverDue(e.ctx); err != nil {
			t.Fatal(err)
		}
		var ssrCount int
		if err := s.sqlDB.QueryRow("SELECT COUNT(*) FROM user_mechas WHERE user_id=? AND mecha_id NOT IN ('valkyrie','ronin')", e.userID).Scan(&ssrCount); err != nil || ssrCount != 1 {
			t.Fatalf("expected still exactly 1 SSR, got %d err=%v", ssrCount, err)
		}
	})

	t.Run("dormant_legacy_not_enrolled_by_background_job", func(t *testing.T) {
		e, now := makeLegacy(t, "legacy_dormant")
		s := e.gachaSvc
		*now = baseTime.Add(30 * 24 * time.Hour)
		if err := s.deliverDue(e.ctx); err != nil {
			t.Fatal(err)
		}
		var rows int
		if err := s.sqlDB.QueryRow("SELECT COUNT(*) FROM first_week_ssr WHERE user_id=?", e.userID).Scan(&rows); err != nil || rows != 0 {
			t.Fatalf("dormant legacy account must not be enrolled offline: rows=%d err=%v", rows, err)
		}
	})
}
