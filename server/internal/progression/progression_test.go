package progression

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"math"
	"net/http"
	"net/http/httptest"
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

	// 1. Seed wallet & multi-level upgrade Lv.1 -> Lv.4 (new costs: 280+350+420 = 1050 credits, 14+18+22 = 54 alloy)
	if _, err := sqlDB.ExecContext(ctx, `UPDATE wallets SET credits = 1500, alloy = 100 WHERE user_id = ?`, userID); err != nil {
		t.Fatalf("seed wallet: %v", err)
	}
	up, err := svc.Upgrade(ctx, userID, "valkyrie", 3)
	if err != nil {
		t.Fatalf("upgrade failed: %v", err)
	}
	if up.FromLevel != 1 || up.ToLevel != 4 || up.CreditsSpent != 1050 || up.AlloySpent != 54 {
		t.Fatalf("unexpected upgrade result: %+v", up)
	}
	if up.Wallet.Credits != 1500-1050 || up.Wallet.Alloy != 100-54 {
		t.Fatalf("unexpected wallet after upgrade: %+v", up.Wallet)
	}

	// Verify upgrade_logs and currency_ledger entries written
	var logCount, ledgerCount int
	if err := sqlDB.QueryRowContext(ctx, `SELECT COUNT(1) FROM upgrade_logs WHERE user_id = ? AND action_type = 'upgrade'`, userID).Scan(&logCount); err != nil {
		t.Fatalf("count upgrade_logs: %v", err)
	}
	if err := sqlDB.QueryRowContext(ctx, `SELECT COUNT(1) FROM currency_ledger WHERE user_id = ? AND reason = 'mecha_upgrade'`, userID).Scan(&ledgerCount); err != nil {
		t.Fatalf("count currency_ledger: %v", err)
	}
	if logCount != 1 || ledgerCount != 2 {
		t.Fatalf("expected 1 upgrade_log and 2 ledger rows, got %d / %d", logCount, ledgerCount)
	}

	// 2. Equip chip slot 2 while Lv.4 -> must reject ErrSlotLocked (requires Lv.10)
	nowMs := time.Now().UnixMilli()
	if _, err := sqlDB.ExecContext(ctx, `INSERT INTO user_chips (user_id, chip_id, quantity, obtained_at, updated_at) VALUES (?, 'chip_r_titanium_plate', 1, ?, ?)`, userID, nowMs, nowMs); err != nil {
		t.Fatalf("insert titanium chip: %v", err)
	}
	if _, err := sqlDB.ExecContext(ctx, `INSERT INTO user_chips (user_id, chip_id, quantity, obtained_at, updated_at) VALUES (?, 'chip_r_pulse_coil', 1, ?, ?)`, userID, nowMs, nowMs); err != nil {
		t.Fatalf("insert pulse chip: %v", err)
	}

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
	if _, err := sqlDB.ExecContext(ctx, `UPDATE wallets SET credits = 50000, alloy = 5000 WHERE user_id = ?`, userID); err != nil {
		t.Fatalf("grant resources for Lv.10: %v", err)
	}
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

	// Grant exact 295 shards (15+30+50+80+120) & star up 0★ -> 5★
	if _, err := sqlDB.ExecContext(ctx, `UPDATE user_mechas SET shards = 295 WHERE user_id = ? AND mecha_id = 'valkyrie'`, userID); err != nil {
		t.Fatalf("grant shards: %v", err)
	}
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

func TestDismantleChip(t *testing.T) {
	ctx := context.Background()
	sqlDB, _, svc, userID := setupTestEnv(t)
	fixedNow := time.Date(2026, 12, 22, 10, 0, 0, 0, time.UTC)
	svc.Now = func() time.Time { return fixedNow }
	nowMs := fixedNow.UnixMilli()

	// Record starting wallet
	var startCredits, startAlloy int
	if err := sqlDB.QueryRowContext(ctx, `SELECT credits, alloy FROM wallets WHERE user_id = ?`, userID).Scan(&startCredits, &startAlloy); err != nil {
		t.Fatalf("query start wallet: %v", err)
	}

	// Error cases: invalid chip, unowned chip, count out of range
	if _, err := svc.DismantleChip(ctx, userID, "chip_does_not_exist", 1); !errors.Is(err, ErrChipNotFound) {
		t.Fatalf("expected ErrChipNotFound, got %v", err)
	}
	if _, err := svc.DismantleChip(ctx, userID, "chip_sr_overclock_edge", 1); !errors.Is(err, ErrChipNotOwned) {
		t.Fatalf("expected ErrChipNotOwned, got %v", err)
	}
	if _, err := svc.DismantleChip(ctx, userID, "chip_sr_overclock_edge", 0); !errors.Is(err, ErrInvalidInput) {
		t.Fatalf("expected ErrInvalidInput for count=0, got %v", err)
	}
	if _, err := svc.DismantleChip(ctx, userID, "chip_sr_overclock_edge", 100); !errors.Is(err, ErrInvalidInput) {
		t.Fatalf("expected ErrInvalidInput for count>99, got %v", err)
	}

	// ownedQty=1 (even unequipped) cannot be dismantled
	if _, err := sqlDB.ExecContext(ctx, `INSERT INTO user_chips (user_id, chip_id, quantity, obtained_at, updated_at) VALUES (?, 'chip_r_pulse_coil', 1, ?, ?)`, userID, nowMs, nowMs); err != nil {
		t.Fatalf("insert single R chip: %v", err)
	}
	if _, err := svc.DismantleChip(ctx, userID, "chip_r_pulse_coil", 1); !errors.Is(err, ErrInvalidInput) {
		t.Fatalf("expected ErrInvalidInput for ownedQty=1, got %v", err)
	}

	// Cross-mecha equipped (valkyrie slot1 + ronin slot1 => keep=2) with ownedQty=4 (2 dismantleable)
	if _, err := sqlDB.ExecContext(ctx, `
		INSERT INTO user_mechas (user_id, mecha_id, level, star, shards, chip_slot_1, chip_slot_2, is_equipped, obtained_at, updated_at)
		VALUES (?, 'ronin', 1, 0, 0, '', '', 0, ?, ?)
	`, userID, nowMs, nowMs); err != nil {
		t.Fatalf("grant ronin: %v", err)
	}
	if _, err := sqlDB.ExecContext(ctx, `INSERT INTO user_chips (user_id, chip_id, quantity, obtained_at, updated_at) VALUES (?, 'chip_sr_overclock_edge', 4, ?, ?)`, userID, nowMs, nowMs); err != nil {
		t.Fatalf("insert SR chips: %v", err)
	}
	if _, err := svc.EquipChip(ctx, userID, "valkyrie", EquipChipRequest{Slot: 1, ChipID: "chip_sr_overclock_edge"}); err != nil {
		t.Fatalf("equip SR chip on valkyrie: %v", err)
	}
	if _, err := svc.EquipChip(ctx, userID, "ronin", EquipChipRequest{Slot: 1, ChipID: "chip_sr_overclock_edge"}); err != nil {
		t.Fatalf("equip SR chip on ronin: %v", err)
	}

	// Trying to dismantle 3 when keep=2 must fail
	if _, err := svc.DismantleChip(ctx, userID, "chip_sr_overclock_edge", 3); !errors.Is(err, ErrInvalidInput) {
		t.Fatalf("expected ErrInvalidInput when dismantling into cross-mecha equipped copies, got %v", err)
	}

	// Dismantle 1 twice at the exact same timestamp -> must produce distinct ref_ids, exact wallet/ledger/upgrade_logs
	res1, err := svc.DismantleChip(ctx, userID, "chip_sr_overclock_edge", 1)
	if err != nil {
		t.Fatalf("dismantle #1 SR chip: %v", err)
	}
	if res1.RemainingQty != 3 || res1.CreditsGained != 200 || res1.AlloyGained != 35 {
		t.Fatalf("unexpected SR dismantle #1 result: %+v", res1)
	}
	res2, err := svc.DismantleChip(ctx, userID, "chip_sr_overclock_edge", 1)
	if err != nil {
		t.Fatalf("dismantle #2 SR chip: %v", err)
	}
	if res2.RemainingQty != 2 || res2.CreditsGained != 200 || res2.AlloyGained != 35 {
		t.Fatalf("unexpected SR dismantle #2 result: %+v", res2)
	}
	if _, err := svc.DismantleChip(ctx, userID, "chip_sr_overclock_edge", 1); !errors.Is(err, ErrInvalidInput) {
		t.Fatalf("expected ErrInvalidInput when only 2 cross-mecha equipped chips remain, got %v", err)
	}

	// Verify wallet updated properly
	var endCredits, endAlloy int
	if err := sqlDB.QueryRowContext(ctx, `SELECT credits, alloy FROM wallets WHERE user_id = ?`, userID).Scan(&endCredits, &endAlloy); err != nil {
		t.Fatalf("query end wallet: %v", err)
	}
	if endCredits != startCredits+400 || endAlloy != startAlloy+70 {
		t.Fatalf("unexpected wallet after 2 SR dismantles: before=(%d,%d) after=(%d,%d)", startCredits, startAlloy, endCredits, endAlloy)
	}

	// Verify currency_ledger entries, exact balance_after, and unique ref_ids
	rows, err := sqlDB.QueryContext(ctx, `
		SELECT currency, delta, balance_after, ref_id FROM currency_ledger
		WHERE user_id = ? AND reason = 'chip_dismantle' ORDER BY id ASC
	`, userID)
	if err != nil {
		t.Fatalf("query chip_dismantle ledger: %v", err)
	}
	defer rows.Close()
	creditsRefs := make(map[string]bool)
	alloyRefs := make(map[string]bool)
	expCredits := startCredits
	expAlloy := startAlloy
	ledgerRows := 0
	for rows.Next() {
		var currency, refID string
		var delta, balAfter int
		if err := rows.Scan(&currency, &delta, &balAfter, &refID); err != nil {
			t.Fatalf("scan ledger: %v", err)
		}
		if refID == "" {
			t.Fatalf("empty ref_id on chip_dismantle ledger row")
		}
		if currency == "credits" {
			expCredits += delta
			if delta != 200 || balAfter != expCredits {
				t.Fatalf("unexpected credits ledger row: delta=%d balAfter=%d wantBal=%d", delta, balAfter, expCredits)
			}
			creditsRefs[refID] = true
		} else if currency == "alloy" {
			expAlloy += delta
			if delta != 35 || balAfter != expAlloy {
				t.Fatalf("unexpected alloy ledger row: delta=%d balAfter=%d wantBal=%d", delta, balAfter, expAlloy)
			}
			alloyRefs[refID] = true
		} else {
			t.Fatalf("unexpected currency %q", currency)
		}
		ledgerRows++
	}
	if err := rows.Err(); err != nil {
		t.Fatalf("iterate ledger: %v", err)
	}
	if ledgerRows != 4 || len(creditsRefs) != 2 || len(alloyRefs) != 2 {
		t.Fatalf("expected 4 ledger rows with 2 unique ref_ids each, got rows=%d creditsRefs=%d alloyRefs=%d", ledgerRows, len(creditsRefs), len(alloyRefs))
	}

	// Verify upgrade_logs audit rows and detail_json
	logRows, err := sqlDB.QueryContext(ctx, `
		SELECT from_value, to_value, detail_json FROM upgrade_logs
		WHERE user_id = ? AND action_type = 'dismantle_chip' ORDER BY id ASC
	`, userID)
	if err != nil {
		t.Fatalf("query dismantle upgrade_logs: %v", err)
	}
	defer logRows.Close()
	auditCount := 0
	for logRows.Next() {
		var fromVal, toVal, detailJSON string
		if err := logRows.Scan(&fromVal, &toVal, &detailJSON); err != nil {
			t.Fatalf("scan upgrade_log: %v", err)
		}
		var detail map[string]any
		if err := json.Unmarshal([]byte(detailJSON), &detail); err != nil {
			t.Fatalf("decode detail_json: %v", err)
		}
		if detail["chipId"] != "chip_sr_overclock_edge" || detail["creditsGained"] != float64(200) || detail["alloyGained"] != float64(35) || detail["refId"] == "" {
			t.Fatalf("unexpected dismantle upgrade_log detail: %+v", detail)
		}
		auditCount++
	}
	if err := logRows.Err(); err != nil {
		t.Fatalf("iterate upgrade_logs: %v", err)
	}
	if auditCount != 2 {
		t.Fatalf("expected 2 dismantle_chip upgrade_logs rows, got %d", auditCount)
	}

	// SSR dismantle yield check: 500 credits / 90 alloy
	if _, err := sqlDB.ExecContext(ctx, `INSERT INTO user_chips (user_id, chip_id, quantity, obtained_at, updated_at) VALUES (?, 'chip_ssr_singularity_core', 2, ?, ?)`, userID, nowMs, nowMs); err != nil {
		t.Fatalf("insert SSR chips: %v", err)
	}
	ssrRes, err := svc.DismantleChip(ctx, userID, "chip_ssr_singularity_core", 1)
	if err != nil {
		t.Fatalf("dismantle 1 SSR chip: %v", err)
	}
	if ssrRes.RemainingQty != 1 || ssrRes.CreditsGained != 500 || ssrRes.AlloyGained != 90 {
		t.Fatalf("unexpected SSR dismantle result: %+v", ssrRes)
	}
}

func TestHandleDismantleChipHTTP(t *testing.T) {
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
	authH := auth.NewHandler(authSvc, "owland_session", false, 24*time.Hour)
	reg, err := authSvc.Register(ctx, auth.RegisterRequest{
		Username:    "pilot_http_dismantle",
		Password:    "secret123",
		DisplayName: "拆解HTTP测试",
		Grade:       "g5",
	}, "test")
	if err != nil {
		t.Fatalf("register: %v", err)
	}
	nowMs := time.Now().UnixMilli()
	if _, err := sqlDB.ExecContext(ctx, `INSERT INTO user_chips (user_id, chip_id, quantity, obtained_at, updated_at) VALUES (?, 'chip_r_titanium_plate', 4, ?, ?)`, reg.User.ID, nowMs, nowMs); err != nil {
		t.Fatalf("seed chip: %v", err)
	}

	svc := NewService(sqlDB, cat)
	h := NewHandler(svc)
	mux := http.NewServeMux()
	h.RegisterRoutes(mux, authH.RequireAuth)

	post := func(body string) *httptest.ResponseRecorder {
		var r *http.Request
		if body == "" {
			r = httptest.NewRequest(http.MethodPost, "/api/chips/chip_r_titanium_plate/dismantle", nil)
		} else {
			r = httptest.NewRequest(http.MethodPost, "/api/chips/chip_r_titanium_plate/dismantle", bytes.NewBufferString(body))
			r.Header.Set("Content-Type", "application/json")
		}
		r.Header.Set("Authorization", "Bearer "+reg.Token)
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, r)
		return rec
	}

	for _, tc := range []struct {
		name string
		body string
	}{
		{"negative", `{"quantity": -5}`},
		{"zero", `{"quantity": 0}`},
		{"over_limit", `{"quantity": 100}`},
	} {
		rec := post(tc.body)
		if rec.Code != http.StatusBadRequest {
			t.Fatalf("%s: expected 400, got %d: %s", tc.name, rec.Code, rec.Body.String())
		}
		var errBody map[string]any
		if err := json.Unmarshal(rec.Body.Bytes(), &errBody); err != nil {
			t.Fatalf("%s: decode error: %v", tc.name, err)
		}
		if errBody["error"] != "invalid_input" {
			t.Fatalf("%s: expected error=invalid_input, got %+v", tc.name, errBody)
		}
	}

	// Omitted quantity in {} defaults to 1
	recOK := post(`{}`)
	if recOK.Code != http.StatusOK {
		t.Fatalf("omitted quantity: expected 200, got %d: %s", recOK.Code, recOK.Body.String())
	}
	var out DismantleChipResult
	if err := json.Unmarshal(recOK.Body.Bytes(), &out); err != nil {
		t.Fatalf("decode ok response: %v", err)
	}
	if out.Dismantled != 1 || out.RemainingQty != 3 || out.CreditsGained != 80 || out.AlloyGained != 12 {
		t.Fatalf("unexpected default quantity=1 dismantle result: %+v", out)
	}

	// {"quantity": null} also defaults to 1
	recNull := post(`{"quantity": null}`)
	if recNull.Code != http.StatusOK {
		t.Fatalf("null quantity: expected 200, got %d: %s", recNull.Code, recNull.Body.String())
	}
	var outNull DismantleChipResult
	if err := json.Unmarshal(recNull.Body.Bytes(), &outNull); err != nil {
		t.Fatalf("decode null quantity ok response: %v", err)
	}
	if outNull.Dismantled != 1 || outNull.RemainingQty != 2 || outNull.CreditsGained != 80 || outNull.AlloyGained != 12 {
		t.Fatalf("unexpected null quantity dismantle result: %+v", outNull)
	}

	// Empty body also defaults to 1
	recEmpty := post(``)
	if recEmpty.Code != http.StatusOK {
		t.Fatalf("empty body: expected 200, got %d: %s", recEmpty.Code, recEmpty.Body.String())
	}
	var out2 DismantleChipResult
	if err := json.Unmarshal(recEmpty.Body.Bytes(), &out2); err != nil {
		t.Fatalf("decode empty body ok response: %v", err)
	}
	if out2.Dismantled != 1 || out2.RemainingQty != 1 {
		t.Fatalf("unexpected empty body dismantle result: %+v", out2)
	}
}

func assertNear(t *testing.T, name string, got, want float64) {
	t.Helper()
	if math.Abs(got-want) > 1e-5 {
		t.Fatalf("%s: got %.6f, want %.6f", name, got, want)
	}
}
