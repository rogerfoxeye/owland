package quiz

import (
	"encoding/json"
	"net/http"
	"testing"
)

func TestVocabBattleDeckAndResultSync(t *testing.T) {
	env := setupQuizTest(t, "dino_vocab_tester")

	// 1. 拉取第 1 关对战词包
	rec := env.doReq(http.MethodGet, "/api/vocab/battle-deck?unit=1&count=40", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("GET battle-deck status = %d, body = %s", rec.Code, rec.Body.String())
	}
	var deck VocabBattleDeck
	if err := json.Unmarshal(rec.Body.Bytes(), &deck); err != nil {
		t.Fatalf("decode battle-deck: %v", err)
	}
	if deck.UnitOrder != 1 {
		t.Fatalf("expected unitOrder=1, got %d", deck.UnitOrder)
	}
	if len(deck.Words) < 40 {
		t.Fatalf("expected at least 40 words in deck, got %d", len(deck.Words))
	}
	if len(deck.Distractors) == 0 {
		t.Fatalf("expected non-empty distractors pool")
	}

	w1 := deck.Words[0]
	w2 := deck.Words[1]

	// 2. 双人同屏且 syncSrs=false 时不回写个人艾宾浩斯进度
	recNoSync := env.doReq(http.MethodPost, "/api/vocab/battle-result", VocabBattleResultRequest{
		UnitOrder: 1,
		Mode:      "duo",
		SyncSRS:   false,
		Outcomes: []VocabBattleWordOutcome{
			{WordID: w1.ID, Correct: true, ElapsedMs: 1200},
		},
	})
	if recNoSync.Code != http.StatusOK {
		t.Fatalf("POST battle-result (no sync) status = %d, body = %s", recNoSync.Code, recNoSync.Body.String())
	}
	var noSyncResp VocabBattleResultResponse
	if err := json.Unmarshal(recNoSync.Body.Bytes(), &noSyncResp); err != nil {
		t.Fatalf("decode no-sync resp: %v", err)
	}
	if noSyncResp.SyncedWords != 0 || noSyncResp.LearnedWords != 0 {
		t.Fatalf("expected 0 synced/learned when syncSrs=false, got synced=%d learned=%d", noSyncResp.SyncedWords, noSyncResp.LearnedWords)
	}

	// 3. 单人冒险同步：w1 连续答对两次应仅去重计 1 次升阶；w2 先错后对应按 wrong 保底进入待复习
	recSync := env.doReq(http.MethodPost, "/api/vocab/battle-result", VocabBattleResultRequest{
		UnitOrder: 1,
		Mode:      "solo",
		SyncSRS:   true,
		Outcomes: []VocabBattleWordOutcome{
			{WordID: w1.ID, Correct: true, ElapsedMs: 1500},
			{WordID: w1.ID, Correct: true, ElapsedMs: 1100},
			{WordID: w2.ID, Correct: false, ElapsedMs: 2100},
			{WordID: w2.ID, Correct: true, ElapsedMs: 1300},
			{WordID: "non_existent_word_id", Correct: true, ElapsedMs: 900},
		},
	})
	if recSync.Code != http.StatusOK {
		t.Fatalf("POST battle-result (sync) status = %d, body = %s", recSync.Code, recSync.Body.String())
	}
	var syncResp VocabBattleResultResponse
	if err := json.Unmarshal(recSync.Body.Bytes(), &syncResp); err != nil {
		t.Fatalf("decode sync resp: %v", err)
	}
	if syncResp.SyncedWords != 2 {
		t.Fatalf("expected 2 deduplicated valid words synced, got %d", syncResp.SyncedWords)
	}
	if syncResp.LearnedWords != 2 {
		t.Fatalf("expected learnedWords=2, got %d", syncResp.LearnedWords)
	}

	// 校验数据库状态：w1 mastery=1（未因同局重复答对直接跳到 2），w2 mastery=0（保留薄弱复习）
	var m1, m2 int
	if err := env.quizSvc.sqlDB.QueryRow(`SELECT mastery_level FROM vocab_word_state WHERE user_id = ? AND word_id = ?`, env.user.ID, w1.ID).Scan(&m1); err != nil {
		t.Fatalf("query w1 mastery: %v", err)
	}
	if err := env.quizSvc.sqlDB.QueryRow(`SELECT mastery_level FROM vocab_word_state WHERE user_id = ? AND word_id = ?`, env.user.ID, w2.ID).Scan(&m2); err != nil {
		t.Fatalf("query w2 mastery: %v", err)
	}
	if m1 != 1 {
		t.Fatalf("expected w1 mastery=1 after single battle, got %d", m1)
	}
	if m2 != 0 {
		t.Fatalf("expected w2 mastery=0 because it was missed once in battle, got %d", m2)
	}

	// 4. 再次拉取词包，薄弱词 w2 应排在最前面优先复习
	recNext := env.doReq(http.MethodGet, "/api/vocab/battle-deck?unit=1&count=20", nil)
	if recNext.Code != http.StatusOK {
		t.Fatalf("GET second battle-deck status = %d", recNext.Code)
	}
	var nextDeck VocabBattleDeck
	if err := json.Unmarshal(recNext.Body.Bytes(), &nextDeck); err != nil {
		t.Fatalf("decode second deck: %v", err)
	}
	if len(nextDeck.Words) == 0 {
		t.Fatalf("expected non-empty next deck")
	}
	if nextDeck.Words[0].ID != w2.ID {
		t.Fatalf("expected weak word %s prioritized first in next deck, got %+v", w2.ID, nextDeck.Words[0])
	}

	// 5. 非法 unit 参数返回 400
	recBad := env.doReq(http.MethodGet, "/api/vocab/battle-deck?unit=99", nil)
	if recBad.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for invalid unit=99, got %d", recBad.Code)
	}
}
