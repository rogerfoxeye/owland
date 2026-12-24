package quiz

import (
	"crypto/rand"
	"fmt"
	"math/big"
	"sort"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"

	"owland/server/internal/catalog"
)

// RenderedQuestion 表示动态实例化（或洗牌）后的单次题目数据。
type RenderedQuestion struct {
	Prompt         string
	Explanation    string
	ExpectedAnswer string
	Accept         []string
	Hint           string
	WordID         string
	Options        []string
	ShuffledOrder  []int
	CorrectIndex   int
	CorrectIndices []int                  // multi_choice 正确选项索引（升序）
	Blanks         []catalog.QuizBlankDef // multi_blank（仅服务端存 meta_json，发给前端前必须剥离 answer/accept）
	Tokens         []string               // order_tokens 洗牌后的词块池（含 distractors）
	ExpectedTokens []string               // order_tokens 正确顺序（仅服务端存 meta_json）
	Figure         *catalog.QuizFigure    // 结构化几何/分数图示参数
	Grid           *catalog.GridSpec      // grid_plot（仅服务端存 expectedPoints，发给前端前必须剥离）
}

// cryptoRandIntN 使用 crypto/rand 安全返回 [0, n) 的随机整数。
func cryptoRandIntN(n int) (int, error) {
	if n <= 1 {
		return 0, nil
	}
	v, err := rand.Int(rand.Reader, big.NewInt(int64(n)))
	if err != nil {
		return 0, err
	}
	return int(v.Int64()), nil
}

// cryptoRandRange 使用 crypto/rand 安全返回 [lo, hi] 闭区间随机整数。
func cryptoRandRange(lo, hi int) (int, error) {
	if hi <= lo {
		return lo, nil
	}
	off, err := cryptoRandIntN(hi - lo + 1)
	if err != nil {
		return 0, err
	}
	return lo + off, nil
}

// formatTenths 将十分位整数（如 24 -> "2.4", 120 -> "12"）无浮点误差地格式化为字符串。
func formatTenths(tenths int) string {
	sign := ""
	if tenths < 0 {
		sign = "-"
		tenths = -tenths
	}
	whole := tenths / 10
	frac := tenths % 10
	if frac == 0 {
		return fmt.Sprintf("%s%d", sign, whole)
	}
	return fmt.Sprintf("%s%d.%d", sign, whole, frac)
}

func replacePlaceholders(tpl string, vars map[string]string) string {
	out := tpl
	for k, v := range vars {
		out = strings.ReplaceAll(out, "{"+k+"}", v)
	}
	return out
}

func shuffleIndices(n int) ([]int, error) {
	order := make([]int, n)
	for i := 0; i < n; i++ {
		order[i] = i
	}
	for i := n - 1; i > 0; i-- {
		j, err := cryptoRandIntN(i + 1)
		if err != nil {
			return nil, err
		}
		order[i], order[j] = order[j], order[i]
	}
	return order, nil
}

func cloneFigure(fig *catalog.QuizFigure) *catalog.QuizFigure {
	if fig == nil {
		return nil
	}
	cp := *fig
	if fig.ShowAltitude != nil {
		v := *fig.ShowAltitude
		cp.ShowAltitude = &v
	}
	if fig.Shade != nil {
		v := *fig.Shade
		cp.Shade = &v
	}
	if fig.ShowFractionLbl != nil {
		v := *fig.ShowFractionLbl
		cp.ShowFractionLbl = &v
	}
	if fig.OpenTop != nil {
		v := *fig.OpenTop
		cp.OpenTop = &v
	}
	if fig.Points != nil {
		cp.Points = append([][2]int(nil), fig.Points...)
	}
	if fig.Categories != nil {
		cp.Categories = append([]string(nil), fig.Categories...)
	}
	if fig.SeriesA != nil {
		cp.SeriesA = append([]float64(nil), fig.SeriesA...)
	}
	if fig.SeriesB != nil {
		cp.SeriesB = append([]float64(nil), fig.SeriesB...)
	}
	return &cp
}

func cloneGrid(g *catalog.GridSpec) *catalog.GridSpec {
	if g == nil {
		return nil
	}
	cp := *g
	if g.AxisX != nil {
		v := *g.AxisX
		cp.AxisX = &v
	}
	if g.AxisY != nil {
		v := *g.AxisY
		cp.AxisY = &v
	}
	if g.GivenPoints != nil {
		cp.GivenPoints = append([][2]int(nil), g.GivenPoints...)
	}
	if g.ExpectedPoints != nil {
		cp.ExpectedPoints = append([][2]int(nil), g.ExpectedPoints...)
	}
	return &cp
}

func cloneBlanks(blanks []catalog.QuizBlankDef) []catalog.QuizBlankDef {
	if blanks == nil {
		return nil
	}
	out := make([]catalog.QuizBlankDef, len(blanks))
	for i, b := range blanks {
		out[i] = b
		if b.Accept != nil {
			out[i].Accept = append([]string(nil), b.Accept...)
		}
	}
	return out
}

func slicesEqualStrings(a, b []string) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}

func allSameString(xs []string) bool {
	if len(xs) <= 1 {
		return true
	}
	for i := 1; i < len(xs); i++ {
		if xs[i] != xs[0] {
			return false
		}
	}
	return true
}

// RenderQuestion 对单道题执行参数化动态生题（math 模板）或 Fisher-Yates 安全洗牌（9 类题型全覆盖）。
func RenderQuestion(q catalog.QuizQuestion) (*RenderedQuestion, error) {
	if q.Template != nil && q.Template.Kind == "math_practice" {
		if err := generateMathPractice(&q); err != nil {
			return nil, err
		}
	}
	switch q.Type {
	case "choice", "listen_choice":
		n := len(q.Options)
		order, err := shuffleIndices(n)
		if err != nil {
			return nil, fmt.Errorf("shuffle options: %w", err)
		}
		shuffled := make([]string, n)
		correctIdx := -1
		for newIdx, origIdx := range order {
			shuffled[newIdx] = q.Options[origIdx]
			if shuffled[newIdx] == q.Answer {
				correctIdx = newIdx
			}
		}
		if correctIdx < 0 {
			return nil, fmt.Errorf("question %q answer not found in options", q.ID)
		}
		return &RenderedQuestion{
			Prompt:         q.Prompt,
			Explanation:    q.Explanation,
			ExpectedAnswer: q.Answer,
			Options:        shuffled,
			ShuffledOrder:  order,
			CorrectIndex:   correctIdx,
			Figure:         cloneFigure(q.Figure),
		}, nil

	case "true_false":
		opts := append([]string(nil), q.Options...)
		if len(opts) == 0 {
			opts = []string{"正确", "错误"}
		}
		ans := q.Answer
		if strings.EqualFold(strings.TrimSpace(ans), "true") {
			ans = "正确"
		} else if strings.EqualFold(strings.TrimSpace(ans), "false") {
			ans = "错误"
		}
		order := make([]int, len(opts))
		correctIdx := -1
		for i, o := range opts {
			order[i] = i
			if o == ans {
				correctIdx = i
			}
		}
		if correctIdx < 0 {
			return nil, fmt.Errorf("true_false question %q answer %q not found in options", q.ID, ans)
		}
		return &RenderedQuestion{
			Prompt:         q.Prompt,
			Explanation:    q.Explanation,
			ExpectedAnswer: ans,
			Options:        opts,
			ShuffledOrder:  order,
			CorrectIndex:   correctIdx,
			Figure:         cloneFigure(q.Figure),
		}, nil

	case "multi_choice":
		n := len(q.Options)
		order, err := shuffleIndices(n)
		if err != nil {
			return nil, fmt.Errorf("shuffle multi_choice options: %w", err)
		}
		ansSet := make(map[string]bool, len(q.Answers))
		for _, a := range q.Answers {
			ansSet[a] = true
		}
		shuffled := make([]string, n)
		var correctIndices []int
		for newIdx, origIdx := range order {
			shuffled[newIdx] = q.Options[origIdx]
			if ansSet[shuffled[newIdx]] {
				correctIndices = append(correctIndices, newIdx)
			}
		}
		sort.Ints(correctIndices)
		if len(correctIndices) < 2 || len(correctIndices) != len(ansSet) {
			return nil, fmt.Errorf("multi_choice question %q answers mismatch options", q.ID)
		}
		displayParts := make([]string, 0, len(correctIndices))
		for _, idx := range correctIndices {
			displayParts = append(displayParts, shuffled[idx])
		}
		return &RenderedQuestion{
			Prompt:         q.Prompt,
			Explanation:    q.Explanation,
			ExpectedAnswer: strings.Join(displayParts, "、"),
			Options:        shuffled,
			ShuffledOrder:  order,
			CorrectIndex:   -1,
			CorrectIndices: correctIndices,
			Figure:         cloneFigure(q.Figure),
		}, nil

	case "fill_text":
		return &RenderedQuestion{
			Prompt:         q.Prompt,
			Explanation:    q.Explanation,
			ExpectedAnswer: q.Answer,
			Options:        []string{},
			ShuffledOrder:  []int{},
			CorrectIndex:   -1,
			Figure:         cloneFigure(q.Figure),
		}, nil

	case "order_tokens":
		expected := append([]string(nil), q.Tokens...)
		pool := make([]string, 0, len(q.Tokens)+len(q.Distractors))
		pool = append(pool, q.Tokens...)
		pool = append(pool, q.Distractors...)
		var order []int
		var shuffled []string
		maxTries := 1
		if len(q.Distractors) == 0 && !allSameString(q.Tokens) {
			maxTries = 5
		}
		for attempt := 0; attempt < maxTries; attempt++ {
			var err error
			order, err = shuffleIndices(len(pool))
			if err != nil {
				return nil, fmt.Errorf("shuffle order_tokens: %w", err)
			}
			shuffled = make([]string, len(pool))
			for i, origIdx := range order {
				shuffled[i] = pool[origIdx]
			}
			if !slicesEqualStrings(shuffled, expected) {
				break
			}
		}
		return &RenderedQuestion{
			Prompt:         q.Prompt,
			Explanation:    q.Explanation,
			ExpectedAnswer: FormatOrderTokensDisplay(expected, q.OrderMode),
			Options:        []string{},
			ShuffledOrder:  order,
			CorrectIndex:   -1,
			Tokens:         shuffled,
			ExpectedTokens: expected,
			Figure:         cloneFigure(q.Figure),
		}, nil

	case "grid_plot":
		grid := cloneGrid(q.Grid)
		return &RenderedQuestion{
			Prompt:         q.Prompt,
			Explanation:    q.Explanation,
			ExpectedAnswer: FormatGridPlotDisplay(grid),
			Options:        []string{},
			ShuffledOrder:  []int{},
			CorrectIndex:   -1,
			Figure:         cloneFigure(q.Figure),
			Grid:           grid,
		}, nil

	case "multi_blank":
		if q.Template == nil {
			blanks := cloneBlanks(q.Blanks)
			return &RenderedQuestion{
				Prompt:         q.Prompt,
				Explanation:    q.Explanation,
				ExpectedAnswer: FormatMultiBlankDisplay(blanks),
				Options:        []string{},
				ShuffledOrder:  []int{},
				CorrectIndex:   -1,
				Blanks:         blanks,
				Figure:         cloneFigure(q.Figure),
			}, nil
		}
		return renderMathTemplate(&q)

	default:
		// fill_number：无动态模板时使用题库默认实例
		if q.Template == nil {
			return &RenderedQuestion{
				Prompt:         q.Prompt,
				Explanation:    q.Explanation,
				ExpectedAnswer: q.Answer,
				Options:        []string{},
				ShuffledOrder:  []int{},
				CorrectIndex:   -1,
				Figure:         cloneFigure(q.Figure),
			}, nil
		}
		return renderMathTemplate(&q)
	}
}

func linearUnitFromQuestion(q *catalog.QuizQuestion) string {
	if q == nil {
		return "cm"
	}
	if q.Figure != nil && strings.TrimSpace(q.Figure.Unit) != "" {
		return strings.TrimSpace(q.Figure.Unit)
	}
	u := strings.TrimSpace(q.Unit)
	switch {
	case strings.Contains(u, "平方米") || strings.Contains(u, "m²") || u == "米" || u == "m":
		return "m"
	case strings.Contains(u, "平方分米") || strings.Contains(u, "dm²") || u == "分米" || u == "dm":
		return "dm"
	case strings.Contains(u, "平方厘米") || strings.Contains(u, "cm²") || u == "厘米" || u == "cm":
		return "cm"
	default:
		return "cm"
	}
}

func boolPtr(v bool) *bool { return &v }

func buildTemplateBlanks(q *catalog.QuizQuestion, defaults []catalog.QuizBlankDef) []catalog.QuizBlankDef {
	if q != nil && len(q.Blanks) == len(defaults) {
		out := make([]catalog.QuizBlankDef, len(defaults))
		for i, d := range defaults {
			base := q.Blanks[i]
			base.Kind = "number"
			base.Answer = d.Answer
			base.Accept = nil // 动态参数每次随机，不使用静态 accept
			if strings.TrimSpace(base.Label) == "" {
				base.Label = d.Label
			}
			if strings.TrimSpace(base.Unit) == "" {
				base.Unit = d.Unit
			}
			out[i] = base
		}
		return out
	}
	return defaults
}

var coprimePairs = [][2]int{
	{2, 3},
	{2, 5},
	{3, 4},
	{3, 5},
	{4, 5},
	{3, 7},
}

var grade5FracPairs = [][2]int{
	{2, 3}, {2, 5}, {3, 4}, {3, 5}, {3, 8}, {4, 5}, {4, 6}, {5, 6},
	{3, 6}, {4, 8}, {6, 8}, {5, 10}, {4, 10}, {6, 9}, {3, 7}, {2, 7},
}

var fracMulDivDens = []int{2, 3, 4, 5, 6, 7, 8, 9, 10}
var fracIntMulDens = []int{2, 3, 4, 5, 6, 7, 8, 9, 10, 12}

func gcdInt(a, b int) int {
	if a < 0 {
		a = -a
	}
	if b < 0 {
		b = -b
	}
	for b != 0 {
		a, b = b, a%b
	}
	if a == 0 {
		return 1
	}
	return a
}

func lcmInt(a, b int) int {
	if a == 0 || b == 0 {
		return 0
	}
	return (a / gcdInt(a, b)) * b
}

func reduceFraction(num, den int) (int, int) {
	if den == 0 {
		return 0, 1
	}
	if den < 0 {
		num = -num
		den = -den
	}
	g := gcdInt(num, den)
	return num / g, den / g
}

func formatReducedFraction(num, den int) string {
	rn, rd := reduceFraction(num, den)
	if rd == 1 {
		return strconv.Itoa(rn)
	}
	return fmt.Sprintf("%d/%d", rn, rd)
}

func pickProperReducedFraction(dens []int) (int, int, error) {
	idx, err := cryptoRandIntN(len(dens))
	if err != nil {
		return 0, 0, err
	}
	d := dens[idx]
	a, err := cryptoRandRange(1, d-1)
	if err != nil {
		return 0, 0, err
	}
	ra, rd := reduceFraction(a, d)
	return ra, rd, nil
}

func isASCIILettersLen(word string, minLen, maxLen int) bool {
	if len(word) < minLen || len(word) > maxLen {
		return false
	}
	for i := 0; i < len(word); i++ {
		ch := word[i]
		if !((ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z')) {
			return false
		}
	}
	return true
}

func formatPhonetic(raw string) string {
	p := strings.TrimSpace(raw)
	if p == "" {
		return ""
	}
	if strings.HasPrefix(p, "[") || strings.HasPrefix(p, "/") {
		return p
	}
	return "[" + p + "]"
}

func formatVocabExplanation(w catalog.VocabWord) string {
	head := w.Word
	if ph := formatPhonetic(w.Phonetic); ph != "" {
		head += " " + ph
	}
	out := head + " = " + w.Zh
	if ex := strings.TrimSpace(w.Example); ex != "" {
		if exZh := strings.TrimSpace(w.ExampleZh); exZh != "" {
			out += fmt.Sprintf(" | 例句：%s (%s)", ex, exZh)
		} else {
			out += fmt.Sprintf(" | 例句：%s", ex)
		}
	}
	return out
}

func buildMaskedWordHint(word string) string {
	runes := []rune(word)
	if len(runes) == 0 {
		return ""
	}
	parts := make([]string, 0, len(runes))
	firstLetterShown := false
	for _, r := range runes {
		if unicode.IsLetter(r) {
			if !firstLetterShown {
				parts = append(parts, string(r))
				firstLetterShown = true
			} else {
				parts = append(parts, "_")
			}
		} else if unicode.IsSpace(r) {
			parts = append(parts, "  ")
		} else {
			parts = append(parts, string(r))
		}
	}
	return strings.Join(parts, " ")
}

func absInt(v int) int {
	if v < 0 {
		return -v
	}
	return v
}

func pickVocabDistractors(
	target catalog.VocabWord,
	unitPool []catalog.VocabWord,
	globalPool []catalog.VocabWord,
	count int,
	fieldFn func(catalog.VocabWord) string,
) ([]catalog.VocabWord, error) {
	targetVal := strings.ToLower(strings.TrimSpace(fieldFn(target)))
	targetLen := utf8.RuneCountInString(strings.TrimSpace(fieldFn(target)))
	targetPOS := strings.ToLower(strings.TrimSpace(target.POS))

	seenVal := map[string]bool{targetVal: true}
	usedID := map[string]bool{target.ID: true}

	tiers := [][]catalog.VocabWord{
		{}, {}, {}, {}, {},
	}
	classify := func(pool []catalog.VocabWord, inUnit bool) {
		for _, w := range pool {
			if usedID[w.ID] {
				continue
			}
			val := strings.ToLower(strings.TrimSpace(fieldFn(w)))
			if val == "" || seenVal[val] {
				continue
			}
			samePOS := targetPOS != "" && strings.ToLower(strings.TrimSpace(w.POS)) == targetPOS
			nearLen := absInt(utf8.RuneCountInString(strings.TrimSpace(fieldFn(w)))-targetLen) <= 3
			switch {
			case inUnit && samePOS && nearLen:
				tiers[0] = append(tiers[0], w)
			case inUnit && samePOS:
				tiers[1] = append(tiers[1], w)
			case inUnit:
				tiers[2] = append(tiers[2], w)
			case samePOS && nearLen:
				tiers[3] = append(tiers[3], w)
			default:
				tiers[4] = append(tiers[4], w)
			}
		}
	}
	classify(unitPool, true)
	classify(globalPool, false)

	chosen := make([]catalog.VocabWord, 0, count)
	for _, tier := range tiers {
		if len(chosen) >= count {
			break
		}
		if len(tier) == 0 {
			continue
		}
		order, err := shuffleIndices(len(tier))
		if err != nil {
			return nil, err
		}
		for _, idx := range order {
			if len(chosen) >= count {
				break
			}
			w := tier[idx]
			val := strings.ToLower(strings.TrimSpace(fieldFn(w)))
			if usedID[w.ID] || seenVal[val] {
				continue
			}
			usedID[w.ID] = true
			seenVal[val] = true
			chosen = append(chosen, w)
		}
	}
	return chosen, nil
}

// RenderVocabQuestion 基于 1000 词词库渲染 vocab_* 动态题目（保留防泄密与智能干扰项策略）。
func RenderVocabQuestion(q catalog.QuizQuestion, snap *catalog.Snapshot, targetWord *catalog.VocabWord) (*RenderedQuestion, error) {
	if snap == nil || snap.Vocab == nil || len(snap.Vocab.Words) == 0 {
		return nil, fmt.Errorf("vocab catalog is empty")
	}
	if q.Template == nil {
		return nil, fmt.Errorf("vocab question %q missing template", q.ID)
	}
	unitOrder := q.Template.Params["unitOrder"]
	if unitOrder <= 0 {
		unitOrder = q.UnitOrder
	}
	unitPool := snap.VocabByUnit[unitOrder]
	if len(unitPool) == 0 {
		unitPool = snap.Vocab.Words
	}
	globalPool := snap.Vocab.Words

	var target catalog.VocabWord
	if targetWord != nil {
		target = *targetWord
	} else {
		pickPool := unitPool
		if q.Template.Kind == "vocab_spell_order" {
			filtered := make([]catalog.VocabWord, 0, len(unitPool))
			for _, w := range unitPool {
				if isASCIILettersLen(w.Word, 3, 12) {
					filtered = append(filtered, w)
				}
			}
			if len(filtered) == 0 {
				for _, w := range globalPool {
					if isASCIILettersLen(w.Word, 3, 12) {
						filtered = append(filtered, w)
					}
				}
			}
			if len(filtered) > 0 {
				pickPool = filtered
			}
		}
		idx, err := cryptoRandIntN(len(pickPool))
		if err != nil {
			return nil, err
		}
		target = pickPool[idx]
	}

	ph := formatPhonetic(target.Phonetic)
	richExp := formatVocabExplanation(target)
	expVars := map[string]string{
		"word":      target.Word,
		"phonetic":  ph,
		"pos":       target.POS,
		"zh":        target.Zh,
		"example":   target.Example,
		"exampleZh": target.ExampleZh,
	}
	explanation := richExp
	if tplExp := strings.TrimSpace(q.Template.ExplanationTemplate); tplExp != "" {
		if renderedExp := strings.TrimSpace(replacePlaceholders(tplExp, expVars)); renderedExp != "" && !strings.Contains(renderedExp, "{") {
			explanation = renderedExp
		}
	}

	switch q.Template.Kind {
	case "vocab_en_to_zh":
		dists, err := pickVocabDistractors(target, unitPool, globalPool, 3, func(w catalog.VocabWord) string { return w.Zh })
		if err != nil {
			return nil, err
		}
		opts := make([]string, 0, 1+len(dists))
		opts = append(opts, target.Zh)
		for _, d := range dists {
			opts = append(opts, d.Zh)
		}
		order, err := shuffleIndices(len(opts))
		if err != nil {
			return nil, err
		}
		shuffled := make([]string, len(opts))
		correctIdx := -1
		for ni, oi := range order {
			shuffled[ni] = opts[oi]
			if oi == 0 {
				correctIdx = ni
			}
		}
		promptVars := map[string]string{
			"word":     target.Word,
			"phonetic": ph,
			"pos":      target.POS,
		}
		promptTpl := strings.TrimSpace(q.Template.PromptTemplate)
		if promptTpl == "" {
			promptTpl = "单词 “{word}” {phonetic} {pos} 的中文意思是？"
		}
		prompt := strings.Join(strings.Fields(replacePlaceholders(promptTpl, promptVars)), " ")
		return &RenderedQuestion{
			Prompt:         prompt,
			Explanation:    explanation,
			ExpectedAnswer: target.Zh,
			WordID:         target.ID,
			Options:        shuffled,
			ShuffledOrder:  order,
			CorrectIndex:   correctIdx,
		}, nil

	case "vocab_zh_to_en":
		dists, err := pickVocabDistractors(target, unitPool, globalPool, 3, func(w catalog.VocabWord) string { return w.Word })
		if err != nil {
			return nil, err
		}
		opts := make([]string, 0, 1+len(dists))
		opts = append(opts, target.Word)
		for _, d := range dists {
			opts = append(opts, d.Word)
		}
		order, err := shuffleIndices(len(opts))
		if err != nil {
			return nil, err
		}
		shuffled := make([]string, len(opts))
		correctIdx := -1
		for ni, oi := range order {
			shuffled[ni] = opts[oi]
			if oi == 0 {
				correctIdx = ni
			}
		}
		promptVars := map[string]string{
			"zh":  target.Zh,
			"pos": target.POS,
		}
		promptTpl := strings.TrimSpace(q.Template.PromptTemplate)
		if promptTpl == "" {
			promptTpl = "中文 “{zh}” {pos} 对应的英语单词是？"
		}
		prompt := strings.Join(strings.Fields(replacePlaceholders(promptTpl, promptVars)), " ")
		return &RenderedQuestion{
			Prompt:         prompt,
			Explanation:    explanation,
			ExpectedAnswer: target.Word,
			WordID:         target.ID,
			Options:        shuffled,
			ShuffledOrder:  order,
			CorrectIndex:   correctIdx,
		}, nil

	case "vocab_spell_order":
		if !isASCIILettersLen(target.Word, 3, 12) {
			return nil, fmt.Errorf("word %q (%s) is not suitable for vocab_spell_order", target.ID, target.Word)
		}
		isProper := unicode.IsUpper(rune(target.Word[0]))
		wordSeq := target.Word
		if !isProper {
			wordSeq = strings.ToLower(wordSeq)
		}
		expected := make([]string, 0, len(wordSeq))
		usedLower := make(map[rune]bool, len(wordSeq))
		for _, r := range wordSeq {
			expected = append(expected, string(r))
			usedLower[unicode.ToLower(r)] = true
		}
		candidates := make([]string, 0, 26)
		for _, r := range "aeiournstlcmdpbghfwk" {
			if !usedLower[r] {
				candidates = append(candidates, string(r))
			}
		}
		if len(candidates) < 2 {
			for r := 'a'; r <= 'z'; r++ {
				if !usedLower[r] {
					candidates = append(candidates, string(r))
				}
			}
		}
		if len(candidates) < 2 {
			candidates = []string{"q", "z"}
		}
		cOrder, err := shuffleIndices(len(candidates))
		if err != nil {
			return nil, err
		}
		pool := make([]string, 0, len(expected)+2)
		pool = append(pool, expected...)
		pool = append(pool, candidates[cOrder[0]], candidates[cOrder[1]])

		var order []int
		var shuffled []string
		for attempt := 0; attempt < 6; attempt++ {
			order, err = shuffleIndices(len(pool))
			if err != nil {
				return nil, err
			}
			shuffled = make([]string, len(pool))
			for i, oi := range order {
				shuffled[i] = pool[oi]
			}
			if !slicesEqualStrings(shuffled, expected) {
				break
			}
		}
		promptVars := map[string]string{
			"zh":  target.Zh,
			"pos": target.POS,
		}
		promptTpl := strings.TrimSpace(q.Template.PromptTemplate)
		if promptTpl == "" {
			promptTpl = "根据中文意思拼出英语单词：{zh} {pos}"
		}
		prompt := strings.Join(strings.Fields(replacePlaceholders(promptTpl, promptVars)), " ")
		return &RenderedQuestion{
			Prompt:         prompt,
			Explanation:    explanation,
			ExpectedAnswer: target.Word,
			WordID:         target.ID,
			Options:        []string{},
			ShuffledOrder:  order,
			CorrectIndex:   -1,
			Tokens:         shuffled,
			ExpectedTokens: expected,
		}, nil

	case "vocab_spell_en":
		mask := buildMaskedWordHint(target.Word)
		promptVars := map[string]string{
			"zh":   target.Zh,
			"pos":  target.POS,
			"mask": mask,
			"hint": mask,
		}
		promptTpl := strings.TrimSpace(q.Template.PromptTemplate)
		if promptTpl == "" {
			promptTpl = "请拼写对应的英语单词：{zh} {pos}（提示：{mask}）"
		} else if !strings.Contains(promptTpl, "{mask}") && !strings.Contains(promptTpl, "{hint}") {
			promptTpl += "（提示：{mask}）"
		}
		prompt := strings.Join(strings.Fields(replacePlaceholders(promptTpl, promptVars)), " ")
		accept := make([]string, 0, 2)
		lower := strings.ToLower(strings.TrimSpace(target.Word))
		if lower != "" && lower != target.Word {
			accept = append(accept, lower)
		}
		return &RenderedQuestion{
			Prompt:         prompt,
			Explanation:    explanation,
			ExpectedAnswer: target.Word,
			Accept:         accept,
			Hint:           "拼写提示：" + mask,
			WordID:         target.ID,
			Options:        []string{},
			ShuffledOrder:  []int{},
			CorrectIndex:   -1,
		}, nil

	default:
		return nil, fmt.Errorf("unsupported vocab template kind: %q", q.Template.Kind)
	}
}

func renderMathTemplate(q *catalog.QuizQuestion) (*RenderedQuestion, error) {
	tpl := q.Template
	p := tpl.Params
	vars := make(map[string]string)
	var ansStr string
	var fig *catalog.QuizFigure
	var blanks []catalog.QuizBlankDef
	if q != nil && q.Figure != nil {
		fig = cloneFigure(q.Figure)
	}
	linUnit := linearUnitFromQuestion(q)

	switch tpl.Kind {
	case "decimal_mul_int":
		aTenths, err := cryptoRandRange(p["aTenthsMin"], p["aTenthsMax"])
		if err != nil {
			return nil, err
		}
		b, err := cryptoRandRange(p["bMin"], p["bMax"])
		if err != nil {
			return nil, err
		}
		ansTenths := aTenths * b
		ansStr = formatTenths(ansTenths)
		vars["a"] = formatTenths(aTenths)
		vars["b"] = strconv.Itoa(b)
		vars["ans"] = ansStr

	case "decimal_div_int":
		ansTenths, err := cryptoRandRange(p["ansTenthsMin"], p["ansTenthsMax"])
		if err != nil {
			return nil, err
		}
		n, err := cryptoRandRange(p["nMin"], p["nMax"])
		if err != nil {
			return nil, err
		}
		totalTenths := ansTenths * n
		ansStr = formatTenths(ansTenths)
		vars["total"] = formatTenths(totalTenths)
		vars["n"] = strconv.Itoa(n)
		vars["ans"] = ansStr

	case "parallelogram_area":
		base, err := cryptoRandRange(p["baseMin"], p["baseMax"])
		if err != nil {
			return nil, err
		}
		height, err := cryptoRandRange(p["heightMin"], p["heightMax"])
		if err != nil {
			return nil, err
		}
		ans := base * height
		ansStr = strconv.Itoa(ans)
		vars["base"] = strconv.Itoa(base)
		vars["height"] = strconv.Itoa(height)
		vars["ans"] = ansStr
		fig = &catalog.QuizFigure{
			Kind:         "parallelogram",
			Base:         float64(base),
			Height:       float64(height),
			Unit:         linUnit,
			ShowAltitude: boolPtr(true),
		}

	case "triangle_area":
		baseHalf, err := cryptoRandRange(p["baseHalfMin"], p["baseHalfMax"])
		if err != nil {
			return nil, err
		}
		height, err := cryptoRandRange(p["heightMin"], p["heightMax"])
		if err != nil {
			return nil, err
		}
		base := baseHalf * 2
		ans := baseHalf * height
		ansStr = strconv.Itoa(ans)
		vars["base"] = strconv.Itoa(base)
		vars["height"] = strconv.Itoa(height)
		vars["ans"] = ansStr
		variant := "acute"
		if q != nil && q.Figure != nil && q.Figure.Variant != "" {
			variant = q.Figure.Variant
		}
		fig = &catalog.QuizFigure{
			Kind:         "triangle",
			Base:         float64(base),
			Height:       float64(height),
			Variant:      variant,
			Unit:         linUnit,
			ShowAltitude: boolPtr(true),
		}

	case "trapezoid_area":
		a, err := cryptoRandRange(p["aMin"], p["aMax"])
		if err != nil {
			return nil, err
		}
		diff, err := cryptoRandRange(p["diffMin"], p["diffMax"])
		if err != nil {
			return nil, err
		}
		hHalf, err := cryptoRandRange(p["hHalfMin"], p["hHalfMax"])
		if err != nil {
			return nil, err
		}
		b := a + diff
		h := hHalf * 2
		ans := (a + b) * hHalf
		ansStr = strconv.Itoa(ans)
		vars["a"] = strconv.Itoa(a)
		vars["b"] = strconv.Itoa(b)
		vars["h"] = strconv.Itoa(h)
		vars["ans"] = ansStr
		fig = &catalog.QuizFigure{
			Kind:         "trapezoid",
			Top:          float64(a),
			Bottom:       float64(b),
			Height:       float64(h),
			Unit:         linUnit,
			ShowAltitude: boolPtr(true),
		}

	case "linear_eq":
		k, err := cryptoRandRange(p["kMin"], p["kMax"])
		if err != nil {
			return nil, err
		}
		x, err := cryptoRandRange(p["xMin"], p["xMax"])
		if err != nil {
			return nil, err
		}
		b, err := cryptoRandRange(p["bMin"], p["bMax"])
		if err != nil {
			return nil, err
		}
		kx := k * x
		rhs := kx + b
		ansStr = strconv.Itoa(x)
		vars["k"] = strconv.Itoa(k)
		vars["b"] = strconv.Itoa(b)
		vars["kx"] = strconv.Itoa(kx)
		vars["rhs"] = strconv.Itoa(rhs)
		vars["ans"] = ansStr

	case "lcm_two":
		g, err := cryptoRandRange(p["gMin"], p["gMax"])
		if err != nil {
			return nil, err
		}
		pairIdx, err := cryptoRandIntN(len(coprimePairs))
		if err != nil {
			return nil, err
		}
		pair := coprimePairs[pairIdx]
		a := g * pair[0]
		b := g * pair[1]
		ans := g * pair[0] * pair[1]
		ansStr = strconv.Itoa(ans)
		vars["a"] = strconv.Itoa(a)
		vars["b"] = strconv.Itoa(b)
		vars["g"] = strconv.Itoa(g)
		vars["ans"] = ansStr

	case "meet_travel":
		t, err := cryptoRandRange(p["tMin"], p["tMax"])
		if err != nil {
			return nil, err
		}
		v1Step, err := cryptoRandRange(p["v1StepMin"], p["v1StepMax"])
		if err != nil {
			return nil, err
		}
		v2Step, err := cryptoRandRange(p["v2StepMin"], p["v2StepMax"])
		if err != nil {
			return nil, err
		}
		v1 := v1Step * 5
		v2 := v2Step * 5
		vsum := v1 + v2
		dist := vsum * t
		ansStr = strconv.Itoa(t)
		vars["dist"] = strconv.Itoa(dist)
		vars["v1"] = strconv.Itoa(v1)
		vars["v2"] = strconv.Itoa(v2)
		vars["vsum"] = strconv.Itoa(vsum)
		vars["ans"] = ansStr

	case "rect_area":
		length, err := cryptoRandRange(p["lengthMin"], p["lengthMax"])
		if err != nil {
			return nil, err
		}
		width, err := cryptoRandRange(p["widthMin"], p["widthMax"])
		if err != nil {
			return nil, err
		}
		ans := length * width
		ansStr = strconv.Itoa(ans)
		vars["length"] = strconv.Itoa(length)
		vars["width"] = strconv.Itoa(width)
		vars["ans"] = ansStr
		fig = &catalog.QuizFigure{
			Kind:   "rect",
			Width:  float64(length),
			Height: float64(width),
			Unit:   linUnit,
		}

	case "composite_L_area":
		w1, err := cryptoRandRange(p["w1Min"], p["w1Max"])
		if err != nil {
			return nil, err
		}
		h1, err := cryptoRandRange(p["h1Min"], p["h1Max"])
		if err != nil {
			return nil, err
		}
		w2, err := cryptoRandRange(p["w2Min"], p["w2Max"])
		if err != nil {
			return nil, err
		}
		h2, err := cryptoRandRange(p["h2Min"], p["h2Max"])
		if err != nil {
			return nil, err
		}
		a1 := w1 * h1
		a2 := w2 * h2
		ans := a1 + a2
		ansStr = strconv.Itoa(ans)
		vars["w1"] = strconv.Itoa(w1)
		vars["h1"] = strconv.Itoa(h1)
		vars["w2"] = strconv.Itoa(w2)
		vars["h2"] = strconv.Itoa(h2)
		vars["a1"] = strconv.Itoa(a1)
		vars["a2"] = strconv.Itoa(a2)
		vars["ans"] = ansStr
		fig = &catalog.QuizFigure{
			Kind: "composite_L",
			W1:   float64(w1),
			H1:   float64(h1),
			W2:   float64(w2),
			H2:   float64(h2),
			Unit: linUnit,
		}

	case "shaded_rect_triangle":
		w, err := cryptoRandRange(p["wMin"], p["wMax"])
		if err != nil {
			return nil, err
		}
		h, err := cryptoRandRange(p["hMin"], p["hMax"])
		if err != nil {
			return nil, err
		}
		cbHalfHi := p["cutBaseHalfMax"]
		if w/2 < cbHalfHi {
			cbHalfHi = w / 2
		}
		cbHalfLo := p["cutBaseHalfMin"]
		if cbHalfLo > cbHalfHi {
			cbHalfLo = cbHalfHi
		}
		if cbHalfLo < 1 {
			cbHalfLo = 1
		}
		if cbHalfHi < cbHalfLo {
			cbHalfHi = cbHalfLo
		}
		cutBaseHalf, err := cryptoRandRange(cbHalfLo, cbHalfHi)
		if err != nil {
			return nil, err
		}
		chHi := p["cutHeightMax"]
		if h < chHi {
			chHi = h
		}
		chLo := p["cutHeightMin"]
		if chLo > chHi {
			chLo = chHi
		}
		if chLo < 1 {
			chLo = 1
		}
		if chHi < chLo {
			chHi = chLo
		}
		cutHeight, err := cryptoRandRange(chLo, chHi)
		if err != nil {
			return nil, err
		}
		cutBase := cutBaseHalf * 2
		rectArea := w * h
		cutArea := cutBaseHalf * cutHeight
		ans := rectArea - cutArea
		ansStr = strconv.Itoa(ans)
		vars["w"] = strconv.Itoa(w)
		vars["h"] = strconv.Itoa(h)
		vars["cutBase"] = strconv.Itoa(cutBase)
		vars["cutHeight"] = strconv.Itoa(cutHeight)
		vars["rectArea"] = strconv.Itoa(rectArea)
		vars["cutArea"] = strconv.Itoa(cutArea)
		vars["ans"] = ansStr
		fig = &catalog.QuizFigure{
			Kind:      "shaded_rect_triangle",
			Width:     float64(w),
			Height:    float64(h),
			CutBase:   float64(cutBase),
			CutHeight: float64(cutHeight),
			Unit:      linUnit,
		}

	case "parallelogram_find_height":
		base, err := cryptoRandRange(p["baseMin"], p["baseMax"])
		if err != nil {
			return nil, err
		}
		height, err := cryptoRandRange(p["heightMin"], p["heightMax"])
		if err != nil {
			return nil, err
		}
		area := base * height
		ansStr = strconv.Itoa(height)
		vars["base"] = strconv.Itoa(base)
		vars["height"] = strconv.Itoa(height)
		vars["area"] = strconv.Itoa(area)
		vars["ans"] = ansStr
		fig = &catalog.QuizFigure{
			Kind:         "parallelogram",
			Base:         float64(base),
			Height:       0,
			Unit:         linUnit,
			ShowAltitude: boolPtr(true),
			Label:        "高=?",
		}

	case "gcd_lcm_pair":
		g, err := cryptoRandRange(p["gMin"], p["gMax"])
		if err != nil {
			return nil, err
		}
		pairIdx, err := cryptoRandIntN(len(coprimePairs))
		if err != nil {
			return nil, err
		}
		pair := coprimePairs[pairIdx]
		a := g * pair[0]
		b := g * pair[1]
		lcm := g * pair[0] * pair[1]
		vars["a"] = strconv.Itoa(a)
		vars["b"] = strconv.Itoa(b)
		vars["g"] = strconv.Itoa(g)
		vars["gcd"] = strconv.Itoa(g)
		vars["lcm"] = strconv.Itoa(lcm)
		blanks = buildTemplateBlanks(q, []catalog.QuizBlankDef{
			{Label: "最大公因数", Kind: "number", Answer: strconv.Itoa(g)},
			{Label: "最小公倍数", Kind: "number", Answer: strconv.Itoa(lcm)},
		})
		ansStr = FormatMultiBlankDisplay(blanks)

	case "div_remainder":
		divisor, err := cryptoRandRange(p["divisorMin"], p["divisorMax"])
		if err != nil {
			return nil, err
		}
		quotient, err := cryptoRandRange(p["quotientMin"], p["quotientMax"])
		if err != nil {
			return nil, err
		}
		rem, err := cryptoRandRange(1, divisor-1)
		if err != nil {
			return nil, err
		}
		dividend := divisor*quotient + rem
		vars["dividend"] = strconv.Itoa(dividend)
		vars["divisor"] = strconv.Itoa(divisor)
		vars["quotient"] = strconv.Itoa(quotient)
		vars["remainder"] = strconv.Itoa(rem)
		blanks = buildTemplateBlanks(q, []catalog.QuizBlankDef{
			{Label: "商", Kind: "number", Answer: strconv.Itoa(quotient)},
			{Label: "余数", Kind: "number", Answer: strconv.Itoa(rem)},
		})
		ansStr = FormatMultiBlankDisplay(blanks)

	case "rect_area_perimeter":
		length, err := cryptoRandRange(p["lengthMin"], p["lengthMax"])
		if err != nil {
			return nil, err
		}
		width, err := cryptoRandRange(p["widthMin"], p["widthMax"])
		if err != nil {
			return nil, err
		}
		area := length * width
		perimeter := 2 * (length + width)
		vars["length"] = strconv.Itoa(length)
		vars["width"] = strconv.Itoa(width)
		vars["area"] = strconv.Itoa(area)
		vars["perimeter"] = strconv.Itoa(perimeter)
		areaUnit := "cm²"
		if linUnit == "m" {
			areaUnit = "m²"
		} else if linUnit == "dm" {
			areaUnit = "dm²"
		}
		blanks = buildTemplateBlanks(q, []catalog.QuizBlankDef{
			{Label: "面积", Kind: "number", Answer: strconv.Itoa(area), Unit: areaUnit},
			{Label: "周长", Kind: "number", Answer: strconv.Itoa(perimeter), Unit: linUnit},
		})
		ansStr = FormatMultiBlankDisplay(blanks)
		fig = &catalog.QuizFigure{
			Kind:   "rect",
			Width:  float64(length),
			Height: float64(width),
			Unit:   linUnit,
		}

	case "percent_of_int":
		totalStep, err := cryptoRandRange(p["totalStepMin"], p["totalStepMax"])
		if err != nil {
			return nil, err
		}
		pctHalf, err := cryptoRandRange(p["pctHalfMin"], p["pctHalfMax"])
		if err != nil {
			return nil, err
		}
		total := totalStep * 50
		pct := pctHalf * 2
		// total 是 50 的倍数且 pct 是偶数，故 total * pct 必能被 100 整除，绝无浮点误差。
		ans := (total * pct) / 100
		ansStr = strconv.Itoa(ans)
		vars["total"] = strconv.Itoa(total)
		vars["pct"] = strconv.Itoa(pct)
		vars["ans"] = ansStr

	case "fraction_add_sub":
		opMode := p["opMode"]
		isSub := opMode == 2
		if opMode == 0 {
			r, err := cryptoRandIntN(2)
			if err != nil {
				return nil, err
			}
			isSub = r == 1
		}
		var a, d1, b, d2, lcm, na, nb int
		for tries := 0; tries < 32; tries++ {
			pi, err := cryptoRandIntN(len(grade5FracPairs))
			if err != nil {
				return nil, err
			}
			pair := grade5FracPairs[pi]
			d1, d2 = pair[0], pair[1]
			swapD, err := cryptoRandIntN(2)
			if err != nil {
				return nil, err
			}
			if swapD == 1 {
				d1, d2 = d2, d1
			}
			a, err = cryptoRandRange(1, d1-1)
			if err != nil {
				return nil, err
			}
			b, err = cryptoRandRange(1, d2-1)
			if err != nil {
				return nil, err
			}
			lcm = lcmInt(d1, d2)
			na = a * (lcm / d1)
			nb = b * (lcm / d2)
			if !isSub || na != nb {
				break
			}
		}
		if isSub && na == nb {
			a, d1, b, d2 = 2, 3, 1, 2
			lcm = 6
			na, nb = 4, 3
		}
		if isSub && na < nb {
			a, b = b, a
			d1, d2 = d2, d1
			na, nb = nb, na
		}
		op := "+"
		rawNum := na + nb
		if isSub {
			op = "−"
			rawNum = na - nb
		}
		ansStr = formatReducedFraction(rawNum, lcm)
		vars["a"] = strconv.Itoa(a)
		vars["d1"] = strconv.Itoa(d1)
		vars["b"] = strconv.Itoa(b)
		vars["d2"] = strconv.Itoa(d2)
		vars["op"] = op
		vars["lcm"] = strconv.Itoa(lcm)
		vars["na"] = strconv.Itoa(na)
		vars["nb"] = strconv.Itoa(nb)
		vars["rawNum"] = strconv.Itoa(rawNum)
		vars["ans"] = ansStr

	case "fraction_mul":
		mode := p["mode"]
		var a, d1, b, d2, n int
		if mode == 1 {
			var err error
			n, err = cryptoRandRange(2, 9)
			if err != nil {
				return nil, err
			}
			a, d1, err = pickProperReducedFraction(fracIntMulDens)
			if err != nil {
				return nil, err
			}
			b, d2 = 1, 1
			ansStr = formatReducedFraction(n*a, d1)
		} else {
			var err error
			a, d1, err = pickProperReducedFraction(fracMulDivDens)
			if err != nil {
				return nil, err
			}
			b, d2, err = pickProperReducedFraction(fracMulDivDens)
			if err != nil {
				return nil, err
			}
			n = 1
			ansStr = formatReducedFraction(a*b, d1*d2)
		}
		vars["a"] = strconv.Itoa(a)
		vars["d1"] = strconv.Itoa(d1)
		vars["b"] = strconv.Itoa(b)
		vars["d2"] = strconv.Itoa(d2)
		vars["n"] = strconv.Itoa(n)
		vars["ans"] = ansStr

	case "fraction_div":
		mode := p["mode"]
		var a, d1, b, d2, n int
		switch mode {
		case 1:
			var err error
			a, d1, err = pickProperReducedFraction(fracMulDivDens)
			if err != nil {
				return nil, err
			}
			b, d2, err = pickProperReducedFraction(fracMulDivDens)
			if err != nil {
				return nil, err
			}
			n = 1
			ansStr = formatReducedFraction(a*d2, d1*b)
		case 2:
			var err error
			n, err = cryptoRandRange(2, 9)
			if err != nil {
				return nil, err
			}
			a, d1, err = pickProperReducedFraction(fracMulDivDens)
			if err != nil {
				return nil, err
			}
			b, d2 = 1, 1
			ansStr = formatReducedFraction(n*d1, a)
		default:
			var err error
			a, d1, err = pickProperReducedFraction(fracMulDivDens)
			if err != nil {
				return nil, err
			}
			n, err = cryptoRandRange(2, 6)
			if err != nil {
				return nil, err
			}
			b, d2 = 1, 1
			ansStr = formatReducedFraction(a, d1*n)
		}
		vars["a"] = strconv.Itoa(a)
		vars["d1"] = strconv.Itoa(d1)
		vars["b"] = strconv.Itoa(b)
		vars["d2"] = strconv.Itoa(d2)
		vars["n"] = strconv.Itoa(n)
		vars["ans"] = ansStr

	case "cuboid_surface_area":
		minLen, maxLen := p["minLen"], p["maxLen"]
		if minLen <= 0 {
			minLen = 2
		}
		if maxLen < minLen {
			maxLen = 10
		}
		openTop := p["openTop"] == 1
		var l, w, h int
		for tries := 0; tries < 6; tries++ {
			var err error
			l, err = cryptoRandRange(minLen, maxLen)
			if err != nil {
				return nil, err
			}
			w, err = cryptoRandRange(minLen, maxLen)
			if err != nil {
				return nil, err
			}
			h, err = cryptoRandRange(minLen, maxLen)
			if err != nil {
				return nil, err
			}
			if maxLen == minLen || !(l == w && w == h) {
				break
			}
		}
		if l < w {
			l, w = w, l
		}
		lw := l * w
		lh := l * h
		wh := w * h
		ans := 2 * (lw + lh + wh)
		if openTop {
			ans = lw + 2*lh + 2*wh
		}
		ansStr = strconv.Itoa(ans)
		vars["l"] = strconv.Itoa(l)
		vars["w"] = strconv.Itoa(w)
		vars["h"] = strconv.Itoa(h)
		vars["lw"] = strconv.Itoa(lw)
		vars["lh"] = strconv.Itoa(lh)
		vars["wh"] = strconv.Itoa(wh)
		vars["ans"] = ansStr
		if fig != nil && fig.Kind == "cuboid" {
			fig.Length = float64(l)
			fig.Width = float64(w)
			fig.Height = float64(h)
			fig.OpenTop = boolPtr(openTop)
			if strings.TrimSpace(fig.Unit) == "" {
				fig.Unit = linUnit
			}
		} else {
			fig = &catalog.QuizFigure{
				Kind:    "cuboid",
				Length:  float64(l),
				Width:   float64(w),
				Height:  float64(h),
				OpenTop: boolPtr(openTop),
				Unit:    linUnit,
			}
		}

	case "cuboid_volume":
		minLen, maxLen := p["minLen"], p["maxLen"]
		if minLen <= 0 {
			minLen = 2
		}
		if maxLen < minLen {
			maxLen = 10
		}
		l, err := cryptoRandRange(minLen, maxLen)
		if err != nil {
			return nil, err
		}
		w, err := cryptoRandRange(minLen, maxLen)
		if err != nil {
			return nil, err
		}
		h, err := cryptoRandRange(minLen, maxLen)
		if err != nil {
			return nil, err
		}
		if l < w {
			l, w = w, l
		}
		baseArea := l * w
		ans := baseArea * h
		ansStr = strconv.Itoa(ans)
		vars["l"] = strconv.Itoa(l)
		vars["w"] = strconv.Itoa(w)
		vars["h"] = strconv.Itoa(h)
		vars["baseArea"] = strconv.Itoa(baseArea)
		vars["ans"] = ansStr
		if fig != nil && fig.Kind == "cuboid" {
			fig.Length = float64(l)
			fig.Width = float64(w)
			fig.Height = float64(h)
			if fig.OpenTop == nil {
				fig.OpenTop = boolPtr(false)
			}
			if strings.TrimSpace(fig.Unit) == "" {
				fig.Unit = linUnit
			}
		} else {
			fig = &catalog.QuizFigure{
				Kind:    "cuboid",
				Length:  float64(l),
				Width:   float64(w),
				Height:  float64(h),
				OpenTop: boolPtr(false),
				Unit:    linUnit,
			}
		}

	case "ax_plus_bx_eq":
		aMin, aMax := p["aMin"], p["aMax"]
		bMin, bMax := p["bMin"], p["bMax"]
		xMin, xMax := p["xMin"], p["xMax"]
		isSub := p["sub"] == 1
		var a, b int
		if isSub {
			found := false
			for tries := 0; tries < 40; tries++ {
				var err error
				a, err = cryptoRandRange(aMin, aMax)
				if err != nil {
					return nil, err
				}
				b, err = cryptoRandRange(bMin, bMax)
				if err != nil {
					return nil, err
				}
				if a > b {
					found = true
					break
				}
			}
			if !found {
				a = aMax
				b = bMin
				if a <= b {
					a = b + 1
				}
			}
		} else {
			var err error
			a, err = cryptoRandRange(aMin, aMax)
			if err != nil {
				return nil, err
			}
			b, err = cryptoRandRange(bMin, bMax)
			if err != nil {
				return nil, err
			}
		}
		x, err := cryptoRandRange(xMin, xMax)
		if err != nil {
			return nil, err
		}
		op := "+"
		coef := a + b
		if isSub {
			op = "−"
			coef = a - b
		}
		rhs := coef * x
		ansStr = strconv.Itoa(x)
		vars["a"] = strconv.Itoa(a)
		vars["b"] = strconv.Itoa(b)
		vars["op"] = op
		vars["coef"] = strconv.Itoa(coef)
		vars["rhs"] = strconv.Itoa(rhs)
		vars["ans"] = ansStr

	case "lcm_three":
		triples := [][3]int{
			{2, 3, 4},
			{2, 3, 5},
			{3, 4, 6},
			{2, 4, 6},
			{3, 4, 5},
			{4, 6, 8},
			{3, 5, 6},
			{2, 5, 6},
			{4, 6, 9},
		}
		g, err := cryptoRandRange(p["gMin"], p["gMax"])
		if err != nil {
			return nil, err
		}
		tIdx, err := cryptoRandIntN(len(triples))
		if err != nil {
			return nil, err
		}
		tr := triples[tIdx]
		a, b, c := tr[0]*g, tr[1]*g, tr[2]*g
		gcdInt := func(x, y int) int {
			for y != 0 {
				x, y = y, x%y
			}
			return x
		}
		lcmInt := func(x, y int) int {
			return x / gcdInt(x, y) * y
		}
		ans := lcmInt(lcmInt(a, b), c)
		ansStr = strconv.Itoa(ans)
		vars["a"] = strconv.Itoa(a)
		vars["b"] = strconv.Itoa(b)
		vars["c"] = strconv.Itoa(c)
		vars["ans"] = ansStr

	case "lcm_cycle_word":
		g, err := cryptoRandRange(p["gMin"], p["gMax"])
		if err != nil {
			return nil, err
		}
		pairIdx, err := cryptoRandIntN(len(coprimePairs))
		if err != nil {
			return nil, err
		}
		pair := coprimePairs[pairIdx]
		a := g * pair[0]
		b := g * pair[1]
		ans := g * pair[0] * pair[1]
		ansStr = strconv.Itoa(ans)
		vars["a"] = strconv.Itoa(a)
		vars["b"] = strconv.Itoa(b)
		vars["g"] = strconv.Itoa(g)
		vars["ans"] = ansStr

	case "lcm_tile_square":
		g, err := cryptoRandRange(p["gMin"], p["gMax"])
		if err != nil {
			return nil, err
		}
		pairIdx, err := cryptoRandIntN(len(coprimePairs))
		if err != nil {
			return nil, err
		}
		pair := coprimePairs[pairIdx]
		a := g * pair[0]
		b := g * pair[1]
		if a < b {
			a, b = b, a
		}
		side := g * pair[0] * pair[1]
		cols := side / a
		rows := side / b
		ans := cols * rows
		ansStr = strconv.Itoa(ans)
		vars["a"] = strconv.Itoa(a)
		vars["b"] = strconv.Itoa(b)
		vars["side"] = strconv.Itoa(side)
		vars["cols"] = strconv.Itoa(cols)
		vars["rows"] = strconv.Itoa(rows)
		vars["ans"] = ansStr

	case "curtain_twin_squares":
		w1Half, err := cryptoRandRange(p["w1HalfMin"], p["w1HalfMax"])
		if err != nil {
			return nil, err
		}
		w1 := w1Half * 2
		w2Max := p["w2Max"]
		if w2Max >= w1-1 {
			w2Max = w1 - 2
		}
		w2Min := p["w2Min"]
		if w2Min > w2Max {
			w2Min = w2Max
		}
		w2, err := cryptoRandRange(w2Min, w2Max)
		if err != nil {
			return nil, err
		}
		ans := (w1 * w1) / 2
		ansStr = strconv.Itoa(ans)
		vars["w1"] = strconv.Itoa(w1)
		vars["w2"] = strconv.Itoa(w2)
		vars["ans"] = ansStr
		fig = &catalog.QuizFigure{
			Kind:    "curtain_pull",
			Variant: "twin_squares_big",
			W1:      float64(w1),
			W2:      float64(w2),
			Unit:    linUnit,
		}

	case "curtain_twin_squares_small":
		w1Min := p["w1HalfMin"] * 2
		w1Max := p["w1HalfMax"] * 2
		if w1Min < 4 {
			w1Min = 8
		}
		if w1Max < w1Min {
			w1Max = w1Min + 6
		}
		w2Min, w2Max := p["w2Min"], p["w2Max"]
		if w2Min < 2 {
			w2Min = 4
		}
		if w2Max < w2Min {
			w2Max = w2Min + 6
		}
		var w1, w2 int
		foundPair := false
		for tries := 0; tries < 32; tries++ {
			candW1, err := cryptoRandRange(w1Min, w1Max)
			if err != nil {
				return nil, err
			}
			hiW2 := w2Max
			if hiW2 >= candW1 {
				hiW2 = candW1 - 1
			}
			if hiW2 < w2Min {
				continue
			}
			candW2, err := cryptoRandRange(w2Min, hiW2)
			if err != nil {
				return nil, err
			}
			if candW2%2 != 0 {
				if candW2+1 <= hiW2 {
					candW2++
				} else if candW2-1 >= w2Min {
					candW2--
				} else {
					continue
				}
			}
			if candW1 > candW2 && candW2%2 == 0 {
				w1, w2 = candW1, candW2
				foundPair = true
				break
			}
		}
		if !foundPair {
			w2 = w2Min
			if w2%2 != 0 {
				w2++
			}
			w1 = w1Min
			if w1 <= w2 {
				w1 = w2 + 2
			}
		}
		ans := (w2 * w2) / 2
		ansStr = strconv.Itoa(ans)
		vars["w1"] = strconv.Itoa(w1)
		vars["w2"] = strconv.Itoa(w2)
		vars["ans"] = ansStr
		fig = &catalog.QuizFigure{
			Kind:    "curtain_pull",
			Variant: "twin_squares_small",
			W1:      float64(w1),
			W2:      float64(w2),
			Unit:    linUnit,
		}

	case "curtain_parallel_slide":
		b, err := cryptoRandRange(p["baseMin"], p["baseMax"])
		if err != nil {
			return nil, err
		}
		h, err := cryptoRandRange(p["heightMin"], p["heightMax"])
		if err != nil {
			return nil, err
		}
		if (b*h)%2 != 0 {
			if h+1 <= p["heightMax"] {
				h++
			} else if h-1 >= p["heightMin"] {
				h--
			} else if b+1 <= p["baseMax"] {
				b++
			} else if b-1 >= p["baseMin"] {
				b--
			}
		}
		ans := (b * h) / 2
		ansStr = strconv.Itoa(ans)
		vars["base"] = strconv.Itoa(b)
		vars["height"] = strconv.Itoa(h)
		vars["ans"] = ansStr
		fig = &catalog.QuizFigure{
			Kind:    "curtain_pull",
			Variant: "parallel_slide",
			Base:    float64(b),
			Height:  float64(h),
			Unit:    linUnit,
		}

	case "curtain_trapezoid_dual":
		tVal, err := cryptoRandRange(p["topMin"], p["topMax"])
		if err != nil {
			return nil, err
		}
		bLo := p["bottomMin"]
		if bLo <= tVal+2 {
			bLo = tVal + 3
		}
		bHi := p["bottomMax"]
		if bLo > bHi {
			bLo = p["bottomMin"]
			if tVal >= bHi-1 {
				tVal = bHi - 2
			}
		}
		bVal, err := cryptoRandRange(bLo, bHi)
		if err != nil {
			return nil, err
		}
		hVal, err := cryptoRandRange(p["heightMin"], p["heightMax"])
		if err != nil {
			return nil, err
		}
		if (bVal*hVal)%2 != 0 {
			if hVal+1 <= p["heightMax"] {
				hVal++
			} else if hVal-1 >= p["heightMin"] {
				hVal--
			} else if bVal+1 <= bHi {
				bVal++
			} else if bVal-1 >= bLo {
				bVal--
			}
		}
		ans := (bVal * hVal) / 2
		ansStr = strconv.Itoa(ans)
		vars["top"] = strconv.Itoa(tVal)
		vars["bottom"] = strconv.Itoa(bVal)
		vars["height"] = strconv.Itoa(hVal)
		vars["ans"] = ansStr
		fig = &catalog.QuizFigure{
			Kind:    "curtain_pull",
			Variant: "trapezoid_curtain",
			Top:     float64(tVal),
			Bottom:  float64(bVal),
			Height:  float64(hVal),
			Unit:    linUnit,
		}

	case "curtain_path_shift":
		w, err := cryptoRandRange(p["wMin"], p["wMax"])
		if err != nil {
			return nil, err
		}
		h, err := cryptoRandRange(p["hMin"], p["hMax"])
		if err != nil {
			return nil, err
		}
		pw, err := cryptoRandRange(2, 3)
		if err != nil {
			return nil, err
		}
		cross := p["cross"] == 1
		ph := 0
		if cross {
			ph = pw
		}
		effW := w - pw
		effH := h - ph
		ans := effW * effH
		ansStr = strconv.Itoa(ans)
		vars["w"] = strconv.Itoa(w)
		vars["h"] = strconv.Itoa(h)
		vars["pw"] = strconv.Itoa(pw)
		vars["effW"] = strconv.Itoa(effW)
		vars["effH"] = strconv.Itoa(effH)
		vars["ans"] = ansStr
		fig = &catalog.QuizFigure{
			Kind:      "curtain_pull",
			Variant:   "path_shift",
			Width:     float64(w),
			Height:    float64(h),
			CutBase:   float64(pw),
			CutHeight: float64(ph),
			Unit:      linUnit,
		}

	case "half_model_area":
		w, err := cryptoRandRange(p["wMin"], p["wMax"])
		if err != nil {
			return nil, err
		}
		h, err := cryptoRandRange(p["hMin"], p["hMax"])
		if err != nil {
			return nil, err
		}
		if (w*h)%2 != 0 {
			if w+1 <= p["wMax"] {
				w++
			} else if w-1 >= p["wMin"] {
				w--
			} else if h+1 <= p["hMax"] {
				h++
			} else if h-1 >= p["hMin"] {
				h--
			}
		}
		total := w * h
		ans := total / 2
		ansStr = strconv.Itoa(ans)
		vars["w"] = strconv.Itoa(w)
		vars["h"] = strconv.Itoa(h)
		vars["total"] = strconv.Itoa(total)
		vars["ans"] = ansStr
		fig = &catalog.QuizFigure{
			Kind:    "curtain_pull",
			Variant: "half_model_rect",
			Width:   float64(w),
			Height:  float64(h),
			Unit:    linUnit,
		}

	case "equal_height_split":
		ratios := [][2]int{{1, 2}, {1, 3}, {2, 3}, {2, 5}, {3, 4}, {3, 5}}
		rIdx, err := cryptoRandIntN(len(ratios))
		if err != nil {
			return nil, err
		}
		scaleB, err := cryptoRandRange(2, 4)
		if err != nil {
			return nil, err
		}
		k, err := cryptoRandRange(p["kMin"], p["kMax"])
		if err != nil {
			return nil, err
		}
		r1, r2 := ratios[rIdx][0], ratios[rIdx][1]
		w1 := r1 * scaleB
		w2 := r2 * scaleB
		unitArea := k * 3
		a1 := r1 * unitArea
		a2 := r2 * unitArea
		total := a1 + a2
		exactH := 2.0 * float64(a2) / float64(w2)
		ansStr = strconv.Itoa(a1)
		vars["w1"] = strconv.Itoa(w1)
		vars["w2"] = strconv.Itoa(w2)
		vars["a2"] = strconv.Itoa(a2)
		vars["total"] = strconv.Itoa(total)
		vars["ans"] = ansStr
		fig = &catalog.QuizFigure{
			Kind:    "curtain_pull",
			Variant: "equal_height_ratio",
			W1:      float64(w1),
			W2:      float64(w2),
			Height:  exactH,
			Unit:    linUnit,
		}

	case "trapezoid_find_base":
		tVal, err := cryptoRandRange(p["topMin"], p["topMax"])
		if err != nil {
			return nil, err
		}
		bLo := p["bottomMin"]
		if bLo <= tVal+2 {
			bLo = tVal + 3
		}
		bHi := p["bottomMax"]
		if bLo > bHi {
			bLo = p["bottomMin"]
			if tVal >= bHi-1 {
				tVal = bHi - 2
			}
		}
		bVal, err := cryptoRandRange(bLo, bHi)
		if err != nil {
			return nil, err
		}
		hVal, err := cryptoRandRange(p["heightMin"], p["heightMax"])
		if err != nil {
			return nil, err
		}
		if ((tVal+bVal)*hVal)%2 != 0 {
			if hVal+1 <= p["heightMax"] {
				hVal++
			} else if hVal-1 >= p["heightMin"] {
				hVal--
			} else if bVal+1 <= bHi {
				bVal++
			} else if bVal-1 >= bLo {
				bVal--
			}
		}
		area := (tVal + bVal) * hVal / 2
		ansStr = strconv.Itoa(bVal)
		vars["top"] = strconv.Itoa(tVal)
		vars["bottom"] = strconv.Itoa(bVal)
		vars["height"] = strconv.Itoa(hVal)
		vars["area"] = strconv.Itoa(area)
		vars["ans"] = ansStr

	case "triangle_find_height":
		bVal, err := cryptoRandRange(p["baseMin"], p["baseMax"])
		if err != nil {
			return nil, err
		}
		hVal, err := cryptoRandRange(p["heightMin"], p["heightMax"])
		if err != nil {
			return nil, err
		}
		if (bVal*hVal)%2 != 0 {
			if bVal+1 <= p["baseMax"] {
				bVal++
			} else if bVal-1 >= p["baseMin"] {
				bVal--
			} else if hVal+1 <= p["heightMax"] {
				hVal++
			} else if hVal-1 >= p["heightMin"] {
				hVal--
			}
		}
		area := (bVal * hVal) / 2
		ansStr = strconv.Itoa(hVal)
		vars["base"] = strconv.Itoa(bVal)
		vars["height"] = strconv.Itoa(hVal)
		vars["area"] = strconv.Itoa(area)
		vars["ans"] = ansStr

	case "decimal_div_remainder":
		// 小数除法余数陷阱：如 1.7 ÷ 0.3 = 5 …… 0.2（绝不是余 2！）
		divT, err := cryptoRandRange(3, 8) // 0.3 ~ 0.8
		if err != nil {
			return nil, err
		}
		quot, err := cryptoRandRange(4, 12)
		if err != nil {
			return nil, err
		}
		remT, err := cryptoRandRange(1, divT-1)
		if err != nil {
			return nil, err
		}
		dividendT := divT*quot + remT
		vars["dividend"] = formatTenths(dividendT)
		vars["divisor"] = formatTenths(divT)
		vars["quot"] = strconv.Itoa(quot)
		vars["rem"] = formatTenths(remT)
		blanks = []catalog.QuizBlankDef{
			{Label: "整数商", Kind: "number", Answer: strconv.Itoa(quot), Placeholder: "填整数商"},
			{Label: "余数", Kind: "number", Answer: formatTenths(remT), Placeholder: "注意小数点！"},
		}
		ansStr = strconv.Itoa(quot) + " | " + formatTenths(remT)

	case "decimal_shift_diff":
		// 小数点向右移动一位后比原数大 diff = 9 * orig
		origT, err := cryptoRandRange(12, 85) // 1.2 ~ 8.5
		if err != nil {
			return nil, err
		}
		if origT%10 == 0 {
			origT += 3
		}
		diffT := origT * 9
		ansStr = formatTenths(origT)
		vars["diff"] = formatTenths(diffT)
		vars["ans"] = ansStr

	case "decimal_taxi_fare":
		baseFare, err := cryptoRandRange(8, 12)
		if err != nil {
			return nil, err
		}
		baseKm := 3
		unitTenths, err := cryptoRandRange(18, 28) // 1.8 ~ 2.8 元/km
		if err != nil {
			return nil, err
		}
		if unitTenths%2 != 0 {
			unitTenths++
		}
		extraKm, err := cryptoRandRange(3, 8)
		if err != nil {
			return nil, err
		}
		fracT, err := cryptoRandRange(2, 8)
		if err != nil {
			return nil, err
		}
		ceilKm := baseKm + extraKm
		actualKmT := (ceilKm-1)*10 + fracT
		totalTenths := baseFare*10 + extraKm*unitTenths
		ansStr = formatTenths(totalTenths)
		vars["baseFare"] = strconv.Itoa(baseFare)
		vars["baseKm"] = strconv.Itoa(baseKm)
		vars["unitPrice"] = formatTenths(unitTenths)
		vars["actualKm"] = formatTenths(actualKmT)
		vars["ceilKm"] = strconv.Itoa(ceilKm)
		vars["extraKm"] = strconv.Itoa(extraKm)
		vars["ans"] = ansStr

	case "decimal_cycle_digit":
		cycles := []string{"142857", "369", "2857", "13579", "4286", "158"}
		cIdx, err := cryptoRandIntN(len(cycles))
		if err != nil {
			return nil, err
		}
		cyc := cycles[cIdx]
		nPos, err := cryptoRandRange(38, 125)
		if err != nil {
			return nil, err
		}
		rem := nPos % len(cyc)
		idx := rem - 1
		if rem == 0 {
			idx = len(cyc) - 1
		}
		ansStr = string(cyc[idx])
		vars["cycle"] = cyc
		vars["len"] = strconv.Itoa(len(cyc))
		vars["n"] = strconv.Itoa(nPos)
		vars["q"] = strconv.Itoa(nPos / len(cyc))
		vars["r"] = strconv.Itoa(rem)
		vars["ans"] = ansStr

	case "gcd_cut_squares":
		g, err := cryptoRandRange(3, 9)
		if err != nil {
			return nil, err
		}
		pairIdx, err := cryptoRandIntN(len(coprimePairs))
		if err != nil {
			return nil, err
		}
		pair := coprimePairs[pairIdx]
		a := g * pair[0]
		b := g * pair[1]
		if a < b {
			a, b = b, a
		}
		count := (a / g) * (b / g)
		ansStr = strconv.Itoa(count)
		vars["a"] = strconv.Itoa(a)
		vars["b"] = strconv.Itoa(b)
		vars["g"] = strconv.Itoa(g)
		vars["cols"] = strconv.Itoa(a / g)
		vars["rows"] = strconv.Itoa(b / g)
		vars["ans"] = ansStr

	case "gcd_pack_groups":
		g, err := cryptoRandRange(4, 12)
		if err != nil {
			return nil, err
		}
		pairIdx, err := cryptoRandIntN(len(coprimePairs))
		if err != nil {
			return nil, err
		}
		pair := coprimePairs[pairIdx]
		a := g * pair[0]
		b := g * pair[1]
		ansStr = strconv.Itoa(g)
		vars["a"] = strconv.Itoa(a)
		vars["b"] = strconv.Itoa(b)
		vars["ea"] = strconv.Itoa(a / g)
		vars["eb"] = strconv.Itoa(b / g)
		vars["ans"] = ansStr

	case "lcm_rem_plus":
		g, err := cryptoRandRange(2, 4)
		if err != nil {
			return nil, err
		}
		pairIdx, err := cryptoRandIntN(len(coprimePairs))
		if err != nil {
			return nil, err
		}
		pair := coprimePairs[pairIdx]
		a := g * pair[0]
		b := g * pair[1]
		minAB := a
		if b < minAB {
			minAB = b
		}
		rMax := minAB - 1
		if rMax > 3 {
			rMax = 3
		}
		rem, err := cryptoRandRange(1, rMax)
		if err != nil {
			return nil, err
		}
		lcmVal := g * pair[0] * pair[1]
		ans := lcmVal + rem
		ansStr = strconv.Itoa(ans)
		vars["a"] = strconv.Itoa(a)
		vars["b"] = strconv.Itoa(b)
		vars["r"] = strconv.Itoa(rem)
		vars["lcm"] = strconv.Itoa(lcmVal)
		vars["ans"] = ansStr

	case "lcm_rem_minus":
		triples := [][3]int{{3, 4, 5}, {4, 5, 6}, {3, 5, 6}, {4, 6, 8}, {3, 4, 6}}
		tIdx, err := cryptoRandIntN(len(triples))
		if err != nil {
			return nil, err
		}
		tr := triples[tIdx]
		gcdInt := func(x, y int) int {
			for y != 0 {
				x, y = y, x%y
			}
			return x
		}
		lcmInt := func(x, y int) int {
			return x / gcdInt(x, y) * y
		}
		lcmVal := lcmInt(lcmInt(tr[0], tr[1]), tr[2])
		miss, err := cryptoRandRange(1, 2)
		if err != nil {
			return nil, err
		}
		ans := lcmVal - miss
		ansStr = strconv.Itoa(ans)
		vars["a"] = strconv.Itoa(tr[0])
		vars["b"] = strconv.Itoa(tr[1])
		vars["c"] = strconv.Itoa(tr[2])
		vars["miss"] = strconv.Itoa(miss)
		vars["lcm"] = strconv.Itoa(lcmVal)
		vars["ans"] = ansStr

	case "lcm_range_filter":
		pairs := [][2]int{{4, 6}, {6, 8}, {6, 9}, {4, 10}, {6, 10}, {8, 12}}
		pIdx, err := cryptoRandIntN(len(pairs))
		if err != nil {
			return nil, err
		}
		a, b := pairs[pIdx][0], pairs[pIdx][1]
		gcdInt := func(x, y int) int {
			for y != 0 {
				x, y = y, x%y
			}
			return x
		}
		lcmVal := a / gcdInt(a, b) * b
		mult, err := cryptoRandRange(2, 4)
		if err != nil {
			return nil, err
		}
		ans := lcmVal * mult
		lo := ans - lcmVal/2
		hi := ans + lcmVal/2
		if lo < 10 {
			lo = 10
		}
		ansStr = strconv.Itoa(ans)
		vars["a"] = strconv.Itoa(a)
		vars["b"] = strconv.Itoa(b)
		vars["lcm"] = strconv.Itoa(lcmVal)
		vars["lo"] = strconv.Itoa(lo)
		vars["hi"] = strconv.Itoa(hi)
		vars["ans"] = ansStr

	case "gcd_lcm_find_other":
		g, err := cryptoRandRange(3, 9)
		if err != nil {
			return nil, err
		}
		pairIdx, err := cryptoRandIntN(len(coprimePairs))
		if err != nil {
			return nil, err
		}
		pair := coprimePairs[pairIdx]
		a := g * pair[0]
		b := g * pair[1]
		lcmVal := g * pair[0] * pair[1]
		ansStr = strconv.Itoa(b)
		vars["g"] = strconv.Itoa(g)
		vars["lcm"] = strconv.Itoa(lcmVal)
		vars["a"] = strconv.Itoa(a)
		vars["ans"] = ansStr

	case "lcm_tree_overlap":
		pairs := [][2]int{{4, 6}, {6, 8}, {4, 10}, {6, 9}, {5, 6}}
		pIdx, err := cryptoRandIntN(len(pairs))
		if err != nil {
			return nil, err
		}
		a, b := pairs[pIdx][0], pairs[pIdx][1]
		gcdInt := func(x, y int) int {
			for y != 0 {
				x, y = y, x%y
			}
			return x
		}
		lcmVal := a / gcdInt(a, b) * b
		segs, err := cryptoRandRange(5, 12)
		if err != nil {
			return nil, err
		}
		totalLen := lcmVal * segs
		ans := segs + 1
		ansStr = strconv.Itoa(ans)
		vars["a"] = strconv.Itoa(a)
		vars["b"] = strconv.Itoa(b)
		vars["lcm"] = strconv.Itoa(lcmVal)
		vars["len"] = strconv.Itoa(totalLen)
		vars["segs"] = strconv.Itoa(segs)
		vars["ans"] = ansStr

	case "fraction_prop_add":
		fracs := [][2]int{{2, 5}, {3, 7}, {3, 8}, {4, 9}, {5, 8}, {5, 12}, {2, 9}}
		fIdx, err := cryptoRandIntN(len(fracs))
		if err != nil {
			return nil, err
		}
		num, den := fracs[fIdx][0], fracs[fIdx][1]
		k, err := cryptoRandRange(2, 5) // 分子加 num*(k-1) → 扩大 k 倍
		if err != nil {
			return nil, err
		}
		addNum := num * (k - 1)
		addDen := den * (k - 1)
		ansStr = strconv.Itoa(addDen)
		vars["num"] = strconv.Itoa(num)
		vars["den"] = strconv.Itoa(den)
		vars["addNum"] = strconv.Itoa(addNum)
		vars["k"] = strconv.Itoa(k)
		vars["newDen"] = strconv.Itoa(den * k)
		vars["ans"] = ansStr

	case "fraction_unit_gap":
		den, err := cryptoRandRange(5, 12)
		if err != nil {
			return nil, err
		}
		num, err := cryptoRandRange(2, den-1)
		if err != nil {
			return nil, err
		}
		// 最小质数 = 2
		ans := 2*den - num
		ansStr = strconv.Itoa(ans)
		vars["num"] = strconv.Itoa(num)
		vars["den"] = strconv.Itoa(den)
		vars["twoNum"] = strconv.Itoa(2 * den)
		vars["ans"] = ansStr

	case "chicken_rabbit_basic":
		chicks, err := cryptoRandRange(5, 18)
		if err != nil {
			return nil, err
		}
		rabbits, err := cryptoRandRange(4, 15)
		if err != nil {
			return nil, err
		}
		heads := chicks + rabbits
		legs := chicks*2 + rabbits*4
		vars["heads"] = strconv.Itoa(heads)
		vars["legs"] = strconv.Itoa(legs)
		vars["chicks"] = strconv.Itoa(chicks)
		vars["rabbits"] = strconv.Itoa(rabbits)
		blanks = []catalog.QuizBlankDef{
			{Label: "鸡", Kind: "number", Answer: strconv.Itoa(chicks), Unit: "只", Placeholder: "填只数"},
			{Label: "兔", Kind: "number", Answer: strconv.Itoa(rabbits), Unit: "只", Placeholder: "填只数"},
		}
		ansStr = strconv.Itoa(chicks) + " | " + strconv.Itoa(rabbits)

	case "chicken_rabbit_penalty":
		totalQ, err := cryptoRandRange(15, 25)
		if err != nil {
			return nil, err
		}
		wrongQ, err := cryptoRandRange(2, 6)
		if err != nil {
			return nil, err
		}
		rightQ := totalQ - wrongQ
		gain := 5
		pen := 2
		score := rightQ*gain - wrongQ*pen
		ansStr = strconv.Itoa(rightQ)
		vars["totalQ"] = strconv.Itoa(totalQ)
		vars["gain"] = strconv.Itoa(gain)
		vars["pen"] = strconv.Itoa(pen)
		vars["score"] = strconv.Itoa(score)
		vars["fullScore"] = strconv.Itoa(totalQ * gain)
		vars["diffScore"] = strconv.Itoa(totalQ*gain - score)
		vars["wrongQ"] = strconv.Itoa(wrongQ)
		vars["ans"] = ansStr

	case "dot_pattern_seq":
		// 三角形点阵：第 n 个图有 1+2+...+n = n(n+1)/2 个点
		nVal, err := cryptoRandRange(8, 15)
		if err != nil {
			return nil, err
		}
		ans := nVal * (nVal + 1) / 2
		ansStr = strconv.Itoa(ans)
		vars["n"] = strconv.Itoa(nVal)
		vars["ans"] = ansStr

	case "factors_div_235":
		// 四位数 a□b0 同时是 2、3、5 的倍数，求 □ 最大值
		a, err := cryptoRandRange(1, 8)
		if err != nil {
			return nil, err
		}
		b, err := cryptoRandRange(1, 8)
		if err != nil {
			return nil, err
		}
		sum := a + b
		best := 0
		for d := 9; d >= 0; d-- {
			if (sum+d)%3 == 0 {
				best = d
				break
			}
		}
		ansStr = strconv.Itoa(best)
		vars["a"] = strconv.Itoa(a)
		vars["b"] = strconv.Itoa(b)
		vars["sum"] = strconv.Itoa(sum)
		vars["ans"] = ansStr

	case "consecutive_odd_sum":
		midHalf, err := cryptoRandRange(7, 24)
		if err != nil {
			return nil, err
		}
		mid := midHalf*2 + 1
		sum := mid * 3
		maxVal := mid + 2
		ansStr = strconv.Itoa(maxVal)
		vars["sum"] = strconv.Itoa(sum)
		vars["mid"] = strconv.Itoa(mid)
		vars["min"] = strconv.Itoa(mid - 2)
		vars["ans"] = ansStr

	case "frac_clever_cancel":
		// 五下第一单元：分数加减凑整巧算
		// mode=0: a/d + c/e + (d-a)/d = 1 + c/e = (e+c)/e
		// mode=1: k - a/d - (d-a)/d = k - 1
		dens := []int{5, 7, 8, 9, 10, 11, 12}
		di, err := cryptoRandIntN(len(dens))
		if err != nil {
			return nil, err
		}
		d := dens[di]
		var coprimes []int
		for x := 1; x < d; x++ {
			if gcdInt(x, d) == 1 {
				coprimes = append(coprimes, x)
			}
		}
		ai, err := cryptoRandIntN(len(coprimes))
		if err != nil {
			return nil, err
		}
		a := coprimes[ai]
		b := d - a
		if p["mode"] == 1 {
			k, err := cryptoRandRange(2, 6)
			if err != nil {
				return nil, err
			}
			ans := k - 1
			ansStr = strconv.Itoa(ans)
			vars["k"] = strconv.Itoa(k)
			vars["a"] = strconv.Itoa(a)
			vars["b"] = strconv.Itoa(b)
			vars["d"] = strconv.Itoa(d)
			vars["ans"] = ansStr
		} else {
			otherFracs := [][2]int{{1, 3}, {2, 3}, {1, 4}, {3, 4}, {1, 5}, {2, 5}, {1, 6}, {5, 6}, {3, 8}}
			var pool [][2]int
			for _, f := range otherFracs {
				if f[1] != d {
					pool = append(pool, f)
				}
			}
			fi, err := cryptoRandIntN(len(pool))
			if err != nil {
				return nil, err
			}
			c, e := pool[fi][0], pool[fi][1]
			ansStr = formatReducedFraction(e+c, e)
			vars["a"] = strconv.Itoa(a)
			vars["b"] = strconv.Itoa(b)
			vars["d"] = strconv.Itoa(d)
			vars["c"] = strconv.Itoa(c)
			vars["e"] = strconv.Itoa(e)
			vars["ans"] = ansStr
		}

	case "cuboid_cut_surface":
		// 五下第二单元：长方体垂直于长边切 cuts 刀分成 segs 段，表面积增加 2*cuts*w*h
		l, err := cryptoRandRange(12, 30)
		if err != nil {
			return nil, err
		}
		w, err := cryptoRandRange(4, 9)
		if err != nil {
			return nil, err
		}
		h, err := cryptoRandRange(2, w)
		if err != nil {
			return nil, err
		}
		cuts, err := cryptoRandRange(1, 4)
		if err != nil {
			return nil, err
		}
		segs := cuts + 1
		faces := cuts * 2
		crossArea := w * h
		ans := faces * crossArea
		ansStr = strconv.Itoa(ans)
		vars["l"] = strconv.Itoa(l)
		vars["w"] = strconv.Itoa(w)
		vars["h"] = strconv.Itoa(h)
		vars["cuts"] = strconv.Itoa(cuts)
		vars["segs"] = strconv.Itoa(segs)
		vars["faces"] = strconv.Itoa(faces)
		vars["crossArea"] = strconv.Itoa(crossArea)
		vars["ans"] = ansStr
		fig = &catalog.QuizFigure{
			Kind:    "cuboid",
			Length:  float64(l),
			Width:   float64(w),
			Height:  float64(h),
			OpenTop: boolPtr(false),
			Unit:    linUnit,
		}

	case "cuboid_exposed_corner":
		// 五下第二单元：露在外面的面
		// mode=0: n 个棱长 a 的小正方体沿一面墙在地上排成一排 -> 露在外面 2n+2 个面
		// mode=1: n 个棱长 a 的小正方体在墙角贴两面墙竖直叠成一摞 -> 露在外面 2n+1 个面
		n, err := cryptoRandRange(3, 8)
		if err != nil {
			return nil, err
		}
		a, err := cryptoRandRange(2, 5)
		if err != nil {
			return nil, err
		}
		faces := 2*n + 2
		if p["mode"] == 1 {
			faces = 2*n + 1
		}
		faceArea := a * a
		ans := faces * faceArea
		ansStr = strconv.Itoa(ans)
		vars["n"] = strconv.Itoa(n)
		vars["a"] = strconv.Itoa(a)
		vars["faces"] = strconv.Itoa(faces)
		vars["faceArea"] = strconv.Itoa(faceArea)
		vars["ans"] = ansStr

	case "cuboid_wrap_min":
		// 五下第二单元/数学好玩：包装的学问（k 盒长方体礼盒重合最大面最省包装纸）
		boxes := p["boxes"]
		if boxes != 2 && boxes != 3 {
			boxes = 2
		}
		h, err := cryptoRandRange(2, 4)
		if err != nil {
			return nil, err
		}
		w, err := cryptoRandRange(h+2, h+5)
		if err != nil {
			return nil, err
		}
		l, err := cryptoRandRange(w+2, w+6)
		if err != nil {
			return nil, err
		}
		newH := boxes * h
		lw := l * w
		s1 := 2 * (lw + l*h + w*h)
		hideFaces := 2 * (boxes - 1)
		ans := 2 * (lw + l*newH + w*newH)
		ansStr = strconv.Itoa(ans)
		vars["k"] = strconv.Itoa(boxes)
		vars["l"] = strconv.Itoa(l)
		vars["w"] = strconv.Itoa(w)
		vars["h"] = strconv.Itoa(h)
		vars["newH"] = strconv.Itoa(newH)
		vars["lw"] = strconv.Itoa(lw)
		vars["s1"] = strconv.Itoa(s1)
		vars["hideFaces"] = strconv.Itoa(hideFaces)
		vars["ans"] = ansStr
		fig = &catalog.QuizFigure{
			Kind:    "cuboid",
			Length:  float64(l),
			Width:   float64(w),
			Height:  float64(h),
			OpenTop: boolPtr(false),
			Unit:    linUnit,
		}

	case "frac_discount_multi":
		// 五下第三单元：分数连乘 / 折上折应用题
		if p["mode"] == 1 {
			// 折上折：原价 orig（百元整）先打 d1 折，会员再享 d2 折
			origStep, err := cryptoRandRange(2, 8)
			if err != nil {
				return nil, err
			}
			orig := origStep * 100
			discPairs := [][2]int{{8, 9}, {7, 9}, {8, 8}, {9, 8}, {7, 8}}
			pi, err := cryptoRandIntN(len(discPairs))
			if err != nil {
				return nil, err
			}
			d1, d2 := discPairs[pi][0], discPairs[pi][1]
			after1 := orig * d1 / 10
			ans := orig * d1 * d2 / 100
			ansStr = strconv.Itoa(ans)
			vars["orig"] = strconv.Itoa(orig)
			vars["d1"] = strconv.Itoa(d1)
			vars["d2"] = strconv.Itoa(d2)
			vars["after1"] = strconv.Itoa(after1)
			vars["ans"] = ansStr
		} else {
			// 两步连续分率：共 total 页，第一天看 a/b，第二天看剩下的 c/d
			firstOpts := [][2]int{{1, 3}, {1, 4}, {2, 5}, {1, 5}, {3, 8}}
			secOpts := [][2]int{{1, 2}, {1, 3}, {2, 3}, {3, 4}, {2, 5}}
			i1, err := cryptoRandIntN(len(firstOpts))
			if err != nil {
				return nil, err
			}
			i2, err := cryptoRandIntN(len(secOpts))
			if err != nil {
				return nil, err
			}
			a, b := firstOpts[i1][0], firstOpts[i1][1]
			c, d := secOpts[i2][0], secOpts[i2][1]
			m, err := cryptoRandRange(2, 6)
			if err != nil {
				return nil, err
			}
			total := m * b * d
			first := total * a / b
			rem1 := total - first
			second := rem1 * c / d
			left := rem1 - second
			ans := second
			if p["askLeft"] == 1 {
				ans = left
			}
			ansStr = strconv.Itoa(ans)
			vars["total"] = strconv.Itoa(total)
			vars["a"] = strconv.Itoa(a)
			vars["b"] = strconv.Itoa(b)
			vars["c"] = strconv.Itoa(c)
			vars["d"] = strconv.Itoa(d)
			vars["first"] = strconv.Itoa(first)
			vars["rem1"] = strconv.Itoa(rem1)
			vars["second"] = strconv.Itoa(second)
			vars["left"] = strconv.Itoa(left)
			vars["ans"] = ansStr
		}

	case "cuboid_water_rise":
		// 五下第四单元：排水法（水面上升求石块体积 / 已知体积求水面上升高度）
		l, err := cryptoRandRange(12, 25)
		if err != nil {
			return nil, err
		}
		w, err := cryptoRandRange(8, l)
		if err != nil {
			return nil, err
		}
		h1, err := cryptoRandRange(5, 10)
		if err != nil {
			return nil, err
		}
		dh, err := cryptoRandRange(2, 5)
		if err != nil {
			return nil, err
		}
		h2 := h1 + dh
		baseArea := l * w
		stoneVol := baseArea * dh
		ans := stoneVol
		if p["findHeight"] == 1 {
			ans = dh
		}
		ansStr = strconv.Itoa(ans)
		vars["l"] = strconv.Itoa(l)
		vars["w"] = strconv.Itoa(w)
		vars["h1"] = strconv.Itoa(h1)
		vars["h2"] = strconv.Itoa(h2)
		vars["dh"] = strconv.Itoa(dh)
		vars["baseArea"] = strconv.Itoa(baseArea)
		vars["stoneVol"] = strconv.Itoa(stoneVol)
		vars["ans"] = ansStr
		fig = &catalog.QuizFigure{
			Kind:    "cuboid",
			Length:  float64(l),
			Width:   float64(w),
			Height:  float64(h2 + 2),
			OpenTop: boolPtr(true),
			Unit:    "cm",
		}

	case "cuboid_water_overflow":
		// 五下第四单元：溢水法求不规则物体体积（缸未满 + 溢出水）
		l, err := cryptoRandRange(10, 20)
		if err != nil {
			return nil, err
		}
		w, err := cryptoRandRange(8, l)
		if err != nil {
			return nil, err
		}
		h, err := cryptoRandRange(10, 15)
		if err != nil {
			return nil, err
		}
		gapH, err := cryptoRandRange(1, 4)
		if err != nil {
			return nil, err
		}
		h1 := h - gapH
		emptyVol := l * w * gapH
		overStep, err := cryptoRandRange(2, 8)
		if err != nil {
			return nil, err
		}
		overflow := overStep * 50
		stoneVol := emptyVol + overflow
		ansStr = strconv.Itoa(stoneVol)
		vars["l"] = strconv.Itoa(l)
		vars["w"] = strconv.Itoa(w)
		vars["h"] = strconv.Itoa(h)
		vars["h1"] = strconv.Itoa(h1)
		vars["gapH"] = strconv.Itoa(gapH)
		vars["emptyVol"] = strconv.Itoa(emptyVol)
		vars["overflow"] = strconv.Itoa(overflow)
		vars["ans"] = ansStr

	case "cuboid_forging_melt":
		// 五下第四单元：等体积熔铸（正方体铁块熔铸成长方体钢材求长）
		cases := [][4]int{
			{6, 4, 3, 18},
			{6, 6, 3, 12},
			{6, 9, 4, 6},
			{6, 6, 4, 9},
			{8, 8, 4, 16},
			{8, 4, 4, 32},
			{10, 10, 5, 20},
			{10, 8, 5, 25},
			{10, 5, 4, 50},
			{12, 12, 6, 24},
			{12, 9, 8, 24},
			{12, 8, 6, 36},
		}
		ci, err := cryptoRandIntN(len(cases))
		if err != nil {
			return nil, err
		}
		c := cases[ci]
		a, w, h, length := c[0], c[1], c[2], c[3]
		vol := a * a * a
		cross := w * h
		ansStr = strconv.Itoa(length)
		vars["a"] = strconv.Itoa(a)
		vars["vol"] = strconv.Itoa(vol)
		vars["w"] = strconv.Itoa(w)
		vars["h"] = strconv.Itoa(h)
		vars["cross"] = strconv.Itoa(cross)
		vars["ans"] = ansStr

	case "cuboid_pack_cubes":
		// 五下第四单元：纸盒装小正方体（不能用总体积直接相除，必须长宽高各自向下取整）
		s, err := cryptoRandRange(2, 4)
		if err != nil {
			return nil, err
		}
		nx, err := cryptoRandRange(3, 6)
		if err != nil {
			return nil, err
		}
		ny, err := cryptoRandRange(2, nx)
		if err != nil {
			return nil, err
		}
		nz, err := cryptoRandRange(2, 4)
		if err != nil {
			return nil, err
		}
		rx, err := cryptoRandRange(1, s-1)
		if err != nil {
			return nil, err
		}
		ry, err := cryptoRandRange(1, s-1)
		if err != nil {
			return nil, err
		}
		rz, err := cryptoRandRange(1, s-1)
		if err != nil {
			return nil, err
		}
		l := nx*s + rx
		w := ny*s + ry
		h := nz*s + rz
		ans := nx * ny * nz
		ansStr = strconv.Itoa(ans)
		vars["l"] = strconv.Itoa(l)
		vars["w"] = strconv.Itoa(w)
		vars["h"] = strconv.Itoa(h)
		vars["s"] = strconv.Itoa(s)
		vars["nx"] = strconv.Itoa(nx)
		vars["ny"] = strconv.Itoa(ny)
		vars["nz"] = strconv.Itoa(nz)
		vars["ans"] = ansStr

	case "frac_unit1_reverse":
		// 五下第五单元：分数除法量率对应求单位“1”
		// moreMode=0: 用去/看了 a/b 还剩 remVal -> total = remVal / (1 - a/b)
		// moreMode=1: 比原数增加 a/b 后是 curVal -> total = curVal / (1 + a/b)
		fracs := [][2]int{{1, 3}, {1, 4}, {2, 5}, {3, 5}, {2, 7}, {3, 7}, {3, 8}, {5, 8}, {4, 9}}
		fi, err := cryptoRandIntN(len(fracs))
		if err != nil {
			return nil, err
		}
		a, b := fracs[fi][0], fracs[fi][1]
		k, err := cryptoRandRange(3, 12)
		if err != nil {
			return nil, err
		}
		remNum := b - a
		curNum := b + a
		total := k * b
		remVal := k * remNum
		curVal := k * curNum
		ansStr = strconv.Itoa(total)
		vars["a"] = strconv.Itoa(a)
		vars["b"] = strconv.Itoa(b)
		vars["remNum"] = strconv.Itoa(remNum)
		vars["curNum"] = strconv.Itoa(curNum)
		vars["remVal"] = strconv.Itoa(remVal)
		vars["curVal"] = strconv.Itoa(curVal)
		vars["ans"] = ansStr

	case "frac_work_collab":
		// 五下第五单元：分数工程合作问题（甲 t1 天、乙 t2 天，合作 ans 天完成）
		workCases := [][3]int{
			{6, 12, 4},
			{6, 3, 2},
			{10, 15, 6},
			{12, 24, 8},
			{15, 30, 10},
			{12, 4, 3},
			{20, 30, 12},
			{18, 9, 6},
			{20, 5, 4},
			{30, 6, 5},
		}
		wi, err := cryptoRandIntN(len(workCases))
		if err != nil {
			return nil, err
		}
		t1, t2, ans := workCases[wi][0], workCases[wi][1], workCases[wi][2]
		ansStr = strconv.Itoa(ans)
		vars["t1"] = strconv.Itoa(t1)
		vars["t2"] = strconv.Itoa(t2)
		vars["ans"] = ansStr

	case "pos_reverse_bearing":
		// 五下第六单元：确定位置方向互逆（角度从北/南轴起算，与 compass_direction SVG 严格一致）
		type dirSpec struct {
			quad   string
			dir    string
			revDir string
		}
		specs := []dirSpec{
			{quad: "NE", dir: "北偏东", revDir: "南偏西"},
			{quad: "NW", dir: "北偏西", revDir: "南偏东"},
			{quad: "SE", dir: "南偏东", revDir: "北偏西"},
			{quad: "SW", dir: "南偏西", revDir: "北偏东"},
		}
		si, err := cryptoRandIntN(len(specs))
		if err != nil {
			return nil, err
		}
		sp := specs[si]
		degs := []int{20, 25, 30, 35, 40, 50, 55, 60, 65, 70}
		di, err := cryptoRandIntN(len(degs))
		if err != nil {
			return nil, err
		}
		deg := degs[di]
		distStep, err := cryptoRandRange(2, 9)
		if err != nil {
			return nil, err
		}
		dist := distStep * 100
		vars["dir"] = sp.dir
		vars["revDir"] = sp.revDir
		vars["deg"] = strconv.Itoa(deg)
		vars["compDeg"] = strconv.Itoa(90 - deg)
		vars["dist"] = strconv.Itoa(dist)
		blanks = buildTemplateBlanks(q, []catalog.QuizBlankDef{
			{Label: sp.revDir + "角度", Kind: "number", Answer: strconv.Itoa(deg), Unit: "°", Placeholder: "填度数"},
			{Label: "距离", Kind: "number", Answer: strconv.Itoa(dist), Unit: "m", Placeholder: "填米数"},
		})
		ansStr = FormatMultiBlankDisplay(blanks)
		fig = &catalog.QuizFigure{
			Kind:          "compass_direction",
			AngleDeg:      float64(deg),
			Quadrant:      sp.quad,
			FromLabel:     "学校",
			ToLabel:       "书店",
			DistanceLabel: strconv.Itoa(dist) + " m",
		}

	case "eq_chase_travel":
		// 五下第七单元：列方程解追及问题
		speedPairs := [][2]int{
			{60, 20}, {60, 30}, {80, 20}, {80, 40}, {75, 25}, {90, 30}, {50, 25},
		}
		pi, err := cryptoRandIntN(len(speedPairs))
		if err != nil {
			return nil, err
		}
		v1, dv := speedPairs[pi][0], speedPairs[pi][1]
		v2 := v1 + dv
		leadTime, err := cryptoRandRange(2, 6)
		if err != nil {
			return nil, err
		}
		leadDist := v1 * leadTime
		ans := leadDist / dv
		ansStr = strconv.Itoa(ans)
		vars["v1"] = strconv.Itoa(v1)
		vars["v2"] = strconv.Itoa(v2)
		vars["dv"] = strconv.Itoa(dv)
		vars["leadTime"] = strconv.Itoa(leadTime)
		vars["leadDist"] = strconv.Itoa(leadDist)
		vars["ans"] = ansStr

	case "eq_surplus_deficit":
		// 五下第七单元：列方程解盈亏问题（每人分 a 多 m，每人分 b 少 n）
		people, err := cryptoRandRange(6, 18)
		if err != nil {
			return nil, err
		}
		a, err := cryptoRandRange(3, 6)
		if err != nil {
			return nil, err
		}
		diff, err := cryptoRandRange(2, 4)
		if err != nil {
			return nil, err
		}
		b := a + diff
		sumMD := diff * people
		surplus, err := cryptoRandRange(2, sumMD-2)
		if err != nil {
			return nil, err
		}
		deficit := sumMD - surplus
		total := a*people + surplus
		vars["a"] = strconv.Itoa(a)
		vars["b"] = strconv.Itoa(b)
		vars["diff"] = strconv.Itoa(diff)
		vars["m"] = strconv.Itoa(surplus)
		vars["n"] = strconv.Itoa(deficit)
		vars["people"] = strconv.Itoa(people)
		vars["total"] = strconv.Itoa(total)
		blanks = buildTemplateBlanks(q, []catalog.QuizBlankDef{
			{Label: "人数", Kind: "number", Answer: strconv.Itoa(people), Unit: "人", Placeholder: "填人数"},
			{Label: "笔记本总数", Kind: "number", Answer: strconv.Itoa(total), Unit: "本", Placeholder: "填总数"},
		})
		ansStr = FormatMultiBlankDisplay(blanks)

	case "eq_age_multiple":
		// 五下第七单元：列方程解年龄倍数问题
		cFut, err := cryptoRandRange(13, 22)
		if err != nil {
			return nil, err
		}
		k, err := cryptoRandRange(3, 4)
		if err != nil {
			return nil, err
		}
		maxY := cFut - 6
		if maxY > 9 {
			maxY = 9
		}
		y, err := cryptoRandRange(3, maxY)
		if err != nil {
			return nil, err
		}
		cNow := cFut - y
		fFut := k * cFut
		fNow := fFut - y
		ansStr = strconv.Itoa(y)
		vars["cNow"] = strconv.Itoa(cNow)
		vars["fNow"] = strconv.Itoa(fNow)
		vars["k"] = strconv.Itoa(k)
		vars["cFut"] = strconv.Itoa(cFut)
		vars["fFut"] = strconv.Itoa(fFut)
		vars["ans"] = ansStr

	case "avg_trim_score":
		// 五下第八单元：评委打分去掉一个最高分和一个最低分求平均分
		avg, err := cryptoRandRange(86, 94)
		if err != nil {
			return nil, err
		}
		d1, err := cryptoRandRange(1, 3)
		if err != nil {
			return nil, err
		}
		d2, err := cryptoRandRange(0, 2)
		if err != nil {
			return nil, err
		}
		m1 := avg - d1
		m2 := avg + d2
		m3 := avg + d1 - d2
		minMid := m1
		if m2 < minMid {
			minMid = m2
		}
		if m3 < minMid {
			minMid = m3
		}
		maxMid := m1
		if m2 > maxMid {
			maxMid = m2
		}
		if m3 > maxMid {
			maxMid = m3
		}
		loGap, err := cryptoRandRange(2, 5)
		if err != nil {
			return nil, err
		}
		hiGap, err := cryptoRandRange(2, 4)
		if err != nil {
			return nil, err
		}
		lo := minMid - loGap
		hi := maxMid + hiGap
		if hi > 100 {
			hi = 100
		}
		scores := []int{m2, hi, m1, lo, m3}
		ansStr = strconv.Itoa(avg)
		vars["s1"] = strconv.Itoa(scores[0])
		vars["s2"] = strconv.Itoa(scores[1])
		vars["s3"] = strconv.Itoa(scores[2])
		vars["s4"] = strconv.Itoa(scores[3])
		vars["s5"] = strconv.Itoa(scores[4])
		vars["lo"] = strconv.Itoa(lo)
		vars["hi"] = strconv.Itoa(hi)
		vars["sumMid"] = strconv.Itoa(3 * avg)
		vars["ans"] = ansStr

	default:
		return nil, fmt.Errorf("unsupported math template kind: %q", tpl.Kind)
	}

	return &RenderedQuestion{
		Prompt:         replacePlaceholders(tpl.PromptTemplate, vars),
		Explanation:    replacePlaceholders(tpl.ExplanationTemplate, vars),
		ExpectedAnswer: ansStr,
		Options:        []string{},
		ShuffledOrder:  []int{},
		CorrectIndex:   -1,
		Blanks:         blanks,
		Figure:         fig,
	}, nil
}
