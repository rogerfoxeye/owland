package catalog

import "encoding/json"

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
		QuestionsPerBattle: 5,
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
	MatchCreditsLos int             `json:"matchCreditsLoss"`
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
	IncentiveModel           string                      `json:"incentiveModel"`
	SetSize                  int                         `json:"setSize"`
	DailyEyeCareCap          DailyEyeCareCapConfig       `json:"dailyEyeCareCap"`
	PerCorrectRewards        map[string]QuizRewardAmount `json:"perCorrectRewards"`
	AttemptMultipliers       AttemptMultiplierConfig     `json:"attemptMultipliers"`
	ExplanationReadLockSec   int                         `json:"explanationReadLockSec"`
	ChestsByFirstTryCorrect  map[string]ChestRewardSpec  `json:"chestsByFirstTryCorrect"`
	AntiGuess                AntiGuessConfig             `json:"antiGuess"`
}

type DailyEyeCareCapConfig struct {
	FullRewardLimit      int     `json:"fullRewardLimit"`
	FullRewardMultiplier float64 `json:"fullRewardMultiplier"`
	HalfRewardLimit      int     `json:"halfRewardLimit"`
	HalfRewardMultiplier float64 `json:"halfRewardMultiplier"`
	OverCapMultiplier    float64 `json:"overCapMultiplier"`
	ReminderMessage      string  `json:"reminderMessage"`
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

// QuizBankFile 对应 100% 年级与题目可配置的 data/quiz_bank.json。
type QuizBankFile struct {
	SchemaVersion string             `json:"schemaVersion"`
	DefaultRegion string             `json:"defaultRegion"`
	DefaultGrade  string             `json:"defaultGrade"`
	AcademicYear  AcademicYearConfig `json:"academicYear"`
	Grades        []GradeDef         `json:"grades"`
	Subjects      []SubjectDef       `json:"subjects"`
	Questions     []QuizQuestion     `json:"questions"`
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
	ID       string `json:"id"`
	Label    string `json:"label"`
	ColorHex string `json:"colorHex"`
	Enabled  bool   `json:"enabled"`
}

type QuizQuestion struct {
	ID                string         `json:"id"`
	Region            string         `json:"region"`
	Grade             string         `json:"grade"`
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

// QuizFigure 描述结构化安全几何/分数图示参数（禁止原始 SVG 字符串）。
type QuizFigure struct {
	Kind            string   `json:"kind"` // rect|parallelogram|triangle|trapezoid|composite_L|shaded_rect_triangle|grid_shape|fraction_bar|fraction_circle
	Width           float64  `json:"width,omitempty"`
	Height          float64  `json:"height,omitempty"`
	Base            float64  `json:"base,omitempty"`
	Top             float64  `json:"top,omitempty"`
	Bottom          float64  `json:"bottom,omitempty"`
	Slant           float64  `json:"slant,omitempty"`
	W1              float64  `json:"w1,omitempty"`
	H1              float64  `json:"h1,omitempty"`
	W2              float64  `json:"w2,omitempty"`
	H2              float64  `json:"h2,omitempty"`
	CutBase         float64  `json:"cutBase,omitempty"`
	CutHeight       float64  `json:"cutHeight,omitempty"`
	Variant         string   `json:"variant,omitempty"` // acute|right|obtuse
	Unit            string   `json:"unit,omitempty"`
	ShowAltitude    *bool    `json:"showAltitude,omitempty"`
	Label           string   `json:"label,omitempty"`
	Cols            int      `json:"cols,omitempty"`
	Rows            int      `json:"rows,omitempty"`
	Points          [][2]int `json:"points,omitempty"`
	Shade           *bool    `json:"shade,omitempty"`
	Num             int      `json:"num,omitempty"`
	Den             int      `json:"den,omitempty"`
	ShowFractionLbl *bool    `json:"showFractionLbl,omitempty"`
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

	GradeByID   map[string]GradeDef
	SubjectByID map[string]SubjectDef
	ChipByID    map[string]ChipDef
	PoolByID    map[string]GachaPoolDef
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

type PublicQuizMetadata struct {
	DefaultRegion  string             `json:"defaultRegion"`
	DefaultGrade   string             `json:"defaultGrade"`
	AcademicYear   AcademicYearConfig `json:"academicYear"`
	Grades         []GradeDef         `json:"grades"`
	Subjects       []SubjectDef       `json:"subjects"`
	QuestionCounts map[string]int     `json:"questionCounts"`
	TotalEnabled   int                `json:"totalEnabled"`
}
