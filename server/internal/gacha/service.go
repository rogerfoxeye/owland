package gacha

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"errors"
	"fmt"
	"math"
	"strings"
	"time"

	"owland/server/internal/auth"
	"owland/server/internal/catalog"
)

var (
	ErrPoolNotFound      = errors.New("GACHA_POOL_NOT_FOUND")
	ErrPoolInactive      = errors.New("GACHA_POOL_INACTIVE")
	ErrPoolRotated       = errors.New("GACHA_POOL_ROTATED")
	ErrInvalidPullCount  = errors.New("GACHA_INVALID_COUNT")
	ErrInvalidCostType   = errors.New("GACHA_INVALID_COST_TYPE")
	ErrInsufficientFunds = errors.New("GACHA_INSUFFICIENT_FUNDS")
)

type PityState struct {
	FirstWeek    FirstWeek `json:"firstWeek"`
	PoolID       string    `json:"poolId"`
	SRPityCount  int       `json:"srPityCount"`
	SSRPityCount int       `json:"ssrPityCount"`
	TotalPulls   int       `json:"totalPulls"`
}

type PoolView struct {
	catalog.GachaPoolDef
	Pity PityState `json:"pity"`
}

type WalletView struct {
	Credits            int `json:"credits"`
	Alloy              int `json:"alloy"`
	Crystals           int `json:"crystals"`
	Tickets            int `json:"tickets"`
	BattleFuel         int `json:"battleFuel"`
	MaxBattleFuel      int `json:"maxBattleFuel"`
	BattleFuelProgress int `json:"battleFuelProgress"`
	QuestionsPerBattle int `json:"questionsPerBattle"`
}

type PullRequest struct {
	RotatesAt      int64  `json:"rotatesAt"`
	PoolID         string `json:"poolId"`
	Count          int    `json:"count"`
	CostType       string `json:"costType"`
	IdempotencyKey string `json:"idempotencyKey"`
}

type PullItemResult struct {
	PullIndex       int    `json:"pullIndex"`
	Rarity          string `json:"rarity"`
	ItemType        string `json:"itemType"`
	RefID           string `json:"refId"`
	Name            string `json:"name"`
	Amount          int    `json:"amount"`
	WasDuplicate    bool   `json:"wasDuplicate"`
	ConvertedShards int    `json:"convertedShards"`
	BonusAlloy      int    `json:"bonusAlloy"`
}

type PullResponse struct {
	PoolID           string           `json:"poolId"`
	BatchID          string           `json:"batchId"`
	IdempotentReplay bool             `json:"idempotentReplay"`
	CostType         string           `json:"costType"`
	CostAmount       int              `json:"costAmount"`
	Items            []PullItemResult `json:"items"`
	Pity             PityState        `json:"pity"`
	Wallet           WalletView       `json:"wallet"`
}

type HistoryEntry struct {
	ID              int64  `json:"id"`
	PoolID          string `json:"poolId"`
	BatchID         string `json:"batchId"`
	PullIndex       int    `json:"pullIndex"`
	Rarity          string `json:"rarity"`
	ItemType        string `json:"itemType"`
	RefID           string `json:"refId"`
	Amount          int    `json:"amount"`
	WasDuplicate    bool   `json:"wasDuplicate"`
	ConvertedShards int    `json:"convertedShards"`
	BonusAlloy      int    `json:"bonusAlloy"`
	CostType        string `json:"costType"`
	CostAmount      int    `json:"costAmount"`
	CreatedAt       int64  `json:"createdAt"`
}

type Service struct {
	sqlDB   *sql.DB
	catalog *catalog.Store
	RNG     RNG
	Now     func() time.Time
}

func NewService(sqlDB *sql.DB, cat *catalog.Store) *Service {
	return &Service{
		sqlDB:   sqlDB,
		catalog: cat,
		RNG:     CryptoRNG{},
		Now:     time.Now,
	}
}

// ListPools 返回全部开放卡池及当前玩家保底进度。
func (s *Service) ListPools(ctx context.Context, user *auth.User) ([]PoolView, WalletView, error) {
	snap := s.catalog.Snapshot()
	now := s.Now()
	first, err := ResolveFirstWeek(ctx, s.sqlDB, snap.GachaPools, user.ID, now.UnixMilli())
	if err != nil {
		return nil, WalletView{}, err
	}
	pityMap := make(map[string]PityState)

	rows, err := s.sqlDB.QueryContext(ctx, `
		SELECT pool_id, sr_pity_count, ssr_pity_count, total_pulls
		FROM gacha_pity
		WHERE user_id = ?
	`, user.ID)
	if err != nil {
		return nil, WalletView{}, fmt.Errorf("query gacha_pity: %w", err)
	}
	for rows.Next() {
		var ps PityState
		if err := rows.Scan(&ps.PoolID, &ps.SRPityCount, &ps.SSRPityCount, &ps.TotalPulls); err != nil {
			rows.Close()
			return nil, WalletView{}, err
		}
		pityMap[ps.PoolID] = ps
	}
	rows.Close()

	views := make([]PoolView, 0, len(snap.GachaPools.Pools))
	for _, p := range snap.GachaPools.WeeklyPools(now).Pools {
		if !p.Active {
			continue
		}
		ps, ok := pityMap[p.ID]
		if !ok {
			ps = PityState{PoolID: p.ID}
		}
		ps.FirstWeek = first
		views = append(views, PoolView{
			GachaPoolDef: p,
			Pity:         ps,
		})
	}

	var w WalletView
	if err := s.sqlDB.QueryRowContext(ctx, `
		SELECT credits, alloy, crystals, tickets, battle_fuel, battle_fuel_progress FROM wallets WHERE user_id = ?
	`, user.ID).Scan(&w.Credits, &w.Alloy, &w.Crystals, &w.Tickets, &w.BattleFuel, &w.BattleFuelProgress); err != nil {
		return nil, WalletView{}, err
	}
	fuelCfg := snap.Progression.Rules.NormalizedBattleFuel()
	w.MaxBattleFuel = fuelCfg.MaxFuel
	w.QuestionsPerBattle = fuelCfg.QuestionsPerBattle
	return views, w, nil
}

// Pull 在 BEGIN IMMEDIATE 事务内原子执行幂等校验、扣费、保底抽卡、重复转碎片与账本落盘。
func (s *Service) Pull(ctx context.Context, user *auth.User, req PullRequest) (*PullResponse, error) {
	poolID := strings.TrimSpace(req.PoolID)
	if poolID == "" {
		return nil, ErrPoolNotFound
	}
	if req.Count != 1 && req.Count != 10 {
		return nil, fmt.Errorf("%w: 仅支持单抽 (1) 或十连 (10)", ErrInvalidPullCount)
	}
	costType := strings.TrimSpace(strings.ToLower(req.CostType))
	if costType == "" {
		costType = "tickets"
	}
	if costType != "tickets" && costType != "crystals" {
		return nil, fmt.Errorf("%w: 仅支持 tickets 或 crystals", ErrInvalidCostType)
	}

	snap := s.catalog.Snapshot()
	pool, ok := snap.PoolByID[poolID]
	if !ok {
		return nil, ErrPoolNotFound
	}
	if !pool.Active {
		return nil, ErrPoolInactive
	}

	batchID := strings.TrimSpace(req.IdempotencyKey)
	if batchID == "" {
		var err error
		batchID, err = randomBatchID()
		if err != nil {
			return nil, err
		}
	}
	if len(batchID) > 96 {
		batchID = batchID[:96]
	}

	entryNameByRef := make(map[string]string, len(pool.Entries))
	for _, e := range pool.Entries {
		entryNameByRef[e.ItemType+":"+e.RefID] = e.Name
	}

	var resp *PullResponse

	err := withImmediateTx(ctx, s.sqlDB, func(conn *sql.Conn) error {
		now := s.Now()
		first, err := firstWeekTx(ctx, conn, snap.GachaPools, user.ID, now.UnixMilli())
		if err != nil {
			return err
		}
		// 1. 幂等重放检测：若 (user_id, batch_id) 已落盘，直接返回原批次结果，绝不双扣！
		existing, existingCostType, existingCostAmount, err := loadExistingBatch(ctx, conn, user.ID, batchID, entryNameByRef)
		if err != nil {
			return err
		}
		if len(existing) > 0 {
			pity, err := loadPity(ctx, conn, user.ID, poolID)
			if err != nil {
				return err
			}
			wallet, err := loadWalletConn(ctx, conn, user.ID)
			if err != nil {
				return err
			}
			fuelCfg := snap.Progression.Rules.NormalizedBattleFuel()
			wallet.MaxBattleFuel = fuelCfg.MaxFuel
			wallet.QuestionsPerBattle = fuelCfg.QuestionsPerBattle
			pity.FirstWeek = first
			resp = &PullResponse{
				PoolID:           poolID,
				BatchID:          batchID,
				IdempotentReplay: true,
				CostType:         existingCostType,
				CostAmount:       existingCostAmount,
				Items:            existing,
				Pity:             pity,
				Wallet:           wallet,
			}
			return nil
		}

		nowMs := now.UnixMilli()
		current := snap.GachaPools.WeeklyPools(now).Pools
		if len(current) == 0 || current[0].ID != poolID {
			return ErrPoolInactive
		}
		pool := current[0]
		if req.RotatesAt != 0 && req.RotatesAt != pool.RotatesAt {
			return ErrPoolRotated
		}
		// 2. 校验钱包余额并原子扣费
		wallet, err := loadWalletConn(ctx, conn, user.ID)
		if err != nil {
			return err
		}
		fuelCfg := snap.Progression.Rules.NormalizedBattleFuel()
		wallet.MaxBattleFuel = fuelCfg.MaxFuel
		wallet.QuestionsPerBattle = fuelCfg.QuestionsPerBattle

		var totalCost int
		if costType == "tickets" {
			totalCost = pool.TicketCost * req.Count
			if wallet.Tickets < totalCost {
				return fmt.Errorf("%w: 核心招募券不足（需要 %d，当前 %d）", ErrInsufficientFunds, totalCost, wallet.Tickets)
			}
			wallet.Tickets -= totalCost
			if _, err := conn.ExecContext(ctx, `
				UPDATE wallets SET tickets = ?, updated_at = ? WHERE user_id = ?
			`, wallet.Tickets, nowMs, user.ID); err != nil {
				return fmt.Errorf("deduct tickets: %w", err)
			}
			if err := insertLedger(ctx, conn, user.ID, "tickets", -totalCost, wallet.Tickets, "gacha_pull", batchID, nowMs); err != nil {
				return err
			}
		} else {
			totalCost = pool.CrystalCost * req.Count
			if wallet.Crystals < totalCost {
				return fmt.Errorf("%w: 晶核不足（需要 %d，当前 %d）", ErrInsufficientFunds, totalCost, wallet.Crystals)
			}
			wallet.Crystals -= totalCost
			if _, err := conn.ExecContext(ctx, `
				UPDATE wallets SET crystals = ?, updated_at = ? WHERE user_id = ?
			`, wallet.Crystals, nowMs, user.ID); err != nil {
				return fmt.Errorf("deduct crystals: %w", err)
			}
			if err := insertLedger(ctx, conn, user.ID, "crystals", -totalCost, wallet.Crystals, "gacha_pull", batchID, nowMs); err != nil {
				return err
			}
		}

		// 3. 读取保底计数
		pity, err := loadPity(ctx, conn, user.ID, poolID)
		if err != nil {
			return err
		}

		// 4. 逐抽执行（10抽SR+保底、30抽软保底+8%/抽、40抽SSR硬保底、重复机体自动转碎片+合金）
		items := make([]PullItemResult, 0, req.Count)
		rng := s.RNG
		if rng == nil {
			rng = CryptoRNG{}
		}

		for i := 1; i <= req.Count; i++ {
			pity.SRPityCount++
			pity.SSRPityCount++
			pity.TotalPulls++

			ssrRate := effectiveSSRRate(pool, pity.SSRPityCount)
			forceMecha := pity.SSRPityCount >= pool.Pity.SSRHardPity || (first.DueAt > 0 && pity.SSRPityCount >= firstLimit)
			srRate := pool.Rates["SR"]

			roll, err := rng.Float64()
			if err != nil {
				return err
			}

			var rarity string
			switch {
			case forceMecha || roll < ssrRate:
				rarity = "SSR"
				pity.SRPityCount = 0
			case pity.SRPityCount >= pool.Pity.SRGuaranteeInterval || roll < ssrRate+srRate:
				rarity = "SR"
				pity.SRPityCount = 0
			default:
				rarity = "R"
			}

			entries := pool.Entries
			if forceMecha {
				entries = nil
				for _, candidate := range pool.Entries {
					if candidate.ItemType == "mecha" && candidate.Rarity == "SSR" {
						entries = append(entries, candidate)
					}
				}
			}
			entry, err := pickWeightedEntry(rng, entries, rarity)
			if err != nil {
				return err
			}
			if entry.Rarity == "SSR" && entry.ItemType == "mecha" {
				pity.SSRPityCount = 0
				if first.DueAt > 0 {
					if _, err := conn.ExecContext(ctx, "UPDATE first_week_ssr SET resolved_at=? WHERE user_id=?", nowMs, user.ID); err != nil {
						return err
					}
					first = FirstWeek{}
				}
			}

			wasDup := false
			convertedShards := 0
			bonusAlloy := 0

			switch entry.ItemType {
			case "mecha":
				var ownedCount int
				if err := conn.QueryRowContext(ctx, `
					SELECT COUNT(1) FROM user_mechas WHERE user_id = ? AND mecha_id = ?
				`, user.ID, entry.RefID).Scan(&ownedCount); err != nil {
					return err
				}
				if ownedCount == 0 {
					if _, err := conn.ExecContext(ctx, `
						INSERT INTO user_mechas (user_id, mecha_id, level, star, shards, chip_slot_1, chip_slot_2, is_equipped, obtained_at, updated_at)
						VALUES (?, ?, 1, 0, 0, '', '', 0, ?, ?)
					`, user.ID, entry.RefID, nowMs, nowMs); err != nil {
						return fmt.Errorf("grant new mecha %s: %w", entry.RefID, err)
					}
				} else {
					wasDup = true
					conv := snap.GachaPools.DuplicateToShards[rarity]
					if conv.Shards <= 0 {
						conv = catalog.DuplicateConvertSpec{Shards: 10, BonusAlloy: 40}
					}
					convertedShards = conv.Shards
					bonusAlloy = conv.BonusAlloy

					var newShards int
					if _, err := conn.ExecContext(ctx, `
						UPDATE user_mechas SET shards = shards + ?, updated_at = ? WHERE user_id = ? AND mecha_id = ?
					`, convertedShards, nowMs, user.ID, entry.RefID); err != nil {
						return fmt.Errorf("convert dup mecha shards: %w", err)
					}
					_ = conn.QueryRowContext(ctx, `
						SELECT shards FROM user_mechas WHERE user_id = ? AND mecha_id = ?
					`, user.ID, entry.RefID).Scan(&newShards)
					if err := insertLedger(ctx, conn, user.ID, "shards", convertedShards, newShards, "gacha_dup_mecha:"+entry.RefID, batchID, nowMs); err != nil {
						return err
					}
					if bonusAlloy > 0 {
						wallet.Alloy += bonusAlloy
						if _, err := conn.ExecContext(ctx, `
							UPDATE wallets SET alloy = ?, updated_at = ? WHERE user_id = ?
						`, wallet.Alloy, nowMs, user.ID); err != nil {
							return err
						}
						if err := insertLedger(ctx, conn, user.ID, "alloy", bonusAlloy, wallet.Alloy, "gacha_dup_alloy", batchID, nowMs); err != nil {
							return err
						}
					}
				}

			case "chip":
				if _, err := conn.ExecContext(ctx, `
					INSERT INTO user_chips (user_id, chip_id, quantity, obtained_at, updated_at)
					VALUES (?, ?, ?, ?, ?)
					ON CONFLICT(user_id, chip_id) DO UPDATE SET
						quantity = quantity + excluded.quantity,
						updated_at = excluded.updated_at
				`, user.ID, entry.RefID, entry.Amount, nowMs, nowMs); err != nil {
					return fmt.Errorf("grant chip %s: %w", entry.RefID, err)
				}

			case "alloy":
				wallet.Alloy += entry.Amount
				if _, err := conn.ExecContext(ctx, `
					UPDATE wallets SET alloy = ?, updated_at = ? WHERE user_id = ?
				`, wallet.Alloy, nowMs, user.ID); err != nil {
					return err
				}
				if err := insertLedger(ctx, conn, user.ID, "alloy", entry.Amount, wallet.Alloy, "gacha_drop", batchID, nowMs); err != nil {
					return err
				}

			case "credits":
				wallet.Credits += entry.Amount
				if _, err := conn.ExecContext(ctx, `
					UPDATE wallets SET credits = ?, updated_at = ? WHERE user_id = ?
				`, wallet.Credits, nowMs, user.ID); err != nil {
					return err
				}
				if err := insertLedger(ctx, conn, user.ID, "credits", entry.Amount, wallet.Credits, "gacha_drop", batchID, nowMs); err != nil {
					return err
				}
			}

			dupInt := 0
			if wasDup {
				dupInt = 1
			}
			perPullCost := 0
			if i == 1 {
				perPullCost = totalCost
			}
			if _, err := conn.ExecContext(ctx, `
				INSERT INTO gacha_logs (
					user_id, pool_id, batch_id, pull_index, rarity, item_type, ref_id, amount,
					was_duplicate, converted_shards, bonus_alloy, cost_type, cost_amount, created_at
				) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
			`,
				user.ID, poolID, batchID, i, rarity, entry.ItemType, entry.RefID, entry.Amount,
				dupInt, convertedShards, bonusAlloy, costType, perPullCost, nowMs,
			); err != nil {
				return fmt.Errorf("insert gacha_log: %w", err)
			}

			items = append(items, PullItemResult{
				PullIndex:       i,
				Rarity:          rarity,
				ItemType:        entry.ItemType,
				RefID:           entry.RefID,
				Name:            entry.Name,
				Amount:          entry.Amount,
				WasDuplicate:    wasDup,
				ConvertedShards: convertedShards,
				BonusAlloy:      bonusAlloy,
			})
		}

		pity.FirstWeek = first
		// 5. 更新 gacha_pity
		if _, err := conn.ExecContext(ctx, `
			INSERT INTO gacha_pity (user_id, pool_id, sr_pity_count, ssr_pity_count, total_pulls, updated_at)
			VALUES (?, ?, ?, ?, ?, ?)
			ON CONFLICT(user_id, pool_id) DO UPDATE SET
				sr_pity_count = excluded.sr_pity_count,
				ssr_pity_count = excluded.ssr_pity_count,
				total_pulls = excluded.total_pulls,
				updated_at = excluded.updated_at
		`, user.ID, poolID, pity.SRPityCount, pity.SSRPityCount, pity.TotalPulls, nowMs); err != nil {
			return fmt.Errorf("upsert gacha_pity: %w", err)
		}

		resp = &PullResponse{
			PoolID:           poolID,
			BatchID:          batchID,
			IdempotentReplay: false,
			CostType:         costType,
			CostAmount:       totalCost,
			Items:            items,
			Pity:             pity,
			Wallet:           wallet,
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	return resp, nil
}

// History 查询玩家最近抽卡流水记录。
func (s *Service) History(ctx context.Context, user *auth.User, limit int) ([]HistoryEntry, error) {
	if limit <= 0 || limit > 100 {
		limit = 50
	}
	rows, err := s.sqlDB.QueryContext(ctx, `
		SELECT id, pool_id, batch_id, pull_index, rarity, item_type, ref_id, amount,
			was_duplicate, converted_shards, bonus_alloy, cost_type, cost_amount, created_at
		FROM gacha_logs
		WHERE user_id = ?
		ORDER BY id DESC
		LIMIT ?
	`, user.ID, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make([]HistoryEntry, 0, limit)
	for rows.Next() {
		var h HistoryEntry
		var dupInt int
		if err := rows.Scan(
			&h.ID, &h.PoolID, &h.BatchID, &h.PullIndex, &h.Rarity, &h.ItemType, &h.RefID, &h.Amount,
			&dupInt, &h.ConvertedShards, &h.BonusAlloy, &h.CostType, &h.CostAmount, &h.CreatedAt,
		); err != nil {
			return nil, err
		}
		h.WasDuplicate = dupInt == 1
		out = append(out, h)
	}
	return out, rows.Err()
}

// effectiveSSRRate 计算当前抽次下的 SSR 概率（第 30 抽起每抽 +8% 软保底，第 40 抽 100% 硬保底）。
func effectiveSSRRate(pool catalog.GachaPoolDef, ssrPityCount int) float64 {
	if ssrPityCount >= pool.Pity.SSRHardPity {
		return 1.0
	}
	base := pool.Rates["SSR"]
	if ssrPityCount >= pool.Pity.SSRSoftPityStart {
		steps := ssrPityCount - pool.Pity.SSRSoftPityStart + 1
		return math.Min(1.0, base+float64(steps)*pool.Pity.SSRSoftPityStepRate)
	}
	return base
}

func withImmediateTx(ctx context.Context, sqlDB *sql.DB, fn func(conn *sql.Conn) error) error {
	conn, err := sqlDB.Conn(ctx)
	if err != nil {
		return fmt.Errorf("acquire sqlite conn: %w", err)
	}
	defer conn.Close()

	if _, err := conn.ExecContext(ctx, "BEGIN IMMEDIATE"); err != nil {
		return fmt.Errorf("begin immediate tx: %w", err)
	}
	if err := fn(conn); err != nil {
		_, _ = conn.ExecContext(context.Background(), "ROLLBACK")
		return err
	}
	if _, err := conn.ExecContext(ctx, "COMMIT"); err != nil {
		_, _ = conn.ExecContext(context.Background(), "ROLLBACK")
		return fmt.Errorf("commit immediate tx: %w", err)
	}
	return nil
}

func loadExistingBatch(
	ctx context.Context,
	conn *sql.Conn,
	userID int64,
	batchID string,
	nameLookup map[string]string,
) ([]PullItemResult, string, int, error) {
	rows, err := conn.QueryContext(ctx, `
		SELECT pull_index, rarity, item_type, ref_id, amount, was_duplicate, converted_shards, bonus_alloy, cost_type, cost_amount
		FROM gacha_logs
		WHERE user_id = ? AND batch_id = ?
		ORDER BY pull_index ASC
	`, userID, batchID)
	if err != nil {
		return nil, "", 0, err
	}
	defer rows.Close()

	var items []PullItemResult
	var costType string
	totalCost := 0
	for rows.Next() {
		var it PullItemResult
		var dupInt int
		var ct string
		var ca int
		if err := rows.Scan(
			&it.PullIndex, &it.Rarity, &it.ItemType, &it.RefID, &it.Amount,
			&dupInt, &it.ConvertedShards, &it.BonusAlloy, &ct, &ca,
		); err != nil {
			return nil, "", 0, err
		}
		it.WasDuplicate = dupInt == 1
		if n, ok := nameLookup[it.ItemType+":"+it.RefID]; ok {
			it.Name = n
		} else {
			it.Name = it.RefID
		}
		if costType == "" {
			costType = ct
		}
		totalCost += ca
		items = append(items, it)
	}
	return items, costType, totalCost, rows.Err()
}

func loadPity(ctx context.Context, conn *sql.Conn, userID int64, poolID string) (PityState, error) {
	ps := PityState{PoolID: poolID}
	err := conn.QueryRowContext(ctx, `
		SELECT sr_pity_count, ssr_pity_count, total_pulls
		FROM gacha_pity
		WHERE user_id = ? AND pool_id = ?
	`, userID, poolID).Scan(&ps.SRPityCount, &ps.SSRPityCount, &ps.TotalPulls)
	if err == sql.ErrNoRows {
		return ps, nil
	}
	return ps, err
}

func loadWalletConn(ctx context.Context, conn *sql.Conn, userID int64) (WalletView, error) {
	var w WalletView
	if err := conn.QueryRowContext(ctx, `
		SELECT credits, alloy, crystals, tickets, battle_fuel, battle_fuel_progress FROM wallets WHERE user_id = ?
	`, userID).Scan(&w.Credits, &w.Alloy, &w.Crystals, &w.Tickets, &w.BattleFuel, &w.BattleFuelProgress); err != nil {
		return WalletView{}, err
	}
	return w, nil
}

func insertLedger(ctx context.Context, conn *sql.Conn, userID int64, currency string, delta, after int, reason, refID string, nowMs int64) error {
	_, err := conn.ExecContext(ctx, `
		INSERT INTO currency_ledger (user_id, currency, delta, balance_after, reason, ref_id, created_at)
		VALUES (?, ?, ?, ?, ?, ?, ?)
	`, userID, currency, delta, after, reason, refID, nowMs)
	return err
}

func randomBatchID() (string, error) {
	b := make([]byte, 12)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	return "pull_" + hex.EncodeToString(b), nil
}
