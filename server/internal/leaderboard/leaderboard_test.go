package leaderboard

import (
	"context"
	"errors"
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
		uid     int64
		wins    int
		losses  int
		parries int
		mecha   string
	}{
		{users[0], 10, 2, 15, "valkyrie"},
		{users[1], 10, 5, 8, "ronin"},
		{users[2], 4, 1, 20, "titan"},
		{users[3], 2, 9, 3, "phantom"},
	}
	for _, r := range records {
		_, err := sqlDB.ExecContext(ctx, `
			UPDATE season_stats
			SET wins = ?, losses = ?, matches_played = ?, total_parries = ?, win_streak = 2, best_win_streak = 5
			WHERE season_id = ? AND user_id = ?
		`, r.wins, r.losses, r.wins+r.losses, r.parries, curSeason.ID, r.uid)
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

	// 2. Query losses leaderboard: user3 (9L) should be #1, user1 (5L) #2, user0 (2L) #3, user2 (1L) #4
	lossRes, err := lbSvc.QueryLeaderboard(ctx, LeaderboardQuery{
		Type:     "losses",
		SeasonID: curSeason.ID,
		Limit:    50,
		ViewerID: users[2],
	})
	if err != nil {
		t.Fatalf("QueryLeaderboard losses: %v", err)
	}
	if lossRes.Entries[0].UserID != users[3] || lossRes.Entries[1].UserID != users[1] ||
		lossRes.Entries[2].UserID != users[0] || lossRes.Entries[3].UserID != users[2] {
		t.Fatalf("unexpected losses order: %+v", lossRes.Entries)
	}
	if lossRes.MyRank == nil || *lossRes.MyRank != 4 {
		t.Fatalf("expected user2 losses myRank=4, got %v", lossRes.MyRank)
	}

	// 3. Disabled reserved board returns ErrDisabledBoardType; unknown returns ErrUnknownBoardType
	if _, err := lbSvc.QueryLeaderboard(ctx, LeaderboardQuery{Type: "net_wins"}); !errors.Is(err, ErrDisabledBoardType) {
		t.Fatalf("expected ErrDisabledBoardType for net_wins, got %v", err)
	}
	if _, err := lbSvc.QueryLeaderboard(ctx, LeaderboardQuery{Type: "bogus"}); !errors.Is(err, ErrUnknownBoardType) {
		t.Fatalf("expected ErrUnknownBoardType for bogus, got %v", err)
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
