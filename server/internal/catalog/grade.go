package catalog

import (
	"fmt"
	"time"
	_ "time/tzdata"
)

// GradeAnchorInput 供 ResolveEffectiveGrade 使用的纯数据结构（避免包循环依赖）。
type GradeAnchorInput struct {
	RegisteredGrade  string
	RegisteredTerm   string
	GradeAnchorYear  int
	AutoPromoteGrade bool
}

// NormalizeTerm 规范化学期标识（仅 "a"=上学期 或 "b"=下学期，缺省回退 "a"）。
func NormalizeTerm(raw string) string {
	switch raw {
	case "b", "B", "lower", "spring", "2":
		return "b"
	default:
		return "a"
	}
}

// IsValidTerm 校验用户输入学期字段是否合法。
func IsValidTerm(raw string) bool {
	return raw == "a" || raw == "b"
}

// loadAcademicLocation 解析学年时区，默认 Asia/Shanghai（内嵌 tzdata 兼容零 CGO Windows）。
func loadAcademicLocation(cfg AcademicYearConfig) *time.Location {
	tz := cfg.Timezone
	if tz == "" {
		tz = "Asia/Shanghai"
	}
	loc, err := time.LoadLocation(tz)
	if err != nil {
		return time.FixedZone("CST", 8*3600)
	}
	return loc
}

// CurrentAcademicYear 计算给定时刻所处的学年起始年。
// 例：rolloverMonth=9, rolloverDay=1 时，2026-12-21 -> 2026；2027-08-31 -> 2026；2027-09-01 -> 2027。
func CurrentAcademicYear(now time.Time, cfg AcademicYearConfig) int {
	month := cfg.RolloverMonth
	day := cfg.RolloverDay
	if month < 1 || month > 12 {
		month = 9
	}
	if day < 1 || day > 31 {
		day = 1
	}

	local := now.In(loadAcademicLocation(cfg))
	curMonth := int(local.Month())
	curDay := local.Day()

	if curMonth < month || (curMonth == month && curDay < day) {
		return local.Year() - 1
	}
	return local.Year()
}

// ResolveEffectiveGrade 根据注册/锚定年级、锚定学年、自动升年级开关与当前毫秒时间戳，
// 沿 QuizBank.Grades 的 nextGradeId 链条安全计算当前有效年级与下一次升学日期。
func ResolveEffectiveGrade(user GradeAnchorInput, nowMs int64, quizBank *QuizBankFile) EffectiveGradeInfo {
	regGrade := user.RegisteredGrade
	if regGrade == "" && quizBank != nil {
		regGrade = quizBank.DefaultGrade
	}
	if regGrade == "" {
		regGrade = "g5"
	}

	regTerm := NormalizeTerm(user.RegisteredTerm)
	if qb := quizBank; qb != nil && user.RegisteredTerm == "" && qb.DefaultTerm != "" {
		regTerm = NormalizeTerm(qb.DefaultTerm)
	}

	if quizBank == nil {
		return EffectiveGradeInfo{
			EffectiveGrade:   regGrade,
			RegisteredGrade:  regGrade,
			EffectiveTerm:    regTerm,
			RegisteredTerm:   regTerm,
			GradeAnchorYear:  user.GradeAnchorYear,
			AutoPromoteGrade: user.AutoPromoteGrade,
			PromotedCount:    0,
			NextPromoteAt:    "",
		}
	}

	gradeMap := make(map[string]GradeDef, len(quizBank.Grades))
	for _, g := range quizBank.Grades {
		gradeMap[g.ID] = g
	}

	now := time.UnixMilli(nowMs)
	curAcadYear := CurrentAcademicYear(now, quizBank.AcademicYear)
	anchorYear := user.GradeAnchorYear
	if anchorYear <= 0 {
		anchorYear = curAcadYear
	}

	effective := regGrade
	promoted := 0

	if user.AutoPromoteGrade {
		delta := curAcadYear - anchorYear
		if delta < 0 {
			delta = 0
		}
		// 防止配置文件出现意外环路，步数上限定为年级总数。
		maxSteps := len(quizBank.Grades) + 1
		if delta > maxSteps {
			delta = maxSteps
		}
		visited := map[string]bool{effective: true}
		for step := 0; step < delta; step++ {
			curDef, ok := gradeMap[effective]
			if !ok || curDef.NextGradeID == nil || *curDef.NextGradeID == "" {
				break
			}
			nextID := *curDef.NextGradeID
			if visited[nextID] {
				break
			}
			nextDef, ok := gradeMap[nextID]
			if !ok || !nextDef.Enabled {
				break
			}
			effective = nextID
			visited[nextID] = true
			promoted++
		}
	}

	nextPromoteAt := ""
	if user.AutoPromoteGrade {
		if curDef, ok := gradeMap[effective]; ok && curDef.NextGradeID != nil && *curDef.NextGradeID != "" {
			if nextDef, ok := gradeMap[*curDef.NextGradeID]; ok && nextDef.Enabled {
				month := quizBank.AcademicYear.RolloverMonth
				day := quizBank.AcademicYear.RolloverDay
				if month < 1 || month > 12 {
					month = 9
				}
				if day < 1 || day > 31 {
					day = 1
				}
				nextPromoteAt = fmt.Sprintf("%04d-%02d-%02d", curAcadYear+1, month, day)
			}
		}
	}

	effTerm := regTerm
	if promoted > 0 {
		// 跨学年自动升年级后从新学年上学期开始，避免跳到未学内容
		effTerm = "a"
	}

	return EffectiveGradeInfo{
		EffectiveGrade:   effective,
		RegisteredGrade:  regGrade,
		EffectiveTerm:    effTerm,
		RegisteredTerm:   regTerm,
		GradeAnchorYear:  anchorYear,
		AutoPromoteGrade: user.AutoPromoteGrade,
		PromotedCount:    promoted,
		NextPromoteAt:    nextPromoteAt,
	}
}
