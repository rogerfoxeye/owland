package roster

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"owland/server/internal/catalog"
	"owland/server/internal/progression"
)

var (
	ErrInvalidInput  = errors.New("输入参数不合法")
	ErrMechaNotFound = errors.New("机甲配置不存在")
	ErrMechaNotOwned = errors.New("尚未拥有该机甲，无法设为出战机甲")
)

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

type MechaBagItem struct {
	MechaID         string                      `json:"mechaId"`
	DisplayName     string                      `json:"displayName"`
	Codename        string                      `json:"codename"`
	Archetype       string                      `json:"archetype"`
	RoleSummary     string                      `json:"roleSummary"`
	ThemeCSS        json.RawMessage             `json:"themeCss,omitempty"`
	Owned           bool                        `json:"owned"`
	IsActive        bool                        `json:"isActive"`
	Level           int                         `json:"level"`
	Star            int                         `json:"star"`
	Shards          int                         `json:"shards"`
	ChipSlot1       string                      `json:"chipSlot1"`
	ChipSlot2       string                      `json:"chipSlot2"`
	TotalWins       int                         `json:"totalWins"`
	TotalLosses     int                         `json:"totalLosses"`
	BaseStats       progression.BaseMechaStats  `json:"baseStats"`
	CombatModifiers progression.CombatModifiers `json:"combatModifiers"`
	ComputedStats   progression.ComputedStats   `json:"computedStats"`
}

type ChipBagItem struct {
	ChipID         string          `json:"chipId"`
	Quantity       int             `json:"quantity"`
	EquippedCount  int             `json:"equippedCount"`
	AvailableCount int             `json:"availableCount"`
	Def            catalog.ChipDef `json:"def"`
}

type BagResponse struct {
	Wallet        WalletView               `json:"wallet"`
	ActiveMechaID string                   `json:"activeMechaId"`
	Rules         catalog.ProgressionRules `json:"rules"`
	Mechas        []MechaBagItem           `json:"mechas"`
	Chips         []ChipBagItem            `json:"chips"`
	ChipCatalog   []catalog.ChipDef        `json:"chipCatalog"`
}

type SelectActiveResponse struct {
	ActiveMechaID string       `json:"activeMechaId"`
	Mecha         MechaBagItem `json:"mecha"`
}

type Service struct {
	sqlDB   *sql.DB
	catalog *catalog.Store
	Now     func() time.Time
}

func NewService(sqlDB *sql.DB, cat *catalog.Store) *Service {
	_ = EnsureSchema(context.Background(), sqlDB)
	return &Service{
		sqlDB:   sqlDB,
		catalog: cat,
		Now:     time.Now,
	}
}

// EnsureSchema 幂等补齐 users.active_mecha_id 与 user_mechas.total_wins / total_losses 列。
func EnsureSchema(ctx context.Context, sqlDB *sql.DB) error {
	if sqlDB == nil {
		return nil
	}
	cols := []struct {
		table string
		col   string
		ddl   string
	}{
		{"users", "active_mecha_id", "ALTER TABLE users ADD COLUMN active_mecha_id TEXT NOT NULL DEFAULT ''"},
		{"user_mechas", "total_wins", "ALTER TABLE user_mechas ADD COLUMN total_wins INTEGER NOT NULL DEFAULT 0"},
		{"user_mechas", "total_losses", "ALTER TABLE user_mechas ADD COLUMN total_losses INTEGER NOT NULL DEFAULT 0"},
	}
	for _, c := range cols {
		has, err := tableHasColumn(ctx, sqlDB, c.table, c.col)
		if err != nil {
			return err
		}
		if !has {
			if _, err := sqlDB.ExecContext(ctx, c.ddl); err != nil {
				return fmt.Errorf("add column %s.%s: %w", c.table, c.col, err)
			}
		}
	}
	return nil
}

type rawCatalogMecha struct {
	ID          string                     `json:"id"`
	DisplayName string                     `json:"displayName"`
	Codename    string                     `json:"codename"`
	Archetype   string                     `json:"archetype"`
	RoleSummary string                     `json:"roleSummary"`
	Stats       progression.BaseMechaStats `json:"stats"`
	ThemeCSS    json.RawMessage            `json:"themeCss"`
}

type ownedMechaRow struct {
	MechaID     string
	Level       int
	Star        int
	Shards      int
	ChipSlot1   string
	ChipSlot2   string
	IsEquipped  bool
	TotalWins   int
	TotalLosses int
}

// GetBag 返回玩家钱包、全部机甲（含已拥有与未拥有预览及真实计算全属性）、芯片背包与当前出战机甲。
func (s *Service) GetBag(ctx context.Context, userID int64) (*BagResponse, error) {
	snap := s.catalog.Snapshot()
	prog := snap.Progression

	var wallet WalletView
	if err := s.sqlDB.QueryRowContext(ctx, `
		SELECT credits, alloy, crystals, tickets, battle_fuel, battle_fuel_progress FROM wallets WHERE user_id = ?
	`, userID).Scan(&wallet.Credits, &wallet.Alloy, &wallet.Crystals, &wallet.Tickets, &wallet.BattleFuel, &wallet.BattleFuelProgress); err != nil {
		return nil, fmt.Errorf("query wallet: %w", err)
	}
	fuelCfg := prog.Rules.NormalizedBattleFuel()
	wallet.MaxBattleFuel = fuelCfg.MaxFuel
	wallet.QuestionsPerBattle = fuelCfg.QuestionsPerBattle

	var activeMechaID string
	if err := s.sqlDB.QueryRowContext(ctx, `
		SELECT active_mecha_id FROM users WHERE id = ?
	`, userID).Scan(&activeMechaID); err != nil {
		return nil, fmt.Errorf("query user active_mecha_id: %w", err)
	}

	rows, err := s.sqlDB.QueryContext(ctx, `
		SELECT mecha_id, level, star, shards, chip_slot_1, chip_slot_2, is_equipped, total_wins, total_losses
		FROM user_mechas
		WHERE user_id = ?
	`, userID)
	if err != nil {
		return nil, fmt.Errorf("query user_mechas: %w", err)
	}
	defer rows.Close()

	ownedMap := make(map[string]ownedMechaRow)
	equippedChipCounts := make(map[string]int)
	equippedMechaID := ""
	firstOwnedID := ""

	for rows.Next() {
		var r ownedMechaRow
		var eqInt int
		if err := rows.Scan(&r.MechaID, &r.Level, &r.Star, &r.Shards, &r.ChipSlot1, &r.ChipSlot2, &eqInt, &r.TotalWins, &r.TotalLosses); err != nil {
			return nil, fmt.Errorf("scan user_mechas: %w", err)
		}
		r.IsEquipped = eqInt == 1
		ownedMap[r.MechaID] = r
		if firstOwnedID == "" {
			firstOwnedID = r.MechaID
		}
		if r.IsEquipped && equippedMechaID == "" {
			equippedMechaID = r.MechaID
		}
		if r.ChipSlot1 != "" {
			equippedChipCounts[r.ChipSlot1]++
		}
		if r.ChipSlot2 != "" {
			equippedChipCounts[r.ChipSlot2]++
		}
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate user_mechas: %w", err)
	}

	if activeMechaID == "" || ownedMap[activeMechaID].MechaID == "" {
		if equippedMechaID != "" {
			activeMechaID = equippedMechaID
		} else if firstOwnedID != "" {
			activeMechaID = firstOwnedID
		} else {
			activeMechaID = prog.StarterKit.MechaID
		}
	}

	mechaOrder := snap.Mechas.Order
	if len(mechaOrder) == 0 {
		for id := range snap.Mechas.Mechas {
			mechaOrder = append(mechaOrder, id)
		}
	}

	mechas := make([]MechaBagItem, 0, len(mechaOrder))
	for _, mid := range mechaOrder {
		raw, ok := snap.Mechas.Mechas[mid]
		if !ok {
			continue
		}
		var meta rawCatalogMecha
		_ = json.Unmarshal(raw, &meta)
		if meta.ID == "" {
			meta.ID = mid
		}

		ownedRow, owned := ownedMap[mid]
		level := 1
		star := 0
		shards := 0
		chip1 := ""
		chip2 := ""
		totalWins := 0
		totalLosses := 0
		if owned {
			level = ownedRow.Level
			star = ownedRow.Star
			shards = ownedRow.Shards
			chip1 = ownedRow.ChipSlot1
			chip2 = ownedRow.ChipSlot2
			totalWins = ownedRow.TotalWins
			totalLosses = ownedRow.TotalLosses
		}

		mods := progression.ComputeCombatModifiers(prog, level, star, []string{chip1, chip2})
		computed := progression.ApplyModifiersToBaseStats(meta.Stats, mods)

		mechas = append(mechas, MechaBagItem{
			MechaID:         mid,
			DisplayName:     meta.DisplayName,
			Codename:        meta.Codename,
			Archetype:       meta.Archetype,
			RoleSummary:     meta.RoleSummary,
			ThemeCSS:        meta.ThemeCSS,
			Owned:           owned,
			IsActive:        owned && mid == activeMechaID,
			Level:           level,
			Star:            star,
			Shards:          shards,
			ChipSlot1:       chip1,
			ChipSlot2:       chip2,
			TotalWins:       totalWins,
			TotalLosses:     totalLosses,
			BaseStats:       meta.Stats,
			CombatModifiers: mods,
			ComputedStats:   computed,
		})
	}

	chipRows, err := s.sqlDB.QueryContext(ctx, `
		SELECT chip_id, quantity FROM user_chips WHERE user_id = ? AND quantity > 0 ORDER BY obtained_at ASC
	`, userID)
	if err != nil {
		return nil, fmt.Errorf("query user_chips: %w", err)
	}
	defer chipRows.Close()

	chips := make([]ChipBagItem, 0)
	for chipRows.Next() {
		var cid string
		var qty int
		if err := chipRows.Scan(&cid, &qty); err != nil {
			return nil, fmt.Errorf("scan user_chips: %w", err)
		}
		def, ok := snap.ChipByID[cid]
		if !ok {
			def = catalog.ChipDef{ID: cid, Name: cid}
		}
		eqCnt := equippedChipCounts[cid]
		avail := qty - eqCnt
		if avail < 0 {
			avail = 0
		}
		chips = append(chips, ChipBagItem{
			ChipID:         cid,
			Quantity:       qty,
			EquippedCount:  eqCnt,
			AvailableCount: avail,
			Def:            def,
		})
	}
	if err := chipRows.Err(); err != nil {
		return nil, fmt.Errorf("iterate user_chips: %w", err)
	}

	return &BagResponse{
		Wallet:        wallet,
		ActiveMechaID: activeMechaID,
		Rules:         prog.Rules,
		Mechas:        mechas,
		Chips:         chips,
		ChipCatalog:   prog.Chips.Catalog,
	}, nil
}

// SelectActive 校验玩家已拥有该机甲，原子同步更新 users.active_mecha_id 与 user_mechas.is_equipped。
func (s *Service) SelectActive(ctx context.Context, userID int64, mechaID string) (*SelectActiveResponse, error) {
	if err := EnsureSchema(ctx, s.sqlDB); err != nil {
		return nil, err
	}
	mechaID = strings.TrimSpace(mechaID)
	if mechaID == "" {
		return nil, fmt.Errorf("%w: 缺少机甲 ID", ErrInvalidInput)
	}

	snap := s.catalog.Snapshot()
	if _, ok := snap.Mechas.Mechas[mechaID]; !ok {
		return nil, fmt.Errorf("%w: %s", ErrMechaNotFound, mechaID)
	}

	nowMs := s.Now().UnixMilli()
	tx, err := s.sqlDB.BeginTx(ctx, nil)
	if err != nil {
		return nil, fmt.Errorf("begin select active tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	var exists int
	if err := tx.QueryRowContext(ctx, `
		SELECT COUNT(1) FROM user_mechas WHERE user_id = ? AND mecha_id = ?
	`, userID, mechaID).Scan(&exists); err != nil {
		return nil, fmt.Errorf("check mecha ownership: %w", err)
	}
	if exists == 0 {
		return nil, ErrMechaNotOwned
	}

	if _, err := tx.ExecContext(ctx, `
		UPDATE user_mechas
		SET is_equipped = CASE WHEN mecha_id = ? THEN 1 ELSE 0 END,
		    updated_at = ?
		WHERE user_id = ?
	`, mechaID, nowMs, userID); err != nil {
		return nil, fmt.Errorf("update user_mechas is_equipped: %w", err)
	}

	if _, err := tx.ExecContext(ctx, `
		UPDATE users SET active_mecha_id = ?, updated_at = ? WHERE id = ?
	`, mechaID, nowMs, userID); err != nil {
		return nil, fmt.Errorf("update users.active_mecha_id: %w", err)
	}

	if err := tx.Commit(); err != nil {
		return nil, fmt.Errorf("commit select active tx: %w", err)
	}

	bag, err := s.GetBag(ctx, userID)
	if err != nil {
		return nil, err
	}
	var selected MechaBagItem
	for _, m := range bag.Mechas {
		if m.MechaID == mechaID {
			selected = m
			break
		}
	}
	return &SelectActiveResponse{
		ActiveMechaID: mechaID,
		Mecha:         selected,
	}, nil
}

func tableHasColumn(ctx context.Context, sqlDB *sql.DB, table, column string) (bool, error) {
	rows, err := sqlDB.QueryContext(ctx, fmt.Sprintf("PRAGMA table_info(%s)", table))
	if err != nil {
		return false, fmt.Errorf("pragma table_info(%s): %w", table, err)
	}
	defer rows.Close()
	for rows.Next() {
		var cid int
		var name, colType string
		var notNull, pk int
		var dflt sql.NullString
		if err := rows.Scan(&cid, &name, &colType, &notNull, &dflt, &pk); err != nil {
			return false, err
		}
		if strings.EqualFold(name, column) {
			return true, nil
		}
	}
	return false, rows.Err()
}
