package quiz

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"
	"time"

	"owland/server/internal/auth"
)

func TestVocabRoomCreateJoinStartActionAndRematch(t *testing.T) {
	env := setupQuizTest(t, "dino_host")

	guestReg, err := env.authSvc.Register(env.ctx, auth.RegisterRequest{
		Username:    "dino_guest",
		DisplayName: "蓝方挑战者",
		Password:    "password123",
		Grade:       "g5",
		Region:      "shenzhen",
	}, "test-agent")
	if err != nil {
		t.Fatalf("register guest: %v", err)
	}

	doAs := func(token, method, path string, body any) *httptest.ResponseRecorder {
		var r *http.Request
		if body != nil {
			b, _ := json.Marshal(body)
			r = httptest.NewRequest(method, path, bytes.NewReader(b))
		} else {
			r = httptest.NewRequest(method, path, nil)
		}
		r.Header.Set("Authorization", "Bearer "+token)
		rec := httptest.NewRecorder()
		env.mux.ServeHTTP(rec, r)
		return rec
	}

	// 1. 房主建房
	rec := doAs(env.token, http.MethodPost, "/api/vocab/rooms", map[string]any{
		"unitOrder":  2,
		"promptMode": "en_to_zh",
	})
	if rec.Code != http.StatusCreated {
		t.Fatalf("create room status = %d, body = %s", rec.Code, rec.Body.String())
	}
	var createResp struct {
		Room VocabRoomView `json:"room"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &createResp); err != nil {
		t.Fatalf("decode create room: %v", err)
	}
	code := createResp.Room.Code
	if !isValidVocabRoomCode(code) {
		t.Fatalf("expected 4-digit room code, got %q", code)
	}

	// 2. 房间列表可见
	listRec := doAs(guestReg.Token, http.MethodGet, "/api/vocab/rooms", nil)
	if listRec.Code != http.StatusOK {
		t.Fatalf("list rooms status = %d", listRec.Code)
	}
	var listResp struct {
		Rooms []VocabRoomSummary `json:"rooms"`
	}
	if err := json.Unmarshal(listRec.Body.Bytes(), &listResp); err != nil {
		t.Fatalf("decode list rooms: %v", err)
	}
	if len(listResp.Rooms) != 1 || listResp.Rooms[0].Code != code {
		t.Fatalf("expected room %s in list, got %+v", code, listResp.Rooms)
	}

	// 3. 挑战者加入
	joinRec := doAs(guestReg.Token, http.MethodPost, "/api/vocab/rooms/"+code+"/join", nil)
	if joinRec.Code != http.StatusOK {
		t.Fatalf("join room status = %d, body = %s", joinRec.Code, joinRec.Body.String())
	}

	// 4. 房主开战
	startRec := doAs(env.token, http.MethodPost, "/api/vocab/rooms/"+code+"/start", nil)
	if startRec.Code != http.StatusOK {
		t.Fatalf("start room status = %d, body = %s", startRec.Code, startRec.Body.String())
	}

	// 4b. 对战中 Rematch 必须被拒绝（防止把对方拉回等待房）
	rematchWhilePlaying := doAs(guestReg.Token, http.MethodPost, "/api/vocab/rooms/"+code+"/rematch", nil)
	if rematchWhilePlaying.Code != http.StatusConflict {
		t.Fatalf("expected 409 for rematch while playing, got %d", rematchWhilePlaying.Code)
	}

	// 4c. 过期的 matchId 动作应被拒绝
	staleAct := doAs(env.token, http.MethodPost, "/api/vocab/rooms/"+code+"/action", map[string]any{
		"matchId": 999,
		"kind":    "answer",
		"correct": true,
	})
	if staleAct.Code != http.StatusConflict {
		t.Fatalf("expected 409 for stale matchId, got %d", staleAct.Code)
	}

	// 5. 双方分别答题召唤恐龙（同时验证防连点限频）
	actHost := doAs(env.token, http.MethodPost, "/api/vocab/rooms/"+code+"/action", map[string]any{
		"matchId": 1,
		"kind":    "answer",
		"correct": true,
	})
	if actHost.Code != http.StatusOK {
		t.Fatalf("host action status = %d, body = %s", actHost.Code, actHost.Body.String())
	}
	// 同一时间戳内立即连点会被防刷拦截，不增加召唤数
	actHostSpam := doAs(env.token, http.MethodPost, "/api/vocab/rooms/"+code+"/action", map[string]any{
		"matchId": 1,
		"kind":    "answer",
		"correct": true,
	})
	if actHostSpam.Code != http.StatusOK {
		t.Fatalf("host spam action status = %d", actHostSpam.Code)
	}
	actGuest := doAs(guestReg.Token, http.MethodPost, "/api/vocab/rooms/"+code+"/action", map[string]any{
		"matchId": 1,
		"kind":    "answer",
		"correct": true,
	})
	if actGuest.Code != http.StatusOK {
		t.Fatalf("guest action status = %d, body = %s", actGuest.Code, actGuest.Body.String())
	}
	var actResp struct {
		Battle VocabRoomTickSnap `json:"battle"`
	}
	if err := json.Unmarshal(actGuest.Body.Bytes(), &actResp); err != nil {
		t.Fatalf("decode action resp: %v", err)
	}
	if actResp.Battle.Left.Summoned != 1 || actResp.Battle.Right.Summoned != 1 {
		t.Fatalf("expected anti-spam 1 left & 1 right summoned, got left=%d right=%d", actResp.Battle.Left.Summoned, actResp.Battle.Right.Summoned)
	}
	if actResp.Battle.Seq <= 0 {
		t.Fatalf("expected positive monotonic snapshot seq, got %d", actResp.Battle.Seq)
	}

	// 6. 挑战者退出中局 -> 房主获胜，房间切 finished，可 rematch 回到 waiting
	leaveRec := doAs(guestReg.Token, http.MethodPost, "/api/vocab/rooms/"+code+"/leave", nil)
	if leaveRec.Code != http.StatusOK {
		t.Fatalf("guest leave status = %d, body = %s", leaveRec.Code, leaveRec.Body.String())
	}
	rematchRec := doAs(env.token, http.MethodPost, "/api/vocab/rooms/"+code+"/rematch", nil)
	if rematchRec.Code != http.StatusOK {
		t.Fatalf("rematch status = %d, body = %s", rematchRec.Code, rematchRec.Body.String())
	}

	// 7. 房主离开关闭房间
	hostLeave := doAs(env.token, http.MethodPost, "/api/vocab/rooms/"+code+"/leave", nil)
	if hostLeave.Code != http.StatusOK {
		t.Fatalf("host leave status = %d", hostLeave.Code)
	}
}

func TestVocabRoomHubConcurrencyGuestSSECloseAndUnitCap(t *testing.T) {
	hub := NewVocabRoomHub(nil)
	now := time.Date(2026, 12, 29, 12, 0, 0, 0, time.UTC)
	var nowMu sync.Mutex
	hub.Now = func() time.Time {
		nowMu.Lock()
		defer nowMu.Unlock()
		return now
	}
	hub.TickInterval = 5 * time.Millisecond

	rm, err := hub.Create(101, "红方", 1, "mixed")
	if err != nil {
		t.Fatalf("Create: %v", err)
	}
	if _, err := hub.Join(rm.Code, 202, "蓝方"); err != nil {
		t.Fatalf("Join: %v", err)
	}

	hostCh, _, hostUnsub, err := hub.Subscribe(rm.Code, 101)
	if err != nil {
		t.Fatalf("host Subscribe: %v", err)
	}
	guestCh, _, guestUnsub, err := hub.Subscribe(rm.Code, 202)
	if err != nil {
		t.Fatalf("guest Subscribe: %v", err)
	}
	defer hostUnsub()
	defer guestUnsub()

	if _, err := hub.Start(rm.Code, 101); err != nil {
		t.Fatalf("Start: %v", err)
	}

	// 持续按合法间隔召唤超过 40 次，确认每侧场上单位数被安全上限截断
	for i := 0; i < 40; i++ {
		nowMu.Lock()
		now = now.Add(200 * time.Millisecond)
		nowMu.Unlock()
		snap, err := hub.SubmitAction(rm.Code, 101, VocabRoomActionRequest{
			MatchID: 1,
			Kind:    "answer",
			Correct: true,
		})
		if err != nil {
			t.Fatalf("SubmitAction %d: %v", i, err)
		}
		leftUnits := 0
		for _, u := range snap.Units {
			if u.Side == "left" {
				leftUnits++
			}
		}
		if leftUnits > vocabRoomMaxUnitsPerSide {
			t.Fatalf("left active units exceeded cap %d: got %d", vocabRoomMaxUnitsPerSide, leftUnits)
		}
	}

	// 挑战者离开后，其 SSE 通道应被立即关闭，防止继续偷听房间事件
	if _, err := hub.Leave(rm.Code, 202); err != nil {
		t.Fatalf("guest Leave: %v", err)
	}
	// 清空残留缓冲并确认通道最终关闭
	closed := false
	timeout := time.After(500 * time.Millisecond)
	for !closed {
		select {
		case _, ok := <-guestCh:
			if !ok {
				closed = true
			}
		case <-timeout:
			t.Fatalf("expected departing guest SSE channel to be closed")
		}
	}

	// 房主应能收到 room_finish（即使通道被 tick 填满也不丢失关键生命周期事件）
	gotFinish := false
	timeout2 := time.After(500 * time.Millisecond)
	for !gotFinish {
		select {
		case evt, ok := <-hostCh:
			if !ok {
				t.Fatalf("host channel unexpectedly closed before room_finish")
			}
			if evt.Event == "room_finish" {
				gotFinish = true
			}
		case <-timeout2:
			t.Fatalf("expected host to receive room_finish after guest left")
		}
	}

	// 并发 unsub + CloseAll 不应 panic 或数据竞争
	var wg sync.WaitGroup
	wg.Add(2)
	go func() {
		defer wg.Done()
		hostUnsub()
	}()
	go func() {
		defer wg.Done()
		hub.CloseAll("test_done")
	}()
	wg.Wait()
}

func TestVocabRoomBattleNaturalFinish(t *testing.T) {
	b := newVocabRoomBattle(1, nil)
	b.right.NestHP = 15
	b.spawnUnit("left", vocabDinoSpecs[3], 1.0, 0)
	b.units[0].x = vocabRoomRightNestX - 30
	b.units[0].atkTimer = 0

	_, winner, reason := b.step(0.05)
	if winner != "left" || reason != "nest_destroyed" {
		t.Fatalf("expected left win by nest_destroyed, got winner=%q reason=%q", winner, reason)
	}

	// 验证超时判定
	b2 := newVocabRoomBattle(2, nil)
	b2.timeLeftSec = 0.02
	b2.left.NestHP = 900
	b2.right.NestHP = 700
	_, winner2, reason2 := b2.step(0.05)
	if winner2 != "left" || reason2 != "timeout" {
		t.Fatalf("expected left win by timeout, got winner=%q reason=%q", winner2, reason2)
	}
}
