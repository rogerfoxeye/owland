package leaderboard

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"
	"time"

	"owland/server/internal/auth"
	"owland/server/internal/catalog"
	"owland/server/internal/db"
)

func TestLeaderboardsWinsLossesMyRankAndHistoricalSeason(t *testing.T) {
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

	now := time.Date(2026, 12, 20, 12, 0, 0, 0, time.UTC)
	authSvc := auth.NewService(sqlDB, cat, 24*time.Hour, 4)
	authSvc.Now = func() time.Time { return now }

	lbSvc := NewService(sqlDB, cat)
	lbSvc.Now = func() time.Time { return now }

	// Create 4 players
	users := make([]int64, 4)
	for i, name := range []string{"ace_one", "ace_two", "iron_three", "brave_four"} {
		reg, err := authSvc.Register(ctx, auth.RegisterRequest{
			Username:    name,
			Password:    "secret123",
			DisplayName: "机师_" + name,
			Grade:       "g5",
		}, "test")
		if err != nil {
			t.Fatalf("register %s: %v", name, err)
		}
		users[i] = reg.User.ID
	}

	curSeason, err := lbSvc.CurrentSeason(ctx)
	if err != nil {
		t.Fatalf("CurrentSeason: %v", err)
	}

	// Assign distinct stats:
	// user0: 10W / 2L (wins #1, losses #3)
	// user1: 10W / 5L (wins #2 because more losses than user0, losses #2)
	// user2:  4W / 1L (wins #3, losses #4)
	// user3:  2W / 9L (wins #4, losses #1!)
	records := []struct {
		uid        int64
		wins       int
		losses     int
		parries    int
		bestStreak int
		mecha      string
	}{
		{users[0], 10, 2, 15, 6, "valkyrie"},
		{users[1], 10, 5, 8, 4, "ronin"},
		{users[2], 4, 1, 20, 8, "titan"},
		{users[3], 2, 9, 3, 2, "phantom"},
	}
	for _, r := range records {
		_, err := sqlDB.ExecContext(ctx, `
			UPDATE season_stats
			SET wins = ?, losses = ?, matches_played = ?, total_parries = ?, win_streak = 2, best_win_streak = ?
			WHERE season_id = ? AND user_id = ?
		`, r.wins, r.losses, r.wins+r.losses, r.parries, r.bestStreak, curSeason.ID, r.uid)
		if err != nil {
			t.Fatalf("update season_stats: %v", err)
		}
		_, _ = sqlDB.ExecContext(ctx, `UPDATE users SET active_mecha_id = ? WHERE id = ?`, r.mecha, r.uid)
	}

	// 1. Query wins leaderboard with limit=2 while viewer is user3 (rank #4, outside top 2!)
	winsRes, err := lbSvc.QueryLeaderboard(ctx, LeaderboardQuery{
		Type:     "wins",
		SeasonID: "current",
		Limit:    2,
		Offset:   0,
		ViewerID: users[3],
	})
	if err != nil {
		t.Fatalf("QueryLeaderboard wins: %v", err)
	}
	if len(winsRes.Entries) != 2 || winsRes.Total != 4 {
		t.Fatalf("expected 2 entries of 4 total, got %d/%d", len(winsRes.Entries), winsRes.Total)
	}
	if winsRes.Entries[0].UserID != users[0] || winsRes.Entries[1].UserID != users[1] {
		t.Fatalf("unexpected wins order: %+v", winsRes.Entries)
	}
	if winsRes.Entries[0].EffectiveGrade != "g5" || winsRes.Entries[0].ActiveMechaID != "valkyrie" {
		t.Fatalf("expected grade=g5 & activeMecha=valkyrie, got %+v", winsRes.Entries[0])
	}
	if winsRes.MyRank == nil || *winsRes.MyRank != 4 || winsRes.MyEntry == nil || winsRes.MyEntry.UserID != users[3] {
		t.Fatalf("expected user3 myRank=4 outside page, got %v %+v", winsRes.MyRank, winsRes.MyEntry)
	}
	for _, b := range winsRes.AvailableBoards {
		if b.Type == "losses" {
			t.Fatalf("disabled losses board must NOT appear in AvailableBoards: %+v", winsRes.AvailableBoards)
		}
	}

	// 2. Query best_streak leaderboard (replaces disabled losses board): user2 (8) > user0 (6) > user1 (4) > user3 (2)
	streakRes, err := lbSvc.QueryLeaderboard(ctx, LeaderboardQuery{
		Type:     "best_streak",
		SeasonID: curSeason.ID,
		Limit:    2,
		ViewerID: users[3],
	})
	if err != nil {
		t.Fatalf("QueryLeaderboard best_streak: %v", err)
	}
	if len(streakRes.Entries) != 2 || streakRes.Entries[0].UserID != users[2] || streakRes.Entries[1].UserID != users[0] {
		t.Fatalf("unexpected best_streak top-2 order: %+v", streakRes.Entries)
	}
	if streakRes.MyRank == nil || *streakRes.MyRank != 4 || streakRes.MyEntry == nil || streakRes.MyEntry.UserID != users[3] {
		t.Fatalf("expected user3 best_streak myRank=4 outside page, got %v %+v", streakRes.MyRank, streakRes.MyEntry)
	}

	// 2b. Verify best_streak tie-break: best_win_streak DESC, wins DESC, user_id ASC
	tieUsers := make([]int64, 3)
	for i, name := range []string{"streak_tie_a", "streak_tie_b", "streak_tie_c"} {
		reg, err := authSvc.Register(ctx, auth.RegisterRequest{
			Username:    name,
			Password:    "secret123",
			DisplayName: name,
			Grade:       "g5",
		}, "test")
		if err != nil {
			t.Fatalf("register %s: %v", name, err)
		}
		tieUsers[i] = reg.User.ID
	}
	// All three have best_win_streak=5:
	// tieUsers[1] has wins=7 -> beats tieUsers[0] & tieUsers[2] (wins=5)
	// tieUsers[0] (smaller user_id) beats tieUsers[2] (same wins=5)
	tieSpecs := []struct {
		uid  int64
		wins int
	}{
		{tieUsers[0], 5},
		{tieUsers[1], 7},
		{tieUsers[2], 5},
	}
	for _, ts := range tieSpecs {
		if _, err := sqlDB.ExecContext(ctx, `
			UPDATE season_stats
			SET wins = ?, losses = 1, matches_played = ?, best_win_streak = 5
			WHERE season_id = ? AND user_id = ?
		`, ts.wins, ts.wins+1, curSeason.ID, ts.uid); err != nil {
			t.Fatalf("update tie season_stats: %v", err)
		}
	}
	tieRes, err := lbSvc.QueryLeaderboard(ctx, LeaderboardQuery{
		Type:     "best_streak",
		SeasonID: curSeason.ID,
		Limit:    2,
		ViewerID: tieUsers[2],
	})
	if err != nil {
		t.Fatalf("QueryLeaderboard best_streak tie-break: %v", err)
	}
	// Overall order: user2 (8), user0 (6), tieUsers[1] (5, 7W), tieUsers[0] (5, 5W, smaller id), tieUsers[2] (5, 5W, larger id), user1 (4), user3 (2)
	if len(tieRes.Entries) != 2 || tieRes.MyRank == nil || *tieRes.MyRank != 5 {
		t.Fatalf("expected tieUsers[2] myRank=5 outside top-2, got rank=%v", tieRes.MyRank)
	}
	tieAll, err := lbSvc.QueryLeaderboard(ctx, LeaderboardQuery{Type: "best_streak", SeasonID: curSeason.ID, Limit: 20})
	if err != nil {
		t.Fatalf("QueryLeaderboard best_streak all: %v", err)
	}
	wantStreakOrder := []int64{users[2], users[0], tieUsers[1], tieUsers[0], tieUsers[2], users[1], users[3]}
	if len(tieAll.Entries) != len(wantStreakOrder) {
		t.Fatalf("expected %d entries, got %d", len(wantStreakOrder), len(tieAll.Entries))
	}
	for i, wantUID := range wantStreakOrder {
		if tieAll.Entries[i].UserID != wantUID || tieAll.Entries[i].Rank != i+1 {
			t.Fatalf("best_streak rank[%d]: got user=%d rank=%d, want user=%d", i, tieAll.Entries[i].UserID, tieAll.Entries[i].Rank, wantUID)
		}
	}

	// 3. Disabled reserved boards (incl. losses) return ErrDisabledBoardType; unknown returns ErrUnknownBoardType
	if _, err := lbSvc.QueryLeaderboard(ctx, LeaderboardQuery{Type: "losses"}); !errors.Is(err, ErrDisabledBoardType) {
		t.Fatalf("expected ErrDisabledBoardType for losses, got %v", err)
	}
	if _, err := lbSvc.QueryLeaderboard(ctx, LeaderboardQuery{Type: "net_wins"}); !errors.Is(err, ErrDisabledBoardType) {
		t.Fatalf("expected ErrDisabledBoardType for net_wins, got %v", err)
	}
	if _, err := lbSvc.QueryLeaderboard(ctx, LeaderboardQuery{Type: "bogus"}); !errors.Is(err, ErrUnknownBoardType) {
		t.Fatalf("expected ErrUnknownBoardType for bogus, got %v", err)
	}

	// 3b. HTTP test: GET /api/leaderboards?type=losses returns 400 invalid_board_type
	handler := NewHandler(lbSvc, nil)
	mux := http.NewServeMux()
	handler.RegisterRoutes(mux)
	recLosses := httptest.NewRecorder()
	mux.ServeHTTP(recLosses, httptest.NewRequest(http.MethodGet, "/api/leaderboards?type=losses", nil))
	if recLosses.Code != http.StatusBadRequest {
		t.Fatalf("expected HTTP 400 for losses board, got %d: %s", recLosses.Code, recLosses.Body.String())
	}
	var lossesErr map[string]any
	if err := json.Unmarshal(recLosses.Body.Bytes(), &lossesErr); err != nil {
		t.Fatalf("decode losses error body: %v", err)
	}
	if lossesErr["error"] != "invalid_board_type" {
		t.Fatalf("expected error=invalid_board_type, got %+v", lossesErr)
	}

	// 4. Historical season switching
	_, err = sqlDB.ExecContext(ctx, `
		INSERT INTO seasons (id, name, starts_at, ends_at, duration_days, status, created_at)
		VALUES ('S202611', '2026年11月 历史赛季', ?, ?, 30, 'archived', ?)
	`, now.AddDate(0, -1, 0).UnixMilli(), now.Add(-24*time.Hour).UnixMilli(), now.AddDate(0, -1, 0).UnixMilli())
	if err != nil {
		t.Fatalf("insert historical season: %v", err)
	}
	seasons, err := lbSvc.ListSeasons(ctx)
	if err != nil || len(seasons) != 2 {
		t.Fatalf("expected 2 seasons, got %d (err=%v)", len(seasons), err)
	}
	histRes, err := lbSvc.QueryLeaderboard(ctx, LeaderboardQuery{Type: "wins", SeasonID: "S202611"})
	if err != nil || histRes.Season.ID != "S202611" || histRes.Total != 0 {
		t.Fatalf("unexpected historical season query: %+v err=%v", histRes, err)
	}
}

func TestVocabAndGrammarMasteryLeaderboards(t *testing.T) {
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

	now := time.Date(2026, 12, 21, 10, 0, 0, 0, time.UTC)
	nowMs := now.UnixMilli()
	authSvc := auth.NewService(sqlDB, cat, 24*time.Hour, 4)
	authSvc.Now = func() time.Time { return now }

	lbSvc := NewService(sqlDB, cat)
	lbSvc.Now = func() time.Time { return now }

	// Create 5 players in deterministic user_id order: u0 < u1 < u2 < u3 < u4
	users := make([]int64, 5)
	for i, name := range []string{"v_u0", "v_u1", "v_u2", "v_u3", "v_u4"} {
		reg, err := authSvc.Register(ctx, auth.RegisterRequest{
			Username:    name,
			Password:    "secret123",
			DisplayName: "学员_" + name,
			Grade:       "g5",
		}, "test")
		if err != nil {
			t.Fatalf("register %s: %v", name, err)
		}
		users[i] = reg.User.ID
	}

	// Pick real enabled english_grammar question IDs and a non-grammar question ID from catalog.
	snap := cat.Snapshot()
	var grammarIDs []string
	var nonGrammarID string
	for _, q := range snap.QuizBank.Questions {
		if !q.Enabled {
			continue
		}
		if q.Subject == "english_grammar" && len(grammarIDs) < 4 {
			grammarIDs = append(grammarIDs, q.ID)
		} else if q.Subject != "english_grammar" && nonGrammarID == "" {
			nonGrammarID = q.ID
		}
	}
	if len(grammarIDs) < 3 || nonGrammarID == "" {
		t.Fatalf("catalog missing expected grammar (%d) or non-grammar (%q) questions", len(grammarIDs), nonGrammarID)
	}
	if snap.Vocab == nil || len(snap.Vocab.Words) < 3 {
		t.Fatalf("catalog missing expected vocab words")
	}
	w1, w2, w3 := snap.Vocab.Words[0].ID, snap.Vocab.Words[1].ID, snap.Vocab.Words[2].ID
	expectedVocabTotal := len(snap.Vocab.Words)
	expectedGrammarTotal := len(enabledGrammarQuestionIDs(snap))
	intVal := func(p *int) int {
		t.Helper()
		if p == nil {
			t.Fatalf("expected non-nil study leaderboard metric pointer")
		}
		return *p
	}

	insertVocab := func(uid int64, wordID string, seen, correct, mastery int, nextReviewAt int64) {
		t.Helper()
		_, err := sqlDB.ExecContext(ctx, `
			INSERT INTO vocab_word_state (user_id, word_id, times_seen, times_correct, last_seen_at, mastery_level, next_review_at, sr_interval_days)
			VALUES (?, ?, ?, ?, ?, ?, ?, 3)
		`, uid, wordID, seen, correct, nowMs, mastery, nextReviewAt)
		if err != nil {
			t.Fatalf("insert vocab_word_state: %v", err)
		}
	}

	// Vocab ranking expectation (mastered DESC, learned DESC, total_correct DESC, u.id ASC):
	// u2: mastered=2, learned=2, correct=4  -> #1 (mastery_level=2 and 3; due=1 because only one has mastery>0 && nextReviewAt>0 && <=nowMs)
	// u1: mastered=1, learned=3, correct=3  -> #2 (beats u0 by learned=3 > learned=2; level=1 rows NOT mastered!)
	// u0: mastered=1, learned=2, correct=10 -> #3 (beats u3 by total_correct=10 > 2)
	// u3: mastered=1, learned=2, correct=2  -> #4 (outside limit=2!)
	// u4: mastered=0, learned=0, correct=0  -> #5 (never studied, still appears!)
	insertVocab(users[2], w1, 2, 2, 2, nowMs-1000)                      // mastered, due NOW
	insertVocab(users[2], w2, 2, 2, 3, nowMs+60_000)                    // mastered, NOT due yet (due after +60s)
	insertVocab(users[2], w3, 0, 0, 0, nowMs-5000)                      // mastery=0 must NOT count as due or learned
	insertVocab(users[2], "orphan_deleted_word", 5, 5, 4, nowMs-1000)   // orphan word MUST be excluded

	insertVocab(users[1], w1, 1, 1, 2, 0)                  // mastered, next_review_at=0 NOT due
	insertVocab(users[1], w2, 1, 1, 1, nowMs-1000)         // level 1: learned + due, NOT mastered!
	insertVocab(users[1], w3, 1, 1, 1, nowMs+120_000)      // level 1: learned, NOT mastered, NOT due

	insertVocab(users[0], w1, 6, 6, 2, nowMs-1000)         // mastered, due
	insertVocab(users[0], w2, 4, 4, 1, nowMs+120_000)      // level 1: learned, NOT mastered

	insertVocab(users[3], w1, 1, 1, 2, nowMs-1000)         // mastered, due
	insertVocab(users[3], w2, 1, 1, 1, nowMs+120_000)      // level 1: learned, NOT mastered

	// Query vocab_mastery with limit=2, viewer=u3 (expected rank #4 outside limit)
	vocabRes, err := lbSvc.QueryLeaderboard(ctx, LeaderboardQuery{
		Type:     "vocab_mastery",
		Limit:    2,
		Offset:   0,
		ViewerID: users[3],
	})
	if err != nil {
		t.Fatalf("QueryLeaderboard vocab_mastery: %v", err)
	}
	wantBoards := map[string]bool{"wins": false, "best_streak": false, "vocab_mastery": false, "grammar_mastery": false}
	for _, b := range vocabRes.AvailableBoards {
		if b.Type == "losses" {
			t.Fatalf("disabled losses board must NOT appear in AvailableBoards: %+v", vocabRes.AvailableBoards)
		}
		if _, ok := wantBoards[b.Type]; ok {
			wantBoards[b.Type] = true
		}
	}
	for k, seen := range wantBoards {
		if !seen {
			t.Fatalf("expected board %q in AvailableBoards, got %+v", k, vocabRes.AvailableBoards)
		}
	}
	if vocabRes.Total != 5 || len(vocabRes.Entries) != 2 {
		t.Fatalf("expected 2 entries of 5 total, got %d/%d", len(vocabRes.Entries), vocabRes.Total)
	}
	if vocabRes.Entries[0].UserID != users[2] || vocabRes.Entries[1].UserID != users[1] {
		t.Fatalf("unexpected vocab order: %+v", vocabRes.Entries)
	}
	if intVal(vocabRes.Entries[0].VocabMastered) != 2 || intVal(vocabRes.Entries[0].VocabLearned) != 2 || intVal(vocabRes.Entries[0].VocabDue) != 1 || intVal(vocabRes.Entries[0].VocabTotal) != expectedVocabTotal {
		t.Fatalf("unexpected u2 vocab entry: %+v (want total=%d)", vocabRes.Entries[0], expectedVocabTotal)
	}
	if intVal(vocabRes.Entries[1].VocabMastered) != 1 || intVal(vocabRes.Entries[1].VocabLearned) != 3 || intVal(vocabRes.Entries[1].VocabDue) != 1 {
		t.Fatalf("unexpected u1 vocab entry: %+v", vocabRes.Entries[1])
	}
	if vocabRes.MyRank == nil || *vocabRes.MyRank != 4 || vocabRes.MyEntry == nil || vocabRes.MyEntry.UserID != users[3] {
		t.Fatalf("expected u3 myRank=4 outside page, got %v %+v", vocabRes.MyRank, vocabRes.MyEntry)
	}

	// Advancing s.Now past +60s increases u2's VocabDue from 1 to 2.
	lbSvc.Now = func() time.Time { return now.Add(90 * time.Second) }
	vocabLater, err := lbSvc.QueryLeaderboard(ctx, LeaderboardQuery{Type: "vocab_mastery", Limit: 1})
	if err != nil {
		t.Fatalf("QueryLeaderboard vocab_mastery later: %v", err)
	}
	if intVal(vocabLater.Entries[0].VocabDue) != 2 {
		t.Fatalf("expected u2 vocabDue=2 after advancing clock, got %d", intVal(vocabLater.Entries[0].VocabDue))
	}
	lbSvc.Now = func() time.Time { return now }

	// Historical season still returns all users' all-time vocab progress (not filtered by season_id).
	_, err = sqlDB.ExecContext(ctx, `
		INSERT INTO seasons (id, name, starts_at, ends_at, duration_days, status, created_at)
		VALUES ('S202610', '2026年10月 历史赛季', ?, ?, 30, 'archived', ?)
	`, now.AddDate(0, -2, 0).UnixMilli(), now.AddDate(0, -1, 0).UnixMilli(), now.AddDate(0, -2, 0).UnixMilli())
	if err != nil {
		t.Fatalf("insert historical season: %v", err)
	}
	vocabHist, err := lbSvc.QueryLeaderboard(ctx, LeaderboardQuery{Type: "vocab_mastery", SeasonID: "S202610", Limit: 10, ViewerID: users[4]})
	if err != nil {
		t.Fatalf("QueryLeaderboard vocab_mastery historical: %v", err)
	}
	if vocabHist.Season.ID != "S202610" || vocabHist.Total != 5 || vocabHist.MyRank == nil || *vocabHist.MyRank != 5 {
		t.Fatalf("expected all-time 5 users and u4 rank=5 on historical season, got total=%d rank=%v season=%s", vocabHist.Total, vocabHist.MyRank, vocabHist.Season.ID)
	}

	// Backward compatibility: wins leaderboard JSON omits vocab/grammar fields.
	winsRes, err := lbSvc.QueryLeaderboard(ctx, LeaderboardQuery{Type: "wins", Limit: 1})
	if err != nil {
		t.Fatalf("QueryLeaderboard wins: %v", err)
	}
	rawJSON, err := json.Marshal(winsRes.Entries[0])
	if err != nil {
		t.Fatalf("marshal wins entry: %v", err)
	}
	var obj map[string]any
	if err := json.Unmarshal(rawJSON, &obj); err != nil {
		t.Fatalf("unmarshal wins entry: %v", err)
	}
	for _, field := range []string{"vocabMastered", "vocabLearned", "vocabDue", "vocabTotal", "grammarMastered", "grammarSeen", "grammarCorrect", "grammarTotal"} {
		if _, exists := obj[field]; exists {
			t.Fatalf("expected %q omitted on wins entry, got %s", field, string(rawJSON))
		}
	}

	// Grammar ranking expectation (mastered DESC, seen DESC, total_correct DESC, u.id ASC):
	insertGrammar := func(uid int64, qid string, seen, correct, mastery int) {
		t.Helper()
		_, err := sqlDB.ExecContext(ctx, `
			INSERT INTO quiz_questions_state (user_id, question_id, times_seen, times_correct, first_try_correct, last_seen_at, last_wrong_at, mastery_level)
			VALUES (?, ?, ?, ?, 0, ?, 0, ?)
		`, uid, qid, seen, correct, nowMs, mastery)
		if err != nil {
			t.Fatalf("insert quiz_questions_state: %v", err)
		}
	}
	// u0: mastered=1, seen=2, correct=3 (ties with u1 on mastered/seen/correct -> beats u1 by smaller user_id!)
	// u1: mastered=1, seen=2, correct=3
	// u2: mastered=1, seen=1, correct=8 (fewer seen than u0/u1, more than u3)
	// u3: mastered=2, seen=2, correct=2 -> #1!
	// u4: mastered=0, seen=0, correct=0 -> #5 (non-grammar question with mastery=3 MUST be ignored!)
	insertGrammar(users[3], grammarIDs[0], 1, 1, 2)
	insertGrammar(users[3], grammarIDs[1], 1, 1, 3)

	insertGrammar(users[0], grammarIDs[0], 2, 2, 2)
	insertGrammar(users[0], grammarIDs[1], 1, 1, 1) // level 1: seen, NOT mastered

	insertGrammar(users[1], grammarIDs[0], 2, 2, 2)
	insertGrammar(users[1], grammarIDs[1], 1, 1, 1) // level 1: seen, NOT mastered

	insertGrammar(users[2], grammarIDs[0], 8, 8, 2)

	insertGrammar(users[4], nonGrammarID, 5, 5, 3) // non-grammar MUST be excluded

	gramRes, err := lbSvc.QueryLeaderboard(ctx, LeaderboardQuery{
		Type:     "grammar_mastery",
		Limit:    2,
		Offset:   0,
		ViewerID: users[1],
	})
	if err != nil {
		t.Fatalf("QueryLeaderboard grammar_mastery: %v", err)
	}
	if gramRes.Total != 5 || len(gramRes.Entries) != 2 {
		t.Fatalf("expected 2 entries of 5 total, got %d/%d", len(gramRes.Entries), gramRes.Total)
	}
	if gramRes.Entries[0].UserID != users[3] || gramRes.Entries[1].UserID != users[0] {
		t.Fatalf("unexpected grammar top-2 order: %+v", gramRes.Entries)
	}
	if intVal(gramRes.Entries[0].GrammarMastered) != 2 || intVal(gramRes.Entries[0].GrammarSeen) != 2 || intVal(gramRes.Entries[0].GrammarCorrect) != 2 || intVal(gramRes.Entries[0].GrammarTotal) != expectedGrammarTotal {
		t.Fatalf("unexpected u3 grammar entry: %+v (want total=%d)", gramRes.Entries[0], expectedGrammarTotal)
	}
	if gramRes.MyRank == nil || *gramRes.MyRank != 3 || gramRes.MyEntry == nil || gramRes.MyEntry.UserID != users[1] {
		t.Fatalf("expected u1 myRank=3 (tie-broken after u0), got %v %+v", gramRes.MyRank, gramRes.MyEntry)
	}

	gramAll, err := lbSvc.QueryLeaderboard(ctx, LeaderboardQuery{
		Type:     "grammar_mastery",
		Limit:    10,
		ViewerID: users[4],
	})
	if err != nil {
		t.Fatalf("QueryLeaderboard grammar_mastery all: %v", err)
	}
	wantOrder := []int64{users[3], users[0], users[1], users[2], users[4]}
	for i, uid := range wantOrder {
		if gramAll.Entries[i].UserID != uid || gramAll.Entries[i].Rank != i+1 {
			t.Fatalf("grammar rank[%d] got user=%d rank=%d, want user=%d", i, gramAll.Entries[i].UserID, gramAll.Entries[i].Rank, uid)
		}
	}
	if intVal(gramAll.Entries[4].GrammarMastered) != 0 || intVal(gramAll.Entries[4].GrammarSeen) != 0 || intVal(gramAll.Entries[4].GrammarCorrect) != 0 {
		t.Fatalf("expected non-grammar row excluded for u4, got %+v", gramAll.Entries[4])
	}

	// Empty grammar catalog edge case (no invalid SQL IN () and all users returned with zeros ordered by u.id ASC).
	emptySnap := &catalog.Snapshot{QuizBank: &catalog.QuizBankFile{}}
	curSeason, err := lbSvc.CurrentSeason(ctx)
	if err != nil {
		t.Fatalf("CurrentSeason: %v", err)
	}
	emptyRes, err := lbSvc.queryStudyMasteryLeaderboard(
		ctx,
		lbSvc.boards["grammar_mastery"],
		availableBoards(lbSvc.boards),
		curSeason,
		emptySnap,
		nowMs,
		"valkyrie",
		10,
		0,
		users[2],
	)
	if err != nil {
		t.Fatalf("empty grammar catalog query failed: %v", err)
	}
	if emptyRes.Total != 5 || len(emptyRes.Entries) != 5 {
		t.Fatalf("expected 5 zero entries, got %d/%d", len(emptyRes.Entries), emptyRes.Total)
	}
	if emptyRes.Entries[0].UserID != users[0] || intVal(emptyRes.Entries[0].GrammarTotal) != 0 || emptyRes.MyRank == nil || *emptyRes.MyRank != 3 {
		t.Fatalf("unexpected empty grammar result: first=%+v myRank=%v", emptyRes.Entries[0], emptyRes.MyRank)
	}
}
