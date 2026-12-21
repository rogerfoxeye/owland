package quiz

import (
	"fmt"
	"math"
	"math/big"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"

	"owland/server/internal/catalog"
)

// ParseNumericAnswer 解析数字填空输入（自动全角转半角、去首尾空格，支持小数、分数 "3/4"、带分数 "1 1/2"、负数带分数 "-1 1/2"、百分数 "50%" 及 unicode 负号/除号）。
func ParseNumericAnswer(raw string) (float64, bool) {
	s := normalizeNumericInput(strings.TrimSpace(raw))
	if s == "" || utf8.RuneCountInString(s) > 32 {
		return 0, false
	}
	isPct := false
	if strings.HasSuffix(s, "%") {
		isPct = true
		s = strings.TrimSpace(strings.TrimSuffix(s, "%"))
		if s == "" {
			return 0, false
		}
	}
	v, ok := parseNumericCore(s)
	if !ok {
		return 0, false
	}
	if isPct {
		return v / 100.0, true
	}
	return v, true
}

func isStrictIntDigits(s string, allowSign bool) bool {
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

func isPlainDecimalString(s string) bool {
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

func parseNumericCore(s string) (float64, bool) {
	s = strings.ReplaceAll(s, " / ", "/")
	s = strings.ReplaceAll(s, "/ ", "/")
	s = strings.ReplaceAll(s, " /", "/")

	fields := strings.Fields(s)
	// 带分数，如 "1 1/2" 或 "-2 3/4"（严格整数分子/分母，拒绝 1 1.5/2.5）
	if len(fields) == 2 && strings.Contains(fields[1], "/") {
		wholeStr := fields[0]
		fracParts := strings.Split(fields[1], "/")
		if len(fracParts) != 2 || !isStrictIntDigits(wholeStr, true) ||
			!isStrictIntDigits(fracParts[0], false) || !isStrictIntDigits(fracParts[1], false) {
			return 0, false
		}
		whole, err1 := strconv.ParseInt(wholeStr, 10, 64)
		num, err2 := strconv.ParseInt(fracParts[0], 10, 64)
		den, err3 := strconv.ParseInt(fracParts[1], 10, 64)
		if err1 != nil || err2 != nil || err3 != nil || num < 0 || den <= 0 {
			return 0, false
		}
		frac := float64(num) / float64(den)
		var val float64
		if strings.HasPrefix(wholeStr, "-") {
			val = float64(whole) - frac
		} else {
			val = float64(whole) + frac
		}
		if math.IsNaN(val) || math.IsInf(val, 0) {
			return 0, false
		}
		return val, true
	}

	if len(fields) == 1 && strings.Contains(fields[0], "/") {
		parts := strings.Split(fields[0], "/")
		if len(parts) != 2 {
			return 0, false
		}
		p0 := strings.TrimSpace(parts[0])
		p1 := strings.TrimSpace(parts[1])
		if !isPlainDecimalString(p0) || !isPlainDecimalString(p1) {
			return 0, false
		}
		num, err1 := strconv.ParseFloat(p0, 64)
		den, err2 := strconv.ParseFloat(p1, 64)
		if err1 != nil || err2 != nil || den == 0 || math.IsNaN(num) || math.IsNaN(den) || math.IsInf(num, 0) || math.IsInf(den, 0) {
			return 0, false
		}
		return num / den, true
	}

	if len(fields) != 1 || !isPlainDecimalString(fields[0]) {
		return 0, false
	}
	v, err := strconv.ParseFloat(fields[0], 64)
	if err != nil || math.IsNaN(v) || math.IsInf(v, 0) {
		return 0, false
	}
	return v, true
}

func parseStrictFractionOrMixed(raw string) (num, den *big.Int, simplified bool, ok bool) {
	s := normalizeNumericInput(strings.TrimSpace(raw))
	if s == "" || utf8.RuneCountInString(s) > 32 || strings.Contains(s, "%") || strings.Contains(s, ".") {
		return nil, nil, false, false
	}
	s = strings.ReplaceAll(s, " / ", "/")
	s = strings.ReplaceAll(s, "/ ", "/")
	s = strings.ReplaceAll(s, " /", "/")
	fields := strings.Fields(s)

	if len(fields) == 2 && strings.Contains(fields[1], "/") {
		wholeStr := fields[0]
		parts := strings.Split(fields[1], "/")
		if len(parts) != 2 || !isStrictIntDigits(wholeStr, true) ||
			!isStrictIntDigits(parts[0], false) || !isStrictIntDigits(parts[1], false) {
			return nil, nil, false, false
		}
		whole, ok1 := new(big.Int).SetString(wholeStr, 10)
		fracNum, ok2 := new(big.Int).SetString(parts[0], 10)
		fracDen, ok3 := new(big.Int).SetString(parts[1], 10)
		if !ok1 || !ok2 || !ok3 || fracDen.Sign() <= 0 || fracNum.Sign() <= 0 || fracNum.Cmp(fracDen) >= 0 {
			return nil, nil, false, false
		}
		g := new(big.Int).GCD(nil, nil, fracNum, fracDen)
		simplified = g.Cmp(big.NewInt(1)) == 0
		num = new(big.Int).Mul(whole, fracDen)
		if strings.HasPrefix(wholeStr, "-") {
			num.Sub(num, fracNum)
		} else {
			num.Add(num, fracNum)
		}
		return num, fracDen, simplified, true
	}

	if len(fields) == 1 && strings.Contains(fields[0], "/") {
		parts := strings.Split(fields[0], "/")
		if len(parts) != 2 || !isStrictIntDigits(parts[0], true) || !isStrictIntDigits(parts[1], false) {
			return nil, nil, false, false
		}
		n, ok1 := new(big.Int).SetString(parts[0], 10)
		d, ok2 := new(big.Int).SetString(parts[1], 10)
		if !ok1 || !ok2 || d.Sign() <= 0 {
			return nil, nil, false, false
		}
		absN := new(big.Int).Abs(n)
		g := new(big.Int).GCD(nil, nil, absN, d)
		simplified = g.Cmp(big.NewInt(1)) == 0
		return n, d, simplified, true
	}

	if len(fields) == 1 && isStrictIntDigits(fields[0], true) {
		n, ok1 := new(big.Int).SetString(fields[0], 10)
		if !ok1 {
			return nil, nil, false, false
		}
		return n, big.NewInt(1), true, true
	}
	return nil, nil, false, false
}

// CheckSimplifiedFraction 严格校验最简分数/最简带分数（拒绝 2/6、6/16、2 2/8 及小数 0.333/0.375/2.25）。
func CheckSimplifiedFraction(submitted, expected string) bool {
	sNum, sDen, sSimp, sOK := parseStrictFractionOrMixed(submitted)
	if !sOK || !sSimp {
		return false
	}
	eNum, eDen, _, eOK := parseStrictFractionOrMixed(expected)
	if !eOK {
		return false
	}
	lhs := new(big.Int).Mul(sNum, eDen)
	rhs := new(big.Int).Mul(eNum, sDen)
	return lhs.Cmp(rhs) == 0
}

// CheckNumericMatch 按容差判定数字填空是否等价（如 "12.50" == "12.5", "1 1/2" == "1.5", "50%" == "0.5"）。
func CheckNumericMatch(submitted, expected string, tolerance float64) bool {
	return CheckNumericMatchWithUnit(submitted, expected, "", tolerance)
}

// CheckNumericMatchWithUnit 结合 unit 判定百分数与数字填空等价性，避免 "25" 与 "25%" 在 unit="%" 时误折算为 0.25。
func CheckNumericMatchWithUnit(submitted, expected, unit string, tolerance float64) bool {
	sub := normalizeNumericInput(strings.TrimSpace(submitted))
	exp := normalizeNumericInput(strings.TrimSpace(expected))
	if sub == "" || exp == "" || utf8.RuneCountInString(sub) > 32 || utf8.RuneCountInString(exp) > 32 {
		return false
	}
	subPct := strings.HasSuffix(sub, "%")
	expPct := strings.HasSuffix(exp, "%")
	unitPct := strings.TrimSpace(normalizeFullWidth(unit)) == "%"

	var a, b float64
	var okA, okB bool
	switch {
	case subPct && expPct:
		a, okA = parseNumericCore(strings.TrimSpace(strings.TrimSuffix(sub, "%")))
		b, okB = parseNumericCore(strings.TrimSpace(strings.TrimSuffix(exp, "%")))
	case !subPct && expPct:
		a, okA = parseNumericCore(sub)
		rawExp, ok := parseNumericCore(strings.TrimSpace(strings.TrimSuffix(exp, "%")))
		if ok {
			if unitPct {
				b, okB = rawExp, true
			} else {
				b, okB = rawExp/100.0, true
			}
		}
	case subPct && !expPct:
		rawSub, ok := parseNumericCore(strings.TrimSpace(strings.TrimSuffix(sub, "%")))
		if ok {
			if unitPct {
				a, okA = rawSub, true
			} else {
				a, okA = rawSub/100.0, true
			}
		}
		b, okB = parseNumericCore(exp)
	default:
		a, okA = parseNumericCore(sub)
		b, okB = parseNumericCore(exp)
	}
	if !okA || !okB {
		return false
	}
	if tolerance <= 0 {
		tolerance = 0.001
	}
	return math.Abs(a-b) <= tolerance
}

func normalizeNumericInput(s string) string {
	var b strings.Builder
	b.Grow(len(s))
	for _, r := range normalizeFullWidth(s) {
		switch r {
		case '÷':
			b.WriteByte('/')
		case '×':
			b.WriteByte('*')
		default:
			b.WriteRune(r)
		}
	}
	return b.String()
}

func normalizeFullWidth(s string) string {
	var b strings.Builder
	b.Grow(len(s))
	for _, r := range s {
		switch {
		case r == '\u3000':
			b.WriteByte(' ')
		case r >= 0xFF01 && r <= 0xFF5E:
			b.WriteRune(r - 0xFEE0)
		case r == '。':
			b.WriteByte('.')
		case r == '−' || r == '–' || r == '—':
			b.WriteByte('-')
		case r == '∶':
			b.WriteByte(':')
		case r == '‘' || r == '’' || r == '′':
			b.WriteByte('\'')
		case r == '“' || r == '”' || r == '″':
			b.WriteByte('"')
		default:
			b.WriteRune(r)
		}
	}
	return b.String()
}

// NormalizeMathTextForMatch 将数学文本表达式规范化为教科书 Unicode 符号（仅在 inputMode=="math" 调用）。
func NormalizeMathTextForMatch(raw string, caseSensitive bool) string {
	s := normalizeFullWidth(strings.TrimSpace(raw))
	// 先做多字符比较符到教科书 Unicode 符号的归一（不影响英文撇号/连字符）
	s = strings.ReplaceAll(s, "<=", "≤")
	s = strings.ReplaceAll(s, ">=", "≥")
	s = strings.ReplaceAll(s, "!=", "≠")
	s = strings.ReplaceAll(s, "~=", "≈")
	var b strings.Builder
	b.Grow(len(s))
	for _, r := range s {
		switch r {
		case '*':
			b.WriteRune('×')
		case '-':
			b.WriteRune('−')
		case '，', ',', '；', ';', '！', '!', '？', '?', '、':
			continue
		default:
			if unicode.IsSpace(r) {
				b.WriteByte(' ')
			} else {
				b.WriteRune(r)
			}
		}
	}
	out := strings.Join(strings.Fields(b.String()), " ")
	if !caseSensitive {
		out = strings.ToLower(out)
	}
	return out
}

// NormalizeTextForMatch 对文本填空做全角转半角、智能引号归一、空白折叠与可选去标点/大小写折叠。
func NormalizeTextForMatch(raw string, caseSensitive, ignorePunctuation bool) string {
	s := normalizeFullWidth(strings.TrimSpace(raw))
	var b strings.Builder
	b.Grow(len(s))
	for _, r := range s {
		if ignorePunctuation && unicode.IsPunct(r) {
			continue
		}
		if unicode.IsSpace(r) {
			b.WriteByte(' ')
			continue
		}
		b.WriteRune(r)
	}
	out := strings.Join(strings.Fields(b.String()), " ")
	if !caseSensitive {
		out = strings.ToLower(out)
	}
	return out
}

// CheckTextMatch 判定 fill_text 或 text 类型 multi_blank 是否匹配标准答案或 accept 备选列表。
func CheckTextMatch(submitted, answer string, accept []string, caseSensitive, ignorePunctuation bool) bool {
	return CheckTextMatchWithMode(submitted, answer, accept, caseSensitive, ignorePunctuation, "text")
}

// CheckTextMatchWithMode 支持 inputMode=="math" 时保留并归一数学比较/运算符号（<= -> ≤, >= -> ≥, != -> ≠, ~= -> ≈）。
func CheckTextMatchWithMode(submitted, answer string, accept []string, caseSensitive, ignorePunctuation bool, inputMode string) bool {
	if strings.TrimSpace(submitted) == "" {
		return false
	}
	norm := func(v string) string {
		if inputMode == "math" {
			return NormalizeMathTextForMatch(v, caseSensitive)
		}
		return NormalizeTextForMatch(v, caseSensitive, ignorePunctuation)
	}
	sub := norm(submitted)
	if sub == "" {
		return false
	}
	if sub == norm(answer) {
		return true
	}
	for _, acc := range accept {
		if sub == norm(acc) {
			return true
		}
	}
	return false
}

// CheckMultiChoice 判定多选索引集合与标准正确集合是否完全一致（多选/漏选均为错）。
func CheckMultiChoice(chosenIndices, correctIndices []int) bool {
	if len(chosenIndices) == 0 || len(chosenIndices) != len(correctIndices) {
		return false
	}
	want := make(map[int]bool, len(correctIndices))
	for _, idx := range correctIndices {
		want[idx] = true
	}
	seen := make(map[int]bool, len(chosenIndices))
	for _, idx := range chosenIndices {
		if seen[idx] || !want[idx] {
			return false
		}
		seen[idx] = true
	}
	return len(seen) == len(want)
}

func normalizeOrderToken(raw string) string {
	s := normalizeFullWidth(strings.TrimSpace(raw))
	return strings.Join(strings.Fields(s), " ")
}

// CheckOrderTokens 按严格顺序比对排序片段（支持重复 token，如两个 "is"）。
func CheckOrderTokens(submitted, expected []string) bool {
	if len(expected) == 0 || len(submitted) != len(expected) {
		return false
	}
	for i := range expected {
		if normalizeOrderToken(submitted[i]) != normalizeOrderToken(expected[i]) {
			return false
		}
	}
	return true
}

// CheckPointSetMatch 无序精确比对格点集合（要求无重复、数量与坐标完全一致）。
func CheckPointSetMatch(submitted, expected [][2]int) bool {
	if len(expected) == 0 || len(submitted) != len(expected) {
		return false
	}
	want := make(map[[2]int]bool, len(expected))
	for _, p := range expected {
		want[p] = true
	}
	seen := make(map[[2]int]bool, len(submitted))
	for _, p := range submitted {
		if seen[p] || !want[p] {
			return false
		}
		seen[p] = true
	}
	return len(seen) == len(want)
}

// CheckGridPlot 判定 grid_plot 题型的所有 6 种模式。
func CheckGridPlot(submitted [][2]int, grid *catalog.GridSpec) bool {
	if grid == nil || len(submitted) == 0 {
		return false
	}
	switch grid.Mode {
	case "symmetry", "translate", "plot_points":
		return CheckPointSetMatch(submitted, grid.ExpectedPoints)
	case "triangle_area":
		area, ok := catalog.IsValidTriangle(submitted)
		return ok && math.Abs(area-grid.TargetArea) <= 1e-6
	case "parallelogram_area":
		area, ok := catalog.IsValidParallelogram(submitted)
		return ok && math.Abs(area-grid.TargetArea) <= 1e-6
	case "trapezoid_area":
		area, ok := catalog.IsValidTrapezoid(submitted)
		return ok && math.Abs(area-grid.TargetArea) <= 1e-6
	default:
		return false
	}
}

// FormatMultiBlankDisplay 将多空题标准答案格式化为清晰的中文展示字符串。
func FormatMultiBlankDisplay(blanks []catalog.QuizBlankDef) string {
	parts := make([]string, 0, len(blanks))
	for _, b := range blanks {
		val := strings.TrimSpace(b.Answer)
		if strings.TrimSpace(b.Unit) != "" {
			val += " " + strings.TrimSpace(b.Unit)
		}
		parts = append(parts, fmt.Sprintf("%s：%s", strings.TrimSpace(b.Label), val))
	}
	return strings.Join(parts, "；")
}

// FormatOrderTokensDisplay 按 orderMode 格式化排序题标准答案。
func FormatOrderTokensDisplay(tokens []string, orderMode string) string {
	switch orderMode {
	case "spell_chars":
		return strings.Join(tokens, "")
	case "sequence":
		return strings.Join(tokens, " → ")
	default:
		var b strings.Builder
		for i, tok := range tokens {
			t := strings.TrimSpace(tok)
			if i > 0 && !isTrailingPunctToken(t) {
				b.WriteByte(' ')
			}
			b.WriteString(t)
		}
		return b.String()
	}
}

func isTrailingPunctToken(tok string) bool {
	return tok == "." || tok == "," || tok == "!" || tok == "?" || tok == ";" || tok == ":" ||
		tok == "。" || tok == "，" || tok == "！" || tok == "？" || tok == "；" || tok == "："
}

func formatPointList(pts [][2]int) string {
	parts := make([]string, 0, len(pts))
	for _, p := range pts {
		parts = append(parts, fmt.Sprintf("(%d,%d)", p[0], p[1]))
	}
	return strings.Join(parts, "、")
}

// FormatGridPlotDisplay 生成 grid_plot 题型的中文答案说明字符串。
func FormatGridPlotDisplay(grid *catalog.GridSpec) string {
	if grid == nil {
		return ""
	}
	pts := grid.ExpectedPoints
	switch grid.Mode {
	case "symmetry":
		return fmt.Sprintf("补全 %d 个对称点（如 %s）", len(pts), formatPointList(pts))
	case "translate":
		return fmt.Sprintf("平移后 %d 个顶点（如 %s）", len(pts), formatPointList(pts))
	case "plot_points":
		return fmt.Sprintf("标注点位：%s", formatPointList(pts))
	case "triangle_area":
		base := fmt.Sprintf("面积为 %s 的三角形", strconv.FormatFloat(grid.TargetArea, 'f', -1, 64))
		if len(pts) > 0 {
			return fmt.Sprintf("%s（如 %s）", base, formatPointList(pts))
		}
		return base
	case "parallelogram_area":
		base := fmt.Sprintf("面积为 %s 的平行四边形", strconv.FormatFloat(grid.TargetArea, 'f', -1, 64))
		if len(pts) > 0 {
			return fmt.Sprintf("%s（如 %s）", base, formatPointList(pts))
		}
		return base
	case "trapezoid_area":
		base := fmt.Sprintf("面积为 %s 的梯形", strconv.FormatFloat(grid.TargetArea, 'f', -1, 64))
		if len(pts) > 0 {
			return fmt.Sprintf("%s（如 %s）", base, formatPointList(pts))
		}
		return base
	default:
		return formatPointList(pts)
	}
}
