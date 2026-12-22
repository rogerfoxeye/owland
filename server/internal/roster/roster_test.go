package roster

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

func TestBagAndSelectActive(t *testing.T) {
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

	authSvc := auth.NewService(sqlDB, cat, 24*time.Hour, 4)
	reg, err := authSvc.Register(ctx, auth.RegisterRequest{
		Username:    "pilot_bag",
		Password:    "secret123",
		DisplayName: "机库测试机师",
	}, "test")
	if err != nil {
		t.Fatalf("register: %v", err)
	}

	svc := NewService(sqlDB, cat)
	bag, err := svc.GetBag(ctx, reg.User.ID)
	if err != nil {
		t.Fatalf("GetBag: %v", err)
	}
	if bag.ActiveMechaID != "valkyrie" {
		t.Fatalf("expected active valkyrie, got %s", bag.ActiveMechaID)
	}
	if len(bag.Mechas) < 4 {
		t.Fatalf("expected >=4 preview+owned mechas, got %d", len(bag.Mechas))
	}
	ownedCount := 0
	for _, m := range bag.Mechas {
		if m.Owned {
			ownedCount++
			expectedHP := int(m.BaseStats.MaxHP)
			if expectedHP <= 0 || m.ComputedStats.MaxHP != expectedHP {
				t.Fatalf("expected starter %s maxHp=%d, got %d", m.MechaID, expectedHP, m.ComputedStats.MaxHP)
			}
		}
	}
	if ownedCount != 1 {
		t.Fatalf("expected 1 owned starter mecha, got %d", ownedCount)
	}

	// Selecting unowned ronin fails with ErrMechaNotOwned
	if _, err := svc.SelectActive(ctx, reg.User.ID, "ronin"); !errors.Is(err, ErrMechaNotOwned) {
		t.Fatalf("expected ErrMechaNotOwned for ronin, got %v", err)
	}

	// Grant ronin & select active
	nowMs := time.Now().UnixMilli()
	if _, err := sqlDB.ExecContext(ctx, `
		INSERT INTO user_mechas (user_id, mecha_id, level, star, shards, chip_slot_1, chip_slot_2, is_equipped, obtained_at, updated_at)
		VALUES (?, 'ronin', 5, 1, 10, '', '', 0, ?, ?)
	`, reg.User.ID, nowMs, nowMs); err != nil {
		t.Fatalf("grant ronin: %v", err)
	}

	sel, err := svc.SelectActive(ctx, reg.User.ID, "ronin")
	if err != nil {
		t.Fatalf("SelectActive ronin: %v", err)
	}
	if sel.ActiveMechaID != "ronin" || !sel.Mecha.IsActive || sel.Mecha.Level != 5 || sel.Mecha.Star != 1 {
		t.Fatalf("unexpected select result: %+v", sel)
	}

	// Confirm users.active_mecha_id updated
	var dbActive string
	if err := sqlDB.QueryRowContext(ctx, `SELECT active_mecha_id FROM users WHERE id = ?`, reg.User.ID).Scan(&dbActive); err != nil || dbActive != "ronin" {
		t.Fatalf("expected users.active_mecha_id=ronin, got %q (err=%v)", dbActive, err)
	}
}
