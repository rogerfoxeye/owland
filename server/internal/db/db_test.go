package db

import (
	"context"
	"path/filepath"
	"testing"
	"time"
)

func TestOpenMigrateAndEnsureSeason(t *testing.T) {
	ctx := context.Background()
	dbPath := filepath.Join(t.TempDir(), "owland_test.db")

	sqlDB, err := Open(ctx, dbPath)
	if err != nil {
		t.Fatalf("Open failed: %v", err)
	}
	defer sqlDB.Close()

	// 执行两次 Migrate 验证幂等
	if err := Migrate(ctx, sqlDB); err != nil {
		t.Fatalf("first Migrate failed: %v", err)
	}
	if err := Migrate(ctx, sqlDB); err != nil {
		t.Fatalf("second Migrate failed: %v", err)
	}

	requiredTables := []string{
		"users",
		"sessions",
		"wallets",
		"user_mechas",
		"user_chips",
		"gacha_pools",
		"gacha_pity",
		"gacha_logs",
		"seasons",
		"season_stats",
		"matches",
		"upgrade_logs",
		"currency_ledger",
		"quiz_questions_state",
		"quiz_attempts",
		"quiz_wrong_queue",
		"supply_chests",
		"user_daily_quiz",
		"schema_migrations",
	}
	for _, tbl := range requiredTables {
		var name string
		err := sqlDB.QueryRowContext(
			ctx,
			`SELECT name FROM sqlite_master WHERE type='table' AND name=?`,
			tbl,
		).Scan(&name)
		if err != nil {
			t.Fatalf("expected table %q to exist, got err: %v", tbl, err)
		}
	}

	now := time.Date(2026, 12, 20, 12, 0, 0, 0, time.UTC)
	s1, err := EnsureActiveSeason(ctx, sqlDB, now, 30)
	if err != nil {
		t.Fatalf("EnsureActiveSeason failed: %v", err)
	}
	if s1.DurationDays != 30 {
		t.Fatalf("expected 30-day season, got %d", s1.DurationDays)
	}
	s2, err := EnsureActiveSeason(ctx, sqlDB, now.Add(5*24*time.Hour), 30)
	if err != nil {
		t.Fatalf("EnsureActiveSeason reuse failed: %v", err)
	}
	if s1.ID != s2.ID {
		t.Fatalf("expected same active season within 30 days, got %s vs %s", s1.ID, s2.ID)
	}

	// 31 天后自动归档旧赛季并开启新 30 天赛季
	s3, err := EnsureActiveSeason(ctx, sqlDB, now.Add(31*24*time.Hour), 30)
	if err != nil {
		t.Fatalf("EnsureActiveSeason rollover failed: %v", err)
	}
	if s3.ID == s1.ID {
		t.Fatalf("expected new season after 30 days, still got %s", s3.ID)
	}
}
