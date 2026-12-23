/**
 * IRON CLASH // 铁拳对决 v7.0 — 完整小学/五六年级（含小初衔接）教科书级数学排版渲染器
 * (`src/ui/hub/mathTypography.ts`)
 *
 * - 纯本地 HTML/CSS/SVG 实现（零 KaTeX CDN / 零外链字体 / 零 innerHTML / 100% XSS 安全）
 * - 支持：
 *   1. 分数与带分数：`3/5` 竖排分数、`1 1/2` 带分数、`-3/5`/`−3/5` 负分数（自动跳过日期 `2026/12/21`、`km/h`、`he/she`）
 *   2. 运算符与关系符：`+ − × ÷ = ≠ ≈ < > ≤ ≥ ± · ∶ ％ ‰ ……`
 *   3. 括号垂直居中：`( )` `[ ]` `{ }`
 *   4. 指数与面积/体积单位：`cm² dm² m² mm² km² hm² cm³ dm³ m³ mm³`、`^2`、`^3`、`^{...}`、`^[a-z0-9]+`
 *   5. 循环小数（北师大版五上重点）：`0.3\u0307` / `0.1\u03072\u0307` 与 `0.(3)` / `1.2(34)` 首尾加圆点 `.math-repeat-dot`
 *   6. 根号与被开方数横线：`√9`、`√(16)`、`√{a+b}` -> `.math-sqrt`
 *   7. 几何与推理符号：`∠ ° △ □ ▱ ⊥ ∥ ≅ ≌ ∽ ⌒ ⊙ π ∵ ∴`
 *   8. 代数斜体变量与公式：`S = ah`、`V = Sh`、`3x + 5 = 20`（绝不斜体化英文单词）
 *   9. SVG `<text>` 上标与迷你竖排分数辅助：`appendSvgMathText` / `drawSvgMathLabel`
 */

export interface MathTextOptions {
  readonly isMathContext?: boolean;
}

const SVG_NS = 'http://www.w3.org/2000/svg';

/**
 * 单遍词法正则（按优先级从左到右）：
 * 1: 日期保护 `2026/12/21`
 * 2: 根号 `√{...}` / `√(...)` / `√16` / `√a`
 * 3: 带括号循环小数 `0.(3)` / `1.2(34)`
 * 4: Unicode 组合循环点 `3\u0307`
 * 5: 面积/体积单位上标 `cm²`/`hm²`/`m^3` 等
 * 6: 带分数 `1 1/2`
 * 7: 负分数/普通分数 `-3/5`、`−3/5`、`3/5`
 * 8: 通用上标 `x^{n+1}` / `10^3` / `x^2` / `a²` / `b³`
 * 9: 除式余数省略号 `……` / `...`（仅数学上下文将 `……` 精致居中）
 * 10: 几何与推理/关系/运算符号
 * 11: 括号 `(` `)` `[` `]` `{` `}`（仅数学上下文）
 * 12: 带空格二元 ASCII `+`/`-`
 */
const MATH_TOKEN_SOURCE =
  '(\\d{1,4}\\s*\\/\\s*\\d{1,2}\\s*\\/\\s*\\d{1,4})|√(?:\\{([^}]{1,40})\\}|\\(([^)]{1,40})\\)|(\\d+(?:\\.\\d+)?|[a-zA-Z]))|(?<![A-Za-z0-9])(\\d+\\.\\d*)\\((\\d{1,6})\\)(?![A-Za-z0-9])|(\\d\\u0307+)|(?<![A-Za-z])(hm|cm|dm|mm|km|m)(?:\\^([23])|([²³]))(?![A-Za-z0-9])|(?<![\\d/A-Za-z._])(\\d{1,4})\\s+(\\d{1,4})\\s*\\/\\s*(\\d{1,4})(?![\\d/A-Za-z._])|(?<![\\d/A-Za-z._])([−-]?)(\\d{1,4})\\s*\\/\\s*(\\d{1,4})(?![\\d/A-Za-z._])|(?<![A-Za-z0-9])([a-zA-Z]|\\d{1,4})(?:\\^\\{([^}]{1,12})\\}|\\^([a-zA-Z0-9]{1,4})|([²³]))(?![A-Za-z0-9])|(……)|(?<![A-Za-z])([SCV])\\s*=\\s*([abhCSr]{1,3})(?![A-Za-z])|([×÷−≠≈≤≥±·∶％‰°＝=＜＞<>∠△□▱⊥∥≅≌∽⌒⊙π∵∴])|([()[\\]{}])|(\\s[+]\\s|\\s-\\s)';

const SUP_DIGIT_MAP: Readonly<Record<string, string>> = {
  '²': '2',
  '³': '3',
  '2': '2',
  '3': '3',
};

const FULLWIDTH_OP_NORMALIZE: Readonly<Record<string, string>> = {
  '＝': '=',
  '＜': '<',
  '＞': '>',
  '＋': '+',
};

const GEOM_SYMBOLS = new Set(['∠', '△', '□', '▱', '⊥', '∥', '≅', '≌', '∽', '⌒', '⊙', 'π', '∵', '∴']);

function makeFractionNode(numStr: string, denStr: string, negative = false): HTMLElement {
  const frac = document.createElement('span');
  frac.className = 'math-frac';
  frac.setAttribute('aria-label', `${negative ? '负 ' : ''}${denStr} 分之 ${numStr}`);

  const num = document.createElement('span');
  num.className = 'math-num';
  num.textContent = numStr;

  const den = document.createElement('span');
  den.className = 'math-den';
  den.textContent = denStr;

  frac.append(num, den);
  if (!negative) return frac;

  const wrap = document.createElement('span');
  wrap.className = 'math-mixed';
  const sign = document.createElement('span');
  sign.className = 'math-op';
  sign.textContent = '−';
  wrap.append(sign, frac);
  return wrap;
}

function makeMixedNode(wholeStr: string, numStr: string, denStr: string): HTMLSpanElement {
  const wrap = document.createElement('span');
  wrap.className = 'math-mixed';
  const whole = document.createElement('span');
  whole.className = 'math-whole';
  whole.textContent = wholeStr;
  wrap.append(whole, makeFractionNode(numStr, denStr));
  return wrap;
}

function makeRepeatDigitsNode(digits: string): HTMLSpanElement {
  const wrap = document.createElement('span');
  wrap.className = 'math-repeat-group';
  const chars = Array.from(digits);
  chars.forEach((ch, idx) => {
    const isEdge = idx === 0 || idx === chars.length - 1;
    if (isEdge) {
      const sp = document.createElement('span');
      sp.className = 'math-repeat-dot';
      sp.textContent = ch;
      wrap.appendChild(sp);
    } else {
      wrap.appendChild(document.createTextNode(ch));
    }
  });
  return wrap;
}

function makeSqrtNode(
  innerText: string,
  options: MathTextOptions,
): { node: HTMLSpanElement; hasTall: boolean } {
  const wrap = document.createElement('span');
  wrap.className = 'math-sqrt';

  const sign = document.createElement('span');
  sign.className = 'math-sqrt-sign';
  sign.setAttribute('aria-hidden', 'true');
  sign.textContent = '√';

  const body = document.createElement('span');
  body.className = 'math-sqrt-body';
  const innerFrag = buildMathFragment(innerText, { isMathContext: true, ...options });
  const marker = innerFrag.querySelector('.math-tall-marker');
  const hasTall = Boolean(marker);
  if (marker) marker.remove();
  body.appendChild(innerFrag);

  wrap.append(sign, body);
  return { node: wrap, hasTall };
}

function makeSupNode(base: string, exp: string, isVar: boolean): HTMLElement {
  const wrap = document.createElement('span');
  wrap.className = 'math-sup-wrap';
  if (isVar) {
    const v = document.createElement('var');
    v.className = 'math-var';
    v.textContent = base;
    wrap.appendChild(v);
  } else {
    wrap.appendChild(document.createTextNode(base));
  }
  const sup = document.createElement('sup');
  sup.className = 'math-sup';
  sup.textContent = exp;
  wrap.appendChild(sup);
  return wrap;
}

function makeOpNode(text: string, cls = 'math-op'): HTMLSpanElement {
  const op = document.createElement('span');
  op.className = cls;
  op.textContent = text;
  return op;
}

/** 数学上下文中为公式与未知数斜体排版（如 `3x + 5 = 20`、`S = ah`、`V = Sh`），避免碰触英文单词 */
function appendInlineMathVars(frag: DocumentFragment, rawText: string, isMathContext: boolean): void {
  if (!isMathContext || !rawText) {
    frag.appendChild(document.createTextNode(rawText));
    return;
  }
  const varRe =
    /(\d+(?:\.\d+)?)([xyabchSV])(?![A-Za-z])|\b([SV])\s*=\s*([abhCr]{1,3})\b|(?<![A-Za-z])([xy])(?![A-Za-z])|(?<=[=+\-−×÷(（\[{·\s])([abhSCV])(?=\s*[=+\-−×÷)）\]}·])|(?<=^|\s)([aSCV])(?=\s*[=+\-−×÷])/g;

  let lastIdx = 0;
  let m: RegExpExecArray | null;
  while ((m = varRe.exec(rawText)) !== null) {
    if (m.index > lastIdx) {
      frag.appendChild(document.createTextNode(rawText.slice(lastIdx, m.index)));
    }
    if (m[1] && m[2]) {
      // 跳过常见单位如 3m / 5h / 2s / 4cm 等
      if (m[2] === 'm' || m[2] === 'h') {
        frag.appendChild(document.createTextNode(m[0]));
      } else {
        frag.appendChild(document.createTextNode(m[1]));
        const v = document.createElement('var');
        v.className = 'math-var';
        v.textContent = m[2];
        frag.appendChild(v);
      }
    } else if (m[3] && m[4]) {
      // 例如 S = ah, V = Sh, C = 2r
      const lhs = document.createElement('var');
      lhs.className = 'math-var';
      lhs.textContent = m[3];
      frag.appendChild(lhs);
      frag.appendChild(document.createTextNode(' '));
      frag.appendChild(makeOpNode('='));
      frag.appendChild(document.createTextNode(' '));
      for (const ch of m[4]) {
        const rhs = document.createElement('var');
        rhs.className = 'math-var';
        rhs.textContent = ch;
        frag.appendChild(rhs);
      }
    } else {
      const ch = m[5] || m[6] || m[7];
      const v = document.createElement('var');
      v.className = 'math-var';
      v.textContent = ch;
      frag.appendChild(v);
    }
    lastIdx = m.index + m[0].length;
  }
  if (lastIdx < rawText.length) {
    frag.appendChild(document.createTextNode(rawText.slice(lastIdx)));
  }
}

export function buildMathFragment(text: string, options: MathTextOptions = {}): DocumentFragment {
  const frag = document.createDocumentFragment();
  if (!text) return frag;

  const isMathContext = Boolean(options.isMathContext);
  const tokenRe = new RegExp(MATH_TOKEN_SOURCE, 'g');
  let lastIdx = 0;
  let hasTallMath = false;
  let match: RegExpExecArray | null;

  while ((match = tokenRe.exec(text)) !== null) {
    if (match.index > lastIdx) {
      appendInlineMathVars(frag, text.slice(lastIdx, match.index), isMathContext);
    }

    const [
      full,
      dateToken,
      sqrtBrace,
      sqrtParen,
      sqrtAtom,
      repPrefix,
      repDigits,
      repUnicode,
      unitBase,
      unitExpCaret,
      unitExpSup,
      mixWhole,
      mixNum,
      mixDen,
      fracSign,
      fracNum,
      fracDen,
      powBase,
      powExpBrace,
      powExpCaret,
      powExpSup,
      ellipsisTok,
      formulaLhs,
      formulaRhs,
      symOp,
      parenTok,
      spacedBinOp,
    ] = match;

    if (dateToken) {
      frag.appendChild(document.createTextNode(dateToken));
    } else if (sqrtBrace || sqrtParen || sqrtAtom) {
      const inner = sqrtBrace ?? sqrtParen ?? sqrtAtom ?? '';
      const built = makeSqrtNode(inner, options);
      if (built.hasTall || inner.includes('/')) hasTallMath = true;
      frag.appendChild(built.node);
    } else if (repPrefix && repDigits) {
      frag.appendChild(document.createTextNode(repPrefix));
      frag.appendChild(makeRepeatDigitsNode(repDigits));
    } else if (repUnicode) {
      const digit = repUnicode[0];
      const sp = document.createElement('span');
      sp.className = 'math-repeat-dot';
      sp.textContent = digit;
      frag.appendChild(sp);
    } else if (unitBase) {
      const exp = SUP_DIGIT_MAP[unitExpCaret || unitExpSup || ''] || '';
      frag.appendChild(makeSupNode(unitBase, exp, false));
    } else if (mixWhole && mixNum && mixDen) {
      const n = Number.parseInt(mixNum, 10);
      const d = Number.parseInt(mixDen, 10);
      if (Number.isFinite(d) && d > 0 && Number.isFinite(n) && n > 0 && n < d) {
        hasTallMath = true;
        frag.appendChild(makeMixedNode(mixWhole, mixNum, mixDen));
      } else if (Number.isFinite(d) && d > 0) {
        hasTallMath = true;
        frag.appendChild(document.createTextNode(`${mixWhole} `));
        frag.appendChild(makeFractionNode(mixNum, mixDen));
      } else {
        frag.appendChild(document.createTextNode(full));
      }
    } else if (fracNum && fracDen) {
      const d = Number.parseInt(fracDen, 10);
      if (Number.isFinite(d) && d > 0) {
        const isNeg = Boolean(fracSign && (isMathContext || fracSign === '−'));
        if (fracSign === '-' && !isMathContext) {
          frag.appendChild(document.createTextNode('-'));
        }
        hasTallMath = true;
        frag.appendChild(makeFractionNode(fracNum, fracDen, isNeg));
      } else {
        frag.appendChild(document.createTextNode(full));
      }
    } else if (powBase) {
      const exp = powExpBrace || powExpCaret || SUP_DIGIT_MAP[powExpSup || ''] || '';
      const isSingleLetterVar = isMathContext && /^[a-zA-Z]$/.test(powBase);
      frag.appendChild(makeSupNode(powBase, exp, isSingleLetterVar));
    } else if (ellipsisTok) {
      frag.appendChild(makeOpNode('……', 'math-ellipsis'));
    } else if (formulaLhs && formulaRhs) {
      if (isMathContext) {
        const lhs = document.createElement('var');
        lhs.className = 'math-var';
        lhs.textContent = formulaLhs;
        frag.appendChild(lhs);
        frag.appendChild(document.createTextNode(' '));
        frag.appendChild(makeOpNode('='));
        frag.appendChild(document.createTextNode(' '));
        for (const ch of formulaRhs) {
          const rhs = document.createElement('var');
          rhs.className = 'math-var';
          rhs.textContent = ch;
          frag.appendChild(rhs);
        }
      } else {
        frag.appendChild(document.createTextNode(full));
      }
    } else if (symOp) {
      if (symOp === '°') {
        frag.appendChild(makeOpNode('°', 'math-deg'));
      } else if (symOp === 'π') {
        frag.appendChild(makeOpNode('π', 'math-pi'));
      } else if (GEOM_SYMBOLS.has(symOp)) {
        frag.appendChild(makeOpNode(symOp, 'math-geom-sym'));
      } else if (symOp === '·' || symOp === '∶') {
        frag.appendChild(makeOpNode(symOp, 'math-op'));
      } else if (symOp === '％' || symOp === '‰') {
        frag.appendChild(document.createTextNode(symOp));
      } else {
        frag.appendChild(makeOpNode(FULLWIDTH_OP_NORMALIZE[symOp] ?? symOp, 'math-op'));
      }
    } else if (parenTok) {
      if (isMathContext) {
        frag.appendChild(makeOpNode(parenTok, 'math-paren'));
      } else {
        frag.appendChild(document.createTextNode(parenTok));
      }
    } else if (spacedBinOp) {
      const ch = spacedBinOp.trim();
      frag.appendChild(document.createTextNode(' '));
      frag.appendChild(makeOpNode(ch === '-' ? '−' : ch));
      frag.appendChild(document.createTextNode(' '));
    } else {
      frag.appendChild(document.createTextNode(full));
    }

    lastIdx = match.index + full.length;
  }

  if (lastIdx < text.length) {
    appendInlineMathVars(frag, text.slice(lastIdx), isMathContext);
  }

  if (hasTallMath) {
    const marker = document.createElement('span');
    marker.className = 'math-tall-marker';
    marker.hidden = true;
    frag.appendChild(marker);
  }

  return frag;
}

export function appendMathText(
  container: HTMLElement,
  text: string,
  options: MathTextOptions = {},
): boolean {
  const frag = buildMathFragment(text, options);
  const marker = frag.querySelector('.math-tall-marker');
  const hasTall = Boolean(marker);
  if (marker) marker.remove();
  container.appendChild(frag);
  if (hasTall) {
    container.classList.add('has-math-frac');
  }
  return hasTall;
}

export function setMathText(
  container: HTMLElement,
  text: string,
  options: MathTextOptions = {},
): boolean {
  container.textContent = '';
  container.classList.remove('has-math-frac');
  return appendMathText(container, text, options);
}

export function createMathSpan(
  text: string,
  className = '',
  options: MathTextOptions = {},
): HTMLSpanElement {
  const span = document.createElement('span');
  if (className) span.className = className;
  appendMathText(span, text, options);
  return span;
}

/** 判断输入文本是否包含值得实时预览的教科书数学符号 */
export function hasPreviewableMathSyntax(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  return (
    /\d+\s*\/\s*\d+/.test(trimmed) ||
    /(hm|cm|dm|mm|km|m|\d|[a-zA-Z])\^[a-zA-Z0-9{]/.test(trimmed) ||
    /\d+\.\d*\(\d+\)/.test(trimmed) ||
    /\u0307/.test(trimmed) ||
    /[²³√π∠⊥∥△▱□≅≌∽⊙⌒≤≥≠≈×÷−±∶％‰°∵∴()[\]{}]/.test(trimmed) ||
    trimmed.includes('……')
  );
}

/**
 * 为 SVG `<text>` 安全追加含上标（如 `cm²` / `m²` / `hm²` / `cm³`）的 `<tspan>` 子节点
 */
export function appendSvgMathText(textEl: SVGTextElement, text: string): void {
  const supRe = /(hm|cm|dm|mm|km|m|[a-zA-Z0-9])(?:\^([23])|([²³]))/g;
  let lastIdx = 0;
  let match: RegExpExecArray | null;
  while ((match = supRe.exec(text)) !== null) {
    if (match.index > lastIdx) {
      textEl.appendChild(document.createTextNode(text.slice(lastIdx, match.index)));
    }
    textEl.appendChild(document.createTextNode(match[1]));
    const exp = SUP_DIGIT_MAP[match[2] || match[3] || ''] || '';
    const tspan = document.createElementNS(SVG_NS, 'tspan');
    tspan.setAttribute('baseline-shift', 'super');
    tspan.setAttribute('font-size', '72%');
    tspan.textContent = exp;
    textEl.appendChild(tspan);
    lastIdx = match.index + match[0].length;
  }
  if (lastIdx < text.length) {
    textEl.appendChild(document.createTextNode(text.slice(lastIdx)));
  }
}

function estimateSvgTextWidth(text: string, size: number): number {
  let w = 0;
  for (const ch of text) {
    const cp = ch.codePointAt(0) ?? 0;
    if (cp >= 0x2e80) {
      w += size * 1.0;
    } else if (ch === '²' || ch === '³') {
      w += size * 0.42;
    } else if (ch === ' ') {
      w += size * 0.3;
    } else {
      w += size * 0.56;
    }
  }
  return w;
}

/**
 * 在 SVG 中绘制可包含上标或简单分数的标签（若整段形如 `3/5` 则绘制竖排迷你分数）
 */
export function drawSvgMathLabelGroup(
  parent: SVGGElement,
  x: number,
  y: number,
  text: string,
  color = 'var(--qw-svg-ink, #e0f2fe)',
  anchor: 'start' | 'middle' | 'end' = 'middle',
  size = 13,
): void {
  const fracMatch = /^([^/\d]*?)(\d{1,4})\s*\/\s*(\d{1,4})([^/\d]*)$/.exec(text.trim());
  if (fracMatch && Number.parseInt(fracMatch[3], 10) > 0) {
    const [, prefix, numStr, denStr, suffix] = fracMatch;
    const fSize = Math.max(9.5, size * 0.8);
    const barW = Math.max(numStr.length, denStr.length) * (fSize * 0.62) + 6;
    const preW = estimateSvgTextWidth(prefix, size);
    const sufW = estimateSvgTextWidth(suffix, size);
    const totalW = preW + barW + sufW + 8;
    const startX = anchor === 'middle' ? x - totalW / 2 + 4 : anchor === 'end' ? x - totalW + 4 : x + 4;

    const bg = document.createElementNS(SVG_NS, 'rect');
    bg.setAttribute('x', String(startX - 4));
    bg.setAttribute('y', String(y - size - 2));
    bg.setAttribute('width', String(totalW));
    bg.setAttribute('height', String(size * 2 + 2));
    bg.setAttribute('rx', '3');
    bg.setAttribute('fill', 'var(--qw-svg-label-bg, rgba(11, 21, 36, 0.88))');
    parent.appendChild(bg);

    if (prefix) {
      const preEl = document.createElementNS(SVG_NS, 'text');
      preEl.setAttribute('x', String(startX));
      preEl.setAttribute('y', String(y + 3));
      preEl.setAttribute('fill', color);
      preEl.setAttribute('font-size', String(size));
      preEl.setAttribute('font-weight', '700');
      appendSvgMathText(preEl, prefix);
      parent.appendChild(preEl);
    }

    const fxCenter = startX + preW + barW / 2;
    const numEl = document.createElementNS(SVG_NS, 'text');
    numEl.setAttribute('x', String(fxCenter));
    numEl.setAttribute('y', String(y - 4));
    numEl.setAttribute('fill', color);
    numEl.setAttribute('font-size', String(fSize));
    numEl.setAttribute('font-weight', '700');
    numEl.setAttribute('text-anchor', 'middle');
    numEl.textContent = numStr;

    const bar = document.createElementNS(SVG_NS, 'line');
    bar.setAttribute('x1', String(startX + preW));
    bar.setAttribute('y1', String(y));
    bar.setAttribute('x2', String(startX + preW + barW));
    bar.setAttribute('y2', String(y));
    bar.setAttribute('stroke', color);
    bar.setAttribute('stroke-width', '1.4');

    const denEl = document.createElementNS(SVG_NS, 'text');
    denEl.setAttribute('x', String(fxCenter));
    denEl.setAttribute('y', String(y + fSize + 1));
    denEl.setAttribute('fill', color);
    denEl.setAttribute('font-size', String(fSize));
    denEl.setAttribute('font-weight', '700');
    denEl.setAttribute('text-anchor', 'middle');
    denEl.textContent = denStr;

    parent.append(numEl, bar, denEl);

    if (suffix) {
      const sufEl = document.createElementNS(SVG_NS, 'text');
      sufEl.setAttribute('x', String(startX + preW + barW + 3));
      sufEl.setAttribute('y', String(y + 3));
      sufEl.setAttribute('fill', color);
      sufEl.setAttribute('font-size', String(size));
      sufEl.setAttribute('font-weight', '700');
      appendSvgMathText(sufEl, suffix);
      parent.appendChild(sufEl);
    }
    return;
  }

  const bgEstW = Math.max(20, estimateSvgTextWidth(text, size) + 8);
  const bgX = anchor === 'middle' ? x - bgEstW / 2 : anchor === 'end' ? x - bgEstW + 4 : x - 4;
  const bg = document.createElementNS(SVG_NS, 'rect');
  bg.setAttribute('x', String(bgX));
  bg.setAttribute('y', String(y - size * 0.8));
  bg.setAttribute('width', String(bgEstW));
  bg.setAttribute('height', String(size + 5));
  bg.setAttribute('rx', '3');
  bg.setAttribute('fill', 'var(--qw-svg-label-bg, rgba(11, 21, 36, 0.88))');
  parent.appendChild(bg);

  const txtEl = document.createElementNS(SVG_NS, 'text');
  txtEl.setAttribute('x', String(x));
  txtEl.setAttribute('y', String(y + 2));
  txtEl.setAttribute('fill', color);
  txtEl.setAttribute('font-size', String(size));
  txtEl.setAttribute('font-weight', '700');
  txtEl.setAttribute('text-anchor', anchor);
  txtEl.setAttribute('font-family', 'Cambria Math, STIX Two Math, Cascadia Mono, Consolas, serif');
  appendSvgMathText(txtEl, text);
  parent.appendChild(txtEl);
}
