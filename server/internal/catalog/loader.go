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
	"sort"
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
	qb, qbBlobs, err := loadMergedQuizBank(dataDir)
	if err != nil {
		return nil, fmt.Errorf("加载 quiz_bank.json 失败: %w", err)
	}
	vocab, vocabRaw, err := loadOptionalVocabFile(dataDir)
	if err != nil {
		return nil, err
	}

	if err := validateCoreCatalogs(mechas, skills, pools, prog); err != nil {
		return nil, err
	}
	if err := ValidateQuizBank(qb); err != nil {
		return nil, err
	}
	if err := validateVocabDependency(qb, vocab); err != nil {
		return nil, err
	}

	allBlobs := [][]byte{mechasRaw, skillsRaw, poolsRaw, progRaw}
	allBlobs = append(allBlobs, qbBlobs...)
	if len(vocabRaw) > 0 {
		allBlobs = append(allBlobs, vocabRaw)
	}
	snap := buildSnapshot(mechas, skills, pools, prog, qb, vocab, allBlobs)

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

// ReloadQuizBank 重新读取并强校验 data/quiz_bank.json 及其引用的全部 data/quiz_banks/*.json；
// 若校验失败则返回清晰中文错误，绝不污染线上正在服务的旧题库快照。
func (s *Store) ReloadQuizBank() error {
	qb, qbBlobs, err := loadMergedQuizBank(s.dataDir)
	if err != nil {
		return fmt.Errorf("热重载题库失败（JSON 读取错误）: %w", err)
	}
	if err := ValidateQuizBank(qb); err != nil {
		return fmt.Errorf("热重载题库被拒绝（校验未通过，继续保留旧题库）: %w", err)
	}
	vocab, vocabRaw, err := loadOptionalVocabFile(s.dataDir)
	if err != nil {
		return fmt.Errorf("热重载词库失败（继续保留旧题库）: %w", err)
	}
	if err := validateVocabDependency(qb, vocab); err != nil {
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
	allBlobs := [][]byte{mechasRaw, skillsRaw, poolsRaw, progRaw}
	allBlobs = append(allBlobs, qbBlobs...)
	if len(vocabRaw) > 0 {
		allBlobs = append(allBlobs, vocabRaw)
	}
	s.snap = buildSnapshot(old.Mechas, old.Skills, old.GachaPools, old.Progression, qb, vocab, allBlobs)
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
	termCounts := make(map[string]int)
	bankUnitCounts := make(map[string]map[string]int)
	bankTotals := make(map[string]int)
	totalEnabled := 0
	for _, q := range snap.QuizBank.Questions {
		if !q.Enabled {
			continue
		}
		counts[q.Grade]++
		totalEnabled++
		if q.Grade != "all" {
			qt := strings.ToLower(strings.TrimSpace(q.Term))
			if qt == "a" || qt == "b" {
				termCounts[q.Grade+":"+qt]++
			} else {
				termCounts[q.Grade+":a"]++
				termCounts[q.Grade+":b"]++
			}
		}
		if q.BankID != "" {
			bankTotals[q.BankID]++
			if q.UnitID != "" {
				if bankUnitCounts[q.BankID] == nil {
					bankUnitCounts[q.BankID] = make(map[string]int)
				}
				bankUnitCounts[q.BankID][q.UnitID]++
			}
		}
	}

	bankSummaries := make([]PublicQuizBankSummary, 0, len(snap.QuizBank.Banks))
	for _, b := range snap.QuizBank.Banks {
		units := make([]PublicQuizUnitSummary, 0, len(b.Units))
		for _, u := range b.Units {
			uc := 0
			if m := bankUnitCounts[b.ID]; m != nil {
				uc = m[u.ID]
			}
			units = append(units, PublicQuizUnitSummary{
				ID:            u.ID,
				Order:         u.Order,
				Label:         u.Label,
				QuestionCount: uc,
			})
		}
		sort.Slice(units, func(i, j int) bool { return units[i].Order < units[j].Order })
		bankSummaries = append(bankSummaries, PublicQuizBankSummary{
			ID:            b.ID,
			Label:         b.Label,
			Grade:         b.Grade,
			Term:          b.Term,
			Subject:       b.Subject,
			TextbookNote:  b.TextbookNote,
			QuestionCount: bankTotals[b.ID],
			Enabled:       b.Enabled,
			Units:         units,
		})
	}

	defTerm := NormalizeTerm(snap.QuizBank.DefaultTerm)
	return PublicCatalog{
		SchemaVersion: snap.Mechas.SchemaVersion,
		CatalogHash:   snap.CatalogHash,
		Mechas:        snap.Mechas,
		Skills:        snap.Skills,
		GachaPools:    snap.GachaPools.WeeklyPools(time.Now()),
		Progression:   snap.Progression,
		QuizMeta: PublicQuizMetadata{
			DefaultRegion:  snap.QuizBank.DefaultRegion,
			DefaultGrade:   snap.QuizBank.DefaultGrade,
			DefaultTerm:    defTerm,
			AcademicYear:   snap.QuizBank.AcademicYear,
			Grades:         snap.QuizBank.Grades,
			Subjects:       snap.QuizBank.Subjects,
			Banks:          bankSummaries,
			QuestionCounts: counts,
			TermCounts:     termCounts,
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

func resolveSafeDataSubpath(dataDir, rel string) (string, error) {
	clean := strings.TrimSpace(rel)
	if clean == "" {
		return "", fmt.Errorf("题库包 file 路径不能为空")
	}
	if strings.ContainsRune(clean, 0) || strings.Contains(clean, `\`) || filepath.IsAbs(clean) || strings.HasPrefix(clean, "/") {
		return "", fmt.Errorf("题库包 file=%q 必须是 dataDir 内的相对路径", rel)
	}
	absBase, err := filepath.Abs(dataDir)
	if err != nil {
		return "", err
	}
	absTarget, err := filepath.Abs(filepath.Join(absBase, filepath.FromSlash(clean)))
	if err != nil {
		return "", err
	}
	relCheck, err := filepath.Rel(absBase, absTarget)
	if err != nil || relCheck == "." || relCheck == ".." || strings.HasPrefix(relCheck, ".."+string(filepath.Separator)) {
		return "", fmt.Errorf("题库包 file=%q 禁止越出 data 目录", rel)
	}
	return absTarget, nil
}

// loadMergedQuizBank 读取 quiz_bank.json，若存在 banks[] 清单则安全加载并合并各分册题库文件（保留单文件兼容）。
func loadMergedQuizBank(dataDir string) (*QuizBankFile, [][]byte, error) {
	manifestPath := filepath.Join(dataDir, "quiz_bank.json")
	qb, qbRaw, err := readJSON[QuizBankFile](manifestPath)
	if err != nil {
		return nil, nil, err
	}
	blobs := [][]byte{qbRaw}
	if len(qb.Banks) == 0 {
		return qb, blobs, nil
	}

	seenBankIDs := make(map[string]bool, len(qb.Banks))
	mergedQuestions := append([]QuizQuestion(nil), qb.Questions...)
	for i := range qb.Banks {
		ref := &qb.Banks[i]
		ref.ID = strings.TrimSpace(ref.ID)
		if ref.ID == "" {
			return nil, nil, fmt.Errorf("banks[%d] 缺少 id", i)
		}
		if seenBankIDs[ref.ID] {
			return nil, nil, fmt.Errorf("quiz_bank.json 存在重复题库包 ID: %q", ref.ID)
		}
		seenBankIDs[ref.ID] = true

		bankPath, err := resolveSafeDataSubpath(dataDir, ref.File)
		if err != nil {
			return nil, nil, err
		}
		pack, packRaw, err := readJSON[QuizBankPackFile](bankPath)
		if err != nil {
			return nil, nil, fmt.Errorf("读取分册题库 %q (%s) 失败: %w", ref.ID, ref.File, err)
		}
		blobs = append(blobs, packRaw)

		if ref.Grade == "" {
			ref.Grade = pack.Grade
		}
		if ref.Term == "" {
			ref.Term = pack.Term
		}
		ref.Term = strings.ToLower(strings.TrimSpace(ref.Term))
		if ref.Term == "" {
			ref.Term = "all"
		}
		if ref.Term != "a" && ref.Term != "b" && ref.Term != "all" {
			return nil, nil, fmt.Errorf("题库包 %q 的 term=%q 非法（仅支持 a/b/all）", ref.ID, ref.Term)
		}
		if ref.Subject == "" {
			ref.Subject = pack.Subject
		}
		if ref.Subject == "" {
			ref.Subject = "all"
		}
		if ref.Region == "" {
			ref.Region = pack.Region
		}
		if ref.Region == "" {
			ref.Region = qb.DefaultRegion
		}
		if ref.TextbookNote == "" {
			ref.TextbookNote = pack.TextbookNote
		}
		if ref.Label == "" {
			ref.Label = pack.Label
		}

		// 校验单元清单（ID 唯一、order > 0 且唯一）
		unitByID := make(map[string]QuizUnitDef, len(pack.Units))
		unitOrderSeen := make(map[int]bool, len(pack.Units))
		for _, u := range pack.Units {
			uid := strings.TrimSpace(u.ID)
			if uid == "" || strings.TrimSpace(u.Label) == "" {
				return nil, nil, fmt.Errorf("题库包 %q 存在空单元 ID 或名称", ref.ID)
			}
			if u.Order <= 0 {
				return nil, nil, fmt.Errorf("题库包 %q 单元 %q 的 order=%d 必须 > 0", ref.ID, uid, u.Order)
			}
			if _, dup := unitByID[uid]; dup {
				return nil, nil, fmt.Errorf("题库包 %q 存在重复单元 ID: %q", ref.ID, uid)
			}
			if unitOrderSeen[u.Order] {
				return nil, nil, fmt.Errorf("题库包 %q 存在重复单元序号 order=%d", ref.ID, u.Order)
			}
			unitByID[uid] = u
			unitOrderSeen[u.Order] = true
		}
		ref.Units = append([]QuizUnitDef(nil), pack.Units...)

		for _, q := range pack.Questions {
			q.BankID = ref.ID
			if strings.TrimSpace(q.Region) == "" {
				q.Region = ref.Region
			}
			if strings.TrimSpace(q.Grade) == "" {
				q.Grade = ref.Grade
			}
			q.Term = strings.ToLower(strings.TrimSpace(q.Term))
			if q.Term == "" {
				q.Term = ref.Term
			}
			if q.Term != "a" && q.Term != "b" && q.Term != "all" {
				return nil, nil, fmt.Errorf("题目 %q 的 term=%q 非法（仅支持 a/b/all）", q.ID, q.Term)
			}
			if strings.TrimSpace(q.Subject) == "" && ref.Subject != "all" {
				q.Subject = ref.Subject
			}
			if strings.TrimSpace(q.UnitID) != "" {
				if len(unitByID) > 0 {
					uDef, ok := unitByID[q.UnitID]
					if !ok {
						return nil, nil, fmt.Errorf("题目 %q 引用了题库包 %q 中不存在的单元 %q", q.ID, ref.ID, q.UnitID)
					}
					q.UnitLabel = uDef.Label
					q.UnitOrder = uDef.Order
				}
			}
			if !ref.Enabled {
				q.Enabled = false
			}
			mergedQuestions = append(mergedQuestions, q)
		}
	}
	qb.Questions = mergedQuestions
	return qb, blobs, nil
}

func loadOptionalVocabFile(dataDir string) (*VocabFile, []byte, error) {
	path := filepath.Join(dataDir, "en_vocab_1000.json")
	raw, err := os.ReadFile(path)
	if err != nil {
		if os.IsNotExist(err) {
			return nil, nil, nil
		}
		return nil, nil, fmt.Errorf("加载 en_vocab_1000.json 失败: %w", err)
	}
	var vf VocabFile
	if err := json.Unmarshal(raw, &vf); err != nil {
		return nil, nil, fmt.Errorf("解析 en_vocab_1000.json 失败: %w", err)
	}
	if err := ValidateVocabFile(&vf); err != nil {
		return nil, nil, fmt.Errorf("校验 en_vocab_1000.json 失败: %w", err)
	}
	return &vf, raw, nil
}

// ValidateVocabFile 严格校验 1000 词库：非空唯一 id、唯一小写 word、unitOrder >= 1、非空 zh、合法 unitId。
func ValidateVocabFile(vf *VocabFile) error {
	if vf == nil {
		return fmt.Errorf("词库对象为空")
	}
	if len(vf.Units) == 0 {
		return fmt.Errorf("词库 units 单元列表不能为空")
	}
	unitByID := make(map[string]VocabUnitDef, len(vf.Units))
	unitOrderSeen := make(map[int]bool, len(vf.Units))
	for i := range vf.Units {
		vf.Units[i].ID = strings.TrimSpace(vf.Units[i].ID)
		vf.Units[i].Label = strings.TrimSpace(vf.Units[i].Label)
		u := vf.Units[i]
		uid := u.ID
		if uid == "" || u.Label == "" {
			return fmt.Errorf("词库 units[%d] 缺少 id 或 label", i)
		}
		if u.Order < 1 {
			return fmt.Errorf("词库单元 %q 的 order=%d 必须 >= 1", uid, u.Order)
		}
		if _, dup := unitByID[uid]; dup {
			return fmt.Errorf("词库存在重复单元 ID: %q", uid)
		}
		if unitOrderSeen[u.Order] {
			return fmt.Errorf("词库存在重复单元序号 order=%d", u.Order)
		}
		unitByID[uid] = u
		unitOrderSeen[u.Order] = true
	}
	if len(vf.Words) < 4 {
		return fmt.Errorf("词库 words 单词列表至少需要 4 个词条（用于生成 4 选 1 干扰项）")
	}
	seenIDs := make(map[string]bool, len(vf.Words))
	seenWords := make(map[string]bool, len(vf.Words))
	for i := range vf.Words {
		w := &vf.Words[i]
		w.ID = strings.TrimSpace(w.ID)
		w.Word = strings.TrimSpace(w.Word)
		w.Zh = strings.TrimSpace(w.Zh)
		w.UnitID = strings.TrimSpace(w.UnitID)
		id := w.ID
		if id == "" {
			return fmt.Errorf("词库 words[%d] 缺少 id", i)
		}
		if seenIDs[id] {
			return fmt.Errorf("词库存在重复单词 ID: %q", id)
		}
		seenIDs[id] = true

		wordClean := w.Word
		if wordClean == "" {
			return fmt.Errorf("词库单词 %q 缺少英文 word", id)
		}
		wordLower := strings.ToLower(wordClean)
		if seenWords[wordLower] {
			return fmt.Errorf("词库存在重复英文单词: %q (id=%q)", wordClean, id)
		}
		seenWords[wordLower] = true

		if w.Zh == "" {
			return fmt.Errorf("词库单词 %q (%s) 缺少中文释义 zh", id, wordClean)
		}
		uDef, ok := unitByID[w.UnitID]
		if !ok {
			return fmt.Errorf("词库单词 %q 引用了不存在的单元 unitId=%q", id, w.UnitID)
		}
		if w.UnitOrder < 1 {
			return fmt.Errorf("词库单词 %q 的 unitOrder=%d 必须 >= 1", id, w.UnitOrder)
		}
		if w.UnitOrder != uDef.Order {
			return fmt.Errorf("词库单词 %q 的 unitOrder=%d 与单元 %q 的 order=%d 不一致", id, w.UnitOrder, uDef.ID, uDef.Order)
		}
	}
	return nil
}

func hasASCIISpellOrderWord(words []VocabWord) bool {
	for _, w := range words {
		if len(w.Word) < 3 || len(w.Word) > 12 {
			continue
		}
		allASCII := true
		for i := 0; i < len(w.Word); i++ {
			ch := w.Word[i]
			if !((ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z')) {
				allASCII = false
				break
			}
		}
		if allASCII {
			return true
		}
	}
	return false
}

func IsVocabTemplateKind(kind string) bool {
	return vocabTemplateKinds[kind]
}

func validateVocabDependency(qb *QuizBankFile, vocab *VocabFile) error {
	if qb == nil {
		return nil
	}
	hasVocabTpl := false
	hasSpellOrder := false
	for _, q := range qb.Questions {
		if q.Template != nil && vocabTemplateKinds[q.Template.Kind] {
			hasVocabTpl = true
			if q.Template.Kind == "vocab_spell_order" {
				hasSpellOrder = true
			}
		}
	}
	if hasVocabTpl && (vocab == nil || len(vocab.Words) < 4) {
		return fmt.Errorf("题库包含 vocab_* 词汇动态模板题目，但缺少有效词库文件 data/en_vocab_1000.json")
	}
	if hasSpellOrder && !hasASCIISpellOrderWord(vocab.Words) {
		return fmt.Errorf("题库包含 vocab_spell_order 模板，但词库中没有任何长度 3~12 的纯英文字母单词")
	}
	return nil
}

func buildSnapshot(
	mechas *MechasFile,
	skills *SkillsFile,
	pools *GachaPoolsFile,
	prog *ProgressionFile,
	qb *QuizBankFile,
	vocab *VocabFile,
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
	vocabByUnit := make(map[int][]VocabWord)
	vocabByID := make(map[string]VocabWord)
	if vocab != nil {
		vocabByID = make(map[string]VocabWord, len(vocab.Words))
		for _, w := range vocab.Words {
			vocabByID[w.ID] = w
			vocabByUnit[w.UnitOrder] = append(vocabByUnit[w.UnitOrder], w)
		}
	}

	return &Snapshot{
		CatalogHash: catalogHash,
		Mechas:      mechas,
		Skills:      skills,
		GachaPools:  pools,
		Progression: prog,
		QuizBank:    qb,
		Vocab:       vocab,
		GradeByID:   gradeByID,
		SubjectByID: subjectByID,
		ChipByID:    chipByID,
		PoolByID:    poolByID,
		VocabByUnit: vocabByUnit,
		VocabByID:   vocabByID,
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
	"choice":        true,
	"true_false":    true,
	"multi_choice":  true,
	"fill_number":   true,
	"multi_blank":   true,
	"fill_text":     true,
	"order_tokens":  true,
	"listen_choice": true,
	"grid_plot":     true,
}

var allowedTemplateKinds = map[string]bool{
	"math_practice":              true,
	"decimal_mul_int":           true,
	"decimal_div_int":           true,
	"parallelogram_area":        true,
	"triangle_area":             true,
	"trapezoid_area":            true,
	"linear_eq":                 true,
	"lcm_two":                   true,
	"meet_travel":               true,
	"rect_area":                 true,
	"percent_of_int":            true,
	"composite_L_area":          true,
	"shaded_rect_triangle":      true,
	"parallelogram_find_height": true,
	"gcd_lcm_pair":              true,
	"div_remainder":             true,
	"rect_area_perimeter":       true,
	"fraction_add_sub":          true,
	"fraction_mul":              true,
	"fraction_div":              true,
	"cuboid_surface_area":       true,
	"cuboid_volume":             true,
	"ax_plus_bx_eq":             true,
	"lcm_three":                 true,
	"lcm_cycle_word":            true,
	"lcm_tile_square":           true,
	"curtain_twin_squares":      true,
	"curtain_twin_squares_small": true,
	"curtain_parallel_slide":    true,
	"curtain_trapezoid_dual":    true,
	"curtain_path_shift":        true,
	"half_model_area":           true,
	"equal_height_split":        true,
	"trapezoid_find_base":       true,
	"triangle_find_height":      true,
	"decimal_div_remainder":     true,
	"decimal_shift_diff":        true,
	"decimal_taxi_fare":         true,
	"decimal_cycle_digit":       true,
	"gcd_cut_squares":           true,
	"gcd_pack_groups":           true,
	"lcm_rem_plus":              true,
	"lcm_rem_minus":             true,
	"lcm_range_filter":          true,
	"gcd_lcm_find_other":        true,
	"lcm_tree_overlap":          true,
	"fraction_prop_add":         true,
	"fraction_unit_gap":         true,
	"chicken_rabbit_basic":      true,
	"chicken_rabbit_penalty":    true,
	"dot_pattern_seq":           true,
	"factors_div_235":           true,
	"consecutive_odd_sum":       true,
	"frac_clever_cancel":        true,
	"cuboid_cut_surface":        true,
	"cuboid_exposed_corner":     true,
	"cuboid_wrap_min":           true,
	"frac_discount_multi":       true,
	"cuboid_water_rise":         true,
	"cuboid_water_overflow":     true,
	"cuboid_forging_melt":       true,
	"cuboid_pack_cubes":         true,
	"frac_unit1_reverse":        true,
	"frac_work_collab":          true,
	"pos_reverse_bearing":       true,
	"eq_chase_travel":           true,
	"eq_surplus_deficit":        true,
	"eq_age_multiple":           true,
	"avg_trim_score":            true,
	"vocab_en_to_zh":            true,
	"vocab_zh_to_en":            true,
	"vocab_spell_order":         true,
	"vocab_spell_en":            true,
}

var vocabTemplateKinds = map[string]bool{
	"vocab_en_to_zh":    true,
	"vocab_zh_to_en":    true,
	"vocab_spell_order": true,
	"vocab_spell_en":    true,
}

var multiBlankTemplateKinds = map[string]bool{
	"gcd_lcm_pair":          true,
	"div_remainder":         true,
	"rect_area_perimeter":   true,
	"decimal_div_remainder": true,
	"chicken_rabbit_basic":  true,
	"pos_reverse_bearing":   true,
	"eq_surplus_deficit":    true,
}

var allowedFigureKinds = map[string]bool{
	"rect":                 true,
	"parallelogram":        true,
	"triangle":             true,
	"trapezoid":            true,
	"composite_L":          true,
	"shaded_rect_triangle": true,
	"grid_shape":           true,
	"fraction_bar":         true,
	"fraction_circle":      true,
	"cuboid":               true,
	"compass_direction":    true,
	"double_bar_chart":     true,
	"irregular_blob":       true,
	"curtain_pull":         true,
}

var allowedCurtainVariants = map[string]bool{
	"parallel_slide":      true,
	"twin_squares_big":    true,
	"twin_squares_small":  true,
	"trapezoid_curtain":   true,
	"trapezoid_butterfly": true,
	"path_shift":          true,
	"half_model_rect":     true,
	"equal_height_ratio":  true,
}

var allowedQuadrants = map[string]bool{
	"NE": true,
	"NW": true,
	"SE": true,
	"SW": true,
}

var allowedTriangleVariants = map[string]bool{
	"acute":  true,
	"right":  true,
	"obtuse": true,
}

var allowedOrderModes = map[string]bool{
	"sentence":    true,
	"sequence":    true,
	"spell_chars": true,
}

var allowedInputModes = map[string]bool{
	"number": true,
	"text":   true,
	"en":     true,
	"math":   true,
}

var allowedGridModes = map[string]bool{
	"symmetry":           true,
	"translate":          true,
	"triangle_area":      true,
	"parallelogram_area": true,
	"trapezoid_area":     true,
	"plot_points":        true,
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

		if q.Grade != "all" {
			if _, ok := gradeSet[q.Grade]; !ok {
				return fmt.Errorf("题目 %q 的年级 grade=%q 不存在于 grades 配置中", q.ID, q.Grade)
			}
		}
		if _, ok := subjectSet[q.Subject]; !ok {
			return fmt.Errorf("题目 %q 的学科 subject=%q 不存在于 subjects 配置中", q.ID, q.Subject)
		}
		if !allowedDifficulties[q.Difficulty] {
			return fmt.Errorf("题目 %q 的难度 difficulty=%q 非法（仅支持 easy/medium/hard）", q.ID, q.Difficulty)
		}
		if !allowedQuestionTypes[q.Type] {
			return fmt.Errorf("题目 %q 的题型 type=%q 非法", q.ID, q.Type)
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

		isVocabTpl := q.Template != nil && vocabTemplateKinds[q.Template.Kind]
		switch q.Type {
		case "choice":
			dynamic := isVocabTpl || (q.Template != nil && q.Template.Kind == "math_practice")
			if !dynamic || len(q.Options) > 0 || strings.TrimSpace(q.Answer) != "" {
				if err := validateSingleChoiceOptions(q.ID, "选择题", q.Options, q.Answer); err != nil {
					return err
				}
			}
		case "true_false":
			if len(q.Options) == 0 {
				qb.Questions[idx].Options = []string{"正确", "错误"}
				q.Options = qb.Questions[idx].Options
			}
			normAns := strings.ToLower(strings.TrimSpace(q.Answer))
			if normAns == "true" {
				qb.Questions[idx].Answer = "正确"
				q.Answer = "正确"
			} else if normAns == "false" {
				qb.Questions[idx].Answer = "错误"
				q.Answer = "错误"
			}
			if err := validateSingleChoiceOptions(q.ID, "判断题", q.Options, q.Answer); err != nil {
				return err
			}
		case "multi_choice":
			if len(q.Options) < 3 {
				return fmt.Errorf("多选题 %q 至少需要 3 个选项", q.ID)
			}
			optSet := make(map[string]bool, len(q.Options))
			for _, opt := range q.Options {
				if strings.TrimSpace(opt) == "" {
					return fmt.Errorf("多选题 %q 存在空选项", q.ID)
				}
				if optSet[opt] {
					return fmt.Errorf("多选题 %q 存在重复选项 %q", q.ID, opt)
				}
				optSet[opt] = true
			}
			if len(q.Answers) < 2 {
				return fmt.Errorf("多选题 %q 的 answers 至少需要 2 个答案", q.ID)
			}
			ansSet := make(map[string]bool, len(q.Answers))
			for _, ans := range q.Answers {
				if strings.TrimSpace(ans) == "" {
					return fmt.Errorf("多选题 %q 存在空标准答案", q.ID)
				}
				if ansSet[ans] {
					return fmt.Errorf("多选题 %q 的 answers 存在重复项 %q", q.ID, ans)
				}
				if !optSet[ans] {
					return fmt.Errorf("多选题 %q 的标准答案 %q 不在 options 选项列表中", q.ID, ans)
				}
				ansSet[ans] = true
			}
		case "fill_number":
			if !isValidNumericLiteral(q.Answer) {
				return fmt.Errorf("填空数字题 %q 的标准答案 answer=%q 不是合法有限数字", q.ID, q.Answer)
			}
			if q.Tolerance < 0 || q.Tolerance > 10 {
				return fmt.Errorf("填空数字题 %q 的容差 tolerance=%.4f 非法", q.ID, q.Tolerance)
			}
			if q.InputMode != "" && !allowedInputModes[q.InputMode] {
				return fmt.Errorf("填空数字题 %q 的 inputMode=%q 非法（仅支持 number/text/en/math）", q.ID, q.InputMode)
			}
		case "multi_blank":
			if len(q.Blanks) < 2 || len(q.Blanks) > 4 {
				return fmt.Errorf("多空题 %q 的 blanks 数量须在 2~4 之间（当前 %d）", q.ID, len(q.Blanks))
			}
			for bi, bl := range q.Blanks {
				if strings.TrimSpace(bl.Label) == "" {
					return fmt.Errorf("多空题 %q 第 %d 空缺少 label", q.ID, bi+1)
				}
				if bl.Kind != "number" && bl.Kind != "text" {
					return fmt.Errorf("多空题 %q 第 %d 空的 kind=%q 非法（仅支持 number/text）", q.ID, bi+1, bl.Kind)
				}
				if strings.TrimSpace(bl.Answer) == "" {
					return fmt.Errorf("多空题 %q 第 %d 空缺少 answer", q.ID, bi+1)
				}
				if bl.Kind == "number" {
					if !isValidNumericLiteral(bl.Answer) {
						return fmt.Errorf("多空题 %q 第 %d 空 answer=%q 不是合法有限数字", q.ID, bi+1, bl.Answer)
					}
					if bl.Tolerance < 0 || bl.Tolerance > 10 {
						return fmt.Errorf("多空题 %q 第 %d 空 tolerance=%.4f 非法", q.ID, bi+1, bl.Tolerance)
					}
					for _, acc := range bl.Accept {
						if !isValidNumericLiteral(acc) {
							return fmt.Errorf("多空题 %q 第 %d 空 accept=%q 不是合法有限数字", q.ID, bi+1, acc)
						}
					}
				} else {
					for _, acc := range bl.Accept {
						if strings.TrimSpace(acc) == "" {
							return fmt.Errorf("多空题 %q 第 %d 空 accept 含空字符串", q.ID, bi+1)
						}
					}
				}
			}
		case "fill_text":
			if !isVocabTpl && strings.TrimSpace(q.Answer) == "" {
				return fmt.Errorf("文本填空题 %q 缺少标准答案 answer", q.ID)
			}
			for _, acc := range q.Accept {
				if strings.TrimSpace(acc) == "" {
					return fmt.Errorf("文本填空题 %q 的 accept 含空字符串", q.ID)
				}
			}
			if q.InputMode != "" && !allowedInputModes[q.InputMode] {
				return fmt.Errorf("文本填空题 %q 的 inputMode=%q 非法（仅支持 number/text/en/math）", q.ID, q.InputMode)
			}
		case "order_tokens":
			if !isVocabTpl && len(q.Tokens) < 2 {
				return fmt.Errorf("排序题 %q 的 tokens 至少需要 2 个片段", q.ID)
			}
			for ti, tok := range q.Tokens {
				if strings.TrimSpace(tok) == "" {
					return fmt.Errorf("排序题 %q 第 %d 个 token 不能为空", q.ID, ti+1)
				}
			}
			for di, dist := range q.Distractors {
				if strings.TrimSpace(dist) == "" {
					return fmt.Errorf("排序题 %q 第 %d 个干扰项 distractor 不能为空", q.ID, di+1)
				}
			}
			if len(q.Tokens)+len(q.Distractors) > 64 {
				return fmt.Errorf("排序题 %q 的总片段数（tokens+distractors=%d）超过上限 64", q.ID, len(q.Tokens)+len(q.Distractors))
			}
			if q.OrderMode != "" && !allowedOrderModes[q.OrderMode] {
				return fmt.Errorf("排序题 %q 的 orderMode=%q 非法（仅支持 sentence/sequence/spell_chars）", q.ID, q.OrderMode)
			}
		case "listen_choice":
			if err := validateLocalAudioURL(q.ID, q.AudioURL); err != nil {
				return err
			}
			if strings.TrimSpace(q.Transcript) == "" {
				return fmt.Errorf("听力选择题 %q 缺少 transcript 听力原文", q.ID)
			}
			if err := validateSingleChoiceOptions(q.ID, "听力选择题", q.Options, q.Answer); err != nil {
				return err
			}
		case "grid_plot":
			if err := validateGridSpec(q.ID, q.Grid); err != nil {
				return err
			}
		}

		if q.Figure != nil {
			if err := validateQuizFigure(q.ID, q.Figure, q.Template != nil); err != nil {
				return err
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

func validateSingleChoiceOptions(qid, label string, options []string, answer string) error {
	if len(options) < 2 {
		return fmt.Errorf("%s %q 至少需要 2 个选项", label, qid)
	}
	optSeen := make(map[string]bool, len(options))
	matchedAnswer := false
	for _, opt := range options {
		if strings.TrimSpace(opt) == "" {
			return fmt.Errorf("%s %q 存在空选项", label, qid)
		}
		if optSeen[opt] {
			return fmt.Errorf("%s %q 存在重复选项 %q", label, qid, opt)
		}
		optSeen[opt] = true
		if opt == answer {
			matchedAnswer = true
		}
	}
	if !matchedAnswer {
		return fmt.Errorf("%s %q 的标准答案 answer=%q 不在 options 选项列表中", label, qid, answer)
	}
	return nil
}

func validateLocalAudioURL(qid, audioURL string) error {
	au := strings.TrimSpace(audioURL)
	if au == "" {
		return fmt.Errorf("听力题 %q 缺少 audioUrl", qid)
	}
	for _, r := range au {
		if r < 0x20 || r == 0x7f {
			return fmt.Errorf("听力题 %q 的 audioUrl 含非法控制字符", qid)
		}
	}
	lower := strings.ToLower(au)
	if strings.Contains(lower, "://") || strings.HasPrefix(lower, "//") || strings.HasPrefix(lower, "data:") || strings.HasPrefix(lower, "javascript:") {
		return fmt.Errorf("听力题 %q 的 audioUrl=%q 禁止使用外部或内联 URL（仅允许 ./audio/ 或 /audio/ 本地路径）", qid, audioURL)
	}
	if strings.Contains(au, `\`) || strings.Contains(lower, "%5c") || strings.Contains(au, "..") || strings.Contains(lower, "%2e%2e") {
		return fmt.Errorf("听力题 %q 的 audioUrl=%q 含非法路径字符或回溯", qid, audioURL)
	}
	if !strings.HasPrefix(au, "./audio/") && !strings.HasPrefix(au, "/audio/") {
		return fmt.Errorf("听力题 %q 的 audioUrl=%q 必须以 ./audio/ 或 /audio/ 开头", qid, audioURL)
	}
	return nil
}

func validateQuizFigure(qid string, fig *QuizFigure, hasTemplate bool) error {
	if !allowedFigureKinds[fig.Kind] {
		return fmt.Errorf("题目 %q 的图示 figure.kind=%q 非法", qid, fig.Kind)
	}
	for name, v := range map[string]float64{
		"width": fig.Width, "height": fig.Height, "length": fig.Length, "base": fig.Base,
		"top": fig.Top, "bottom": fig.Bottom, "slant": fig.Slant,
		"w1": fig.W1, "h1": fig.H1, "w2": fig.W2, "h2": fig.H2,
		"cutBase": fig.CutBase, "cutHeight": fig.CutHeight,
		"angleDeg": fig.AngleDeg,
	} {
		if math.IsNaN(v) || math.IsInf(v, 0) || v < 0 {
			return fmt.Errorf("题目 %q 的图示参数 figure.%s=%.2f 非法", qid, name, v)
		}
	}
	switch fig.Kind {
	case "rect":
		if !hasTemplate && (fig.Width <= 0 || fig.Height <= 0) {
			return fmt.Errorf("题目 %q 的 rect 图示须满足 width>0 且 height>0", qid)
		}
	case "parallelogram":
		if !hasTemplate && fig.Base <= 0 {
			return fmt.Errorf("题目 %q 的 parallelogram 图示须满足 base>0", qid)
		}
	case "triangle":
		if fig.Variant != "" && !allowedTriangleVariants[fig.Variant] {
			return fmt.Errorf("题目 %q 的 triangle 图示 variant=%q 非法（仅支持 acute/right/obtuse）", qid, fig.Variant)
		}
		if !hasTemplate && fig.Base <= 0 {
			return fmt.Errorf("题目 %q 的 triangle 图示须满足 base>0", qid)
		}
	case "trapezoid":
		if !hasTemplate && (fig.Top <= 0 || fig.Bottom <= 0) {
			return fmt.Errorf("题目 %q 的 trapezoid 图示须满足 top>0 且 bottom>0", qid)
		}
	case "composite_L":
		if !hasTemplate && (fig.W1 <= 0 || fig.H1 <= 0 || fig.W2 <= 0 || fig.H2 <= 0) {
			return fmt.Errorf("题目 %q 的 composite_L 图示须满足 w1/h1/w2/h2 均 > 0", qid)
		}
	case "shaded_rect_triangle":
		if !hasTemplate {
			if fig.Width <= 0 || fig.Height <= 0 || fig.CutBase <= 0 || fig.CutHeight <= 0 {
				return fmt.Errorf("题目 %q 的 shaded_rect_triangle 图示须满足 width/height/cutBase/cutHeight 均 > 0", qid)
			}
			if fig.CutBase > fig.Width || fig.CutHeight > fig.Height {
				return fmt.Errorf("题目 %q 的 shaded_rect_triangle 裁剪三角形尺寸 (cutBase=%g, cutHeight=%g) 不能超过矩形 (%g×%g)", qid, fig.CutBase, fig.CutHeight, fig.Width, fig.Height)
			}
		}
	case "grid_shape", "irregular_blob":
		if fig.Cols < 2 || fig.Cols > 20 || fig.Rows < 2 || fig.Rows > 16 {
			return fmt.Errorf("题目 %q 的 %s 图示网格尺寸须满足 cols∈[2,20], rows∈[2,16]", qid, fig.Kind)
		}
		minPts := 3
		if fig.Kind == "irregular_blob" {
			minPts = 4
		}
		if len(fig.Points) < minPts {
			return fmt.Errorf("题目 %q 的 %s 图示至少需要 %d 个顶点", qid, fig.Kind, minPts)
		}
		for _, pt := range fig.Points {
			if pt[0] < 0 || pt[0] > fig.Cols || pt[1] < 0 || pt[1] > fig.Rows {
				return fmt.Errorf("题目 %q 的 %s 顶点 (%d,%d) 超出网格 [0..%d, 0..%d]", qid, fig.Kind, pt[0], pt[1], fig.Cols, fig.Rows)
			}
		}
	case "curtain_pull":
		if !allowedCurtainVariants[fig.Variant] {
			return fmt.Errorf("题目 %q 的 curtain_pull 图示 variant=%q 非法", qid, fig.Variant)
		}
		if !hasTemplate {
			switch fig.Variant {
			case "parallel_slide":
				if fig.Base <= 0 || fig.Height <= 0 {
					return fmt.Errorf("题目 %q 的 parallel_slide 图示须满足 base>0 且 height>0", qid)
				}
			case "twin_squares_big", "twin_squares_small":
				if fig.W1 <= 0 || fig.W2 <= 0 {
					return fmt.Errorf("题目 %q 的 twin_squares 图示须满足 w1>0 且 w2>0", qid)
				}
			case "trapezoid_curtain", "trapezoid_butterfly":
				if fig.Top <= 0 || fig.Bottom <= 0 || fig.Height <= 0 {
					return fmt.Errorf("题目 %q 的 trapezoid 拉窗帘图示须满足 top/bottom/height 均 > 0", qid)
				}
			case "path_shift":
				if fig.Width <= 0 || fig.Height <= 0 || fig.CutBase <= 0 {
					return fmt.Errorf("题目 %q 的 path_shift 图示须满足 width/height/cutBase 均 > 0", qid)
				}
			case "half_model_rect":
				if fig.Width <= 0 || fig.Height <= 0 {
					return fmt.Errorf("题目 %q 的 half_model_rect 图示须满足 width>0 且 height>0", qid)
				}
			case "equal_height_ratio":
				if fig.W1 <= 0 || fig.W2 <= 0 || fig.Height <= 0 {
					return fmt.Errorf("题目 %q 的 equal_height_ratio 图示须满足 w1/w2/height 均 > 0", qid)
				}
			}
		}
	case "fraction_bar", "fraction_circle":
		if fig.Den <= 0 || fig.Den > 24 {
			return fmt.Errorf("题目 %q 的分数图示 den 必须 > 0 且 <= 24（当前 %d）", qid, fig.Den)
		}
		if fig.Num < 0 || fig.Num > fig.Den {
			return fmt.Errorf("题目 %q 的分数图示 num=%d 须在 [0, %d] 范围内", qid, fig.Num, fig.Den)
		}
	case "cuboid":
		if !hasTemplate && (fig.Length <= 0 || fig.Width <= 0 || fig.Height <= 0) {
			return fmt.Errorf("题目 %q 的 cuboid 图示须满足 length/width/height 均 > 0", qid)
		}
	case "compass_direction":
		if fig.AngleDeg <= 0 || fig.AngleDeg >= 90 {
			return fmt.Errorf("题目 %q 的 compass_direction 图示 angleDeg=%g 须在 (0, 90) 范围内", qid, fig.AngleDeg)
		}
		if !allowedQuadrants[strings.ToUpper(strings.TrimSpace(fig.Quadrant))] {
			return fmt.Errorf("题目 %q 的 compass_direction 图示 quadrant=%q 非法（仅支持 NE/NW/SE/SW）", qid, fig.Quadrant)
		}
	case "double_bar_chart":
		if len(fig.Categories) < 2 || len(fig.Categories) > 6 {
			return fmt.Errorf("题目 %q 的 double_bar_chart 图示 categories 数量须在 2~6 之间（当前 %d）", qid, len(fig.Categories))
		}
		for i, c := range fig.Categories {
			if strings.TrimSpace(c) == "" {
				return fmt.Errorf("题目 %q 的 double_bar_chart categories[%d] 不能为空", qid, i)
			}
		}
		if len(fig.SeriesA) != len(fig.Categories) || len(fig.SeriesB) != len(fig.Categories) {
			return fmt.Errorf("题目 %q 的 double_bar_chart 数据序列长度须与 categories (%d) 一致（A=%d, B=%d）", qid, len(fig.Categories), len(fig.SeriesA), len(fig.SeriesB))
		}
		for i, v := range fig.SeriesA {
			if math.IsNaN(v) || math.IsInf(v, 0) || v < 0 {
				return fmt.Errorf("题目 %q 的 double_bar_chart seriesA[%d]=%g 非法", qid, i, v)
			}
		}
		for i, v := range fig.SeriesB {
			if math.IsNaN(v) || math.IsInf(v, 0) || v < 0 {
				return fmt.Errorf("题目 %q 的 double_bar_chart seriesB[%d]=%g 非法", qid, i, v)
			}
		}
	}
	return nil
}

func validateGridSpec(qid string, g *GridSpec) error {
	if g == nil {
		return fmt.Errorf("网格作图题 %q 缺少 grid 配置", qid)
	}
	if g.Cols < 2 || g.Cols > 20 || g.Rows < 2 || g.Rows > 16 {
		return fmt.Errorf("网格作图题 %q 的网格尺寸 cols=%d, rows=%d 须满足 cols∈[2,20], rows∈[2,16]", qid, g.Cols, g.Rows)
	}
	if !allowedGridModes[g.Mode] {
		return fmt.Errorf("网格作图题 %q 的 mode=%q 非法", qid, g.Mode)
	}
	if g.AxisX != nil && (*g.AxisX < 0 || *g.AxisX > g.Cols) {
		return fmt.Errorf("网格作图题 %q 的 axisX=%d 超出范围 [0, %d]", qid, *g.AxisX, g.Cols)
	}
	if g.AxisY != nil && (*g.AxisY < 0 || *g.AxisY > g.Rows) {
		return fmt.Errorf("网格作图题 %q 的 axisY=%d 超出范围 [0, %d]", qid, *g.AxisY, g.Rows)
	}
	checkBounds := func(label string, pts [][2]int) error {
		seen := make(map[[2]int]bool, len(pts))
		for _, pt := range pts {
			if pt[0] < 0 || pt[0] > g.Cols || pt[1] < 0 || pt[1] > g.Rows {
				return fmt.Errorf("网格作图题 %q 的 %s 点 (%d,%d) 超出网格 [0..%d, 0..%d]", qid, label, pt[0], pt[1], g.Cols, g.Rows)
			}
			if seen[pt] {
				return fmt.Errorf("网格作图题 %q 的 %s 存在重复点 (%d,%d)", qid, label, pt[0], pt[1])
			}
			seen[pt] = true
		}
		return nil
	}
	if err := checkBounds("givenPoints", g.GivenPoints); err != nil {
		return err
	}
	if err := checkBounds("expectedPoints", g.ExpectedPoints); err != nil {
		return err
	}

	switch g.Mode {
	case "symmetry":
		if g.AxisX == nil && g.AxisY == nil {
			return fmt.Errorf("网格作图题 %q (symmetry) 必须指定 axisX 或 axisY 对称轴", qid)
		}
		if len(g.GivenPoints) == 0 {
			return fmt.Errorf("网格作图题 %q (symmetry) 至少需要 1 个 givenPoints", qid)
		}
		if len(g.ExpectedPoints) != len(g.GivenPoints) {
			return fmt.Errorf("网格作图题 %q (symmetry) 的 expectedPoints 数量 (%d) 必须等于 givenPoints (%d)", qid, len(g.ExpectedPoints), len(g.GivenPoints))
		}
	case "translate":
		if len(g.GivenPoints) == 0 {
			return fmt.Errorf("网格作图题 %q (translate) 至少需要 1 个 givenPoints", qid)
		}
		if len(g.ExpectedPoints) != len(g.GivenPoints) {
			return fmt.Errorf("网格作图题 %q (translate) 的 expectedPoints 数量 (%d) 必须等于 givenPoints (%d)", qid, len(g.ExpectedPoints), len(g.GivenPoints))
		}
	case "plot_points":
		if len(g.ExpectedPoints) == 0 {
			return fmt.Errorf("网格作图题 %q (plot_points) 至少需要 1 个 expectedPoints", qid)
		}
	case "triangle_area":
		if g.TargetArea <= 0 || math.IsNaN(g.TargetArea) || math.IsInf(g.TargetArea, 0) {
			return fmt.Errorf("网格作图题 %q (triangle_area) 须指定 targetArea > 0", qid)
		}
		if len(g.ExpectedPoints) > 0 {
			area, ok := IsValidTriangle(g.ExpectedPoints)
			if !ok || math.Abs(area-g.TargetArea) > 1e-6 {
				return fmt.Errorf("网格作图题 %q 的示例 expectedPoints 不是面积为 %g 的有效三角形（计算面积=%g）", qid, g.TargetArea, area)
			}
		}
	case "parallelogram_area":
		if g.TargetArea <= 0 || math.IsNaN(g.TargetArea) || math.IsInf(g.TargetArea, 0) {
			return fmt.Errorf("网格作图题 %q (parallelogram_area) 须指定 targetArea > 0", qid)
		}
		if len(g.ExpectedPoints) > 0 {
			area, ok := IsValidParallelogram(g.ExpectedPoints)
			if !ok || math.Abs(area-g.TargetArea) > 1e-6 {
				return fmt.Errorf("网格作图题 %q 的示例 expectedPoints 不是面积为 %g 的有效平行四边形（计算面积=%g）", qid, g.TargetArea, area)
			}
		}
	case "trapezoid_area":
		if g.TargetArea <= 0 || math.IsNaN(g.TargetArea) || math.IsInf(g.TargetArea, 0) {
			return fmt.Errorf("网格作图题 %q (trapezoid_area) 须指定 targetArea > 0", qid)
		}
		if len(g.ExpectedPoints) > 0 {
			area, ok := IsValidTrapezoid(g.ExpectedPoints)
			if !ok || math.Abs(area-g.TargetArea) > 1e-6 {
				return fmt.Errorf("网格作图题 %q 的示例 expectedPoints 不是面积为 %g 的有效梯形（计算面积=%g）", qid, g.TargetArea, area)
			}
		}
	}
	return nil
}

func isValidNumericLiteral(raw string) bool {
	var b strings.Builder
	for _, r := range strings.TrimSpace(raw) {
		switch {
		case r == '\u3000':
			b.WriteByte(' ')
		case r >= 0xFF01 && r <= 0xFF5E:
			b.WriteRune(r - 0xFEE0)
		case r == '。':
			b.WriteByte('.')
		case r == '−' || r == '–' || r == '—':
			b.WriteByte('-')
		case r == '÷':
			b.WriteByte('/')
		default:
			b.WriteRune(r)
		}
	}
	s := strings.TrimSpace(b.String())
	s = strings.TrimSpace(strings.TrimSuffix(s, "%"))
	if s == "" || len([]rune(s)) > 32 {
		return false
	}
	s = strings.ReplaceAll(s, " / ", "/")
	s = strings.ReplaceAll(s, "/ ", "/")
	s = strings.ReplaceAll(s, " /", "/")
	fields := strings.Fields(s)
	if len(fields) == 2 && strings.Contains(fields[1], "/") {
		if !isStrictIntString(fields[0], true) {
			return false
		}
		whole, err1 := strconv.ParseInt(fields[0], 10, 64)
		parts := strings.Split(fields[1], "/")
		if err1 != nil || len(parts) != 2 || !isStrictIntString(parts[0], false) || !isStrictIntString(parts[1], false) {
			return false
		}
		num, err2 := strconv.ParseInt(parts[0], 10, 64)
		den, err3 := strconv.ParseInt(parts[1], 10, 64)
		return err2 == nil && err3 == nil && num >= 0 && den > 0 && !math.IsInf(float64(whole), 0)
	}
	if len(fields) == 1 && strings.Contains(fields[0], "/") {
		parts := strings.Split(fields[0], "/")
		if len(parts) != 2 || !isPlainDecimalLiteral(parts[0]) || !isPlainDecimalLiteral(parts[1]) {
			return false
		}
		num, err1 := strconv.ParseFloat(strings.TrimSpace(parts[0]), 64)
		den, err2 := strconv.ParseFloat(strings.TrimSpace(parts[1]), 64)
		return err1 == nil && err2 == nil && den != 0 && !math.IsNaN(num) && !math.IsNaN(den) && !math.IsInf(num, 0) && !math.IsInf(den, 0)
	}
	if len(fields) != 1 || !isPlainDecimalLiteral(fields[0]) {
		return false
	}
	num, err := strconv.ParseFloat(fields[0], 64)
	return err == nil && !math.IsNaN(num) && !math.IsInf(num, 0)
}

func isStrictIntString(s string, allowSign bool) bool {
	if s == "" {
		return false
	}
	start := 0
	if allowSign && (s[0] == '-' || s[0] == '+') {
		if len(s) == 1 {
			return false
		}
		start = 1
	}
	for i := start; i < len(s); i++ {
		if s[i] < '0' || s[i] > '9' {
			return false
		}
	}
	return true
}

func isPlainDecimalLiteral(s string) bool {
	if s == "" {
		return false
	}
	start := 0
	if s[0] == '-' || s[0] == '+' {
		if len(s) == 1 {
			return false
		}
		start = 1
	}
	digits := 0
	dots := 0
	for i := start; i < len(s); i++ {
		ch := s[i]
		if ch >= '0' && ch <= '9' {
			digits++
		} else if ch == '.' {
			dots++
			if dots > 1 {
				return false
			}
		} else {
			return false
		}
	}
	return digits > 0
}

func validateTemplate(qid, qtype string, tpl *QuizTemplate) error {
	if !allowedTemplateKinds[tpl.Kind] {
		return fmt.Errorf("题目 %q 使用了未注册的动态数学模板 kind=%q", qid, tpl.Kind)
	}
	switch {
	case tpl.Kind == "math_practice" && qtype == "choice":
		return nil
	case tpl.Kind == "vocab_en_to_zh" || tpl.Kind == "vocab_zh_to_en":
		if qtype != "choice" {
			return fmt.Errorf("题目 %q 的模板 %q 仅支持 choice 题型", qid, tpl.Kind)
		}
	case tpl.Kind == "vocab_spell_order":
		if qtype != "order_tokens" {
			return fmt.Errorf("题目 %q 的模板 %q 仅支持 order_tokens 题型", qid, tpl.Kind)
		}
	case tpl.Kind == "vocab_spell_en":
		if qtype != "fill_text" {
			return fmt.Errorf("题目 %q 的模板 %q 仅支持 fill_text 题型", qid, tpl.Kind)
		}
	case multiBlankTemplateKinds[tpl.Kind]:
		if qtype != "multi_blank" {
			return fmt.Errorf("题目 %q 的模板 %q 仅支持 multi_blank 题型", qid, tpl.Kind)
		}
	default:
		if qtype != "fill_number" {
			return fmt.Errorf("题目 %q 仅 fill_number 题型支持动态参数模板 %q", qid, tpl.Kind)
		}
	}
	if !vocabTemplateKinds[tpl.Kind] && (strings.TrimSpace(tpl.PromptTemplate) == "" || strings.TrimSpace(tpl.ExplanationTemplate) == "") {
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
	case "composite_L_area":
		if err := checkRange("w1Min", "w1Max", 1, 100); err != nil {
			return err
		}
		if err := checkRange("h1Min", "h1Max", 1, 100); err != nil {
			return err
		}
		if err := checkRange("w2Min", "w2Max", 1, 100); err != nil {
			return err
		}
		return checkRange("h2Min", "h2Max", 1, 100)
	case "shaded_rect_triangle":
		if err := checkRange("wMin", "wMax", 4, 200); err != nil {
			return err
		}
		if err := checkRange("hMin", "hMax", 4, 200); err != nil {
			return err
		}
		if err := checkRange("cutBaseHalfMin", "cutBaseHalfMax", 1, 100); err != nil {
			return err
		}
		if err := checkRange("cutHeightMin", "cutHeightMax", 1, 200); err != nil {
			return err
		}
		if tpl.Params["cutBaseHalfMin"]*2 > tpl.Params["wMax"] || tpl.Params["cutHeightMin"] > tpl.Params["hMax"] {
			return fmt.Errorf("题目 %q 模板 shaded_rect_triangle 裁剪三角形尺寸超过矩形最大值", qid)
		}
		return nil
	case "parallelogram_find_height":
		if err := checkRange("baseMin", "baseMax", 1, 200); err != nil {
			return err
		}
		return checkRange("heightMin", "heightMax", 1, 200)
	case "gcd_lcm_pair":
		return checkRange("gMin", "gMax", 1, 20)
	case "div_remainder":
		if err := checkRange("divisorMin", "divisorMax", 2, 50); err != nil {
			return err
		}
		return checkRange("quotientMin", "quotientMax", 1, 100)
	case "rect_area_perimeter":
		if err := checkRange("lengthMin", "lengthMax", 1, 200); err != nil {
			return err
		}
		return checkRange("widthMin", "widthMax", 1, 200)
	case "fraction_add_sub":
		if mode, ok := tpl.Params["opMode"]; ok && (mode < 0 || mode > 2) {
			return fmt.Errorf("题目 %q 模板 fraction_add_sub 参数 opMode=%d 非法（仅支持 0/1/2）", qid, mode)
		}
		return nil
	case "fraction_mul":
		if mode, ok := tpl.Params["mode"]; ok && (mode < 0 || mode > 1) {
			return fmt.Errorf("题目 %q 模板 fraction_mul 参数 mode=%d 非法（仅支持 0/1）", qid, mode)
		}
		return nil
	case "fraction_div":
		if mode, ok := tpl.Params["mode"]; ok && (mode < 0 || mode > 2) {
			return fmt.Errorf("题目 %q 模板 fraction_div 参数 mode=%d 非法（仅支持 0/1/2）", qid, mode)
		}
		return nil
	case "cuboid_surface_area":
		if err := checkRange("minLen", "maxLen", 1, 100); err != nil {
			return err
		}
		if ot, ok := tpl.Params["openTop"]; ok && ot != 0 && ot != 1 {
			return fmt.Errorf("题目 %q 模板 cuboid_surface_area 参数 openTop=%d 非法（仅支持 0/1）", qid, ot)
		}
		return nil
	case "cuboid_volume":
		return checkRange("minLen", "maxLen", 1, 100)
	case "ax_plus_bx_eq":
		if err := checkRange("aMin", "aMax", 1, 50); err != nil {
			return err
		}
		if err := checkRange("bMin", "bMax", 1, 50); err != nil {
			return err
		}
		if err := checkRange("xMin", "xMax", 1, 100); err != nil {
			return err
		}
		if sub, ok := tpl.Params["sub"]; ok {
			if sub != 0 && sub != 1 {
				return fmt.Errorf("题目 %q 模板 ax_plus_bx_eq 参数 sub=%d 非法（仅支持 0/1）", qid, sub)
			}
			if sub == 1 && tpl.Params["aMax"] <= tpl.Params["bMin"] {
				return fmt.Errorf("题目 %q 模板 ax_plus_bx_eq 在 sub=1 时须满足 aMax > bMin", qid)
			}
		}
		return nil
	case "lcm_three":
		return checkRange("gMin", "gMax", 1, 10)
	case "lcm_cycle_word", "lcm_tile_square":
		return checkRange("gMin", "gMax", 1, 20)
	case "curtain_twin_squares", "curtain_twin_squares_small":
		if err := checkRange("w1HalfMin", "w1HalfMax", 2, 20); err != nil {
			return err
		}
		return checkRange("w2Min", "w2Max", 2, 30)
	case "curtain_parallel_slide", "triangle_find_height":
		if err := checkRange("baseMin", "baseMax", 2, 100); err != nil {
			return err
		}
		return checkRange("heightMin", "heightMax", 2, 100)
	case "curtain_trapezoid_dual", "trapezoid_find_base":
		if err := checkRange("topMin", "topMax", 2, 80); err != nil {
			return err
		}
		if err := checkRange("bottomMin", "bottomMax", 4, 120); err != nil {
			return err
		}
		return checkRange("heightMin", "heightMax", 2, 80)
	case "curtain_path_shift":
		if err := checkRange("wMin", "wMax", 8, 120); err != nil {
			return err
		}
		return checkRange("hMin", "hMax", 6, 100)
	case "half_model_area":
		if err := checkRange("wMin", "wMax", 4, 100); err != nil {
			return err
		}
		return checkRange("hMin", "hMax", 4, 100)
	case "equal_height_split":
		if err := checkRange("kMin", "kMax", 1, 20); err != nil {
			return err
		}
		return nil
	case "decimal_div_remainder", "decimal_shift_diff", "decimal_taxi_fare", "decimal_cycle_digit",
		"gcd_cut_squares", "gcd_pack_groups", "lcm_rem_plus", "lcm_rem_minus", "lcm_range_filter",
		"gcd_lcm_find_other", "lcm_tree_overlap", "fraction_prop_add", "fraction_unit_gap",
		"chicken_rabbit_basic", "chicken_rabbit_penalty", "dot_pattern_seq", "factors_div_235",
		"consecutive_odd_sum",
		"frac_clever_cancel", "cuboid_cut_surface", "cuboid_exposed_corner", "cuboid_wrap_min",
		"frac_discount_multi", "cuboid_water_rise", "cuboid_water_overflow", "cuboid_forging_melt",
		"cuboid_pack_cubes", "frac_unit1_reverse", "frac_work_collab", "pos_reverse_bearing",
		"eq_chase_travel", "eq_surplus_deficit", "eq_age_multiple", "avg_trim_score":
		return nil
	case "vocab_en_to_zh", "vocab_zh_to_en", "vocab_spell_order", "vocab_spell_en":
		if uo, ok := tpl.Params["unitOrder"]; ok && uo < 1 {
			return fmt.Errorf("题目 %q 词汇模板 %q 参数 unitOrder=%d 必须 >= 1", qid, tpl.Kind, uo)
		}
		return nil
	}
	return nil
}

// ============================================================================
// 共享网格几何校验纯函数（供 loader 校验与 quiz 判题共同复用，避免漂移）
// ============================================================================

// PolygonShoelaceArea 使用鞋带公式计算有序顶点多边形面积。
func PolygonShoelaceArea(pts [][2]int) float64 {
	n := len(pts)
	if n < 3 {
		return 0
	}
	var sum int64
	for i := 0; i < n; i++ {
		j := (i + 1) % n
		sum += int64(pts[i][0])*int64(pts[j][1]) - int64(pts[j][0])*int64(pts[i][1])
	}
	if sum < 0 {
		sum = -sum
	}
	return float64(sum) / 2.0
}

func hasDistinctPoints(pts [][2]int) bool {
	seen := make(map[[2]int]bool, len(pts))
	for _, p := range pts {
		if seen[p] {
			return false
		}
		seen[p] = true
	}
	return true
}

func edgeVec(a, b [2]int) [2]int64 {
	return [2]int64{int64(b[0] - a[0]), int64(b[1] - a[1])}
}

func vecCross(a, b [2]int64) int64 {
	return a[0]*b[1] - a[1]*b[0]
}

func sortQuadAroundCentroid(pts [][2]int) [][2]int {
	var cx, cy float64
	for _, p := range pts {
		cx += float64(p[0])
		cy += float64(p[1])
	}
	cx /= float64(len(pts))
	cy /= float64(len(pts))
	out := make([][2]int, len(pts))
	copy(out, pts)
	sort.Slice(out, func(i, j int) bool {
		ai := math.Atan2(float64(out[i][1])-cy, float64(out[i][0])-cx)
		aj := math.Atan2(float64(out[j][1])-cy, float64(out[j][0])-cx)
		return ai < aj
	})
	return out
}

func isStrictlyConvexQuad(ord [][2]int) bool {
	if len(ord) != 4 {
		return false
	}
	var sign int
	for i := 0; i < 4; i++ {
		e1 := edgeVec(ord[i], ord[(i+1)%4])
		e2 := edgeVec(ord[(i+1)%4], ord[(i+2)%4])
		c := vecCross(e1, e2)
		if c == 0 {
			return false
		}
		cur := 1
		if c < 0 {
			cur = -1
		}
		if sign == 0 {
			sign = cur
		} else if sign != cur {
			return false
		}
	}
	return true
}

// IsValidTriangle 校验 3 个不重复且非共线的格点，返回鞋带公式面积。
func IsValidTriangle(pts [][2]int) (float64, bool) {
	if len(pts) != 3 || !hasDistinctPoints(pts) {
		return 0, false
	}
	area := PolygonShoelaceArea(pts)
	return area, area > 1e-6
}

// IsValidParallelogram 校验 4 个不重复格点构成非退化平行四边形（对角线互相平分且严格凸）。
func IsValidParallelogram(pts [][2]int) (float64, bool) {
	if len(pts) != 4 || !hasDistinctPoints(pts) {
		return 0, false
	}
	ord := sortQuadAroundCentroid(pts)
	if !isStrictlyConvexQuad(ord) {
		return 0, false
	}
	// 对角线中点相等（整数和相等，避免浮点误差）
	if ord[0][0]+ord[2][0] != ord[1][0]+ord[3][0] || ord[0][1]+ord[2][1] != ord[1][1]+ord[3][1] {
		return 0, false
	}
	area := PolygonShoelaceArea(ord)
	return area, area > 1e-6
}

// IsValidTrapezoid 校验 4 个不重复格点构成严格凸梯形（恰有一组对边平行）。
func IsValidTrapezoid(pts [][2]int) (float64, bool) {
	if len(pts) != 4 || !hasDistinctPoints(pts) {
		return 0, false
	}
	ord := sortQuadAroundCentroid(pts)
	if !isStrictlyConvexQuad(ord) {
		return 0, false
	}
	e0 := edgeVec(ord[0], ord[1])
	e1 := edgeVec(ord[1], ord[2])
	e2 := edgeVec(ord[2], ord[3])
	e3 := edgeVec(ord[3], ord[0])
	p02 := vecCross(e0, e2) == 0
	p13 := vecCross(e1, e3) == 0
	if p02 == p13 {
		return 0, false
	}
	area := PolygonShoelaceArea(ord)
	return area, area > 1e-6
}
