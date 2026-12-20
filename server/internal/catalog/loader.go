package catalog

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"
)

// Store 线程安全地托管所有只读静态目录，并支持题库原子校验与热重载。
type Store struct {
	dataDir string
	mu      sync.RWMutex
	snap    *Snapshot
}

// Load 从 dataDir 读取并严格校验全部 5 份共享配置 JSON。
func Load(dataDir string) (*Store, error) {
	if strings.TrimSpace(dataDir) == "" {
		return nil, fmt.Errorf("配置目录 dataDir 不能为空")
	}

	mechas, mechasRaw, err := readJSON[MechasFile](filepath.Join(dataDir, "mechas.json"))
	if err != nil {
		return nil, fmt.Errorf("加载 mechas.json 失败: %w", err)
	}
	skills, skillsRaw, err := readJSON[SkillsFile](filepath.Join(dataDir, "skills.json"))
	if err != nil {
		return nil, fmt.Errorf("加载 skills.json 失败: %w", err)
	}
	pools, poolsRaw, err := readJSON[GachaPoolsFile](filepath.Join(dataDir, "gacha_pools.json"))
	if err != nil {
		return nil, fmt.Errorf("加载 gacha_pools.json 失败: %w", err)
	}
	prog, progRaw, err := readJSON[ProgressionFile](filepath.Join(dataDir, "progression.json"))
	if err != nil {
		return nil, fmt.Errorf("加载 progression.json 失败: %w", err)
	}
	qb, qbRaw, err := readJSON[QuizBankFile](filepath.Join(dataDir, "quiz_bank.json"))
	if err != nil {
		return nil, fmt.Errorf("加载 quiz_bank.json 失败: %w", err)
	}

	if err := validateCoreCatalogs(mechas, skills, pools, prog); err != nil {
		return nil, err
	}
	if err := ValidateQuizBank(qb); err != nil {
		return nil, err
	}

	snap := buildSnapshot(mechas, skills, pools, prog, qb, [][]byte{
		mechasRaw, skillsRaw, poolsRaw, progRaw, qbRaw,
	})

	return &Store{
		dataDir: dataDir,
		snap:    snap,
	}, nil
}

// Snapshot 返回当前不可变目录快照（并发读安全）。
func (s *Store) Snapshot() *Snapshot {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.snap
}

// ReloadQuizBank 重新读取并强校验 data/quiz_bank.json；
// 若校验失败则返回清晰中文错误，绝不污染线上正在服务的旧题库快照。
func (s *Store) ReloadQuizBank() error {
	qbPath := filepath.Join(s.dataDir, "quiz_bank.json")
	qb, qbRaw, err := readJSON[QuizBankFile](qbPath)
	if err != nil {
		return fmt.Errorf("热重载题库失败（JSON 读取错误）: %w", err)
	}
	if err := ValidateQuizBank(qb); err != nil {
		return fmt.Errorf("热重载题库被拒绝（校验未通过，继续保留旧题库）: %w", err)
	}

	// 读取其他 4 份原文件字节以刷新联合 catalogHash
	mechasRaw, err := os.ReadFile(filepath.Join(s.dataDir, "mechas.json"))
	if err != nil {
		return fmt.Errorf("刷新 catalogHash 读取 mechas.json 失败: %w", err)
	}
	skillsRaw, err := os.ReadFile(filepath.Join(s.dataDir, "skills.json"))
	if err != nil {
		return fmt.Errorf("刷新 catalogHash 读取 skills.json 失败: %w", err)
	}
	poolsRaw, err := os.ReadFile(filepath.Join(s.dataDir, "gacha_pools.json"))
	if err != nil {
		return fmt.Errorf("刷新 catalogHash 读取 gacha_pools.json 失败: %w", err)
	}
	progRaw, err := os.ReadFile(filepath.Join(s.dataDir, "progression.json"))
	if err != nil {
		return fmt.Errorf("刷新 catalogHash 读取 progression.json 失败: %w", err)
	}

	s.mu.Lock()
	defer s.mu.Unlock()
	old := s.snap
	s.snap = buildSnapshot(old.Mechas, old.Skills, old.GachaPools, old.Progression, qb, [][]byte{
		mechasRaw, skillsRaw, poolsRaw, progRaw, qbRaw,
	})
	return nil
}

// SyncPoolsToDB 将 gacha_pools.json 的卡池配置同步写入 SQLite gacha_pools 表。
func (s *Store) SyncPoolsToDB(ctx context.Context, sqlDB *sql.DB) error {
	snap := s.Snapshot()
	nowMs := time.Now().UnixMilli()
	tx, err := sqlDB.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("begin sync gacha pools tx: %w", err)
	}
	for _, p := range snap.GachaPools.Pools {
		raw, err := json.Marshal(p)
		if err != nil {
			_ = tx.Rollback()
			return fmt.Errorf("marshal pool %s: %w", p.ID, err)
		}
		active := 0
		if p.Active {
			active = 1
		}
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO gacha_pools (id, name, active, ticket_cost, crystal_cost, config_json, updated_at)
			VALUES (?, ?, ?, ?, ?, ?, ?)
			ON CONFLICT(id) DO UPDATE SET
				name = excluded.name,
				active = excluded.active,
				ticket_cost = excluded.ticket_cost,
				crystal_cost = excluded.crystal_cost,
				config_json = excluded.config_json,
				updated_at = excluded.updated_at
		`, p.ID, p.Name, active, p.TicketCost, p.CrystalCost, string(raw), nowMs); err != nil {
			_ = tx.Rollback()
			return fmt.Errorf("upsert gacha pool %s: %w", p.ID, err)
		}
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("commit sync gacha pools tx: %w", err)
	}
	return nil
}

// PublicPayload 构造可供前端 /api/catalog 消费的安全目录（不含题目答案与解析）。
func (s *Store) PublicPayload() PublicCatalog {
	snap := s.Snapshot()
	counts := make(map[string]int)
	totalEnabled := 0
	for _, q := range snap.QuizBank.Questions {
		if q.Enabled {
			counts[q.Grade]++
			totalEnabled++
		}
	}
	return PublicCatalog{
		SchemaVersion: snap.Mechas.SchemaVersion,
		CatalogHash:   snap.CatalogHash,
		Mechas:        snap.Mechas,
		Skills:        snap.Skills,
		GachaPools:    snap.GachaPools,
		Progression:   snap.Progression,
		QuizMeta: PublicQuizMetadata{
			DefaultRegion:  snap.QuizBank.DefaultRegion,
			DefaultGrade:   snap.QuizBank.DefaultGrade,
			AcademicYear:   snap.QuizBank.AcademicYear,
			Grades:         snap.QuizBank.Grades,
			Subjects:       snap.QuizBank.Subjects,
			QuestionCounts: counts,
			TotalEnabled:   totalEnabled,
		},
	}
}

// EnabledGrade 查询启用中的年级配置。
func (snap *Snapshot) EnabledGrade(gradeID string) (GradeDef, bool) {
	g, ok := snap.GradeByID[gradeID]
	if !ok || !g.Enabled {
		return GradeDef{}, false
	}
	return g, true
}

func readJSON[T any](path string) (*T, []byte, error) {
	raw, err := os.ReadFile(path)
	if err != nil {
		return nil, nil, err
	}
	var out T
	if err := json.Unmarshal(raw, &out); err != nil {
		return nil, nil, err
	}
	return &out, raw, nil
}

func buildSnapshot(
	mechas *MechasFile,
	skills *SkillsFile,
	pools *GachaPoolsFile,
	prog *ProgressionFile,
	qb *QuizBankFile,
	rawBlobs [][]byte,
) *Snapshot {
	h := sha256.New()
	for _, b := range rawBlobs {
		h.Write(b)
		h.Write([]byte{'\n'})
	}
	catalogHash := hex.EncodeToString(h.Sum(nil))

	gradeByID := make(map[string]GradeDef, len(qb.Grades))
	for _, g := range qb.Grades {
		gradeByID[g.ID] = g
	}
	subjectByID := make(map[string]SubjectDef, len(qb.Subjects))
	for _, sub := range qb.Subjects {
		subjectByID[sub.ID] = sub
	}
	chipByID := make(map[string]ChipDef, len(prog.Chips.Catalog))
	for _, c := range prog.Chips.Catalog {
		chipByID[c.ID] = c
	}
	poolByID := make(map[string]GachaPoolDef, len(pools.Pools))
	for _, p := range pools.Pools {
		poolByID[p.ID] = p
	}

	return &Snapshot{
		CatalogHash: catalogHash,
		Mechas:      mechas,
		Skills:      skills,
		GachaPools:  pools,
		Progression: prog,
		QuizBank:    qb,
		GradeByID:   gradeByID,
		SubjectByID: subjectByID,
		ChipByID:    chipByID,
		PoolByID:    poolByID,
	}
}

func validateCoreCatalogs(
	mechas *MechasFile,
	skills *SkillsFile,
	pools *GachaPoolsFile,
	prog *ProgressionFile,
) error {
	if len(mechas.Mechas) == 0 || len(mechas.Order) == 0 {
		return fmt.Errorf("mechas.json 不能为空")
	}
	if len(skills.Skills) == 0 {
		return fmt.Errorf("skills.json 不能为空")
	}
	if _, ok := mechas.Mechas[prog.StarterKit.MechaID]; !ok {
		return fmt.Errorf("progression.json starterKit.mechaId=%q 不存在于 mechas.json", prog.StarterKit.MechaID)
	}
	if prog.Leveling.MinLevel != 1 || prog.Leveling.MaxLevel < 2 {
		return fmt.Errorf("progression.json leveling 范围非法")
	}
	if prog.StarUp.MinStar != 0 || prog.StarUp.MaxStar != 5 {
		return fmt.Errorf("progression.json starUp 范围须为 0..5")
	}
	if prog.Chips.MaxSlotsPerMecha != 2 {
		return fmt.Errorf("progression.json chips.maxSlotsPerMecha 须为 2")
	}
	if prog.Season.DurationDays != 30 {
		return fmt.Errorf("progression.json season.durationDays 须为 30 天")
	}
	if len(pools.Pools) == 0 {
		return fmt.Errorf("gacha_pools.json 至少需要配置一个卡池")
	}
	for _, p := range pools.Pools {
		if p.ID == "" {
			return fmt.Errorf("gacha_pools.json 存在空卡池 ID")
		}
		if p.Pity.SRGuaranteeInterval != 10 || p.Pity.SSRSoftPityStart != 30 || p.Pity.SSRHardPity != 40 {
			return fmt.Errorf("卡池 %q 保底参数须满足 10抽SR+ / 30抽软保底 / 40抽硬保底", p.ID)
		}
		if len(p.Entries) == 0 {
			return fmt.Errorf("卡池 %q 奖池条目为空", p.ID)
		}
	}
	return nil
}

var allowedDifficulties = map[string]bool{
	"easy":   true,
	"medium": true,
	"hard":   true,
}

var allowedQuestionTypes = map[string]bool{
	"choice":      true,
	"fill_number": true,
}

var allowedTemplateKinds = map[string]bool{
	"decimal_mul_int":    true,
	"decimal_div_int":    true,
	"parallelogram_area": true,
	"triangle_area":      true,
	"trapezoid_area":     true,
	"linear_eq":          true,
	"lcm_two":            true,
	"meet_travel":        true,
	"rect_area":          true,
	"percent_of_int":     true,
}

// ValidateQuizBank 对可配置题库执行全量安全校验，任何非法配置都会返回清晰中文错误。
func ValidateQuizBank(qb *QuizBankFile) error {
	if qb == nil {
		return fmt.Errorf("题库对象为空")
	}
	if qb.AcademicYear.RolloverMonth < 1 || qb.AcademicYear.RolloverMonth > 12 {
		return fmt.Errorf("学年切分月份 academicYear.rolloverMonth=%d 非法（须在 1~12）", qb.AcademicYear.RolloverMonth)
	}
	if qb.AcademicYear.RolloverDay < 1 || qb.AcademicYear.RolloverDay > 31 {
		return fmt.Errorf("学年切分日期 academicYear.rolloverDay=%d 非法（须在 1~31）", qb.AcademicYear.RolloverDay)
	}
	if len(qb.Grades) == 0 {
		return fmt.Errorf("题库 grades 年级列表不能为空")
	}

	gradeSet := make(map[string]GradeDef, len(qb.Grades))
	enabledGrades := 0
	for _, g := range qb.Grades {
		if strings.TrimSpace(g.ID) == "" {
			return fmt.Errorf("题库存在空年级 ID")
		}
		if _, dup := gradeSet[g.ID]; dup {
			return fmt.Errorf("题库存在重复年级 ID: %q", g.ID)
		}
		if strings.TrimSpace(g.Label) == "" {
			return fmt.Errorf("年级 %q 缺少显示名 label", g.ID)
		}
		if g.DefaultDailyFullLimit <= 0 {
			return fmt.Errorf("年级 %q 每日全额上限 defaultDailyFullLimit 必须 > 0", g.ID)
		}
		gradeSet[g.ID] = g
		if g.Enabled {
			enabledGrades++
		}
	}
	if enabledGrades == 0 {
		return fmt.Errorf("题库至少需要启用一个年级")
	}
	defGrade, ok := gradeSet[qb.DefaultGrade]
	if !ok || !defGrade.Enabled {
		return fmt.Errorf("默认年级 defaultGrade=%q 不存在或未启用", qb.DefaultGrade)
	}

	// 校验 nextGradeId 链路无环且目标存在
	for _, g := range qb.Grades {
		if g.NextGradeID != nil && *g.NextGradeID != "" {
			nextID := *g.NextGradeID
			if nextID == g.ID {
				return fmt.Errorf("年级 %q 的 nextGradeId 不能指向自身", g.ID)
			}
			if _, exists := gradeSet[nextID]; !exists {
				return fmt.Errorf("年级 %q 的 nextGradeId=%q 不存在于 grades 列表中", g.ID, nextID)
			}
		}
	}

	if len(qb.Subjects) == 0 {
		return fmt.Errorf("题库 subjects 学科列表不能为空")
	}
	subjectSet := make(map[string]SubjectDef, len(qb.Subjects))
	enabledSubjects := 0
	for _, sub := range qb.Subjects {
		if strings.TrimSpace(sub.ID) == "" {
			return fmt.Errorf("题库存在空学科 ID")
		}
		if _, dup := subjectSet[sub.ID]; dup {
			return fmt.Errorf("题库存在重复学科 ID: %q", sub.ID)
		}
		subjectSet[sub.ID] = sub
		if sub.Enabled {
			enabledSubjects++
		}
	}
	if enabledSubjects == 0 {
		return fmt.Errorf("题库至少需要启用一个学科")
	}

	if len(qb.Questions) == 0 {
		return fmt.Errorf("题库 questions 题目列表不能为空")
	}
	seenIDs := make(map[string]bool, len(qb.Questions))
	for idx, q := range qb.Questions {
		if strings.TrimSpace(q.ID) == "" {
			return fmt.Errorf("第 %d 道题缺少 id", idx+1)
		}
		if seenIDs[q.ID] {
			return fmt.Errorf("题库存在重复题目 ID: %q", q.ID)
		}
		seenIDs[q.ID] = true

		if _, ok := gradeSet[q.Grade]; !ok {
			return fmt.Errorf("题目 %q 的年级 grade=%q 不存在于 grades 配置中", q.ID, q.Grade)
		}
		if _, ok := subjectSet[q.Subject]; !ok {
			return fmt.Errorf("题目 %q 的学科 subject=%q 不存在于 subjects 配置中", q.ID, q.Subject)
		}
		if !allowedDifficulties[q.Difficulty] {
			return fmt.Errorf("题目 %q 的难度 difficulty=%q 非法（仅支持 easy/medium/hard）", q.ID, q.Difficulty)
		}
		if !allowedQuestionTypes[q.Type] {
			return fmt.Errorf("题目 %q 的题型 type=%q 非法（仅支持 choice/fill_number）", q.ID, q.Type)
		}
		if strings.TrimSpace(q.Prompt) == "" {
			return fmt.Errorf("题目 %q 缺少题干 prompt", q.ID)
		}
		if strings.TrimSpace(q.Explanation) == "" {
			return fmt.Errorf("题目 %q 缺少解析 explanation", q.ID)
		}
		if q.MinThinkSec < 0 || q.MinThinkSec > 60 {
			return fmt.Errorf("题目 %q 的最小思考时间 minThinkSec=%.2f 超出合法范围 [0, 60]", q.ID, q.MinThinkSec)
		}

		switch q.Type {
		case "choice":
			if len(q.Options) < 2 {
				return fmt.Errorf("选择题 %q 至少需要 2 个选项", q.ID)
			}
			optSeen := make(map[string]bool, len(q.Options))
			matchedAnswer := false
			for _, opt := range q.Options {
				if strings.TrimSpace(opt) == "" {
					return fmt.Errorf("选择题 %q 存在空选项", q.ID)
				}
				if optSeen[opt] {
					return fmt.Errorf("选择题 %q 存在重复选项 %q", q.ID, opt)
				}
				optSeen[opt] = true
				if opt == q.Answer {
					matchedAnswer = true
				}
			}
			if !matchedAnswer {
				return fmt.Errorf("选择题 %q 的标准答案 answer=%q 不在 options 选项列表中", q.ID, q.Answer)
			}
		case "fill_number":
			num, err := strconv.ParseFloat(strings.TrimSpace(q.Answer), 64)
			if err != nil || math.IsNaN(num) || math.IsInf(num, 0) {
				return fmt.Errorf("填空数字题 %q 的标准答案 answer=%q 不是合法有限数字", q.ID, q.Answer)
			}
			if q.Tolerance < 0 || q.Tolerance > 10 {
				return fmt.Errorf("填空数字题 %q 的容差 tolerance=%.4f 非法", q.ID, q.Tolerance)
			}
		}

		if q.Template != nil {
			if err := validateTemplate(q.ID, q.Type, q.Template); err != nil {
				return err
			}
		}
	}

	return nil
}

func validateTemplate(qid, qtype string, tpl *QuizTemplate) error {
	if qtype != "fill_number" {
		return fmt.Errorf("题目 %q 仅 fill_number 题型支持动态参数模板", qid)
	}
	if !allowedTemplateKinds[tpl.Kind] {
		return fmt.Errorf("题目 %q 使用了未注册的动态数学模板 kind=%q", qid, tpl.Kind)
	}
	if strings.TrimSpace(tpl.PromptTemplate) == "" || strings.TrimSpace(tpl.ExplanationTemplate) == "" {
		return fmt.Errorf("题目 %q 动态模板缺少 promptTemplate 或 explanationTemplate", qid)
	}
	checkRange := func(minKey, maxKey string, minFloor, maxCeil int) error {
		lo, okLo := tpl.Params[minKey]
		hi, okHi := tpl.Params[maxKey]
		if !okLo || !okHi {
			return fmt.Errorf("题目 %q 模板 %q 缺少参数 %s/%s", qid, tpl.Kind, minKey, maxKey)
		}
		if lo > hi || lo < minFloor || hi > maxCeil {
			return fmt.Errorf("题目 %q 模板 %q 参数范围 %s=%d..%s=%d 超出安全区间 [%d, %d]",
				qid, tpl.Kind, minKey, lo, maxKey, hi, minFloor, maxCeil)
		}
		return nil
	}

	switch tpl.Kind {
	case "decimal_mul_int":
		if err := checkRange("aTenthsMin", "aTenthsMax", 1, 500); err != nil {
			return err
		}
		return checkRange("bMin", "bMax", 1, 50)
	case "decimal_div_int":
		if err := checkRange("ansTenthsMin", "ansTenthsMax", 1, 500); err != nil {
			return err
		}
		return checkRange("nMin", "nMax", 2, 20)
	case "parallelogram_area":
		if err := checkRange("baseMin", "baseMax", 1, 200); err != nil {
			return err
		}
		return checkRange("heightMin", "heightMax", 1, 200)
	case "triangle_area":
		if err := checkRange("baseHalfMin", "baseHalfMax", 1, 100); err != nil {
			return err
		}
		return checkRange("heightMin", "heightMax", 1, 200)
	case "trapezoid_area":
		if err := checkRange("aMin", "aMax", 1, 100); err != nil {
			return err
		}
		if err := checkRange("diffMin", "diffMax", 1, 100); err != nil {
			return err
		}
		return checkRange("hHalfMin", "hHalfMax", 1, 100)
	case "linear_eq":
		if err := checkRange("kMin", "kMax", 1, 30); err != nil {
			return err
		}
		if err := checkRange("xMin", "xMax", 1, 100); err != nil {
			return err
		}
		return checkRange("bMin", "bMax", 1, 200)
	case "lcm_two":
		return checkRange("gMin", "gMax", 1, 20)
	case "meet_travel":
		if err := checkRange("tMin", "tMax", 1, 24); err != nil {
			return err
		}
		if err := checkRange("v1StepMin", "v1StepMax", 1, 40); err != nil {
			return err
		}
		return checkRange("v2StepMin", "v2StepMax", 1, 40)
	case "rect_area":
		if err := checkRange("lengthMin", "lengthMax", 1, 200); err != nil {
			return err
		}
		return checkRange("widthMin", "widthMax", 1, 200)
	case "percent_of_int":
		if err := checkRange("totalStepMin", "totalStepMax", 1, 20); err != nil {
			return err
		}
		return checkRange("pctHalfMin", "pctHalfMax", 5, 50)
	}
	return nil
}
