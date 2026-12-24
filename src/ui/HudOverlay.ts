/**
 * IRON CLASH // 赛博楼顶机甲对拳 — 极净电影级 HUD & 观战控制台 (`src/ui/HudOverlay.ts`)
 *
 * - 一次性创建全部 DOM 并缓存引用，60fps `sync()` 零 DOM 重建与零 innerHTML 抖动
 * - 极净无干扰：移除中央节点占领冗余提示，顶部时钟极致干净利落
 * - 保留手机横屏极薄贴边血条 (<12%) 与右下角超小悬浮胶囊 + 5s 自动收起横向抽屉
 * - 冷银 / 电浆紫罗兰 (PEARL STRIKER) × 暗黑 / 炽金 (OBSIDIAN PHANTOM) 高级雨雾赛博电影色调
 */

import { MATCH_CONFIG } from '../config/balance';
import { DEFAULT_MATCHUP, MECHA_ORDER, MECHA_REGISTRY, getMechaDef } from '../config/mechas';
import type {
  MatchHudSnapshot,
  MatchResult,
  MatchSlot,
  MatchupConfig,
  MechaHudState,
  MechaId,
  MechaThemeCss,
  PlaybackSpeed,
  QualityLevel,
  SpectatorControls,
} from '../types/game';
import type { MechaEmblemStyle } from '../types/registry';

type UltCueStage = 'idle' | 'near' | 'ready' | 'telegraph';

interface UnitDomRefs {
  side: MatchSlot;
  slot: HTMLElement;
  panel: HTMLElement;
  nameEl: HTMLElement;
  codeEl: HTMLElement;
  marker: HTMLElement;
  aiTag: HTMLElement;
  shieldWrap: HTMLElement;
  shieldFill: HTMLElement;
  hpDelayed: HTMLElement;
  hpFill: HTMLElement;
  hpCoreLock: HTMLElement;
  hpText: HTMLElement;
  shieldText: HTMLElement;
  boostFill: HTMLElement;
  boostText: HTMLElement;
  ultMeter: HTMLElement;
  ultTrack: HTMLElement;
  ultFill: HTMLElement;
  ultText: HTMLElement;
  comboFloat: HTMLElement;
  damageStamp: HTMLElement;
  damageStampVal: HTMLElement;
  damageStampTag: HTMLElement;
  lastUltStage: UltCueStage;
  lastUltText: string;
  lastUltTelegraphStr: string;
  lastDamageSeq: number;
  panelShakeUntilMs: number;
  delayedFlashUntilMs: number;
  damageStampUntilMs: number;
  lastThemeKey: string;
  lastDisplayName: string;
}

const MATCHUP_DEBOUNCE_MS = 350;

function safeGetMechaDef(id: MechaId) {
  return MECHA_REGISTRY[id] ?? null;
}

function formatFighterMarkerName(raw?: string | null): string {
  const trimmed = (raw ?? '').trim();
  if (!trimmed) return '';
  return Array.from(trimmed).slice(0, 4).join('');
}

function getCompactMechaName(id: MechaId, fullName: string): string {
  const configured = MECHA_REGISTRY[id]?.shortName;
  if (configured) return configured;
  return fullName.length > 3 ? fullName.slice(-3) : fullName;
}

function getDefaultThemeCss(): MechaThemeCss {
  const fallback = getMechaDef(DEFAULT_MATCHUP.p1);
  return fallback.themeCss;
}

const SPEED_STEPS: readonly PlaybackSpeed[] = [0.5, 1.0, 1.5];
const BAR_IDLE_FADE_MS = 4000;
const DRAWER_AUTO_COLLAPSE_MS = 5000;
const SVG_NS = 'http://www.w3.org/2000/svg';

function createSvgEl<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs?: Readonly<Record<string, string>>,
): SVGElementTagNameMap[K] {
  const el = document.createElementNS(SVG_NS, tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      el.setAttribute(k, v);
    }
  }
  return el;
}

function createMechaEmblemSvg(style: MechaEmblemStyle): SVGSVGElement {
  const svg = createSvgEl('svg', {
    viewBox: '0 0 48 48',
    class: 'ult-cutin-emblem-svg',
    'data-emblem': style,
    'aria-hidden': 'true',
  });
  switch (style) {
    case 'crescent_blade': {
      // 新月刀芒徽记
      svg.append(
        createSvgEl('path', {
          d: 'M29 6 A17 17 0 1 0 38 35 A13 13 0 1 1 29 6 Z',
          fill: 'currentColor',
          opacity: '0.92',
        }),
        createSvgEl('polygon', {
          points: '7,38 41,8 43,10 11,40',
          fill: '#ffffff',
        }),
        createSvgEl('polygon', {
          points: '14,39 39,17 40,18 16,40',
          fill: 'currentColor',
          opacity: '0.75',
        }),
      );
      break;
    }
    case 'hex_reactor': {
      // 重甲六角堆芯与双锤纹章
      svg.append(
        createSvgEl('polygon', {
          points: '24,4 42,14 42,34 24,44 6,34 6,14',
          fill: 'none',
          stroke: 'currentColor',
          'stroke-width': '3',
        }),
        createSvgEl('polygon', {
          points: '24,11 35,17.5 35,30.5 24,37 13,30.5 13,17.5',
          fill: 'currentColor',
          opacity: '0.28',
        }),
        createSvgEl('polygon', {
          points: '24,14 31,24 24,34 17,24',
          fill: '#ffffff',
        }),
        createSvgEl('path', {
          d: 'M10 18 L16 24 L10 30 M38 18 L32 24 L38 30',
          fill: 'none',
          stroke: '#ffffff',
          'stroke-width': '2.4',
          'stroke-linecap': 'square',
        }),
      );
      break;
    }
    case 'twin_rift': {
      // 双刃 X 字断界电闪菱纹
      svg.append(
        createSvgEl('polygon', {
          points: '24,3 31,24 24,45 17,24',
          fill: 'none',
          stroke: 'currentColor',
          'stroke-width': '2.2',
        }),
        createSvgEl('polygon', {
          points: '6,10 12,10 42,38 36,38',
          fill: '#ffffff',
        }),
        createSvgEl('polygon', {
          points: '42,10 36,10 6,38 12,38',
          fill: 'currentColor',
          opacity: '0.94',
        }),
        createSvgEl('circle', {
          cx: '24',
          cy: '24',
          r: '3.2',
          fill: '#ffffff',
        }),
      );
      break;
    }
    case 'seraph_wings': {
      // 炽天使展翼四角圣星
      svg.append(
        createSvgEl('path', {
          d: 'M24 24 L4 13 L9 22 L17 25 Z M24 24 L44 13 L39 22 L31 25 Z',
          fill: 'currentColor',
          opacity: '0.92',
        }),
        createSvgEl('path', {
          d: 'M24 26 L7 30 L14 34 L20 30 Z M24 26 L41 30 L34 34 L28 30 Z',
          fill: 'currentColor',
          opacity: '0.68',
        }),
        createSvgEl('polygon', {
          points: '24,4 28.5,19.5 44,24 28.5,28.5 24,44 19.5,28.5 4,24 19.5,19.5',
          fill: '#ffffff',
        }),
      );
      break;
    }
    case 'jade_crown': {
      // 齐天双翎祥云环与如意金箍棍徽记
      svg.append(
        createSvgEl('circle', {
          cx: '24',
          cy: '24',
          r: '16',
          fill: 'none',
          stroke: 'currentColor',
          'stroke-width': '2.6',
          'stroke-dasharray': '18 6',
        }),
        createSvgEl('path', {
          d: 'M18 16 C12 8, 6 9, 5 18 C9 14, 13 15, 16 20 Z M30 16 C36 8, 42 9, 43 18 C39 14, 35 15, 32 20 Z',
          fill: 'currentColor',
          opacity: '0.94',
        }),
        createSvgEl('polygon', {
          points: '8,36 37,7 41,11 12,40',
          fill: '#ffffff',
        }),
        createSvgEl('circle', {
          cx: '24',
          cy: '24',
          r: '4',
          fill: 'currentColor',
        }),
      );
      break;
    }
    case 'frost_lance': {
      // 霜穹六芒冰晶与螺旋骑枪徽记
      svg.append(
        createSvgEl('polygon', {
          points: '24,3 31,15 44,24 31,33 24,45 17,33 4,24 17,15',
          fill: 'currentColor',
          opacity: '0.24',
          stroke: 'currentColor',
          'stroke-width': '2.2',
        }),
        createSvgEl('polygon', {
          points: '24,4 28,28 24,44 20,28',
          fill: '#ffffff',
        }),
        createSvgEl('polygon', {
          points: '12,26 36,26 32,31 16,31',
          fill: 'currentColor',
          opacity: '0.95',
        }),
      );
      break;
    }
    case 'crimson_scythe': {
      // 绯冥血月钩镰与蛛翼徽记
      svg.append(
        createSvgEl('path', {
          d: 'M10 10 C24 3, 41 11, 41 26 C35 16, 23 13, 12 18 Z',
          fill: '#ffffff',
        }),
        createSvgEl('path', {
          d: 'M12 14 L22 43 L26 42 L17 15 Z',
          fill: 'currentColor',
          opacity: '0.94',
        }),
        createSvgEl('path', {
          d: 'M6 25 L16 29 L9 36 M42 32 L30 31 L36 41',
          fill: 'none',
          stroke: 'currentColor',
          'stroke-width': '2.4',
        }),
      );
      break;
    }
    case 'thunder_drum': {
      // 雷狱五连雷鼓环与双电弧徽记
      svg.append(
        createSvgEl('circle', {
          cx: '24',
          cy: '24',
          r: '15.5',
          fill: 'none',
          stroke: 'currentColor',
          'stroke-width': '2.4',
        }),
        createSvgEl('circle', { cx: '24', cy: '7', r: '3.6', fill: 'currentColor' }),
        createSvgEl('circle', { cx: '39', cy: '18', r: '3.6', fill: 'currentColor' }),
        createSvgEl('circle', { cx: '34', cy: '36', r: '3.6', fill: 'currentColor' }),
        createSvgEl('circle', { cx: '14', cy: '36', r: '3.6', fill: 'currentColor' }),
        createSvgEl('circle', { cx: '9', cy: '18', r: '3.6', fill: 'currentColor' }),
        createSvgEl('polygon', {
          points: '26,11 16,25 23,25 21,37 32,22 25,22',
          fill: '#ffffff',
        }),
      );
      break;
    }
    case 'hex_core':
    default: {
      // 通用六边形核心纹章
      svg.append(
        createSvgEl('polygon', {
          points: '24,5 41,14.5 41,33.5 24,43 7,33.5 7,14.5',
          fill: 'currentColor',
          opacity: '0.24',
          stroke: 'currentColor',
          'stroke-width': '2.6',
        }),
        createSvgEl('polygon', {
          points: '24,13 34,18.8 34,29.2 24,35 14,29.2 14,18.8',
          fill: '#ffffff',
          opacity: '0.92',
        }),
      );
      break;
    }
  }
  return svg;
}

function createSpeedLinesSvg(className: string, isTop: boolean): SVGSVGElement {
  const svg = createSvgEl('svg', {
    viewBox: '0 0 680 88',
    preserveAspectRatio: 'none',
    class: className,
    'aria-hidden': 'true',
  });
  const streaks: ReadonlyArray<{ d: string; fill: string; opacity: string }> = isTop
    ? [
        { d: 'M0,18 L680,18 L664,25 L0,25 Z', fill: 'currentColor', opacity: '0.88' },
        { d: 'M120,8 L680,8 L672,12 L106,12 Z', fill: '#ffffff', opacity: '0.78' },
        { d: 'M30,30 L520,30 L508,33 L20,33 Z', fill: 'currentColor', opacity: '0.45' },
        { d: 'M360,2 L680,2 L676,4.5 L352,4.5 Z', fill: '#ffffff', opacity: '0.52' },
      ]
    : [
        { d: 'M0,14 L680,14 L668,74 L0,74 Z', fill: 'rgba(4,6,12,0.82)', opacity: '1' },
        { d: 'M0,20 L540,20 L526,23 L0,23 Z', fill: 'currentColor', opacity: '0.32' },
        { d: 'M90,34 L680,34 L670,38 L78,38 Z', fill: '#ffffff', opacity: '0.16' },
        { d: 'M20,56 L620,56 L610,60 L12,60 Z', fill: 'currentColor', opacity: '0.28' },
        { d: 'M240,66 L680,66 L674,69 L232,69 Z', fill: '#ffffff', opacity: '0.22' },
        { d: 'M-10,74 L680,74 L676,80 L-10,80 Z', fill: 'currentColor', opacity: '0.92' },
        { d: 'M18,7 L680,7 L674,11 L12,11 Z', fill: '#ffffff', opacity: '0.88' },
      ];
  for (const s of streaks) {
    svg.appendChild(createSvgEl('path', { d: s.d, fill: s.fill, opacity: s.opacity }));
  }
  return svg;
}

function isCompactViewport(): boolean {
  if (typeof window === 'undefined') return false;
  return window.innerHeight <= 540 || window.innerWidth <= 960;
}

export class HudOverlay {
  private readonly host: HTMLElement;
  private readonly controls: SpectatorControls;
  private readonly onUserGestureUnlock: () => boolean;
  private readonly isAudioRunning: () => boolean;

  private readonly root: HTMLElement;
  private readonly letterboxTop: HTMLElement;
  private readonly letterboxBottom: HTMLElement;
  private readonly hudTop: HTMLElement;
  private readonly p1Dom: UnitDomRefs;
  private readonly p2Dom: UnitDomRefs;

  // 极净顶部中央时钟 DOM（无节点占领冗余条）
  private readonly clockPanel: HTMLElement;
  private readonly clockDigits: HTMLElement;
  private readonly clockStatus: HTMLElement;

  // 战况横幅与鸣潮 / 原神级大招 Cut-In 斜斩速度线横幅 DOM（100% 离线 inline SVG + CSS，零 innerHTML）
  private readonly bannerWrap: HTMLElement;
  private readonly bannerEl: HTMLElement;
  private readonly bannerTitle: HTMLElement;
  private readonly bannerSub: HTMLElement;
  private readonly ultCutinFlash: HTMLElement;
  private readonly ultCutinTopRail: HTMLElement;
  private readonly ultMoveStamp: HTMLElement;
  private readonly ultCutinTag: HTMLElement;
  private readonly ultMoveTitle: HTMLElement;
  private readonly ultMoveSub: HTMLElement;
  private readonly ultEmblemSvgs = new Map<MechaEmblemStyle, SVGSVGElement>();
  private readonly ultCutinEmblemBadge: HTMLElement;
  private lastBannerId = -1;

  // 标题叠层 DOM
  private readonly titleOverlay: HTMLElement;
  private readonly titleM1: HTMLElement;
  private readonly titleM2: HTMLElement;
  private readonly launchBtn: HTMLButtonElement;
  private readonly autoStartNote: HTMLElement;

  // 底部导演控制台 + 极简选边切换胶囊 + 右下角极简胶囊 DOM
  private readonly directorBar: HTMLElement;
  private readonly cornerDock: HTMLElement;
  private readonly cornerAudioBtn: HTMLButtonElement;
  private readonly cornerToggleBtn: HTMLButtonElement;
  private readonly matchupP1Btn: HTMLButtonElement;
  private readonly matchupP1Dot: HTMLElement;
  private readonly matchupP1Text: HTMLElement;
  private readonly matchupP2Btn: HTMLButtonElement;
  private readonly matchupP2Dot: HTMLElement;
  private readonly matchupP2Text: HTMLElement;
  private readonly pauseBtn: HTMLButtonElement;
  private readonly muteBtn: HTMLButtonElement;
  private readonly qualityBtn: HTMLButtonElement;
  private readonly softFxBtn: HTMLButtonElement;
  private readonly fpsReadout: HTMLElement;
  private readonly speedButtons = new Map<PlaybackSpeed, HTMLButtonElement>();

  // 赛后战报面板 DOM
  private readonly resultPanel: HTMLElement;
  private readonly resultReason: HTMLElement;
  private readonly resultWinner: HTMLElement;
  private readonly resultDuration: HTMLElement;
  private readonly resultSeed: HTMLElement;
  private readonly rematchBtn: HTMLButtonElement;
  private readonly rematchCountdownText: HTMLElement;
  private readonly rematchHintText: HTMLElement;
  private readonly rematchFill: HTMLElement;
  private readonly statsHeadP1: HTMLElement;
  private readonly statsHeadP2: HTMLElement;
  private readonly statCells: Record<string, [HTMLElement, HTMLElement]> = {};
  private lastRenderedResult: MatchResult | null = null;

  // v5.0 选边状态与 0.35s 热切换防抖定时器
  private selectedP1Id: MechaId = DEFAULT_MATCHUP.p1;
  private selectedP2Id: MechaId = DEFAULT_MATCHUP.p2;
  private lastSnapP1Id: MechaId = DEFAULT_MATCHUP.p1;
  private lastSnapP2Id: MechaId = DEFAULT_MATCHUP.p2;
  private lastSeatThemeKey = '';
  private matchupDebounceTimer: number | null = null;

  // 交互与响应式折叠状态
  private minimalHud = false;
  private compactMode = isCompactViewport();
  private drawerOpen = false;
  private desktopCollapsed = false;
  private lastPointerMoveMs = performance.now();
  private lastDrawerInteractMs = performance.now();
  private lastAudioUnlockFromSuspendedMs = 0;

  // 脏值缓存
  private lastSpeed: PlaybackSpeed = 1.0;
  private lastQuality: QualityLevel = 'high';
  private lastReducedFlash: boolean | null = null;
  private lastMuted: boolean | null = null;
  private lastPaused: boolean | null = null;
  private lastFps = -1;
  private lastClockStatusText = '';
  private lastCornerAudioState = '';
  private lastCornerToggleText = '';
  private lastLetterboxStr = '';
  private lastCinemaFade = false;
  private lastUltCharge = false;
  private ultRetractActive = false;
  private ultRetractHardCapMs = 0;
  private ultImpactRevealUntilMs = 0;
  private minLbAfterUlt = 1;
  private lastUltMoveKey = '';
  private lastMatchNumber = -1;
  private lastElapsedTime = 0;

  // 事件监听器引用
  private readonly onKeyDownBound: (e: KeyboardEvent) => void;
  private readonly onPointerMoveBound: () => void;
  private readonly onAudioUnlockGestureBound: (e: Event) => void;
  private readonly onViewportTapCollapseBound: (e: Event) => void;
  private readonly onResizeBound: () => void;

  constructor(
    host: HTMLElement,
    controls: SpectatorControls,
    onUserGestureUnlock: () => boolean,
    isAudioRunning: () => boolean = () => true,
  ) {
    this.host = host;
    this.controls = controls;
    this.onUserGestureUnlock = onUserGestureUnlock;
    this.isAudioRunning = isAudioRunning;

    this.root = document.createElement('div');
    this.root.className = 'hud-root';

    // 0. 2.35:1 电影黑边遮幅条
    this.letterboxTop = document.createElement('div');
    this.letterboxTop.className = 'cinema-letterbox cinema-letterbox-top';
    this.letterboxBottom = document.createElement('div');
    this.letterboxBottom.className = 'cinema-letterbox cinema-letterbox-bottom';

    // 1. 顶部极净战斗 HUD
    this.hudTop = document.createElement('div');
    this.hudTop.className = 'hud-top hidden';

    const defaultP1Def = getMechaDef(DEFAULT_MATCHUP.p1);
    const defaultP2Def = getMechaDef(DEFAULT_MATCHUP.p2);

    this.p1Dom = this.createUnitPanel('p1', '1号机', defaultP1Def.displayName);
    this.p2Dom = this.createUnitPanel('p2', '2号机', defaultP2Def.displayName);
    this.applySeatThemeVars('p1', defaultP1Def.themeCss, this.p1Dom);
    this.applySeatThemeVars('p2', defaultP2Def.themeCss, this.p2Dom);

    this.clockPanel = document.createElement('div');
    this.clockPanel.className = 'clock-panel';
    this.clockDigits = document.createElement('div');
    this.clockDigits.className = 'clock-digits';
    this.clockDigits.textContent = '90.0';
    this.clockStatus = document.createElement('div');
    this.clockStatus.className = 'clock-status-pill';
    this.clockStatus.textContent = '楼顶对拳';
    this.clockPanel.append(this.clockDigits, this.clockStatus);

    this.hudTop.append(this.p1Dom.slot, this.clockPanel, this.p2Dom.slot);

    // 2. 中央偏上动态战况横幅
    this.bannerWrap = document.createElement('div');
    this.bannerWrap.className = 'hud-banner-wrap';
    this.bannerEl = document.createElement('div');
    this.bannerEl.className = 'battle-banner';
    this.bannerTitle = document.createElement('div');
    this.bannerTitle.className = 'banner-title';
    this.bannerSub = document.createElement('div');
    this.bannerSub.className = 'banner-sub';
    this.bannerEl.append(this.bannerTitle, this.bannerSub);
    this.bannerWrap.appendChild(this.bannerEl);

    // 2b. v5.6 鸣潮 / 原神级大招 Cut-In 斜斩叠层（边缘闪光 + 顶边速度线 + 下三分之一斜斩徽记条，绝不遮挡画面中央机甲！）
    this.ultCutinFlash = document.createElement('div');
    this.ultCutinFlash.className = 'ult-cutin-flash';

    this.ultCutinTopRail = document.createElement('div');
    this.ultCutinTopRail.className = 'ult-cutin-top-rail';
    this.ultCutinTopRail.appendChild(createSpeedLinesSvg('ult-cutin-top-svg', true));

    this.ultMoveStamp = document.createElement('div');
    this.ultMoveStamp.className = 'ult-move-stamp';

    const cutinBgSvg = createSpeedLinesSvg('ult-cutin-bg-svg', false);
    const cutinLaserTop = document.createElement('div');
    cutinLaserTop.className = 'ult-cutin-laser top';
    const cutinLaserBot = document.createElement('div');
    cutinLaserBot.className = 'ult-cutin-laser bot';

    const cutinEmblemBadge = document.createElement('div');
    cutinEmblemBadge.className = 'ult-cutin-emblem';
    this.ultCutinEmblemBadge = cutinEmblemBadge;
    const emblemStyles: readonly MechaEmblemStyle[] = [
      'seraph_wings',
      'crescent_blade',
      'hex_reactor',
      'twin_rift',
      'jade_crown',
      'frost_lance',
      'crimson_scythe',
      'thunder_drum',
      'hex_core',
    ];
    for (const style of emblemStyles) {
      const emblem = createMechaEmblemSvg(style);
      emblem.style.display = style === 'seraph_wings' ? 'block' : 'none';
      this.ultEmblemSvgs.set(style, emblem);
      cutinEmblemBadge.appendChild(emblem);
    }

    const ultMoveTextGroup = document.createElement('div');
    ultMoveTextGroup.className = 'ult-move-text-group';
    this.ultCutinTag = document.createElement('div');
    this.ultCutinTag.className = 'ult-cutin-tag';
    this.ultMoveTitle = document.createElement('div');
    this.ultMoveTitle.className = 'ult-move-title';
    this.ultMoveSub = document.createElement('div');
    this.ultMoveSub.className = 'ult-move-sub';
    ultMoveTextGroup.append(this.ultCutinTag, this.ultMoveTitle, this.ultMoveSub);

    const ultMoveAccentBarRight = document.createElement('div');
    ultMoveAccentBarRight.className = 'ult-move-accent right';
    this.ultMoveStamp.append(
      cutinBgSvg,
      cutinLaserTop,
      cutinLaserBot,
      cutinEmblemBadge,
      ultMoveTextGroup,
      ultMoveAccentBarRight,
    );

    // 3. 开场标题叠层（极净赛博楼顶电影风）
    this.titleOverlay = document.createElement('div');
    this.titleOverlay.className = 'title-overlay';

    const titleHero = document.createElement('div');
    titleHero.className = 'title-hero';
    const kicker = document.createElement('div');
    kicker.className = 'title-kicker';
    kicker.textContent = '赛博楼顶 · 仿生机甲近身对拳';
    const h1 = document.createElement('h1');
    h1.className = 'title-main';
    h1.textContent = 'IRON CLASH // 铁拳对决';
    const matchup = document.createElement('div');
    matchup.className = 'title-matchup';
    this.titleM1 = document.createElement('span');
    this.titleM1.className = 'm1';
    this.titleM1.textContent = `1号机 · ${defaultP1Def.displayName}`;
    const vs = document.createElement('span');
    vs.className = 'vs';
    vs.textContent = 'VS';
    this.titleM2 = document.createElement('span');
    this.titleM2.className = 'm2';
    this.titleM2.textContent = `2号机 · ${defaultP2Def.displayName}`;
    matchup.append(this.titleM1, vs, this.titleM2);
    titleHero.append(kicker, h1, matchup);

    const titleBottom = document.createElement('div');
    titleBottom.className = 'title-bottom';
    this.launchBtn = document.createElement('button');
    this.launchBtn.type = 'button';
    this.launchBtn.className = 'launch-btn';
    this.launchBtn.textContent = '开始对拳';
    this.launchBtn.addEventListener('click', () => {
      this.launchBtn.blur();
      this.attemptAudioUnlock();
      this.controls.startDuel();
    });
    this.autoStartNote = document.createElement('div');
    this.autoStartNote.className = 'auto-countdown-note';
    this.autoStartNote.textContent = '5.0 秒后自动开战';
    const hotkeyStrip = document.createElement('div');
    hotkeyStrip.className = 'hotkey-strip';
    hotkeyStrip.textContent =
      'Space 暂停 · [/] 倍速 · R 重开 · M 音效 · Q 画质 · H UI';
    titleBottom.append(this.launchBtn, this.autoStartNote, hotkeyStrip);
    this.titleOverlay.append(titleHero, titleBottom);

    // 4. 底部导演控制台
    const barWrap = document.createElement('div');
    barWrap.className = 'director-bar-wrap';

    this.directorBar = document.createElement('div');
    this.directorBar.className = 'director-bar hidden';
    this.directorBar.addEventListener(
      'pointerdown',
      () => {
        this.lastDrawerInteractMs = performance.now();
      },
      { passive: true },
    );

    // v5.0 极简选边切换胶囊（底部可折叠控制栏最左侧，零弹窗、不增顶栏高度）
    const matchupGroup = document.createElement('div');
    matchupGroup.className = 'bar-group matchup-group';

    const p1Pill = this.makeMatchupPill('p1');
    this.matchupP1Btn = p1Pill.btn;
    this.matchupP1Dot = p1Pill.dot;
    this.matchupP1Text = p1Pill.text;

    const p2Pill = this.makeMatchupPill('p2');
    this.matchupP2Btn = p2Pill.btn;
    this.matchupP2Dot = p2Pill.dot;
    this.matchupP2Text = p2Pill.text;

    matchupGroup.append(this.matchupP1Btn, this.matchupP2Btn);
    this.updateMatchupPillLabels(false);

    const matchGroup = document.createElement('div');
    matchGroup.className = 'bar-group';
    const restartBtn = this.makeCtrlBtn('重开 (R)', () => {
      this.clearPendingMatchupTimer();
      this.attemptAudioUnlock();
      this.controls.restartDuel();
    });
    this.pauseBtn = this.makeCtrlBtn('暂停 (Space)', () => {
      this.attemptAudioUnlock();
      this.controls.togglePause();
    });
    matchGroup.append(restartBtn, this.pauseBtn);

    const speedGroup = document.createElement('div');
    speedGroup.className = 'bar-group';
    for (const spd of SPEED_STEPS) {
      const btn = this.makeCtrlBtn(`${spd.toFixed(1)}×`, () => {
        this.attemptAudioUnlock();
        this.controls.setPlaybackSpeed(spd);
      });
      if (spd === 1.0) btn.classList.add('active');
      this.speedButtons.set(spd, btn);
      speedGroup.appendChild(btn);
    }

    const sysGroup = document.createElement('div');
    sysGroup.className = 'bar-group';
    this.muteBtn = this.makeCtrlBtn('音效: 开', () => {
      const wasRunning = this.isAudioRunning();
      const justUnlocked = performance.now() - this.lastAudioUnlockFromSuspendedMs < 450;
      this.attemptAudioUnlock();
      if ((!wasRunning || justUnlocked) && this.lastMuted === false) {
        return;
      }
      this.controls.toggleMute();
    });
    this.qualityBtn = this.makeCtrlBtn('画质: 高', () => {
      this.attemptAudioUnlock();
      this.controls.setQuality(this.lastQuality === 'high' ? 'standard' : 'high');
    });
    this.softFxBtn = this.makeCtrlBtn('柔和特效: 关', () => {
      this.attemptAudioUnlock();
      const next = !(this.lastReducedFlash ?? false);
      this.controls.setReducedFlash?.(next);
    });
    this.softFxBtn.title = '降低战斗闪光、黑白冲击帧与特效强度';
    const uiBtn = this.makeCtrlBtn('界面 (H)', () => {
      this.toggleMinimalHud();
    });
    const collapseBtn = this.makeCtrlBtn('▾', () => {
      if (this.compactMode) {
        this.drawerOpen = false;
      } else {
        this.desktopCollapsed = true;
      }
      this.applyBarCollapseClasses();
    });
    collapseBtn.title = '收起控制栏';
    this.fpsReadout = document.createElement('span');
    this.fpsReadout.className = 'fps-readout';
    this.fpsReadout.textContent = '60 FPS';
    sysGroup.append(this.muteBtn, this.qualityBtn, this.softFxBtn, uiBtn, collapseBtn, this.fpsReadout);

    this.directorBar.append(matchupGroup, matchGroup, speedGroup, sysGroup);
    barWrap.appendChild(this.directorBar);

    // 5. 右下角超小悬浮胶囊（手机横屏常驻 < 2% 面积）
    this.cornerDock = document.createElement('div');
    this.cornerDock.className = 'corner-dock hidden';

    this.cornerAudioBtn = document.createElement('button');
    this.cornerAudioBtn.type = 'button';
    this.cornerAudioBtn.className = 'corner-pill';
    this.cornerAudioBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.cornerAudioBtn.blur();
      const runningBefore = this.isAudioRunning();
      const justUnlocked = performance.now() - this.lastAudioUnlockFromSuspendedMs < 450;
      this.attemptAudioUnlock();
      if ((!runningBefore || justUnlocked) && this.lastMuted === false) {
        return;
      }
      this.controls.toggleMute();
    });

    this.cornerToggleBtn = document.createElement('button');
    this.cornerToggleBtn.type = 'button';
    this.cornerToggleBtn.className = 'corner-pill corner-toggle-btn';
    this.cornerToggleBtn.textContent = '⚙ 控制';
    this.cornerToggleBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.cornerToggleBtn.blur();
      this.attemptAudioUnlock();
      if (this.compactMode) {
        this.drawerOpen = !this.drawerOpen;
        this.lastDrawerInteractMs = performance.now();
      } else {
        this.desktopCollapsed = !this.desktopCollapsed;
        this.lastPointerMoveMs = performance.now();
        this.directorBar.classList.remove('dimmed');
      }
      this.applyBarCollapseClasses();
    });

    this.cornerDock.append(this.cornerAudioBtn, this.cornerToggleBtn);

    // 6. 赛后战报侧边浮层
    this.resultPanel = document.createElement('div');
    this.resultPanel.className = 'result-panel hidden';
    this.resultPanel.addEventListener('click', (e) => {
      if (e.target !== this.rematchBtn) {
        this.controls.cancelAutoCountdown();
      }
    });

    const resHeader = document.createElement('div');
    resHeader.className = 'result-header';
    this.resultReason = document.createElement('div');
    this.resultReason.className = 'result-reason';
    this.resultWinner = document.createElement('div');
    this.resultWinner.className = 'result-winner';
    const resMeta = document.createElement('div');
    resMeta.className = 'result-meta';
    this.resultDuration = document.createElement('span');
    this.resultSeed = document.createElement('span');
    resMeta.append(this.resultDuration, this.resultSeed);
    resHeader.append(this.resultReason, this.resultWinner, resMeta);

    const statsTable = document.createElement('div');
    statsTable.className = 'stats-table';
    const head = document.createElement('div');
    head.className = 'stats-head';
    this.statsHeadP1 = document.createElement('span');
    this.statsHeadP1.className = 'c1';
    this.statsHeadP1.textContent = defaultP1Def.displayName;
    const headMid = document.createElement('span');
    headMid.style.textAlign = 'center';
    headMid.style.color = 'var(--text-dim)';
    headMid.textContent = '数据对比';
    this.statsHeadP2 = document.createElement('span');
    this.statsHeadP2.className = 'c3';
    this.statsHeadP2.textContent = defaultP2Def.displayName;
    head.append(this.statsHeadP1, headMid, this.statsHeadP2);
    statsTable.appendChild(head);

    const metrics: readonly { key: string; label: string }[] = [
      { key: 'damage', label: '总输出伤害' },
      { key: 'dps', label: '有效 DPS' },
      { key: 'breaks', label: '破防次数' },
      { key: 'parries', label: '闪身反击' },
      { key: 'combo', label: '最高连击' },
      { key: 'ults', label: '蓄力爆拳' },
    ];
    for (const metric of metrics) {
      const row = document.createElement('div');
      row.className = 'stats-row';
      const v1 = document.createElement('span');
      v1.className = 'v1';
      const lbl = document.createElement('span');
      lbl.className = 'lbl';
      lbl.textContent = metric.label;
      const v2 = document.createElement('span');
      v2.className = 'v2';
      row.append(v1, lbl, v2);
      statsTable.appendChild(row);
      this.statCells[metric.key] = [v1, v2];
    }

    const resActions = document.createElement('div');
    resActions.className = 'result-actions';
    this.rematchBtn = document.createElement('button');
    this.rematchBtn.type = 'button';
    this.rematchBtn.className = 'rematch-btn';
    this.rematchBtn.textContent = '立即再战';
    this.rematchBtn.addEventListener('click', () => {
      this.rematchBtn.blur();
      this.clearPendingMatchupTimer();
      this.attemptAudioUnlock();
      this.controls.restartDuel();
    });

    const rematchBarWrap = document.createElement('div');
    rematchBarWrap.className = 'rematch-bar-wrap';
    const rematchTextRow = document.createElement('div');
    rematchTextRow.className = 'rematch-bar-text';
    this.rematchCountdownText = document.createElement('span');
    this.rematchHintText = document.createElement('span');
    this.rematchHintText.textContent = '点击面板暂停倒计时';
    rematchTextRow.append(this.rematchCountdownText, this.rematchHintText);
    const rematchTrack = document.createElement('div');
    rematchTrack.className = 'rematch-track';
    this.rematchFill = document.createElement('div');
    this.rematchFill.className = 'rematch-fill';
    rematchTrack.appendChild(this.rematchFill);
    rematchBarWrap.append(rematchTextRow, rematchTrack);

    resActions.append(this.rematchBtn, rematchBarWrap);
    this.resultPanel.append(resHeader, statsTable, resActions);

    this.root.append(
      this.hudTop,
      this.bannerWrap,
      this.ultCutinFlash,
      this.ultCutinTopRail,
      this.ultMoveStamp,
      barWrap,
    );
    this.host.append(
      this.letterboxTop,
      this.letterboxBottom,
      this.root,
      this.cornerDock,
      this.titleOverlay,
      this.resultPanel,
    );

    this.applyBarCollapseClasses();

    this.onPointerMoveBound = () => {
      this.lastPointerMoveMs = performance.now();
      this.directorBar.classList.remove('dimmed');
    };
    this.onAudioUnlockGestureBound = () => {
      if (!this.isAudioRunning()) {
        this.attemptAudioUnlock();
      }
    };
    this.onViewportTapCollapseBound = (e: Event) => {
      if (!this.compactMode || !this.drawerOpen) return;
      const target = e.target as Node | null;
      if (target && (this.directorBar.contains(target) || this.cornerDock.contains(target))) {
        return;
      }
      this.drawerOpen = false;
      this.applyBarCollapseClasses();
    };
    this.onKeyDownBound = (e: KeyboardEvent) => this.handleKeyDown(e);
    this.onResizeBound = () => {
      const nextCompact = isCompactViewport();
      if (nextCompact !== this.compactMode) {
        this.compactMode = nextCompact;
        if (nextCompact) {
          this.drawerOpen = false;
        }
        this.applyBarCollapseClasses();
        this.updateMatchupPillLabels(this.matchupDebounceTimer !== null);
      }
    };

    window.addEventListener('pointermove', this.onPointerMoveBound, { passive: true });
    window.addEventListener('touchend', this.onAudioUnlockGestureBound, { passive: true });
    window.addEventListener('click', this.onAudioUnlockGestureBound, { passive: true });
    window.addEventListener('pointerdown', this.onViewportTapCollapseBound, { passive: true });
    window.addEventListener('keydown', this.onKeyDownBound);
    window.addEventListener('resize', this.onResizeBound, { passive: true });
  }

  private attemptAudioUnlock(): void {
    if (!this.isAudioRunning()) {
      this.lastAudioUnlockFromSuspendedMs = performance.now();
    }
    this.onUserGestureUnlock();
  }

  private applyBarCollapseClasses(): void {
    const isCollapsed = this.compactMode ? !this.drawerOpen : this.desktopCollapsed;
    this.directorBar.classList.toggle('collapsed', isCollapsed);

    const hideCornerToggleOnDesktop = !this.compactMode && !this.desktopCollapsed;
    this.cornerToggleBtn.classList.toggle('desktop-hidden', hideCornerToggleOnDesktop);
    this.cornerToggleBtn.classList.toggle('active', this.compactMode && this.drawerOpen);

    const toggleText = this.compactMode && this.drawerOpen ? '✕ 收起' : '⚙ 控制';
    if (toggleText !== this.lastCornerToggleText) {
      this.lastCornerToggleText = toggleText;
      this.cornerToggleBtn.textContent = toggleText;
    }
  }

  private makeCtrlBtn(label: string, onClick: () => void): HTMLButtonElement {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'ctrl-btn';
    btn.textContent = label;
    btn.addEventListener('click', () => {
      btn.blur();
      this.lastDrawerInteractMs = performance.now();
      onClick();
    });
    return btn;
  }

  private makeMatchupPill(slot: MatchSlot): {
    btn: HTMLButtonElement;
    dot: HTMLElement;
    text: HTMLElement;
  } {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `ctrl-btn matchup-pill ${slot}`;
    btn.title = slot === 'p1' ? '切换左侧出战机甲' : '切换右侧出战机甲';
    const dot = document.createElement('span');
    dot.className = 'matchup-dot';
    const text = document.createElement('span');
    text.className = 'matchup-text';
    btn.append(dot, text);
    btn.addEventListener('click', () => {
      btn.blur();
      this.attemptAudioUnlock();
      this.cycleSlotMecha(slot);
    });
    return { btn, dot, text };
  }

  private clearPendingMatchupTimer(): void {
    if (this.matchupDebounceTimer !== null) {
      window.clearTimeout(this.matchupDebounceTimer);
      this.matchupDebounceTimer = null;
    }
    this.matchupP1Btn?.classList.remove('pending');
    this.matchupP2Btn?.classList.remove('pending');
  }

  private updateMatchupPillLabels(isPending: boolean): void {
    const updateOne = (
      slot: MatchSlot,
      id: MechaId,
      btn: HTMLButtonElement,
      dot: HTMLElement,
      text: HTMLElement,
    ): void => {
      const def = safeGetMechaDef(id);
      const fullName = def?.displayName ?? id;
      const theme = def?.themeCss ?? getDefaultThemeCss();
      const sideLabel = slot === 'p1' ? '左' : '右';
      text.textContent = this.compactMode
        ? `${sideLabel}:${getCompactMechaName(id, fullName)}`
        : `${sideLabel}: ${fullName} ↻`;
      dot.style.backgroundColor = theme.accent;
      btn.style.setProperty('--pill-accent', theme.accent);
      btn.style.setProperty('--pill-soft', theme.accentSoft);
      btn.style.setProperty('--pill-rgb', theme.accentRgb);
      btn.classList.toggle('pending', isPending);
    };

    updateOne('p1', this.selectedP1Id, this.matchupP1Btn, this.matchupP1Dot, this.matchupP1Text);
    updateOne('p2', this.selectedP2Id, this.matchupP2Btn, this.matchupP2Dot, this.matchupP2Text);
  }

  private cycleSlotMecha(slot: MatchSlot): void {
    const roster = MECHA_ORDER as readonly MechaId[];
    if (roster.length === 0) return;

    const currentId = slot === 'p1' ? this.selectedP1Id : this.selectedP2Id;
    const otherId = slot === 'p1' ? this.selectedP2Id : this.selectedP1Id;
    const idx = roster.indexOf(currentId);
    const nextId = roster[(idx + 1) % roster.length] ?? roster[0];

    // 撞机智能互换：选到对手当前机体时自动互换左右槽位，零混淆
    if (nextId === otherId) {
      const prevP1 = this.selectedP1Id;
      this.selectedP1Id = this.selectedP2Id;
      this.selectedP2Id = prevP1;
    } else if (slot === 'p1') {
      this.selectedP1Id = nextId;
    } else {
      this.selectedP2Id = nextId;
    }

    this.lastDrawerInteractMs = performance.now();
    this.updateMatchupPillLabels(true);

    this.clearPendingMatchupTimer();
    this.matchupP1Btn.classList.add('pending');
    this.matchupP2Btn.classList.add('pending');
    const nextMatchup: MatchupConfig = {
      p1: this.selectedP1Id,
      p2: this.selectedP2Id,
    };
    this.matchupDebounceTimer = window.setTimeout(() => {
      this.matchupDebounceTimer = null;
      this.matchupP1Btn.classList.remove('pending');
      this.matchupP2Btn.classList.remove('pending');
      this.controls.setMatchup?.(nextMatchup);
    }, MATCHUP_DEBOUNCE_MS);
  }

  private resolveUnitTheme(u: MechaHudState | undefined, fallbackId: MechaId): MechaThemeCss {
    if (u?.themeCss) return u.themeCss;
    const def = safeGetMechaDef(u?.id ?? fallbackId) ?? safeGetMechaDef(fallbackId);
    return def?.themeCss ?? getDefaultThemeCss();
  }

  private resolveUnitName(u: MechaHudState | undefined, fallbackId: MechaId): string {
    const raw = (u?.displayName ?? '').trim();
    if (raw) return raw;
    const def = safeGetMechaDef(u?.id ?? fallbackId) ?? safeGetMechaDef(fallbackId);
    return def?.displayName ?? fallbackId;
  }

  private applySeatThemeVars(slot: MatchSlot, theme: MechaThemeCss, dom: UnitDomRefs): void {
    const key = `${theme.primary}|${theme.accent}|${theme.accentSoft}|${theme.accentRgb}|${theme.glow}|${theme.deep}`;
    if (key !== dom.lastThemeKey) {
      dom.lastThemeKey = key;
      dom.slot.style.setProperty('--unit-primary', theme.primary);
      dom.slot.style.setProperty('--unit-accent', theme.accent);
      dom.slot.style.setProperty('--unit-accent-soft', theme.accentSoft);
      dom.slot.style.setProperty('--unit-accent-rgb', theme.accentRgb);
      dom.slot.style.setProperty('--unit-glow', theme.glow);
      dom.slot.style.setProperty('--unit-deep', theme.deep);
    }

    const prefix = `--${slot}`;
    this.host.style.setProperty(`${prefix}-primary`, theme.primary);
    this.host.style.setProperty(`${prefix}-accent`, theme.accent);
    this.host.style.setProperty(`${prefix}-accent-soft`, theme.accentSoft);
    this.host.style.setProperty(`${prefix}-accent-rgb`, theme.accentRgb);
    this.host.style.setProperty(`${prefix}-glow`, theme.glow);
    this.host.style.setProperty(`${prefix}-deep`, theme.deep);
  }

  private syncThemeAndIdentity(snap: MatchHudSnapshot): void {
    const p1Id = snap.p1MechaId ?? snap.p1.id;
    const p2Id = snap.p2MechaId ?? snap.p2.id;
    const p1Theme = this.resolveUnitTheme(snap.p1, p1Id);
    const p2Theme = this.resolveUnitTheme(snap.p2, p2Id);
    const p1Name = this.resolveUnitName(snap.p1, p1Id);
    const p2Name = this.resolveUnitName(snap.p2, p2Id);

    const seatKey = `${p1Id}:${p1Theme.accent}:${p1Theme.glow}|${p2Id}:${p2Theme.accent}:${p2Theme.glow}`;
    if (seatKey !== this.lastSeatThemeKey) {
      this.lastSeatThemeKey = seatKey;
      this.applySeatThemeVars('p1', p1Theme, this.p1Dom);
      this.applySeatThemeVars('p2', p2Theme, this.p2Dom);
    }

    if (p1Name !== this.p1Dom.lastDisplayName) {
      this.p1Dom.lastDisplayName = p1Name;
      this.p1Dom.nameEl.textContent = p1Name;
      this.titleM1.textContent = `1号机 · ${p1Name}`;
      this.statsHeadP1.textContent = p1Name;
    }
    if (p2Name !== this.p2Dom.lastDisplayName) {
      this.p2Dom.lastDisplayName = p2Name;
      this.p2Dom.nameEl.textContent = p2Name;
      this.titleM2.textContent = `2号机 · ${p2Name}`;
      this.statsHeadP2.textContent = p2Name;
    }

    this.lastSnapP1Id = p1Id;
    this.lastSnapP2Id = p2Id;

    if (
      this.matchupDebounceTimer === null &&
      (p1Id !== this.selectedP1Id || p2Id !== this.selectedP2Id)
    ) {
      this.selectedP1Id = p1Id;
      this.selectedP2Id = p2Id;
      this.updateMatchupPillLabels(false);
    }
  }

  private createUnitPanel(side: MatchSlot, unitLabel: string, displayName: string): UnitDomRefs {
    const slot = document.createElement('div');
    slot.className = `unit-slot ${side}`;

    const panel = document.createElement('div');
    panel.className = `unit-panel ${side}`;

    const header = document.createElement('div');
    header.className = 'unit-header';

    const titleGroup = document.createElement('div');
    titleGroup.className = 'unit-title-group';
    const codeEl = document.createElement('span');
    codeEl.className = 'unit-code';
    codeEl.textContent = unitLabel;
    const nameEl = document.createElement('span');
    nameEl.className = 'unit-name';
    nameEl.textContent = displayName;
    titleGroup.append(codeEl, nameEl);

    const tags = document.createElement('div');
    tags.className = 'unit-tags';
    const aiTag = document.createElement('span');
    aiTag.className = 'ai-tag';
    aiTag.textContent = '近身强攻';
    tags.append(aiTag);
    header.append(titleGroup, tags);

    // 护盾条
    const shieldWrap = document.createElement('div');
    shieldWrap.className = 'shield-bar-wrap';
    const shieldFill = document.createElement('div');
    shieldFill.className = 'shield-fill';
    shieldWrap.appendChild(shieldFill);

    // 双段主装甲血条
    const hpWrap = document.createElement('div');
    hpWrap.className = 'hp-bar-wrap';
    const hpDelayed = document.createElement('div');
    hpDelayed.className = 'hp-delayed';
    const hpFill = document.createElement('div');
    hpFill.className = 'hp-fill';
    const hpCoreLock = document.createElement('div');
    hpCoreLock.className = 'hp-core-lock';
    const hpValRow = document.createElement('div');
    hpValRow.className = 'hp-value';
    const hpText = document.createElement('span');
    const shieldText = document.createElement('span');
    hpValRow.append(hpText, shieldText);
    hpWrap.append(hpDelayed, hpFill, hpCoreLock, hpValRow);

    // 推进槽 + 蓄力爆拳槽
    const subBars = document.createElement('div');
    subBars.className = 'sub-bars';

    const boostMeter = document.createElement('div');
    boostMeter.className = 'mini-meter boost-meter';
    const boostLabelRow = document.createElement('div');
    boostLabelRow.className = 'mini-label-row';
    const boostLbl = document.createElement('span');
    boostLbl.textContent = '体力';
    const boostText = document.createElement('span');
    boostLabelRow.append(boostLbl, boostText);
    const boostTrack = document.createElement('div');
    boostTrack.className = 'mini-track';
    const boostFill = document.createElement('div');
    boostFill.className = 'mini-fill boost-fill';
    boostTrack.appendChild(boostFill);
    boostMeter.append(boostLabelRow, boostTrack);

    const ultMeter = document.createElement('div');
    ultMeter.className = 'mini-meter ult-meter';
    const ultLabelRow = document.createElement('div');
    ultLabelRow.className = 'mini-label-row';
    const ultLbl = document.createElement('span');
    ultLbl.textContent = '爆拳';
    const ultText = document.createElement('span');
    ultText.className = 'ult-status-text';
    ultLabelRow.append(ultLbl, ultText);
    const ultTrack = document.createElement('div');
    ultTrack.className = 'mini-track ult-track';
    const ultFill = document.createElement('div');
    ultFill.className = `mini-fill ult-fill ${side}`;
    ultTrack.appendChild(ultFill);
    ultMeter.append(ultLabelRow, ultTrack);

    subBars.append(boostMeter, ultMeter);

    const comboFloat = document.createElement('div');
    comboFloat.className = 'combo-float';
    comboFloat.textContent = '2 连击';

    // v4.3 紧凑重创徽记（紧贴顶栏血条下沿外侧，与 comboFloat 左右错位，每机最多 1 枚）
    const damageStamp = document.createElement('div');
    damageStamp.className = 'damage-stamp';
    const damageStampVal = document.createElement('span');
    damageStampVal.className = 'damage-stamp-val';
    const damageStampTag = document.createElement('span');
    damageStampTag.className = 'damage-stamp-tag';
    damageStamp.append(damageStampVal, damageStampTag);

    panel.append(header, shieldWrap, hpWrap, subBars);
    slot.append(panel, comboFloat, damageStamp);

    const marker = document.createElement('span');
    marker.className = 'fighter-marker';
    marker.hidden = true;
    this.root.appendChild(marker);
    return {
      side,
      marker,
      codeEl,
      slot,
      panel,
      nameEl,
      aiTag,
      shieldWrap,
      shieldFill,
      hpDelayed,
      hpFill,
      hpCoreLock,
      hpText,
      shieldText,
      boostFill,
      boostText,
      ultMeter,
      ultTrack,
      ultFill,
      ultText,
      comboFloat,
      damageStamp,
      damageStampVal,
      damageStampTag,
      lastUltStage: 'idle',
      lastUltText: '',
      lastUltTelegraphStr: '0',
      lastDamageSeq: 0,
      panelShakeUntilMs: 0,
      delayedFlashUntilMs: 0,
      damageStampUntilMs: 0,
      lastThemeKey: '',
      lastDisplayName: displayName,
    };
  }

  private toggleMinimalHud(): void {
    this.minimalHud = !this.minimalHud;
    this.root.classList.toggle('hud-minimal', this.minimalHud);
    this.lastPointerMoveMs = performance.now();
    this.directorBar.classList.remove('dimmed');
  }

  private handleKeyDown(e: KeyboardEvent): void {
    if (e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;

    let handled = true;
    switch (e.code) {
      case 'KeyR':
        this.clearPendingMatchupTimer();
        this.controls.restartDuel();
        break;
      case 'Space':
        e.preventDefault();
        if (!this.titleOverlay.classList.contains('hidden')) {
          this.controls.startDuel();
        } else {
          this.controls.togglePause();
        }
        break;
      case 'Enter':
        if (!this.titleOverlay.classList.contains('hidden')) {
          e.preventDefault();
          this.controls.startDuel();
        } else if (!this.resultPanel.classList.contains('hidden')) {
          e.preventDefault();
          this.clearPendingMatchupTimer();
          this.controls.restartDuel();
        } else {
          handled = false;
        }
        break;
      case 'BracketLeft': {
        const idx = SPEED_STEPS.indexOf(this.lastSpeed);
        if (idx > 0) this.controls.setPlaybackSpeed(SPEED_STEPS[idx - 1]);
        break;
      }
      case 'BracketRight': {
        const idx = SPEED_STEPS.indexOf(this.lastSpeed);
        if (idx >= 0 && idx < SPEED_STEPS.length - 1) {
          this.controls.setPlaybackSpeed(SPEED_STEPS[idx + 1]);
        }
        break;
      }
      case 'KeyM':
        this.controls.toggleMute();
        break;
      case 'KeyH':
        this.toggleMinimalHud();
        break;
      case 'KeyQ':
        this.controls.setQuality(this.lastQuality === 'high' ? 'standard' : 'high');
        break;
      default:
        handled = false;
        break;
    }

    if (handled) {
      this.attemptAudioUnlock();
      this.lastPointerMoveMs = performance.now();
      this.directorBar.classList.remove('dimmed');
    }
  }

  private syncControlToggles(snap: MatchHudSnapshot, audioRunning: boolean): void {
    if (snap.playbackSpeed !== this.lastSpeed) {
      this.speedButtons.get(this.lastSpeed)?.classList.remove('active');
      this.speedButtons.get(snap.playbackSpeed)?.classList.add('active');
      this.lastSpeed = snap.playbackSpeed;
    }

    if (snap.quality !== this.lastQuality) {
      this.lastQuality = snap.quality;
      this.qualityBtn.textContent = `画质: ${snap.quality === 'high' ? '高' : '标准'}`;
    }

    const reducedFlash = Boolean(snap.reducedFlash);
    if (reducedFlash !== this.lastReducedFlash) {
      this.lastReducedFlash = reducedFlash;
      this.softFxBtn.textContent = reducedFlash ? '柔和特效: 开' : '柔和特效: 关';
      this.softFxBtn.classList.toggle('active', reducedFlash);
    }

    const needsUnlock = !snap.muted && !audioRunning;
    const muteKey = `${snap.muted ? 'M' : 'U'}_${needsUnlock ? 'LOCK' : 'RUN'}_${this.compactMode ? 'C' : 'D'}_${this.desktopCollapsed ? 'H' : 'S'}`;

    if (snap.muted !== this.lastMuted || muteKey !== this.lastCornerAudioState) {
      this.lastMuted = snap.muted;
      this.lastCornerAudioState = muteKey;

      if (snap.muted) {
        this.muteBtn.textContent = '音效: 关';
        this.muteBtn.classList.add('warn');
      } else if (needsUnlock) {
        this.muteBtn.textContent = '点此开声';
        this.muteBtn.classList.add('warn');
      } else {
        this.muteBtn.textContent = '音效: 开';
        this.muteBtn.classList.remove('warn');
      }

      this.cornerAudioBtn.classList.toggle('audio-needs-unlock', needsUnlock);
      this.cornerAudioBtn.classList.toggle('muted-warn', snap.muted);

      const showCornerAudio = this.compactMode || this.desktopCollapsed || needsUnlock;
      this.cornerAudioBtn.classList.toggle('hidden', !showCornerAudio);

      if (needsUnlock) {
        this.cornerAudioBtn.textContent = this.compactMode ? '🔇 点此开声' : '🔇 点击开启音效';
      } else if (snap.muted) {
        this.cornerAudioBtn.textContent = '🔇';
      } else {
        this.cornerAudioBtn.textContent = '🔊';
      }
    }

    if (snap.isPaused !== this.lastPaused) {
      this.lastPaused = snap.isPaused;
      this.pauseBtn.textContent = snap.isPaused ? '继续' : '暂停';
      this.pauseBtn.classList.toggle('active', snap.isPaused);
    }
  }

  private resetTransientUiState(): void {
    this.lastUltCharge = false;
    this.ultRetractActive = false;
    this.ultRetractHardCapMs = 0;
    this.ultImpactRevealUntilMs = 0;
    this.minLbAfterUlt = 1;
    this.lastUltMoveKey = '';
    this.lastCinemaFade = false;

    this.root.classList.remove('ult-charge', 'ult-impact-reveal', 'cinema-fade');
    this.cornerDock.classList.remove('ult-charge', 'cinema-fade');
    this.letterboxTop.classList.remove('ult-charge', 'ult-retract');
    this.letterboxBottom.classList.remove('ult-charge', 'ult-retract');
    this.ultCutinFlash.classList.remove('visible', 'p1', 'p2');
    this.ultCutinTopRail.classList.remove('visible', 'p1', 'p2');
    this.ultMoveStamp.classList.remove('visible', 'p1', 'p2');
    this.bannerWrap.classList.remove('suppress-ult');

    this.resetUnitDamageFx(this.p1Dom, 0);
    this.resetUnitDamageFx(this.p2Dom, 0);
  }

  private resetUnitDamageFx(dom: UnitDomRefs, seq: number): void {
    dom.lastDamageSeq = seq;
    dom.panelShakeUntilMs = 0;
    dom.delayedFlashUntilMs = 0;
    dom.damageStampUntilMs = 0;
    dom.panel.classList.remove('dmg-shake-heavy', 'dmg-shake-break', 'dmg-shake-ult');
    dom.hpDelayed.classList.remove('is-heavy', 'is-ult');
    dom.damageStamp.classList.remove('visible', 'tier-heavy', 'tier-break', 'tier-ult');
  }

  private resolveUltCasterSlot(snap: MatchHudSnapshot): MatchSlot | null {
    if (snap.ultCasterSlot === 'p1' || snap.ultCasterSlot === 'p2') {
      return snap.ultCasterSlot;
    }
    if (snap.ultCasterId) {
      const p1Match = snap.ultCasterId === snap.p1.id;
      const p2Match = snap.ultCasterId === snap.p2.id;
      if (p1Match && !p2Match) return 'p1';
      if (p2Match && !p1Match) return 'p2';
    }
    return null;
  }

  private showUltMoveStamp(snap: MatchHudSnapshot): void {
    const casterSlot: MatchSlot = this.resolveUltCasterSlot(snap) ?? 'p1';
    const casterUnit = casterSlot === 'p1' ? snap.p1 : snap.p2;
    const casterId = casterUnit.id;
    const casterDef = safeGetMechaDef(casterId);
    const theme = this.resolveUnitTheme(casterUnit, casterId);
    const moveName =
      (snap.ultMoveName ?? '').trim() ||
      (casterUnit.ultMoveName ?? '').trim() ||
      casterDef?.ultMoveName ||
      '';
    const subName =
      (casterUnit.ultMoveSubName ?? '').trim() || casterDef?.ultMoveSubName || '';
    const codename = casterDef?.codename || casterUnit.displayName || '';
    const tagText = codename ? `${codename} // 终极必杀` : '终极必杀';
    const key = `${casterSlot}:${casterId}:${moveName}:${theme.accent}`;
    if (key === this.lastUltMoveKey && this.ultMoveStamp.classList.contains('visible')) {
      return;
    }
    this.lastUltMoveKey = key;

    const applyThemeVars = (el: HTMLElement): void => {
      el.classList.toggle('p1', casterSlot === 'p1');
      el.classList.toggle('p2', casterSlot === 'p2');
      el.style.setProperty('--unit-primary', theme.primary);
      el.style.setProperty('--unit-accent', theme.accent);
      el.style.setProperty('--unit-accent-soft', theme.accentSoft);
      el.style.setProperty('--unit-accent-rgb', theme.accentRgb);
      el.style.setProperty('--unit-glow', theme.glow);
      el.style.setProperty('--unit-deep', theme.deep);
    };
    applyThemeVars(this.ultCutinFlash);
    applyThemeVars(this.ultCutinTopRail);
    applyThemeVars(this.ultMoveStamp);

    const activeEmblemStyle: MechaEmblemStyle =
      MECHA_REGISTRY[casterId]?.emblemStyle ?? 'hex_core';
    if (!this.ultEmblemSvgs.has(activeEmblemStyle)) {
      const created = createMechaEmblemSvg(activeEmblemStyle);
      this.ultEmblemSvgs.set(activeEmblemStyle, created);
      this.ultCutinEmblemBadge.appendChild(created);
    }
    for (const [style, svg] of this.ultEmblemSvgs.entries()) {
      svg.style.display = style === activeEmblemStyle ? 'block' : 'none';
    }

    this.ultCutinTag.textContent = tagText;
    this.ultMoveTitle.textContent = moveName;
    this.ultMoveSub.textContent = subName;
    this.ultMoveSub.hidden = subName.length === 0;

    this.ultCutinFlash.classList.remove('visible');
    this.ultCutinTopRail.classList.remove('visible');
    this.ultMoveStamp.classList.remove('visible');
    void this.ultMoveStamp.offsetWidth;
    this.ultCutinFlash.classList.add('visible');
    this.ultCutinTopRail.classList.add('visible');
    this.ultMoveStamp.classList.add('visible');
  }

  private syncUnitDamageFeedback(
    dom: UnitDomRefs,
    u: MechaHudState,
    snap: MatchHudSnapshot,
    now: number,
  ): void {
    const seq = u.lastDamageSeq ?? 0;
    if (seq < dom.lastDamageSeq) {
      this.resetUnitDamageFx(dom, seq);
    } else if (seq > dom.lastDamageSeq) {
      dom.lastDamageSeq = seq;
      const tier = u.lastDamageTier;
      if (tier === 'heavy' || tier === 'break' || tier === 'ult') {
        const isUlt = tier === 'ult';
        const isBreak = tier === 'break';
        const shakeCls = isUlt
          ? 'dmg-shake-ult'
          : isBreak
          ? 'dmg-shake-break'
          : 'dmg-shake-heavy';
        const delayCls = isUlt ? 'is-ult' : 'is-heavy';

        if (isUlt) {
          const victimSlot: MatchSlot = u.slot ?? dom.side;
          const attackerSlot: MatchSlot =
            this.resolveUltCasterSlot(snap) ?? (victimSlot === 'p1' ? 'p2' : 'p1');
          const attackerUnit = attackerSlot === 'p1' ? snap.p1 : snap.p2;
          const attackerTheme = this.resolveUnitTheme(attackerUnit, attackerUnit.id);
          dom.panel.style.setProperty('--dmg-flash-accent', attackerTheme.accent);
          dom.panel.style.setProperty('--dmg-flash-rgb', attackerTheme.accentRgb);
        } else if (isBreak) {
          dom.panel.style.setProperty('--dmg-flash-accent', '#ff5566');
          dom.panel.style.setProperty('--dmg-flash-rgb', '255, 85, 102');
        } else {
          dom.panel.style.setProperty('--dmg-flash-accent', '#ff4d5e');
          dom.panel.style.setProperty('--dmg-flash-rgb', '255, 77, 94');
        }

        const amt = Math.round(u.lastDamageAmount ?? 0);
        const rawTag = (u.lastDamageTag ?? '').trim();
        const tag = rawTag || (isUlt ? '重创!' : isBreak ? '破防' : '');
        const shouldShowStamp = amt > 0 || tag.length > 0;

        // 批量清除 -> 单次强制回流 -> 重触发，避免多段 reflow 抖动
        dom.panel.classList.remove('dmg-shake-heavy', 'dmg-shake-break', 'dmg-shake-ult');
        dom.hpDelayed.classList.remove('is-heavy', 'is-ult');
        if (shouldShowStamp) {
          dom.damageStampVal.textContent = amt > 0 ? `-${amt}` : '';
          dom.damageStampVal.classList.toggle('empty', amt <= 0);
          dom.damageStampTag.textContent = tag;
          dom.damageStampTag.classList.toggle('empty', tag.length === 0);
          dom.damageStamp.classList.remove('visible', 'tier-heavy', 'tier-break', 'tier-ult');
        }

        void dom.panel.offsetWidth;

        dom.panel.classList.add(shakeCls);
        dom.panelShakeUntilMs = now + (isUlt ? 300 : 180);

        dom.hpDelayed.classList.add(delayCls);
        dom.delayedFlashUntilMs = now + (isUlt ? 460 : 320);

        if (shouldShowStamp) {
          dom.damageStamp.classList.add(
            'visible',
            isUlt ? 'tier-ult' : isBreak ? 'tier-break' : 'tier-heavy',
          );
          dom.damageStampUntilMs = now + 870;
        }
      }
    }

    if (dom.panelShakeUntilMs > 0 && now >= dom.panelShakeUntilMs) {
      dom.panelShakeUntilMs = 0;
      dom.panel.classList.remove('dmg-shake-heavy', 'dmg-shake-break', 'dmg-shake-ult');
    }
    if (dom.delayedFlashUntilMs > 0 && now >= dom.delayedFlashUntilMs) {
      dom.delayedFlashUntilMs = 0;
      dom.hpDelayed.classList.remove('is-heavy', 'is-ult');
    }
    if (dom.damageStampUntilMs > 0 && now >= dom.damageStampUntilMs) {
      dom.damageStampUntilMs = 0;
      dom.damageStamp.classList.remove('visible', 'tier-heavy', 'tier-break', 'tier-ult');
    }
  }

  // ============================================================================
  // 每帧轻量化快照同步
  // ============================================================================

  /** 以对战席位或玩家名标识双方，同款机甲也能独立跟随。坐标为相机投影后的 NDC。 */
  public syncFighterMarkers(
    mine: MatchSlot | 'spectator',
    a: { x: number; y: number; z: number } | null,
    b: { x: number; y: number; z: number } | null,
    names?: { readonly p1?: string; readonly p2?: string },
  ): void {
    const stacked = a && b && Math.abs(a.x - b.x) * window.innerWidth < 124
      && Math.abs(a.y - b.y) * window.innerHeight < 76;
    this.syncFighterMarker(this.p1Dom, mine, a, false, names?.p1);
    this.syncFighterMarker(this.p2Dom, mine, b, !!stacked, names?.p2);
  }

  private syncFighterMarker(
    dom: UnitDomRefs,
    mine: MatchSlot | 'spectator',
    point: { x: number; y: number; z: number } | null,
    stacked: boolean,
    customName?: string,
  ): void {
    const { marker, codeEl, side } = dom;
    const spectator = mine === 'spectator';
    const friendly = spectator ? side === 'p1' : side === mine;
    const fallback = spectator ? (friendly ? '1号机' : '2号机') : (friendly ? '我方' : '对手');
    const label = formatFighterMarkerName(customName) || fallback;
    if (marker.textContent !== label) {
      marker.textContent = codeEl.textContent = label;
    }
    const team = friendly ? 'blue' : 'orange';
    if (marker.dataset.team !== team) {
      marker.dataset.team = codeEl.dataset.team = team;
    }
    const visible = point && Math.abs(point.z) < 1 && Math.abs(point.x) < 1 && point.y > -1 && point.y < 1;
    if (marker.hidden === !!visible) marker.hidden = !visible;
    if (!visible || !point) return;
    const x = (1 + point.x) * window.innerWidth / 2;
    const y = (1 - point.y) * window.innerHeight / 2;
    marker.style.transform = 'translate3d(' + Math.round(x) + 'px,' + Math.round(y - (stacked ? 34 : 0)) + 'px,0) translate(-50%,-100%)';
  }

  public sync(snap: MatchHudSnapshot): void {
    const now = performance.now();
    const isTitle = snap.phase === 'title';
    const isResult = snap.phase === 'result';
    const audioRunning = this.isAudioRunning();

    if (
      isTitle ||
      (this.lastMatchNumber !== -1 && snap.matchNumber !== this.lastMatchNumber) ||
      snap.elapsedTime < this.lastElapsedTime - 0.5
    ) {
      this.resetTransientUiState();
    }
    this.lastMatchNumber = snap.matchNumber;
    this.lastElapsedTime = snap.elapsedTime;

    this.titleOverlay.classList.toggle('hidden', !isTitle);
    this.hudTop.classList.toggle('hidden', isTitle);
    this.directorBar.classList.toggle('hidden', isTitle);
    this.cornerDock.classList.toggle('hidden', isTitle);
    this.resultPanel.classList.toggle('hidden', !isResult);
    this.resultPanel.classList.toggle('result-left', isResult && snap.cameraMode === 'auto_cinematic');

    const lbRatio = isTitle ? 0 : Math.max(0, Math.min(1, snap.letterboxRatio));
    const lbStr = lbRatio.toFixed(3);
    if (lbStr !== this.lastLetterboxStr) {
      this.lastLetterboxStr = lbStr;
      this.letterboxTop.style.setProperty('--letterbox-ratio', lbStr);
      this.letterboxBottom.style.setProperty('--letterbox-ratio', lbStr);
    }

    // v4.3 雷电大招三拍 UI 配合：蓄力淡退 0.08 + 下黑边角标 -> 命中瞬爆角标瞬消、黑边 0.18s 退回、顶栏 0.08s 满亮
    const isKo = snap.phase === 'ko_slowmo';
    const isUltCharge = !isTitle && !isResult && !isKo && snap.isUltCinematicCharge === true;
    let justExitedUltCharge = false;
    if (isUltCharge !== this.lastUltCharge) {
      this.lastUltCharge = isUltCharge;
      if (isUltCharge) {
        this.ultRetractActive = false;
        this.ultRetractHardCapMs = 0;
        this.ultImpactRevealUntilMs = 0;
        this.root.classList.remove('ult-impact-reveal');
        this.letterboxTop.classList.remove('ult-retract');
        this.letterboxBottom.classList.remove('ult-retract');
        this.root.classList.add('ult-charge');
        this.cornerDock.classList.add('ult-charge');
        this.letterboxTop.classList.add('ult-charge');
        this.letterboxBottom.classList.add('ult-charge');
        this.showUltMoveStamp(snap);
      } else {
        justExitedUltCharge = true;
        this.ultCutinFlash.classList.remove('visible', 'p1', 'p2');
        this.ultCutinTopRail.classList.remove('visible', 'p1', 'p2');
        this.ultMoveStamp.classList.remove('visible', 'p1', 'p2');
        this.lastUltMoveKey = '';
        this.root.classList.remove('ult-charge');
        this.cornerDock.classList.remove('ult-charge');
        this.letterboxTop.classList.remove('ult-charge');
        this.letterboxBottom.classList.remove('ult-charge');
        if (!isTitle && !isResult) {
          this.ultImpactRevealUntilMs = now + 1200;
          this.root.classList.add('ult-impact-reveal');
          if (!isKo) {
            this.ultRetractActive = true;
            this.ultRetractHardCapMs = now + 1800;
            this.minLbAfterUlt = lbRatio;
            this.letterboxTop.classList.add('ult-retract');
            this.letterboxBottom.classList.add('ult-retract');
          }
        }
      }
    } else if (isUltCharge) {
      this.showUltMoveStamp(snap);
    }

    if (this.ultRetractActive && !justExitedUltCharge) {
      if (lbRatio < this.minLbAfterUlt) {
        this.minLbAfterUlt = lbRatio;
      }
      const newLetterboxEventStarted = lbRatio > this.minLbAfterUlt + 0.15;
      if (
        isTitle ||
        isResult ||
        isKo ||
        lbRatio <= 0.08 ||
        newLetterboxEventStarted ||
        now >= this.ultRetractHardCapMs
      ) {
        this.ultRetractActive = false;
        this.letterboxTop.classList.remove('ult-retract');
        this.letterboxBottom.classList.remove('ult-retract');
      }
    }

    if (
      !this.ultRetractActive &&
      this.ultImpactRevealUntilMs > 0 &&
      now >= this.ultImpactRevealUntilMs
    ) {
      this.ultImpactRevealUntilMs = 0;
      this.root.classList.remove('ult-impact-reveal');
    }

    const cinemaFade =
      !isTitle && !isResult && !isUltCharge && !this.ultRetractActive && lbRatio > 0.45;
    if (cinemaFade !== this.lastCinemaFade) {
      this.lastCinemaFade = cinemaFade;
      this.root.classList.toggle('cinema-fade', cinemaFade);
      this.cornerDock.classList.toggle('cinema-fade', cinemaFade);
    }

    this.syncControlToggles(snap, audioRunning);
    this.syncThemeAndIdentity(snap);

    if (isTitle) {
      this.autoStartNote.textContent =
        snap.autoStartCountdown !== null
          ? `${snap.autoStartCountdown.toFixed(1)} 秒后自动开战`
          : '准备就绪';
      return;
    }

    this.syncUnit(this.p1Dom, snap.p1, snap, now);
    this.syncUnit(this.p2Dom, snap.p2, snap, now);

    // 极净顶部中央时钟（彻底去除节点占领文字）
    this.clockDigits.textContent = snap.timeRemaining.toFixed(1);
    this.clockPanel.classList.toggle('overdrive', snap.isOverdrive);
    this.clockPanel.classList.toggle('critical', snap.timeRemaining <= 15.0);

    let statusText: string;
    if (snap.isPaused) {
      statusText = '已暂停';
    } else if (snap.phase === 'intro') {
      statusText = '楼顶降临';
    } else if (snap.phase === 'ko_slowmo') {
      statusText = '击倒';
    } else if (snap.isOverdrive) {
      statusText = `过载 ×${MATCH_CONFIG.overdrive.damageMultiplier.toFixed(2)}`;
    } else if (snap.clockPaused) {
      statusText = '爆拳蓄力';
    } else {
      statusText = `第 ${snap.matchNumber} 局`;
    }
    if (statusText !== this.lastClockStatusText) {
      this.lastClockStatusText = statusText;
      this.clockStatus.textContent = statusText;
    }

    // 动态战况横幅（蓄力特写与瞬爆退场期间抑制重复的旧版 ult 横幅，避免叠字或遮挡）
    const suppressUltBanner =
      snap.activeBanner?.type === 'ult' && (isUltCharge || this.ultRetractActive);
    this.bannerWrap.classList.toggle('suppress-ult', suppressUltBanner);

    if (snap.activeBanner) {
      if (snap.activeBanner.id !== this.lastBannerId) {
        this.lastBannerId = snap.activeBanner.id;
        this.bannerEl.dataset.kind = snap.activeBanner.type;
        this.bannerTitle.textContent = snap.activeBanner.title;
        this.bannerSub.textContent = snap.activeBanner.subtitle ?? '';
        this.bannerEl.style.setProperty('--banner-accent', snap.activeBanner.accentColor);
        this.bannerEl.classList.remove('show');
        void this.bannerEl.offsetWidth;
        this.bannerEl.classList.add('show');
      }
    } else if (this.lastBannerId !== -1) {
      this.lastBannerId = -1;
      this.bannerEl.classList.remove('show');
    }

    if (snap.fps !== this.lastFps) {
      this.lastFps = snap.fps;
      this.fpsReadout.textContent = `${snap.fps} FPS`;
    }

    if (this.compactMode) {
      if (this.drawerOpen && now - this.lastDrawerInteractMs > DRAWER_AUTO_COLLAPSE_MS) {
        this.drawerOpen = false;
        this.applyBarCollapseClasses();
      }
    } else if (isResult) {
      this.directorBar.classList.remove('dimmed');
    } else if (now - this.lastPointerMoveMs > BAR_IDLE_FADE_MS) {
      this.directorBar.classList.add('dimmed');
    }

    if (isResult && snap.result) {
      this.syncResultPanel(snap.result, snap, snap.autoRematchCountdown);
    }
  }

  private syncUnit(
    dom: UnitDomRefs,
    u: MechaHudState,
    snap: MatchHudSnapshot,
    now: number,
  ): void {
    this.syncUnitDamageFeedback(dom, u, snap, now);
    dom.panel.classList.toggle('armor-broken', u.isArmorBroken);
    dom.aiTag.textContent = u.aiTag;
    dom.aiTag.classList.toggle('phase2', u.coreShattered);

    dom.shieldWrap.classList.toggle('broken', u.shieldBroken);
    const shieldPct = u.shieldBroken
      ? Math.round(u.shieldRebootProgress * 100)
      : Math.round((u.shield / u.maxShield) * 100);
    dom.shieldFill.style.width = `${shieldPct}%`;

    const hpPct = Math.max(0, Math.min(100, (u.hp / u.maxHp) * 100));
    const delayedPct = Math.max(hpPct, Math.min(100, u.hpDelayedRatio * 100));
    dom.hpFill.style.width = `${hpPct.toFixed(2)}%`;
    dom.hpDelayed.style.width = `${delayedPct.toFixed(2)}%`;
    dom.hpCoreLock.classList.toggle('shattered', u.coreShattered);
    dom.hpText.textContent = `${Math.ceil(u.hp)}/${u.maxHp}`;
    dom.shieldText.textContent = u.shieldBroken
      ? `重启 ${Math.round(u.shieldRebootProgress * 100)}%`
      : `防御 ${Math.ceil(u.shield)}`;

    const boostPct = Math.round((u.boost / u.maxBoost) * 100);
    dom.boostFill.style.width = `${boostPct}%`;
    dom.boostFill.classList.toggle('overheated', u.boostOverheated);
    dom.boostText.textContent = u.boostOverheated ? '过热' : `${boostPct}%`;

    const ultPct = Math.max(0, Math.min(100, Math.floor(u.ultGauge)));
    const rawTelegraph = u.ultTelegraph ?? 0;
    const telegraph = rawTelegraph > 0 ? Math.min(1, rawTelegraph) : 0;

    let ultStage: UltCueStage = 'idle';
    if (telegraph > 0) {
      ultStage = 'telegraph';
    } else if (ultPct >= 100) {
      ultStage = 'ready';
    } else if (ultPct >= 80) {
      ultStage = 'near';
    }

    dom.ultFill.style.width = `${ultPct}%`;

    if (ultStage !== dom.lastUltStage) {
      dom.lastUltStage = ultStage;
      dom.ultMeter.classList.toggle('is-near', ultStage === 'near');
      dom.ultMeter.classList.toggle('is-ready', ultStage === 'ready');
      dom.ultMeter.classList.toggle('is-telegraph', ultStage === 'telegraph');
      dom.ultTrack.classList.toggle('ready', ultStage === 'ready');
    }

    const telegraphStr = telegraph > 0 ? telegraph.toFixed(2) : '0';
    if (telegraphStr !== dom.lastUltTelegraphStr) {
      dom.lastUltTelegraphStr = telegraphStr;
      dom.ultMeter.style.setProperty('--ult-telegraph', telegraphStr);
    }

    const ultStatusText =
      ultStage === 'telegraph'
        ? '爆发!'
        : ultStage === 'ready'
        ? '就绪'
        : ultStage === 'near'
        ? `${ultPct}% 将满`
        : `${ultPct}%`;
    if (ultStatusText !== dom.lastUltText) {
      dom.lastUltText = ultStatusText;
      dom.ultText.textContent = ultStatusText;
    }

    if (u.comboCount >= 2) {
      dom.comboFloat.textContent = `${u.comboCount} 连击`;
      dom.comboFloat.classList.add('visible');
    } else {
      dom.comboFloat.classList.remove('visible');
    }
  }

  private syncResultPanel(
    res: MatchResult,
    snap: MatchHudSnapshot,
    countdown: number | null,
  ): void {
    if (this.lastRenderedResult !== res) {
      this.lastRenderedResult = res;
      const p1Id = this.lastSnapP1Id;
      const p2Id = this.lastSnapP2Id;
      const winSlot: MatchSlot =
        res.winnerSlot === 'p1' || res.winnerSlot === 'p2'
          ? res.winnerSlot
          : res.winner === p1Id && p1Id !== p2Id
          ? 'p1'
          : 'p2';
      const winUnit = winSlot === 'p1' ? snap.p1 : snap.p2;
      const winTheme = this.resolveUnitTheme(winUnit, res.winner);
      const winName = this.resolveUnitName(winUnit, res.winner);
      const p1Label = this.p1Dom.codeEl.textContent?.trim() || this.p1Dom.lastDisplayName;
      const p2Label = this.p2Dom.codeEl.textContent?.trim() || this.p2Dom.lastDisplayName;
      const winLabel = winSlot === 'p1' ? p1Label : p2Label;
      const winnerPrefix = winLabel && winLabel !== winName ? `${winLabel} · ` : '';
      this.statsHeadP1.textContent = p1Label;
      this.statsHeadP2.textContent = p2Label;

      this.resultReason.textContent =
        res.reason === 'ko' ? '击倒获胜' : '时间耗尽 · 判定获胜';
      this.resultWinner.textContent = `${winnerPrefix}${winName} 胜`;
      this.resultWinner.style.color = winTheme.accentSoft;
      this.resultDuration.textContent = `用时 ${res.duration.toFixed(1)}s`;
      this.resultSeed.textContent = `编号 #${(res.seed % 100000).toString().padStart(5, '0')}`;

      const s1 = res.slotStats?.p1 ?? res.stats[p1Id] ?? res.stats.valkyrie;
      const s2 = res.slotStats?.p2 ?? res.stats[p2Id] ?? res.stats.ronin;
      const dur = Math.max(0.1, res.duration);
      this.setStatRow('damage', `${s1?.damageDealt ?? 0}`, `${s2?.damageDealt ?? 0}`);
      this.setStatRow(
        'dps',
        `${((s1?.damageDealt ?? 0) / dur).toFixed(1)}`,
        `${((s2?.damageDealt ?? 0) / dur).toFixed(1)}`,
      );
      this.setStatRow(
        'breaks',
        `${s1?.armorBreaksInflicted ?? 0}`,
        `${s2?.armorBreaksInflicted ?? 0}`,
      );
      this.setStatRow('parries', `${s1?.perfectParries ?? 0}`, `${s2?.perfectParries ?? 0}`);
      this.setStatRow('combo', `${s1?.maxCombo ?? 0} 连击`, `${s2?.maxCombo ?? 0} 连击`);
      this.setStatRow('ults', `${s1?.ultsUsed ?? 0}`, `${s2?.ultsUsed ?? 0}`);
    }

    if (countdown !== null) {
      this.rematchCountdownText.textContent = `${countdown.toFixed(1)} 秒后自动下一局`;
      this.rematchHintText.textContent = '点击面板暂停倒计时';
      const pct = Math.max(
        0,
        Math.min(100, (countdown / MATCH_CONFIG.rematchAutoCountdown) * 100),
      );
      this.rematchFill.style.width = `${pct.toFixed(1)}%`;
    } else {
      this.rematchCountdownText.textContent = '已暂停自动再战';
      this.rematchHintText.textContent = '点击按钮随时再战';
      this.rematchFill.style.width = '0%';
    }
  }

  private setStatRow(key: string, v1: string, v2: string): void {
    const pair = this.statCells[key];
    if (!pair) return;
    pair[0].textContent = v1;
    pair[1].textContent = v2;
  }

  public dispose(): void {
    this.clearPendingMatchupTimer();
    window.removeEventListener('pointermove', this.onPointerMoveBound);
    window.removeEventListener('touchend', this.onAudioUnlockGestureBound);
    window.removeEventListener('click', this.onAudioUnlockGestureBound);
    window.removeEventListener('pointerdown', this.onViewportTapCollapseBound);
    window.removeEventListener('keydown', this.onKeyDownBound);
    window.removeEventListener('resize', this.onResizeBound);
    this.letterboxTop.remove();
    this.letterboxBottom.remove();
    this.root.remove();
    this.cornerDock.remove();
    this.titleOverlay.remove();
    this.resultPanel.remove();
  }
}
