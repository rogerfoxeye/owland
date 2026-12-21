package catalog

import (
	"encoding/json"
	"math"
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
	g5Choice := 0
	g5MathTpl := 0
	g5Types := map[string]bool{}
	g5SubjectTypes := map[string]map[string]bool{}
	for _, q := range snap.QuizBank.Questions {
		if q.Grade == "g5" && q.Enabled {
			g5Count++
			g5Types[q.Type] = true
			if q.Type == "choice" {
				g5Choice++
			}
			if g5SubjectTypes[q.Subject] == nil {
				g5SubjectTypes[q.Subject] = map[string]bool{}
			}
			g5SubjectTypes[q.Subject][q.Type] = true
			if q.Subject == "math" && q.Template != nil && q.Type == "fill_number" {
				g5MathTpl++
			}
		}
	}
	if g5Count < 100 {
		t.Fatalf("expected >= 100 curated v7.0 g5 questions, got %d", g5Count)
	}
	if g5Choice*4 > g5Count {
		t.Fatalf("expected g5 single-choice share <= 25%%, got %d/%d", g5Choice, g5Count)
	}
	if len(g5Types) != 9 {
		t.Fatalf("expected all 9 question types in g5, got %d: %+v", len(g5Types), g5Types)
	}
	for _, sub := range []string{"math", "english", "chinese"} {
		if len(g5SubjectTypes[sub]) < 3 {
			t.Fatalf("expected g5 subject %q to have >= 3 question types, got %+v", sub, g5SubjectTypes[sub])
		}
	}
	if g5MathTpl < 8 {
		t.Fatalf("expected at least 8 parameterized g5 math fill_number templates, got %d", g5MathTpl)
	}

	pub := store.PublicPayload()
	if pub.QuizMeta.QuestionCounts["g5"] != g5Count {
		t.Fatalf("expected public meta g5 count=%d, got %d", g5Count, pub.QuizMeta.QuestionCounts["g5"])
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
	if vocabRaw, err := os.ReadFile(filepath.Join(srcDir, "en_vocab_1000.json")); err == nil {
		if err := os.WriteFile(filepath.Join(tmpDir, "en_vocab_1000.json"), vocabRaw, 0o644); err != nil {
			t.Fatalf("write en_vocab_1000.json: %v", err)
		}
	}
	srcBanksDir := filepath.Join(srcDir, "quiz_banks")
	if entries, err := os.ReadDir(srcBanksDir); err == nil {
		dstBanksDir := filepath.Join(tmpDir, "quiz_banks")
		if err := os.MkdirAll(dstBanksDir, 0o755); err != nil {
			t.Fatalf("mkdir quiz_banks: %v", err)
		}
		for _, entry := range entries {
			if entry.IsDir() {
				continue
			}
			raw, err := os.ReadFile(filepath.Join(srcBanksDir, entry.Name()))
			if err != nil {
				t.Fatalf("read quiz_banks/%s: %v", entry.Name(), err)
			}
			if err := os.WriteFile(filepath.Join(dstBanksDir, entry.Name()), raw, 0o644); err != nil {
				t.Fatalf("write quiz_banks/%s: %v", entry.Name(), err)
			}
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

func makeMinimalValidBank(questions []QuizQuestion) *QuizBankFile {
	return &QuizBankFile{
		SchemaVersion: "7.0.0",
		DefaultRegion: "shenzhen",
		DefaultGrade:  "g5",
		AcademicYear:  AcademicYearConfig{Timezone: "Asia/Shanghai", RolloverMonth: 9, RolloverDay: 1},
		Grades: []GradeDef{
			{ID: "g5", Label: "五年级", Order: 5, Region: "shenzhen", DefaultDailyFullLimit: 30, Enabled: true},
		},
		Subjects: []SubjectDef{
			{ID: "math", Label: "数学", ColorHex: "#38BDF8", Enabled: true},
			{ID: "english", Label: "英语", ColorHex: "#A855F7", Enabled: true},
			{ID: "chinese", Label: "语文", ColorHex: "#F59E0B", Enabled: true},
		},
		Questions: questions,
	}
}

func baseQ(id, subject, qtype string) QuizQuestion {
	return QuizQuestion{
		ID:          id,
		Region:      "shenzhen",
		Grade:       "g5",
		Subject:     subject,
		Difficulty:  "medium",
		Type:        qtype,
		MinThinkSec: 2.5,
		Prompt:      "测试题干 " + id,
		Explanation: "测试解析 " + id,
		Enabled:     true,
	}
}

func TestValidateV7AllNineTypesAndNormalization(t *testing.T) {
	axisX := 4
	qChoice := baseQ("q_choice", "math", "choice")
	qChoice.Options = []string{"1", "2", "3"}
	qChoice.Answer = "2"

	qTF := baseQ("q_tf", "math", "true_false")
	qTF.Answer = "true" // 无 options 时应自动补齐 ["正确", "错误"] 并归一为 "正确"

	qTFFalse := baseQ("q_tff", "chinese", "true_false")
	qTFFalse.Answer = "FALSE"

	qMulti := baseQ("q_multi", "chinese", "multi_choice")
	qMulti.Options = []string{"A", "B", "C", "D"}
	qMulti.Answers = []string{"A", "C"}

	qNum := baseQ("q_num", "math", "fill_number")
	qNum.Answer = "1 1/2"
	qNum.InputMode = "number"

	qMB := baseQ("q_mb", "math", "multi_blank")
	qMB.Blanks = []QuizBlankDef{
		{Label: "最大公因数", Kind: "number", Answer: "6"},
		{Label: "单位", Kind: "text", Answer: "cm", Accept: []string{"厘米"}},
	}

	qText := baseQ("q_text", "english", "fill_text")
	qText.Answer = "Don't worry!"
	qText.Accept = []string{"Do not worry"}
	qText.InputMode = "en"

	qOrder := baseQ("q_order", "english", "order_tokens")
	qOrder.Tokens = []string{"It", "is", "what", "it", "is", "."}
	qOrder.Distractors = []string{"was"}
	qOrder.OrderMode = "sentence"

	qListen := baseQ("q_listen", "english", "listen_choice")
	qListen.AudioURL = "./audio/voice/listen/listen_g5_en_01.mp3"
	qListen.AudioText = "I like playing football."
	qListen.Transcript = "I like playing football."
	qListen.Options = []string{"Football", "Basketball"}
	qListen.Answer = "Football"

	qGrid := baseQ("q_grid", "math", "grid_plot")
	qGrid.Grid = &GridSpec{
		Cols:           8,
		Rows:           6,
		Mode:           "symmetry",
		AxisX:          &axisX,
		GivenPoints:    [][2]int{{2, 1}, {1, 3}},
		ExpectedPoints: [][2]int{{6, 1}, {7, 3}},
	}

	qTplComp := baseQ("q_tpl_comp", "math", "fill_number")
	qTplComp.Answer = "24"
	qTplComp.Template = &QuizTemplate{
		Kind:                "composite_L_area",
		PromptTemplate:      "L形面积：{w1}*{h1}+{w2}*{h2}",
		ExplanationTemplate: "面积={ans}",
		Params:              map[string]int{"w1Min": 2, "w1Max": 6, "h1Min": 2, "h1Max": 6, "w2Min": 2, "w2Max": 5, "h2Min": 2, "h2Max": 4},
	}

	qTplShade := baseQ("q_tpl_shade", "math", "fill_number")
	qTplShade.Answer = "30"
	qTplShade.Template = &QuizTemplate{
		Kind:                "shaded_rect_triangle",
		PromptTemplate:      "阴影面积：{w}x{h} 减 {cutBase}x{cutHeight}/2",
		ExplanationTemplate: "{rectArea}-{cutArea}={ans}",
		Params:              map[string]int{"wMin": 6, "wMax": 12, "hMin": 6, "hMax": 10, "cutBaseHalfMin": 1, "cutBaseHalfMax": 4, "cutHeightMin": 2, "cutHeightMax": 6},
	}

	qTplHeight := baseQ("q_tpl_h", "math", "fill_number")
	qTplHeight.Answer = "5"
	qTplHeight.Template = &QuizTemplate{
		Kind:                "parallelogram_find_height",
		PromptTemplate:      "底={base},面积={area}",
		ExplanationTemplate: "高={ans}",
		Params:              map[string]int{"baseMin": 4, "baseMax": 10, "heightMin": 3, "heightMax": 8},
	}

	qTplGCD := baseQ("q_tpl_gcd", "math", "multi_blank")
	qTplGCD.Blanks = []QuizBlankDef{
		{Label: "最大公因数", Kind: "number", Answer: "6"},
		{Label: "最小公倍数", Kind: "number", Answer: "36"},
	}
	qTplGCD.Template = &QuizTemplate{
		Kind:                "gcd_lcm_pair",
		PromptTemplate:      "{a}和{b}",
		ExplanationTemplate: "{gcd},{lcm}",
		Params:              map[string]int{"gMin": 2, "gMax": 8},
	}

	qTplDiv := baseQ("q_tpl_div", "math", "multi_blank")
	qTplDiv.Blanks = []QuizBlankDef{
		{Label: "商", Kind: "number", Answer: "4"},
		{Label: "余数", Kind: "number", Answer: "2"},
	}
	qTplDiv.Template = &QuizTemplate{
		Kind:                "div_remainder",
		PromptTemplate:      "{dividend}÷{divisor}",
		ExplanationTemplate: "商{quotient}余{remainder}",
		Params:              map[string]int{"divisorMin": 3, "divisorMax": 9, "quotientMin": 2, "quotientMax": 12},
	}

	qTplRAP := baseQ("q_tpl_rap", "math", "multi_blank")
	qTplRAP.Blanks = []QuizBlankDef{
		{Label: "面积", Kind: "number", Answer: "20", Unit: "cm²"},
		{Label: "周长", Kind: "number", Answer: "18", Unit: "cm"},
	}
	qTplRAP.Template = &QuizTemplate{
		Kind:                "rect_area_perimeter",
		PromptTemplate:      "长{length}宽{width}",
		ExplanationTemplate: "面积{area},周长{perimeter}",
		Params:              map[string]int{"lengthMin": 4, "lengthMax": 12, "widthMin": 2, "widthMax": 8},
	}

	bank := makeMinimalValidBank([]QuizQuestion{
		qChoice, qTF, qTFFalse, qMulti, qNum, qMB, qText, qOrder, qListen, qGrid,
		qTplComp, qTplShade, qTplHeight, qTplGCD, qTplDiv, qTplRAP,
	})
	if err := ValidateQuizBank(bank); err != nil {
		t.Fatalf("expected all 9 v7.0 types & 6 new templates to validate, got: %v", err)
	}
	if len(bank.Questions[1].Options) != 2 || bank.Questions[1].Options[0] != "正确" || bank.Questions[1].Answer != "正确" {
		t.Fatalf("expected true_false normalization, got opts=%v ans=%q", bank.Questions[1].Options, bank.Questions[1].Answer)
	}
	if bank.Questions[2].Answer != "错误" {
		t.Fatalf("expected FALSE->错误 normalization, got %q", bank.Questions[2].Answer)
	}

	// 验证通过 JSON 反序列化（模拟真实 quiz_bank.json）同样成功
	raw, err := json.Marshal(bank)
	if err != nil {
		t.Fatal(err)
	}
	var parsed QuizBankFile
	if err := json.Unmarshal(raw, &parsed); err != nil {
		t.Fatal(err)
	}
	if err := ValidateQuizBank(&parsed); err != nil {
		t.Fatalf("re-validated JSON bank failed: %v", err)
	}
}

func TestValidateV7RejectsInvalidPayloadsAndExternalAudio(t *testing.T) {
	cases := []struct {
		name string
		make func() QuizQuestion
		want string
	}{
		{
			name: "listen external https audioUrl",
			make: func() QuizQuestion {
				q := baseQ("bad_audio_https", "english", "listen_choice")
				q.AudioURL = "https://cdn.example.com/a.mp3"
				q.Options = []string{"A", "B"}
				q.Answer = "A"
				return q
			},
			want: "禁止使用外部",
		},
		{
			name: "listen protocol-relative audioUrl",
			make: func() QuizQuestion {
				q := baseQ("bad_audio_rel", "english", "listen_choice")
				q.AudioURL = "//cdn.example.com/a.mp3"
				q.Options = []string{"A", "B"}
				q.Answer = "A"
				return q
			},
			want: "禁止使用外部",
		},
		{
			name: "multi_choice too few options",
			make: func() QuizQuestion {
				q := baseQ("bad_mc_opts", "math", "multi_choice")
				q.Options = []string{"A", "B"}
				q.Answers = []string{"A", "B"}
				return q
			},
			want: "至少需要 3 个选项",
		},
		{
			name: "multi_choice single answer",
			make: func() QuizQuestion {
				q := baseQ("bad_mc_ans", "math", "multi_choice")
				q.Options = []string{"A", "B", "C"}
				q.Answers = []string{"A"}
				return q
			},
			want: "至少需要 2 个答案",
		},
		{
			name: "multi_blank too many blanks",
			make: func() QuizQuestion {
				q := baseQ("bad_mb", "math", "multi_blank")
				q.Blanks = []QuizBlankDef{
					{Label: "1", Kind: "number", Answer: "1"},
					{Label: "2", Kind: "number", Answer: "2"},
					{Label: "3", Kind: "number", Answer: "3"},
					{Label: "4", Kind: "number", Answer: "4"},
					{Label: "5", Kind: "number", Answer: "5"},
				}
				return q
			},
			want: "2~4",
		},
		{
			name: "order_tokens single token",
			make: func() QuizQuestion {
				q := baseQ("bad_ord", "english", "order_tokens")
				q.Tokens = []string{"only"}
				return q
			},
			want: "至少需要 2 个片段",
		},
		{
			name: "grid_plot out of bounds",
			make: func() QuizQuestion {
				q := baseQ("bad_grid_oob", "math", "grid_plot")
				q.Grid = &GridSpec{
					Cols:           6,
					Rows:           6,
					Mode:           "plot_points",
					ExpectedPoints: [][2]int{{7, 2}},
				}
				return q
			},
			want: "超出网格",
		},
		{
			name: "grid_plot trapezoid rejects parallelogram example",
			make: func() QuizQuestion {
				q := baseQ("bad_grid_trap", "math", "grid_plot")
				q.Grid = &GridSpec{
					Cols:           8,
					Rows:           6,
					Mode:           "trapezoid_area",
					TargetArea:     6,
					ExpectedPoints: [][2]int{{1, 1}, {4, 1}, {5, 3}, {2, 3}},
				}
				return q
			},
			want: "有效梯形",
		},
		{
			name: "figure invalid fraction den",
			make: func() QuizQuestion {
				q := baseQ("bad_fig_frac", "math", "fill_number")
				q.Answer = "0.5"
				q.Figure = &QuizFigure{Kind: "fraction_bar", Num: 1, Den: 0}
				return q
			},
			want: "den 必须 > 0",
		},
		{
			name: "figure grid_shape too few points",
			make: func() QuizQuestion {
				q := baseQ("bad_fig_grid", "math", "fill_number")
				q.Answer = "4"
				q.Figure = &QuizFigure{Kind: "grid_shape", Cols: 6, Rows: 6, Points: [][2]int{{1, 1}, {2, 2}}}
				return q
			},
			want: "至少需要 3 个顶点",
		},
		{
			name: "template type mismatch multi_blank on fill_number",
			make: func() QuizQuestion {
				q := baseQ("bad_tpl_mismatch", "math", "fill_number")
				q.Answer = "6"
				q.Template = &QuizTemplate{
					Kind:                "gcd_lcm_pair",
					PromptTemplate:      "{a}和{b}",
					ExplanationTemplate: "{gcd},{lcm}",
					Params:              map[string]int{"gMin": 1, "gMax": 5},
				}
				return q
			},
			want: "仅支持 multi_blank",
		},
		{
			name: "listen missing transcript",
			make: func() QuizQuestion {
				q := baseQ("bad_listen_no_tr", "english", "listen_choice")
				q.AudioURL = "./audio/voice/listen/a.mp3"
				q.Options = []string{"A", "B"}
				q.Answer = "A"
				return q
			},
			want: "缺少 transcript",
		},
		{
			name: "listen encoded traversal audioUrl",
			make: func() QuizQuestion {
				q := baseQ("bad_listen_enc", "english", "listen_choice")
				q.AudioURL = "./audio/%2e%2e/secret.mp3"
				q.Transcript = "hello"
				q.Options = []string{"A", "B"}
				q.Answer = "A"
				return q
			},
			want: "非法路径字符",
		},
		{
			name: "listen backslash audioUrl",
			make: func() QuizQuestion {
				q := baseQ("bad_listen_bs", "english", "listen_choice")
				q.AudioURL = "./audio/a\\b.mp3"
				q.Transcript = "hello"
				q.Options = []string{"A", "B"}
				q.Answer = "A"
				return q
			},
			want: "非法路径字符",
		},
		{
			name: "listen non-audio prefix",
			make: func() QuizQuestion {
				q := baseQ("bad_listen_prefix", "english", "listen_choice")
				q.AudioURL = "./other/a.mp3"
				q.Transcript = "hello"
				q.Options = []string{"A", "B"}
				q.Answer = "A"
				return q
			},
			want: "必须以 ./audio/ 或 /audio/ 开头",
		},
		{
			name: "grid_plot cols exceeds 20",
			make: func() QuizQuestion {
				q := baseQ("bad_grid_cols", "math", "grid_plot")
				q.Grid = &GridSpec{
					Cols:           21,
					Rows:           8,
					Mode:           "plot_points",
					ExpectedPoints: [][2]int{{1, 1}},
				}
				return q
			},
			want: "cols∈[2,20]",
		},
		{
			name: "grid_plot symmetry missing axis",
			make: func() QuizQuestion {
				q := baseQ("bad_grid_axis", "math", "grid_plot")
				q.Grid = &GridSpec{
					Cols:           10,
					Rows:           8,
					Mode:           "symmetry",
					GivenPoints:    [][2]int{{1, 1}},
					ExpectedPoints: [][2]int{{9, 1}},
				}
				return q
			},
			want: "对称轴",
		},
		{
			name: "grid_plot translate point count mismatch",
			make: func() QuizQuestion {
				q := baseQ("bad_grid_tr_cnt", "math", "grid_plot")
				q.Grid = &GridSpec{
					Cols:           10,
					Rows:           8,
					Mode:           "translate",
					GivenPoints:    [][2]int{{1, 1}, {2, 2}},
					ExpectedPoints: [][2]int{{3, 1}},
				}
				return q
			},
			want: "必须等于 givenPoints",
		},
		{
			name: "figure fraction den exceeds 24",
			make: func() QuizQuestion {
				q := baseQ("bad_fig_den25", "math", "fill_number")
				q.Answer = "0.5"
				q.Figure = &QuizFigure{Kind: "fraction_circle", Num: 1, Den: 25}
				return q
			},
			want: "<= 24",
		},
		{
			name: "figure fraction num exceeds den",
			make: func() QuizQuestion {
				q := baseQ("bad_fig_num", "math", "fill_number")
				q.Answer = "1.25"
				q.Figure = &QuizFigure{Kind: "fraction_bar", Num: 5, Den: 4}
				return q
			},
			want: "须在 [0, 4]",
		},
		{
			name: "figure static shaded_rect_triangle cut exceeds rect",
			make: func() QuizQuestion {
				q := baseQ("bad_fig_cut", "math", "fill_number")
				q.Answer = "10"
				q.Figure = &QuizFigure{Kind: "shaded_rect_triangle", Width: 6, Height: 6, CutBase: 8, CutHeight: 4}
				return q
			},
			want: "不能超过矩形",
		},
		{
			name: "order_tokens pool exceeds 64",
			make: func() QuizQuestion {
				q := baseQ("bad_ord_65", "english", "order_tokens")
				toks := make([]string, 65)
				for i := range toks {
					toks[i] = "w"
				}
				q.Tokens = toks
				return q
			},
			want: "超过上限 64",
		},
		{
			name: "fill_number rejects scientific notation",
			make: func() QuizQuestion {
				q := baseQ("bad_num_sci", "math", "fill_number")
				q.Answer = "1e2"
				return q
			},
			want: "合法有限数字",
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			bank := makeMinimalValidBank([]QuizQuestion{tc.make()})
			err := ValidateQuizBank(bank)
			if err == nil {
				t.Fatalf("expected error containing %q, got nil", tc.want)
			}
			if !strings.Contains(err.Error(), tc.want) {
				t.Fatalf("expected error containing %q, got: %v", tc.want, err)
			}
		})
	}
}

func TestGeometryPolygonValidators(t *testing.T) {
	// 钝角三角形：面积 = 底(4)*高(3)/2 = 6
	if area, ok := IsValidTriangle([][2]int{{0, 0}, {4, 0}, {6, 3}}); !ok || math.Abs(area-6) > 1e-6 {
		t.Fatalf("obtuse triangle expected area=6 ok=true, got %v %v", area, ok)
	}
	// 直角三角形
	if area, ok := IsValidTriangle([][2]int{{1, 1}, {5, 1}, {1, 4}}); !ok || math.Abs(area-6) > 1e-6 {
		t.Fatalf("right triangle expected area=6 ok=true, got %v %v", area, ok)
	}
	// 共线三点
	if _, ok := IsValidTriangle([][2]int{{0, 0}, {2, 2}, {4, 4}}); ok {
		t.Fatal("collinear points must not be valid triangle")
	}
	// 旋转/斜平行四边形：(0,0)->(3,1)->(4,4)->(1,3)，向量(3,1)与(1,3)叉积=8
	if area, ok := IsValidParallelogram([][2]int{{0, 0}, {4, 4}, {3, 1}, {1, 3}}); !ok || math.Abs(area-8) > 1e-6 {
		t.Fatalf("rotated parallelogram expected area=8 ok=true, got %v %v", area, ok)
	}
	// 梯形不能通过平行四边形校验
	if _, ok := IsValidParallelogram([][2]int{{0, 0}, {6, 0}, {4, 2}, {2, 2}}); ok {
		t.Fatal("trapezoid must fail IsValidParallelogram")
	}
	// 有效梯形：上底 2，下底 6，高 2，面积 8
	if area, ok := IsValidTrapezoid([][2]int{{0, 0}, {2, 2}, {6, 0}, {4, 2}}); !ok || math.Abs(area-8) > 1e-6 {
		t.Fatalf("trapezoid expected area=8 ok=true, got %v %v", area, ok)
	}
	// 平行四边形不能通过梯形校验
	if _, ok := IsValidTrapezoid([][2]int{{0, 0}, {3, 0}, {4, 2}, {1, 2}}); ok {
		t.Fatal("parallelogram must fail IsValidTrapezoid")
	}
	// 凹四边形（镖形）必须拒绝
	if _, ok := IsValidTrapezoid([][2]int{{0, 0}, {4, 0}, {2, 1}, {2, 4}}); ok {
		t.Fatal("concave quad must fail IsValidTrapezoid")
	}
}

func TestStructuredBanksTermsAndPathTraversal(t *testing.T) {
	store, err := Load(locateDataDir(t))
	if err != nil {
		t.Fatalf("Load real structured banks failed: %v", err)
	}
	pub := store.PublicPayload()
	if pub.QuizMeta.TermCounts["g5:a"] < 134 || pub.QuizMeta.TermCounts["g5:b"] < 8 {
		t.Fatalf("unexpected g5 term counts: %+v", pub.QuizMeta.TermCounts)
	}
	if pub.QuizMeta.TermCounts["all:a"] != 0 || pub.QuizMeta.TermCounts["all:b"] != 0 {
		t.Fatalf("expected cross-grade banks excluded from term counts, got %+v", pub.QuizMeta.TermCounts)
	}
	if len(pub.QuizMeta.Banks) < 10 {
		t.Fatalf("expected >= 10 structured quiz banks, got %d", len(pub.QuizMeta.Banks))
	}
	if store.Snapshot().Vocab == nil || len(store.Snapshot().Vocab.Words) == 0 {
		t.Fatalf("expected real en_vocab_1000.json loaded into Snapshot.Vocab")
	}

	// 验证分册题库文件越出 dataDir 时会被拒绝
	if _, err := resolveSafeDataSubpath(t.TempDir(), "../secret.json"); err == nil {
		t.Fatal("expected path traversal bank file to be rejected")
	}
	if _, err := resolveSafeDataSubpath(t.TempDir(), `quiz_banks\g5a_math.json`); err == nil {
		t.Fatal("expected backslash bank file path to be rejected")
	}

	// 跨学年自动升年级时，下学期应重置回新学年上学期
	loc, _ := time.LoadLocation("Asia/Shanghai")
	now2027 := time.Date(2027, 9, 1, 8, 0, 0, 0, loc)
	info := ResolveEffectiveGrade(GradeAnchorInput{
		RegisteredGrade:  "g5",
		RegisteredTerm:   "b",
		GradeAnchorYear:  2026,
		AutoPromoteGrade: true,
	}, now2027.UnixMilli(), store.Snapshot().QuizBank)
	if info.EffectiveGrade != "g6" || info.EffectiveTerm != "a" || info.PromotedCount != 1 {
		t.Fatalf("expected promoted g6 term=a, got %+v", info)
	}
}

func TestCrossGradeAllAndNewFiguresAndTemplatesValidation(t *testing.T) {
	openTop := true
	qAllVocab := QuizQuestion{
		ID: "all_v1", Region: "shenzhen", Grade: "all", Term: "all", Subject: "english_vocab",
		UnitID: "u1", UnitOrder: 1, Difficulty: "easy", Type: "choice", MinThinkSec: 2,
		Prompt: "p", Explanation: "e", Enabled: true,
		Template: &QuizTemplate{Kind: "vocab_en_to_zh", Params: map[string]int{"unitOrder": 1}},
	}
	qAllGrammar := QuizQuestion{
		ID: "all_g1", Region: "shenzhen", Grade: "all", Term: "all", Subject: "english_grammar",
		UnitID: "g1", UnitOrder: 1, Difficulty: "easy", Type: "choice", MinThinkSec: 2,
		Prompt: "He ___ a boy.", Options: []string{"is", "are"}, Answer: "is", Explanation: "e", Enabled: true,
	}
	qFrac := baseQ("g5b_frac_1", "math", "fill_number")
	qFrac.Answer = "5/6"
	qFrac.Template = &QuizTemplate{
		Kind: "fraction_add_sub", PromptTemplate: "{a}/{d1} {op} {b}/{d2}", ExplanationTemplate: "{ans}",
		Params: map[string]int{"opMode": 0},
	}
	qCuboid := baseQ("g5b_cub_1", "math", "fill_number")
	qCuboid.Answer = "52"
	qCuboid.Figure = &QuizFigure{Kind: "cuboid", Length: 4, Width: 3, Height: 2, OpenTop: &openTop, Unit: "cm"}
	qCuboid.Template = &QuizTemplate{
		Kind: "cuboid_surface_area", PromptTemplate: "{l}×{w}×{h}", ExplanationTemplate: "{ans}",
		Params: map[string]int{"minLen": 2, "maxLen": 8, "openTop": 1},
	}
	qCompass := baseQ("g5b_comp_1", "math", "choice")
	qCompass.Options = []string{"A", "B"}
	qCompass.Answer = "A"
	qCompass.Figure = &QuizFigure{
		Kind: "compass_direction", AngleDeg: 30, Quadrant: "NE",
		FromLabel: "学校", ToLabel: "图书馆", DistanceLabel: "400 m",
	}
	qBar := baseQ("g5b_bar_1", "math", "fill_number")
	qBar.Answer = "12"
	qBar.Figure = &QuizFigure{
		Kind: "double_bar_chart", Categories: []string{"一月", "二月", "三月"},
		SeriesAName: "男生", SeriesBName: "女生",
		SeriesA: []float64{10, 12, 15}, SeriesB: []float64{8, 14, 13},
	}
	qAx := baseQ("g5b_ax_1", "math", "fill_number")
	qAx.Answer = "5"
	qAx.Template = &QuizTemplate{
		Kind: "ax_plus_bx_eq", PromptTemplate: "{a}x {op} {b}x = {rhs}", ExplanationTemplate: "{coef}x={rhs},x={ans}",
		Params: map[string]int{"aMin": 3, "aMax": 8, "bMin": 1, "bMax": 4, "xMin": 2, "xMax": 10, "sub": 1},
	}
	qSpellOrd := QuizQuestion{
		ID: "all_so1", Region: "shenzhen", Grade: "all", Term: "all", Subject: "english_vocab",
		Difficulty: "medium", Type: "order_tokens", MinThinkSec: 2,
		Prompt: "p", Explanation: "e", Enabled: true,
		Template: &QuizTemplate{Kind: "vocab_spell_order", Params: map[string]int{"unitOrder": 1}},
	}
	qSpellEn := QuizQuestion{
		ID: "all_se1", Region: "shenzhen", Grade: "all", Term: "all", Subject: "english_vocab",
		Difficulty: "hard", Type: "fill_text", MinThinkSec: 2,
		Prompt: "p", Explanation: "e", Enabled: true,
		Template: &QuizTemplate{Kind: "vocab_spell_en", Params: map[string]int{"unitOrder": 1}},
	}

	bank := makeMinimalValidBank([]QuizQuestion{
		qAllVocab, qAllGrammar, qFrac, qCuboid, qCompass, qBar, qAx, qSpellOrd, qSpellEn,
	})
	bank.Subjects = append(bank.Subjects,
		SubjectDef{ID: "english_vocab", Label: "单词1000", ColorHex: "#10B981", Enabled: true},
		SubjectDef{ID: "english_grammar", Label: "英语语法", ColorHex: "#EC4899", Enabled: true},
	)
	if err := ValidateQuizBank(bank); err != nil {
		t.Fatalf("expected grade=all + new figures + new templates valid, got: %v", err)
	}

	// 验证 PublicPayload 将 grade=all 与 g5/termCounts 严格隔离
	s := &Store{snap: buildSnapshot(&MechasFile{}, &SkillsFile{}, &GachaPoolsFile{}, &ProgressionFile{}, bank, nil, nil)}
	pub := s.PublicPayload()
	if pub.QuizMeta.QuestionCounts["g5"] != 5 || pub.QuizMeta.QuestionCounts["all"] != 4 {
		t.Fatalf("expected g5=5, all=4, got %+v", pub.QuizMeta.QuestionCounts)
	}
	if pub.QuizMeta.TermCounts["all:a"] != 0 || pub.QuizMeta.TermCounts["all:b"] != 0 {
		t.Fatalf("expected cross-grade questions excluded from TermCounts, got %+v", pub.QuizMeta.TermCounts)
	}

	// 验证非法 compass_direction / double_bar_chart / cuboid 与 vocab 缺失依赖会被拒绝
	badCompass := baseQ("bad_cmp", "math", "choice")
	badCompass.Options = []string{"A", "B"}
	badCompass.Answer = "A"
	badCompass.Figure = &QuizFigure{Kind: "compass_direction", AngleDeg: 95, Quadrant: "XX"}
	if err := ValidateQuizBank(makeMinimalValidBank([]QuizQuestion{badCompass})); err == nil {
		t.Fatal("expected invalid compass_direction rejected")
	}

	badBar := baseQ("bad_bar", "math", "fill_number")
	badBar.Answer = "1"
	badBar.Figure = &QuizFigure{Kind: "double_bar_chart", Categories: []string{"A", "B"}, SeriesA: []float64{1}, SeriesB: []float64{1, 2}}
	if err := ValidateQuizBank(makeMinimalValidBank([]QuizQuestion{badBar})); err == nil {
		t.Fatal("expected mismatched double_bar_chart rejected")
	}

	badCub := baseQ("bad_cub", "math", "fill_number")
	badCub.Answer = "1"
	badCub.Figure = &QuizFigure{Kind: "cuboid", Length: 0, Width: 2, Height: 3}
	if err := ValidateQuizBank(makeMinimalValidBank([]QuizQuestion{badCub})); err == nil {
		t.Fatal("expected zero-length static cuboid rejected")
	}

	if err := validateVocabDependency(bank, nil); err == nil {
		t.Fatal("expected missing vocab dependency rejected")
	}

	// 验证临时目录加载真实 vocab 文件并参与 catalogHash
	tmpDir := t.TempDir()
	srcDir := locateDataDir(t)
	for _, name := range []string{"mechas.json", "skills.json", "gacha_pools.json", "progression.json"} {
		raw, err := os.ReadFile(filepath.Join(srcDir, name))
		if err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(tmpDir, name), raw, 0o644); err != nil {
			t.Fatal(err)
		}
	}
	qbRaw, _ := json.Marshal(bank)
	_ = os.WriteFile(filepath.Join(tmpDir, "quiz_bank.json"), qbRaw, 0o644)
	vf := VocabFile{
		SchemaVersion: "1.0.0",
		Units:         []VocabUnitDef{{ID: "u1", Order: 1, Label: "基础1"}},
		Words: []VocabWord{
			{ID: "w1", Word: "apple", Phonetic: "/ˈæpl/", POS: "n.", Zh: "苹果", UnitID: "u1", UnitOrder: 1},
			{ID: "w2", Word: "banana", POS: "n.", Zh: "香蕉", UnitID: "u1", UnitOrder: 1},
			{ID: "w3", Word: "orange", POS: "n.", Zh: "橙子", UnitID: "u1", UnitOrder: 1},
			{ID: "w4", Word: "grape", POS: "n.", Zh: "葡萄", UnitID: "u1", UnitOrder: 1},
		},
	}
	vfRaw, _ := json.Marshal(vf)
	_ = os.WriteFile(filepath.Join(tmpDir, "en_vocab_1000.json"), vfRaw, 0o644)
	loaded, err := Load(tmpDir)
	if err != nil {
		t.Fatalf("expected temp dir with vocab to load cleanly, got: %v", err)
	}
	h1 := loaded.Snapshot().CatalogHash
	vf.Words[1].Zh = "大香蕉"
	vfRaw2, _ := json.Marshal(vf)
	_ = os.WriteFile(filepath.Join(tmpDir, "en_vocab_1000.json"), vfRaw2, 0o644)
	if err := loaded.ReloadQuizBank(); err != nil {
		t.Fatalf("reload with updated vocab failed: %v", err)
	}
	if loaded.Snapshot().CatalogHash == h1 {
		t.Fatal("expected catalogHash to change when en_vocab_1000.json changes")
	}
}
