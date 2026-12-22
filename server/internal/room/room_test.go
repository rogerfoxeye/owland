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

	// 升级房主默认机甲，确认房间快照携带真实成长倍率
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

	// 列表只保留最新的房间（旧房间已自动关闭）
	resp = env.doJSON(t, http.MethodGet, "/api/rooms", guest.Token, nil)
	var listRes struct {
		Rooms []RoomSummary `json:"rooms"`
	}
	_ = json.NewDecoder(resp.Body).Decode(&listRes)
	_ = resp.Body.Close()
	if len(listRes.Rooms) != 1 || listRes.Rooms[0].Code != code {
		t.Fatalf("expected only active room %s, got %+v", code, listRes.Rooms)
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

	// 房主开战，校验 seed >= 1 且重置 cheer
	resp = env.doJSON(t, http.MethodPost, "/api/rooms/"+code+"/start", host.Token, nil)
	var startRes struct {
		Room RoomView `json:"room"`
	}
	_ = json.NewDecoder(resp.Body).Decode(&startRes)
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK || startRes.Room.Status != StatusFighting || startRes.Room.Seed == 0 {
		t.Fatalf("unexpected start result: %d %+v", resp.StatusCode, startRes.Room)
	}

	// 应援：首次成功 -> 1 秒内再次应援触发 429 并带 retryAfterMs
	resp = env.doJSON(t, http.MethodPost, "/api/rooms/"+code+"/cheer", third.Token, map[string]any{"side": "p1"})
	var cheer1 struct {
		Cheer RoomCheerEvent `json:"cheer"`
		Room  RoomView       `json:"room"`
	}
	_ = json.NewDecoder(resp.Body).Decode(&cheer1)
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK || cheer1.Cheer.CheerSeq != 1 || cheer1.Cheer.CheerP1 != 1 ||
		cheer1.Cheer.EnergyGain != 14 || cheer1.Cheer.HealPct != 0.03 {
		t.Fatalf("unexpected cheer1: %d %+v", resp.StatusCode, cheer1)
	}

	env.now = env.now.Add(1 * time.Second)
	resp = env.doJSON(t, http.MethodPost, "/api/rooms/"+code+"/cheer", third.Token, map[string]any{"side": "p1"})
	var cdPayload struct {
		Error        string `json:"error"`
		RetryAfterMs int64  `json:"retryAfterMs"`
	}
	_ = json.NewDecoder(resp.Body).Decode(&cdPayload)
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusTooManyRequests || cdPayload.RetryAfterMs != 2000 {
		t.Fatalf("expected 429 retryAfterMs=2000, got %d %+v", resp.StatusCode, cdPayload)
	}

	// 连续推进冷却直至达到 p1 上限 12 次，第 13 次必须返回 409
	for i := 2; i <= CheerCapPerSide; i++ {
		env.now = env.now.Add(3 * time.Second)
		resp = env.doJSON(t, http.MethodPost, "/api/rooms/"+code+"/cheer", third.Token, map[string]any{"side": "p1"})
		_ = resp.Body.Close()
		if resp.StatusCode != http.StatusOK {
			t.Fatalf("expected cheer #%d ok, got %d", i, resp.StatusCode)
		}
	}
	env.now = env.now.Add(3 * time.Second)
	resp = env.doJSON(t, http.MethodPost, "/api/rooms/"+code+"/cheer", third.Token, map[string]any{"side": "p1"})
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusConflict {
		t.Fatalf("expected 409 cheer_capped at 13th cheer, got %d", resp.StatusCode)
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
		fin1.Room.FinishResult.WinnerSlot != "p1" || fin1.Room.FinishResult.CheerP1 != 12 {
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

	// 校验零钱包/燃料消耗与零排位写入
	var creditsAfter, alloyAfter, fuelAfter int
	if err := env.sqlDB.QueryRowContext(context.Background(), `SELECT credits, alloy, battle_fuel FROM wallets WHERE user_id = ?`, host.User.ID).
		Scan(&creditsAfter, &alloyAfter, &fuelAfter); err != nil {
		t.Fatalf("query wallet after: %v", err)
	}
	if creditsAfter != creditsBefore || alloyAfter != alloyBefore || fuelAfter != fuelBefore {
		t.Fatalf("friendly room duel must not mutate wallet/fuel: before=(%d,%d,%d) after=(%d,%d,%d)",
			creditsBefore, alloyBefore, fuelBefore, creditsAfter, alloyAfter, fuelAfter)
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
	if cheerEvt.Side != "p2" || cheerEvt.CheerP2 != 1 || cheerEvt.CheerSeq != 1 || cheerEvt.EnergyGain != 14 {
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
	if _, err := env.svc.Start(rv.Code, host.User.ID); err != nil {
		t.Fatalf("start: %v", err)
	}

	// 并发订阅 + 应援 + 挑战者中途离开 + 结算，最后 CloseAll 验证零死锁/竞态
	ch, _, unsub, err := env.svc.Subscribe(rv.Code)
	if err != nil {
		t.Fatalf("subscribe: %v", err)
	}
	defer unsub()

	done := make(chan struct{})
	go func() {
		defer close(done)
		for i := 0; i < 6; i++ {
			_, _, _ = env.svc.Cheer(rv.Code, host.User.ID, "并发房主", "p1")
		}
	}()
	go func() {
		_, _ = env.svc.Leave(rv.Code, guest.User.ID)
	}()
	<-done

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
