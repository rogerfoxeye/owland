/**
 * IRON CLASH // 铁拳对决 v7.0 — 多题型与交互几何 SVG 组件 (`src/ui/hub/quizWidgets.ts`)
 *
 * - 全部 DOM 与 SVG 均通过 `document.createElement` / `document.createElementNS` 构造（零 innerHTML / 零 XSS）
 * - 零外链 CDN / 零外部图片 / 仅解析同源相对音频资源
 * - 覆盖：
 *   1. 题型徽章 `getQuestionTypeBadge`
 *   2. 阅读短文卡片 `renderPassageCard`（支持折叠与紧凑横屏滚动）
 *   3. 程序化内联 SVG 几何图 `renderQuizFigure`（9 种图型）
 *   4. 交互几何坐标画图 `renderGridPlotWidget`（对称/平移/三角形/平行四边形/梯形/描点）
 *   5. 判断题 `renderTrueFalseWidget`
 *   6. 多选题 `renderMultiChoiceWidget`
 *   7. 多空填空 `renderMultiBlankWidget`（含可选紧凑数字盘）
 *   8. 默写/拼写文本填空 `renderFillTextWidget`
 *   9. 连词/排序 `renderOrderTokensWidget`（按池索引跟踪，支持重复词块）
 *   10. 听力单选 `QuizListenAudioController` + `renderListenChoiceWidget`（交卷前绝不展示原文）
 */

import type {
  QuizBlankSpec,
  QuizFigure,
  QuizGridSpec,
  QuizInputMode,
  QuizOrderMode,
  QuizQuestionType,
} from '../../api/client';
import {
  appendMathText,
  appendSvgMathText,
  drawSvgMathLabelGroup,
  hasPreviewableMathSyntax,
  setMathText,
} from './mathTypography';

export interface MathSymbolDef {
  readonly label: string;
  readonly insert: string;
  readonly title: string;
  readonly cursorBack?: number;
}

export interface MathSymbolGroup {
  readonly label: string;
  readonly symbols: readonly MathSymbolDef[];
}

export const MATH_SYMBOL_GROUPS: readonly MathSymbolGroup[] = [
  {
    label: '关系与运算',
    symbols: [
      { label: '＋', insert: '＋', title: '加号' },
      { label: '−', insert: '−', title: '减号' },
      { label: '×', insert: '×', title: '乘号' },
      { label: '÷', insert: '÷', title: '除号' },
      { label: '＝', insert: '=', title: '等于' },
      { label: '≠', insert: '≠', title: '不等于' },
      { label: '≈', insert: '≈', title: '约等于' },
      { label: '＜', insert: '<', title: '小于' },
      { label: '＞', insert: '>', title: '大于' },
      { label: '≤', insert: '≤', title: '小于等于' },
      { label: '≥', insert: '≥', title: '大于等于' },
      { label: '±', insert: '±', title: '正负' },
      { label: '∶', insert: '∶', title: '比号' },
      { label: '％', insert: '%', title: '百分号' },
      { label: '‰', insert: '‰', title: '千分号' },
      { label: '……', insert: '……', title: '余数省略号' },
    ],
  },
  {
    label: '分数与指数',
    symbols: [
      { label: 'a/b', insert: '/', title: '分数线（如 3/5）' },
      { label: 'x²', insert: '²', title: '平方' },
      { label: 'x³', insert: '³', title: '立方' },
      { label: '√', insert: '√(', title: '平方根' },
      { label: 'π', insert: 'π', title: '圆周率' },
      { label: '·', insert: '·', title: '点乘' },
      { label: '( )', insert: '()', title: '圆括号', cursorBack: 1 },
      { label: '[ ]', insert: '[]', title: '方括号', cursorBack: 1 },
      { label: '{ }', insert: '{}', title: '花括号', cursorBack: 1 },
    ],
  },
  {
    label: '几何与推理',
    symbols: [
      { label: '∠', insert: '∠', title: '角' },
      { label: '°', insert: '°', title: '度' },
      { label: '△', insert: '△', title: '三角形' },
      { label: '▱', insert: '▱', title: '平行四边形' },
      { label: '⊥', insert: '⊥', title: '垂直' },
      { label: '∥', insert: '∥', title: '平行' },
      { label: '≅', insert: '≅', title: '全等' },
      { label: '∽', insert: '∽', title: '相似' },
      { label: '⊙', insert: '⊙', title: '圆' },
      { label: '⌒', insert: '⌒', title: '弧' },
      { label: '∵', insert: '∵', title: '因为' },
      { label: '∴', insert: '∴', title: '所以' },
    ],
  },
];

export function insertTextIntoInput(
  input: HTMLInputElement,
  insertText: string,
  cursorBack = 0,
): string {
  const cur = input.value;
  const start = input.selectionStart ?? cur.length;
  const end = input.selectionEnd ?? cur.length;
  const next = cur.slice(0, start) + insertText + cur.slice(end);
  input.value = next;
  const pos = Math.max(0, start + insertText.length - cursorBack);
  try {
    input.focus();
    input.setSelectionRange(pos, pos);
  } catch {
    // ignore focus/selection errors on restricted inputs
  }
  return next;
}

export function renderMathSymbolDrawer(
  onInsert: (text: string, cursorBack?: number) => void,
): HTMLElement {
  const drawer = dom('div', 'math-sym-drawer hub-chamfer-sm');
  for (const grp of MATH_SYMBOL_GROUPS) {
    const gEl = dom('div', 'math-sym-group');
    gEl.appendChild(dom('div', 'math-sym-group-label', grp.label));
    const grid = dom('div', 'math-sym-grid');
    for (const sym of grp.symbols) {
      const btn = dom('button', 'math-sym-key hub-chamfer-sm', sym.label) as HTMLButtonElement;
      btn.type = 'button';
      btn.title = sym.title;
      btn.addEventListener('click', () => {
        onInsert(sym.insert, sym.cursorBack ?? 0);
      });
      grid.appendChild(btn);
    }
    gEl.appendChild(grid);
    drawer.appendChild(gEl);
  }
  return drawer;
}

export function createMathLivePreview(): { el: HTMLElement; update: (raw: string) => void } {
  const wrap = dom('div', 'math-live-preview hub-chamfer-sm');
  wrap.hidden = true;
  const label = dom('span', 'math-live-preview-label', '显示为：');
  const content = dom('span', 'math-live-preview-content');
  wrap.append(label, content);
  const update = (raw: string): void => {
    if (!hasPreviewableMathSyntax(raw)) {
      wrap.hidden = true;
      content.textContent = '';
      return;
    }
    wrap.hidden = false;
    setMathText(content, raw, { isMathContext: true });
  };
  return { el: wrap, update };
}

const SVG_NS = 'http://www.w3.org/2000/svg';
let svgUniqueSeq = 0;

function nextSvgId(prefix: string): string {
  svgUniqueSeq += 1;
  return `qw-${prefix}-${svgUniqueSeq}`;
}

function dom<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function svgEl<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs?: Readonly<Record<string, string | number>>,
  text?: string,
): SVGElementTagNameMap[K] {
  const node = document.createElementNS(SVG_NS, tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      node.setAttribute(k, String(v));
    }
  }
  if (text !== undefined) node.textContent = text;
  return node;
}

const FULLWIDTH_MATH_MAP: Readonly<Record<string, string>> = {
  '０': '0', '１': '1', '２': '2', '３': '3', '４': '4',
  '５': '5', '６': '6', '７': '7', '８': '8', '９': '9',
  '．': '.', '。': '.', '／': '/', '－': '-', '−': '-', '＋': '+', '÷': '/', '\u3000': ' ',
};

function resolveShadeFill(shade: boolean | string | undefined, defaultFill: string): string {
  if (typeof shade === 'string' && shade.trim()) return shade.trim();
  if (shade === false) return 'none';
  return defaultFill;
}

function sortPolygonPointsByCentroid(pts: readonly [number, number][]): [number, number][] {
  if (pts.length <= 2) return pts.map(([x, y]) => [x, y]);
  const cx = pts.reduce((s, p) => s + p[0], 0) / pts.length;
  const cy = pts.reduce((s, p) => s + p[1], 0) / pts.length;
  return [...pts].sort((a, b) => Math.atan2(a[1] - cy, a[0] - cx) - Math.atan2(b[1] - cy, b[0] - cx));
}

export function normalizeMathInput(raw: string): string {
  let out = '';
  for (const ch of raw) {
    out += FULLWIDTH_MATH_MAP[ch] ?? ch;
  }
  return out;
}

function fmtNum(v: number): string {
  const rounded = Math.round(v * 100) / 100;
  return Number.isInteger(rounded) ? String(rounded) : String(rounded);
}

function fmtDim(val: number | undefined, unit: string, missingLabel = '?'): string {
  if (val === undefined || !Number.isFinite(val) || val <= 0) {
    return missingLabel;
  }
  return unit ? `${fmtNum(val)} ${unit}` : fmtNum(val);
}

/** 仅允许同源相对 `./audio/...` 或 `/audio/...` 路径，杜绝外链 CDN、目录穿越与危险协议 */
export function resolveQuizAssetUrl(rawUrl: string): string | null {
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  if (/[\x00-\x1f\x7f\\]/.test(trimmed)) return null;
  if (/%2e%2e|%5c/i.test(trimmed)) return null;
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed) || trimmed.startsWith('//')) {
    return null;
  }
  const base =
    typeof import.meta !== 'undefined' && import.meta.env?.BASE_URL
      ? import.meta.env.BASE_URL
      : './';
  const normBase = base.endsWith('/') ? base : `${base}/`;
  const cleanRel = trimmed.replace(/^\.?\//, '');
  if (!cleanRel || cleanRel.includes('..') || !cleanRel.startsWith('audio/')) return null;
  return `${normBase}${cleanRel}`;
}

export function getQuestionTypeBadge(qType: QuizQuestionType): { label: string; cls: string } {
  switch (qType) {
    case 'true_false':
      return { label: '判断', cls: 'type-tf' };
    case 'multi_choice':
      return { label: '多选', cls: 'type-multi' };
    case 'fill_number':
      return { label: '填空', cls: 'type-fill' };
    case 'multi_blank':
      return { label: '多空', cls: 'type-multiblank' };
    case 'fill_text':
      return { label: '默写·拼写', cls: 'type-text' };
    case 'order_tokens':
      return { label: '连词·排序', cls: 'type-order' };
    case 'listen_choice':
      return { label: '听力', cls: 'type-listen' };
    case 'grid_plot':
      return { label: '几何画图', cls: 'type-grid' };
    case 'choice':
    default:
      return { label: '单选', cls: 'type-choice' };
  }
}

export function getRequiredPlotPointCount(spec: QuizGridSpec | undefined): number | null {
  if (!spec) return null;
  if (
    spec.requiredPointCount !== undefined &&
    Number.isFinite(spec.requiredPointCount) &&
    spec.requiredPointCount > 0
  ) {
    return Math.round(spec.requiredPointCount);
  }
  switch (spec.mode) {
    case 'triangle_area':
      return 3;
    case 'parallelogram_area':
    case 'trapezoid_area':
      return 4;
    case 'symmetry':
    case 'translate':
    case 'plot_points':
      return spec.givenPoints && spec.givenPoints.length > 0 ? spec.givenPoints.length : null;
    default:
      return null;
  }
}

// ============================================================================
// 1. 阅读短文卡片
// ============================================================================

export function renderPassageCard(
  title: string | undefined,
  passage: string,
  isMathContext = false,
): HTMLElement {
  const card = dom('div', 'qw-passage-card hub-chamfer-sm');
  const header = dom('div', 'qw-passage-header');
  const badge = dom('span', 'qw-passage-title', title ? `📖 ${title}` : '📖 阅读材料');
  const toggleBtn = dom('button', 'qw-mini-btn', '收起') as HTMLButtonElement;
  toggleBtn.type = 'button';

  const body = dom('div', 'qw-passage-body');
  appendMathText(body, passage, { isMathContext });
  let expanded = true;
  toggleBtn.addEventListener('click', () => {
    expanded = !expanded;
    body.hidden = !expanded;
    card.classList.toggle('is-collapsed', !expanded);
    toggleBtn.textContent = expanded ? '收起' : '展开';
  });

  header.append(badge, toggleBtn);
  card.append(header, body);
  return card;
}

// ============================================================================
// 2. 程序化内联 SVG 几何图（9 种图型）
// ============================================================================

function addBlueprintBackdrop(svg: SVGSVGElement, w: number, h: number): void {
  const defs = svgEl('defs');
  const patId = nextSvgId('dotgrid');
  const pat = svgEl('pattern', {
    id: patId,
    width: 18,
    height: 18,
    patternUnits: 'userSpaceOnUse',
  });
  pat.appendChild(svgEl('circle', { cx: 1.5, cy: 1.5, r: 0.85, fill: 'var(--qw-svg-dot, rgba(56,189,248,0.16))' }));
  defs.appendChild(pat);
  svg.appendChild(defs);
  svg.appendChild(svgEl('rect', { x: 0, y: 0, width: w, height: h, fill: 'var(--qw-svg-bg, #0b1524)' }));
  svg.appendChild(svgEl('rect', { x: 0, y: 0, width: w, height: h, fill: `url(#${patId})` }));
}

function drawRightAngleMark(
  g: SVGGElement,
  fx: number,
  fy: number,
  dirX: number,
  dirY: number,
  size = 8,
): void {
  const d = `M ${fx + dirX * size} ${fy} L ${fx + dirX * size} ${fy + dirY * size} L ${fx} ${fy + dirY * size}`;
  g.appendChild(
    svgEl('path', {
      d,
      fill: 'none',
      stroke: 'var(--qw-svg-alt, #fbbf24)',
      'stroke-width': 1.4,
      'stroke-linejoin': 'miter',
    }),
  );
}

function drawDimLabel(
  g: SVGGElement,
  x: number,
  y: number,
  text: string,
  color = 'var(--qw-svg-ink, #e0f2fe)',
  anchor: 'start' | 'middle' | 'end' = 'middle',
  size = 13,
): void {
  drawSvgMathLabelGroup(g, x, y, text, color, anchor, size);
}

function drawFigureCaption(svg: SVGSVGElement, w: number, label: string | undefined): void {
  if (!label) return;
  const g = svgEl('g');
  const estW = Math.min(w - 20, Math.max(54, label.length * 10 + 18));
  g.appendChild(
    svgEl('rect', {
      x: w - estW - 10,
      y: 8,
      width: estW,
      height: 22,
      rx: 4,
      fill: 'var(--qw-svg-label-bg, rgba(15, 23, 42, 0.92))',
      stroke: 'var(--qw-svg-alt, rgba(251, 191, 36, 0.55))',
      'stroke-width': 1,
    }),
  );
  const txtEl = svgEl('text', {
    x: w - 10 - estW / 2,
    y: 23,
    fill: 'var(--qw-svg-alt-ink, #fde68a)',
    'font-size': 11.5,
    'font-weight': 700,
    'text-anchor': 'middle',
  });
  appendSvgMathText(txtEl, label);
  g.appendChild(txtEl);
  svg.appendChild(g);
}

function drawAltitudeLine(
  g: SVGGElement,
  x: number,
  topY: number,
  bottomY: number,
  markDirX: number,
  text: string,
  labelOffsetX = 6,
  anchor: 'start' | 'end' = 'start',
): void {
  g.appendChild(
    svgEl('line', {
      x1: x,
      y1: topY,
      x2: x,
      y2: bottomY,
      stroke: 'var(--qw-svg-alt, #fbbf24)',
      'stroke-width': 1.8,
      'stroke-dasharray': '5 4',
    }),
  );
  drawRightAngleMark(g, x, bottomY, markDirX, -1, 8);
  drawDimLabel(g, x + labelOffsetX, (topY + bottomY) / 2, text, 'var(--qw-svg-alt-ink, #fde68a)', anchor, 12.5);
}

export function renderQuizFigure(figure: QuizFigure): HTMLElement {
  const wrap = dom('div', 'qw-figure-card hub-chamfer-sm');
  const unit = figure.unit ?? '';
  const showAlt = figure.showAltitude !== false;

  const isCircle = figure.kind === 'fraction_circle';
  const isBar = figure.kind === 'fraction_bar';
  const isChart = figure.kind === 'double_bar_chart';
  const isCompass = figure.kind === 'compass_direction';
  const vw = isCircle ? 260 : isBar ? 380 : isChart ? 420 : 380;
  const vh = isCircle ? 168 : isBar ? 104 : isChart ? 210 : isCompass ? 204 : 184;

  const svg = svgEl('svg', {
    class: 'qw-figure-svg',
    viewBox: `0 0 ${vw} ${vh}`,
    role: 'img',
    'aria-label': figure.label || figure.kind,
  });
  addBlueprintBackdrop(svg, vw, vh);
  const g = svgEl('g');
  svg.appendChild(g);

  const missingHText =
    figure.label && figure.label.includes('?') && figure.label.includes('高')
      ? figure.label
      : '高 = ?';

  switch (figure.kind) {
    case 'rect': {
      const rw = Math.max(1, figure.width ?? 12);
      const rh = Math.max(1, figure.height ?? 8);
      const scale = Math.min(230 / rw, 108 / rh);
      const pw = Math.max(66, rw * scale);
      const ph = Math.max(46, rh * scale);
      const x = (vw - pw) / 2 - 12;
      const y = (vh - ph) / 2 - 2;
      g.appendChild(
        svgEl('rect', {
          x,
          y,
          width: pw,
          height: ph,
          fill: 'var(--qw-svg-fill, rgba(56, 189, 248, 0.16))',
          stroke: 'var(--qw-svg-line, #38bdf8)',
          'stroke-width': 2.3,
        }),
      );
      drawRightAngleMark(g, x, y + ph, 1, -1, 7);
      drawDimLabel(g, x + pw / 2, y + ph + 20, fmtDim(figure.width, unit), 'var(--qw-svg-ink-soft, #bae6fd)');
      drawDimLabel(
        g,
        x + pw + 10,
        y + ph / 2,
        fmtDim(figure.height, unit, '?'),
        'var(--qw-svg-alt-ink, #fde68a)',
        'start',
      );
      drawFigureCaption(svg, vw, figure.label);
      break;
    }

    case 'parallelogram': {
      const bVal = Math.max(1, figure.base ?? figure.width ?? 10);
      const rawH = figure.height;
      const hVal = rawH !== undefined && rawH > 0 ? rawH : bVal * 0.56;
      const slantRaw = figure.slant && figure.slant > 0 ? figure.slant : bVal * 0.28;
      const scale = Math.min(220 / (bVal + slantRaw), 104 / hVal);
      const pb = Math.max(92, bVal * scale);
      const ph = Math.max(58, hVal * scale);
      const ps = Math.max(24, Math.min(64, slantRaw * scale));
      const x0 = (vw - (pb + ps)) / 2;
      const yBottom = vh / 2 + ph / 2 + 2;
      const yTop = yBottom - ph;
      const pts = `${x0},${yBottom} ${x0 + pb},${yBottom} ${x0 + pb + ps},${yTop} ${x0 + ps},${yTop}`;
      g.appendChild(
        svgEl('polygon', {
          points: pts,
          fill: 'var(--qw-svg-fill, rgba(56, 189, 248, 0.16))',
          stroke: 'var(--qw-svg-line, #38bdf8)',
          'stroke-width': 2.3,
          'stroke-linejoin': 'round',
        }),
      );
      if (showAlt) {
        const hText = rawH !== undefined && rawH > 0 ? fmtDim(rawH, unit) : missingHText;
        drawAltitudeLine(g, x0 + ps, yTop, yBottom, 1, hText, 8, 'start');
      }
      drawDimLabel(g, x0 + pb / 2, yBottom + 20, fmtDim(figure.base ?? figure.width, unit), 'var(--qw-svg-ink-soft, #bae6fd)');
      const altAlreadyShowsHeightQ =
        showAlt &&
        (rawH === undefined || rawH <= 0) &&
        Boolean(figure.label && figure.label.includes('?') && figure.label.includes('高'));
      if (!altAlreadyShowsHeightQ) {
        drawFigureCaption(svg, vw, figure.label);
      }
      break;
    }

    case 'triangle': {
      const variant = figure.variant ?? 'acute';
      const bVal = Math.max(1, figure.base ?? figure.width ?? 10);
      const rawH = figure.height;
      const hVal = rawH !== undefined && rawH > 0 ? rawH : bVal * 0.6;
      const hText = rawH !== undefined && rawH > 0 ? fmtDim(rawH, unit) : '?';
      const pb = variant === 'obtuse' ? 148 : 196;
      const ph = Math.max(70, Math.min(108, hVal * (pb / bVal)));
      const yBottom = vh / 2 + ph / 2 + 6;
      const yTop = yBottom - ph;

      if (variant === 'right') {
        const x0 = (vw - pb) / 2 + 8;
        const pts = `${x0},${yBottom} ${x0 + pb},${yBottom} ${x0},${yTop}`;
        g.appendChild(
          svgEl('polygon', {
            points: pts,
            fill: 'var(--qw-svg-fill, rgba(56, 189, 248, 0.16))',
            stroke: 'var(--qw-svg-line, #38bdf8)',
            'stroke-width': 2.3,
            'stroke-linejoin': 'round',
          }),
        );
        drawRightAngleMark(g, x0, yBottom, 1, -1, 9);
        drawDimLabel(g, x0 - 10, (yTop + yBottom) / 2, hText, 'var(--qw-svg-alt-ink, #fde68a)', 'end');
        drawDimLabel(g, x0 + pb / 2, yBottom + 20, fmtDim(figure.base ?? figure.width, unit), 'var(--qw-svg-ink-soft, #bae6fd)');
      } else if (variant === 'obtuse') {
        const ext = 58;
        const xBaseStart = (vw - (pb + ext)) / 2 + ext;
        const xBaseEnd = xBaseStart + pb;
        const xApex = xBaseStart - ext;
        // Extended dashed base line to foot of altitude
        g.appendChild(
          svgEl('line', {
            x1: xApex,
            y1: yBottom,
            x2: xBaseStart,
            y2: yBottom,
            stroke: 'var(--qw-svg-axis, rgba(186, 230, 253, 0.65))',
            'stroke-width': 1.6,
            'stroke-dasharray': '5 4',
          }),
        );
        const pts = `${xBaseStart},${yBottom} ${xBaseEnd},${yBottom} ${xApex},${yTop}`;
        g.appendChild(
          svgEl('polygon', {
            points: pts,
            fill: 'var(--qw-svg-fill, rgba(56, 189, 248, 0.16))',
            stroke: 'var(--qw-svg-line, #38bdf8)',
            'stroke-width': 2.3,
            'stroke-linejoin': 'round',
          }),
        );
        if (showAlt) {
          drawAltitudeLine(g, xApex, yTop, yBottom, 1, hText, -8, 'end');
        }
        drawDimLabel(g, (xBaseStart + xBaseEnd) / 2, yBottom + 20, fmtDim(figure.base ?? figure.width, unit), 'var(--qw-svg-ink-soft, #bae6fd)');
      } else {
        const x0 = (vw - pb) / 2;
        const xApex = x0 + pb * 0.36;
        const pts = `${x0},${yBottom} ${x0 + pb},${yBottom} ${xApex},${yTop}`;
        g.appendChild(
          svgEl('polygon', {
            points: pts,
            fill: 'var(--qw-svg-fill, rgba(56, 189, 248, 0.16))',
            stroke: 'var(--qw-svg-line, #38bdf8)',
            'stroke-width': 2.3,
            'stroke-linejoin': 'round',
          }),
        );
        if (showAlt) {
          drawAltitudeLine(g, xApex, yTop, yBottom, 1, hText, 8, 'start');
        }
        drawDimLabel(g, x0 + pb / 2, yBottom + 20, fmtDim(figure.base ?? figure.width, unit), 'var(--qw-svg-ink-soft, #bae6fd)');
      }
      drawFigureCaption(svg, vw, figure.label);
      break;
    }

    case 'trapezoid': {
      const topVal = Math.max(1, figure.top ?? 6);
      const botVal = Math.max(1, figure.bottom ?? figure.base ?? 12);
      const maxSpan = Math.max(topVal, botVal);
      const rawH = figure.height;
      const hVal = rawH !== undefined && rawH > 0 ? rawH : maxSpan * 0.48;
      const scale = Math.min(230 / maxSpan, 102 / hVal);
      const pTop = Math.max(48, topVal * scale);
      const pBot = Math.max(70, botVal * scale);
      const pH = Math.max(60, Math.min(104, hVal * scale));
      const cx = vw / 2 - 4;
      const yBot = vh / 2 + pH / 2 + 6;
      const yTop = yBot - pH;
      const tL = cx - pTop / 2;
      const tR = cx + pTop / 2;
      const bL = cx - pBot / 2;
      const bR = cx + pBot / 2;
      g.appendChild(
        svgEl('polygon', {
          points: `${bL},${yBot} ${bR},${yBot} ${tR},${yTop} ${tL},${yTop}`,
          fill: 'var(--qw-svg-fill, rgba(56, 189, 248, 0.16))',
          stroke: 'var(--qw-svg-line, #38bdf8)',
          'stroke-width': 2.3,
          'stroke-linejoin': 'round',
        }),
      );
      if (showAlt) {
        const altX = Math.max(bL + 22, tL);
        const hText = rawH !== undefined && rawH > 0 ? fmtDim(rawH, unit) : missingHText;
        drawAltitudeLine(g, altX, yTop, yBot, 1, hText, 8, 'start');
      }
      drawDimLabel(g, cx, yTop - 10, fmtDim(figure.top, unit), 'var(--qw-svg-ink-soft, #bae6fd)');
      drawDimLabel(g, cx, yBot + 20, fmtDim(figure.bottom ?? figure.base, unit), 'var(--qw-svg-ink-soft, #bae6fd)');
      drawFigureCaption(svg, vw, figure.label);
      break;
    }

    case 'composite_L': {
      let w1 = Math.max(1, figure.w1 ?? (figure.width ? figure.width * 0.45 : 4));
      let h1 = Math.max(1, figure.h1 ?? (figure.height ?? 10));
      let w2 = Math.max(1, figure.w2 ?? (figure.width ? figure.width * 0.55 : 6));
      let h2 = Math.max(1, figure.h2 ?? h1 * 0.45);
      // Ensure clear L-step visually (tall arm left or right)
      const leftTaller = h1 >= h2;
      const totalW = w1 + w2;
      const maxH = Math.max(h1, h2);
      const scale = Math.min(220 / totalW, 108 / maxH);
      const pw1 = Math.max(38, w1 * scale);
      const pw2 = Math.max(42, w2 * scale);
      const ph1 = Math.max(38, h1 * scale);
      const ph2 = Math.max(38, h2 * scale);
      const x0 = (vw - (pw1 + pw2)) / 2;
      const yBot = vh / 2 + Math.max(ph1, ph2) / 2 + 6;

      if (leftTaller) {
        const yLeftTop = yBot - ph1;
        const yRightTop = yBot - ph2;
        const xSplit = x0 + pw1;
        // Left shaded region + right lightly amber region
        g.appendChild(
          svgEl('rect', {
            x: x0,
            y: yLeftTop,
            width: pw1,
            height: ph1,
            fill: 'var(--qw-svg-fill, rgba(56, 189, 248, 0.16))',
          }),
        );
        g.appendChild(
          svgEl('rect', {
            x: xSplit,
            y: yRightTop,
            width: pw2,
            height: ph2,
            fill: 'var(--qw-svg-alt-fill, rgba(251, 191, 36, 0.12))',
          }),
        );
        // Outer L outline
        const d = [
          `M ${x0} ${yLeftTop}`,
          `L ${xSplit} ${yLeftTop}`,
          `L ${xSplit} ${yRightTop}`,
          `L ${xSplit + pw2} ${yRightTop}`,
          `L ${xSplit + pw2} ${yBot}`,
          `L ${x0} ${yBot}`,
          'Z',
        ].join(' ');
        g.appendChild(
          svgEl('path', {
            d,
            fill: 'none',
            stroke: 'var(--qw-svg-line, #38bdf8)',
            'stroke-width': 2.3,
            'stroke-linejoin': 'round',
          }),
        );
        // Dashed split line
        g.appendChild(
          svgEl('line', {
            x1: xSplit,
            y1: yRightTop,
            x2: xSplit,
            y2: yBot,
            stroke: 'var(--qw-svg-alt, #fbbf24)',
            'stroke-width': 1.7,
            'stroke-dasharray': '5 4',
          }),
        );
        drawDimLabel(g, x0 + pw1 / 2, yLeftTop - 10, fmtDim(figure.w1 ?? w1, unit), 'var(--qw-svg-ink-soft, #bae6fd)');
        drawDimLabel(g, x0 - 8, yLeftTop + ph1 / 2, fmtDim(figure.h1 ?? h1, unit), 'var(--qw-svg-ink-soft, #bae6fd)', 'end');
        drawDimLabel(g, xSplit + pw2 / 2, yBot + 20, fmtDim(figure.w2 ?? w2, unit), 'var(--qw-svg-alt-ink, #fde68a)');
        drawDimLabel(g, xSplit + pw2 + 8, yRightTop + ph2 / 2, fmtDim(figure.h2 ?? h2, unit), 'var(--qw-svg-alt-ink, #fde68a)', 'start');
      } else {
        const yLeftTop = yBot - ph1;
        const yRightTop = yBot - ph2;
        const xSplit = x0 + pw1;
        g.appendChild(
          svgEl('rect', {
            x: x0,
            y: yLeftTop,
            width: pw1,
            height: ph1,
            fill: 'var(--qw-svg-alt-fill, rgba(251, 191, 36, 0.12))',
          }),
        );
        g.appendChild(
          svgEl('rect', {
            x: xSplit,
            y: yRightTop,
            width: pw2,
            height: ph2,
            fill: 'var(--qw-svg-fill, rgba(56, 189, 248, 0.16))',
          }),
        );
        const d = [
          `M ${x0} ${yLeftTop}`,
          `L ${xSplit} ${yLeftTop}`,
          `L ${xSplit} ${yRightTop}`,
          `L ${xSplit + pw2} ${yRightTop}`,
          `L ${xSplit + pw2} ${yBot}`,
          `L ${x0} ${yBot}`,
          'Z',
        ].join(' ');
        g.appendChild(
          svgEl('path', {
            d,
            fill: 'none',
            stroke: 'var(--qw-svg-line, #38bdf8)',
            'stroke-width': 2.3,
            'stroke-linejoin': 'round',
          }),
        );
        g.appendChild(
          svgEl('line', {
            x1: xSplit,
            y1: yLeftTop,
            x2: xSplit,
            y2: yBot,
            stroke: 'var(--qw-svg-alt, #fbbf24)',
            'stroke-width': 1.7,
            'stroke-dasharray': '5 4',
          }),
        );
        drawDimLabel(g, x0 + pw1 / 2, yBot + 20, fmtDim(figure.w1 ?? w1, unit), 'var(--qw-svg-alt-ink, #fde68a)');
        drawDimLabel(g, x0 - 8, yLeftTop + ph1 / 2, fmtDim(figure.h1 ?? h1, unit), 'var(--qw-svg-alt-ink, #fde68a)', 'end');
        drawDimLabel(g, xSplit + pw2 / 2, yRightTop - 10, fmtDim(figure.w2 ?? w2, unit), 'var(--qw-svg-ink-soft, #bae6fd)');
        drawDimLabel(g, xSplit + pw2 + 8, yRightTop + ph2 / 2, fmtDim(figure.h2 ?? h2, unit), 'var(--qw-svg-ink-soft, #bae6fd)', 'start');
      }
      drawFigureCaption(svg, vw, figure.label);
      break;
    }

    case 'shaded_rect_triangle': {
      const rw = Math.max(1, figure.width ?? 12);
      const rh = Math.max(1, figure.height ?? 8);
      const cb = Math.min(rw, Math.max(0.5, figure.cutBase ?? rw * 0.55));
      const ch = Math.min(rh, Math.max(0.5, figure.cutHeight ?? rh * 0.8));
      const scale = Math.min(226 / rw, 108 / rh);
      const pw = Math.max(110, rw * scale);
      const ph = Math.max(72, rh * scale);
      const x0 = (vw - pw) / 2 - 4;
      const y0 = (vh - ph) / 2 + 2;

      const hatchId = nextSvgId('hatch');
      const defs = svg.querySelector('defs') ?? svgEl('defs');
      if (!defs.parentNode) svg.prepend(defs);
      const hatch = svgEl('pattern', {
        id: hatchId,
        width: 8,
        height: 8,
        patternTransform: 'rotate(45 0 0)',
        patternUnits: 'userSpaceOnUse',
      });
      hatch.appendChild(
        svgEl('line', {
          x1: 0,
          y1: 0,
          x2: 0,
          y2: 8,
          stroke: 'var(--qw-svg-line-soft, rgba(56, 189, 248, 0.52))',
          'stroke-width': 2,
        }),
      );
      defs.appendChild(hatch);

      // Shaded outer rectangle
      g.appendChild(
        svgEl('rect', {
          x: x0,
          y: y0,
          width: pw,
          height: ph,
          fill: 'var(--qw-svg-fill-strong, rgba(56, 189, 248, 0.22))',
        }),
      );
      g.appendChild(
        svgEl('rect', {
          x: x0,
          y: y0,
          width: pw,
          height: ph,
          fill: `url(#${hatchId})`,
          stroke: 'var(--qw-svg-line, #38bdf8)',
          'stroke-width': 2.3,
        }),
      );

      // Cutout triangle along bottom edge
      const pcb = Math.max(36, (cb / rw) * pw);
      const pch = Math.max(28, (ch / rh) * ph);
      const triStart = x0 + (pw - pcb) / 2;
      const triEnd = triStart + pcb;
      const triApexX = triStart + pcb / 2;
      const triApexY = y0 + ph - pch;
      g.appendChild(
        svgEl('polygon', {
          points: `${triStart},${y0 + ph} ${triEnd},${y0 + ph} ${triApexX},${triApexY}`,
          fill: 'var(--qw-svg-bg, #0b1524)',
          stroke: 'var(--qw-svg-alt, #fbbf24)',
          'stroke-width': 2,
          'stroke-linejoin': 'round',
        }),
      );
      drawAltitudeLine(g, triApexX, triApexY, y0 + ph, 1, fmtDim(figure.cutHeight, unit, '?'), 6, 'start');
      drawDimLabel(g, x0 + pw / 2, y0 - 10, fmtDim(figure.width, unit), 'var(--qw-svg-ink-soft, #bae6fd)');
      drawDimLabel(g, x0 - 8, y0 + ph / 2, fmtDim(figure.height, unit), 'var(--qw-svg-ink-soft, #bae6fd)', 'end');
      drawDimLabel(g, triApexX, y0 + ph + 19, `底 ${fmtDim(figure.cutBase, unit)}`, 'var(--qw-svg-alt-ink, #fde68a)');
      drawFigureCaption(svg, vw, figure.label);
      break;
    }

    case 'grid_shape': {
      const pts = figure.points ?? [];
      const maxPtX = pts.reduce((m, p) => Math.max(m, p[0]), 0);
      const maxPtY = pts.reduce((m, p) => Math.max(m, p[1]), 0);
      const cols = Math.max(4, Math.min(18, Math.round(figure.cols ?? Math.max(8, maxPtX + 2))));
      const rows = Math.max(3, Math.min(12, Math.round(figure.rows ?? Math.max(5, maxPtY + 1))));
      const cell = Math.min(300 / cols, 132 / rows);
      const gx0 = (vw - cols * cell) / 2;
      const gy0 = (vh - rows * cell) / 2 - 4;

      for (let c = 0; c <= cols; c++) {
        g.appendChild(
          svgEl('line', {
            x1: gx0 + c * cell,
            y1: gy0,
            x2: gx0 + c * cell,
            y2: gy0 + rows * cell,
            stroke: 'var(--qw-svg-grid, rgba(148, 163, 184, 0.28))',
            'stroke-width': c === 0 || c === cols ? 1.4 : 0.9,
          }),
        );
      }
      for (let r = 0; r <= rows; r++) {
        g.appendChild(
          svgEl('line', {
            x1: gx0,
            y1: gy0 + r * cell,
            x2: gx0 + cols * cell,
            y2: gy0 + r * cell,
            stroke: 'var(--qw-svg-grid, rgba(148, 163, 184, 0.28))',
            'stroke-width': r === 0 || r === rows ? 1.4 : 0.9,
          }),
        );
      }

      if (pts.length > 0) {
        const mapped = pts.map(([px, py]) => `${gx0 + px * cell},${gy0 + py * cell}`).join(' ');
        if (pts.length >= 3) {
          g.appendChild(
            svgEl('polygon', {
              points: mapped,
              fill: resolveShadeFill(figure.shade, 'var(--qw-svg-fill-strong, rgba(56, 189, 248, 0.34))'),
              stroke: 'var(--qw-svg-line, #38bdf8)',
              'stroke-width': 2.2,
              'stroke-linejoin': 'round',
            }),
          );
        } else {
          g.appendChild(
            svgEl('polyline', {
              points: mapped,
              fill: 'none',
              stroke: 'var(--qw-svg-line, #38bdf8)',
              'stroke-width': 2.2,
            }),
          );
        }
        for (const [px, py] of pts) {
          g.appendChild(
            svgEl('circle', {
              cx: gx0 + px * cell,
              cy: gy0 + py * cell,
              r: 3.6,
              fill: 'var(--qw-svg-line, #38bdf8)',
              stroke: 'var(--qw-svg-dot-stroke, #f8fafc)',
              'stroke-width': 1.2,
            }),
          );
        }
      }
      // 1cm scale bracket
      const sy = gy0 + rows * cell + 10;
      g.appendChild(
        svgEl('path', {
          d: `M ${gx0} ${sy - 3} L ${gx0} ${sy + 2} L ${gx0 + cell} ${sy + 2} L ${gx0 + cell} ${sy - 3}`,
          fill: 'none',
          stroke: 'var(--qw-svg-alt, #fbbf24)',
          'stroke-width': 1.4,
        }),
      );
      g.appendChild(
        svgEl(
          'text',
          {
            x: gx0 + cell + 6,
            y: sy + 5,
            fill: 'var(--qw-svg-alt-ink, #fde68a)',
            'font-size': 11,
            'font-weight': 700,
          },
          `1 格 = 1 ${unit || 'cm'}`,
        ),
      );
      drawFigureCaption(svg, vw, figure.label);
      break;
    }

    case 'fraction_bar': {
      const den = Math.max(1, Math.min(24, Math.round(figure.den ?? 4)));
      const num = Math.max(0, Math.min(den, Math.round(figure.num ?? 1)));
      const bw = 316;
      const bh = 44;
      const x0 = (vw - bw) / 2;
      const y0 = figure.showFractionLbl ? 20 : (vh - bh) / 2;
      const segW = bw / den;

      for (let i = 0; i < den; i++) {
        const filled = i < num;
        g.appendChild(
          svgEl('rect', {
            x: x0 + i * segW,
            y: y0,
            width: segW,
            height: bh,
            fill: filled
              ? resolveShadeFill(figure.shade, 'var(--qw-svg-frac-fill, rgba(56, 189, 248, 0.72))')
              : 'var(--qw-svg-cell-empty, rgba(15, 23, 42, 0.9))',
            stroke: 'var(--qw-svg-cell-border, #e0f2fe)',
            'stroke-width': 1.4,
          }),
        );
      }
      g.appendChild(
        svgEl('rect', {
          x: x0,
          y: y0,
          width: bw,
          height: bh,
          fill: 'none',
          stroke: 'var(--qw-svg-line, #38bdf8)',
          'stroke-width': 2.2,
        }),
      );
      if (figure.showFractionLbl === true) {
        drawDimLabel(g, vw / 2, y0 + bh + 20, `${num} / ${den}`, 'var(--qw-svg-alt-ink, #fde68a)', 'middle', 14);
      }
      drawFigureCaption(svg, vw, figure.label);
      break;
    }

    case 'fraction_circle': {
      const den = Math.max(1, Math.min(24, Math.round(figure.den ?? 4)));
      const num = Math.max(0, Math.min(den, Math.round(figure.num ?? 1)));
      const cx = vw / 2;
      const cy = figure.showFractionLbl ? 76 : vh / 2;
      const r = 56;
      // Base circle
      g.appendChild(
        svgEl('circle', {
          cx,
          cy,
          r,
          fill: 'var(--qw-svg-cell-empty, rgba(15, 23, 42, 0.9))',
          stroke: 'var(--qw-svg-line, #38bdf8)',
          'stroke-width': 2.2,
        }),
      );
      if (num >= den) {
        g.appendChild(
          svgEl('circle', {
            cx,
            cy,
            r: r - 1,
            fill: resolveShadeFill(figure.shade, 'var(--qw-svg-frac-fill, rgba(56, 189, 248, 0.72))'),
          }),
        );
      } else if (num > 0) {
        for (let i = 0; i < num; i++) {
          const a0 = -Math.PI / 2 + (i * 2 * Math.PI) / den;
          const a1 = -Math.PI / 2 + ((i + 1) * 2 * Math.PI) / den;
          const x1 = cx + r * Math.cos(a0);
          const y1 = cy + r * Math.sin(a0);
          const x2 = cx + r * Math.cos(a1);
          const y2 = cy + r * Math.sin(a1);
          const largeArc = a1 - a0 > Math.PI ? 1 : 0;
          const d = `M ${cx} ${cy} L ${x1} ${y1} A ${r} ${r} 0 ${largeArc} 1 ${x2} ${y2} Z`;
          g.appendChild(
            svgEl('path', {
              d,
              fill: resolveShadeFill(figure.shade, 'var(--qw-svg-frac-fill, rgba(56, 189, 248, 0.72))'),
              stroke: 'none',
            }),
          );
        }
      }
      // Radial dividers
      if (den > 1) {
        for (let i = 0; i < den; i++) {
          const a = -Math.PI / 2 + (i * 2 * Math.PI) / den;
          g.appendChild(
            svgEl('line', {
              x1: cx,
              y1: cy,
              x2: cx + r * Math.cos(a),
              y2: cy + r * Math.sin(a),
              stroke: 'var(--qw-svg-cell-border, #e0f2fe)',
              'stroke-width': 1.4,
            }),
          );
        }
      }
      g.appendChild(
        svgEl('circle', {
          cx,
          cy,
          r,
          fill: 'none',
          stroke: 'var(--qw-svg-line, #38bdf8)',
          'stroke-width': 2.2,
        }),
      );
      if (figure.showFractionLbl === true) {
        drawDimLabel(g, cx, cy + r + 20, `${num} / ${den}`, 'var(--qw-svg-alt-ink, #fde68a)', 'middle', 14);
      }
      drawFigureCaption(svg, vw, figure.label);
      break;
    }

    case 'cuboid': {
      const lVal = Math.max(1, figure.length ?? 6);
      const wVal = Math.max(1, figure.width ?? 4);
      const hVal = Math.max(1, figure.height ?? 3);
      const openTop = figure.openTop === true;

      // Clean oblique isometric projection scaled to fit viewport with room for dimension labels
      const rawDx = wVal * 0.62;
      const rawDy = wVal * 0.36;
      const totalRawW = lVal + rawDx;
      const totalRawH = hVal + rawDy;
      const scale = Math.min(210 / totalRawW, 108 / totalRawH);
      const pl = Math.max(82, lVal * scale);
      const ph = Math.max(46, hVal * scale);
      const dx = Math.max(28, Math.min(64, rawDx * scale));
      const dy = Math.max(18, Math.min(40, rawDy * scale));

      const x0 = (vw - (pl + dx)) / 2 - 6;
      const yBottom = vh / 2 + (ph + dy) / 2 - 4;
      const yTop = yBottom - ph;

      // Front face corners: FLB, FRB, FRT, FLT
      const flb: [number, number] = [x0, yBottom];
      const frb: [number, number] = [x0 + pl, yBottom];
      const frt: [number, number] = [x0 + pl, yTop];
      const flt: [number, number] = [x0, yTop];
      // Back face corners shifted by (+dx, -dy)
      const blb: [number, number] = [x0 + dx, yBottom - dy];
      const brb: [number, number] = [x0 + pl + dx, yBottom - dy];
      const brt: [number, number] = [x0 + pl + dx, yTop - dy];
      const blt: [number, number] = [x0 + dx, yTop - dy];
      const pStr = (pts: [number, number][]) => pts.map(([px, py]) => `${px.toFixed(1)},${py.toFixed(1)}`).join(' ');

      // Hidden back edges (dashed)
      for (const [p1, p2] of [
        [flb, blb],
        [blb, brb],
        [blb, blt],
      ] as [[number, number], [number, number]][]) {
        g.appendChild(
          svgEl('line', {
            x1: p1[0],
            y1: p1[1],
            x2: p2[0],
            y2: p2[1],
            stroke: 'var(--qw-svg-src-stroke, rgba(148, 163, 184, 0.5))',
            'stroke-width': 1.3,
            'stroke-dasharray': '4 4',
          }),
        );
      }

      // Front face
      g.appendChild(
        svgEl('polygon', {
          points: pStr([flb, frb, frt, flt]),
          fill: 'var(--qw-svg-fill, rgba(56, 189, 248, 0.16))',
          stroke: 'var(--qw-svg-line, #38bdf8)',
          'stroke-width': 2.2,
          'stroke-linejoin': 'round',
        }),
      );
      // Right face
      g.appendChild(
        svgEl('polygon', {
          points: pStr([frb, brb, brt, frt]),
          fill: 'var(--qw-svg-fill-strong, rgba(14, 165, 233, 0.28))',
          stroke: 'var(--qw-svg-line, #38bdf8)',
          'stroke-width': 2.2,
          'stroke-linejoin': 'round',
        }),
      );
      // Top face (dashed amber + "无盖" label when openTop === true)
      g.appendChild(
        svgEl('polygon', {
          points: pStr([flt, frt, brt, blt]),
          fill: openTop ? 'var(--qw-svg-alt-fill, rgba(251, 191, 36, 0.08))' : 'var(--qw-svg-fill-strong, rgba(125, 211, 252, 0.26))',
          stroke: openTop ? 'var(--qw-svg-alt, #fbbf24)' : 'var(--qw-svg-line-soft, #7dd3fc)',
          'stroke-width': openTop ? 1.8 : 2.1,
          'stroke-dasharray': openTop ? '5 4' : 'none',
          'stroke-linejoin': 'round',
        }),
      );
      if (openTop) {
        const tcx = (flt[0] + frt[0] + brt[0] + blt[0]) / 4;
        const tcy = (flt[1] + frt[1] + brt[1] + blt[1]) / 4;
        g.appendChild(
          svgEl(
            'text',
            {
              x: tcx,
              y: tcy + 4,
              fill: 'var(--qw-svg-alt-ink, #fde68a)',
              'font-size': 11.5,
              'font-weight': 800,
              'text-anchor': 'middle',
            },
            '无盖',
          ),
        );
      }

      // Dimension labels: 长 / 宽 / 高
      drawDimLabel(g, (flb[0] + frb[0]) / 2, yBottom + 19, `长 ${fmtDim(figure.length, unit)}`, 'var(--qw-svg-ink-soft, #bae6fd)', 'middle', 12);
      drawDimLabel(
        g,
        (frb[0] + brb[0]) / 2 + 8,
        (frb[1] + brb[1]) / 2 + 12,
        `宽 ${fmtDim(figure.width, unit)}`,
        'var(--qw-svg-line-soft, #7dd3fc)',
        'start',
        11.5,
      );
      drawDimLabel(
        g,
        brt[0] + 10,
        (brt[1] + brb[1]) / 2,
        `高 ${fmtDim(figure.height, unit)}`,
        'var(--qw-svg-alt-ink, #fde68a)',
        'start',
        12,
      );
      drawFigureCaption(svg, vw, figure.label);
      break;
    }

    case 'compass_direction': {
      const cx = vw / 2;
      const cy = vh / 2 + 4;
      const radius = 68;
      const quad = (figure.quadrant || 'NE').toUpperCase();
      const angleDeg = Math.max(1, Math.min(89, figure.angleDeg ?? 30));
      const rad = (angleDeg * Math.PI) / 180;

      // Outer subtle compass ring
      g.appendChild(
        svgEl('circle', {
          cx,
          cy,
          r: radius,
          fill: 'var(--qw-svg-label-bg, rgba(15, 23, 42, 0.55))',
          stroke: 'var(--qw-svg-grid, rgba(148, 163, 184, 0.3))',
          'stroke-width': 1.2,
          'stroke-dasharray': '3 4',
        }),
      );

      // Cardinal axes (E-W & N-S)
      g.appendChild(
        svgEl('line', { x1: cx - radius - 14, y1: cy, x2: cx + radius + 14, y2: cy, stroke: 'var(--qw-svg-axis, rgba(148, 163, 184, 0.65))', 'stroke-width': 1.4 }),
      );
      g.appendChild(
        svgEl('line', { x1: cx, y1: cy - radius - 14, x2: cx, y2: cy + radius + 14, stroke: 'var(--qw-svg-axis, rgba(148, 163, 184, 0.65))', 'stroke-width': 1.4 }),
      );
      // North arrow tip
      g.appendChild(
        svgEl('polygon', {
          points: `${cx},${cy - radius - 19} ${cx - 4.5},${cy - radius - 10} ${cx + 4.5},${cy - radius - 10}`,
          fill: 'var(--qw-svg-line, #38bdf8)',
        }),
      );
      const cardLbls: [number, number, string, string][] = [
        [cx, cy - radius - 22, '北 (N)', 'var(--qw-svg-line-soft, #7dd3fc)'],
        [cx, cy + radius + 25, '南 (S)', 'var(--qw-svg-ink-muted, #cbd5e1)'],
        [cx + radius + 28, cy + 4, '东 (E)', 'var(--qw-svg-ink-muted, #cbd5e1)'],
        [cx - radius - 28, cy + 4, '西 (W)', 'var(--qw-svg-ink-muted, #cbd5e1)'],
      ];
      for (const [lx, ly, txt, col] of cardLbls) {
        g.appendChild(
          svgEl('text', { x: lx, y: ly, fill: col, 'font-size': 11.5, 'font-weight': 800, 'text-anchor': 'middle' }, txt),
        );
      }

      // Compute ray direction measured from North (NE/NW) or South (SE/SW)
      const isNorth = quad === 'NE' || quad === 'NW';
      const isEast = quad === 'NE' || quad === 'SE';
      const dirX = (isEast ? 1 : -1) * Math.sin(rad);
      const dirY = (isNorth ? -1 : 1) * Math.cos(rad);
      const rayLen = radius - 6;
      const tx = cx + dirX * rayLen;
      const ty = cy + dirY * rayLen;

      // Angle arc from vertical axis (North or South) to the ray
      const arcR = 27;
      const ax0 = cx;
      const ay0 = cy + (isNorth ? -arcR : arcR);
      const ax1 = cx + dirX * arcR;
      const ay1 = cy + dirY * arcR;
      const sweep = (isNorth && isEast) || (!isNorth && !isEast) ? 1 : 0;
      g.appendChild(
        svgEl('path', {
          d: `M ${ax0.toFixed(1)} ${ay0.toFixed(1)} A ${arcR} ${arcR} 0 0 ${sweep} ${ax1.toFixed(1)} ${ay1.toFixed(1)}`,
          fill: 'none',
          stroke: 'var(--qw-svg-alt, #fbbf24)',
          'stroke-width': 2,
        }),
      );
      const midRad = rad / 2;
      const lblR = arcR + 14;
      const angLblX = cx + (isEast ? 1 : -1) * Math.sin(midRad) * lblR;
      const angLblY = cy + (isNorth ? -1 : 1) * Math.cos(midRad) * lblR + 4;
      g.appendChild(
        svgEl('text', { x: angLblX, y: angLblY, fill: 'var(--qw-svg-alt-ink, #fde68a)', 'font-size': 11, 'font-weight': 800, 'text-anchor': 'middle' }, `${fmtNum(angleDeg)}°`),
      );

      // Dashed direction ray
      g.appendChild(
        svgEl('line', {
          x1: cx,
          y1: cy,
          x2: tx,
          y2: ty,
          stroke: 'var(--qw-svg-line, #38bdf8)',
          'stroke-width': 2.2,
          'stroke-dasharray': '5 3',
        }),
      );

      // Center origin node + fromLabel
      g.appendChild(svgEl('circle', { cx, cy, r: 4.5, fill: 'var(--qw-svg-dot-stroke, #f8fafc)', stroke: 'var(--qw-svg-line, #38bdf8)', 'stroke-width': 1.8 }));
      if (figure.fromLabel) {
        drawDimLabel(g, cx + (isEast ? -10 : 10), cy + (isNorth ? 18 : -10), figure.fromLabel, 'var(--qw-svg-ink, #e2e8f0)', isEast ? 'end' : 'start', 11.5);
      }

      // Destination pin + toLabel
      g.appendChild(svgEl('circle', { cx: tx, cy: ty, r: 5.5, fill: 'var(--qw-svg-alt, #fbbf24)', stroke: 'var(--qw-svg-bg, #0f172a)', 'stroke-width': 1.5 }));
      if (figure.toLabel) {
        const toOffX = isEast ? 10 : -10;
        const toOffY = isNorth ? -8 : 14;
        drawDimLabel(g, tx + toOffX, ty + toOffY, figure.toLabel, 'var(--qw-svg-alt-ink, #fde68a)', isEast ? 'start' : 'end', 11.5);
      }

      // Distance badge (top-left pill so it never overlaps ray)
      if (figure.distanceLabel) {
        const distW = Math.max(58, figure.distanceLabel.length * 8 + 18);
        g.appendChild(
          svgEl('rect', {
            x: 10,
            y: 10,
            width: distW,
            height: 22,
            rx: 4,
            fill: 'var(--qw-svg-label-bg, rgba(15, 23, 42, 0.92))',
            stroke: 'var(--qw-svg-line-soft, rgba(56, 189, 248, 0.55))',
            'stroke-width': 1,
          }),
        );
        g.appendChild(
          svgEl(
            'text',
            { x: 10 + distW / 2, y: 25, fill: 'var(--qw-svg-ink-soft, #bae6fd)', 'font-size': 11, 'font-weight': 700, 'text-anchor': 'middle' },
            figure.distanceLabel,
          ),
        );
      }
      drawFigureCaption(svg, vw, figure.label);
      break;
    }

    case 'double_bar_chart': {
      const cats = figure.categories ?? [];
      const sA = figure.seriesA ?? [];
      const sB = figure.seriesB ?? [];
      const n = Math.max(1, cats.length);
      const safeBarVal = (v: number | undefined): number =>
        v !== undefined && Number.isFinite(v) && v >= 0 ? v : 0;
      const finiteVals = [...sA, ...sB].map((v) => safeBarVal(v));
      const rawMax = Math.max(1, ...finiteVals);
      // Compute clean rounded Y max divisible by 4 ticks
      const stepBase = Math.pow(10, Math.floor(Math.log10(rawMax / 4 || 1)));
      const rawStep = rawMax / 4;
      const niceStep =
        rawStep <= stepBase
          ? stepBase
          : rawStep <= stepBase * 2
          ? stepBase * 2
          : rawStep <= stepBase * 5
          ? stepBase * 5
          : stepBase * 10;
      const yMax = niceStep * 4;

      const hasCaption = Boolean(figure.label && figure.label.trim());
      const padL = 42;
      const padR = 20;
      const padT = hasCaption ? 52 : 36;
      const padB = 34;
      const plotW = vw - padL - padR;
      const plotH = vh - padT - padB;
      const baseY = padT + plotH;

      // Legend positioned cleanly below top-right caption pill when caption is present
      const legendY = hasCaption ? 30 : 12;
      const nameA = figure.seriesAName || 'A组';
      const nameB = figure.seriesBName || 'B组';
      const legendItems: [number, string, string][] = [
        [padL, 'var(--qw-svg-line, #38bdf8)', nameA],
        [padL + Math.max(70, Math.min(180, nameA.length * 13 + 32)), 'var(--qw-svg-alt, #fbbf24)', nameB],
      ];
      for (const [lx, color, name] of legendItems) {
        g.appendChild(svgEl('rect', { x: lx, y: legendY, width: 11, height: 11, rx: 2, fill: color }));
        g.appendChild(
          svgEl('text', { x: lx + 16, y: legendY + 9, fill: 'var(--qw-svg-ink, #e2e8f0)', 'font-size': 11, 'font-weight': 700 }, name),
        );
      }

      // Horizontal dashed gridlines & Y ticks
      for (let t = 0; t <= 4; t++) {
        const val = niceStep * t;
        const gy = baseY - (val / yMax) * plotH;
        g.appendChild(
          svgEl('line', {
            x1: padL,
            y1: gy,
            x2: padL + plotW,
            y2: gy,
            stroke: t === 0 ? 'var(--qw-svg-axis, rgba(226, 232, 240, 0.7))' : 'var(--qw-svg-grid, rgba(148, 163, 184, 0.28))',
            'stroke-width': t === 0 ? 1.5 : 1,
            'stroke-dasharray': t === 0 ? 'none' : '4 4',
          }),
        );
        g.appendChild(
          svgEl(
            'text',
            { x: padL - 6, y: gy + 4, fill: 'var(--qw-svg-ink-muted, #cbd5e1)', 'font-size': 10.5, 'text-anchor': 'end', 'font-weight': 600 },
            fmtNum(val),
          ),
        );
      }

      // Y-axis line
      g.appendChild(
        svgEl('line', { x1: padL, y1: padT, x2: padL, y2: baseY, stroke: 'var(--qw-svg-axis, rgba(226, 232, 240, 0.7))', 'stroke-width': 1.5 }),
      );

      // Paired bars
      const groupW = plotW / n;
      const barW = Math.min(26, Math.max(10, groupW * 0.3));
      const barGap = 4;
      for (let i = 0; i < n; i++) {
        const cx = padL + groupW * i + groupW / 2;
        const vA = safeBarVal(sA[i]);
        const vB = safeBarVal(sB[i]);
        const hA = (vA / yMax) * plotH;
        const hB = (vB / yMax) * plotH;
        const xA = cx - barW - barGap / 2;
        const xB = cx + barGap / 2;

        g.appendChild(
          svgEl('rect', {
            x: xA,
            y: baseY - hA,
            width: barW,
            height: hA,
            rx: 2,
            fill: 'var(--qw-svg-bar-a, rgba(56, 189, 248, 0.85))',
            stroke: 'var(--qw-svg-line-soft, #7dd3fc)',
            'stroke-width': 1,
          }),
        );
        g.appendChild(
          svgEl(
            'text',
            { x: xA + barW / 2, y: baseY - hA - 4, fill: 'var(--qw-svg-ink-soft, #bae6fd)', 'font-size': 10, 'font-weight': 700, 'text-anchor': 'middle' },
            fmtNum(vA),
          ),
        );

        g.appendChild(
          svgEl('rect', {
            x: xB,
            y: baseY - hB,
            width: barW,
            height: hB,
            rx: 2,
            fill: 'var(--qw-svg-bar-b, rgba(251, 191, 36, 0.85))',
            stroke: 'var(--qw-svg-alt-ink, #fde68a)',
            'stroke-width': 1,
          }),
        );
        g.appendChild(
          svgEl(
            'text',
            { x: xB + barW / 2, y: baseY - hB - 4, fill: 'var(--qw-svg-alt-ink, #fde68a)', 'font-size': 10, 'font-weight': 700, 'text-anchor': 'middle' },
            fmtNum(vB),
          ),
        );

        g.appendChild(
          svgEl(
            'text',
            { x: cx, y: baseY + 17, fill: 'var(--qw-svg-ink, #e2e8f0)', 'font-size': 11, 'font-weight': 700, 'text-anchor': 'middle' },
            cats[i] ?? '',
          ),
        );
      }
      drawFigureCaption(svg, vw, figure.label);
      break;
    }

    case 'irregular_blob': {
      const pts = figure.points ?? [];
      const maxPtX = pts.reduce((m, p) => Math.max(m, p[0]), 0);
      const maxPtY = pts.reduce((m, p) => Math.max(m, p[1]), 0);
      const cols = Math.max(4, Math.min(18, Math.round(figure.cols ?? Math.max(8, maxPtX + 2))));
      const rows = Math.max(3, Math.min(12, Math.round(figure.rows ?? Math.max(6, maxPtY + 1))));
      const cell = Math.min(300 / cols, 132 / rows);
      const gx0 = (vw - cols * cell) / 2;
      const gy0 = (vh - rows * cell) / 2 - 4;

      // 先画平滑闭合不规则曲边图形，再叠细网格线方便孩子清楚数满格和半格
      if (pts.length >= 4) {
        const coords = pts.map(([px, py]) => [gx0 + px * cell, gy0 + py * cell] as const);
        const n = coords.length;
        const mid = (i: number): [number, number] => {
          const a = coords[i % n];
          const b = coords[(i + 1) % n];
          return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
        };
        const [sx, sy0] = mid(n - 1);
        let d = `M ${sx.toFixed(1)} ${sy0.toFixed(1)}`;
        for (let i = 0; i < n; i++) {
          const [cx, cy] = coords[i];
          const [mx, my] = mid(i);
          d += ` Q ${cx.toFixed(1)} ${cy.toFixed(1)} ${mx.toFixed(1)} ${my.toFixed(1)}`;
        }
        d += ' Z';
        g.appendChild(
          svgEl('path', {
            d,
            fill: resolveShadeFill(figure.shade, 'var(--qw-svg-fill-strong, rgba(56, 189, 248, 0.34))'),
            stroke: 'var(--qw-svg-line, #38bdf8)',
            'stroke-width': 2.2,
            'stroke-linejoin': 'round',
          }),
        );
      }

      for (let c = 0; c <= cols; c++) {
        g.appendChild(
          svgEl('line', {
            x1: gx0 + c * cell,
            y1: gy0,
            x2: gx0 + c * cell,
            y2: gy0 + rows * cell,
            stroke: 'var(--qw-svg-grid, rgba(148, 163, 184, 0.28))',
            'stroke-width': c === 0 || c === cols ? 1.4 : 0.9,
          }),
        );
      }
      for (let r = 0; r <= rows; r++) {
        g.appendChild(
          svgEl('line', {
            x1: gx0,
            y1: gy0 + r * cell,
            x2: gx0 + cols * cell,
            y2: gy0 + r * cell,
            stroke: 'var(--qw-svg-grid, rgba(148, 163, 184, 0.28))',
            'stroke-width': r === 0 || r === rows ? 1.4 : 0.9,
          }),
        );
      }

      const sy = gy0 + rows * cell + 10;
      g.appendChild(
        svgEl('path', {
          d: `M ${gx0} ${sy - 3} L ${gx0} ${sy + 2} L ${gx0 + cell} ${sy + 2} L ${gx0 + cell} ${sy - 3}`,
          fill: 'none',
          stroke: 'var(--qw-svg-alt, #fbbf24)',
          'stroke-width': 1.4,
        }),
      );
      g.appendChild(
        svgEl(
          'text',
          {
            x: gx0 + cell + 6,
            y: sy + 5,
            fill: 'var(--qw-svg-alt-ink, #fde68a)',
            'font-size': 11,
            'font-weight': 700,
          },
          `每格边长 1 ${unit || 'cm'}（1 格 = 1 ${unit || 'cm'}²）`,
        ),
      );
      drawFigureCaption(svg, vw, figure.label);
      break;
    }

    case 'curtain_pull': {
      const variant = figure.variant ?? 'parallel_slide';
      if (variant === 'parallel_slide') {
        const bVal = Math.max(1, figure.base ?? 12);
        const hVal = Math.max(1, figure.height ?? 8);
        const yTop = 34;
        const yBot = 144;
        const xRailL = 28;
        const xRailR = vw - 28;
        const bPx = Math.min(180, Math.max(110, (bVal / Math.max(bVal, hVal)) * 165));
        const xB = 72;
        const xC = xB + bPx;
        const xApex = Math.min(xRailR - 22, xC + 46);
        const xRefApex = xB;

        // 两条平行导轨 l1 ∥ l2
        g.appendChild(
          svgEl('line', {
            x1: xRailL,
            y1: yTop,
            x2: xRailR,
            y2: yTop,
            stroke: 'var(--qw-svg-axis, rgba(186,230,253,0.72))',
            'stroke-width': 1.5,
            'stroke-dasharray': '6 4',
          }),
        );
        g.appendChild(
          svgEl('line', {
            x1: xRailL,
            y1: yBot,
            x2: xRailR,
            y2: yBot,
            stroke: 'var(--qw-svg-axis, rgba(186,230,253,0.72))',
            'stroke-width': 1.5,
          }),
        );
        g.appendChild(
          svgEl('text', { x: xRailL + 2, y: yTop - 7, fill: 'var(--qw-svg-ink-muted, #cbd5e1)', 'font-size': 10.5, 'font-weight': 700 }, 'l₁ ∥ l₂（顶边导轨）'),
        );

        // 虚线示意拉动后的直角位置
        g.appendChild(
          svgEl('polygon', {
            points: `${xB},${yBot} ${xC},${yBot} ${xRefApex},${yTop}`,
            fill: 'none',
            stroke: 'var(--qw-svg-alt, #fbbf24)',
            'stroke-width': 1.4,
            'stroke-dasharray': '4 4',
          }),
        );
        // 阴影原三角形
        g.appendChild(
          svgEl('polygon', {
            points: `${xB},${yBot} ${xC},${yBot} ${xApex},${yTop}`,
            fill: 'var(--qw-svg-fill-strong, rgba(56, 189, 248, 0.34))',
            stroke: 'var(--qw-svg-line, #38bdf8)',
            'stroke-width': 2.2,
            'stroke-linejoin': 'round',
          }),
        );
        // 平行滑轨方向指示
        g.appendChild(
          svgEl('circle', { cx: xApex, cy: yTop, r: 4, fill: 'var(--qw-svg-alt, #fbbf24)', stroke: 'var(--qw-svg-bg, #0f172a)', 'stroke-width': 1.2 }),
        );
        drawAltitudeLine(g, xB, yTop, yBot, 1, fmtDim(hVal, unit), -8, 'end');
        drawDimLabel(g, (xB + xC) / 2, yBot + 20, `底 ${fmtDim(bVal, unit)}`, 'var(--qw-svg-ink-soft, #bae6fd)');
      } else if (variant === 'twin_squares_big' || variant === 'twin_squares_small') {
        const w1 = Math.max(2, figure.w1 ?? 10);
        const w2 = Math.max(2, figure.w2 ?? 6);
        const scale = Math.min(260 / (w1 + w2), 116 / Math.max(w1, w2));
        const s1 = w1 * scale;
        const s2 = w2 * scale;
        const x0 = (vw - (s1 + s2)) / 2;
        const yBot = 148;
        const y1Top = yBot - s1;
        const y2Top = yBot - s2;
        const xMid = x0 + s1;
        const xRight = xMid + s2;

        // 大正方形 & 小正方形外框
        g.appendChild(
          svgEl('rect', {
            x: x0,
            y: y1Top,
            width: s1,
            height: s1,
            fill: 'var(--qw-svg-fill, rgba(56, 189, 248, 0.16))',
            stroke: 'var(--qw-svg-line, #38bdf8)',
            'stroke-width': 2,
          }),
        );
        g.appendChild(
          svgEl('rect', {
            x: xMid,
            y: y2Top,
            width: s2,
            height: s2,
            fill: 'var(--qw-svg-alt-fill, rgba(251, 191, 36, 0.12))',
            stroke: 'var(--qw-svg-line-soft, #7dd3fc)',
            'stroke-width': 2,
          }),
        );

        if (variant === 'twin_squares_big') {
          // 两条 45° 平行对角线：BD ∥ CF，阴影 △BDF 拉窗帘成 △BDC（面积 = w1² / 2）
          g.appendChild(
            svgEl('line', {
              x1: xMid,
              y1: yBot,
              x2: xRight,
              y2: y2Top,
              stroke: 'var(--qw-svg-alt, #fbbf24)',
              'stroke-width': 1.5,
              'stroke-dasharray': '4 3',
            }),
          );
          g.appendChild(
            svgEl('polygon', {
              points: `${x0},${yBot} ${xMid},${y1Top} ${xRight},${y2Top}`,
              fill: 'var(--qw-svg-fill-strong, rgba(56, 189, 248, 0.34))',
              stroke: 'var(--qw-svg-line, #38bdf8)',
              'stroke-width': 2.2,
              'stroke-linejoin': 'round',
            }),
          );
        } else {
          // 两条 -45° 平行对角线：AC ∥ GE，阴影 △AGE 拉窗帘成 △CGE（面积 = w2² / 2）
          g.appendChild(
            svgEl('line', {
              x1: x0,
              y1: y1Top,
              x2: xMid,
              y2: yBot,
              stroke: 'var(--qw-svg-alt, #fbbf24)',
              'stroke-width': 1.5,
              'stroke-dasharray': '4 3',
            }),
          );
          g.appendChild(
            svgEl('polygon', {
              points: `${x0},${y1Top} ${xMid},${y2Top} ${xRight},${yBot}`,
              fill: 'var(--qw-svg-fill-strong, rgba(56, 189, 248, 0.34))',
              stroke: 'var(--qw-svg-line, #38bdf8)',
              'stroke-width': 2.2,
              'stroke-linejoin': 'round',
            }),
          );
        }

        drawDimLabel(g, x0 + s1 / 2, yBot + 20, fmtDim(w1, unit), 'var(--qw-svg-ink-soft, #bae6fd)');
        if (figure.label !== '小正方形边长未知') {
          drawDimLabel(g, xMid + s2 / 2, yBot + 20, fmtDim(w2, unit), 'var(--qw-svg-alt-ink, #fde68a)');
        } else {
          drawDimLabel(g, xMid + s2 / 2, yBot + 20, '?', 'var(--qw-svg-alt-ink, #fde68a)');
        }
      } else if (variant === 'trapezoid_curtain' || variant === 'trapezoid_butterfly') {
        const tVal = Math.max(2, figure.top ?? 8);
        const bVal = Math.max(2, figure.bottom ?? 14);
        const hVal = Math.max(2, figure.height ?? 6);
        const scale = Math.min(240 / Math.max(tVal, bVal), 106 / hVal);
        const pt = tVal * scale;
        const pb = bVal * scale;
        const ph = hVal * scale;
        const cx = vw / 2;
        const yTop = (vh - ph) / 2 - 4;
        const yBot = yTop + ph;
        const tl = cx - pt / 2;
        const tr = cx + pt / 2;
        const bl = cx - pb / 2;
        const br = cx + pb / 2;

        g.appendChild(
          svgEl('polygon', {
            points: `${tl},${yTop} ${tr},${yTop} ${br},${yBot} ${bl},${yBot}`,
            fill: 'var(--qw-svg-fill, rgba(56, 189, 248, 0.16))',
            stroke: 'var(--qw-svg-line, #38bdf8)',
            'stroke-width': 2,
            'stroke-linejoin': 'round',
          }),
        );

        if (variant === 'trapezoid_curtain') {
          // 梯形下底两点与顶边两点围成两块阴影三角形，拉窗帘合并为底=下底、高=h 的大三角形
          const bMid = bl + pb * 0.42;
          const tA1 = tl + pt * 0.25;
          const tA2 = tl + pt * 0.82;
          g.appendChild(
            svgEl('polygon', {
              points: `${bl},${yBot} ${bMid},${yBot} ${tA1},${yTop}`,
              fill: 'var(--qw-svg-fill-strong, rgba(56, 189, 248, 0.34))',
              stroke: 'var(--qw-svg-line, #38bdf8)',
              'stroke-width': 2,
            }),
          );
          g.appendChild(
            svgEl('polygon', {
              points: `${bMid},${yBot} ${br},${yBot} ${tA2},${yTop}`,
              fill: 'var(--qw-svg-fill-strong, rgba(56, 189, 248, 0.34))',
              stroke: 'var(--qw-svg-line, #38bdf8)',
              'stroke-width': 2,
            }),
          );
          drawAltitudeLine(g, tr + 10, yTop, yBot, -1, fmtDim(hVal, unit), 8, 'start');
        } else {
          // 梯形对角线蝴蝶模型：左右两翼阴影面积相等
          const denom = pt + pb;
          const ox = (tl * pb + br * pt) / denom;
          const oy = yTop + (ph * pt) / denom;
          g.appendChild(
            svgEl('line', { x1: tl, y1: yTop, x2: br, y2: yBot, stroke: 'var(--qw-svg-line, #38bdf8)', 'stroke-width': 1.8 }),
          );
          g.appendChild(
            svgEl('line', { x1: tr, y1: yTop, x2: bl, y2: yBot, stroke: 'var(--qw-svg-line, #38bdf8)', 'stroke-width': 1.8 }),
          );
          g.appendChild(
            svgEl('polygon', {
              points: `${tl},${yTop} ${bl},${yBot} ${ox},${oy}`,
              fill: 'var(--qw-svg-fill-strong, rgba(56, 189, 248, 0.34))',
              stroke: 'var(--qw-svg-line, #38bdf8)',
              'stroke-width': 1.8,
            }),
          );
          g.appendChild(
            svgEl('polygon', {
              points: `${tr},${yTop} ${br},${yBot} ${ox},${oy}`,
              fill: 'var(--qw-svg-alt-fill, rgba(251, 191, 36, 0.12))',
              stroke: 'var(--qw-svg-alt, #fbbf24)',
              'stroke-width': 1.8,
            }),
          );
          drawDimLabel(g, (tl + bl + ox) / 3, oy + 4, '左翼', 'var(--qw-svg-ink-soft, #bae6fd)', 'middle', 11);
          drawDimLabel(g, (tr + br + ox) / 3, oy + 4, '右翼', 'var(--qw-svg-alt-ink, #fde68a)', 'middle', 11);
        }

        drawDimLabel(g, cx, yTop - 10, fmtDim(tVal, unit), 'var(--qw-svg-ink-soft, #bae6fd)');
        drawDimLabel(g, cx, yBot + 20, fmtDim(bVal, unit), 'var(--qw-svg-ink-soft, #bae6fd)');
      } else if (variant === 'path_shift') {
        // path_shift：长方形草坪中穿过等宽斜小路（或十字小路），用拉窗帘/平移去路求草坪面积
        const wVal = Math.max(4, figure.width ?? 20);
        const hVal = Math.max(4, figure.height ?? 12);
        const pathW = Math.max(1, Math.min(wVal * 0.4, figure.cutBase ?? 2));
        const pathH = Math.max(0, Math.min(hVal * 0.4, figure.cutHeight ?? 0));
        const scale = Math.min(240 / wVal, 110 / hVal);
        const pw = wVal * scale;
        const ph = hVal * scale;
        const x0 = (vw - pw) / 2;
        const y0 = (vh - ph) / 2 - 4;
        const pWpx = Math.max(14, pathW * scale);

        g.appendChild(
          svgEl('rect', {
            x: x0,
            y: y0,
            width: pw,
            height: ph,
            fill: 'var(--qw-svg-fill-strong, rgba(56, 189, 248, 0.34))',
            stroke: 'var(--qw-svg-line, #38bdf8)',
            'stroke-width': 2.2,
          }),
        );

        if (pathH > 0) {
          // 十字小路
          const pHpx = Math.max(12, pathH * scale);
          const vx = x0 + pw * 0.44;
          const hy = y0 + ph * 0.44;
          g.appendChild(
            svgEl('rect', {
              x: vx,
              y: y0,
              width: pWpx,
              height: ph,
              fill: 'var(--qw-svg-bg, #0b1524)',
              stroke: 'var(--qw-svg-alt, #fbbf24)',
              'stroke-width': 1.5,
            }),
          );
          g.appendChild(
            svgEl('rect', {
              x: x0,
              y: hy,
              width: pw,
              height: pHpx,
              fill: 'var(--qw-svg-bg, #0b1524)',
              stroke: 'var(--qw-svg-alt, #fbbf24)',
              'stroke-width': 1.5,
            }),
          );
          drawDimLabel(g, vx + pWpx / 2, y0 + 14, `路宽 ${fmtDim(pathW, unit)}`, 'var(--qw-svg-alt-ink, #fde68a)', 'middle', 10.5);
        } else {
          // 斜穿等宽平行四边形小路
          const vxTop = x0 + pw * 0.34;
          const vxBot = x0 + pw * 0.52;
          g.appendChild(
            svgEl('polygon', {
              points: `${vxTop},${y0} ${vxTop + pWpx},${y0} ${vxBot + pWpx},${y0 + ph} ${vxBot},${y0 + ph}`,
              fill: 'var(--qw-svg-bg, #0b1524)',
              stroke: 'var(--qw-svg-alt, #fbbf24)',
              'stroke-width': 1.8,
            }),
          );
          drawDimLabel(g, vxTop + pWpx / 2, y0 - 10, `路宽 ${fmtDim(pathW, unit)}`, 'var(--qw-svg-alt-ink, #fde68a)', 'middle', 11);
        }

        drawDimLabel(g, x0 + pw / 2, y0 + ph + 20, `长 ${fmtDim(wVal, unit)}`, 'var(--qw-svg-ink-soft, #bae6fd)');
        drawDimLabel(g, x0 - 8, y0 + ph / 2, `宽 ${fmtDim(hVal, unit)}`, 'var(--qw-svg-ink-soft, #bae6fd)', 'end');
      } else if (variant === 'half_model_rect') {
        // 一半模型：长方形内任取一点 P 连接四个顶点，上下两块阴影三角形面积之和 = 整体面积一半
        const wVal = Math.max(4, figure.width ?? 16);
        const hVal = Math.max(4, figure.height ?? 10);
        const scale = Math.min(230 / wVal, 108 / hVal);
        const pw = wVal * scale;
        const ph = hVal * scale;
        const x0 = (vw - pw) / 2;
        const y0 = (vh - ph) / 2 - 4;
        const px = x0 + pw * 0.62;
        const py = y0 + ph * 0.44;

        g.appendChild(
          svgEl('rect', {
            x: x0,
            y: y0,
            width: pw,
            height: ph,
            fill: 'var(--qw-svg-fill, rgba(56, 189, 248, 0.16))',
            stroke: 'var(--qw-svg-line, #38bdf8)',
            'stroke-width': 2.2,
          }),
        );
        // 上下两块阴影三角形
        g.appendChild(
          svgEl('polygon', {
            points: `${x0},${y0} ${x0 + pw},${y0} ${px},${py}`,
            fill: 'var(--qw-svg-fill-strong, rgba(56, 189, 248, 0.34))',
            stroke: 'var(--qw-svg-line, #38bdf8)',
            'stroke-width': 1.8,
          }),
        );
        g.appendChild(
          svgEl('polygon', {
            points: `${x0},${y0 + ph} ${x0 + pw},${y0 + ph} ${px},${py}`,
            fill: 'var(--qw-svg-fill-strong, rgba(56, 189, 248, 0.34))',
            stroke: 'var(--qw-svg-line, #38bdf8)',
            'stroke-width': 1.8,
          }),
        );
        // 过 P 点的竖直高虚线辅助
        g.appendChild(
          svgEl('line', {
            x1: px,
            y1: y0,
            x2: px,
            y2: y0 + ph,
            stroke: 'var(--qw-svg-alt, #fbbf24)',
            'stroke-width': 1.4,
            'stroke-dasharray': '4 3',
          }),
        );
        g.appendChild(
          svgEl('circle', { cx: px, cy: py, r: 4, fill: 'var(--qw-svg-alt, #fbbf24)', stroke: 'var(--qw-svg-bg, #0f172a)', 'stroke-width': 1.2 }),
        );
        drawDimLabel(g, px + 14, py + 4, 'P', 'var(--qw-svg-alt-ink, #fde68a)', 'start', 12);
        drawDimLabel(g, x0 + pw / 2, y0 + ph + 20, `长 ${fmtDim(wVal, unit)}`, 'var(--qw-svg-ink-soft, #bae6fd)');
        drawDimLabel(g, x0 - 8, y0 + ph / 2, `宽 ${fmtDim(hVal, unit)}`, 'var(--qw-svg-ink-soft, #bae6fd)', 'end');
      } else if (variant === 'equal_height_ratio') {
        // 等高模型：大三角形底边被分成 w1 和 w2 两段，左侧阴影三角形与右侧空白三角形等高
        const w1 = Math.max(1, figure.w1 ?? 6);
        const w2 = Math.max(1, figure.w2 ?? 10);
        const hVal = Math.max(2, figure.height ?? 8);
        const totW = w1 + w2;
        const scale = Math.min(250 / totW, 112 / hVal);
        const p1 = w1 * scale;
        const p2 = w2 * scale;
        const ph = hVal * scale;
        const x0 = (vw - (p1 + p2)) / 2;
        const yBot = 146;
        const yTop = yBot - ph;
        const xSplit = x0 + p1;
        const xApex = x0 + (p1 + p2) * 0.42;

        // 左侧阴影三角形
        g.appendChild(
          svgEl('polygon', {
            points: `${x0},${yBot} ${xSplit},${yBot} ${xApex},${yTop}`,
            fill: 'var(--qw-svg-fill-strong, rgba(56, 189, 248, 0.34))',
            stroke: 'var(--qw-svg-line, #38bdf8)',
            'stroke-width': 2.2,
            'stroke-linejoin': 'round',
          }),
        );
        // 右侧空白三角形
        g.appendChild(
          svgEl('polygon', {
            points: `${xSplit},${yBot} ${xSplit + p2},${yBot} ${xApex},${yTop}`,
            fill: 'var(--qw-svg-alt-fill, rgba(251, 191, 36, 0.12))',
            stroke: 'var(--qw-svg-line-soft, #7dd3fc)',
            'stroke-width': 2,
            'stroke-linejoin': 'round',
          }),
        );
        g.appendChild(
          svgEl('circle', { cx: xSplit, cy: yBot, r: 3.8, fill: 'var(--qw-svg-alt, #fbbf24)', stroke: 'var(--qw-svg-bg, #0f172a)', 'stroke-width': 1.2 }),
        );
        drawDimLabel(g, x0 + p1 / 2, yBot + 20, fmtDim(w1, unit), 'var(--qw-svg-ink-soft, #bae6fd)');
        drawDimLabel(g, xSplit + p2 / 2, yBot + 20, fmtDim(w2, unit), 'var(--qw-svg-alt-ink, #fde68a)');
      }
      drawFigureCaption(svg, vw, figure.label);
      break;
    }
  }

  wrap.appendChild(svg);
  return wrap;
}

// ============================================================================
// 3. 交互几何坐标画图组件（grid_plot）
// ============================================================================

export interface GridPlotWidgetOptions {
  readonly spec: QuizGridSpec;
  readonly selectedPoints: readonly [number, number][];
  readonly correctPoints?: readonly (readonly [number, number])[];
  readonly disabled: boolean;
  readonly isResult: boolean;
  readonly onChange: (points: [number, number][]) => void;
}

const GRID_MODE_LABELS: Readonly<Record<QuizGridSpec['mode'], string>> = {
  symmetry: '轴对称描点',
  translate: '平移描点',
  triangle_area: '画三角形（选 3 个顶点）',
  parallelogram_area: '画平行四边形（选 4 个顶点）',
  trapezoid_area: '画梯形（选 4 个顶点）',
  plot_points: '网格描点',
};

export function renderGridPlotWidget(opts: GridPlotWidgetOptions): HTMLElement {
  const { spec, disabled, isResult, correctPoints, onChange } = opts;
  const cols = Math.max(2, Math.min(20, Math.round(spec.cols || 10)));
  const rows = Math.max(2, Math.min(16, Math.round(spec.rows || 6)));
  const reqCount = getRequiredPlotPointCount(spec);
  const isAreaMode =
    spec.mode === 'triangle_area' ||
    spec.mode === 'parallelogram_area' ||
    spec.mode === 'trapezoid_area';

  let currentPts: [number, number][] = opts.selectedPoints.map(([x, y]) => [x, y]);
  let noticeText = '';

  const root = dom('div', 'qw-grid-widget hub-chamfer-sm');
  const toolbar = dom('div', 'qw-grid-toolbar');
  const statusGroup = dom('div', 'qw-grid-status-group');
  const modePill = dom('span', 'qw-grid-pill', spec.promptLabel || GRID_MODE_LABELS[spec.mode]);
  const countPill = dom('span', 'qw-grid-pill is-count hub-num');
  statusGroup.append(modePill, countPill);

  if (spec.targetArea !== undefined && spec.targetArea > 0) {
    statusGroup.appendChild(
      dom('span', 'qw-grid-pill is-target hub-num', `目标面积 ${fmtNum(spec.targetArea)} 格²`),
    );
  }

  const actions = dom('div', 'qw-grid-actions');
  const undoBtn = dom('button', 'qw-mini-btn', '撤回一点') as HTMLButtonElement;
  undoBtn.type = 'button';
  const clearBtn = dom('button', 'qw-mini-btn', '清空重画') as HTMLButtonElement;
  clearBtn.type = 'button';
  actions.append(undoBtn, clearBtn);
  toolbar.append(statusGroup, actions);

  const svgHost = dom('div', 'qw-grid-svg-host');
  const coordBar = dom('div', 'qw-grid-coords');

  const cell = 38;
  const padL = 34;
  const padR = 24;
  const padT = 28;
  const padB = 20;
  const vw = cols * cell + padL + padR;
  const vh = rows * cell + padT + padB;
  const toX = (gx: number): number => padL + gx * cell;
  const toY = (gy: number): number => padT + gy * cell;

  const paint = (): void => {
    const reqLabel = reqCount !== null ? `已选 ${currentPts.length} / ${reqCount} 个顶点` : `已选 ${currentPts.length} 点`;
    countPill.textContent = noticeText || reqLabel;
    countPill.classList.toggle(
      'is-ready',
      !noticeText && (isAreaMode ? currentPts.length === reqCount : currentPts.length >= 1),
    );
    undoBtn.disabled = disabled || isResult || currentPts.length === 0;
    clearBtn.disabled = disabled || isResult || currentPts.length === 0;

    svgHost.textContent = '';
    const svg = svgEl('svg', {
      class: 'qw-grid-svg',
      viewBox: `0 0 ${vw} ${vh}`,
      role: 'group',
      'aria-label': '交互坐标网格',
    });
    const defs = svgEl('defs');
    const arrowId = nextSvgId('arr');
    const marker = svgEl('marker', {
      id: arrowId,
      viewBox: '0 0 10 10',
      refX: 8,
      refY: 5,
      markerWidth: 6,
      markerHeight: 6,
      orient: 'auto',
    });
    marker.appendChild(svgEl('path', { d: 'M 0 1 L 10 5 L 0 9 z', fill: 'var(--qw-svg-alt, #fbbf24)' }));
    defs.appendChild(marker);
    svg.appendChild(defs);

    svg.appendChild(svgEl('rect', { x: 0, y: 0, width: vw, height: vh, fill: 'var(--qw-svg-bg-deep, #08111f)' }));

    // Grid lines & labels
    for (let x = 0; x <= cols; x++) {
      const px = toX(x);
      svg.appendChild(
        svgEl('line', {
          x1: px,
          y1: padT,
          x2: px,
          y2: toY(rows),
          stroke: x === 0 ? 'var(--qw-svg-axis, rgba(186,230,253,0.72))' : 'var(--qw-svg-grid, rgba(148,163,184,0.25))',
          'stroke-width': x === 0 ? 1.6 : 1,
        }),
      );
      svg.appendChild(
        svgEl(
          'text',
          {
            x: px,
            y: padT - 9,
            fill: 'var(--qw-svg-src-stroke, #94a3b8)',
            'font-size': 11,
            'text-anchor': 'middle',
            'font-family': 'Cascadia Mono, JetBrains Mono, Consolas, ui-monospace, monospace',
          },
          String(x),
        ),
      );
    }
    for (let y = 0; y <= rows; y++) {
      const py = toY(y);
      svg.appendChild(
        svgEl('line', {
          x1: padL,
          y1: py,
          x2: toX(cols),
          y2: py,
          stroke: y === 0 ? 'var(--qw-svg-axis, rgba(186,230,253,0.72))' : 'var(--qw-svg-grid, rgba(148,163,184,0.25))',
          'stroke-width': y === 0 ? 1.6 : 1,
        }),
      );
      svg.appendChild(
        svgEl(
          'text',
          {
            x: padL - 10,
            y: py + 4,
            fill: 'var(--qw-svg-src-stroke, #94a3b8)',
            'font-size': 11,
            'text-anchor': 'end',
            'font-family': 'Cascadia Mono, JetBrains Mono, Consolas, ui-monospace, monospace',
          },
          String(y),
        ),
      );
    }
    // Explicit origin (0,0), x → and y ↓ indicators for 5th-grade clarity
    svg.appendChild(
      svgEl('text', { x: padL - 22, y: padT - 9, fill: 'var(--qw-svg-line, #38bdf8)', 'font-size': 9.5, 'font-weight': 700 }, '(0,0)'),
    );
    svg.appendChild(
      svgEl('text', { x: toX(cols) + 6, y: padT + 4, fill: 'var(--qw-svg-line-soft, #7dd3fc)', 'font-size': 10.5, 'font-weight': 700 }, 'x →'),
    );
    svg.appendChild(
      svgEl('text', { x: padL, y: toY(rows) + 14, fill: 'var(--qw-svg-line-soft, #7dd3fc)', 'font-size': 10.5, 'font-weight': 700, 'text-anchor': 'middle' }, 'y ↓'),
    );

    // Symmetry axes
    if (spec.axisX !== undefined) {
      const ax = toX(spec.axisX);
      svg.appendChild(
        svgEl('line', {
          x1: ax,
          y1: padT - 4,
          x2: ax,
          y2: toY(rows) + 4,
          stroke: 'var(--qw-svg-sym, #fb7185)',
          'stroke-width': 2.1,
          'stroke-dasharray': '6 4',
        }),
      );
      svg.appendChild(
        svgEl('text', { x: ax, y: toY(rows) + 15, fill: 'var(--qw-svg-sym-ink, #fda4af)', 'font-size': 10.5, 'font-weight': 700, 'text-anchor': 'middle' }, '对称轴'),
      );
    }
    if (spec.axisY !== undefined) {
      const ay = toY(spec.axisY);
      svg.appendChild(
        svgEl('line', {
          x1: padL - 4,
          y1: ay,
          x2: toX(cols) + 4,
          y2: ay,
          stroke: 'var(--qw-svg-sym, #fb7185)',
          'stroke-width': 2.1,
          'stroke-dasharray': '6 4',
        }),
      );
      svg.appendChild(
        svgEl('text', { x: toX(cols) + 4, y: ay + 4, fill: 'var(--qw-svg-sym-ink, #fda4af)', 'font-size': 10, 'font-weight': 700, 'text-anchor': 'start' }, '轴'),
      );
    }

    // Given points shape (muted slate-cyan)
    const given = spec.givenPoints ?? [];
    if (given.length > 0) {
      const gPts = given.map(([gx, gy]) => `${toX(gx)},${toY(gy)}`).join(' ');
      if (given.length >= 3) {
        svg.appendChild(
          svgEl('polygon', {
            points: gPts,
            fill: 'var(--qw-svg-src-fill, rgba(148, 163, 184, 0.24))',
            stroke: 'var(--qw-svg-src-stroke, #94a3b8)',
            'stroke-width': 2,
            'stroke-linejoin': 'round',
          }),
        );
      } else if (given.length === 2) {
        svg.appendChild(
          svgEl('polyline', {
            points: gPts,
            fill: 'none',
            stroke: 'var(--qw-svg-src-stroke, #94a3b8)',
            'stroke-width': 2,
          }),
        );
      }
      for (const [gx, gy] of given) {
        svg.appendChild(
          svgEl('circle', {
            cx: toX(gx),
            cy: toY(gy),
            r: 4.5,
            fill: 'var(--qw-svg-ink-muted, #cbd5e1)',
            stroke: 'var(--qw-svg-bg, #0f172a)',
            'stroke-width': 1.4,
          }),
        );
      }
    }

    // Translation vector hint arrow
    if (
      spec.mode === 'translate' &&
      given.length > 0 &&
      ((spec.translateDx ?? 0) !== 0 || (spec.translateDy ?? 0) !== 0)
    ) {
      const dx = spec.translateDx ?? 0;
      const dy = spec.translateDy ?? 0;
      const cxG = given.reduce((s, p) => s + p[0], 0) / given.length;
      const cyG = given.reduce((s, p) => s + p[1], 0) / given.length;
      const x1 = toX(cxG);
      const y1 = toY(cyG);
      const x2 = toX(Math.max(0, Math.min(cols, cxG + dx)));
      const y2 = toY(Math.max(0, Math.min(rows, cyG + dy)));
      svg.appendChild(
        svgEl('line', {
          x1,
          y1,
          x2,
          y2,
          stroke: 'var(--qw-svg-alt, #fbbf24)',
          'stroke-width': 2,
          'stroke-dasharray': '5 3',
          'marker-end': `url(#${arrowId})`,
        }),
      );
      const parts: string[] = [];
      if (dx !== 0) parts.push(`${dx > 0 ? '右' : '左'}${Math.abs(dx)}`);
      if (dy !== 0) parts.push(`${dy > 0 ? '下' : '上'}${Math.abs(dy)}`);
      if (parts.length > 0) {
        svg.appendChild(
          svgEl(
            'text',
            {
              x: (x1 + x2) / 2,
              y: (y1 + y2) / 2 - 7,
              fill: 'var(--qw-svg-alt-ink, #fde68a)',
              'font-size': 11,
              'font-weight': 700,
              'text-anchor': 'middle',
            },
            parts.join(' '),
          ),
        );
      }
    }

    // Correct points overlay (emerald dashed) when result is displayed
    if (isResult && correctPoints && correctPoints.length > 0) {
      const cPts = correctPoints.map(([cx, cy]) => `${toX(cx)},${toY(cy)}`).join(' ');
      if (correctPoints.length >= 3) {
        svg.appendChild(
          svgEl('polygon', {
            points: cPts,
            fill: 'var(--qw-svg-ok-fill, rgba(52, 211, 153, 0.14))',
            stroke: 'var(--qw-svg-ok, #34d399)',
            'stroke-width': 2.6,
            'stroke-dasharray': '6 4',
            'stroke-linejoin': 'round',
          }),
        );
      } else if (correctPoints.length === 2) {
        svg.appendChild(
          svgEl('polyline', {
            points: cPts,
            fill: 'none',
            stroke: 'var(--qw-svg-ok, #34d399)',
            'stroke-width': 2.6,
            'stroke-dasharray': '6 4',
          }),
        );
      }
      for (const [cx, cy] of correctPoints) {
        svg.appendChild(
          svgEl('circle', {
            cx: toX(cx),
            cy: toY(cy),
            r: 7,
            fill: 'none',
            stroke: 'var(--qw-svg-ok, #34d399)',
            'stroke-width': 2.2,
          }),
        );
      }
    }

    // User selected shape & glowing dots (centroid-sorted polygon preview avoids bowtie; badges keep click order)
    if (currentPts.length > 0) {
      if (spec.mode !== 'plot_points') {
        if (currentPts.length >= 3) {
          const ordered = sortPolygonPointsByCentroid(currentPts);
          const uPts = ordered.map(([ux, uy]) => `${toX(ux)},${toY(uy)}`).join(' ');
          svg.appendChild(
            svgEl('polygon', {
              points: uPts,
              fill: 'var(--qw-svg-fill-strong, rgba(56, 189, 248, 0.24))',
              stroke: 'var(--qw-svg-line, #38bdf8)',
              'stroke-width': 2.4,
              'stroke-linejoin': 'round',
            }),
          );
        } else if (currentPts.length === 2) {
          const uPts = currentPts.map(([ux, uy]) => `${toX(ux)},${toY(uy)}`).join(' ');
          svg.appendChild(
            svgEl('polyline', {
              points: uPts,
              fill: 'none',
              stroke: 'var(--qw-svg-line, #38bdf8)',
              'stroke-width': 2.4,
            }),
          );
        }
      }
      currentPts.forEach(([ux, uy], i) => {
        const px = toX(ux);
        const py = toY(uy);
        svg.appendChild(
          svgEl('circle', {
            cx: px,
            cy: py,
            r: 9,
            fill: 'var(--qw-svg-fill-strong, rgba(56, 189, 248, 0.24))',
          }),
        );
        svg.appendChild(
          svgEl('circle', {
            cx: px,
            cy: py,
            r: 6.2,
            fill: 'var(--qw-svg-dot-fill, #0ea5e9)',
            stroke: 'var(--qw-svg-dot-stroke, #f0f9ff)',
            'stroke-width': 1.8,
          }),
        );
        svg.appendChild(
          svgEl(
            'text',
            {
              x: px,
              y: py + 3.5,
              fill: 'var(--qw-svg-dot-num, #08111f)',
              'font-size': 8.5,
              'font-weight': 800,
              'text-anchor': 'middle',
            },
            String(i + 1),
          ),
        );
      });
    }

    // Large invisible hit targets on every integer grid intersection
    if (!disabled && !isResult) {
      for (let gy = 0; gy <= rows; gy++) {
        for (let gx = 0; gx <= cols; gx++) {
          const hit = svgEl('circle', {
            class: 'qw-grid-hit',
            cx: toX(gx),
            cy: toY(gy),
            r: 17,
            fill: 'transparent',
            role: 'button',
            'aria-label': `坐标 (${gx}, ${gy})`,
          });
          hit.addEventListener('click', () => {
            noticeText = '';
            const existingIdx = currentPts.findIndex(([x, y]) => x === gx && y === gy);
            if (existingIdx >= 0) {
              currentPts = currentPts.filter((_, i) => i !== existingIdx);
            } else if (isAreaMode && reqCount !== null && currentPts.length >= reqCount) {
              noticeText = `已满 ${reqCount} 个顶点，点击已有蓝点或撤回可重选`;
              paint();
              return;
            } else {
              currentPts = [...currentPts, [gx, gy]];
            }
            onChange(currentPts.map(([x, y]) => [x, y]));
            paint();
          });
          svg.appendChild(hit);
        }
      }
    }

    svgHost.appendChild(svg);

    coordBar.textContent = '';
    if (currentPts.length === 0) {
      coordBar.appendChild(dom('span', 'qw-grid-hint', '点击网格交叉点添加顶点（再点已有蓝点可取消）'));
    } else {
      currentPts.forEach(([x, y], i) => {
        coordBar.appendChild(dom('span', 'qw-coord-chip hub-num', `${i + 1}:(${x},${y})`));
      });
    }
    if (isResult && correctPoints && correctPoints.length > 0) {
      coordBar.appendChild(
        dom(
          'span',
          'qw-coord-chip is-answer hub-num',
          `参考：${correctPoints.map(([x, y]) => `(${x},${y})`).join(' ')}`,
        ),
      );
    }
  };

  undoBtn.addEventListener('click', () => {
    if (disabled || isResult || currentPts.length === 0) return;
    noticeText = '';
    currentPts = currentPts.slice(0, -1);
    onChange(currentPts.map(([x, y]) => [x, y]));
    paint();
  });

  clearBtn.addEventListener('click', () => {
    if (disabled || isResult || currentPts.length === 0) return;
    noticeText = '';
    currentPts = [];
    onChange([]);
    paint();
  });

  root.append(toolbar, svgHost, coordBar);
  paint();
  return root;
}

// ============================================================================
// 4. 判断题（true_false）
// ============================================================================

export interface TrueFalseWidgetOptions {
  readonly options: readonly string[];
  readonly isMathContext?: boolean;
  readonly selectedIndex: number | null;
  readonly correctIndex: number | null;
  readonly isResult: boolean;
  readonly isAnswerCorrect: boolean;
  readonly onSelect: (idx: number) => void;
  readonly onButtons?: (buttons: HTMLButtonElement[]) => void;
}

export function renderTrueFalseWidget(opts: TrueFalseWidgetOptions): HTMLElement {
  const grid = dom('div', 'qw-tf-grid');
  const labels = [
    opts.options[0] || '正确',
    opts.options[1] || '错误',
  ];
  const icons = ['✓', '✗'];
  const tones = ['is-true', 'is-false'];
  const btns: HTMLButtonElement[] = [];

  labels.forEach((lbl, idx) => {
    const btn = dom('button', `qw-tf-btn hub-chamfer-sm ${tones[idx]}`) as HTMLButtonElement;
    btn.type = 'button';
    if (opts.isResult) {
      btn.disabled = true;
      if (idx === opts.correctIndex) {
        btn.classList.add('correct');
      } else if (idx === opts.selectedIndex && !opts.isAnswerCorrect) {
        btn.classList.add('wrong');
      }
    } else if (idx === opts.selectedIndex) {
      btn.classList.add('selected');
    }
    const labelSpan = dom('span', 'qw-tf-label');
    appendMathText(labelSpan, lbl, { isMathContext: opts.isMathContext });
    btn.append(dom('span', 'qw-tf-icon', icons[idx]), labelSpan);
    btn.addEventListener('click', () => opts.onSelect(idx));
    btns.push(btn);
    grid.appendChild(btn);
  });

  opts.onButtons?.(btns);
  return grid;
}

// ============================================================================
// 5. 多选题（multi_choice）
// ============================================================================

export interface MultiChoiceWidgetOptions {
  readonly options: readonly string[];
  readonly isMathContext?: boolean;
  readonly selectedIndices: readonly number[];
  readonly correctIndices?: readonly number[];
  readonly isResult: boolean;
  readonly onToggle: (idx: number) => void;
}

export function renderMultiChoiceWidget(opts: MultiChoiceWidgetOptions): HTMLElement {
  const wrap = dom('div', 'qw-multi-wrap');
  const badge = dom('div', 'qw-widget-note', '多选（全部选对才得分，可点击多个选项）');
  const grid = dom('div', 'quiz-options-grid qw-multi-grid');
  const letters = ['A', 'B', 'C', 'D', 'E', 'F'];
  const selectedSet = new Set(opts.selectedIndices);
  const correctSet = new Set(opts.correctIndices ?? []);

  opts.options.forEach((optText, idx) => {
    let picked = selectedSet.has(idx);
    const isCorrectOpt = correctSet.has(idx);
    const btn = dom('button', 'quiz-option-btn qw-multi-btn hub-chamfer-sm') as HTMLButtonElement;
    btn.type = 'button';
    let noteText = '';
    let noteIsCorrect = false;
    if (opts.isResult) {
      btn.disabled = true;
      if (picked && isCorrectOpt) {
        btn.classList.add('correct');
        noteText = '正确';
        noteIsCorrect = true;
      } else if (picked && !isCorrectOpt) {
        btn.classList.add('wrong');
        noteText = '误选';
      } else if (!picked && isCorrectOpt) {
        btn.classList.add('qw-missed');
        noteText = '漏选';
      }
    } else if (picked) {
      btn.classList.add('selected');
    }

    const chk = dom('span', `qw-checkbox ${picked ? 'is-checked' : ''}`, picked ? '☑' : '□');
    const optSpan = dom('span', 'qw-opt-text');
    const hasTall = appendMathText(optSpan, optText, { isMathContext: opts.isMathContext });
    if (hasTall) btn.classList.add('has-math-frac');
    btn.append(
      chk,
      dom('span', 'quiz-opt-idx', letters[idx] ?? String(idx + 1)),
      optSpan,
    );
    if (noteText) {
      btn.appendChild(dom('span', `quiz-opt-note ${noteIsCorrect ? 'is-correct' : ''}`, noteText));
    }
    btn.addEventListener('click', () => {
      if (opts.isResult) return;
      picked = !picked;
      btn.classList.toggle('selected', picked);
      chk.classList.toggle('is-checked', picked);
      chk.textContent = picked ? '☑' : '□';
      opts.onToggle(idx);
    });
    grid.appendChild(btn);
  });

  wrap.append(badge, grid);
  return wrap;
}

// ============================================================================
// 6. 多空填空（multi_blank）
// ============================================================================

export interface MultiBlankWidgetOptions {
  readonly blanks: readonly QuizBlankSpec[];
  readonly isMathContext?: boolean;
  readonly values: readonly string[];
  readonly disabled: boolean;
  readonly onChange: (values: string[]) => void;
  readonly onSubmit: () => void;
}

export function renderMultiBlankWidget(opts: MultiBlankWidgetOptions): HTMLElement {
  const wrap = dom('div', 'qw-blanks-area');
  const grid = dom('div', 'qw-blanks-grid');
  const curValues = opts.blanks.map((_, i) => opts.values[i] ?? '');
  const inputs: HTMLInputElement[] = [];
  let activeIdx = Math.max(0, opts.blanks.findIndex((b) => b.kind === 'number'));
  const hasNumBlank = opts.blanks.some((b) => b.kind === 'number');
  const preview = createMathLivePreview();
  let padOpen = false;
  let symOpen = false;
  let padEl: HTMLElement | null = null;
  let symEl: HTMLElement | null = null;

  const updatePreview = (idx: number): void => {
    if (opts.blanks[idx]?.kind === 'number' || opts.isMathContext) {
      preview.update(curValues[idx] ?? '');
    } else {
      preview.update('');
    }
  };

  opts.blanks.forEach((blank, idx) => {
    const row = dom('label', 'qw-blank-row');
    const lbl = dom('span', 'qw-blank-label');
    appendMathText(lbl, blank.label || `空 ${idx + 1}`, {
      isMathContext: opts.isMathContext || blank.kind === 'number',
    });
    const inputWrap = dom('div', 'qw-blank-input-wrap');
    const input = dom('input', `hub-input qw-blank-input ${blank.kind === 'number' ? 'hub-num' : ''}`) as HTMLInputElement;
    input.type = 'text';
    input.inputMode = blank.kind === 'number' ? 'decimal' : 'text';
    input.autocomplete = 'off';
    input.spellcheck = false;
    input.enterKeyHint = idx === opts.blanks.length - 1 ? 'done' : 'next';
    input.value = curValues[idx];
    input.placeholder = blank.placeholder || (blank.kind === 'number' ? '输入数值' : '输入答案');
    input.disabled = opts.disabled;

    input.addEventListener('focus', () => {
      activeIdx = idx;
      updatePreview(idx);
    });
    input.addEventListener('input', () => {
      const next = blank.kind === 'number' ? normalizeMathInput(input.value) : input.value;
      if (next !== input.value) input.value = next;
      curValues[idx] = next;
      activeIdx = idx;
      updatePreview(idx);
      opts.onChange([...curValues]);
    });
    input.addEventListener('keydown', (e) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
        if (idx < inputs.length - 1) {
          inputs[idx + 1].focus();
        } else {
          opts.onSubmit();
        }
      }
    });

    inputs.push(input);
    inputWrap.appendChild(input);
    if (blank.unit) {
      const unitEl = dom('span', 'quiz-fill-unit');
      appendMathText(unitEl, blank.unit, { isMathContext: true });
      inputWrap.appendChild(unitEl);
    }
    row.append(lbl, inputWrap);
    grid.appendChild(row);
  });

  wrap.append(grid, preview.el);
  if (hasNumBlank || opts.isMathContext) {
    updatePreview(activeIdx);
  }

  if ((hasNumBlank || opts.isMathContext) && !opts.disabled) {
    const toggleRow = dom('div', 'qw-blank-pad-row');
    toggleRow.style.gap = '6px';
    const symBtn = dom('button', 'qw-mini-btn math-sym-toggle-btn', '∑ 符号') as HTMLButtonElement;
    symBtn.type = 'button';
    symEl = renderMathSymbolDrawer((text, cursorBack) => {
      const targetIdx = activeIdx >= 0 ? activeIdx : 0;
      const inp = inputs[targetIdx];
      if (!inp || inp.disabled) return;
      if (Array.from(inp.value).length >= 32) return;
      const rawNext = insertTextIntoInput(inp, text, cursorBack ?? 0);
      const next = opts.blanks[targetIdx]?.kind === 'number' ? normalizeMathInput(rawNext) : rawNext;
      if (next !== inp.value) inp.value = next;
      curValues[targetIdx] = next;
      updatePreview(targetIdx);
      opts.onChange([...curValues]);
    });
    symEl.hidden = true;
    symBtn.addEventListener('click', () => {
      symOpen = !symOpen;
      symBtn.classList.toggle('is-active', symOpen);
      if (symEl) {
        symEl.hidden = !symOpen;
        if (symOpen) {
          window.requestAnimationFrame(() => symEl?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }));
        }
      }
    });
    toggleRow.appendChild(symBtn);

    if (hasNumBlank) {
      const toggleBtn = dom('button', 'qw-mini-btn', '⌨ 展开数字小键盘') as HTMLButtonElement;
      toggleBtn.type = 'button';
      padEl = dom('div', 'quiz-numpad qw-compact-numpad');
      padEl.hidden = true;
      const keys = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0', '.', '−', '/', 'DEL', 'CLR'];
      for (const k of keys) {
        const kb = dom(
          'button',
          'quiz-numpad-btn hub-chamfer-sm',
          k === 'DEL' ? '⌫' : k === 'CLR' ? '清空' : k === '/' ? '分数 /' : k,
        ) as HTMLButtonElement;
        kb.type = 'button';
        kb.addEventListener('click', () => {
          const targetIdx = activeIdx >= 0 ? activeIdx : 0;
          const inp = inputs[targetIdx];
          if (!inp || inp.disabled) return;
          if (k === 'DEL') {
            curValues[targetIdx] = curValues[targetIdx].slice(0, -1);
          } else if (k === 'CLR') {
            curValues[targetIdx] = '';
          } else if (curValues[targetIdx].length < 32) {
            curValues[targetIdx] += k === '−' ? '-' : k;
          }
          inp.value = curValues[targetIdx];
          updatePreview(targetIdx);
          opts.onChange([...curValues]);
        });
        padEl.appendChild(kb);
      }
      toggleBtn.addEventListener('click', () => {
        padOpen = !padOpen;
        if (padEl) padEl.hidden = !padOpen;
        toggleBtn.textContent = padOpen ? '收起数字小键盘' : '⌨ 展开数字小键盘';
      });
      toggleRow.appendChild(toggleBtn);
    }

    wrap.append(toggleRow, symEl);
    if (padEl) wrap.appendChild(padEl);
  }

  return wrap;
}

// ============================================================================
// 7. 文本/拼写/默写填空（fill_text）
// ============================================================================

export interface FillTextWidgetOptions {
  readonly value: string;
  readonly subject: string;
  readonly inputMode?: QuizInputMode;
  readonly inputHint: string | null;
  readonly unitLabel: string | null;
  readonly disabled: boolean;
  readonly onChange: (val: string) => void;
  readonly onSubmit: () => void;
}

export function renderFillTextWidget(opts: FillTextWidgetOptions): HTMLElement {
  const wrap = dom('div', 'qw-text-area');
  const isEn = opts.inputMode === 'en';
  const isMath = opts.inputMode === 'math' || opts.subject === 'math';
  const badgeLabel = isEn
    ? '英文拼写（已关闭自动纠错）'
    : opts.inputMode === 'math'
    ? opts.inputHint || '数学表达输入（支持分数与符号）'
    : opts.subject === 'chinese'
    ? opts.inputHint || '古诗默写 · 按课文填空'
    : opts.inputHint || '输入答案文本';
  wrap.appendChild(dom('div', 'qw-widget-note', badgeLabel));

  const row = dom('div', 'quiz-fill-row');
  const input = dom('input', `hub-input qw-text-input ${isEn ? 'is-en' : ''}`) as HTMLInputElement;
  input.type = 'text';
  input.autocomplete = 'off';
  input.spellcheck = false;
  input.enterKeyHint = 'done';
  if (isEn) {
    input.autocapitalize = 'off';
    input.setAttribute('autocorrect', 'off');
    input.lang = 'en';
  }
  input.value = opts.value;
  input.placeholder =
    opts.inputHint || (isEn ? '输入英文单词或短语...' : isMath ? '输入答案或点击「∑ 符号」...' : '请输入你的答案...');
  input.disabled = opts.disabled;

  const preview = isMath ? createMathLivePreview() : null;
  if (preview) preview.update(opts.value);

  input.addEventListener('input', () => {
    if (preview) preview.update(input.value);
    opts.onChange(input.value);
  });
  input.addEventListener('keydown', (e) => {
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      e.stopPropagation();
      opts.onSubmit();
    }
  });

  row.appendChild(input);
  if (opts.unitLabel) {
    const unitEl = dom('span', 'quiz-fill-unit');
    appendMathText(unitEl, opts.unitLabel, { isMathContext: isMath });
    row.appendChild(unitEl);
  }

  let symDrawer: HTMLElement | null = null;
  if (isMath && !opts.disabled) {
    const symBtn = dom('button', 'qw-mini-btn math-sym-toggle-btn qw-space-btn hub-chamfer-sm', '∑ 符号') as HTMLButtonElement;
    symBtn.type = 'button';
    symDrawer = renderMathSymbolDrawer((text, cursorBack) => {
      if (Array.from(input.value).length >= 48) return;
      const next = insertTextIntoInput(input, text, cursorBack ?? 0);
      preview?.update(next);
      opts.onChange(next);
    });
    symDrawer.hidden = true;
    let open = false;
    symBtn.addEventListener('click', () => {
      open = !open;
      symBtn.classList.toggle('is-active', open);
      if (symDrawer) {
        symDrawer.hidden = !open;
        if (open) {
          window.requestAnimationFrame(() => symDrawer?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }));
        }
      }
    });
    row.appendChild(symBtn);
  }

  wrap.appendChild(row);
  if (preview) wrap.appendChild(preview.el);
  if (symDrawer) wrap.appendChild(symDrawer);
  return wrap;
}

// ============================================================================
// 8. 连词 / 排序（order_tokens — 按池索引跟踪，支持重复词块）
// ============================================================================

export interface OrderTokensWidgetOptions {
  readonly tokens: readonly string[];
  readonly isMathContext?: boolean;
  readonly selectedPoolIndices: readonly number[];
  readonly orderMode?: QuizOrderMode;
  readonly disabled: boolean;
  readonly onChange: (poolIndices: number[]) => void;
}

export function renderOrderTokensWidget(opts: OrderTokensWidgetOptions): HTMLElement {
  const mode = opts.orderMode ?? 'sentence';
  const isSpell = mode === 'spell_chars';
  const isSeq = mode === 'sequence';
  let selected = opts.selectedPoolIndices.filter((i) => i >= 0 && i < opts.tokens.length);

  const root = dom('div', `qw-order-wrap mode-${mode}`);
  const header = dom('div', 'qw-order-header');
  const noteText = isSpell
    ? '点击字块拼出正确汉字/单词'
    : isSeq
    ? '按正确顺序点击词块排列'
    : '按语序点击词块组成句子';
  const countPill = dom('span', 'qw-grid-pill is-count hub-num');
  const actionRow = dom('div', 'qw-grid-actions');
  const undoBtn = dom('button', 'qw-mini-btn', '撤回') as HTMLButtonElement;
  undoBtn.type = 'button';
  const clearBtn = dom('button', 'qw-mini-btn', '清空') as HTMLButtonElement;
  clearBtn.type = 'button';
  actionRow.append(undoBtn, clearBtn);
  header.append(dom('span', 'qw-widget-note', noteText), countPill, actionRow);

  const slotZone = dom('div', 'qw-order-zone qw-order-slot-zone hub-chamfer-sm');
  const poolZone = dom('div', 'qw-order-zone qw-order-pool-zone');

  const paint = (): void => {
    const usedSet = new Set(selected);
    countPill.textContent = `已选 ${selected.length} 项`;
    undoBtn.disabled = opts.disabled || selected.length === 0;
    clearBtn.disabled = opts.disabled || selected.length === 0;

    slotZone.textContent = '';
    if (selected.length === 0) {
      slotZone.appendChild(dom('span', 'qw-order-placeholder', '点击下方备选块按顺序填入这里…'));
    } else {
      selected.forEach((poolIdx, pos) => {
        const chip = dom(
          'button',
          `qw-token-chip is-selected ${isSpell ? 'is-char' : ''}`,
        ) as HTMLButtonElement;
        chip.type = 'button';
        chip.disabled = opts.disabled;
        if (isSeq) {
          chip.appendChild(dom('span', 'qw-token-seq-num hub-num', String(pos + 1)));
        }
        const chipText = dom('span', '');
        const hasTall = appendMathText(chipText, opts.tokens[poolIdx], { isMathContext: opts.isMathContext });
        if (hasTall) chip.classList.add('has-math-frac');
        chip.appendChild(chipText);
        chip.addEventListener('click', () => {
          if (opts.disabled) return;
          selected = selected.filter((_, k) => k !== pos);
          opts.onChange([...selected]);
          paint();
        });
        slotZone.appendChild(chip);
      });
    }

    poolZone.textContent = '';
    opts.tokens.forEach((tok, poolIdx) => {
      const used = usedSet.has(poolIdx);
      const chip = dom(
        'button',
        `qw-token-chip ${used ? 'is-used' : ''} ${isSpell ? 'is-char' : ''}`,
      ) as HTMLButtonElement;
      chip.type = 'button';
      chip.disabled = opts.disabled || used;
      const chipText = dom('span', '');
      const hasTall = appendMathText(chipText, tok, { isMathContext: opts.isMathContext });
      if (hasTall) chip.classList.add('has-math-frac');
      chip.appendChild(chipText);
      chip.addEventListener('click', () => {
        if (opts.disabled || used) return;
        selected = [...selected, poolIdx];
        opts.onChange([...selected]);
        paint();
      });
      poolZone.appendChild(chip);
    });
  };

  undoBtn.addEventListener('click', () => {
    if (opts.disabled || selected.length === 0) return;
    selected = selected.slice(0, -1);
    opts.onChange([...selected]);
    paint();
  });

  clearBtn.addEventListener('click', () => {
    if (opts.disabled || selected.length === 0) return;
    selected = [];
    opts.onChange([]);
    paint();
  });

  root.append(header, slotZone, poolZone);
  paint();
  return root;
}

// ============================================================================
// 9. 听力单选（listen_choice）+ 安全音频控制器
// ============================================================================

export class QuizListenAudioController {
  private audio: HTMLAudioElement | null = null;
  private activeUrl = '';
  private playing = false;
  private listener: ((playing: boolean, err?: string) => void) | null = null;
  private speakingListener: ((speaking: boolean) => void) | null = null;

  public isPlaying(): boolean {
    return this.playing;
  }

  public bind(listener: ((playing: boolean, err?: string) => void) | null): void {
    this.listener = listener;
  }

  public setSpeakingListener(listener: ((speaking: boolean) => void) | null): void {
    this.speakingListener = listener;
  }

  private setPlayingState(playing: boolean, err?: string): void {
    this.playing = playing;
    this.listener?.(playing, err);
    this.speakingListener?.(playing);
  }

  public stop(): void {
    if (this.audio) {
      try {
        this.audio.pause();
        this.audio.currentTime = 0;
      } catch {
        // ignore audio reset failures
      }
      this.audio.onended = null;
      this.audio.onerror = null;
      this.audio.onpause = null;
      this.audio = null;
    }
    this.activeUrl = '';
    this.setPlayingState(false);
  }

  public toggle(rawUrl: string, slow: boolean, onStarted?: () => void): void {
    const resolved = resolveQuizAssetUrl(rawUrl);
    if (!resolved) {
      this.setPlayingState(false, '暂无可用本地听力音频');
      return;
    }
    if (this.playing && this.activeUrl === resolved) {
      this.stop();
      return;
    }
    this.stop();
    const audio = new Audio(resolved);
    const rate = slow ? 0.75 : 1.0;
    audio.defaultPlaybackRate = rate;
    audio.playbackRate = rate;
    this.audio = audio;
    this.activeUrl = resolved;

    audio.onended = () => {
      if (this.audio === audio) {
        this.setPlayingState(false);
      }
    };
    audio.onpause = () => {
      if (this.audio === audio && this.playing) {
        this.setPlayingState(false);
      }
    };
    audio.onerror = () => {
      if (this.audio === audio) {
        this.setPlayingState(false, '音频加载失败，请检查本地听力资源');
      }
    };

    const p = audio.play();
    if (p && typeof p.then === 'function') {
      void p
        .then(() => {
          if (this.audio === audio) {
            audio.playbackRate = rate;
            this.setPlayingState(true);
            onStarted?.();
          }
        })
        .catch(() => {
          if (this.audio === audio) {
            this.setPlayingState(false, '浏览器拦截了播放，请再次点击播放听力');
          }
        });
    } else {
      this.setPlayingState(true);
      onStarted?.();
    }
  }

  public setSlow(slow: boolean): void {
    if (this.audio) {
      const rate = slow ? 0.75 : 1.0;
      this.audio.defaultPlaybackRate = rate;
      this.audio.playbackRate = rate;
    }
  }
}

export interface ListenChoiceWidgetOptions {
  readonly audioUrl?: string;
  readonly controller: QuizListenAudioController;
  readonly slow: boolean;
  readonly playCount: number;
  readonly options: readonly string[];
  readonly isMathContext?: boolean;
  readonly selectedIndex: number | null;
  readonly correctIndex: number | null;
  readonly isResult: boolean;
  readonly isAnswerCorrect: boolean;
  readonly rivalMode: boolean;
  readonly onToggleSlow: (slow: boolean) => void;
  readonly onPlayed: () => void;
  readonly onSelectOption: (idx: number) => void;
  readonly onButtons?: (buttons: HTMLButtonElement[]) => void;
}

export function renderListenChoiceWidget(opts: ListenChoiceWidgetOptions): HTMLElement {
  const wrap = dom('div', 'qw-listen-wrap');
  const deck = dom('div', 'qw-audio-deck hub-chamfer-sm');

  const playBtn = dom('button', 'qw-audio-play-btn hub-chamfer-sm') as HTMLButtonElement;
  playBtn.type = 'button';
  const playIcon = dom('span', 'qw-audio-icon', opts.controller.isPlaying() ? '■' : '▶');
  const playLabel = dom('span', '', opts.controller.isPlaying() ? '停止播放' : '播放听力');
  const wave = dom('span', `qw-wave ${opts.controller.isPlaying() ? 'is-playing' : ''}`);
  for (let i = 0; i < 5; i++) {
    wave.appendChild(dom('span', 'qw-wave-bar'));
  }
  playBtn.append(playIcon, playLabel, wave);

  const controls = dom('div', 'qw-audio-controls');
  let curSlow = opts.slow;
  const slowBtn = dom('button', `qw-mini-btn ${curSlow ? 'is-active' : ''}`, '0.75× 慢速') as HTMLButtonElement;
  slowBtn.type = 'button';
  let curCount = opts.playCount;
  const replayBtn = dom('button', 'qw-mini-btn', '↻ 重播') as HTMLButtonElement;
  replayBtn.type = 'button';
  const countBadge = dom('span', 'qw-grid-pill hub-num', `已播放 ${curCount} 次`);
  const errLine = dom('div', 'qw-audio-error');
  errLine.hidden = true;

  const syncPlayUI = (playing: boolean, errMsg?: string): void => {
    playBtn.classList.toggle('is-playing', playing);
    playIcon.textContent = playing ? '■' : '▶';
    playLabel.textContent = playing ? '停止播放' : '播放听力';
    wave.classList.toggle('is-playing', playing);
    if (errMsg) {
      errLine.textContent = errMsg;
      errLine.hidden = false;
    } else {
      errLine.hidden = true;
    }
  };

  opts.controller.bind(syncPlayUI);

  const triggerPlay = (): void => {
    if (!opts.audioUrl) {
      syncPlayUI(false, '本题暂未绑定音频文件');
      return;
    }
    opts.controller.toggle(opts.audioUrl, curSlow, () => {
      curCount += 1;
      countBadge.textContent = `已播放 ${curCount} 次`;
      opts.onPlayed();
    });
  };

  playBtn.addEventListener('click', triggerPlay);
  replayBtn.addEventListener('click', () => {
    opts.controller.stop();
    triggerPlay();
  });
  slowBtn.addEventListener('click', () => {
    curSlow = !curSlow;
    slowBtn.classList.toggle('is-active', curSlow);
    opts.controller.setSlow(curSlow);
    opts.onToggleSlow(curSlow);
  });

  controls.append(slowBtn, replayBtn, countBadge);
  deck.append(playBtn, controls, errLine);

  // Clean A/B/C/D options below (NEVER show transcript before submit!)
  const grid = dom('div', 'quiz-options-grid');
  const letters = ['A', 'B', 'C', 'D', 'E', 'F'];
  const btns: HTMLButtonElement[] = [];
  opts.options.forEach((optText, idx) => {
    const btn = dom('button', 'quiz-option-btn hub-chamfer-sm') as HTMLButtonElement;
    btn.type = 'button';
    if (opts.isResult) {
      btn.disabled = true;
      if (idx === opts.correctIndex) {
        btn.classList.add('correct');
      } else if (idx === opts.selectedIndex && !opts.isAnswerCorrect) {
        btn.classList.add('wrong');
      }
    } else if (idx === opts.selectedIndex) {
      btn.classList.add('selected');
    }
    const optSpan = dom('span', 'qw-opt-text');
    const hasTall = appendMathText(optSpan, optText, { isMathContext: opts.isMathContext });
    if (hasTall) btn.classList.add('has-math-frac');
    btn.append(dom('span', 'quiz-opt-idx', letters[idx] ?? String(idx + 1)), optSpan);
    if (opts.isResult && idx === opts.selectedIndex && !opts.isAnswerCorrect) {
      btn.appendChild(dom('span', 'quiz-opt-note', opts.rivalMode ? '听岔了？' : '再听听'));
    }
    btn.addEventListener('click', () => opts.onSelectOption(idx));
    btns.push(btn);
    grid.appendChild(btn);
  });

  opts.onButtons?.(btns);
  wrap.append(deck, grid);
  return wrap;
}
