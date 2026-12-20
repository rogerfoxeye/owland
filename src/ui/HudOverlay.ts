/**
 * IRON CLASH // 赛博楼顶机甲对拳 — 极净电影级 HUD & 观战控制台 (`src/ui/HudOverlay.ts`)
 *
 * - 一次性创建全部 DOM 并缓存引用，60fps `sync()` 零 DOM 重建与零 innerHTML 抖动
 * - 极净无干扰：移除中央节点占领冗余提示，顶部时钟极致干净利落
 * - 保留手机横屏极薄贴边血条 (<12%) 与右下角超小悬浮胶囊 + 5s 自动收起横向抽屉
 * - 冷银 / 电浆紫罗兰 (PEARL STRIKER) × 暗黑 / 炽金 (OBSIDIAN PHANTOM) 高级雨雾赛博电影色调
 */

import { MATCH_CONFIG } from '../config/balance';
import type {
  CameraMode,
  MatchHudSnapshot,
  MatchResult,
  MechaHudState,
  MechaId,
  PlaybackSpeed,
  QualityLevel,
  SpectatorControls,
} from '../types/game';

type UltCueStage = 'idle' | 'near' | 'ready' | 'telegraph';

interface UnitDomRefs {
  slot: HTMLElement;
  panel: HTMLElement;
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
}

const V4_UNIT_DISPLAY: Readonly<
  Record<MechaId, { readonly codeName: string; readonly cnName: string; readonly accentHex: string }>
> = {
  valkyrie: {
    codeName: 'PEARL STRIKER',
    cnName: '珍珠女武神',
    accentHex: '#C084FC',
  },
  ronin: {
    codeName: 'OBSIDIAN PHANTOM',
    cnName: '黑金暗影',
    accentHex: '#FFAA22',
  },
};

const V43_ULT_META: Readonly<
  Record<
    MechaId,
    {
      readonly moveName: string;
      readonly subName: string;
      readonly accentHex: string;
      readonly accentRgb: string;
    }
  >
> = {
  valkyrie: {
    moveName: '电浆裂空',
    subName: 'PLASMA RIFT',
    accentHex: '#b44cff',
    accentRgb: '180, 76, 255',
  },
  ronin: {
    moveName: '煌金陨星',
    subName: 'SOLAR METEOR',
    accentHex: '#ff981a',
    accentRgb: '255, 152, 26',
  },
};

const SPEED_STEPS: readonly PlaybackSpeed[] = [0.5, 1.0, 1.5];
const BAR_IDLE_FADE_MS = 4000;
const DRAWER_AUTO_COLLAPSE_MS = 5000;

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

  // 战况横幅与大招下黑边四字招式角标 DOM
  private readonly bannerWrap: HTMLElement;
  private readonly bannerEl: HTMLElement;
  private readonly bannerTitle: HTMLElement;
  private readonly bannerSub: HTMLElement;
  private readonly ultMoveStamp: HTMLElement;
  private readonly ultMoveTitle: HTMLElement;
  private readonly ultMoveSub: HTMLElement;
  private lastBannerId = -1;

  // 标题叠层 DOM
  private readonly titleOverlay: HTMLElement;
  private readonly launchBtn: HTMLButtonElement;
  private readonly autoStartNote: HTMLElement;

  // 底部导演控制台 + 右下角极简胶囊 DOM
  private readonly directorBar: HTMLElement;
  private readonly cornerDock: HTMLElement;
  private readonly cornerAudioBtn: HTMLButtonElement;
  private readonly cornerToggleBtn: HTMLButtonElement;
  private readonly pauseBtn: HTMLButtonElement;
  private readonly muteBtn: HTMLButtonElement;
  private readonly qualityBtn: HTMLButtonElement;
  private readonly freeLookChip: HTMLElement;
  private readonly fpsReadout: HTMLElement;
  private readonly camButtons = new Map<CameraMode, HTMLButtonElement>();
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
  private readonly statCells: Record<string, [HTMLElement, HTMLElement]> = {};
  private lastRenderedResult: MatchResult | null = null;

  // 交互与响应式折叠状态
  private minimalHud = false;
  private compactMode = isCompactViewport();
  private drawerOpen = false;
  private desktopCollapsed = false;
  private lastPointerMoveMs = performance.now();
  private lastDrawerInteractMs = performance.now();
  private lastAudioUnlockFromSuspendedMs = 0;

  // 脏值缓存
  private lastCameraMode: CameraMode = 'auto_cinematic';
  private lastSpeed: PlaybackSpeed = 1.0;
  private lastQuality: QualityLevel = 'high';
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

    this.p1Dom = this.createUnitPanel('p1', '1号机', V4_UNIT_DISPLAY.valkyrie.cnName);
    this.p2Dom = this.createUnitPanel('p2', '2号机', V4_UNIT_DISPLAY.ronin.cnName);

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

    // 2b. v4.3 雷电大招蓄力下黑边四字招式角标（绝不遮挡中央机甲脸部与拳锋）
    this.ultMoveStamp = document.createElement('div');
    this.ultMoveStamp.className = 'ult-move-stamp';
    const ultMoveAccentBar = document.createElement('div');
    ultMoveAccentBar.className = 'ult-move-accent';
    const ultMoveTextGroup = document.createElement('div');
    ultMoveTextGroup.className = 'ult-move-text-group';
    this.ultMoveTitle = document.createElement('div');
    this.ultMoveTitle.className = 'ult-move-title';
    this.ultMoveSub = document.createElement('div');
    this.ultMoveSub.className = 'ult-move-sub';
    ultMoveTextGroup.append(this.ultMoveTitle, this.ultMoveSub);
    const ultMoveAccentBarRight = document.createElement('div');
    ultMoveAccentBarRight.className = 'ult-move-accent right';
    this.ultMoveStamp.append(ultMoveAccentBar, ultMoveTextGroup, ultMoveAccentBarRight);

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
    const m1 = document.createElement('span');
    m1.className = 'm1';
    m1.textContent = '1号机 · 珍珠女武神';
    const vs = document.createElement('span');
    vs.className = 'vs';
    vs.textContent = 'VS';
    const m2 = document.createElement('span');
    m2.className = 'm2';
    m2.textContent = '2号机 · 黑金暗影';
    matchup.append(m1, vs, m2);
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
      '1-4 镜头 · 拖拽360°旋镜 · Space 暂停 · [/] 倍速 · R 重开 · M 音效 · Q 画质 · H UI';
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

    const matchGroup = document.createElement('div');
    matchGroup.className = 'bar-group';
    const restartBtn = this.makeCtrlBtn('重开 (R)', () => {
      this.attemptAudioUnlock();
      this.controls.restartDuel();
    });
    this.pauseBtn = this.makeCtrlBtn('暂停 (Space)', () => {
      this.attemptAudioUnlock();
      this.controls.togglePause();
    });
    matchGroup.append(restartBtn, this.pauseBtn);

    const camGroup = document.createElement('div');
    camGroup.className = 'bar-group';
    const camDefs: readonly { mode: CameraMode; label: string; extra?: string }[] = [
      { mode: 'auto_cinematic', label: '自动' },
      { mode: 'orbital', label: '环绕' },
      { mode: 'follow_p1', label: '1号机' },
      { mode: 'follow_p2', label: '2号机', extra: 'accent-p2' },
    ];
    for (const def of camDefs) {
      const btn = this.makeCtrlBtn(def.label, () => {
        this.attemptAudioUnlock();
        this.controls.setCameraMode(def.mode);
      });
      if (def.extra) btn.classList.add(def.extra);
      if (def.mode === 'auto_cinematic') btn.classList.add('active');
      this.camButtons.set(def.mode, btn);
      camGroup.appendChild(btn);
    }
    this.freeLookChip = document.createElement('span');
    this.freeLookChip.className = 'free-look-chip';
    this.freeLookChip.textContent = '自由视角';
    camGroup.appendChild(this.freeLookChip);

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
    sysGroup.append(this.muteBtn, this.qualityBtn, uiBtn, collapseBtn, this.fpsReadout);

    this.directorBar.append(matchGroup, camGroup, speedGroup, sysGroup);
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
    head.innerHTML =
      '<span class="c1">珍珠女武神</span><span style="text-align:center;color:var(--text-dim)">数据对比</span><span class="c3">黑金暗影</span>';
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

    this.root.append(this.hudTop, this.bannerWrap, this.ultMoveStamp, barWrap);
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

  private createUnitPanel(side: 'p1' | 'p2', unitLabel: string, codename: string): UnitDomRefs {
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
    nameEl.textContent = codename;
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

    return {
      slot,
      panel,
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
          this.controls.restartDuel();
        } else {
          handled = false;
        }
        break;
      case 'Digit1':
        this.controls.setCameraMode('auto_cinematic');
        break;
      case 'Digit2':
        this.controls.setCameraMode('orbital');
        break;
      case 'Digit3':
        this.controls.setCameraMode('follow_p1');
        break;
      case 'Digit4':
        this.controls.setCameraMode('follow_p2');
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
    if (snap.cameraMode !== this.lastCameraMode) {
      this.camButtons.get(this.lastCameraMode)?.classList.remove('active');
      this.camButtons.get(snap.cameraMode)?.classList.add('active');
      this.lastCameraMode = snap.cameraMode;
    }

    if (snap.playbackSpeed !== this.lastSpeed) {
      this.speedButtons.get(this.lastSpeed)?.classList.remove('active');
      this.speedButtons.get(snap.playbackSpeed)?.classList.add('active');
      this.lastSpeed = snap.playbackSpeed;
    }

    if (snap.quality !== this.lastQuality) {
      this.lastQuality = snap.quality;
      this.qualityBtn.textContent = `画质: ${snap.quality === 'high' ? '高' : '标准'}`;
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
    this.ultMoveStamp.classList.remove('visible');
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

  private showUltMoveStamp(snap: MatchHudSnapshot): void {
    const caster: MechaId = snap.ultCasterId === 'ronin' ? 'ronin' : 'valkyrie';
    const meta = V43_ULT_META[caster];
    const moveName = (snap.ultMoveName ?? '').trim() || meta.moveName;
    const key = `${caster}:${moveName}`;
    if (key === this.lastUltMoveKey && this.ultMoveStamp.classList.contains('visible')) {
      return;
    }
    this.lastUltMoveKey = key;
    this.ultMoveStamp.classList.toggle('p1', caster === 'valkyrie');
    this.ultMoveStamp.classList.toggle('p2', caster === 'ronin');
    this.ultMoveStamp.style.setProperty('--ult-move-accent', meta.accentHex);
    this.ultMoveStamp.style.setProperty('--ult-move-rgb', meta.accentRgb);
    this.ultMoveTitle.textContent = moveName;
    this.ultMoveSub.textContent = meta.subName;
    this.ultMoveStamp.classList.remove('visible');
    void this.ultMoveStamp.offsetWidth;
    this.ultMoveStamp.classList.add('visible');
  }

  private syncUnitDamageFeedback(
    dom: UnitDomRefs,
    u: MechaHudState,
    ultCasterId: MechaId | null | undefined,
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
          const attackerId: MechaId =
            ultCasterId === 'valkyrie' || ultCasterId === 'ronin'
              ? ultCasterId
              : u.id === 'valkyrie'
              ? 'ronin'
              : 'valkyrie';
          const attackerMeta = V43_ULT_META[attackerId];
          dom.panel.style.setProperty('--dmg-flash-accent', attackerMeta.accentHex);
          dom.panel.style.setProperty('--dmg-flash-rgb', attackerMeta.accentRgb);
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
        this.ultMoveStamp.classList.remove('visible');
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

    if (isTitle) {
      this.autoStartNote.textContent =
        snap.autoStartCountdown !== null
          ? `${snap.autoStartCountdown.toFixed(1)} 秒后自动开战`
          : '准备就绪';
      return;
    }

    this.syncUnit(this.p1Dom, snap.p1, snap.ultCasterId, now);
    this.syncUnit(this.p2Dom, snap.p2, snap.ultCasterId, now);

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

    this.freeLookChip.classList.toggle('visible', snap.isUserCameraOverride);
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
      this.syncResultPanel(snap.result, snap.autoRematchCountdown);
    }
  }

  private syncUnit(
    dom: UnitDomRefs,
    u: MechaHudState,
    ultCasterId: MechaId | null | undefined,
    now: number,
  ): void {
    this.syncUnitDamageFeedback(dom, u, ultCasterId, now);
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

  private syncResultPanel(res: MatchResult, countdown: number | null): void {
    if (this.lastRenderedResult !== res) {
      this.lastRenderedResult = res;
      const winMeta = V4_UNIT_DISPLAY[res.winner];
      this.resultReason.textContent =
        res.reason === 'ko' ? '击倒获胜' : '时间耗尽 · 判定获胜';
      this.resultWinner.textContent = `${winMeta.cnName} 胜`;
      this.resultWinner.style.color = winMeta.accentHex;
      this.resultDuration.textContent = `用时 ${res.duration.toFixed(1)}s`;
      this.resultSeed.textContent = `编号 #${(res.seed % 100000).toString().padStart(5, '0')}`;

      const s1 = res.stats.valkyrie;
      const s2 = res.stats.ronin;
      const dur = Math.max(0.1, res.duration);
      this.setStatRow('damage', `${s1.damageDealt}`, `${s2.damageDealt}`);
      this.setStatRow(
        'dps',
        `${(s1.damageDealt / dur).toFixed(1)}`,
        `${(s2.damageDealt / dur).toFixed(1)}`,
      );
      this.setStatRow('breaks', `${s1.armorBreaksInflicted}`, `${s2.armorBreaksInflicted}`);
      this.setStatRow('parries', `${s1.perfectParries}`, `${s2.perfectParries}`);
      this.setStatRow('combo', `${s1.maxCombo} 连击`, `${s2.maxCombo} 连击`);
      this.setStatRow('ults', `${s1.ultsUsed}`, `${s2.ultsUsed}`);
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
