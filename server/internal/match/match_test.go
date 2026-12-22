package match

import (
	"context"
	"errors"
	"path/filepath"
	"testing"
	"time"

	"owland/server/internal/auth"
	"owland/server/internal/catalog"
	"owland/server/internal/db"
	"owland/server/internal/progression"
)

func TestMatchStartFinishAntiReplayAndStats(t *testing.T) {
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
	reg, err := authSvc.Register(ctx, auth.RegisterRequest{
		Username:    "pilot_match",
		Password:    "secret123",
		DisplayName: "对局测试机师",
	}, "test")
	if err != nil {
		t.Fatalf("register: %v", err)
	}
	userID := reg.User.ID

	// Seed resources for upgraded starter valkyrie to Lv.5 + fuel for match tests
	if _, err := sqlDB.ExecContext(ctx, `UPDATE wallets SET credits = 5000, alloy = 500, battle_fuel = 2 WHERE user_id = ?`, userID); err != nil {
		t.Fatalf("seed wallet: %v", err)
	}
	progSvc := progression.NewService(sqlDB, cat)
	if _, err := progSvc.Upgrade(ctx, userID, "valkyrie", 4); err != nil {
		t.Fatalf("upgrade: %v", err)
	}

	svc := NewService(sqlDB, cat)
	svc.Now = func() time.Time { return now }

	// Unowned p1 rejected
	if _, err := svc.Start(ctx, userID, StartRequest{P1MechaID: "titan", P2MechaID: "ronin"}); !errors.Is(err, ErrMechaNotOwned) {
		t.Fatalf("expected ErrMechaNotOwned, got %v", err)
	}

	// Start valid match (client attempts to spoof P2Level=30/P2Star=5; server must force mirror of P1)
	st, err := svc.Start(ctx, userID, StartRequest{P2MechaID: "ronin", P2Level: 30, P2Star: 5})
	if err != nil {
		t.Fatalf("Start: %v", err)
	}
	if !st.AllMatchesFullStatsActive || !st.AllMatchesRanked {
		t.Fatalf("expected full stats & ranked flags true")
	}
	if st.P1MechaID != "valkyrie" || st.P1Level != 5 || st.P1CombatModifiers.HPMult <= 1.05 {
		t.Fatalf("expected upgraded Lv.5 modifiers, got %+v", st)
	}
	if st.P2CombatModifiers.Level != st.P1Level || st.P2CombatModifiers.Star != st.P1Star {
		t.Fatalf("expected server-authoritative P2 scaling to match P1 (Lv.%d %d★), got Lv.%d %d★",
			st.P1Level, st.P1Star, st.P2CombatModifiers.Level, st.P2CombatModifiers.Star)
	}
	wantP2Mods := progression.ComputeCombatModifiers(cat.Snapshot().Progression, 5, 0, nil)
	if st.P2CombatModifiers.HPMult != wantP2Mods.HPMult || st.P2CombatModifiers.DamageMult != wantP2Mods.DamageMult {
		t.Fatalf("expected exact P2 multipliers (hp=%.6f dmg=%.6f), got (hp=%.6f dmg=%.6f)",
			wantP2Mods.HPMult, wantP2Mods.DamageMult, st.P2CombatModifiers.HPMult, st.P2CombatModifiers.DamageMult)
	}
	if len(st.MatchTicket) != 64 {
		t.Fatalf("expected 32B hex ticket (64 chars), got len=%d", len(st.MatchTicket))
	}

	// Spoofing LOWER P2Level=1, P2Star=0 when P1 is Lv.5 must still force P2 to mirror P1 Lv.5 0★
	if _, err := sqlDB.ExecContext(ctx, `UPDATE wallets SET battle_fuel = battle_fuel + 1 WHERE user_id = ?`, userID); err != nil {
		t.Fatalf("add fuel for spoof test: %v", err)
	}
	stSpoofLow, err := svc.Start(ctx, userID, StartRequest{P1MechaID: "valkyrie", P2MechaID: "ronin", P2Level: 1, P2Star: 0})
	if err != nil {
		t.Fatalf("Start spoof low: %v", err)
	}
	if stSpoofLow.P2CombatModifiers.Level != 5 || stSpoofLow.P2CombatModifiers.Star != 0 ||
		stSpoofLow.P2CombatModifiers.HPMult != wantP2Mods.HPMult || stSpoofLow.P2CombatModifiers.DamageMult != wantP2Mods.DamageMult ||
		len(stSpoofLow.P2CombatModifiers.EquippedChips) != 0 {
		t.Fatalf("expected lower spoof ignored and exact Lv.5 0★ no-chip P2 modifiers (%+v), got %+v", wantP2Mods, stSpoofLow.P2CombatModifiers)
	}
	if _, err := sqlDB.ExecContext(ctx, `UPDATE wallets SET battle_fuel = battle_fuel - 1 WHERE user_id = ?`, userID); err != nil {
		t.Fatalf("restore fuel after spoof test: %v", err)
	}

	// Confirm raw ticket is NOT stored in DB, only SHA-256 hash
	var storedHash string
	if err := sqlDB.QueryRowContext(ctx, `SELECT ticket_hash FROM matches WHERE id = ?`, st.MatchID).Scan(&storedHash); err != nil {
		t.Fatalf("query ticket_hash: %v", err)
	}
	if storedHash == st.MatchTicket || storedHash != HashTicket(st.MatchTicket) {
		t.Fatalf("ticket_hash must store SHA-256, not plaintext")
	}

	// Finishing too fast (< 10s wall clock) rejected
	now = now.Add(5 * time.Second)
	if _, err := svc.Finish(ctx, userID, FinishRequest{
		MatchID:          st.MatchID,
		MatchTicket:      st.MatchTicket,
		WinnerSlot:       "p1",
		Reason:           "ko",
		DurationSec:      65.2,
		TotalParries:     2,
		TotalDamageDealt: 1350,
	}); !errors.Is(err, ErrTooFastFinish) {
		t.Fatalf("expected ErrTooFastFinish at 5s elapsed, got %v", err)
	}

	// Advance past 10s wall clock
	now = now.Add(50 * time.Second)

	// Invalid ticket rejected
	if _, err := svc.Finish(ctx, userID, FinishRequest{
		MatchID:          st.MatchID,
		MatchTicket:      "0000000000000000000000000000000000000000000000000000000000000000",
		WinnerSlot:       "p1",
		Reason:           "ko",
		DurationSec:      65.2,
		TotalParries:     2,
		TotalDamageDealt: 1350,
	}); !errors.Is(err, ErrInvalidTicket) {
		t.Fatalf("expected ErrInvalidTicket, got %v", err)
	}

	// Valid finish (Win)
	fin, err := svc.Finish(ctx, userID, FinishRequest{
		MatchID:          st.MatchID,
		MatchTicket:      st.MatchTicket,
		WinnerSlot:       "p1",
		Reason:           "ko",
		DurationSec:      72.5,
		TotalParries:     3,
		TotalDamageDealt: 1420,
		MaxCombo:         7,
		UltsUsed:         1,
		ArmorBreaks:      2,
	})
	if err != nil {
		t.Fatalf("Finish win: %v", err)
	}
	if !fin.UserWon || fin.CreditsReward != 160 || fin.AlloyReward != 10 {
		t.Fatalf("unexpected win rewards: %+v", fin)
	}
	if fin.SeasonStats.Wins != 1 || fin.SeasonStats.Losses != 0 || fin.SeasonStats.CurrentWinStreak != 1 ||
		fin.SeasonStats.BestWinStreak != 1 || fin.SeasonStats.TotalParries != 3 || fin.SeasonStats.TotalDamageDealt != 1420 {
		t.Fatalf("unexpected season stats: %+v", fin.SeasonStats)
	}

	// Replay with same ticket MUST fail with ErrMatchAlreadyFinished
	if _, err := svc.Finish(ctx, userID, FinishRequest{
		MatchID:          st.MatchID,
		MatchTicket:      st.MatchTicket,
		WinnerSlot:       "p1",
		Reason:           "ko",
		DurationSec:      72.5,
		TotalParries:     3,
		TotalDamageDealt: 1420,
	}); !errors.Is(err, ErrMatchAlreadyFinished) {
		t.Fatalf("expected ErrMatchAlreadyFinished on replay, got %v", err)
	}

	// Exhaust starter fuel (2 -> 0) and confirm a 3rd match without quiz charge is blocked
	if _, err := sqlDB.ExecContext(ctx, `UPDATE wallets SET battle_fuel = 0 WHERE user_id = ?`, userID); err != nil {
		t.Fatalf("drain fuel: %v", err)
	}
	if _, err := svc.Start(ctx, userID, StartRequest{P1MechaID: "valkyrie", P2MechaID: "titan"}); !errors.Is(err, ErrInsufficientBattleFuel) {
		t.Fatalf("expected ErrInsufficientBattleFuel without quiz charge, got %v", err)
	}
	if _, err := sqlDB.ExecContext(ctx, `UPDATE wallets SET battle_fuel = 1 WHERE user_id = ?`, userID); err != nil {
		t.Fatalf("recharge fuel: %v", err)
	}

	// Second match (Loss) verifies streak reset + total_losses increment
	st2, err := svc.Start(ctx, userID, StartRequest{P1MechaID: "valkyrie", P2MechaID: "titan"})
	if err != nil {
		t.Fatalf("Start 2: %v", err)
	}
	now = now.Add(60 * time.Second)
	fin2, err := svc.Finish(ctx, userID, FinishRequest{
		MatchID:          st2.MatchID,
		MatchTicket:      st2.MatchTicket,
		WinnerSlot:       "p2",
		Reason:           "ko",
		DurationSec:      68.0,
		TotalParries:     1,
		TotalDamageDealt: 980,
	})
	if err != nil {
		t.Fatalf("Finish loss: %v", err)
	}
	if fin2.UserWon || fin2.CreditsReward != 30 || fin2.AlloyReward != 2 {
		t.Fatalf("unexpected loss rewards: %+v", fin2)
	}
	if fin2.SeasonStats.Wins != 1 || fin2.SeasonStats.Losses != 1 || fin2.SeasonStats.CurrentWinStreak != 0 ||
		fin2.SeasonStats.BestWinStreak != 1 || fin2.SeasonStats.TotalParries != 4 || fin2.SeasonStats.TotalDamageDealt != 2400 {
		t.Fatalf("unexpected season stats after loss: %+v", fin2.SeasonStats)
	}

	// Verify user_mechas career wins/losses
	var tw, tl int
	if err := sqlDB.QueryRowContext(ctx, `SELECT total_wins, total_losses FROM user_mechas WHERE user_id = ? AND mecha_id = 'valkyrie'`, userID).Scan(&tw, &tl); err != nil {
		t.Fatalf("query user_mechas career: %v", err)
	}
	if tw != 1 || tl != 1 {
		t.Fatalf("expected valkyrie career 1W/1L, got %dW/%dL", tw, tl)
	}
}
