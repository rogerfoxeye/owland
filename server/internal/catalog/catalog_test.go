package catalog

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func locateDataDir(t *testing.T) string {
	t.Helper()
	candidates := []string{
		filepath.Join("..", "..", "..", "data"),
		filepath.Join("..", "..", "data"),
	}
	for _, c := range candidates {
		if _, err := os.Stat(filepath.Join(c, "quiz_bank.json")); err == nil {
			return c
		}
	}
	t.Fatalf("could not locate project data/ directory")
	return ""
}

func TestLoadRealCatalogs(t *testing.T) {
	store, err := Load(locateDataDir(t))
	if err != nil {
		t.Fatalf("Load real catalogs failed: %v", err)
	}
	snap := store.Snapshot()
	if snap.CatalogHash == "" {
		t.Fatal("expected non-empty catalogHash")
	}
	if len(snap.Mechas.Order) != 4 {
		t.Fatalf("expected 4 mechas, got %d", len(snap.Mechas.Order))
	}
	if len(snap.Skills.Skills) != 20 {
		t.Fatalf("expected 20 skills, got %d", len(snap.Skills.Skills))
	}

	g5Count := 0
	g5MathTpl := 0
	for _, q := range snap.QuizBank.Questions {
		if q.Grade == "g5" && q.Enabled {
			g5Count++
			if q.Subject == "math" && q.Template != nil && q.Type == "fill_number" {
				g5MathTpl++
			}
		}
	}
	if g5Count != 42 {
		t.Fatalf("expected 42 curated g5 questions, got %d", g5Count)
	}
	if g5MathTpl < 8 {
		t.Fatalf("expected at least 8 parameterized g5 math templates, got %d", g5MathTpl)
	}

	pub := store.PublicPayload()
	if pub.QuizMeta.QuestionCounts["g5"] != 42 {
		t.Fatalf("expected public meta g5 count=42, got %d", pub.QuizMeta.QuestionCounts["g5"])
	}
	if pub.QuizMeta.QuestionCounts["g4"] < 3 || pub.QuizMeta.QuestionCounts["g6"] < 3 {
		t.Fatalf("expected sample questions in g4 and g6, got %+v", pub.QuizMeta.QuestionCounts)
	}
}

func TestReloadQuizBankRejectsInvalidWithoutPollution(t *testing.T) {
	srcDir := locateDataDir(t)
	tmpDir := t.TempDir()
	for _, name := range []string{"mechas.json", "skills.json", "gacha_pools.json", "progression.json", "quiz_bank.json"} {
		raw, err := os.ReadFile(filepath.Join(srcDir, name))
		if err != nil {
			t.Fatalf("read %s: %v", name, err)
		}
		if err := os.WriteFile(filepath.Join(tmpDir, name), raw, 0o644); err != nil {
			t.Fatalf("write %s: %v", name, err)
		}
	}

	store, err := Load(tmpDir)
	if err != nil {
		t.Fatalf("initial load failed: %v", err)
	}
	origHash := store.Snapshot().CatalogHash
	origCount := len(store.Snapshot().QuizBank.Questions)

	// 写入非法题库（答案不在选项中），应被拒绝且不污染线上快照
	badBank := `{
		"schemaVersion": "6.0.0",
		"defaultRegion": "shenzhen",
		"defaultGrade": "g5",
		"academicYear": {"timezone": "Asia/Shanghai", "rolloverMonth": 9, "rolloverDay": 1},
		"grades": [{"id": "g5", "label": "五年级", "order": 5, "nextGradeId": null, "region": "shenzhen", "defaultDailyFullLimit": 30, "enabled": true}],
		"subjects": [{"id": "math", "label": "数学", "colorHex": "#38BDF8", "enabled": true}],
		"questions": [{
			"id": "bad_q1", "region": "shenzhen", "grade": "g5", "subject": "math",
			"difficulty": "easy", "type": "choice", "minThinkSec": 2.5,
			"prompt": "1+1=?", "options": ["2", "3"], "answer": "999",
			"explanation": "答案是2", "enabled": true
		}]
	}`
	if err := os.WriteFile(filepath.Join(tmpDir, "quiz_bank.json"), []byte(badBank), 0o644); err != nil {
		t.Fatal(err)
	}
	err = store.ReloadQuizBank()
	if err == nil {
		t.Fatal("expected ReloadQuizBank to reject invalid quiz bank")
	}
	if !strings.Contains(err.Error(), "不在 options") {
		t.Fatalf("expected clear Chinese error message, got: %v", err)
	}
	if store.Snapshot().CatalogHash != origHash || len(store.Snapshot().QuizBank.Questions) != origCount {
		t.Fatal("invalid reload must not pollute live snapshot")
	}
}

func TestResolveEffectiveGradeAcademicYearPromotion(t *testing.T) {
	store, err := Load(locateDataDir(t))
	if err != nil {
		t.Fatalf("load catalog: %v", err)
	}
	qb := store.Snapshot().QuizBank
	loc, err := time.LoadLocation("Asia/Shanghai")
	if err != nil {
		t.Fatalf("load Asia/Shanghai: %v", err)
	}

	// 注册时间：2026-12-21 选择 g5 -> 锚定学年应为 2026
	regTime := time.Date(2026, 12, 21, 10, 0, 0, 0, loc)
	anchorYear := CurrentAcademicYear(regTime, qb.AcademicYear)
	if anchorYear != 2026 {
		t.Fatalf("expected anchorYear=2026 for 2026-12-21, got %d", anchorYear)
	}

	u := GradeAnchorInput{
		RegisteredGrade:  "g5",
		GradeAnchorYear:  anchorYear,
		AutoPromoteGrade: true,
	}

	// ① 2027-03-10 仍是 g5（不因跨公历元旦误升）
	t1 := time.Date(2027, 3, 10, 12, 0, 0, 0, loc)
	r1 := ResolveEffectiveGrade(u, t1.UnixMilli(), qb)
	if r1.EffectiveGrade != "g5" || r1.PromotedCount != 0 || r1.NextPromoteAt != "2027-09-01" {
		t.Fatalf("case 1 (2027-03-10) unexpected: %+v", r1)
	}

	// ② 2027-08-31 23:59:59 仍是 g5
	t2 := time.Date(2027, 8, 31, 23, 59, 59, 0, loc)
	r2 := ResolveEffectiveGrade(u, t2.UnixMilli(), qb)
	if r2.EffectiveGrade != "g5" || r2.PromotedCount != 0 || r2.NextPromoteAt != "2027-09-01" {
		t.Fatalf("case 2 (2027-08-31 23:59:59) unexpected: %+v", r2)
	}

	// ③ 2027-09-01 00:00:00 自动升为 g6！
	t3 := time.Date(2027, 9, 1, 0, 0, 0, 0, loc)
	r3 := ResolveEffectiveGrade(u, t3.UnixMilli(), qb)
	if r3.EffectiveGrade != "g6" || r3.PromotedCount != 1 || r3.NextPromoteAt != "" {
		t.Fatalf("case 3 (2027-09-01 00:00:00) unexpected: %+v", r3)
	}

	// ④ 到顶（g6 无启用 g7）后，即便到 2029-10-01 仍安全停留在 g6
	t4 := time.Date(2029, 10, 1, 9, 0, 0, 0, loc)
	r4 := ResolveEffectiveGrade(u, t4.UnixMilli(), qb)
	if r4.EffectiveGrade != "g6" || r4.PromotedCount != 1 || r4.NextPromoteAt != "" {
		t.Fatalf("case 4 (cap at g6) unexpected: %+v", r4)
	}

	// ⑤ 关闭自动升年级开关时保持原注册年级 g5
	uManual := GradeAnchorInput{
		RegisteredGrade:  "g5",
		GradeAnchorYear:  anchorYear,
		AutoPromoteGrade: false,
	}
	r5 := ResolveEffectiveGrade(uManual, t3.UnixMilli(), qb)
	if r5.EffectiveGrade != "g5" || r5.PromotedCount != 0 || r5.NextPromoteAt != "" {
		t.Fatalf("case 5 (autoPromote=false) unexpected: %+v", r5)
	}
}
