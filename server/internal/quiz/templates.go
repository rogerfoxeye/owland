package quiz

import (
	"crypto/rand"
	"fmt"
	"math"
	"math/big"
	"strconv"
	"strings"

	"owland/server/internal/catalog"
)

// RenderedQuestion 表示动态实例化（或洗牌）后的单次题目数据。
type RenderedQuestion struct {
	Prompt         string
	Explanation    string
	ExpectedAnswer string
	Options        []string
	ShuffledOrder  []int
	CorrectIndex   int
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

// RenderQuestion 对单道题执行参数化动态生题（math 模板）或 Fisher-Yates 安全洗牌（choice 题）。
func RenderQuestion(q catalog.QuizQuestion) (*RenderedQuestion, error) {
	if q.Type == "choice" {
		n := len(q.Options)
		order := make([]int, n)
		for i := 0; i < n; i++ {
			order[i] = i
		}
		// Fisher-Yates 洗牌（crypto/rand）
		for i := n - 1; i > 0; i-- {
			j, err := cryptoRandIntN(i + 1)
			if err != nil {
				return nil, fmt.Errorf("shuffle options: %w", err)
			}
			order[i], order[j] = order[j], order[i]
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
			return nil, fmt.Errorf("choice question %q answer not found in options", q.ID)
		}
		return &RenderedQuestion{
			Prompt:         q.Prompt,
			Explanation:    q.Explanation,
			ExpectedAnswer: q.Answer,
			Options:        shuffled,
			ShuffledOrder:  order,
			CorrectIndex:   correctIdx,
		}, nil
	}

	// fill_number：无动态模板时使用题库默认实例
	if q.Template == nil {
		return &RenderedQuestion{
			Prompt:         q.Prompt,
			Explanation:    q.Explanation,
			ExpectedAnswer: q.Answer,
			Options:        []string{},
			ShuffledOrder:  []int{},
			CorrectIndex:   -1,
		}, nil
	}

	return renderMathTemplate(q.Template)
}

var coprimePairs = [][2]int{
	{2, 3},
	{2, 5},
	{3, 4},
	{3, 5},
	{4, 5},
	{3, 7},
}

func renderMathTemplate(tpl *catalog.QuizTemplate) (*RenderedQuestion, error) {
	p := tpl.Params
	vars := make(map[string]string)
	var ansStr string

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
	}, nil
}

// ParseNumericAnswer 解析数字填空输入（自动全角转半角、去首尾空格，支持小数与分数如 "12.50" / "3/4"）。
func ParseNumericAnswer(raw string) (float64, bool) {
	s := normalizeFullWidth(strings.TrimSpace(raw))
	if s == "" || len(s) > 32 {
		return 0, false
	}
	if strings.Contains(s, "/") {
		parts := strings.Split(s, "/")
		if len(parts) != 2 {
			return 0, false
		}
		num, err1 := strconv.ParseFloat(strings.TrimSpace(parts[0]), 64)
		den, err2 := strconv.ParseFloat(strings.TrimSpace(parts[1]), 64)
		if err1 != nil || err2 != nil || den == 0 || math.IsNaN(num) || math.IsNaN(den) || math.IsInf(num, 0) || math.IsInf(den, 0) {
			return 0, false
		}
		return num / den, true
	}
	v, err := strconv.ParseFloat(s, 64)
	if err != nil || math.IsNaN(v) || math.IsInf(v, 0) {
		return 0, false
	}
	return v, true
}

// CheckNumericMatch 按容差判定数字填空是否等价（如 "12.50" == "12.5"）。
func CheckNumericMatch(submitted, expected string, tolerance float64) bool {
	a, okA := ParseNumericAnswer(submitted)
	b, okB := ParseNumericAnswer(expected)
	if !okA || !okB {
		return false
	}
	if tolerance <= 0 {
		tolerance = 0.001
	}
	return math.Abs(a-b) <= tolerance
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
		default:
			b.WriteRune(r)
		}
	}
	return b.String()
}
