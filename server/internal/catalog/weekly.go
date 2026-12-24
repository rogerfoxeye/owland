package catalog

import "time"

// 固定 UTC+8，精简运行镜像中无需安装系统时区数据库。
var rotationAnchor = time.Date(2026, 12, 20, 8, 0, 0, 0, time.FixedZone("CST", 8*3600))

var rotation = [...]string{"titan", "phantom", "wukong", "glacier", "reaper", "raijin"}

func IsWeeklySSR(id string) bool {
	for _, candidate := range rotation {
		if candidate == id {
			return true
		}
	}
	return false
}

// WeeklyPools 与原始目录共享只读配置，不修改原始条目和历史卡池。
func (f GachaPoolsFile) WeeklyPools(now time.Time) *GachaPoolsFile {
	const week = 7 * 24 * time.Hour
	local := now.In(rotationAnchor.Location())
	start := time.Date(local.Year(), local.Month(), local.Day()-int(local.Weekday()), 8, 0, 0, 0, local.Location())
	if now.Before(start) {
		start = start.Add(-week)
	}
	index := int(start.Sub(rotationAnchor) / week)
	ssr := rotation[(index%len(rotation)+len(rotation))%len(rotation)]
	sr := "ronin"
	if index%2 != 0 {
		sr = "valkyrie"
	}
	pools := f.Pools
	f.Pools = nil
	for _, p := range pools {
		if p.ID != "standard_hangar" || !p.Active {
			continue
		}
		p.Name = "每周机甲补给"
		p.Subtitle = "每周日 08:00 更新（北京时间），保底进度跨周保留"
		p.RotatesAt = start.Add(week).UnixMilli()
		p.FeaturedMechaIDs = []string{ssr, sr}
		// 保留各稀有度内整机与非整机的总权重比例。
		entries := p.Entries
		p.Entries = nil
		weights := map[string]int{}
		for _, e := range entries {
			if e.ItemType == "mecha" {
				weights[e.Rarity] += e.Weight
			}
		}
		for _, e := range entries {
			if e.ItemType == "mecha" {
				if !(e.Rarity == "SSR" && e.RefID == ssr || e.Rarity == "SR" && e.RefID == sr) {
					continue
				}
				e.Weight = weights[e.Rarity]
			}
			p.Entries = append(p.Entries, e)
		}
		f.Pools = append(f.Pools, p)
	}
	return &f
}
