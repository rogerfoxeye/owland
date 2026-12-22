package room

import (
	"bufio"
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"owland/server/internal/auth"
	"owland/server/internal/catalog"
	"owland/server/internal/db"
	"owland/server/internal/progression"
)

type testEnv struct {
	sqlDB   *sql.DB
	cat     *catalog.Store
	authSvc *auth.Service
	authH   *auth.Handler
	svc     *Service
	handler *Handler
	server  *httptest.Server
	now     time.Time
}

func newTestEnv(t *testing.T) *testEnv {
	t.Helper()
	ctx := context.Background()
	dataDir := filepath.Join("..", "..", "..", "data")
	cat, err := catalog.Load(dataDir)
	if err != nil {
		t.Fatalf("load catalog: %v", err)
	}
	sqlDB, err := db.Open(ctx, ":memory:")
	if err != nil {
		t.Fatalf("open sqlite: %v", err)
	}
	t.Cleanup(func() { _ = sqlDB.Close() })
	if err := db.Migrate(ctx, sqlDB); err != nil {
		t.Fatalf("migrate: %v", err)
	}

	env := &testEnv{
		sqlDB: sqlDB,
		cat:   cat,
		now:   time.Date(2026, 12, 21, 14, 0, 0, 0, time.UTC),
	}
	env.authSvc = auth.NewService(sqlDB, cat, 24*time.Hour, 4)
	env.authSvc.Now = func() time.Time { return env.now }
	env.authH = auth.NewHandler(env.authSvc, "owland_session", false, 24*time.Hour)

	env.svc = NewService(sqlDB, cat)
	env.svc.Now = func() time.Time { return env.now }
	env.svc.KeepaliveInterval = 50 * time.Millisecond
	env.handler = NewHandler(env.svc)

	mux := http.NewServeMux()
	env.authH.RegisterRoutes(mux)
	env.handler.RegisterProtectedRoutes(mux, env.authH.RequireAuth)
	env.server = httptest.NewServer(mux)
	t.Cleanup(env.server.Close)
	return env
}

func (e *testEnv) registerUser(t *testing.T, username, displayName string) *auth.AuthResult {
	t.Helper()
	res, err := e.authSvc.Register(context.Background(), auth.RegisterRequest{
		Username:    username,
		Password:    "secret123",
		DisplayName: displayName,
	}, "test")
	if err != nil {
		t.Fatalf("register %s: %v", username, err)
	}
	return res
}

func (e *testEnv) grantMecha(t *testing.T, userID int64, mechaID string, level, star int) {
	t.Helper()
	_, err := e.sqlDB.ExecContext(context.Background(), `
		INSERT INTO user_mechas (user_id, mecha_id, level, star, shards, chip_slot_1, chip_slot_2, is_equipped, obtained_at, updated_at)
		VALUES (?, ?, ?, ?, 0, '', '', 0, ?, ?)
		ON CONFLICT(user_id, mecha_id) DO UPDATE SET level = excluded.level, star = excluded.star
	`, userID, mechaID, level, star, e.now.UnixMilli(), e.now.UnixMilli())
	if err != nil {
		t.Fatalf("grant mecha %s: %v", mechaID, err)
	}
}

func (e *testEnv) doJSON(t *testing.T, method, path, token string, body any) *http.Response {
	t.Helper()
	var buf bytes.Buffer
	if body != nil {
		if err := json.NewEncoder(&buf).Encode(body); err != nil {
			t.Fatalf("encode body: %v", err)
		}
	}
	req, err := http.NewRequest(method, e.server.URL+path, &buf)
	if err != nil {
		t.Fatalf("new request: %v", err)
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("do %s %s: %v", method, path, err)
	}
	return resp
}

type sseParsedEvent struct {
	Event string
	Data  string
}

func readSSEEvent(t *testing.T, r *bufio.Reader, timeout time.Duration) sseParsedEvent {
	t.Helper()
	type result struct {
		evt sseParsedEvent
		err error
	}
	ch := make(chan result, 1)
	go func() {
		var curEvent string
		var dataLines []string
		for {
			line, err := r.ReadString('\n')
			if err != nil {
				ch <- result{err: err}
				return
			}
			line = strings.TrimRight(line, "\r\n")
			if line == "" {
				if curEvent != "" || len(dataLines) > 0 {
					ch <- result{evt: sseParsedEvent{
						Event: curEvent,
						Data:  strings.Join(dataLines, "\n"),
					}}
					return
				}
				continue
			}
			if strings.HasPrefix(line, ":") {
				continue
			}
			if strings.HasPrefix(line, "event:") {
				curEvent = strings.TrimSpace(strings.TrimPrefix(line, "event:"))
			} else if strings.HasPrefix(line, "data:") {
				dataLines = append(dataLines, strings.TrimSpace(strings.TrimPrefix(line, "data:")))
			}
		}
	}()

	select {
	case res := <-ch:
		if res.err != nil {
			t.Fatalf("read SSE event: %v", res.err)
		}
		return res.evt
	case <-time.After(timeout):
		t.Fatalf("timed out waiting for SSE event after %v", timeout)
		return sseParsedEvent{}
	}
}

func TestRoomLifecycleOwnershipCheerAndZeroMutation(t *testing.T) {
	env := newTestEnv(t)
	host := env.registerUser(t, "room_host", "哥哥机师")
	guest := env.registerUser(t, "room_guest", "妹妹机师")
	third := env.registerUser(t, "room_third", "围观机师")

	// 升级房主默认机甲，确认默认开启公平模式时开战拉平，非公平模式携带真实成长倍率
	_, _ = env.sqlDB.ExecContext(context.Background(), `UPDATE wallets SET credits = 2000, alloy = 200 WHERE user_id = ?`, host.User.ID)
	progSvc := progression.NewService(env.sqlDB, env.cat)
	if _, err := progSvc.Upgrade(context.Background(), host.User.ID, "valkyrie", 3); err != nil {
		t.Fatalf("upgrade host valkyrie: %v", err)
	}
	env.grantMecha(t, guest.User.ID, "ronin", 2, 1)

	// 记录开战前钱包、燃料与赛季统计
	var creditsBefore, alloyBefore, fuelBefore int
	if err := env.sqlDB.QueryRowContext(context.Background(), `SELECT credits, alloy, battle_fuel FROM wallets WHERE user_id = ?`, host.User.ID).
		Scan(&creditsBefore, &alloyBefore, &fuelBefore); err != nil {
		t.Fatalf("query wallet before: %v", err)
	}
	var seasonPlayedBefore, seasonWinsBefore, seasonLossesBefore int
	if err := env.sqlDB.QueryRowContext(context.Background(), `SELECT COALESCE(SUM(matches_played),0), COALESCE(SUM(wins),0), COALESCE(SUM(losses),0) FROM season_stats WHERE user_id IN (?, ?)`, host.User.ID, guest.User.ID).
		Scan(&seasonPlayedBefore, &seasonWinsBefore, &seasonLossesBefore); err != nil {
		t.Fatalf("query season_stats before: %v", err)
	}

	// 未拥有机甲不能建房
	resp := env.doJSON(t, http.MethodPost, "/api/rooms", host.Token, map[string]any{"mechaId": "titan"})
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("expected 403 for unowned mecha on create, got %d", resp.StatusCode)
	}

	// 创建第一个房间，再创建第二个房间应自动关闭第一个 waiting 房间
	resp = env.doJSON(t, http.MethodPost, "/api/rooms", host.Token, map[string]any{"mechaId": "valkyrie"})
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("expected 201 create room 1, got %d", resp.StatusCode)
	}
	var create1 struct {
		Room RoomView `json:"room"`
	}
	_ = json.NewDecoder(resp.Body).Decode(&create1)
	_ = resp.Body.Close()

	env.now = env.now.Add(2 * time.Second)
	resp = env.doJSON(t, http.MethodPost, "/api/rooms", host.Token, map[string]any{"mechaId": "valkyrie"})
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("expected 201 create room 2, got %d", resp.StatusCode)
	}
	var create2 struct {
		Room RoomView `json:"room"`
	}
	_ = json.NewDecoder(resp.Body).Decode(&create2)
	_ = resp.Body.Close()

	code := create2.Room.Code
	if !IsValidRoomCode(code) {
		t.Fatalf("invalid 4-digit room code: %q", code)
	}
	if create2.Room.Host.Level != 4 || create2.Room.Host.Modifiers.HPMult <= 1.04 {
		t.Fatalf("expected upgraded Lv.4 host snapshot, got %+v", create2.Room.Host)
	}
	if !create2.Room.FairMode {
		t.Fatalf("expected fairMode=true by default")
	}

	// 列表只保留最新的房间（旧房间已自动关闭）且透出 fairMode
	resp = env.doJSON(t, http.MethodGet, "/api/rooms", guest.Token, nil)
	var listRes struct {
		Rooms []RoomSummary `json:"rooms"`
	}
	_ = json.NewDecoder(resp.Body).Decode(&listRes)
	_ = resp.Body.Close()
	if len(listRes.Rooms) != 1 || listRes.Rooms[0].Code != code || !listRes.Rooms[0].FairMode {
		t.Fatalf("expected only active fair-mode room %s, got %+v", code, listRes.Rooms)
	}

	// 未拥有机甲不能加入
	resp = env.doJSON(t, http.MethodPost, "/api/rooms/"+code+"/join", guest.Token, map[string]any{"mechaId": "titan"})
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("expected 403 for unowned mecha on join, got %d", resp.StatusCode)
	}

	// 合法加入
	resp = env.doJSON(t, http.MethodPost, "/api/rooms/"+code+"/join", guest.Token, map[string]any{"mechaId": "ronin"})
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 join, got %d", resp.StatusCode)
	}
	_ = resp.Body.Close()

	// 房主与挑战者幂等重连
	resp = env.doJSON(t, http.MethodPost, "/api/rooms/"+code+"/join", host.Token, map[string]any{"mechaId": "valkyrie"})
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 idempotent host join, got %d", resp.StatusCode)
	}
	resp = env.doJSON(t, http.MethodPost, "/api/rooms/"+code+"/join", guest.Token, map[string]any{"mechaId": "ronin"})
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 idempotent guest join, got %d", resp.StatusCode)
	}

	// 第三人尝试加入应返回 409 Conflict
	resp = env.doJSON(t, http.MethodPost, "/api/rooms/"+code+"/join", third.Token, map[string]any{"mechaId": "valkyrie"})
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusConflict {
		t.Fatalf("expected 409 room_full for third user, got %d", resp.StatusCode)
	}

	// 挑战者准备 -> 切换机甲 -> ready 自动重置为 false
	resp = env.doJSON(t, http.MethodPost, "/api/rooms/"+code+"/ready", guest.Token, map[string]any{"ready": true})
	var readyRes struct {
		Room RoomView `json:"room"`
	}
	_ = json.NewDecoder(resp.Body).Decode(&readyRes)
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK || readyRes.Room.Guest == nil || !readyRes.Room.Guest.Ready {
		t.Fatalf("expected guest ready=true, got %d %+v", resp.StatusCode, readyRes.Room.Guest)
	}

	resp = env.doJSON(t, http.MethodPost, "/api/rooms/"+code+"/mecha", guest.Token, map[string]any{"mechaId": "valkyrie"})
	var switchRes struct {
		Room RoomView `json:"room"`
	}
	_ = json.NewDecoder(resp.Body).Decode(&switchRes)
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK || switchRes.Room.Guest.MechaID != "valkyrie" || switchRes.Room.Guest.Ready {
		t.Fatalf("expected switched mecha=valkyrie & ready=false, got %d %+v", resp.StatusCode, switchRes.Room.Guest)
	}

	// 挑战者不能发起 start
	resp = env.doJSON(t, http.MethodPost, "/api/rooms/"+code+"/start", guest.Token, nil)
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("expected 403 for guest start, got %d", resp.StatusCode)
	}

	// 房主切换 fair-mode (false -> true)，非房主切换被拒绝 403
	resp = env.doJSON(t, http.MethodPost, "/api/rooms/"+code+"/fair-mode", guest.Token, map[string]any{"fairMode": false})
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("expected 403 for guest fair-mode toggle, got %d", resp.StatusCode)
	}
	resp = env.doJSON(t, http.MethodPost, "/api/rooms/"+code+"/fair-mode", host.Token, map[string]any{"fairMode": false})
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 host fair-mode=false, got %d", resp.StatusCode)
	}
	resp = env.doJSON(t, http.MethodPost, "/api/rooms/"+code+"/fair-mode", host.Token, map[string]any{"fairMode": true})
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 host fair-mode=true, got %d", resp.StatusCode)
	}

	// 房主开战，校验 seed >= 1、公平模式拉平为 Lv1 0★ 基础面板、重置 cheer
	resp = env.doJSON(t, http.MethodPost, "/api/rooms/"+code+"/start", host.Token, nil)
	var startRes struct {
		Room RoomView `json:"room"`
	}
	_ = json.NewDecoder(resp.Body).Decode(&startRes)
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK || startRes.Room.Status != StatusFighting || startRes.Room.Seed == 0 {
		t.Fatalf("unexpected start result: %d %+v", resp.StatusCode, startRes.Room)
	}
	if startRes.Room.Host.Level != 1 || startRes.Room.Host.Star != 0 || startRes.Room.Host.Modifiers.HPMult != 1.0 ||
		startRes.Room.Guest == nil || startRes.Room.Guest.Level != 1 || startRes.Room.Guest.Star != 0 {
		t.Fatalf("expected fair mode equalized Lv1 0★ on start, got host=%+v guest=%+v", startRes.Room.Host, startRes.Room.Guest)
	}

	// 应援权限：第三账号 403，为对方加油 400
	resp = env.doJSON(t, http.MethodPost, "/api/rooms/"+code+"/cheer", third.Token, map[string]any{"side": "p1"})
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("expected 403 for non-participant cheer, got %d", resp.StatusCode)
	}
	resp = env.doJSON(t, http.MethodPost, "/api/rooms/"+code+"/cheer", host.Token, map[string]any{"side": "p2"})
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusBadRequest {
		t.Fatalf("expected 400 for cheering opponent side, got %d", resp.StatusCode)
	}

	// 房主为己方应援：首次成功 -> 1 秒内再次应援触发 429 并带 retryAfterMs
	resp = env.doJSON(t, http.MethodPost, "/api/rooms/"+code+"/cheer", host.Token, map[string]any{"side": "p1"})
	var cheer1 struct {
		Cheer RoomCheerEvent `json:"cheer"`
		Room  RoomView       `json:"room"`
	}
	_ = json.NewDecoder(resp.Body).Decode(&cheer1)
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK || cheer1.Cheer.CheerSeq != 1 || cheer1.Cheer.CheerP1 != 1 ||
		cheer1.Cheer.EnergyGain != 8 || cheer1.Cheer.HealPct != 0.015 {
		t.Fatalf("unexpected cheer1: %d %+v", resp.StatusCode, cheer1)
	}

	env.now = env.now.Add(1 * time.Second)
	resp = env.doJSON(t, http.MethodPost, "/api/rooms/"+code+"/cheer", host.Token, map[string]any{"side": "p1"})
	var cdPayload struct {
		Error        string `json:"error"`
		RetryAfterMs int64  `json:"retryAfterMs"`
	}
	_ = json.NewDecoder(resp.Body).Decode(&cdPayload)
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusTooManyRequests || cdPayload.RetryAfterMs != 2000 {
		t.Fatalf("expected 429 retryAfterMs=2000, got %d %+v", resp.StatusCode, cdPayload)
	}

	// 连续推进冷却直至达到 p1 上限 6 次，第 7 次必须返回 409
	for i := 2; i <= CheerCapPerSide; i++ {
		env.now = env.now.Add(3 * time.Second)
		resp = env.doJSON(t, http.MethodPost, "/api/rooms/"+code+"/cheer", host.Token, map[string]any{"side": "p1"})
		_ = resp.Body.Close()
		if resp.StatusCode != http.StatusOK {
			t.Fatalf("expected cheer #%d ok, got %d", i, resp.StatusCode)
		}
	}
	env.now = env.now.Add(3 * time.Second)
	resp = env.doJSON(t, http.MethodPost, "/api/rooms/"+code+"/cheer", host.Token, map[string]any{"side": "p1"})
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusConflict {
		t.Fatalf("expected 409 cheer_capped at 7th cheer, got %d", resp.StatusCode)
	}

	// 原子结算：房主报 p1 ko -> 挑战者后报 p2 timeout 不会覆盖首笔结果
	resp = env.doJSON(t, http.MethodPost, "/api/rooms/"+code+"/finish", host.Token, map[string]any{
		"winnerSlot":  "p1",
		"reason":      "ko",
		"durationSec": 42.5,
	})
	var fin1 struct {
		Room RoomView `json:"room"`
	}
	_ = json.NewDecoder(resp.Body).Decode(&fin1)
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK || fin1.Room.Status != StatusFinished || fin1.Room.FinishResult == nil ||
		fin1.Room.FinishResult.WinnerSlot != "p1" || fin1.Room.FinishResult.CheerP1 != CheerCapPerSide {
		t.Fatalf("unexpected finish1: %d %+v", resp.StatusCode, fin1.Room)
	}

	resp = env.doJSON(t, http.MethodPost, "/api/rooms/"+code+"/finish", guest.Token, map[string]any{
		"winnerSlot":  "p2",
		"reason":      "timeout",
		"durationSec": 90.0,
	})
	var fin2 struct {
		Room RoomView `json:"room"`
	}
	_ = json.NewDecoder(resp.Body).Decode(&fin2)
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK || fin2.Room.FinishResult.WinnerSlot != "p1" || fin2.Room.FinishResult.Reason != "ko" {
		t.Fatalf("expected first-write-wins p1/ko, got %d %+v", resp.StatusCode, fin2.Room.FinishResult)
	}

	// 校验双方各扣除 1 格出击燃料、发放首局约战奖励 (+160/+10 vs +30/+2)，且排位胜负零变更
	var creditsAfter, alloyAfter, fuelAfter int
	if err := env.sqlDB.QueryRowContext(context.Background(), `SELECT credits, alloy, battle_fuel FROM wallets WHERE user_id = ?`, host.User.ID).
		Scan(&creditsAfter, &alloyAfter, &fuelAfter); err != nil {
		t.Fatalf("query wallet after: %v", err)
	}
	if creditsAfter != creditsBefore+160 || alloyAfter != alloyBefore+10 || fuelAfter != fuelBefore-1 {
		t.Fatalf("room duel must deduct 1 fuel and grant win reward (160/10): before=(%d,%d,%d) after=(%d,%d,%d)",
			creditsBefore, alloyBefore, fuelBefore, creditsAfter, alloyAfter, fuelAfter)
	}
	var guestFuelAfter int
	if err := env.sqlDB.QueryRowContext(context.Background(), `SELECT battle_fuel FROM wallets WHERE user_id = ?`, guest.User.ID).
		Scan(&guestFuelAfter); err != nil {
		t.Fatalf("query guest fuel after: %v", err)
	}
	if guestFuelAfter != fuelBefore-1 {
		t.Fatalf("room duel must deduct 1 fuel from guest too: got %d want %d", guestFuelAfter, fuelBefore-1)
	}
	var ledgerCount int
	if err := env.sqlDB.QueryRowContext(context.Background(), `SELECT COUNT(1) FROM currency_ledger WHERE reason = 'room_duel_fuel' AND delta = -1`).Scan(&ledgerCount); err != nil {
		t.Fatalf("query room_duel_fuel ledger: %v", err)
	}
	if ledgerCount != 2 {
		t.Fatalf("expected 2 room_duel_fuel ledger rows, got %d", ledgerCount)
	}
	var seasonPlayedAfter, seasonWinsAfter, seasonLossesAfter int
	if err := env.sqlDB.QueryRowContext(context.Background(), `SELECT COALESCE(SUM(matches_played),0), COALESCE(SUM(wins),0), COALESCE(SUM(losses),0) FROM season_stats WHERE user_id IN (?, ?)`, host.User.ID, guest.User.ID).
		Scan(&seasonPlayedAfter, &seasonWinsAfter, &seasonLossesAfter); err != nil {
		t.Fatalf("query season_stats after: %v", err)
	}
	if seasonPlayedAfter != seasonPlayedBefore || seasonWinsAfter != seasonWinsBefore || seasonLossesAfter != seasonLossesBefore {
		t.Fatalf("friendly room duel must not mutate season_stats: before=(%d,%d,%d) after=(%d,%d,%d)",
			seasonPlayedBefore, seasonWinsBefore, seasonLossesBefore, seasonPlayedAfter, seasonWinsAfter, seasonLossesAfter)
	}

	// 房主离开 -> 关闭房间并从活跃列表移除
	resp = env.doJSON(t, http.MethodPost, "/api/rooms/"+code+"/leave", host.Token, nil)
	var leaveRes struct {
		Closed bool `json:"closed"`
	}
	_ = json.NewDecoder(resp.Body).Decode(&leaveRes)
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK || !leaveRes.Closed {
		t.Fatalf("expected host leave closed=true, got %d %+v", resp.StatusCode, leaveRes)
	}

	resp = env.doJSON(t, http.MethodGet, "/api/rooms", guest.Token, nil)
	_ = json.NewDecoder(resp.Body).Decode(&listRes)
	_ = resp.Body.Close()
	if len(listRes.Rooms) != 0 {
		t.Fatalf("expected 0 rooms after host leave, got %+v", listRes.Rooms)
	}
}

func TestRoomSSEStreamCheerCloseAndDisconnect(t *testing.T) {
	env := newTestEnv(t)
	host := env.registerUser(t, "sse_host", "流测试房主")
	guest := env.registerUser(t, "sse_guest", "流测试挑战者")

	resp := env.doJSON(t, http.MethodPost, "/api/rooms", host.Token, map[string]any{"mechaId": "valkyrie"})
	var created struct {
		Room RoomView `json:"room"`
	}
	_ = json.NewDecoder(resp.Body).Decode(&created)
	_ = resp.Body.Close()
	code := created.Room.Code

	// 无效房间号应返回 404
	badResp := env.doJSON(t, http.MethodGet, "/api/rooms/abcd/events", host.Token, nil)
	_ = badResp.Body.Close()
	if badResp.StatusCode != http.StatusNotFound {
		t.Fatalf("expected 404 for invalid room code on SSE, got %d", badResp.StatusCode)
	}

	// 建立 SSE 连接
	streamCtx, cancelStream := context.WithCancel(context.Background())
	req, err := http.NewRequestWithContext(streamCtx, http.MethodGet, env.server.URL+"/api/rooms/"+code+"/events", nil)
	if err != nil {
		t.Fatalf("new SSE request: %v", err)
	}
	req.Header.Set("Authorization", "Bearer "+host.Token)
	sseResp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("connect SSE: %v", err)
	}
	if ct := sseResp.Header.Get("Content-Type"); ct != "text/event-stream" {
		t.Fatalf("expected Content-Type text/event-stream, got %q", ct)
	}
	reader := bufio.NewReader(sseResp.Body)

	// 1. 首帧 room_state
	evt := readSSEEvent(t, reader, 2*time.Second)
	if evt.Event != "room_state" {
		t.Fatalf("expected room_state, got %+v", evt)
	}
	var stateView RoomView
	if err := json.Unmarshal([]byte(evt.Data), &stateView); err != nil {
		t.Fatalf("decode room_state: %v", err)
	}
	if stateView.Code != code || stateView.ViewerCount != 1 {
		t.Fatalf("unexpected initial room_state: %+v", stateView)
	}

	// 2. 加入触发 room_update，开战触发 room_start
	r := env.doJSON(t, http.MethodPost, "/api/rooms/"+code+"/join", guest.Token, map[string]any{"mechaId": "valkyrie"})
	_ = r.Body.Close()
	evt = readSSEEvent(t, reader, 2*time.Second)
	if evt.Event != "room_update" {
		t.Fatalf("expected room_update on join, got %+v", evt)
	}

	r = env.doJSON(t, http.MethodPost, "/api/rooms/"+code+"/start", host.Token, nil)
	_ = r.Body.Close()
	evt = readSSEEvent(t, reader, 2*time.Second)
	if evt.Event != "room_start" {
		t.Fatalf("expected room_start, got %+v", evt)
	}

	// 3. 应援触发 room_cheer
	r = env.doJSON(t, http.MethodPost, "/api/rooms/"+code+"/cheer", guest.Token, map[string]any{"side": "p2"})
	_ = r.Body.Close()
	evt = readSSEEvent(t, reader, 2*time.Second)
	if evt.Event != "room_cheer" {
		t.Fatalf("expected room_cheer, got %+v", evt)
	}
	var cheerEvt RoomCheerEvent
	if err := json.Unmarshal([]byte(evt.Data), &cheerEvt); err != nil {
		t.Fatalf("decode room_cheer: %v", err)
	}
	if cheerEvt.Side != "p2" || cheerEvt.CheerP2 != 1 || cheerEvt.CheerSeq != 1 || cheerEvt.EnergyGain != 8 {
		t.Fatalf("unexpected room_cheer payload: %+v", cheerEvt)
	}

	// 4. 第二条订阅连接测试主动断开后 viewerCount 回收（无泄漏）
	discCtx, cancelDisc := context.WithCancel(context.Background())
	req2, _ := http.NewRequestWithContext(discCtx, http.MethodGet, env.server.URL+"/api/rooms/"+code+"/events", nil)
	req2.Header.Set("Authorization", "Bearer "+guest.Token)
	sseResp2, err := http.DefaultClient.Do(req2)
	if err != nil {
		t.Fatalf("connect SSE 2: %v", err)
	}
	evt2 := readSSEEvent(t, bufio.NewReader(sseResp2.Body), 2*time.Second)
	if evt2.Event != "room_state" {
		t.Fatalf("expected room_state on SSE 2, got %+v", evt2)
	}
	cancelDisc()
	_ = sseResp2.Body.Close()

	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		env.svc.mu.Lock()
		viewers := len(env.svc.rooms[code].subscribers)
		env.svc.mu.Unlock()
		if viewers == 1 {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	env.svc.mu.Lock()
	viewers := len(env.svc.rooms[code].subscribers)
	env.svc.mu.Unlock()
	if viewers != 1 {
		t.Fatalf("expected subscriber cleanup to leave 1 viewer, got %d", viewers)
	}

	// 5. 挑战者对战中离开触发 room_update 且 guestLeft=true
	r = env.doJSON(t, http.MethodPost, "/api/rooms/"+code+"/leave", guest.Token, nil)
	_ = r.Body.Close()
	evt = readSSEEvent(t, reader, 2*time.Second)
	if evt.Event != "room_update" {
		t.Fatalf("expected room_update on guest fighting leave, got %+v", evt)
	}
	var leftView RoomView
	if err := json.Unmarshal([]byte(evt.Data), &leftView); err != nil {
		t.Fatalf("decode room_update: %v", err)
	}
	if !leftView.GuestLeft {
		t.Fatalf("expected guestLeft=true on mid-fight leave, got %+v", leftView)
	}

	// 6. 房主关闭房间触发 room_closed 并优雅结束流（服务端关闭响应体，无 goroutine 泄漏）
	r = env.doJSON(t, http.MethodPost, "/api/rooms/"+code+"/leave", host.Token, nil)
	_ = r.Body.Close()
	evt = readSSEEvent(t, reader, 2*time.Second)
	if evt.Event != "room_closed" {
		t.Fatalf("expected room_closed, got %+v", evt)
	}
	eofCh := make(chan error, 1)
	go func() {
		_, err := reader.ReadByte()
		eofCh <- err
	}()
	select {
	case err := <-eofCh:
		if err == nil {
			t.Fatalf("expected EOF after room_closed")
		}
	case <-time.After(2 * time.Second):
		t.Fatalf("SSE stream did not close cleanly after room_closed")
	}
	cancelStream()
	_ = sseResp.Body.Close()
}

func TestRoomCleanupIdleRoomsAndRoomCap(t *testing.T) {
	env := newTestEnv(t)
	env.svc.MaxRooms = 2
	u1 := env.registerUser(t, "cap_u1", "甲")
	u2 := env.registerUser(t, "cap_u2", "乙")
	u3 := env.registerUser(t, "cap_u3", "丙")

	if _, err := env.svc.Create(context.Background(), u1.User.ID, "甲", "valkyrie"); err != nil {
		t.Fatalf("create u1: %v", err)
	}
	if _, err := env.svc.Create(context.Background(), u2.User.ID, "乙", "valkyrie"); err != nil {
		t.Fatalf("create u2: %v", err)
	}
	if _, err := env.svc.Create(context.Background(), u3.User.ID, "丙", "valkyrie"); err != ErrRoomLimit {
		t.Fatalf("expected ErrRoomLimit, got %v", err)
	}

	// 超过 30 分钟空闲自动回收
	env.now = env.now.Add(31 * time.Minute)
	if closed := env.svc.CleanupExpired(); closed != 2 {
		t.Fatalf("expected 2 expired rooms closed, got %d", closed)
	}
	if got := env.svc.List(); len(got) != 0 {
		t.Fatalf("expected empty room list after expiry, got %s", fmt.Sprintf("%+v", got))
	}
}

func TestRoomGuestLeftClearedOnFinishAndConcurrentCloseAll(t *testing.T) {
	env := newTestEnv(t)
	host := env.registerUser(t, "conc_host", "并发房主")
	guest := env.registerUser(t, "conc_guest", "并发挑战者")
	ctx := context.Background()

	rv, err := env.svc.Create(ctx, host.User.ID, "并发房主", "valkyrie")
	if err != nil {
		t.Fatalf("create: %v", err)
	}
	if _, err := env.svc.Join(ctx, rv.Code, guest.User.ID, "并发挑战者", "valkyrie"); err != nil {
		t.Fatalf("join: %v", err)
	}
	if _, err := env.svc.Start(ctx, rv.Code, host.User.ID); err != nil {
		t.Fatalf("start: %v", err)
	}

	// 并发订阅 + 应援 + 挑战者中途离开 + 结算，最后 CloseAll 验证零死锁/竞态
	ch, _, unsub, err := env.svc.Subscribe(rv.Code)
	if err != nil {
		t.Fatalf("subscribe: %v", err)
	}
	defer unsub()

	done := make(chan struct{})
	leaveDone := make(chan struct{})
	go func() {
		defer close(done)
		for i := 0; i < 6; i++ {
			_, _, _ = env.svc.Cheer(rv.Code, host.User.ID, "并发房主", "p1")
		}
	}()
	go func() {
		defer close(leaveDone)
		_, _ = env.svc.Leave(rv.Code, guest.User.ID)
	}()
	<-done
	<-leaveDone

	env.now = env.now.Add(15 * time.Second)
	fin, err := env.svc.Finish(rv.Code, host.User.ID, FinishRequest{
		WinnerSlot:  "p1",
		Reason:      "ko",
		DurationSec: 20,
	})
	if err != nil {
		t.Fatalf("finish: %v", err)
	}
	if fin.Guest != nil || fin.GuestLeft {
		t.Fatalf("expected departed guest cleared on Finish, got guest=%+v guestLeft=%v", fin.Guest, fin.GuestLeft)
	}
	if closed := env.svc.CloseAll("server_shutdown"); closed != 1 {
		t.Fatalf("expected 1 room closed by CloseAll, got %d", closed)
	}
	// channel 应已关闭
	timeout := time.After(2 * time.Second)
	for {
		select {
		case _, ok := <-ch:
			if !ok {
				return
			}
		case <-timeout:
			t.Fatalf("expected subscriber channel closed after CloseAll")
		}
	}
}

func TestRoomStartRequiresFuelForBothPlayers(t *testing.T) {
	env := newTestEnv(t)
	host := env.registerUser(t, "fuel_host", "燃料房主")
	guest := env.registerUser(t, "fuel_guest", "燃料挑战者")
	ctx := context.Background()

	setFuel := func(uid int64, fuel int) {
		t.Helper()
		if _, err := env.sqlDB.ExecContext(ctx, `UPDATE wallets SET battle_fuel = ? WHERE user_id = ?`, fuel, uid); err != nil {
			t.Fatalf("set fuel: %v", err)
		}
	}
	getFuel := func(uid int64) int {
		t.Helper()
		var f int
		if err := env.sqlDB.QueryRowContext(ctx, `SELECT battle_fuel FROM wallets WHERE user_id = ?`, uid).Scan(&f); err != nil {
			t.Fatalf("get fuel: %v", err)
		}
		return f
	}

	rv, err := env.svc.Create(ctx, host.User.ID, "燃料房主", "valkyrie")
	if err != nil {
		t.Fatalf("create: %v", err)
	}
	if _, err := env.svc.Join(ctx, rv.Code, guest.User.ID, "燃料挑战者", "valkyrie"); err != nil {
		t.Fatalf("join: %v", err)
	}

	// 1. 房主 0 燃料 -> 409，挑战者燃料不得被误扣
	setFuel(host.User.ID, 0)
	setFuel(guest.User.ID, 2)
	resp := env.doJSON(t, http.MethodPost, "/api/rooms/"+rv.Code+"/start", host.Token, nil)
	var errBody map[string]any
	_ = json.NewDecoder(resp.Body).Decode(&errBody)
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusConflict || errBody["error"] != "insufficient_battle_fuel" {
		t.Fatalf("expected 409 insufficient_battle_fuel for host=0, got %d %+v", resp.StatusCode, errBody)
	}
	if got := getFuel(guest.User.ID); got != 2 {
		t.Fatalf("guest fuel must remain untouched when host fails, got %d", got)
	}

	// 2. 挑战者 0 燃料 -> 409，房主燃料整体回滚不得被误扣
	setFuel(host.User.ID, 2)
	setFuel(guest.User.ID, 0)
	resp = env.doJSON(t, http.MethodPost, "/api/rooms/"+rv.Code+"/start", host.Token, nil)
	errBody = nil
	_ = json.NewDecoder(resp.Body).Decode(&errBody)
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusConflict || errBody["error"] != "insufficient_battle_fuel" {
		t.Fatalf("expected 409 insufficient_battle_fuel for guest=0, got %d %+v", resp.StatusCode, errBody)
	}
	if got := getFuel(host.User.ID); got != 2 {
		t.Fatalf("host fuel must roll back when guest lacks fuel, got %d", got)
	}

	// 3. 双方各 1 燃料 -> 开战成功，双双归 0；完赛后再来一局必须被拦截
	setFuel(host.User.ID, 1)
	setFuel(guest.User.ID, 1)
	resp = env.doJSON(t, http.MethodPost, "/api/rooms/"+rv.Code+"/start", host.Token, nil)
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 when both have 1 fuel, got %d", resp.StatusCode)
	}
	if getFuel(host.User.ID) != 0 || getFuel(guest.User.ID) != 0 {
		t.Fatalf("expected both fuels to be 0 after start, got host=%d guest=%d", getFuel(host.User.ID), getFuel(guest.User.ID))
	}
	env.now = env.now.Add(15 * time.Second)
	if _, err := env.svc.Finish(rv.Code, host.User.ID, FinishRequest{WinnerSlot: "p1", Reason: "ko", DurationSec: 25}); err != nil {
		t.Fatalf("finish: %v", err)
	}
	resp = env.doJSON(t, http.MethodPost, "/api/rooms/"+rv.Code+"/start", host.Token, nil)
	errBody = nil
	_ = json.NewDecoder(resp.Body).Decode(&errBody)
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusConflict || errBody["error"] != "insufficient_battle_fuel" {
		t.Fatalf("expected 409 insufficient_battle_fuel on rematch with 0 fuel, got %d %+v", resp.StatusCode, errBody)
	}
}

func TestRoomDailyRewardCap(t *testing.T) {
	env := newTestEnv(t)
	host := env.registerUser(t, "cap_r_host", "限额房主")
	guest := env.registerUser(t, "cap_r_guest", "限额挑战者")
	ctx := context.Background()

	if _, err := env.sqlDB.ExecContext(ctx, `UPDATE wallets SET credits = 0, alloy = 0, battle_fuel = 6 WHERE user_id IN (?, ?)`, host.User.ID, guest.User.ID); err != nil {
		t.Fatalf("seed wallets: %v", err)
	}

	rv, err := env.svc.Create(ctx, host.User.ID, "限额房主", "valkyrie")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := env.svc.Join(ctx, rv.Code, guest.User.ID, "限额挑战者", "valkyrie"); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 6; i++ {
		if _, err := env.svc.Start(ctx, rv.Code, host.User.ID); err != nil {
			t.Fatalf("start %d: %v", i, err)
		}
		env.now = env.now.Add(15 * time.Second)
		if _, err := env.svc.Finish(rv.Code, host.User.ID, FinishRequest{WinnerSlot: "p1", Reason: "ko", DurationSec: 25}); err != nil {
			t.Fatalf("finish %d: %v", i, err)
		}
	}
	var hostCr, hostAl, hostFuel, guestCr, guestAl, guestFuel int
	if err := env.sqlDB.QueryRowContext(ctx, `SELECT credits, alloy, battle_fuel FROM wallets WHERE user_id = ?`, host.User.ID).Scan(&hostCr, &hostAl, &hostFuel); err != nil {
		t.Fatalf("query host wallet: %v", err)
	}
	if err := env.sqlDB.QueryRowContext(ctx, `SELECT credits, alloy, battle_fuel FROM wallets WHERE user_id = ?`, guest.User.ID).Scan(&guestCr, &guestAl, &guestFuel); err != nil {
		t.Fatalf("query guest wallet: %v", err)
	}
	if hostCr != 5*160 || hostAl != 5*10 || hostFuel != 0 {
		t.Fatalf("expected host capped at 5 wins (800/50) fuel=0, got (%d/%d) fuel=%d", hostCr, hostAl, hostFuel)
	}
	if guestCr != 5*30 || guestAl != 5*2 || guestFuel != 0 {
		t.Fatalf("expected guest capped at 5 losses (150/10) fuel=0, got (%d/%d) fuel=%d", guestCr, guestAl, guestFuel)
	}
	var hostDistinct, guestDistinct int
	if err := env.sqlDB.QueryRowContext(ctx, `SELECT COUNT(DISTINCT ref_id) FROM currency_ledger WHERE user_id = ? AND reason = 'room_win'`, host.User.ID).Scan(&hostDistinct); err != nil {
		t.Fatalf("query host reward ledger: %v", err)
	}
	if err := env.sqlDB.QueryRowContext(ctx, `SELECT COUNT(DISTINCT ref_id) FROM currency_ledger WHERE user_id = ? AND reason = 'room_loss'`, guest.User.ID).Scan(&guestDistinct); err != nil {
		t.Fatalf("query guest reward ledger: %v", err)
	}
	if hostDistinct != 5 || guestDistinct != 5 {
		t.Fatalf("expected 5 distinct rewarded duels per player, got host=%d guest=%d", hostDistinct, guestDistinct)
	}
}

func TestRoomTooFastFinishAndFairModeValidation(t *testing.T) {
	env := newTestEnv(t)
	host := env.registerUser(t, "fast_host", "防作弊房主")
	guest := env.registerUser(t, "fast_guest", "防作弊挑战者")
	ctx := context.Background()

	// 升级双方机甲，验证公平模式全链路拉平、关闭公平模式保留真实属性
	if _, err := env.sqlDB.ExecContext(ctx, `UPDATE wallets SET credits = 5000, alloy = 500, battle_fuel = 4 WHERE user_id IN (?, ?)`, host.User.ID, guest.User.ID); err != nil {
		t.Fatalf("seed wallets: %v", err)
	}
	progSvc := progression.NewService(env.sqlDB, env.cat)
	if _, err := progSvc.Upgrade(ctx, host.User.ID, "valkyrie", 4); err != nil {
		t.Fatalf("upgrade host: %v", err)
	}
	env.grantMecha(t, guest.User.ID, "ronin", 8, 2)

	resp := env.doJSON(t, http.MethodPost, "/api/rooms", host.Token, map[string]any{"mechaId": "valkyrie"})
	var created struct {
		Room RoomView `json:"room"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&created); err != nil {
		t.Fatalf("decode create: %v", err)
	}
	_ = resp.Body.Close()
	code := created.Room.Code
	if created.Room.Host.Level != 5 {
		t.Fatalf("expected waiting room to keep real host Lv.5, got %+v", created.Room.Host)
	}

	// handleFairMode 传入 {} 必须返回 400 invalid_input
	resp = env.doJSON(t, http.MethodPost, "/api/rooms/"+code+"/fair-mode", host.Token, map[string]any{})
	var errBody map[string]any
	if err := json.NewDecoder(resp.Body).Decode(&errBody); err != nil {
		t.Fatalf("decode fair-mode empty err: %v", err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusBadRequest || errBody["error"] != "invalid_input" {
		t.Fatalf("expected 400 invalid_input for empty fair-mode payload, got %d %+v", resp.StatusCode, errBody)
	}

	resp = env.doJSON(t, http.MethodPost, "/api/rooms/"+code+"/join", guest.Token, map[string]any{"mechaId": "ronin"})
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("join failed: %d", resp.StatusCode)
	}

	// 1. 公平模式开战 -> room_start / SSE 重连 room_state / room_cheer / room_finish 全部拉平为 Lv1 0★
	resp = env.doJSON(t, http.MethodPost, "/api/rooms/"+code+"/start", host.Token, nil)
	var startFair struct {
		Room RoomView `json:"room"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&startFair); err != nil {
		t.Fatalf("decode startFair: %v", err)
	}
	_ = resp.Body.Close()
	assertEqualized := func(label string, v RoomView) {
		t.Helper()
		if v.Host.Level != 1 || v.Host.Star != 0 || v.Host.Modifiers.HPMult != 1.0 || v.Host.Modifiers.DamageMult != 1.0 {
			t.Fatalf("%s: expected equalized host Lv1 0★, got %+v", label, v.Host)
		}
		if v.Guest != nil && (v.Guest.Level != 1 || v.Guest.Star != 0 || v.Guest.Modifiers.HPMult != 1.0 || v.Guest.Modifiers.DamageMult != 1.0) {
			t.Fatalf("%s: expected equalized guest Lv1 0★, got %+v", label, v.Guest)
		}
	}
	assertEqualized("room_start(fair)", startFair.Room)

	// SSE 重连 room_state
	streamCtx, cancel := context.WithCancel(ctx)
	req, _ := http.NewRequestWithContext(streamCtx, http.MethodGet, env.server.URL+"/api/rooms/"+code+"/events", nil)
	req.Header.Set("Authorization", "Bearer "+guest.Token)
	sseResp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("connect SSE: %v", err)
	}
	reader := bufio.NewReader(sseResp.Body)
	stateEvt := readSSEEvent(t, reader, 2*time.Second)
	if stateEvt.Event != "room_state" {
		t.Fatalf("expected room_state, got %s", stateEvt.Event)
	}
	var reconnected RoomView
	if err := json.Unmarshal([]byte(stateEvt.Data), &reconnected); err != nil {
		t.Fatalf("unmarshal room_state: %v", err)
	}
	assertEqualized("SSE room_state(fair)", reconnected)

	// room_cheer 返回的 room view 仍必须拉平
	resp = env.doJSON(t, http.MethodPost, "/api/rooms/"+code+"/cheer", host.Token, map[string]any{"side": "p1"})
	var cheerFair struct {
		Room RoomView `json:"room"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&cheerFair); err != nil {
		t.Fatalf("decode cheerFair: %v", err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 cheerFair, got %d", resp.StatusCode)
	}
	assertEqualized("room_cheer(fair)", cheerFair.Room)
	// drain room_cheer SSE event
	_ = readSSEEvent(t, reader, 2*time.Second)

	// 反作弊：真实耗时 < 10s（即便 durationSec=25）必须返回 400 too_fast_finish
	env.now = env.now.Add(5 * time.Second)
	resp = env.doJSON(t, http.MethodPost, "/api/rooms/"+code+"/finish", host.Token, map[string]any{
		"winnerSlot":  "p1",
		"reason":      "ko",
		"durationSec": 25.0,
	})
	errBody = nil
	_ = json.NewDecoder(resp.Body).Decode(&errBody)
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusBadRequest || errBody["error"] != "too_fast_finish" {
		t.Fatalf("expected 400 too_fast_finish for 5s wall clock, got %d %+v", resp.StatusCode, errBody)
	}

	// 反作弊：真实耗时 >= 10s 但上报 durationSec=0 仍必须返回 400 too_fast_finish
	env.now = env.now.Add(10 * time.Second)
	resp = env.doJSON(t, http.MethodPost, "/api/rooms/"+code+"/finish", host.Token, map[string]any{
		"winnerSlot":  "p1",
		"reason":      "ko",
		"durationSec": 0.0,
	})
	errBody = nil
	_ = json.NewDecoder(resp.Body).Decode(&errBody)
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusBadRequest || errBody["error"] != "too_fast_finish" {
		t.Fatalf("expected 400 too_fast_finish for durationSec=0, got %d %+v", resp.StatusCode, errBody)
	}

	// 合法结算：room_finish 返回值与 SSE 推送均须保持公平模式拉平
	// 先验证对战中 guest 退场触发的 room_update 也保持公平拉平
	resp = env.doJSON(t, http.MethodPost, "/api/rooms/"+code+"/leave", guest.Token, nil)
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 guest leave during fair match, got %d", resp.StatusCode)
	}
	updEvt := readSSEEvent(t, reader, 2*time.Second)
	if updEvt.Event != "room_update" {
		t.Fatalf("expected room_update SSE event on guest leave, got %s", updEvt.Event)
	}
	var updView RoomView
	if err := json.Unmarshal([]byte(updEvt.Data), &updView); err != nil {
		t.Fatalf("unmarshal room_update SSE: %v", err)
	}
	assertEqualized("room_update SSE(fair)", updView)

	// 让挑战者重连回房间（仍保持公平模式），随后结算校验 room_finish
	resp = env.doJSON(t, http.MethodPost, "/api/rooms/"+code+"/join", guest.Token, map[string]any{"mechaId": "ronin"})
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 guest rejoin before finish, got %d", resp.StatusCode)
	}
	rejoinEvt := readSSEEvent(t, reader, 2*time.Second)
	if rejoinEvt.Event != "room_update" {
		t.Fatalf("expected room_update SSE event on guest rejoin, got %s", rejoinEvt.Event)
	}

	resp = env.doJSON(t, http.MethodPost, "/api/rooms/"+code+"/finish", host.Token, map[string]any{
		"winnerSlot":  "p1",
		"reason":      "ko",
		"durationSec": 20.0,
	})
	var finFair struct {
		Room RoomView `json:"room"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&finFair); err != nil {
		t.Fatalf("decode finFair: %v", err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 finFair, got %d", resp.StatusCode)
	}
	assertEqualized("room_finish HTTP(fair)", finFair.Room)
	finEvt := readSSEEvent(t, reader, 2*time.Second)
	if finEvt.Event != "room_finish" {
		t.Fatalf("expected room_finish SSE event, got %s", finEvt.Event)
	}
	var finSSEView RoomView
	if err := json.Unmarshal([]byte(finEvt.Data), &finSSEView); err != nil {
		t.Fatalf("unmarshal room_finish SSE: %v", err)
	}
	assertEqualized("room_finish SSE(fair)", finSSEView)
	cancel()
	_ = sseResp.Body.Close()

	// 2. 关闭公平模式后再开战 -> 必须保留双方真实属性 (Host Lv.5 0★, Guest Lv.8 2★)
	resp = env.doJSON(t, http.MethodPost, "/api/rooms/"+code+"/fair-mode", host.Token, map[string]any{"fairMode": false})
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 fairMode=false, got %d", resp.StatusCode)
	}
	resp = env.doJSON(t, http.MethodPost, "/api/rooms/"+code+"/start", host.Token, nil)
	var startUnfair struct {
		Room RoomView `json:"room"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&startUnfair); err != nil {
		t.Fatalf("decode startUnfair: %v", err)
	}
	_ = resp.Body.Close()
	if startUnfair.Room.Host.Level != 5 || startUnfair.Room.Host.Modifiers.HPMult <= 1.05 {
		t.Fatalf("expected real host Lv.5 stats with fairMode=false, got %+v", startUnfair.Room.Host)
	}
	if startUnfair.Room.Guest == nil || startUnfair.Room.Guest.Level != 8 || startUnfair.Room.Guest.Star != 2 || startUnfair.Room.Guest.Modifiers.HPMult <= 1.2 {
		t.Fatalf("expected real guest Lv.8 2★ stats with fairMode=false, got %+v", startUnfair.Room.Guest)
	}

	// 3. 验证 finishing / starting 状态锁保护与重复离场去重
	// 3a. finishing=true: SwitchMecha / SetFairMode / SetReady / Join / Cheer / Leave 均返回 ErrInvalidState，Create 与 CleanupExpired 不关闭
	env.svc.mu.Lock()
	rec := env.svc.rooms[code]
	savedGuest := rec.guest
	rec.finishing = true
	rec.guest = nil
	env.svc.mu.Unlock()
	if _, err := env.svc.SwitchMecha(ctx, code, host.User.ID, "防作弊房主", "valkyrie"); err != ErrInvalidState {
		t.Fatalf("expected ErrInvalidState for SwitchMecha while finishing, got %v", err)
	}
	if _, err := env.svc.SetFairMode(code, host.User.ID, true); err != ErrInvalidState {
		t.Fatalf("expected ErrInvalidState for SetFairMode while finishing, got %v", err)
	}
	if _, err := env.svc.Join(ctx, code, guest.User.ID, "防作弊挑战者", "ronin"); err != ErrInvalidState {
		t.Fatalf("expected ErrInvalidState for Join while finishing, got %v", err)
	}
	if _, _, err := env.svc.Cheer(code, host.User.ID, "防作弊房主", "p1"); err != ErrInvalidState {
		t.Fatalf("expected ErrInvalidState for Cheer while finishing, got %v", err)
	}
	if _, err := env.svc.Leave(code, host.User.ID); err != ErrInvalidState {
		t.Fatalf("expected ErrInvalidState for host Leave while finishing, got %v", err)
	}
	env.svc.mu.Lock()
	rec.guest = savedGuest
	env.svc.mu.Unlock()
	if _, err := env.svc.SetReady(code, guest.User.ID, true); err != ErrInvalidState {
		t.Fatalf("expected ErrInvalidState for SetReady while finishing, got %v", err)
	}
	if _, err := env.svc.Create(ctx, host.User.ID, "防作弊房主", "valkyrie"); err != nil {
		t.Fatalf("create second room while first finishing: %v", err)
	}
	env.now = env.now.Add(45 * time.Minute)
	_ = env.svc.CleanupExpired()
	env.svc.mu.Lock()
	stillExistsAfterFinishGuard := env.svc.rooms[code] == rec && rec.status != StatusClosed
	rec.finishing = false
	rec.updatedAtMs = env.now.UnixMilli()
	env.svc.mu.Unlock()
	if !stillExistsAfterFinishGuard {
		t.Fatalf("Create/CleanupExpired must NOT close a room with finishing=true")
	}

	// 3b. starting=true: SwitchMecha / SetFairMode / SetReady / Join / Leave 均返回 ErrInvalidState，Create 与 CleanupExpired 不关闭
	env.svc.mu.Lock()
	rec.starting = true
	rec.guest = nil
	env.svc.mu.Unlock()
	if _, err := env.svc.SwitchMecha(ctx, code, host.User.ID, "防作弊房主", "valkyrie"); err != ErrInvalidState {
		t.Fatalf("expected ErrInvalidState for SwitchMecha while starting, got %v", err)
	}
	if _, err := env.svc.SetFairMode(code, host.User.ID, true); err != ErrInvalidState {
		t.Fatalf("expected ErrInvalidState for SetFairMode while starting, got %v", err)
	}
	if _, err := env.svc.Join(ctx, code, guest.User.ID, "防作弊挑战者", "ronin"); err != ErrInvalidState {
		t.Fatalf("expected ErrInvalidState for Join while starting, got %v", err)
	}
	if _, err := env.svc.Leave(code, host.User.ID); err != ErrInvalidState {
		t.Fatalf("expected ErrInvalidState for Leave while starting, got %v", err)
	}
	env.svc.mu.Lock()
	rec.guest = savedGuest
	env.svc.mu.Unlock()
	if _, err := env.svc.SetReady(code, guest.User.ID, true); err != ErrInvalidState {
		t.Fatalf("expected ErrInvalidState for SetReady while starting, got %v", err)
	}
	if _, err := env.svc.Create(ctx, host.User.ID, "防作弊房主", "valkyrie"); err != nil {
		t.Fatalf("create third room while first starting: %v", err)
	}
	env.now = env.now.Add(45 * time.Minute)
	_ = env.svc.CleanupExpired()
	env.svc.mu.Lock()
	stillExistsAfterStartGuard := env.svc.rooms[code] == rec && rec.status != StatusClosed
	rec.starting = false
	rec.updatedAtMs = env.now.UnixMilli()
	env.svc.mu.Unlock()
	if !stillExistsAfterStartGuard {
		t.Fatalf("Create/CleanupExpired must NOT close a room with starting=true")
	}

	// 3c. 对战中重复调用 guest Leave 不应重复更新 updatedAtMs 或重复广播 room_update
	subCh, _, unsub, err := env.svc.Subscribe(code)
	if err != nil {
		t.Fatalf("subscribe for duplicate leave test: %v", err)
	}
	defer unsub()
	if _, err := env.svc.Leave(code, guest.User.ID); err != nil {
		t.Fatalf("first guest leave: %v", err)
	}
	select {
	case evt := <-subCh:
		if evt.Event != "room_update" {
			t.Fatalf("expected room_update on first guest leave, got %s", evt.Event)
		}
	case <-time.After(time.Second):
		t.Fatalf("expected room_update on first guest leave")
	}
	env.svc.mu.Lock()
	updatedAfterFirst := rec.updatedAtMs
	env.svc.mu.Unlock()
	env.now = env.now.Add(5 * time.Second)
	if closed, err := env.svc.Leave(code, guest.User.ID); err != nil || closed {
		t.Fatalf("expected duplicate guest leave no-op, got closed=%v err=%v", closed, err)
	}
	env.svc.mu.Lock()
	updatedAfterSecond := rec.updatedAtMs
	env.svc.mu.Unlock()
	if updatedAfterSecond != updatedAfterFirst {
		t.Fatalf("duplicate guest leave must not mutate updatedAtMs: before=%d after=%d", updatedAfterFirst, updatedAfterSecond)
	}
	select {
	case evt := <-subCh:
		t.Fatalf("duplicate guest leave must not broadcast event, got %+v", evt)
	default:
	}
}

func TestRoomDailyCapUsesShanghaiMidnight(t *testing.T) {
	env := newTestEnv(t)
	host := env.registerUser(t, "tz_host", "时区房主")
	guest := env.registerUser(t, "tz_guest", "时区挑战者")
	ctx := context.Background()

	if _, err := env.sqlDB.ExecContext(ctx, `UPDATE wallets SET credits = 0, alloy = 0, battle_fuel = 10 WHERE user_id IN (?, ?)`, host.User.ID, guest.User.ID); err != nil {
		t.Fatalf("seed wallets: %v", err)
	}
	rv, err := env.svc.Create(ctx, host.User.ID, "时区房主", "valkyrie")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := env.svc.Join(ctx, rv.Code, guest.User.ID, "时区挑战者", "valkyrie"); err != nil {
		t.Fatal(err)
	}

	// 2026-12-21 23:30 UTC == 2026-12-22 07:30 CST：打满 5 局有奖上限
	env.now = time.Date(2026, 12, 21, 23, 30, 0, 0, time.UTC)
	for i := 0; i < 5; i++ {
		if _, err := env.svc.Start(ctx, rv.Code, host.User.ID); err != nil {
			t.Fatalf("start %d: %v", i, err)
		}
		env.now = env.now.Add(15 * time.Second)
		if _, err := env.svc.Finish(rv.Code, host.User.ID, FinishRequest{WinnerSlot: "p1", Reason: "ko", DurationSec: 20}); err != nil {
			t.Fatalf("finish %d: %v", i, err)
		}
	}

	// 推进至 2026-12-22 00:01 UTC == 2026-12-22 08:01 CST（已跨 UTC 零点，但仍在同一 CST 自然日内！）-> 仍应封顶 5 局
	env.now = time.Date(2026, 12, 22, 0, 1, 0, 0, time.UTC)
	if _, err := env.svc.Start(ctx, rv.Code, host.User.ID); err != nil {
		t.Fatalf("start 6 (08:01 CST): %v", err)
	}
	env.now = env.now.Add(15 * time.Second)
	if _, err := env.svc.Finish(rv.Code, host.User.ID, FinishRequest{WinnerSlot: "p1", Reason: "ko", DurationSec: 20}); err != nil {
		t.Fatalf("finish 6 (08:01 CST): %v", err)
	}

	var hostCr int
	if err := env.sqlDB.QueryRowContext(ctx, `SELECT credits FROM wallets WHERE user_id = ?`, host.User.ID).Scan(&hostCr); err != nil {
		t.Fatalf("query host credits at 08:01 CST: %v", err)
	}
	if hostCr != 5*160 {
		t.Fatalf("07:30 CST and 08:01 CST share same CST day and must stay capped at 5*160=800, got %d", hostCr)
	}

	// 推进至 2026-12-22 16:01 UTC == 2026-12-23 00:01 CST（已跨 CST 零点）-> 奖励恢复发放
	env.now = time.Date(2026, 12, 22, 16, 1, 0, 0, time.UTC)
	if _, err := env.svc.Start(ctx, rv.Code, host.User.ID); err != nil {
		t.Fatalf("start 7 (next CST day): %v", err)
	}
	env.now = env.now.Add(15 * time.Second)
	if _, err := env.svc.Finish(rv.Code, host.User.ID, FinishRequest{WinnerSlot: "p1", Reason: "ko", DurationSec: 20}); err != nil {
		t.Fatalf("finish 7 (next CST day): %v", err)
	}
	if err := env.sqlDB.QueryRowContext(ctx, `SELECT credits FROM wallets WHERE user_id = ?`, host.User.ID).Scan(&hostCr); err != nil {
		t.Fatalf("query host credits next CST day: %v", err)
	}
	if hostCr != 6*160 {
		t.Fatalf("expected 6th duel rewarded after CST midnight (960), got %d", hostCr)
	}
}

func TestRoomGuestLeaveHostRewardHostLeaveRefundAndLedgerInvariant(t *testing.T) {
	env := newTestEnv(t)
	host := env.registerUser(t, "leave_host", "退赛测试房主")
	guest := env.registerUser(t, "leave_guest", "退赛测试挑战者")
	ctx := context.Background()

	if _, err := env.sqlDB.ExecContext(ctx, `UPDATE wallets SET credits = 0, alloy = 0, battle_fuel = 3 WHERE user_id IN (?, ?)`, host.User.ID, guest.User.ID); err != nil {
		t.Fatalf("seed wallets: %v", err)
	}

	// 1. 挑战者对战中主动离场：禁止再应援/结算，留场房主完赛仍获得奖励，退场挑战者无奖励
	rv, err := env.svc.Create(ctx, host.User.ID, "退赛测试房主", "valkyrie")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := env.svc.Join(ctx, rv.Code, guest.User.ID, "退赛测试挑战者", "valkyrie"); err != nil {
		t.Fatal(err)
	}
	if _, err := env.svc.Start(ctx, rv.Code, host.User.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := env.svc.Leave(rv.Code, guest.User.ID); err != nil {
		t.Fatalf("guest leave: %v", err)
	}

	resp := env.doJSON(t, http.MethodPost, "/api/rooms/"+rv.Code+"/cheer", guest.Token, map[string]any{"side": "p2"})
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("expected 403 when departed guest tries to cheer, got %d", resp.StatusCode)
	}

	env.now = env.now.Add(15 * time.Second)
	resp = env.doJSON(t, http.MethodPost, "/api/rooms/"+rv.Code+"/finish", guest.Token, map[string]any{
		"winnerSlot": "p2", "reason": "ko", "durationSec": 20,
	})
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("expected 403 when departed guest tries to finish, got %d", resp.StatusCode)
	}

	if _, err := env.svc.Finish(rv.Code, host.User.ID, FinishRequest{WinnerSlot: "p1", Reason: "ko", DurationSec: 20}); err != nil {
		t.Fatalf("host finish after guest left: %v", err)
	}
	var hostCr, hostAl, guestCr, guestAl int
	if err := env.sqlDB.QueryRowContext(ctx, `SELECT credits, alloy FROM wallets WHERE user_id = ?`, host.User.ID).Scan(&hostCr, &hostAl); err != nil {
		t.Fatal(err)
	}
	if err := env.sqlDB.QueryRowContext(ctx, `SELECT credits, alloy FROM wallets WHERE user_id = ?`, guest.User.ID).Scan(&guestCr, &guestAl); err != nil {
		t.Fatal(err)
	}
	if hostCr != 160 || hostAl != 10 {
		t.Fatalf("staying host must still receive win reward after guest left, got (%d/%d)", hostCr, hostAl)
	}
	if guestCr != 0 || guestAl != 0 {
		t.Fatalf("departed guest must not receive reward, got (%d/%d)", guestCr, guestAl)
	}

	// 2. 房主对战中退出：退回在场挑战者的 1 格燃料并保持账本不变量（房主不退）
	if _, err := env.svc.Join(ctx, rv.Code, guest.User.ID, "退赛测试挑战者", "valkyrie"); err != nil {
		t.Fatalf("guest rejoin: %v", err)
	}
	if _, err := env.svc.Start(ctx, rv.Code, host.User.ID); err != nil {
		t.Fatalf("start 2: %v", err)
	}
	// 此时双方燃料应均为 1（3 - 1 - 1）
	closed, err := env.svc.Leave(rv.Code, host.User.ID)
	if err != nil || !closed {
		t.Fatalf("expected host leave closed=true, got closed=%v err=%v", closed, err)
	}
	var hostFuel, guestFuel, hostLedgerSum, guestLedgerSum int
	if err := env.sqlDB.QueryRowContext(ctx, `SELECT battle_fuel FROM wallets WHERE user_id = ?`, host.User.ID).Scan(&hostFuel); err != nil {
		t.Fatal(err)
	}
	if err := env.sqlDB.QueryRowContext(ctx, `SELECT battle_fuel FROM wallets WHERE user_id = ?`, guest.User.ID).Scan(&guestFuel); err != nil {
		t.Fatal(err)
	}
	if hostFuel != 1 || guestFuel != 2 {
		t.Fatalf("expected hostFuel=1 (no refund) guestFuel=2 (refunded), got host=%d guest=%d", hostFuel, guestFuel)
	}
	if err := env.sqlDB.QueryRowContext(ctx, `SELECT COALESCE(SUM(delta), 0) FROM currency_ledger WHERE user_id = ? AND currency = 'battle_fuel'`, host.User.ID).Scan(&hostLedgerSum); err != nil {
		t.Fatal(err)
	}
	if err := env.sqlDB.QueryRowContext(ctx, `SELECT COALESCE(SUM(delta), 0) FROM currency_ledger WHERE user_id = ? AND currency = 'battle_fuel'`, guest.User.ID).Scan(&guestLedgerSum); err != nil {
		t.Fatal(err)
	}
	// register gave starterFuel=1, test manually bumped battle_fuel to 3 (+2 not in ledger), so net ledger delta for host is 1-2=-1, for guest is 1-2+1=0
	if hostLedgerSum != -1 || guestLedgerSum != 0 {
		t.Fatalf("unexpected fuel ledger sums: host=%d guest=%d", hostLedgerSum, guestLedgerSum)
	}

	// 3. refundRoomFuelTx 账本不变量测试：即使玩家在竞态窗口答题已达 maxFuel=6，退费仍不吞掉且 SUM(delta) == balance_after
	invUser := env.registerUser(t, "inv_user", "不变量测试")
	// 补 5 格燃料（写账本，使初始 SUM(delta) == wallets.battle_fuel == 6）
	if _, err := env.sqlDB.ExecContext(ctx, `UPDATE wallets SET battle_fuel = 6 WHERE user_id = ?`, invUser.User.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := env.sqlDB.ExecContext(ctx, `
		INSERT INTO currency_ledger (user_id, currency, delta, balance_after, reason, ref_id, created_at)
		VALUES (?, 'battle_fuel', 5, 6, 'test_charge', 'test:charge', ?)
	`, invUser.User.ID, env.now.UnixMilli()); err != nil {
		t.Fatal(err)
	}
	if err := env.svc.refundRoomFuelTx(ctx, invUser.User.ID, 0, "room:test:inv", env.now.UnixMilli()); err != nil {
		t.Fatalf("refundRoomFuelTx: %v", err)
	}
	var invFuel, invSum, invLastBal int
	if err := env.sqlDB.QueryRowContext(ctx, `SELECT battle_fuel FROM wallets WHERE user_id = ?`, invUser.User.ID).Scan(&invFuel); err != nil {
		t.Fatal(err)
	}
	if err := env.sqlDB.QueryRowContext(ctx, `SELECT COALESCE(SUM(delta), 0) FROM currency_ledger WHERE user_id = ? AND currency = 'battle_fuel'`, invUser.User.ID).Scan(&invSum); err != nil {
		t.Fatal(err)
	}
	if err := env.sqlDB.QueryRowContext(ctx, `SELECT balance_after FROM currency_ledger WHERE user_id = ? AND currency = 'battle_fuel' ORDER BY id DESC LIMIT 1`, invUser.User.ID).Scan(&invLastBal); err != nil {
		t.Fatal(err)
	}
	if invFuel != 7 || invSum != 7 || invLastBal != 7 {
		t.Fatalf("ledger invariant broken on uncapped refund: fuel=%d sum(delta)=%d lastBalanceAfter=%d", invFuel, invSum, invLastBal)
	}
}
