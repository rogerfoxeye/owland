package db

import (
	"context"
	"database/sql"
	"embed"
	"fmt"
	"io/fs"
	"sort"
	"strings"
	"time"
)

//go:embed migrations/*.sql
var migrationsFS embed.FS

// Migrate 按文件名顺序执行内嵌 SQL 迁移，保证幂等与事务原子性。
func Migrate(ctx context.Context, sqlDB *sql.DB) error {
	if _, err := sqlDB.ExecContext(ctx, `
		CREATE TABLE IF NOT EXISTS schema_migrations (
			version    TEXT    PRIMARY KEY,
			applied_at INTEGER NOT NULL
		);
	`); err != nil {
		return fmt.Errorf("create schema_migrations table: %w", err)
	}

	entries, err := fs.ReadDir(migrationsFS, "migrations")
	if err != nil {
		return fmt.Errorf("read embedded migrations: %w", err)
	}

	var files []string
	for _, entry := range entries {
		if !entry.IsDir() && strings.HasSuffix(entry.Name(), ".sql") {
			files = append(files, entry.Name())
		}
	}
	sort.Strings(files)

	for _, name := range files {
		var exists int
		err := sqlDB.QueryRowContext(
			ctx,
			`SELECT COUNT(1) FROM schema_migrations WHERE version = ?`,
			name,
		).Scan(&exists)
		if err != nil {
			return fmt.Errorf("check migration %s: %w", name, err)
		}
		if exists > 0 {
			continue
		}

		raw, err := fs.ReadFile(migrationsFS, "migrations/"+name)
		if err != nil {
			return fmt.Errorf("read migration %s: %w", name, err)
		}

		tx, err := sqlDB.BeginTx(ctx, nil)
		if err != nil {
			return fmt.Errorf("begin migration tx %s: %w", name, err)
		}
		if _, err := tx.ExecContext(ctx, string(raw)); err != nil {
			_ = tx.Rollback()
			return fmt.Errorf("execute migration %s: %w", name, err)
		}
		if _, err := tx.ExecContext(
			ctx,
			`INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)`,
			name,
			time.Now().UnixMilli(),
		); err != nil {
			_ = tx.Rollback()
			return fmt.Errorf("record migration %s: %w", name, err)
		}
		if err := tx.Commit(); err != nil {
			return fmt.Errorf("commit migration %s: %w", name, err)
		}
	}

	if err := ensureWalletBattleFuelColumns(ctx, sqlDB); err != nil {
		return err
	}
	if err := ensureQuizAttemptMetaColumn(ctx, sqlDB); err != nil {
		return err
	}

	return nil
}

// ensureQuizAttemptMetaColumn 幂等为 quiz_attempts 补齐 meta_json 列（v7.0 多题型元数据，兼容存量老库）。
func ensureQuizAttemptMetaColumn(ctx context.Context, sqlDB *sql.DB) error {
	rows, err := sqlDB.QueryContext(ctx, `PRAGMA table_info(quiz_attempts)`)
	if err != nil {
		return fmt.Errorf("pragma table_info(quiz_attempts): %w", err)
	}
	existing := make(map[string]bool)
	for rows.Next() {
		var cid int
		var name, colType string
		var notNull, pk int
		var dflt sql.NullString
		if err := rows.Scan(&cid, &name, &colType, &notNull, &dflt, &pk); err != nil {
			_ = rows.Close()
			return err
		}
		existing[strings.ToLower(name)] = true
	}
	if err := rows.Close(); err != nil {
		return err
	}
	if len(existing) == 0 {
		return nil
	}
	if !existing["meta_json"] {
		if _, err := sqlDB.ExecContext(ctx, `ALTER TABLE quiz_attempts ADD COLUMN meta_json TEXT NOT NULL DEFAULT '{}'`); err != nil {
			return fmt.Errorf("add quiz_attempts.meta_json: %w", err)
		}
	}
	return nil
}

// ensureWalletBattleFuelColumns 幂等为 wallets 补齐出击燃料字段（同时兼容新库与存量老库，含 CHECK >= 0 约束）。
func ensureWalletBattleFuelColumns(ctx context.Context, sqlDB *sql.DB) error {
	rows, err := sqlDB.QueryContext(ctx, `PRAGMA table_info(wallets)`)
	if err != nil {
		return fmt.Errorf("pragma table_info(wallets): %w", err)
	}
	existing := make(map[string]bool)
	for rows.Next() {
		var cid int
		var name, colType string
		var notNull, pk int
		var dflt sql.NullString
		if err := rows.Scan(&cid, &name, &colType, &notNull, &dflt, &pk); err != nil {
			_ = rows.Close()
			return err
		}
		existing[strings.ToLower(name)] = true
	}
	if err := rows.Close(); err != nil {
		return err
	}
	if len(existing) == 0 {
		return nil
	}
	if !existing["battle_fuel"] {
		if _, err := sqlDB.ExecContext(ctx, `ALTER TABLE wallets ADD COLUMN battle_fuel INTEGER NOT NULL DEFAULT 2 CHECK (battle_fuel >= 0)`); err != nil {
			return fmt.Errorf("add wallets.battle_fuel: %w", err)
		}
	}
	if !existing["battle_fuel_progress"] {
		if _, err := sqlDB.ExecContext(ctx, `ALTER TABLE wallets ADD COLUMN battle_fuel_progress INTEGER NOT NULL DEFAULT 0 CHECK (battle_fuel_progress >= 0)`); err != nil {
			return fmt.Errorf("add wallets.battle_fuel_progress: %w", err)
		}
	}
	return nil
}

// SeasonInfo 表示当前活跃的 30 天月度赛季。
type SeasonInfo struct {
	ID           string
	Name         string
	StartsAt     int64
	EndsAt       int64
	DurationDays int
	Status       string
}

// EnsureActiveSeason 确保数据库内存在一个当前有效（ends_at > now）的 30 天月度赛季。
func EnsureActiveSeason(ctx context.Context, sqlDB *sql.DB, now time.Time, durationDays int) (*SeasonInfo, error) {
	if durationDays <= 0 {
		durationDays = 30
	}
	nowMs := now.UnixMilli()

	var s SeasonInfo
	err := sqlDB.QueryRowContext(ctx, `
		SELECT id, name, starts_at, ends_at, duration_days, status
		FROM seasons
		WHERE status = 'active' AND ends_at > ?
		ORDER BY starts_at DESC
		LIMIT 1
	`, nowMs).Scan(&s.ID, &s.Name, &s.StartsAt, &s.EndsAt, &s.DurationDays, &s.Status)
	if err == nil {
		return &s, nil
	}
	if err != sql.ErrNoRows {
		return nil, fmt.Errorf("query active season: %w", err)
	}

	// 将已过期赛季归档，开启新的 30 天赛季。
	if _, err := sqlDB.ExecContext(ctx, `
		UPDATE seasons SET status = 'archived' WHERE status = 'active' AND ends_at <= ?
	`, nowMs); err != nil {
		return nil, fmt.Errorf("archive expired seasons: %w", err)
	}

	utc := now.UTC()
	seasonID := fmt.Sprintf("S%04d%02d", utc.Year(), int(utc.Month()))
	var dup int
	if err := sqlDB.QueryRowContext(ctx, `SELECT COUNT(1) FROM seasons WHERE id = ?`, seasonID).Scan(&dup); err != nil {
		return nil, fmt.Errorf("check season id uniqueness: %w", err)
	}
	if dup > 0 {
		seasonID = fmt.Sprintf("S%04d%02d_%d", utc.Year(), int(utc.Month()), utc.Unix())
	}

	startsAt := now.UnixMilli()
	endsAt := now.Add(time.Duration(durationDays) * 24 * time.Hour).UnixMilli()
	name := fmt.Sprintf("%d年%d月 机甲巅峰赛季", utc.Year(), int(utc.Month()))

	if _, err := sqlDB.ExecContext(ctx, `
		INSERT INTO seasons (id, name, starts_at, ends_at, duration_days, status, created_at)
		VALUES (?, ?, ?, ?, ?, 'active', ?)
	`, seasonID, name, startsAt, endsAt, durationDays, nowMs); err != nil {
		return nil, fmt.Errorf("insert active season: %w", err)
	}

	return &SeasonInfo{
		ID:           seasonID,
		Name:         name,
		StartsAt:     startsAt,
		EndsAt:       endsAt,
		DurationDays: durationDays,
		Status:       "active",
	}, nil
}
