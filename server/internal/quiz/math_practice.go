package quiz

import (
	"fmt"
	"math/rand/v2"
	"strconv"
	"strings"

	"owland/server/internal/catalog"
)

// 只改写本次题目副本，选项洗牌和判分复用普通选择题流程。
func generateMathPractice(q *catalog.QuizQuestion) error {
	f := fmt.Sprintf
	frac := func(n, d int) string { return f("%d/%d", n, d) }
	number := strconv.Itoa
	set := func(prompt, explanation, correct string, wrong ...string) {
		q.Prompt, q.Explanation, q.Answer = prompt, explanation, correct
		q.Options = append([]string{correct}, wrong...)
	}
	a, b := 2+rand.IntN(8), 3+rand.IntN(12)
	switch q.UnitID {
	case "brackets":
		c := 1 + rand.IntN(b-1)
		a = b + c + 1 + rand.IntN(25)
		outer, inner := "-", "-"
		if rand.IntN(4) == 0 {
			outer = "+"
		}
		if rand.IntN(3) == 0 {
			inner = "+"
		}
		last := inner
		rule := "括号前是加号，里面每一项的符号都不变。"
		if outer == "-" {
			last = "+"
			if inner == "+" {
				last = "-"
			}
			rule = f("减去整个括号，里面每一项都要变号。+%d 变成 -%d，%s%d 变成 %s%d。", b, b, inner, c, last, c)
			if inner == "-" {
				rule = f("要减的是 %d-%d，比 %d 少 %d。先减 %d 就多减了 %d，所以要加回 %d。", b, c, b, c, b, c, c)
			}
		}
		inside := b - c
		if inner == "+" {
			inside = b + c
		}
		value := a - inside
		if outer == "+" {
			value = a + inside
		}
		expr := f("%d%s(%d%s%d)", a, outer, b, inner, c)
		answer := f("%d%s%d%s%d", a, outer, b, last, c)
		set(expr+" 去括号后是哪一式？", rule+f(" 验算：%s=%d%s%d=%d，%s=%d。", expr, a, outer, inside, value, answer, value), answer)
		for _, signs := range []string{"--", "-+", "+-", "++"} {
			opt := f("%d%c%d%c%d", a, signs[0], b, signs[1], c)
			if opt != answer {
				q.Options = append(q.Options, opt)
			}
		}
	case "distribute":
		c := 1 + rand.IntN(b-1)
		op := "+"
		if rand.IntN(2) == 0 {
			op = "-"
		}
		answer := f("%d×%d%s%d×%d", a, b, op, a, c)
		set(f("用乘法分配律展开 %d×(%d%s%d)", a, b, op, c),
			f("括号里的两项都要乘 %d，中间的符号不变，得到 %s。", a, answer), answer,
			f("%d×%d%s%d", a, b, op, c), f("%d%s%d×%d", b, op, a, c), f("%d×%d×%d", a, b, c))
	case "commute":
		b += 10
		op := "+"
		if rand.IntN(2) == 0 {
			op = "×"
		}
		answer := f("%d%s%d", b, op, a)
		set(f("把 %d%s%d 按交换律改写，选出正确的式子。", a, op, b),
			"两数交换位置，运算符号不变，得到 "+answer+"。", answer,
			f("%d-%d", b, a), f("%d÷%d", b, a), f("%d%s%d", b, op, b))
	case "fraction":
		n, d := 1+rand.IntN(b-1), b
		set(f("%d/%d = □/%d，□ 里填几？", n, d, d*a),
			f("分母乘了 %d，分子也要乘 %d，所以填 %d。", a, a, n*a),
			number(n*a), number(n), number(n*a+1), number(n*a+2))
	case "proper", "improper":
		n := 1 + rand.IntN(b-1)
		if q.UnitID == "proper" {
			set("哪个是真分数？", f("真分数的分子比分母小。%d < %d，所以选 %s。", n, b, frac(n, b)),
				frac(n, b), frac(b, b), frac(b+n, b), frac(b, n))
		} else {
			top := b + rand.IntN(b)
			if rand.IntN(3) == 0 {
				top = b
			}
			set("哪个是假分数？", f("分子大于或等于分母就是假分数，分子和分母相等也算。这里 %d ≥ %d。", top, b),
				frac(top, b), frac(n, b), frac(n, b+1), frac(n, b+2))
		}
	case "mixed":
		n := 1 + rand.IntN(b-1)
		for gcdInt(n, b) != 1 {
			n--
		}
		mixed := func(w, r int) string { return f("%d又%d/%d", w, r, b) }
		top := a*b + n
		set(f("把 %d/%d 化成带分数。", top, b),
			f("%d÷%d 商 %d 余 %d。商是整数部分，余数作分子，分母不变。", top, b, a, n),
			mixed(a, n), mixed(a-1, n), mixed(a+1, n), mixed(a, n%(b-1)+1))
	case "to_decimal", "to_fraction", "division":
		// 分母只含 2 和 5，千分位以内可精确表示。
		ds := []int{2, 4, 5, 8, 10, 20, 25, 40, 50, 100}
		d := ds[rand.IntN(len(ds))]
		n := 1 + rand.IntN(d-1)
		if q.UnitID == "division" {
			n += rand.IntN(10) * d
		}
		m := n * (1000 / d)
		decimal := func(v int) string {
			return strings.TrimRight(strings.TrimRight(f("%d.%03d", v/1000, v%1000), "0"), ".")
		}
		if q.UnitID == "to_fraction" {
			g := gcdInt(m, 1000)
			set("把 "+decimal(m)+" 化成最简分数。",
				f("先写成 %d/1000，再把分子和分母同时除以 %d，得到 %s。", m, g, frac(m/g, 1000/g)),
				frac(m/g, 1000/g), frac(m/g+1, 1000/g), frac(m/g, 1000/g+1), frac(m/g, 1000/g+2))
		} else {
			prompt := "把 " + frac(n, d) + " 化成小数。"
			if q.UnitID == "division" {
				prompt = f("%d÷%d 的小数结果是多少？", n, d)
			}
			set(prompt, f("%d÷%d = %d/%d = %d/1000 = %s。", n, d, n, d, m, decimal(m)),
				decimal(m), decimal(m+10), decimal(m+100), decimal(m-10))
		}
	case "equation":
		x := 1 + rand.IntN(20)
		rhs := a*x + b
		set(f("解方程 %dx + %d = %d，x 是多少？", a, b, rhs),
			f("两边同时减 %d，得到 %dx = %d。再同时除以 %d，得 x = %d。", b, a, a*x, a, x),
			number(x), number(x-1), number(x+1), number(x+2))
	default:
		return fmt.Errorf("unknown math practice topic %q", q.UnitID)
	}
	return nil
}
