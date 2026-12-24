package catalog

import (
	"encoding/json"
	"math"
)

// MechasFile 对应 data/mechas.json（由 scripts/export-catalog.mjs 自动导出）。
type MechasFile struct {
	SchemaVersion    string                     `json:"schemaVersion"`
	CatalogHash      string                     `json:"catalogHash"`
	DefaultMatchup   MatchupConfig              `json:"defaultMatchup"`
	DefaultP1MechaID string                     `json:"defaultP1MechaId"`
	DefaultP2MechaID string                     `json:"defaultP2MechaId"`
	Order            []string                   `json:"order"`
	Mechas           map[string]json.RawMessage `json:"mechas"`
}

type MatchupConfig struct {
	P1 string `json:"p1"`
	P2 string `json:"p2"`
}

// SkillsFile 对应 data/skills.json（由 scripts/export-catalog.mjs 自动导出）。
type SkillsFile struct {
	SchemaVersion string                     `json:"schemaVersion"`
	CatalogHash   string                     `json:"catalogHash"`
	EnergyRules   json.RawMessage            `json:"energyRules"`
	Order         []string                   `json:"order"`
	Skills        map[string]json.RawMessage `json:"skills"`
}

// GachaPoolsFile 对应 data/gacha_pools.json。
type GachaPoolsFile struct {
	SchemaVersion      string                          `json:"schemaVersion"`
	TicketCostPerPull  int                             `json:"ticketCostPerPull"`
	CrystalCostPerPull int                             `json:"crystalCostPerPull"`
	DuplicateToShards  map[string]DuplicateConvertSpec `json:"duplicateToShards"`
	Pools              []GachaPoolDef                  `json:"pools"`
}

type DuplicateConvertSpec struct {
	Shards     int `json:"shards"`
	BonusAlloy int `json:"bonusAlloy"`
}

type GachaPoolDef struct {
	RotatesAt         int64              `json:"rotatesAt,omitempty"`
	ID                string             `json:"id"`
	Name              string             `json:"name"`
	Subtitle          string             `json:"subtitle"`
	Active            bool               `json:"active"`
	TicketCost        int                `json:"ticketCost"`
	CrystalCost       int                `json:"crystalCost"`
	Pity              GachaPitySpec      `json:"pity"`
	Rates             map[string]float64 `json:"rates"`
	FeaturedMechaIDs  []string           `json:"featuredMechaIds"`
	FeaturedRateUp    float64            `json:"featuredRateUpShare"`
	Entries           []GachaEntryDef    `json:"entries"`
}

type GachaPitySpec struct {
	SRGuaranteeInterval int     `json:"srGuaranteeInterval"`
	SSRSoftPityStart    int     `json:"ssrSoftPityStart"`
	SSRSoftPityStepRate float64 `json:"ssrSoftPityStepRate"`
	SSRHardPity         int     `json:"ssrHardPity"`
}

type GachaEntryDef struct {
	ID       string `json:"id"`
	ItemType string `json:"itemType"`
	RefID    string `json:"refId"`
	Name     string `json:"name"`
	Rarity   string `json:"rarity"`
	Weight   int    `json:"weight"`
	Amount   int    `json:"amount"`
}

// ProgressionFile 对应 data/progression.json。
type ProgressionFile struct {
	SchemaVersion string                `json:"schemaVersion"`
	Rules         ProgressionRules      `json:"rules"`
	StarterKit    StarterKitConfig      `json:"starterKit"`
	Leveling      LevelingConfig        `json:"leveling"`
	StarUp        StarUpConfig          `json:"starUp"`
	Chips         ChipsConfig           `json:"chips"`
	Season        SeasonConfig          `json:"season"`
	Quiz          QuizProgressionConfig `json:"quiz"`
}

type BattleFuelConfig struct {
	StarterFuel        int `json:"starterFuel"`
	QuestionsPerBattle int `json:"questionsPerBattle"`
	MaxFuel            int `json:"maxFuel"`
}

type ProgressionRules struct {
	AllMatchesFullStatsActive bool              `json:"allMatchesFullStatsActive"`
	AllMatchesRanked          bool              `json:"allMatchesRanked"`
	TargetAudience            string            `json:"targetAudience"`
	BattleFuel                *BattleFuelConfig `json:"battleFuel,omitempty"`
}

// NormalizedBattleFuel 返回规范化后的出击燃料配置（每答对 N 题补充 1 格，每次机甲对战消耗 1 格）。
func (r ProgressionRules) NormalizedBattleFuel() BattleFuelConfig {
	cfg := BattleFuelConfig{
		StarterFuel:        1,
		QuestionsPerBattle: 10,
		MaxFuel:            6,
	}
	if r.BattleFuel != nil {
		if r.BattleFuel.StarterFuel >= 0 {
			cfg.StarterFuel = r.BattleFuel.StarterFuel
		}
		if r.BattleFuel.QuestionsPerBattle > 0 {
			cfg.QuestionsPerBattle = r.BattleFuel.QuestionsPerBattle
		}
		if r.BattleFuel.MaxFuel > 0 {
			cfg.MaxFuel = r.BattleFuel.MaxFuel
		}
	}
	if cfg.StarterFuel > cfg.MaxFuel {
		cfg.StarterFuel = cfg.MaxFuel
	}
	return cfg
}

type StarterKitConfig struct {
	MechaID  string `json:"mechaId"`
	Tickets  int    `json:"tickets"`
	Credits  int    `json:"credits"`
	Alloy    int    `json:"alloy"`
	Crystals int    `json:"crystals"`
}

type LevelingConfig struct {
	MinLevel             int              `json:"minLevel"`
	MaxLevel             int              `json:"maxLevel"`
	HPPctPerLevel        float64          `json:"hpPctPerLevel"`
	ShieldPctPerLevel    float64          `json:"shieldPctPerLevel"`
	DamagePctPerLevel    float64          `json:"damagePctPerLevel"`
	MoveSpeedPctPerLevel float64          `json:"moveSpeedPctPerLevel"`
	Costs                []LevelCostEntry `json:"costs"`
}

type LevelCostEntry struct {
	ToLevel int `json:"toLevel"`
	Credits int `json:"credits"`
	Alloy   int `json:"alloy"`
}

type StarUpConfig struct {
	MinStar int            `json:"minStar"`
	MaxStar int            `json:"maxStar"`
	Tiers   []StarTierSpec `json:"tiers"`
}

type StarTierSpec struct {
	ToStar        int     `json:"toStar"`
	Shards        int     `json:"shards"`
	Credits       int     `json:"credits"`
	HPPct         float64 `json:"hpPct"`
	ShieldPct     float64 `json:"shieldPct"`
	DamagePct     float64 `json:"damagePct"`
	EnergyGainPct float64 `json:"energyGainPct"`
}

type ChipsConfig struct {
	MaxSlotsPerMecha int       `json:"maxSlotsPerMecha"`
	SlotUnlockLevels []int     `json:"slotUnlockLevels"`
	Catalog          []ChipDef `json:"catalog"`
}

type ChipDef struct {
	ID            string  `json:"id"`
	Name          string  `json:"name"`
	Rarity        string  `json:"rarity"`
	HPPct         float64 `json:"hpPct"`
	ShieldPct     float64 `json:"shieldPct"`
	DamagePct     float64 `json:"damagePct"`
	MoveSpeedPct  float64 `json:"moveSpeedPct"`
	CritChanceAdd float64 `json:"critChanceAdd"`
	EnergyGainPct float64 `json:"energyGainPct"`
}

type SeasonConfig struct {
	DurationDays    int             `json:"durationDays"`
	InitialRating   int             `json:"initialRating"`
	MinRating       int             `json:"minRating"`
	WinDeltaBase    int             `json:"winDeltaBase"`
	LossDeltaBase   int             `json:"lossDeltaBase"`
	MatchCreditsWin int             `json:"matchCreditsWin"`
	MatchCreditsLos int             `json:"matchCreditsLoss"` // 历史字段名保留（JSON 键为 matchCreditsLoss），保持跨包解耦
	MatchAlloyWin   int             `json:"matchAlloyWin"`
	MatchAlloyLoss  int             `json:"matchAlloyLoss"`
	Tiers           []SeasonTierDef `json:"tiers"`
}

type SeasonTierDef struct {
	ID                   string `json:"id"`
	Name                 string `json:"name"`
	MinRating            int    `json:"minRating"`
	SeasonRewardTickets  int    `json:"seasonRewardTickets"`
	SeasonRewardCrystals int    `json:"seasonRewardCrystals"`
}

type QuizProgressionConfig struct {
	IncentiveModel          string                      `json:"incentiveModel"`
	SetSize                 int                         `json:"setSize"`
	DailyEyeCareCap         DailyEyeCareCapConfig       `json:"dailyEyeCareCap"`
	PerCorrectRewards       map[string]QuizRewardAmount `json:"perCorrectRewards"`
	FuelChargePoints        map[string]int              `json:"fuelChargePoints,omitempty"`
	SubjectMultipliers      map[string]float64          `json:"subjectMultipliers,omitempty"`
	TrueFalseMultiplier     float64                     `json:"trueFalseMultiplier,omitempty"`
	AttemptMultipliers      AttemptMultiplierConfig     `json:"attemptMultipliers"`
	ExplanationReadLockSec  int                         `json:"explanationReadLockSec"`
	ChestsByFirstTryCorrect map[string]ChestRewardSpec  `json:"chestsByFirstTryCorrect"`
	AntiGuess               AntiGuessConfig             `json:"antiGuess"`
}

func (c QuizProgressionConfig) FuelPointsFor(subject, difficulty string) int {
	return c.FuelPointsForType(subject, difficulty, "")
}

// FuelPointsForType 计算单题答对时的燃料充能点（结合学科权重与判断题折扣，保底 1 点、封顶 6 点）。
func (c QuizProgressionConfig) FuelPointsForType(subject, difficulty, qType string) int {
	pts := 0
	if c.FuelChargePoints != nil {
		pts = c.FuelChargePoints[difficulty]
	}
	if pts <= 0 {
		switch difficulty {
		case "hard":
			pts = 3
		case "medium":
			pts = 2
		default:
			pts = 1
		}
	}
	out := int(math.Round(float64(pts) * c.SubjectMultFor(subject) * c.QuestionTypeMultFor(qType)))
	if out < 1 {
		out = 1
	}
	if out > 6 {
		out = 6
	}
	return out
}

func (c QuizProgressionConfig) SubjectMultFor(subject string) float64 {
	if c.SubjectMultipliers != nil {
		if m, ok := c.SubjectMultipliers[subject]; ok && m > 0 {
			return m
		}
	}
	return 1.0
}

func (c QuizProgressionConfig) QuestionTypeMultFor(qType string) float64 {
	if qType == "true_false" {
		if c.TrueFalseMultiplier > 0 && c.TrueFalseMultiplier <= 1.0 {
			return c.TrueFalseMultiplier
		}
		return 0.75
	}
	return 1.0
}

func (c QuizProgressionConfig) MaxFullPerSubjectOrDefault() int {
	if c.DailyEyeCareCap.MaxFullPerSubject > 0 {
		return c.DailyEyeCareCap.MaxFullPerSubject
	}
	return 15
}

// EffectiveDailyLimit 返回指定日期（工作日/周末）的常规科目每日题数上限。
func (c QuizProgressionConfig) EffectiveDailyLimit(isWeekend bool) int {
	weekdayLimit := c.DailyEyeCareCap.FullRewardLimit
	if weekdayLimit <= 0 {
		weekdayLimit = 30
	}
	if isWeekend {
		if c.DailyEyeCareCap.WeekendFullRewardLimit > 0 {
			return c.DailyEyeCareCap.WeekendFullRewardLimit
		}
		return weekdayLimit * 2
	}
	return weekdayLimit
}

// EffectiveMaxFullPerSubject 返回指定日期（工作日/周末）的单科每日全额上限。
func (c QuizProgressionConfig) EffectiveMaxFullPerSubject(isWeekend bool) int {
	weekdaySub := c.MaxFullPerSubjectOrDefault()
	if isWeekend {
		if c.DailyEyeCareCap.WeekendMaxFullPerSubject > 0 {
			return c.DailyEyeCareCap.WeekendMaxFullPerSubject
		}
		return weekdaySub * 2
	}
	return weekdaySub
}

// IsHardLimitEnabled 返回是否开启每日常规科目硬拦截（默认开启）。
func (c DailyEyeCareCapConfig) IsHardLimitEnabled() bool {
	if c.HardLimitEnabled == nil {
		return true
	}
	return *c.HardLimitEnabled
}

type DailyEyeCareCapConfig struct {
	FullRewardLimit          int     `json:"fullRewardLimit"`
	WeekendFullRewardLimit   int     `json:"weekendFullRewardLimit,omitempty"`
	HardLimitEnabled         *bool   `json:"hardLimitEnabled,omitempty"`
	FullRewardMultiplier     float64 `json:"fullRewardMultiplier"`
	MaxFullPerSubject        int     `json:"maxFullPerSubject,omitempty"`
	WeekendMaxFullPerSubject int     `json:"weekendMaxFullPerSubject,omitempty"`
	HalfRewardLimit          int     `json:"halfRewardLimit"`
	HalfRewardMultiplier     float64 `json:"halfRewardMultiplier"`
	OverCapMultiplier        float64 `json:"overCapMultiplier"`
	ReminderMessage          string  `json:"reminderMessage"`
}

type QuizRewardAmount struct {
	Credits int `json:"credits"`
	Alloy   int `json:"alloy"`
}

type AttemptMultiplierConfig struct {
	FirstTry    float64 `json:"firstTry"`
	SecondTry   float64 `json:"secondTry"`
	ThirdOrMore float64 `json:"thirdOrMore"`
}

type ChestRewardSpec struct {
	Tier     string `json:"tier"`
	Label    string `json:"label"`
	Tickets  int    `json:"tickets"`
	Crystals int    `json:"crystals"`
	Credits  int    `json:"credits"`
	Alloy    int    `json:"alloy"`
	Message  string `json:"message"`
}

type AntiGuessConfig struct {
	MinThinkSec                 map[string]float64 `json:"minThinkSec"`
	WrongRequeueGapMin          int                `json:"wrongRequeueGapMin"`
	WrongRequeueGapMax          int                `json:"wrongRequeueGapMax"`
	ConsecutiveWrongTrigger     int                `json:"consecutiveWrongTrigger"`
	ConsecutiveWrongCooldownSec int                `json:"consecutiveWrongCooldownSec"`
	DowngradeOnCooldown         bool               `json:"downgradeOnCooldown"`
	BlindTapSameSlotStreak      int                `json:"blindTapSameSlotStreak"`
	BlindTapRecentWindow        int                `json:"blindTapRecentWindow"`
	BlindTapMaxAccuracy         float64            `json:"blindTapMaxAccuracy"`
	BlindTapCooldownSec         int                `json:"blindTapCooldownSec"`
}

// QuizBankFile 对应 100% 年级、学期与题库包可配置的 data/quiz_bank.json（支持单文件与 banks[] 多文件清单）。
type QuizBankFile struct {
	SchemaVersion string             `json:"schemaVersion"`
	DefaultRegion string             `json:"defaultRegion"`
	DefaultGrade  string             `json:"defaultGrade"`
	DefaultTerm   string             `json:"defaultTerm,omitempty"` // "a" (上学期) | "b" (下学期)
	AcademicYear  AcademicYearConfig `json:"academicYear"`
	Grades        []GradeDef         `json:"grades"`
	Subjects      []SubjectDef       `json:"subjects"`
	Banks         []QuizBankRef      `json:"banks,omitempty"`
	Questions     []QuizQuestion     `json:"questions"`
}

// QuizBankRef 描述 data/quiz_bank.json 清单中的单个分册题库文件（如五年级上数学）。
type QuizBankRef struct {
	ID           string        `json:"id"`
	Label        string        `json:"label"`
	Region       string        `json:"region,omitempty"`
	Grade        string        `json:"grade"`
	Term         string        `json:"term"`              // "a" | "b" | "all"
	Subject      string        `json:"subject,omitempty"` // "math" | "english" | "chinese" | "all"
	File         string        `json:"file"`
	TextbookNote string        `json:"textbookNote,omitempty"`
	Enabled      bool          `json:"enabled"`
	Units        []QuizUnitDef `json:"units,omitempty"` // 运行时由子文件填充
}

// QuizUnitDef 描述题库包内的有序知识点单元（支撑按单元层层递进解锁）。
type QuizUnitDef struct {
	ID    string `json:"id"`
	Order int    `json:"order"`
	Label string `json:"label"`
}

// QuizBankPackFile 对应 data/quiz_banks/*.json 分册题库文件结构。
type QuizBankPackFile struct {
	SchemaVersion string         `json:"schemaVersion"`
	BankID        string         `json:"bankId"`
	Label         string         `json:"label"`
	Region        string         `json:"region,omitempty"`
	Grade         string         `json:"grade"`
	Term          string         `json:"term"`
	Subject       string         `json:"subject,omitempty"`
	TextbookNote  string         `json:"textbookNote,omitempty"`
	Units         []QuizUnitDef  `json:"units,omitempty"`
	Questions     []QuizQuestion `json:"questions"`
}

// AcademicYearConfig 定义学年自动升年级切分规则（中国中小学默认 9 月 1 日）。
type AcademicYearConfig struct {
	Timezone      string `json:"timezone"`
	RolloverMonth int    `json:"rolloverMonth"`
	RolloverDay   int    `json:"rolloverDay"`
}

type GradeDef struct {
	ID                    string  `json:"id"`
	Label                 string  `json:"label"`
	Order                 int     `json:"order"`
	NextGradeID           *string `json:"nextGradeId"`
	Region                string  `json:"region"`
	DefaultDailyFullLimit int     `json:"defaultDailyFullLimit"`
	TextbookNote          string  `json:"textbookNote"`
	Enabled               bool    `json:"enabled"`
}

type SubjectDef struct {
	ID            string `json:"id"`
	Label         string `json:"label"`
	ColorHex      string `json:"colorHex"`
	Enabled       bool   `json:"enabled"`
	RewardEnabled *bool  `json:"rewardEnabled,omitempty"`
}

// IsRewardEnabled 返回该学科是否发放货币/燃料/宝箱奖励并计入每日配额（缺省为 true）。
func (s SubjectDef) IsRewardEnabled() bool {
	if s.RewardEnabled == nil {
		return true
	}
	return *s.RewardEnabled
}

type QuizQuestion struct {
	ID                string         `json:"id"`
	BankID            string         `json:"bankId,omitempty"`
	Region            string         `json:"region"`
	Grade             string         `json:"grade"`
	Term              string         `json:"term,omitempty"`      // "a" | "b" | "all"
	UnitID            string         `json:"unitId,omitempty"`    // 所属课程单元 ID（勿与数值计量单位 Unit 混淆）
	UnitLabel         string         `json:"unitLabel,omitempty"` // 运行时从所属 bank.units 填充
	UnitOrder         int            `json:"unitOrder,omitempty"` // 运行时从所属 bank.units 填充
	Subject           string         `json:"subject"`
	Difficulty        string         `json:"difficulty"`
	Type              string         `json:"type"`
	MinThinkSec       float64        `json:"minThinkSec"`
	Prompt            string         `json:"prompt"`
	Options           []string       `json:"options,omitempty"`
	Answer            string         `json:"answer,omitempty"`
	Answers           []string       `json:"answers,omitempty"`
	Accept            []string       `json:"accept,omitempty"`
	CaseSensitive     *bool          `json:"caseSensitive,omitempty"`
	IgnorePunctuation *bool          `json:"ignorePunctuation,omitempty"`
	MustBeSimplified  *bool          `json:"mustBeSimplified,omitempty"`
	InputMode         string         `json:"inputMode,omitempty"`
	Blanks            []QuizBlankDef `json:"blanks,omitempty"`
	Tokens            []string       `json:"tokens,omitempty"`
	Distractors       []string       `json:"distractors,omitempty"`
	OrderMode         string         `json:"orderMode,omitempty"`
	AudioURL          string         `json:"audioUrl,omitempty"`
	AudioText         string         `json:"audioText,omitempty"`
	Transcript        string         `json:"transcript,omitempty"`
	PassageID         string         `json:"passageId,omitempty"`
	PassageTitle      string         `json:"passageTitle,omitempty"`
	Passage           string         `json:"passage,omitempty"`
	Figure            *QuizFigure    `json:"figure,omitempty"`
	Grid              *GridSpec      `json:"grid,omitempty"`
	Tolerance         float64        `json:"tolerance,omitempty"`
	Unit              string         `json:"unit,omitempty"`
	Hint              string         `json:"hint,omitempty"`
	Explanation       string         `json:"explanation"`
	Tags              []string       `json:"tags,omitempty"`
	Enabled           bool           `json:"enabled"`
	Template          *QuizTemplate  `json:"template,omitempty"`
}

// QuizBlankDef 描述 multi_blank 题型的单个填空项（仅服务端保留 answer/accept）。
type QuizBlankDef struct {
	Label         string   `json:"label"`
	Kind          string   `json:"kind"` // "number" | "text"
	Answer        string   `json:"answer"`
	Accept        []string `json:"accept,omitempty"`
	Tolerance     float64  `json:"tolerance,omitempty"`
	Unit          string   `json:"unit,omitempty"`
	Placeholder   string   `json:"placeholder,omitempty"`
	CaseSensitive bool     `json:"caseSensitive,omitempty"`
}

// QuizFigure 描述结构化安全几何/分数/方位/统计图示参数（禁止原始 SVG 字符串）。
type QuizFigure struct {
	Kind            string    `json:"kind"` // rect|parallelogram|triangle|trapezoid|composite_L|shaded_rect_triangle|grid_shape|fraction_bar|fraction_circle|cuboid|compass_direction|double_bar_chart
	Width           float64   `json:"width,omitempty"`
	Height          float64   `json:"height,omitempty"`
	Length          float64   `json:"length,omitempty"`
	OpenTop         *bool     `json:"openTop,omitempty"`
	Base            float64   `json:"base,omitempty"`
	Top             float64   `json:"top,omitempty"`
	Bottom          float64   `json:"bottom,omitempty"`
	Slant           float64   `json:"slant,omitempty"`
	W1              float64   `json:"w1,omitempty"`
	H1              float64   `json:"h1,omitempty"`
	W2              float64   `json:"w2,omitempty"`
	H2              float64   `json:"h2,omitempty"`
	CutBase         float64   `json:"cutBase,omitempty"`
	CutHeight       float64   `json:"cutHeight,omitempty"`
	Variant         string    `json:"variant,omitempty"` // acute|right|obtuse
	Unit            string    `json:"unit,omitempty"`
	ShowAltitude    *bool     `json:"showAltitude,omitempty"`
	Label           string    `json:"label,omitempty"`
	Cols            int       `json:"cols,omitempty"`
	Rows            int       `json:"rows,omitempty"`
	Points          [][2]int  `json:"points,omitempty"`
	Shade           *bool     `json:"shade,omitempty"`
	Num             int       `json:"num,omitempty"`
	Den             int       `json:"den,omitempty"`
	ShowFractionLbl *bool     `json:"showFractionLbl,omitempty"`
	AngleDeg        float64   `json:"angleDeg,omitempty"`
	Quadrant        string    `json:"quadrant,omitempty"` // NE|NW|SE|SW
	FromLabel       string    `json:"fromLabel,omitempty"`
	ToLabel         string    `json:"toLabel,omitempty"`
	DistanceLabel   string    `json:"distanceLabel,omitempty"`
	Categories      []string  `json:"categories,omitempty"`
	SeriesAName     string    `json:"seriesAName,omitempty"`
	SeriesBName     string    `json:"seriesBName,omitempty"`
	SeriesA         []float64 `json:"seriesA,omitempty"`
	SeriesB         []float64 `json:"seriesB,omitempty"`
}

// VocabUnitDef 描述 1000 词分关单元定义（对应 data/en_vocab_1000.json units[]）。
type VocabUnitDef struct {
	ID    string `json:"id"`
	Order int    `json:"order"`
	Label string `json:"label"`
}

// VocabWord 描述单个英语词汇条目（支持按单元递进抽词与智能干扰项生成）。
type VocabWord struct {
	ID        string   `json:"id"`
	Word      string   `json:"word"`
	Phonetic  string   `json:"phonetic,omitempty"`
	POS       string   `json:"pos,omitempty"`
	Zh        string   `json:"zh"`
	UnitID    string   `json:"unitId"`
	UnitOrder int      `json:"unitOrder"`
	Example   string   `json:"example,omitempty"`
	ExampleZh string   `json:"exampleZh,omitempty"`
	Tags      []string `json:"tags,omitempty"`
}

// VocabFile 对应可选的 data/en_vocab_1000.json 词库文件。
type VocabFile struct {
	SchemaVersion string         `json:"schemaVersion"`
	Units         []VocabUnitDef `json:"units"`
	Words         []VocabWord    `json:"words"`
}

// GridSpec 描述 grid_plot 互动网格画图题的参数（仅服务端保留 expectedPoints）。
type GridSpec struct {
	Cols           int      `json:"cols"`
	Rows           int      `json:"rows"`
	Mode           string   `json:"mode"` // symmetry|translate|triangle_area|parallelogram_area|trapezoid_area|plot_points
	AxisX          *int     `json:"axisX,omitempty"`
	AxisY          *int     `json:"axisY,omitempty"`
	GivenPoints    [][2]int `json:"givenPoints,omitempty"`
	TargetArea     float64  `json:"targetArea,omitempty"`
	TranslateDx    int      `json:"translateDx,omitempty"`
	TranslateDy    int      `json:"translateDy,omitempty"`
	ExpectedPoints [][2]int `json:"expectedPoints,omitempty"`
	PromptLabel    string   `json:"promptLabel,omitempty"`
}

type QuizTemplate struct {
	Kind                string         `json:"kind"`
	PromptTemplate      string         `json:"promptTemplate"`
	ExplanationTemplate string         `json:"explanationTemplate"`
	Params              map[string]int `json:"params"`
}

// EffectiveGradeInfo 是 ResolveEffectiveGrade 的计算输出。
type EffectiveGradeInfo struct {
	EffectiveGrade   string `json:"effectiveGrade"`
	RegisteredGrade  string `json:"registeredGrade"`
	EffectiveTerm    string `json:"effectiveTerm"`
	RegisteredTerm   string `json:"registeredTerm"`
	GradeAnchorYear  int    `json:"gradeAnchorYear"`
	AutoPromoteGrade bool   `json:"autoPromoteGrade"`
	PromotedCount    int    `json:"promotedCount"`
	NextPromoteAt    string `json:"nextPromoteAt"`
}

// Snapshot 是内存中不可变的完整目录快照，支持无锁读与原子热重载题库。
type Snapshot struct {
	CatalogHash string
	Mechas      *MechasFile
	Skills      *SkillsFile
	GachaPools  *GachaPoolsFile
	Progression *ProgressionFile
	QuizBank    *QuizBankFile
	Vocab       *VocabFile

	GradeByID   map[string]GradeDef
	SubjectByID map[string]SubjectDef
	ChipByID    map[string]ChipDef
	PoolByID    map[string]GachaPoolDef
	VocabByUnit map[int][]VocabWord
	VocabByID   map[string]VocabWord
}

// PublicCatalog 是 /api/catalog 对前端安全暴露的只读结构（不含题目答案与解析）。
type PublicCatalog struct {
	SchemaVersion string             `json:"schemaVersion"`
	CatalogHash   string             `json:"catalogHash"`
	Mechas        *MechasFile        `json:"mechas"`
	Skills        *SkillsFile        `json:"skills"`
	GachaPools    *GachaPoolsFile    `json:"gachaPools"`
	Progression   *ProgressionFile   `json:"progression"`
	QuizMeta      PublicQuizMetadata `json:"quizMeta"`
}

type PublicQuizUnitSummary struct {
	ID            string `json:"id"`
	Order         int    `json:"order"`
	Label         string `json:"label"`
	QuestionCount int    `json:"questionCount"`
}

type PublicQuizBankSummary struct {
	ID            string                  `json:"id"`
	Label         string                  `json:"label"`
	Grade         string                  `json:"grade"`
	Term          string                  `json:"term"`
	Subject       string                  `json:"subject"`
	TextbookNote  string                  `json:"textbookNote,omitempty"`
	QuestionCount int                     `json:"questionCount"`
	Enabled       bool                    `json:"enabled"`
	Units         []PublicQuizUnitSummary `json:"units,omitempty"`
}

type PublicQuizMetadata struct {
	DefaultRegion  string                  `json:"defaultRegion"`
	DefaultGrade   string                  `json:"defaultGrade"`
	DefaultTerm    string                  `json:"defaultTerm"`
	AcademicYear   AcademicYearConfig      `json:"academicYear"`
	Grades         []GradeDef              `json:"grades"`
	Subjects       []SubjectDef            `json:"subjects"`
	Banks          []PublicQuizBankSummary `json:"banks,omitempty"`
	QuestionCounts map[string]int          `json:"questionCounts"`
	TermCounts     map[string]int          `json:"termCounts,omitempty"`
	TotalEnabled   int                     `json:"totalEnabled"`
}
