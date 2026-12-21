package progression

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"strings"
	"time"

	"owland/server/internal/catalog"
)

var (
	ErrInvalidInput       = errors.New("输入参数不合法")
	ErrMechaNotOwned      = errors.New("尚未拥有该机甲")
	ErrMaxLevelReached    = errors.New("该机甲已达到最高等级")
	ErrMaxStarReached     = errors.New("该机甲已达到最高星级")
	ErrInsufficientFunds  = errors.New("信用点或强化合金不足")
	ErrInsufficientShards = errors.New("机甲碎片不足")
	ErrSlotLocked         = errors.New("该芯片槽位尚未解锁")
	ErrChipNotFound       = errors.New("芯片配置不存在")
	ErrChipNotOwned       = errors.New("背包中暂无可用该芯片")
	ErrDuplicateChipSlot  = errors.New("同一机甲不能在两个槽位装备相同芯片")
)

// CombatModifiers 表示单台机甲经等级、星级与已装备芯片计算后的 100% 全属性战斗倍率。
type CombatModifiers struct {
	Level            int      `json:"level"`
	Star             int      `json:"star"`
	EquippedChips    []string `json:"equippedChips"`
	HPMult           float64  `json:"hpMult"`
	ShieldMult       float64  `json:"shieldMult"`
	DamageMult       float64  `json:"damageMult"`
	SkillMult        float64  `json:"skillMult"`
	MoveSpeedMult    float64  `json:"moveSpeedMult"`
	EnergyRegenBonus float64  `json:"energyRegenBonus"`
	CritBonus        float64  `json:"critBonus"`
	PowerScore       int      `json:"powerScore"`
}

// BaseMechaStats 是从 data/mechas.json 提取的基础白值，供计算真实全属性。
type BaseMechaStats struct {
	MaxHP           float64 `json:"maxHp"`
	MaxShield       float64 `json:"maxShield"`
	ShieldRegenRate float64 `json:"shieldRegenRate"`
	MoveSpeed       float64 `json:"moveSpeed"`
	CritChance      float64 `json:"critChance"`
}

// ComputedStats 是将 CombatModifiers 应用到基础白值后的最终实战面板属性。
type ComputedStats struct {
	MaxHP            int     `json:"maxHp"`
	MaxShield        int     `json:"maxShield"`
	ShieldRegenRate  float64 `json:"shieldRegenRate"`
	MoveSpeed        float64 `json:"moveSpeed"`
	HPMult           float64 `json:"hpMult"`
	ShieldMult       float64 `json:"shieldMult"`
	DamageMult       float64 `json:"damageMult"`
	SkillMult        float64 `json:"skillMult"`
	MoveSpeedMult    float64 `json:"moveSpeedMult"`
	EnergyRegenBonus float64 `json:"energyRegenBonus"`
	CritChance       float64 `json:"critChance"`
	CritBonus        float64 `json:"critBonus"`
	PowerScore       int     `json:"powerScore"`
}

// WalletSnapshot 返回操作后的玩家资产钱包余额。
type WalletSnapshot struct {
	Credits            int `json:"credits"`
	Alloy              int `json:"alloy"`
	Crystals           int `json:"crystals"`
	Tickets            int `json:"tickets"`
	BattleFuel         int `json:"battleFuel"`
	MaxBattleFuel      int `json:"maxBattleFuel"`
	BattleFuelProgress int `json:"battleFuelProgress"`
	QuestionsPerBattle int `json:"questionsPerBattle"`
}

// MechaStateSnapshot 返回操作后的单台机甲养成快照。
type MechaStateSnapshot struct {
	MechaID         string          `json:"mechaId"`
	Level           int             `json:"level"`
	Star            int             `json:"star"`
	Shards          int             `json:"shards"`
	ChipSlot1       string          `json:"chipSlot1"`
	ChipSlot2       string          `json:"chipSlot2"`
	IsEquipped      bool            `json:"isEquipped"`
	CombatModifiers CombatModifiers `json:"combatModifiers"`
}

type UpgradeRequest struct {
	TargetLevels int `json:"targetLevels"`
}

type UpgradeResult struct {
	Mecha        MechaStateSnapshot `json:"mecha"`
	FromLevel    int                `json:"fromLevel"`
	ToLevel      int                `json:"toLevel"`
	CreditsSpent int                `json:"creditsSpent"`
	AlloySpent   int                `json:"alloySpent"`
	Wallet       WalletSnapshot     `json:"wallet"`
}

type StarUpResult struct {
	Mecha        MechaStateSnapshot `json:"mecha"`
	FromStar     int                `json:"fromStar"`
	ToStar       int                `json:"toStar"`
	ShardsSpent  int                `json:"shardsSpent"`
	CreditsSpent int                `json:"creditsSpent"`
	Wallet       WalletSnapshot     `json:"wallet"`
}

type EquipChipRequest struct {
	Slot   int    `json:"slot"`
	ChipID string `json:"chipId"`
}

type EquipChipResult struct {
	Mecha       MechaStateSnapshot `json:"mecha"`
	Slot        int                `json:"slot"`
	PreviousID  string             `json:"previousChipId"`
	CurrentID   string             `json:"currentChipId"`
}

// ComputeCombatModifiers 纯函数：按 data/progression.json 精确计算 100% 全属性战斗倍率。
// 任意局（含匹配/天梯/自由观战）均完整生效。
func ComputeCombatModifiers(
	prog *catalog.ProgressionFile,
	level int,
	star int,
	equippedChips []string,
) CombatModifiers {
	minLv := 1
	maxLv := 30
	minStar := 0
	maxStar := 5
	if prog != nil {
		if prog.Leveling.MinLevel > 0 {
			minLv = prog.Leveling.MinLevel
		}
		if prog.Leveling.MaxLevel >= minLv {
			maxLv = prog.Leveling.MaxLevel
		}
		minStar = prog.StarUp.MinStar
		if prog.StarUp.MaxStar >= minStar {
			maxStar = prog.StarUp.MaxStar
		}
	}

	lv := clampInt(level, minLv, maxLv)
	st := clampInt(star, minStar, maxStar)

	var hpPct, shieldPct, damagePct, moveSpeedPct, energyBonus, critBonus float64
	if prog != nil {
		lvDelta := float64(lv - minLv)
		hpPct += lvDelta * prog.Leveling.HPPctPerLevel
		shieldPct += lvDelta * prog.Leveling.ShieldPctPerLevel
		damagePct += lvDelta * prog.Leveling.DamagePctPerLevel
		moveSpeedPct += lvDelta * prog.Leveling.MoveSpeedPctPerLevel

		if st > 0 {
			for _, tier := range prog.StarUp.Tiers {
				if tier.ToStar == st {
					hpPct += tier.HPPct
					shieldPct += tier.ShieldPct
					damagePct += tier.DamagePct
					energyBonus += tier.EnergyGainPct
					break
				}
			}
		}
	}

	chipByID := make(map[string]catalog.ChipDef)
	if prog != nil {
		for _, c := range prog.Chips.Catalog {
			chipByID[c.ID] = c
		}
	}

	cleanChips := make([]string, 0, len(equippedChips))
	for _, rawID := range equippedChips {
		cid := strings.TrimSpace(rawID)
		if cid == "" {
			continue
		}
		cleanChips = append(cleanChips, cid)
		if def, ok := chipByID[cid]; ok {
			hpPct += def.HPPct
			shieldPct += def.ShieldPct
			damagePct += def.DamagePct
			moveSpeedPct += def.MoveSpeedPct
			energyBonus += def.EnergyGainPct
			critBonus += def.CritChanceAdd
		}
	}

	hpMult := round6(1.0 + hpPct)
	shieldMult := round6(1.0 + shieldPct)
	damageMult := round6(1.0 + damagePct)
	skillMult := round6(1.0 + damagePct)
	moveSpeedMult := round6(1.0 + moveSpeedPct)
	energyBonus = round6(energyBonus)
	critBonus = round6(critBonus)

	powerScore := int(math.Round(
		1000.0 * (0.30*hpMult + 0.22*shieldMult + 0.32*damageMult + 0.08*moveSpeedMult + 0.08*(1.0+energyBonus+critBonus)),
	))

	return CombatModifiers{
		Level:            lv,
		Star:             st,
		EquippedChips:    cleanChips,
		HPMult:           hpMult,
		ShieldMult:       shieldMult,
		DamageMult:       damageMult,
		SkillMult:        skillMult,
		MoveSpeedMult:    moveSpeedMult,
		EnergyRegenBonus: energyBonus,
		CritBonus:        critBonus,
		PowerScore:       powerScore,
	}
}

// ApplyModifiersToBaseStats 将 CombatModifiers 应用到单台机甲基础白值上，产出真实全属性面板。
func ApplyModifiersToBaseStats(base BaseMechaStats, mod CombatModifiers) ComputedStats {
	return ComputedStats{
		MaxHP:            int(math.Round(base.MaxHP * mod.HPMult)),
		MaxShield:        int(math.Round(base.MaxShield * mod.ShieldMult)),
		ShieldRegenRate:  round2(base.ShieldRegenRate * mod.ShieldMult),
		MoveSpeed:        round2(base.MoveSpeed * mod.MoveSpeedMult),
		HPMult:           mod.HPMult,
		ShieldMult:       mod.ShieldMult,
		DamageMult:       mod.DamageMult,
		SkillMult:        mod.SkillMult,
		MoveSpeedMult:    mod.MoveSpeedMult,
		EnergyRegenBonus: mod.EnergyRegenBonus,
		CritChance:       round6(base.CritChance + mod.CritBonus),
		CritBonus:        mod.CritBonus,
		PowerScore:       mod.PowerScore,
	}
}

// Service 提供机甲升级、升星与 2 槽芯片装卸的原子事务能力。
type Service struct {
	sqlDB   *sql.DB
	catalog *catalog.Store
	Now     func() time.Time
}

func NewService(sqlDB *sql.DB, cat *catalog.Store) *Service {
	return &Service{
		sqlDB:   sqlDB,
		catalog: cat,
		Now:     time.Now,
	}
}

// Upgrade 原子消耗 credits + alloy 为指定机甲提升 targetLevels 级（默认 1 级），写 upgrade_logs 与 currency_ledger。
func (s *Service) Upgrade(ctx context.Context, userID int64, mechaID string, targetLevels int) (*UpgradeResult, error) {
	mechaID = strings.TrimSpace(mechaID)
	if mechaID == "" {
		return nil, fmt.Errorf("%w: 缺少机甲 ID", ErrInvalidInput)
	}
	if targetLevels == 0 {
		targetLevels = 1
	}
	if targetLevels < 1 {
		return nil, fmt.Errorf("%w: targetLevels 必须为正整数", ErrInvalidInput)
	}

	snap := s.catalog.Snapshot()
	prog := snap.Progression
	maxLv := prog.Leveling.MaxLevel

	costByLevel := make(map[int]catalog.LevelCostEntry, len(prog.Leveling.Costs))
	for _, entry := range prog.Leveling.Costs {
		costByLevel[entry.ToLevel] = entry
	}

	nowMs := s.Now().UnixMilli()
	tx, err := s.sqlDB.BeginTx(ctx, nil)
	if err != nil {
		return nil, fmt.Errorf("begin upgrade tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	var curLevel, curStar, curShards, isEq int
	var chip1, chip2 string
	err = tx.QueryRowContext(ctx, `
		SELECT level, star, shards, chip_slot_1, chip_slot_2, is_equipped
		FROM user_mechas
		WHERE user_id = ? AND mecha_id = ?
	`, userID, mechaID).Scan(&curLevel, &curStar, &curShards, &chip1, &chip2, &isEq)
	if err == sql.ErrNoRows {
		return nil, ErrMechaNotOwned
	}
	if err != nil {
		return nil, fmt.Errorf("query user_mecha: %w", err)
	}

	if curLevel >= maxLv {
		return nil, ErrMaxLevelReached
	}
	newLevel := curLevel + targetLevels
	if newLevel > maxLv {
		return nil, fmt.Errorf("%w: 目标等级 %d 超出上限 %d", ErrInvalidInput, newLevel, maxLv)
	}

	totalCredits := 0
	totalAlloy := 0
	for lv := curLevel + 1; lv <= newLevel; lv++ {
		c, ok := costByLevel[lv]
		if !ok {
			return nil, fmt.Errorf("未找到升至 Lv.%d 的消耗配置", lv)
		}
		totalCredits += c.Credits
		totalAlloy += c.Alloy
	}

	var w WalletSnapshot
	if err := tx.QueryRowContext(ctx, `
		SELECT credits, alloy, crystals, tickets, battle_fuel, battle_fuel_progress FROM wallets WHERE user_id = ?
	`, userID).Scan(&w.Credits, &w.Alloy, &w.Crystals, &w.Tickets, &w.BattleFuel, &w.BattleFuelProgress); err != nil {
		return nil, fmt.Errorf("query wallet: %w", err)
	}
	fuelCfg := prog.Rules.NormalizedBattleFuel()
	w.MaxBattleFuel = fuelCfg.MaxFuel
	w.QuestionsPerBattle = fuelCfg.QuestionsPerBattle
	if w.Credits < totalCredits || w.Alloy < totalAlloy {
		return nil, fmt.Errorf("%w: 需要 %d 信用点与 %d 强化合金", ErrInsufficientFunds, totalCredits, totalAlloy)
	}

	w.Credits -= totalCredits
	w.Alloy -= totalAlloy

	if _, err := tx.ExecContext(ctx, `
		UPDATE wallets SET credits = ?, alloy = ?, updated_at = ? WHERE user_id = ?
	`, w.Credits, w.Alloy, nowMs, userID); err != nil {
		return nil, fmt.Errorf("deduct wallet for upgrade: %w", err)
	}

	if _, err := tx.ExecContext(ctx, `
		UPDATE user_mechas SET level = ?, updated_at = ? WHERE user_id = ? AND mecha_id = ?
	`, newLevel, nowMs, userID, mechaID); err != nil {
		return nil, fmt.Errorf("update mecha level: %w", err)
	}

	detailBytes, _ := json.Marshal(map[string]any{
		"targetLevels": targetLevels,
		"fromLevel":    curLevel,
		"toLevel":      newLevel,
	})
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO upgrade_logs (user_id, mecha_id, action_type, from_value, to_value, credits_spent, alloy_spent, shards_spent, detail_json, created_at)
		VALUES (?, ?, 'upgrade', ?, ?, ?, ?, 0, ?, ?)
	`, userID, mechaID, fmt.Sprintf("%d", curLevel), fmt.Sprintf("%d", newLevel), totalCredits, totalAlloy, string(detailBytes), nowMs); err != nil {
		return nil, fmt.Errorf("insert upgrade log: %w", err)
	}

	refID := fmt.Sprintf("upgrade:%s:%d->%d", mechaID, curLevel, newLevel)
	if totalCredits > 0 {
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO currency_ledger (user_id, currency, delta, balance_after, reason, ref_id, created_at)
			VALUES (?, 'credits', ?, ?, 'mecha_upgrade', ?, ?)
		`, userID, -totalCredits, w.Credits, refID, nowMs); err != nil {
			return nil, fmt.Errorf("insert credits ledger: %w", err)
		}
	}
	if totalAlloy > 0 {
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO currency_ledger (user_id, currency, delta, balance_after, reason, ref_id, created_at)
			VALUES (?, 'alloy', ?, ?, 'mecha_upgrade', ?, ?)
		`, userID, -totalAlloy, w.Alloy, refID, nowMs); err != nil {
			return nil, fmt.Errorf("insert alloy ledger: %w", err)
		}
	}

	if err := tx.Commit(); err != nil {
		return nil, fmt.Errorf("commit upgrade tx: %w", err)
	}

	mods := ComputeCombatModifiers(prog, newLevel, curStar, []string{chip1, chip2})
	return &UpgradeResult{
		Mecha: MechaStateSnapshot{
			MechaID:         mechaID,
			Level:           newLevel,
			Star:            curStar,
			Shards:          curShards,
			ChipSlot1:       chip1,
			ChipSlot2:       chip2,
			IsEquipped:      isEq == 1,
			CombatModifiers: mods,
		},
		FromLevel:    curLevel,
		ToLevel:      newLevel,
		CreditsSpent: totalCredits,
		AlloySpent:   totalAlloy,
		Wallet:       w,
	}, nil
}

// StarUp 原子消耗 shards + credits 为机甲升星（0★ -> 5★），写 upgrade_logs 与 currency_ledger。
func (s *Service) StarUp(ctx context.Context, userID int64, mechaID string) (*StarUpResult, error) {
	mechaID = strings.TrimSpace(mechaID)
	if mechaID == "" {
		return nil, fmt.Errorf("%w: 缺少机甲 ID", ErrInvalidInput)
	}

	snap := s.catalog.Snapshot()
	prog := snap.Progression
	maxStar := prog.StarUp.MaxStar

	tierByStar := make(map[int]catalog.StarTierSpec, len(prog.StarUp.Tiers))
	for _, t := range prog.StarUp.Tiers {
		tierByStar[t.ToStar] = t
	}

	nowMs := s.Now().UnixMilli()
	tx, err := s.sqlDB.BeginTx(ctx, nil)
	if err != nil {
		return nil, fmt.Errorf("begin star-up tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	var curLevel, curStar, curShards, isEq int
	var chip1, chip2 string
	err = tx.QueryRowContext(ctx, `
		SELECT level, star, shards, chip_slot_1, chip_slot_2, is_equipped
		FROM user_mechas
		WHERE user_id = ? AND mecha_id = ?
	`, userID, mechaID).Scan(&curLevel, &curStar, &curShards, &chip1, &chip2, &isEq)
	if err == sql.ErrNoRows {
		return nil, ErrMechaNotOwned
	}
	if err != nil {
		return nil, fmt.Errorf("query user_mecha: %w", err)
	}

	if curStar >= maxStar {
		return nil, ErrMaxStarReached
	}
	nextStar := curStar + 1
	tier, ok := tierByStar[nextStar]
	if !ok {
		return nil, fmt.Errorf("未找到升至 %d★ 的消耗配置", nextStar)
	}

	if curShards < tier.Shards {
		return nil, fmt.Errorf("%w: 需要 %d 碎片，当前 %d", ErrInsufficientShards, tier.Shards, curShards)
	}

	var w WalletSnapshot
	if err := tx.QueryRowContext(ctx, `
		SELECT credits, alloy, crystals, tickets, battle_fuel, battle_fuel_progress FROM wallets WHERE user_id = ?
	`, userID).Scan(&w.Credits, &w.Alloy, &w.Crystals, &w.Tickets, &w.BattleFuel, &w.BattleFuelProgress); err != nil {
		return nil, fmt.Errorf("query wallet: %w", err)
	}
	fuelCfg := prog.Rules.NormalizedBattleFuel()
	w.MaxBattleFuel = fuelCfg.MaxFuel
	w.QuestionsPerBattle = fuelCfg.QuestionsPerBattle
	if w.Credits < tier.Credits {
		return nil, fmt.Errorf("%w: 升星需要 %d 信用点", ErrInsufficientFunds, tier.Credits)
	}

	w.Credits -= tier.Credits
	newShards := curShards - tier.Shards

	if _, err := tx.ExecContext(ctx, `
		UPDATE wallets SET credits = ?, updated_at = ? WHERE user_id = ?
	`, w.Credits, nowMs, userID); err != nil {
		return nil, fmt.Errorf("deduct credits for star-up: %w", err)
	}

	if _, err := tx.ExecContext(ctx, `
		UPDATE user_mechas SET star = ?, shards = ?, updated_at = ? WHERE user_id = ? AND mecha_id = ?
	`, nextStar, newShards, nowMs, userID, mechaID); err != nil {
		return nil, fmt.Errorf("update mecha star: %w", err)
	}

	detailBytes, _ := json.Marshal(map[string]any{
		"fromStar": curStar,
		"toStar":   nextStar,
	})
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO upgrade_logs (user_id, mecha_id, action_type, from_value, to_value, credits_spent, alloy_spent, shards_spent, detail_json, created_at)
		VALUES (?, ?, 'star_up', ?, ?, ?, 0, ?, ?, ?)
	`, userID, mechaID, fmt.Sprintf("%d", curStar), fmt.Sprintf("%d", nextStar), tier.Credits, tier.Shards, string(detailBytes), nowMs); err != nil {
		return nil, fmt.Errorf("insert star_up log: %w", err)
	}

	refID := fmt.Sprintf("star_up:%s:%d->%d", mechaID, curStar, nextStar)
	if tier.Credits > 0 {
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO currency_ledger (user_id, currency, delta, balance_after, reason, ref_id, created_at)
			VALUES (?, 'credits', ?, ?, 'mecha_star_up', ?, ?)
		`, userID, -tier.Credits, w.Credits, refID, nowMs); err != nil {
			return nil, fmt.Errorf("insert credits ledger: %w", err)
		}
	}
	if tier.Shards > 0 {
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO currency_ledger (user_id, currency, delta, balance_after, reason, ref_id, created_at)
			VALUES (?, ?, ?, ?, 'mecha_star_up', ?, ?)
		`, userID, "shards:"+mechaID, -tier.Shards, newShards, refID, nowMs); err != nil {
			return nil, fmt.Errorf("insert shards ledger: %w", err)
		}
	}

	if err := tx.Commit(); err != nil {
		return nil, fmt.Errorf("commit star-up tx: %w", err)
	}

	mods := ComputeCombatModifiers(prog, curLevel, nextStar, []string{chip1, chip2})
	return &StarUpResult{
		Mecha: MechaStateSnapshot{
			MechaID:         mechaID,
			Level:           curLevel,
			Star:            nextStar,
			Shards:          newShards,
			ChipSlot1:       chip1,
			ChipSlot2:       chip2,
			IsEquipped:      isEq == 1,
			CombatModifiers: mods,
		},
		FromStar:     curStar,
		ToStar:       nextStar,
		ShardsSpent:  tier.Shards,
		CreditsSpent: tier.Credits,
		Wallet:       w,
	}, nil
}

// EquipChip 为指定机甲的 1/2 号槽位装卸芯片（chipId 为空表示卸下），强制校验 Lv.1 / Lv.10 解锁与芯片库存。
func (s *Service) EquipChip(ctx context.Context, userID int64, mechaID string, req EquipChipRequest) (*EquipChipResult, error) {
	mechaID = strings.TrimSpace(mechaID)
	chipID := strings.TrimSpace(req.ChipID)
	if mechaID == "" {
		return nil, fmt.Errorf("%w: 缺少机甲 ID", ErrInvalidInput)
	}

	snap := s.catalog.Snapshot()
	prog := snap.Progression
	maxSlots := prog.Chips.MaxSlotsPerMecha
	if maxSlots <= 0 {
		maxSlots = 2
	}
	if req.Slot < 1 || req.Slot > maxSlots {
		return nil, fmt.Errorf("%w: 芯片槽位仅支持 1~%d", ErrInvalidInput, maxSlots)
	}

	unlockLv := 1
	if req.Slot-1 < len(prog.Chips.SlotUnlockLevels) {
		unlockLv = prog.Chips.SlotUnlockLevels[req.Slot-1]
	}

	if chipID != "" {
		if _, ok := snap.ChipByID[chipID]; !ok {
			return nil, fmt.Errorf("%w: %s", ErrChipNotFound, chipID)
		}
	}

	nowMs := s.Now().UnixMilli()
	tx, err := s.sqlDB.BeginTx(ctx, nil)
	if err != nil {
		return nil, fmt.Errorf("begin equip chip tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	var curLevel, curStar, curShards, isEq int
	var chip1, chip2 string
	err = tx.QueryRowContext(ctx, `
		SELECT level, star, shards, chip_slot_1, chip_slot_2, is_equipped
		FROM user_mechas
		WHERE user_id = ? AND mecha_id = ?
	`, userID, mechaID).Scan(&curLevel, &curStar, &curShards, &chip1, &chip2, &isEq)
	if err == sql.ErrNoRows {
		return nil, ErrMechaNotOwned
	}
	if err != nil {
		return nil, fmt.Errorf("query user_mecha: %w", err)
	}

	if curLevel < unlockLv {
		return nil, fmt.Errorf("%w: %d 号芯片槽需机甲达到 Lv.%d 解锁（当前 Lv.%d）", ErrSlotLocked, req.Slot, unlockLv, curLevel)
	}

	prevID := chip1
	otherID := chip2
	if req.Slot == 2 {
		prevID = chip2
		otherID = chip1
	}

	if chipID != "" {
		if chipID == otherID {
			return nil, ErrDuplicateChipSlot
		}
		if chipID != prevID {
			var ownedQty int
			err := tx.QueryRowContext(ctx, `
				SELECT quantity FROM user_chips WHERE user_id = ? AND chip_id = ?
			`, userID, chipID).Scan(&ownedQty)
			if err == sql.ErrNoRows || ownedQty <= 0 {
				return nil, ErrChipNotOwned
			}
			if err != nil {
				return nil, fmt.Errorf("query user_chips: %w", err)
			}

			var equippedElsewhere int
			if err := tx.QueryRowContext(ctx, `
				SELECT
					COALESCE(SUM(CASE WHEN chip_slot_1 = ? THEN 1 ELSE 0 END), 0) +
					COALESCE(SUM(CASE WHEN chip_slot_2 = ? THEN 1 ELSE 0 END), 0)
				FROM user_mechas
				WHERE user_id = ?
			`, chipID, chipID, userID).Scan(&equippedElsewhere); err != nil {
				return nil, fmt.Errorf("count equipped chips: %w", err)
			}
			if equippedElsewhere >= ownedQty {
				return nil, fmt.Errorf("%w: 该芯片库存 %d 枚已全部装备", ErrChipNotOwned, ownedQty)
			}
		}
	}

	if req.Slot == 1 {
		chip1 = chipID
		if _, err := tx.ExecContext(ctx, `
			UPDATE user_mechas SET chip_slot_1 = ?, updated_at = ? WHERE user_id = ? AND mecha_id = ?
		`, chip1, nowMs, userID, mechaID); err != nil {
			return nil, fmt.Errorf("update chip_slot_1: %w", err)
		}
	} else {
		chip2 = chipID
		if _, err := tx.ExecContext(ctx, `
			UPDATE user_mechas SET chip_slot_2 = ?, updated_at = ? WHERE user_id = ? AND mecha_id = ?
		`, chip2, nowMs, userID, mechaID); err != nil {
			return nil, fmt.Errorf("update chip_slot_2: %w", err)
		}
	}

	actionType := "equip_chip"
	if chipID == "" {
		actionType = "unequip_chip"
	}
	detailBytes, _ := json.Marshal(map[string]any{
		"slot":           req.Slot,
		"previousChipId": prevID,
		"currentChipId":  chipID,
	})
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO upgrade_logs (user_id, mecha_id, action_type, from_value, to_value, credits_spent, alloy_spent, shards_spent, detail_json, created_at)
		VALUES (?, ?, ?, ?, ?, 0, 0, 0, ?, ?)
	`, userID, mechaID, actionType, prevID, chipID, string(detailBytes), nowMs); err != nil {
		return nil, fmt.Errorf("insert equip chip log: %w", err)
	}

	if err := tx.Commit(); err != nil {
		return nil, fmt.Errorf("commit equip chip tx: %w", err)
	}

	mods := ComputeCombatModifiers(prog, curLevel, curStar, []string{chip1, chip2})
	return &EquipChipResult{
		Mecha: MechaStateSnapshot{
			MechaID:         mechaID,
			Level:           curLevel,
			Star:            curStar,
			Shards:          curShards,
			ChipSlot1:       chip1,
			ChipSlot2:       chip2,
			IsEquipped:      isEq == 1,
			CombatModifiers: mods,
		},
		Slot:       req.Slot,
		PreviousID: prevID,
		CurrentID:  chipID,
	}, nil
}

func clampInt(v, lo, hi int) int {
	if v < lo {
		return lo
	}
	if v > hi {
		return hi
	}
	return v
}

func round6(v float64) float64 {
	return math.Round(v*1e6) / 1e6
}

func round2(v float64) float64 {
	return math.Round(v*100) / 100
}
