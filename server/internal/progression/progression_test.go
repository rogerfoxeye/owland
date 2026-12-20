package progression

import (
	"context"
	"database/sql"
	"errors"
	"math"
	"path/filepath"
	"testing"
	"time"

	"owland/server/internal/auth"
	"owland/server/internal/catalog"
	"owland/server/internal/db"
)

func setupTestEnv(t *testing.T) (*sql.DB, *catalog.Store, *Service, int64) {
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

	authSvc := auth.NewService(sqlDB, cat, 24*time.Hour, 4)
	reg, err := authSvc.Register(ctx, auth.RegisterRequest{
		Username:    "pilot_prog",
		Password:    "secret123",
		DisplayName: "养成测试机师",
		Grade:       "g5",
	}, "test-agent")
	if err != nil {
		t.Fatalf("register user: %v", err)
	}

	return sqlDB, cat, NewService(sqlDB, cat), reg.User.ID
}

func TestComputeCombatModifiers(t *testing.T) {
	dataDir := filepath.Join("..", "..", "..", "data")
	cat, err := catalog.Load(dataDir)
	if err != nil {
		t.Fatalf("load catalog: %v", err)
	}
	prog := cat.Snapshot().Progression

	// Base Lv.1 0★ no chips -> all 1.0 / 0.0
	base := ComputeCombatModifiers(prog, 1, 0, nil)
	if base.HPMult != 1.0 || base.ShieldMult != 1.0 || base.DamageMult != 1.0 || base.SkillMult != 1.0 ||
		base.MoveSpeedMult != 1.0 || base.EnergyRegenBonus != 0 || base.CritBonus != 0 {
		t.Fatalf("unexpected base modifiers: %+v", base)
	}

	// Lv.10 3★ + SSR Singularity Core + SR Overclock Edge
	// Lv delta = 9: hp +0.135, shield +0.108, dmg +0.108, speed +0.018
	// Star 3: hp +0.16, shield +0.16, dmg +0.14, energy +0.10
	// SSR: hp +0.12, shield +0.12, dmg +0.12, speed +0.04, crit +0.06, energy +0.10
	// SR overclock: dmg +0.08, speed +0.02, crit +0.04, energy +0.05
	mod := ComputeCombatModifiers(prog, 10, 3, []string{"chip_ssr_singularity_core", "chip_sr_overclock_edge"})
	assertNear(t, "hpMult", mod.HPMult, 1.0+0.135+0.16+0.12)
	assertNear(t, "shieldMult", mod.ShieldMult, 1.0+0.108+0.16+0.12)
	assertNear(t, "damageMult", mod.DamageMult, 1.0+0.108+0.14+0.12+0.08)
	assertNear(t, "skillMult", mod.SkillMult, 1.0+0.108+0.14+0.12+0.08)
	assertNear(t, "moveSpeedMult", mod.MoveSpeedMult, 1.0+0.018+0.04+0.02)
	assertNear(t, "energyRegenBonus", mod.EnergyRegenBonus, 0.10+0.10+0.05)
	assertNear(t, "critBonus", mod.CritBonus, 0.06+0.04)

	computed := ApplyModifiersToBaseStats(BaseMechaStats{MaxHP: 1000, MaxShield: 315, ShieldRegenRate: 39, MoveSpeed: 10.6}, mod)
	if computed.MaxHP != 1415 {
		t.Fatalf("expected computed MaxHP=1415, got %d", computed.MaxHP)
	}
}

func TestUpgradeStarUpAndEquipFlow(t *testing.T) {
	ctx := context.Background()
	sqlDB, _, svc, userID := setupTestEnv(t)

	// 1. Multi-level upgrade Lv.1 -> Lv.4 (costs: 120+150+180 = 450 credits, 6+8+10 = 24 alloy)
	up, err := svc.Upgrade(ctx, userID, "valkyrie", 3)
	if err != nil {
		t.Fatalf("upgrade failed: %v", err)
	}
	if up.FromLevel != 1 || up.ToLevel != 4 || up.CreditsSpent != 450 || up.AlloySpent != 24 {
		t.Fatalf("unexpected upgrade result: %+v", up)
	}
	if up.Wallet.Credits != 1500-450 || up.Wallet.Alloy != 60-24 {
		t.Fatalf("unexpected wallet after upgrade: %+v", up.Wallet)
	}

	// Verify upgrade_logs and currency_ledger entries written
	var logCount, ledgerCount int
	_ = sqlDB.QueryRowContext(ctx, `SELECT COUNT(1) FROM upgrade_logs WHERE user_id = ? AND action_type = 'upgrade'`, userID).Scan(&logCount)
	_ = sqlDB.QueryRowContext(ctx, `SELECT COUNT(1) FROM currency_ledger WHERE user_id = ? AND reason = 'mecha_upgrade'`, userID).Scan(&ledgerCount)
	if logCount != 1 || ledgerCount != 2 {
		t.Fatalf("expected 1 upgrade_log and 2 ledger rows, got %d / %d", logCount, ledgerCount)
	}

	// 2. Equip chip slot 2 while Lv.4 -> must reject ErrSlotLocked (requires Lv.10)
	nowMs := time.Now().UnixMilli()
	_, _ = sqlDB.ExecContext(ctx, `INSERT INTO user_chips (user_id, chip_id, quantity, obtained_at, updated_at) VALUES (?, 'chip_r_titanium_plate', 1, ?, ?)`, userID, nowMs, nowMs)
	_, _ = sqlDB.ExecContext(ctx, `INSERT INTO user_chips (user_id, chip_id, quantity, obtained_at, updated_at) VALUES (?, 'chip_r_pulse_coil', 1, ?, ?)`, userID, nowMs, nowMs)

	if _, err := svc.EquipChip(ctx, userID, "valkyrie", EquipChipRequest{Slot: 2, ChipID: "chip_r_pulse_coil"}); !errors.Is(err, ErrSlotLocked) {
		t.Fatalf("expected ErrSlotLocked at Lv.4 for slot 2, got %v", err)
	}

	// Equip slot 1 succeeds at Lv.4
	eq1, err := svc.EquipChip(ctx, userID, "valkyrie", EquipChipRequest{Slot: 1, ChipID: "chip_r_titanium_plate"})
	if err != nil {
		t.Fatalf("equip slot 1 failed: %v", err)
	}
	if eq1.Mecha.ChipSlot1 != "chip_r_titanium_plate" || eq1.Mecha.CombatModifiers.HPMult <= 1.04 {
		t.Fatalf("unexpected equip slot 1 result: %+v", eq1)
	}

	// Upgrade to Lv.10 (grant resources) & unlock slot 2
	_, _ = sqlDB.ExecContext(ctx, `UPDATE wallets SET credits = 50000, alloy = 5000 WHERE user_id = ?`, userID)
	if _, err := svc.Upgrade(ctx, userID, "valkyrie", 6); err != nil {
		t.Fatalf("upgrade to Lv.10 failed: %v", err)
	}
	// Duplicate chip in slot 2 rejected
	if _, err := svc.EquipChip(ctx, userID, "valkyrie", EquipChipRequest{Slot: 2, ChipID: "chip_r_titanium_plate"}); !errors.Is(err, ErrDuplicateChipSlot) {
		t.Fatalf("expected ErrDuplicateChipSlot, got %v", err)
	}
	// Different chip in slot 2 succeeds
	eq2, err := svc.EquipChip(ctx, userID, "valkyrie", EquipChipRequest{Slot: 2, ChipID: "chip_r_pulse_coil"})
	if err != nil {
		t.Fatalf("equip slot 2 failed: %v", err)
	}
	if eq2.Mecha.ChipSlot2 != "chip_r_pulse_coil" {
		t.Fatalf("unexpected slot 2 chip: %+v", eq2)
	}
	// Unequip slot 2 succeeds
	uneq, err := svc.EquipChip(ctx, userID, "valkyrie", EquipChipRequest{Slot: 2, ChipID: ""})
	if err != nil || uneq.Mecha.ChipSlot2 != "" {
		t.Fatalf("unequip slot 2 failed: %v %+v", err, uneq)
	}

	// 3. StarUp without shards -> ErrInsufficientShards
	if _, err := svc.StarUp(ctx, userID, "valkyrie"); !errors.Is(err, ErrInsufficientShards) {
		t.Fatalf("expected ErrInsufficientShards, got %v", err)
	}

	// Grant 400 shards & star up 0★ -> 5★
	_, _ = sqlDB.ExecContext(ctx, `UPDATE user_mechas SET shards = 400 WHERE user_id = ? AND mecha_id = 'valkyrie'`, userID)
	for expectedStar := 1; expectedStar <= 5; expectedStar++ {
		st, err := svc.StarUp(ctx, userID, "valkyrie")
		if err != nil {
			t.Fatalf("star-up to %d failed: %v", expectedStar, err)
		}
		if st.ToStar != expectedStar {
			t.Fatalf("expected star %d, got %d", expectedStar, st.ToStar)
		}
	}
	if _, err := svc.StarUp(ctx, userID, "valkyrie"); !errors.Is(err, ErrMaxStarReached) {
		t.Fatalf("expected ErrMaxStarReached at 5★, got %v", err)
	}
}

func assertNear(t *testing.T, name string, got, want float64) {
	t.Helper()
	if math.Abs(got-want) > 1e-5 {
		t.Fatalf("%s: got %.6f, want %.6f", name, got, want)
	}
}
