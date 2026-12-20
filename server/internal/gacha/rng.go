package gacha

import (
	"crypto/rand"
	"encoding/binary"
	"fmt"
	"math/big"

	"owland/server/internal/catalog"
)

// RNG 定义抽卡随机源接口；生产环境强制使用 CryptoRNG（crypto/rand，严禁 math/rand）。
type RNG interface {
	Float64() (float64, error)
	Intn(n int) (int, error)
}

// CryptoRNG 基于 crypto/rand 的密码学安全随机源。
type CryptoRNG struct{}

func (CryptoRNG) Float64() (float64, error) {
	var b [8]byte
	if _, err := rand.Read(b[:]); err != nil {
		return 0, fmt.Errorf("crypto/rand read: %w", err)
	}
	// 取高 53 位构造 [0.0, 1.0) 均匀分布浮点数
	u := binary.BigEndian.Uint64(b[:]) >> 11
	return float64(u) / float64(uint64(1)<<53), nil
}

func (CryptoRNG) Intn(n int) (int, error) {
	if n <= 1 {
		return 0, nil
	}
	v, err := rand.Int(rand.Reader, big.NewInt(int64(n)))
	if err != nil {
		return 0, fmt.Errorf("crypto/rand intn: %w", err)
	}
	return int(v.Int64()), nil
}

// pickWeightedEntry 按权重从指定稀有度条目中抽取一项。
func pickWeightedEntry(rng RNG, entries []catalog.GachaEntryDef, rarity string) (catalog.GachaEntryDef, error) {
	totalWeight := 0
	filtered := make([]catalog.GachaEntryDef, 0, len(entries))
	for _, e := range entries {
		if e.Rarity == rarity && e.Weight > 0 {
			filtered = append(filtered, e)
			totalWeight += e.Weight
		}
	}
	if len(filtered) == 0 || totalWeight <= 0 {
		return catalog.GachaEntryDef{}, fmt.Errorf("no valid entries for rarity %q", rarity)
	}
	roll, err := rng.Intn(totalWeight)
	if err != nil {
		return catalog.GachaEntryDef{}, err
	}
	acc := 0
	for _, e := range filtered {
		acc += e.Weight
		if roll < acc {
			return e, nil
		}
	}
	return filtered[len(filtered)-1], nil
}
