/**
 * IRON CLASH // 铁拳对决 v6.0 — 主界面 3D 机库大厅与元循环 UI 控制器 (`src/ui/hub/HubApp.ts`)
 *
 * 完整包含 6 大模块：
 * 1. 登录 / 注册浮层（动态读取年级默认五年级 + 每年 9 月 1 日自动升年级温馨提示）
 * 2. 主界面 3D 机库大厅（中央 3D 机甲安全走廊零遮挡 + 极薄顶栏 + 升年级祝贺横幅 + 出击对决）
 * 3. 做题领奖抽屉 (QuizDrawer) + 5 题补给宝箱开箱 + 手机便捷数字键盘 + 温和思考环
 * 4. 补给抽卡抽屉 (GachaDrawer) + 零眩晕黑芯光斩揭晓演出 + 2×5 重复转碎片结果阵
 * 5. 个人卡包 (BagDrawer) + 三轴养成台 (UpgradeDrawer: Lv.1→30 / 0★→5★ / 2 槽芯片 + 前后斜纹微条)
 * 6. 多榜赛季排行榜 (LeaderboardDrawer: 胜场/最高连胜/单词量/语法 + 赛季切换 + Top 3 金属徽章 + 吸底自身排名)
 *
 * 安全规范：全部服务端与用户输入文本均使用 textContent 渲染，零外链资源，严格清理定时器与监听。
 */

import {
  ApiClient,
  ApiError,
  apiClient,
  type ChipDef,
  type EffectiveGradeInfo,
  type GachaPoolView,
  type GachaPullItem,
  type ShopOffer,
  type GradeDef,
  type LeaderboardBoardMeta,
  type LeaderboardResponse,
  type LobbyResponse,
  type MatchSession,
  type PublicCatalog,
  type QuizBankSummary,
  type QuizChestItem,
  type QuizCooldownCard,
  type QuizQuestion,
  type QuizSessionState,
  type QuizSubmitResponse,
  type RoomCheerEvent,
  type RoomSide,
  type RoomStreamStatus,
  type RoomSummary,
  type RoomView,
  type SeasonInfo,
  type User,
  type UserChipStack,
  type UserMecha,
  type VocabOverview,
  type Wallet,
} from '../../api/client';
import { MECHA_ORDER, MECHA_REGISTRY, getMechaDef, resolveMechaSkills } from '../../config/mechas';
import { hydrateRuntimeCatalog } from '../../config/catalogRuntime';
import type { MechaId } from '../../types/game';
import type { HubThemeMode } from '../EyeCareManager';
import {
  isFullscreenActive,
  isStandalonePwa,
  onFullscreenChange,
  toggleFullscreen,
  tryAutoFullscreenOnTouch,
} from '../fullscreen';
import './hub.css';
import './academy.css';
import { practiceSubjects, readPractice, recordPractice } from './practiceHistory';
import { ChestCeremony, type ChestVoiceEvent, type RevealCtaConfig } from './ChestCeremony';
import { createIconEl, createMechaEmblemEl, type HubIconName } from './icons';
import { LobbyMusicEngine } from './lobbyMusic';
import {
  QuizCoach,
  createCoachMascotEl,
  type CoachLineEvent,
  type CoachMood,
  type CoachPersona,
} from './quizCoach';
import './quizWidgets.css';
import { appendMathText } from './mathTypography';
import {
  QuizListenAudioController,
  createMathLivePreview,
  getQuestionTypeBadge,
  getRequiredPlotPointCount,
  insertTextIntoInput,
  normalizeMathInput,
  renderFillTextWidget,
  renderGridPlotWidget,
  renderListenChoiceWidget,
  renderMathSymbolDrawer,
  renderMultiBlankWidget,
  renderMultiChoiceWidget,
  renderOrderTokensWidget,
  renderPassageCard,
  renderQuizFigure,
  renderTrueFalseWidget,
} from './quizWidgets';

export type HubView = 'lobby' | 'quiz' | 'gacha' | 'shop' | 'bag' | 'upgrade' | 'leaderboard' | 'rooms' | 'settings';

export type HubRoomStreamEvent =
  | { readonly type: 'state'; readonly room: RoomView; readonly mySide: RoomSide | 'spectator' }
  | { readonly type: 'update'; readonly room: RoomView; readonly mySide: RoomSide | 'spectator' }
  | { readonly type: 'start'; readonly room: RoomView; readonly mySide: RoomSide | 'spectator' }
  | { readonly type: 'cheer'; readonly cheer: RoomCheerEvent; readonly room: RoomView; readonly mySide: RoomSide | 'spectator' }
  | { readonly type: 'finish'; readonly room: RoomView; readonly mySide: RoomSide | 'spectator' }
  | { readonly type: 'closed'; readonly reason?: string }
  | { readonly type: 'status'; readonly status: RoomStreamStatus };

export interface HubAppCallbacks {
  onDeployMatch(p1MechaId: MechaId, p2MechaId: MechaId, session?: MatchSession | null): void;
  onPreviewMecha(mechaId: MechaId): void;
  onReturnToHub(): void;
  onRoomBattleStart?(room: RoomView, mySide: RoomSide | 'spectator'): void;
  onRoomStreamEvent?(event: HubRoomStreamEvent): void;
}

export interface HubAppOptions {
  readonly api?: ApiClient;
  readonly initialMuted?: boolean;
  readonly initialLowFx?: boolean;
  readonly initialHubTheme?: HubThemeMode;
  readonly initialReducedFlash?: boolean;
  readonly initialRestReminderEnabled?: boolean;
  readonly onToggleMute?: () => boolean | void;
  readonly onToggleQuality?: () => boolean | void;
  readonly onSelectHubTheme?: (mode: HubThemeMode) => HubThemeMode | void;
  readonly onToggleReducedFlash?: () => boolean | void;
  readonly onToggleRestReminder?: () => boolean | void;
  readonly onStartEyeCareRest?: () => void;
  readonly getContinuousUsageMinutes?: () => number;
}

type HubSkillCategory = 'BASIC_COMBO' | 'DEFENSE' | 'OFFENSE' | 'ULTIMATE';

interface SkillSlotView {
  readonly category: HubSkillCategory;
  readonly slotIndex: number;
  readonly icon: HubIconName;
  readonly name: string;
  readonly summary: string;
  readonly tag: string;
  readonly unlocked: boolean;
}

const DEFAULT_GRADES: readonly GradeDef[] = [
  { id: 'g3', label: '三年级', order: 3, nextGradeId: 'g4', region: 'shenzhen', defaultDailyFullLimit: 25, textbookNote: '', enabled: true },
  { id: 'g4', label: '四年级', order: 4, nextGradeId: 'g5', region: 'shenzhen', defaultDailyFullLimit: 25, textbookNote: '', enabled: true },
  { id: 'g5', label: '五年级', order: 5, nextGradeId: 'g6', region: 'shenzhen', defaultDailyFullLimit: 30, textbookNote: '深圳北师大/牛津沪教/统编', enabled: true },
  { id: 'g6', label: '六年级', order: 6, nextGradeId: null, region: 'shenzhen', defaultDailyFullLimit: 30, textbookNote: '', enabled: true },
];

const RARITY_RANK: Readonly<Record<string, number>> = {
  R: 1,
  SR: 2,
  SSR: 3,
  UR: 4,
};

const DEFAULT_LB_BOARDS: readonly LeaderboardBoardMeta[] = [
  { key: 'wins', label: '胜场榜', unit: '胜' },
  { key: 'best_streak', label: '最高连胜榜', unit: '连胜' },
  { key: 'vocab_mastery', label: '单词量榜', unit: '词' },
  { key: 'grammar_mastery', label: '语法榜', unit: '题' },
];

function isPureStudyBoard(boardKey: string): boolean {
  return boardKey === 'vocab_mastery' || boardKey === 'grammar_mastery';
}

function resolveLeaderboardUnit(boardKey: string, metaUnit?: string): string {
  if (metaUnit && metaUnit.trim()) return metaUnit.trim();
  switch (boardKey) {
    case 'best_streak':
      return '连胜';
    case 'losses':
      return '负';
    case 'vocab_mastery':
      return '词';
    case 'grammar_mastery':
      return '题';
    case 'wins':
    default:
      return '胜';
  }
}

const CRYSTAL_PULL_COST = 160;
const LEVEL_COST_FALLBACK: readonly { readonly toLevel: number; readonly credits: number; readonly alloy: number }[] = [
  { toLevel: 2, credits: 280, alloy: 14 },
  { toLevel: 3, credits: 350, alloy: 18 },
  { toLevel: 4, credits: 420, alloy: 22 },
  { toLevel: 5, credits: 520, alloy: 28 },
  { toLevel: 6, credits: 620, alloy: 34 },
  { toLevel: 7, credits: 740, alloy: 40 },
  { toLevel: 8, credits: 860, alloy: 46 },
  { toLevel: 9, credits: 1000, alloy: 52 },
  { toLevel: 10, credits: 1160, alloy: 60 },
  { toLevel: 11, credits: 1340, alloy: 68 },
  { toLevel: 12, credits: 1520, alloy: 76 },
  { toLevel: 13, credits: 1720, alloy: 86 },
  { toLevel: 14, credits: 1940, alloy: 96 },
  { toLevel: 15, credits: 2160, alloy: 108 },
  { toLevel: 16, credits: 2400, alloy: 120 },
  { toLevel: 17, credits: 2680, alloy: 132 },
  { toLevel: 18, credits: 2960, alloy: 144 },
  { toLevel: 19, credits: 3280, alloy: 158 },
  { toLevel: 20, credits: 3600, alloy: 172 },
  { toLevel: 21, credits: 3960, alloy: 188 },
  { toLevel: 22, credits: 4320, alloy: 204 },
  { toLevel: 23, credits: 4720, alloy: 220 },
  { toLevel: 24, credits: 5120, alloy: 240 },
  { toLevel: 25, credits: 5520, alloy: 260 },
  { toLevel: 26, credits: 6000, alloy: 280 },
  { toLevel: 27, credits: 6480, alloy: 300 },
  { toLevel: 28, credits: 7000, alloy: 324 },
  { toLevel: 29, credits: 7560, alloy: 348 },
  { toLevel: 30, credits: 8160, alloy: 384 },
];
const QUIZ_COOLDOWN_STORAGE_KEY = 'owland_quiz_cooldown_card';
const QUIZ_TILT_STORAGE_KEY = 'owland_quiz_rival_tilt';
function normalizeFullwidthMath(raw: string): string {
  return normalizeMathInput(raw);
}

interface RoundSnapshot {
  readonly roundSize: number;
  readonly roundSlots: readonly ('pending' | 'correct' | 'wrong' | 'too_fast')[];
  readonly you: number;
  readonly rival: number;
  readonly tier: string;
}

function formatNum(n: number): string {
  return Math.max(0, Math.floor(n)).toLocaleString('zh-CN');
}

function formatSeasonRemaining(season: SeasonInfo | null): string {
  if (!season || !season.endsAt) return 'S1 · 30天赛季';
  const ms = Math.max(0, season.endsAt - Date.now());
  const days = Math.ceil(ms / (24 * 3600 * 1000));
  return days > 0 ? `${season.name} · 剩${days}天` : `${season.name} · 结算中`;
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function clear(node: HTMLElement): void {
  node.textContent = '';
}

const JADE_MECHA_ACCENT_MAP: Readonly<Record<string, { hex: string; rgb: string; deep: string }>> = {
  valkyrie: { hex: '#6f2dbd', rgb: '111, 45, 189', deep: '#4c1d85' },
  ronin: { hex: '#9a4a00', rgb: '154, 74, 0', deep: '#6c3400' },
  titan: { hex: '#b92018', rgb: '185, 32, 24', deep: '#7f1610' },
  phantom: { hex: '#006b80', rgb: '0, 107, 128', deep: '#004957' },
  wukong: { hex: '#0a6b45', rgb: '10, 107, 69', deep: '#074b30' },
  glacier: { hex: '#1b56b5', rgb: '27, 86, 181', deep: '#123b7d' },
  reaper: { hex: '#b0185b', rgb: '176, 24, 91', deep: '#7a103f' },
  raijin: { hex: '#4a6b00', rgb: '74, 107, 0', deep: '#324a00' },
};

function formatRarityColor(rarity: string, isJade = false): { hex: string; rgb: string } {
  if (isJade) {
    switch (rarity.toUpperCase()) {
      case 'UR':
        return { hex: '#9a4a00', rgb: '154, 74, 0' };
      case 'SSR':
        return { hex: '#6f2dbd', rgb: '111, 45, 189' };
      case 'SR':
        return { hex: '#006b80', rgb: '0, 107, 128' };
      default:
        return { hex: '#465b50', rgb: '70, 91, 80' };
    }
  }
  switch (rarity.toUpperCase()) {
    case 'UR':
      return { hex: '#f59e0b', rgb: '245, 158, 11' };
    case 'SSR':
      return { hex: '#b44cff', rgb: '180, 76, 255' };
    case 'SR':
      return { hex: '#38bdf8', rgb: '56, 189, 248' };
    default:
      return { hex: '#94a3b8', rgb: '148, 163, 184' };
  }
}

export class HubApp {
  private readonly host: HTMLElement;
  private readonly callbacks: HubAppCallbacks;
  private readonly api: ApiClient;
  private readonly options: HubAppOptions;

  // 核心 DOM 容器
  private readonly root: HTMLElement;
  private readonly topRail: HTMLElement;
  private readonly promoteBanner: HTMLElement;
  private readonly promoteText: HTMLElement;
  private readonly lobbyGrid: HTMLElement;
  private readonly bottomRail: HTMLElement;
  private readonly panelLayer: HTMLElement;
  private readonly gachaOverlay: HTMLElement;
  private readonly authOverlay: HTMLElement;
  private readonly toastLayer: HTMLElement;
  private readonly portraitGuard: HTMLElement;

  // 顶栏可变节点
  private readonly pilotNameEl: HTMLElement;
  private readonly gradeChipText: HTMLElement;
  private readonly seasonTextEl: HTMLElement;
  private readonly creditsPillEl: HTMLElement;
  private readonly ticketsPillEl: HTMLElement;
  private readonly crystalsPillEl: HTMLElement;
  private readonly alloyPillEl: HTMLElement;
  private readonly fuelPillEl: HTMLElement;
  private readonly creditsValEl: HTMLElement;
  private readonly ticketsValEl: HTMLElement;
  private readonly crystalsValEl: HTMLElement;
  private readonly alloyValEl: HTMLElement;
  private readonly fuelValEl: HTMLElement;
  private readonly deployTitleEl: HTMLElement;
  private readonly deploySubEl: HTMLElement;
  private readonly muteBtn: HTMLButtonElement;
  private readonly fullscreenBtn: HTMLButtonElement;
  private readonly stopFullscreenListener: () => void;
  private readonly offlineChip: HTMLElement;

  // 大厅可变节点
  private readonly portrait = new Image();
  private readonly practiceGrid = el('div', 'academy-practice');
  private readonly heroEmblemWrap: HTMLElement;
  private readonly heroTitleEl: HTMLElement;
  private readonly heroSubEl: HTMLElement;
  private readonly heroSlotsEl: HTMLElement;
  private readonly heroDailyEl: HTMLElement;
  private readonly heroStreakEl: HTMLElement;
  private readonly heroCtaBtn: HTMLButtonElement;
  private readonly heroCtaTextEl: HTMLElement;
  private readonly heroCtaBadgeEl: HTMLElement;
  private readonly summaryEyebrow: HTMLElement;
  private readonly summaryTitle: HTMLElement;
  private readonly summaryStats: HTMLElement;
  private readonly opponentSelect: HTMLSelectElement;
  private readonly deployBtn: HTMLButtonElement;
  private readonly navUpgradeDot: HTMLElement;

  // 认证表单节点
  private authMode: 'login' | 'register' = 'login';
  private readonly authTabLogin: HTMLButtonElement;
  private readonly authTabRegister: HTMLButtonElement;
  private readonly authDisplayNameField: HTMLElement;
  private readonly authGradeField: HTMLElement;
  private readonly authAutoPromoteRow: HTMLElement;
  private readonly authHintEl: HTMLElement;
  private readonly authUsernameInput: HTMLInputElement;
  private readonly authDisplayNameInput: HTMLInputElement;
  private readonly authPasswordInput: HTMLInputElement;
  private readonly authGradeSelect: HTMLSelectElement;
  private readonly authTermSelect: HTMLSelectElement;
  private readonly authAutoPromoteInput: HTMLInputElement;
  private readonly authErrorEl: HTMLElement;
  private readonly authErrorText: HTMLElement;
  private readonly authSubmitBtn: HTMLButtonElement;
  private readonly authOfflineBtn: HTMLButtonElement;

  // 数据状态
  private catalog: PublicCatalog | null = null;
  private user: User | null = null;
  private gradeInfo: EffectiveGradeInfo | null = null;
  private unitProgress: Record<string, number> = {};
  private wallet: Wallet = {
    credits: 300,
    alloy: 15,
    crystals: 0,
    tickets: 1,
    battleFuel: 1,
    maxBattleFuel: 6,
    battleFuelProgress: 0,
    questionsPerBattle: 10,
  };
  private mechas: UserMecha[] = [];
  private chips: UserChipStack[] = [];
  private season: SeasonInfo | null = null;
  private seasons: SeasonInfo[] = [];
  private lobby: LobbyResponse | null = null;
  private selectedMechaId: MechaId = MECHA_ORDER[0];
  private opponentMechaId: string = 'random';
  private activeView: HubView = 'lobby';
  private visible = false;
  private muted = false;
  private lowFx = false;
  private hubTheme: HubThemeMode = 'jade';
  private reducedFlash = false;
  private restReminderEnabled = true;
  private promoteDismissed = false;
  private guestOfflineMode = false;

  // 做题状态
  private quizSubject: string = 'all';
  private mathTopic = 'brackets';
  private quizSession: QuizSessionState | null = null;
  private quizQuestion: QuizQuestion | null = null;
  private quizResult: QuizSubmitResponse | null = null;
  private quizChosenIdx: number | null = null;
  private quizChosenIndices: number[] = [];
  private quizFillText = '';
  private quizFillTexts: string[] = [];
  private quizOrderPoolIndices: number[] = [];
  private quizPlotPoints: [number, number][] = [];
  private quizListenSlow = false;
  private quizListenPlays = 0;
  private readonly listenAudio = new QuizListenAudioController();
  private quizRequestSeq = 0;
  private quizScrolledResultForInstance = '';
  private quizHintOpen = false;
  private quizRoundSnapshot: RoundSnapshot | null = null;
  private quizPrevRoundTier: string | null = null;
  private quizLastBubble = '';
  private quizLastMood: CoachMood = 'idle';
  private quizRivalTilt = 0;
  private quizLastBurst: { text: string; tone: 'gold' | 'green' | 'amber' | 'cyan' } | null = null;
  private quizCooldownCard: QuizCooldownCard | null = null;
  private quizBusy = false;
  private quizError = '';
  private quizThinkTimer: number | null = null;
  private quizLockUntilMs = 0;
  private quizNextBtn: HTMLButtonElement | null = null;
  private quizSubmitBtn: HTMLButtonElement | null = null;
  private quizSubmitSubEl: HTMLElement | null = null;
  private quizHintBtn: HTMLButtonElement | null = null;
  private quizSubjectBtns: HTMLButtonElement[] = [];
  private quizOptionBtns: HTMLButtonElement[] = [];
  private quizThinkRingFg: SVGCircleElement | null = null;
  private quizThinkLabel: HTMLElement | null = null;
  private quizCooldownFill: HTMLElement | null = null;
  private quizCooldownLabel: HTMLElement | null = null;
  private quizFillInput: HTMLInputElement | null = null;
  private quizUnlockedPlayedForInstance = '';
  private quizMatchPointPlayedForKey = '';
  private quizRestSecondsLeft = 0;
  private quizRestTimer: number | null = null;
  private vocabOverview: VocabOverview | null = null;
  private vocabOverviewLoading = false;
  private vocabRequestSeq = 0;
  private vocabBookOpen = false;
  private vocabUnit = 1;
  private vocabRevealedIds = new Set<string>();
  private readonly coach: QuizCoach;
  private readonly lobbyMusic: LobbyMusicEngine;
  private readonly chestCeremony: ChestCeremony;
  private readonly floatLayer: HTMLElement;

  // 抽卡状态
  private gachaPools: GachaPoolView[] = [];
  private gachaPoolsSynced = false;
  private gachaRequestSeq = 0;
  private gachaPreviewMechaId: MechaId | null = null;
  private gachaPreviewKeydown: ((e: KeyboardEvent) => void) | null = null;
  private rotationTimer?: number;
  private shopBusy = false;
  private gachaSelectedPoolId = '';
  private gachaBusy = false;
  private gachaRevealTimer: number | null = null;

  // 卡包与养成状态
  private bagFilter: 'all' | 'owned' | 'unowned' = 'all';
  private skillCategory: HubSkillCategory = 'BASIC_COMBO';
  private skillSlotIdx = 0;
  private upgradeBusy = false;

  // 排行榜状态
  private lbBoard = 'wins';
  private lbSeasonId = '';
  private lbData: LeaderboardResponse | null = null;
  private lbLoading = false;
  private lbError = '';
  private lbRequestSeq = 0;
  private lobbyRequestSeq = 0;
  private bagRequestSeq = 0;
  private bagMutationSeq = 0;

  // 局域网约战房间状态（单一 EventSource 归属 HubApp 管理，防重复加油）
  private roomList: RoomSummary[] = [];
  private roomListLoading = false;
  private roomBusy = false;
  private roomError = '';
  private roomJoinCode = '';
  private roomSelectedMechaId: MechaId = '';
  private activeRoom: RoomView | null = null;
  private roomStreamStatus: RoomStreamStatus = 'closed';
  private roomUnsubscribe: (() => void) | null = null;
  private roomSubscribedCode = '';
  private roomSyncDotEl: HTMLElement | null = null;
  private roomSyncTextEl: HTMLElement | null = null;

  // 通用定时器
  private readonly toastTimers = new Set<number>();
  private disposed = false;

  constructor(host: HTMLElement, callbacks: HubAppCallbacks, options: HubAppOptions = {}) {
    this.host = host;
    this.callbacks = callbacks;
    this.api = options.api ?? apiClient;
    this.options = options;
    this.muted = Boolean(options.initialMuted);
    this.lowFx = Boolean(options.initialLowFx);
    this.hubTheme = options.initialHubTheme ?? 'jade';
    this.reducedFlash = Boolean(options.initialReducedFlash);
    this.restReminderEnabled = options.initialRestReminderEnabled ?? true;

    this.root = el('div', 'hub-root hidden');
    this.root.dataset.mecha = this.selectedMechaId;
    if (this.lowFx) this.root.classList.add('low-fx');

    // ---- 1. 顶部极薄状态条 ----
    this.topRail = el('header', 'hub-top-rail hub-glass hub-chamfer-sm');

    const topLeft = el('div', 'hub-top-left');
    const pilotBadge = el('div', 'hub-pilot-badge');
    this.pilotNameEl = el('span', 'hub-pilot-name', '未登录机师');
    const gradeBtn = el('button', 'hub-grade-chip hub-hit-pad') as HTMLButtonElement;
    gradeBtn.type = 'button';
    gradeBtn.title = '查看或修改当前年级';
    gradeBtn.appendChild(createIconEl('grade'));
    this.gradeChipText = el('span', '', '五年级');
    gradeBtn.appendChild(this.gradeChipText);
    gradeBtn.addEventListener('click', () => this.openView('settings'));
    pilotBadge.append(this.pilotNameEl, gradeBtn);

    const seasonPill = el('div', 'hub-season-pill');
    seasonPill.appendChild(createIconEl('clock'));
    this.seasonTextEl = el('span', 'hub-num', 'S1 · 30天赛季');
    seasonPill.appendChild(this.seasonTextEl);
    topLeft.append(pilotBadge, seasonPill);

    const topRight = el('div', 'hub-top-right');
    const currencies = el('div', 'hub-currencies');
    const cCredits = this.makeCurrencyPill('credits', '信用点');
    this.creditsPillEl = cCredits.el;
    this.creditsValEl = cCredits.val;
    const cTickets = this.makeCurrencyPill('tickets', '抽卡券');
    this.ticketsPillEl = cTickets.el;
    this.ticketsValEl = cTickets.val;
    const cCrystals = this.makeCurrencyPill('crystals', '晶核');
    this.crystalsPillEl = cCrystals.el;
    this.crystalsValEl = cCrystals.val;
    const cAlloy = this.makeCurrencyPill('alloy', '合金');
    this.alloyPillEl = cAlloy.el;
    this.alloyValEl = cAlloy.val;
    const cFuel = this.makeCurrencyPill('fuel', '燃料');
    this.fuelPillEl = cFuel.el;
    this.fuelValEl = cFuel.val;
    cCredits.el.title = '打开信用点商店 · 信用点也可用于升级和升星';
    cCredits.el.style.cursor = 'pointer';
    cCredits.el.addEventListener('click', () => this.openView('shop'));
    cAlloy.el.title = '合金：用于机甲升级（做题/宝箱/对战获得）';
    cTickets.el.style.cursor = 'pointer';
    cCrystals.el.style.cursor = 'pointer';
    cFuel.el.style.cursor = 'pointer';
    cTickets.el.title = '抽卡券：1 张抽 1 次机甲（5/5 黄金宝箱与赛季结算获得）';
    cCrystals.el.title = '晶核：160 晶核可抽 1 次机甲（做题宝箱与赛季结算获得）';
    cFuel.el.title = '出击燃料：每次机甲对战消耗 1 格 · 满 10 充能点充 1 格（易+1 / 中+2 / 难+3 / 数学中+3 / 数学难+4 · 判断题×0.75；上限 6 格）';
    cTickets.el.addEventListener('click', () => this.openView('gacha'));
    cCrystals.el.addEventListener('click', () => this.openView('gacha'));
    cFuel.el.addEventListener('click', () => this.startLobbyQuiz());
    currencies.append(cCredits.el, cTickets.el, cCrystals.el, cAlloy.el, cFuel.el);

    const topActions = el('div', 'hub-top-actions');
    this.muteBtn = el('button', 'hub-btn hub-btn-icon hub-btn-ghost') as HTMLButtonElement;
    this.muteBtn.type = 'button';
    this.muteBtn.title = '切换音效';
    this.syncMuteIcon();
    this.muteBtn.addEventListener('click', () => {
      const next = this.options.onToggleMute?.();
      this.muted = typeof next === 'boolean' ? next : !this.muted;
      this.coach.setMuted(this.muted);
      this.lobbyMusic.setMuted(this.muted);
      this.syncMuteIcon();
      if (!this.muted && this.visible) {
        this.lobbyMusic.unlockAndStart();
      }
    });

    this.fullscreenBtn = el('button', 'hub-btn hub-btn-icon hub-btn-ghost') as HTMLButtonElement;
    this.fullscreenBtn.type = 'button';
    this.fullscreenBtn.hidden = isStandalonePwa();
    this.syncFullscreenIcon();
    this.fullscreenBtn.addEventListener('click', () => {
      void toggleFullscreen().then((res) => {
        if (this.disposed) return;
        this.syncFullscreenIcon();
        if (res === 'unsupported_ios') {
          this.showToast('iPhone 浏览器请点底部「分享」→「添加到主屏幕」，打开即可全屏无地址栏', 'info');
        } else if (res === 'unsupported') {
          this.showToast('当前浏览器不支持网页全屏，可尝试添加到主屏幕打开', 'warn');
        }
      });
    });
    this.stopFullscreenListener = onFullscreenChange(() => {
      if (!this.disposed) this.syncFullscreenIcon();
    });

    const settingsBtn = el('button', 'hub-btn hub-btn-icon hub-btn-ghost') as HTMLButtonElement;
    settingsBtn.type = 'button';
    settingsBtn.title = '年级与设置';
    settingsBtn.appendChild(createIconEl('settings'));
    settingsBtn.addEventListener('click', () => this.openView('settings'));

    const logoutBtn = el('button', 'hub-btn hub-btn-icon hub-btn-ghost') as HTMLButtonElement;
    logoutBtn.type = 'button';
    logoutBtn.title = '退出登录';
    logoutBtn.appendChild(createIconEl('logout'));
    logoutBtn.addEventListener('click', () => {
      void this.handleLogout();
    });

    topActions.append(this.fullscreenBtn, this.muteBtn, settingsBtn, logoutBtn);
    topRight.append(currencies, topActions);
    this.topRail.append(topLeft, topRight);

    // 跨学年自动升年级温暖祝贺横幅
    this.promoteBanner = el('div', 'hub-promote-banner hub-chamfer-sm hidden');
    this.promoteText = el('span', '', '');
    const promoteClose = el('button', 'hub-btn hub-btn-sm hub-btn-ghost', '知道啦') as HTMLButtonElement;
    promoteClose.type = 'button';
    promoteClose.addEventListener('click', () => {
      this.promoteDismissed = true;
      this.promoteBanner.classList.add('hidden');
    });
    this.promoteBanner.append(this.promoteText, promoteClose);

    // 大厅展示出战机甲、每日挑战、专项训练和底部导航。
    this.lobbyGrid = el('div', 'hub-lobby-grid academy');

    const leftDock = el('aside', 'hub-left-dock');
    const navList = el('nav', 'hub-nav-list');
    navList.setAttribute('aria-label', '机库主导航');

    const navGacha = this.makeNavButton('gacha', '补给抽卡', '40抽保底', () => this.openView('gacha'));
    const navBag = this.makeNavButton('bag', '卡包机库', '整备出战', () => this.openView('bag'));
    const navUpgrade = this.makeNavButton('upgrade', '机甲养成', '三轴强化', () => this.openView('upgrade'));
    this.navUpgradeDot = navUpgrade.dot;
    const navRank = this.makeNavButton('leaderboard', '赛季排行', '胜场/连胜/词法', () => this.openView('leaderboard'));
    const navRooms = this.makeNavButton('swap', '约战房间', '1燃料约战', () => this.openView('rooms'));
    const navShop = this.makeNavButton('credits', '信用点商店', '兑换物资', () => this.openView('shop'));
    navList.append(navGacha.btn, navShop.btn, navBag.btn, navUpgrade.btn, navRank.btn, navRooms.btn);
    leftDock.append(navList);

    const centerHero = el('section', 'hub-center-hero');
    const heroCard = el('div', 'hub-hero-card hub-chamfer-lg');
    const heroTop = el('div', 'hub-hero-top');
    const heroTitleGroup = el('div', 'hub-hero-title-group');
    heroTitleGroup.append(
      el('div', 'hub-hero-kicker', '今日挑战'),
    );
    this.heroTitleEl = el('div', 'hub-hero-title', '答题赢宝箱');
    this.heroSubEl = el('div', 'hub-hero-sub');
    heroTitleGroup.append(this.heroTitleEl, this.heroSubEl);
    this.heroEmblemWrap = el('div', 'hub-hero-emblem-card hub-chamfer-sm is-chest');
    this.heroEmblemWrap.appendChild(createIconEl('chest', 'hub-hero-chest-icon'));
    heroTop.append(heroTitleGroup, this.heroEmblemWrap);

    const heroProg = el('div', 'hub-hero-progress hub-chamfer-sm');
    const heroProgHead = el('div', 'hub-hero-progress-head');
    this.heroDailyEl = el('span', 'hub-num', '今日高效充能 0 / 30 题');
    this.heroStreakEl = el('span', 'hub-num', '连对 0');
    heroProgHead.append(this.heroDailyEl, this.heroStreakEl);
    this.heroSlotsEl = el('div', 'hub-hero-slots');
    heroProg.append(heroProgHead, this.heroSlotsEl);

    this.heroCtaBtn = el('button', 'hub-hero-cta hub-chamfer-sm') as HTMLButtonElement;
    this.heroCtaBtn.type = 'button';
    this.heroCtaTextEl = el('span', '', '开始 5 球单挑 · 抢宝箱');
    this.heroCtaBadgeEl = el('span', 'hub-hero-cta-sub', '满额 100%');
    this.heroCtaBtn.append(this.heroCtaTextEl, this.heroCtaBadgeEl);
    this.heroCtaBtn.addEventListener('click', () => {
      this.coach.unlock();
      this.coach.playSelect();
      this.startLobbyQuiz();
    });

    heroCard.append(heroTop, heroProg, this.heroCtaBtn);
    const practice = el('section', 'academy-study');
    practice.append(el('h2', '', '专项训练'), this.practiceGrid);
    centerHero.append(heroCard, practice);

    const rightDock = el('aside', 'hub-right-dock');
    const summaryCard = el('div', 'hub-active-summary hub-glass hub-chamfer-md');
    this.summaryEyebrow = el('div', 'hub-summary-eyebrow', 'ACTIVE UNIT // 出战席');
    this.summaryTitle = el('div', 'hub-summary-title', '珍珠女武神');
    this.summaryStats = el('div', 'hub-summary-stats hub-num', 'Lv.1 · 0★ · 战力 --');
    summaryCard.append(this.summaryEyebrow, this.summaryTitle, this.summaryStats);

    const deployBox = el('div', 'hub-deploy-box');
    const oppRow = el('div', 'hub-opponent-row hub-glass hub-chamfer-sm');
    oppRow.appendChild(el('span', '', '对手'));
    this.opponentSelect = el('select', 'hub-select') as HTMLSelectElement;
    this.opponentSelect.setAttribute('aria-label', '选择对决对手');
    this.opponentSelect.addEventListener('change', () => {
      this.opponentMechaId = this.opponentSelect.value;
    });
    oppRow.appendChild(this.opponentSelect);

    this.deployBtn = el('button', 'hub-deploy-btn is-calm') as HTMLButtonElement;
    this.deployBtn.type = 'button';
    const deployText = el('div', 'hub-deploy-text');
    this.deployTitleEl = el('span', 'hub-deploy-title', '机甲对战');
    this.deploySubEl = el('span', 'hub-deploy-sub', '消耗 1 燃料 · 剩 1/6');
    deployText.append(this.deployTitleEl, this.deploySubEl);
    this.deployBtn.append(deployText, createIconEl('deploy'));
    this.deployBtn.addEventListener('click', () => {
      void this.handleDeploy();
    });

    deployBox.append(oppRow, this.deployBtn);
    const stage = el('div', 'academy-stage');
    this.portrait.className = 'academy-portrait';
    stage.append(this.portrait);
    rightDock.append(stage, summaryCard, deployBox);
    this.lobbyGrid.append(rightDock, centerHero, leftDock);

    this.bottomRail = el('footer', 'hub-bottom-rail');
    this.offlineChip = el('span', 'hub-offline-chip', '离线演示模式');
    this.offlineChip.hidden = true;
    this.bottomRail.appendChild(this.offlineChip);

    this.root.append(this.topRail, this.promoteBanner, this.lobbyGrid, this.bottomRail);

    // ---- 3. 通用单层侧滑抽屉层 ----
    this.panelLayer = el('div', 'hub-panel-layer hidden');

    // ---- 4. 抽卡零眩晕演出层 ----
    this.gachaOverlay = el('div', 'hub-gacha-overlay hidden');

    // ---- 5. 登录 / 注册浮层 ----
    this.authOverlay = el('div', 'hub-auth-overlay hidden');
    const authCard = el('div', 'hub-auth-card hub-chamfer-lg');

    const brand = el('div', 'hub-auth-brand');
    const brandTop = el('div');
    brandTop.append(
      el('div', 'hub-auth-kicker', 'SYS.AUTH // HANGAR ACCESS'),
      el('h2', 'hub-auth-title', 'IRON CLASH\n铁拳对决'),
      el(
        'p',
        'hub-auth-desc',
        '登录你的专属静谧机库。认真答题攒补给，解锁强力机甲，打造你的冠军流派！',
      ),
    );
    const starterBox = el('div', 'hub-auth-starter');
    starterBox.append(el('div', '', '新机师入列礼：'));
    const starterStrong = el('strong', 'hub-auth-starter-items');
    starterStrong.append(
      el('span', 'hub-nowrap', '珍珠女武神'),
      el('span', 'hub-nowrap', ' · 1张抽卡券'),
      el('br', ''),
      el('span', 'hub-nowrap', '300信用点'),
      el('span', 'hub-nowrap', ' · 15合金'),
      el('span', 'hub-nowrap', ' · 1燃料'),
    );
    starterBox.appendChild(starterStrong);
    brand.append(brandTop, starterBox);

    const formPane = el('form', 'hub-auth-form-pane') as HTMLFormElement;
    formPane.addEventListener('submit', (e) => {
      e.preventDefault();
      void this.handleAuthSubmit();
    });

    const authTabs = el('div', 'hub-auth-tabs');
    this.authTabLogin = el('button', 'hub-tab active', '登录账号') as HTMLButtonElement;
    this.authTabLogin.type = 'button';
    this.authTabLogin.addEventListener('click', () => {
      this.coach.unlock();
      this.coach.playSelect();
      this.setAuthMode('login');
    });
    this.authTabRegister = el('button', 'hub-tab', '注册新机师') as HTMLButtonElement;
    this.authTabRegister.type = 'button';
    this.authTabRegister.addEventListener('click', () => {
      this.coach.unlock();
      this.coach.playSelect();
      this.setAuthMode('register');
    });
    authTabs.append(this.authTabLogin, this.authTabRegister);

    const uField = el('div', 'hub-field');
    uField.appendChild(el('label', '', '用户名（3~24 位字母、数字、下划线）'));
    this.authUsernameInput = el('input', 'hub-input') as HTMLInputElement;
    this.authUsernameInput.type = 'text';
    this.authUsernameInput.autocomplete = 'username';
    this.authUsernameInput.placeholder = '例如：pilot_sz01';
    uField.appendChild(this.authUsernameInput);

    this.authDisplayNameField = el('div', 'hub-field');
    this.authDisplayNameField.appendChild(el('label', '', '机师昵称'));
    this.authDisplayNameInput = el('input', 'hub-input') as HTMLInputElement;
    this.authDisplayNameInput.type = 'text';
    this.authDisplayNameInput.placeholder = '例如：星辰小卫';
    this.authDisplayNameField.appendChild(this.authDisplayNameInput);

    const pField = el('div', 'hub-field');
    pField.appendChild(el('label', '', '密码（至少 6 位）'));
    this.authPasswordInput = el('input', 'hub-input') as HTMLInputElement;
    this.authPasswordInput.type = 'password';
    this.authPasswordInput.autocomplete = 'current-password';
    this.authPasswordInput.placeholder = '请输入密码';
    pField.appendChild(this.authPasswordInput);

    this.authGradeField = el('div', 'hub-field');
    this.authGradeField.appendChild(el('label', '', '当前年级与学期（匹配专属分册题库）'));
    const gradeTermRow = el('div', 'hub-grade-term-row');
    this.authGradeSelect = el('select', 'hub-input') as HTMLSelectElement;
    this.authTermSelect = el('select', 'hub-input') as HTMLSelectElement;
    const termAOpt = el('option', '', '上学期') as HTMLOptionElement;
    termAOpt.value = 'a';
    const termBOpt = el('option', '', '下学期') as HTMLOptionElement;
    termBOpt.value = 'b';
    this.authTermSelect.append(termAOpt, termBOpt);
    this.authTermSelect.value = 'a';
    gradeTermRow.append(this.authGradeSelect, this.authTermSelect);
    this.authGradeField.appendChild(gradeTermRow);

    this.authAutoPromoteRow = el('label', 'hub-check-row');
    this.authAutoPromoteInput = el('input') as HTMLInputElement;
    this.authAutoPromoteInput.type = 'checkbox';
    this.authAutoPromoteInput.checked = true;
    this.authAutoPromoteRow.append(
      this.authAutoPromoteInput,
      el('span', '', '开启每年 9 月 1 日自动升年级'),
    );

    this.authHintEl = el(
      'div',
      'hub-auth-hint',
      '温馨提示：每年 9 月 1 日自动升年级，也可随时在设置中调整。',
    );

    this.authErrorEl = el('div', 'hub-error-line hidden');
    this.authErrorEl.appendChild(createIconEl('warning'));
    this.authErrorText = el('span', '', '');
    this.authErrorEl.appendChild(this.authErrorText);

    this.authSubmitBtn = el('button', 'hub-btn hub-btn-primary hub-chamfer-sm', '接入机库') as HTMLButtonElement;
    this.authSubmitBtn.type = 'submit';

    this.authOfflineBtn = el(
      'button',
      'hub-btn hub-btn-ghost hub-btn-sm',
      '暂不登录，先逛机库体验对决',
    ) as HTMLButtonElement;
    this.authOfflineBtn.type = 'button';
    this.authOfflineBtn.addEventListener('click', () => {
      this.guestOfflineMode = true;
      this.offlineChip.hidden = false;
      this.authOverlay.classList.add('hidden');
      this.openView('lobby');
      this.showToast('已进入本地演示机库，随时可在设置中登录保存进度', 'warn');
    });

    formPane.append(
      authTabs,
      uField,
      this.authDisplayNameField,
      pField,
      this.authGradeField,
      this.authAutoPromoteRow,
      this.authHintEl,
      this.authErrorEl,
      this.authSubmitBtn,
      this.authOfflineBtn,
    );
    authCard.append(brand, formPane);
    this.authOverlay.appendChild(authCard);

    // ---- 6. Toast 层 & 竖屏友好提示 ----
    this.toastLayer = el('div', 'hub-toast-layer');
    this.portraitGuard = el('div', 'hub-portrait-guard');
    this.portraitGuard.append(
      createIconEl('rotate_phone'),
      el('div', '', '建议横屏体验 3D 机甲机库与铁拳对决'),
    );
    const keepPortraitBtn = el('button', 'hub-btn hub-btn-sm', '继续浏览') as HTMLButtonElement;
    keepPortraitBtn.type = 'button';
    keepPortraitBtn.addEventListener('click', () => {
      this.portraitGuard.classList.add('dismissed');
    });
    this.portraitGuard.appendChild(keepPortraitBtn);

    // 初始化语音教练、大厅轻电音背景音乐、漂浮奖励层与天降宝箱三阶段仪式
    this.coach = new QuizCoach(this.muted);
    this.lobbyMusic = new LobbyMusicEngine(this.muted);
    this.coach.setSpeakingListener((speaking) => {
      if (!this.disposed) this.lobbyMusic.setDucked(speaking);
    });
    this.listenAudio.setSpeakingListener((speaking) => {
      if (!this.disposed) this.lobbyMusic.setDucked(speaking);
    });
    this.floatLayer = el('div', 'quiz-float-layer');
    this.restoreQuizSessionCache();
    this.chestCeremony = new ChestCeremony(this.host, {
      onRequestOpen: async (chestId) => {
        const openUserId = this.user?.id;
        const res = await this.api.openQuizChest(chestId);
        if (this.disposed || !this.user || this.user.id !== openUserId) {
          return { chest: res.chest, bonusChipId: res.chest.bonusChipId ?? null };
        }
        this.mergeWallet(res.wallet);
        if (res.session) {
          this.quizSession = res.session;
        } else if (this.quizSession?.unopenedChests) {
          this.quizSession = {
            ...this.quizSession,
            unopenedChests: this.quizSession.unopenedChests.filter((c) => c.id !== chestId),
          };
        }
        if (this.quizResult?.chestReward && (this.quizResult.chestReward.id === chestId || this.quizResult.chestReward.id === res.chest.id)) {
          this.quizResult = { ...this.quizResult, chestReward: null };
        }
        this.quizLockUntilMs = 0;
        if (res.chest.bonusChipId) {
          void this.refreshBagData();
        }
        this.syncTopRail();
        this.syncNavDots();
        this.renderHeroCard();
        if (this.activeView === 'quiz') this.renderQuizDrawer();
        return { chest: res.chest, bonusChipId: res.chest.bonusChipId ?? null };
      },
      onPlayDropSfx: (tier) => this.coach.playChestDrop(tier),
      onPlayShakeSfx: () => this.coach.playChestShake(),
      onPlayOpenSfx: (tier) => this.coach.playChestOpen(tier),
      onSpeakEvent: (ev: ChestVoiceEvent) => this.coach.speakLine(ev),
      onContinueQuiz: (skipRemainingChests = false) => {
        if (!skipRemainingChests) {
          const remaining = this.quizSession?.unopenedChests ?? [];
          if (remaining.length > 0 && remaining[0].id !== undefined) {
            this.chestCeremony.showDrop(remaining[0], true);
            return;
          }
        }
        if (this.quizRoundSnapshot) {
          this.quizPrevRoundTier = this.quizRoundSnapshot.tier;
        }
        this.quizRivalTilt = 0;
        this.persistQuizRivalTilt();
        this.quizRoundSnapshot = null;
        this.quizLockUntilMs = 0;
        if (this.activeView === 'quiz') {
          if (!this.isCurrentQuizPureStudy() && this.getDailyLimitStatus().reached) {
            this.renderHeroCard();
            this.enterDailyLimitGuideView();
            return;
          }
          void this.fetchNextQuestion(true).then(() => {
            if (!(this.quizSession && this.quizSession.cooldownUntilMs > Date.now())) {
              this.triggerCoach('welcome', 'encourage', undefined, undefined, true);
            }
            if (this.activeView === 'quiz') this.renderQuizDrawer();
          });
        } else {
          this.quizQuestion = null;
          this.quizResult = null;
          this.resetQuizAnswerState();
          this.startLobbyQuiz();
        }
      },
      onGoGacha: () => {
        this.finishCompletedQuizRoundState();
        this.openView('gacha');
      },
      onGoUpgrade: () => {
        this.finishCompletedQuizRoundState();
        this.openView('upgrade');
      },
      onClose: () => {
        if (this.quizRoundSnapshot) {
          this.quizPrevRoundTier = this.quizRoundSnapshot.tier;
          this.quizRivalTilt = 0;
          this.persistQuizRivalTilt();
        }
        this.quizRoundSnapshot = null;
        if (this.activeView === 'quiz') this.renderQuizDrawer();
      },
      resolveChipDisplay: (chipId) => {
        const def = this.getChipCatalog().find((c) => c.id === chipId);
        if (!def) return null;
        const parts: string[] = [];
        if (def.hpPct > 0) parts.push(`HP+${Math.round(def.hpPct * 100)}%`);
        if (def.shieldPct > 0) parts.push(`盾+${Math.round(def.shieldPct * 100)}%`);
        if (def.damagePct > 0) parts.push(`攻+${Math.round(def.damagePct * 100)}%`);
        if (def.moveSpeedPct > 0) parts.push(`速+${Math.round(def.moveSpeedPct * 100)}%`);
        return { label: def.name, badge: parts.slice(0, 2).join(' ') || def.rarity };
      },
      resolveCrystalBadge: (awarded) => {
        const cur = this.wallet.crystals ?? 0;
        const mod = cur % CRYSTAL_PULL_COST;
        if (cur >= CRYSTAL_PULL_COST) return `已够 ${Math.floor(cur / CRYSTAL_PULL_COST)} 抽！`;
        return `进度 ${mod}/${CRYSTAL_PULL_COST} · 差 ${CRYSTAL_PULL_COST - mod}`;
      },
      getDropPrimaryLabel: (chest) => {
        const isRival = this.coach.getPersona() === 'rival';
        if (chest.tier === 'gold') return isRival ? '掀开我的黄金战利品！' : '开启黄金空投宝箱！';
        return isRival ? '抢走战利品 · 点我开箱！' : '点击开启宝箱！';
      },
      getRevealConfig: (chest) => this.buildChestRevealCtaConfig(chest),
    });

    this.host.append(
      this.root,
      this.panelLayer,
      this.gachaOverlay,
      this.authOverlay,
      this.toastLayer,
      this.portraitGuard,
    );

    window.addEventListener('keydown', this.handleQuizKeyDown);
    window.addEventListener('pointerdown', this.handleLobbyAudioGesture, { passive: true });
    window.addEventListener('keydown', this.handleLobbyAudioGesture, { passive: true });

    this.populateGradeOptions(this.authGradeSelect, 'g5');
    this.populateOpponentSelect();
    this.setAuthMode('login');
    this.applyMechaTheme(this.selectedMechaId);
    this.renderEquippedSummary();
    this.renderHeroCard();
  }

  // ============================================================================
  // 对外生命周期接口
  // ============================================================================

  /** 启动大厅：探测服务端 `/api/health`、拉取目录并尝试恢复登录态 */
  public async init(healthAlreadyVerified = false): Promise<void> {
    this.show();
    const card = this.authOverlay.querySelector<HTMLElement>('.hub-auth-card')!;
    const status = el('div', 'hub-auth-hint', '正在检查登录状态…');
    status.setAttribute('role', 'status');
    card.hidden = true;
    this.authOverlay.appendChild(status);
    try {
      await this.restoreSession(healthAlreadyVerified);
    } finally {
      status.remove();
      card.hidden = false;
    }
  }

  private async restoreSession(healthAlreadyVerified = false): Promise<void> {
    if (!healthAlreadyVerified) {
      const health = await this.api.probeHealth();
      if (!health) {
        this.offlineChip.hidden = false;
        this.setAuthError('暂未连上机库服务器，可先点击下方体验本地演示对决');
        this.authOverlay.classList.remove('hidden');
        return;
      }
    }

    try {
      const cat = await this.api.getCatalog();
      this.applyCatalog(cat);
    } catch {
      // 目录拉取失败仍尝试恢复会话
    }

    try {
      const me = await this.api.getMe();
      this.applyMeResponse(me);
      this.authOverlay.classList.add('hidden');
      this.offlineChip.hidden = true;
      await this.refreshLobby();
    } catch {
      this.authOverlay.classList.remove('hidden');
    }
  }

  public show(): void {
    this.visible = true;
    this.root.classList.remove('hidden');
    this.callbacks.onReturnToHub();
    if (!this.muted) {
      this.lobbyMusic.start();
    }
    if (this.user || this.guestOfflineMode) {
      this.authOverlay.classList.add('hidden');
      this.openView(this.activeView);
    } else {
      this.authOverlay.classList.remove('hidden');
    }
  }

  public hide(opts?: { preserveRoom?: boolean }): void {
    this.visible = false;
    this.clearQuizTimers();
    this.clearGachaTimers();
    this.closeGachaMechaPreview();
    if (!opts?.preserveRoom) {
      this.teardownRoomSession();
    }
    this.stopRestTimer();
    this.listenAudio.stop();
    this.coach.cancelSpeech();
    this.lobbyMusic.stop();
    this.chestCeremony.hide();
    document.body.classList.remove('hub-quiz-active');
    this.root.classList.add('hidden');
    this.panelLayer.classList.add('hidden');
    this.gachaOverlay.classList.add('hidden');
    this.authOverlay.classList.add('hidden');
  }

  public setMuted(muted: boolean): void {
    this.muted = muted;
    this.coach.setMuted(muted);
    this.lobbyMusic.setMuted(muted);
    this.syncMuteIcon();
  }

  public setLowFx(lowFx: boolean): void {
    this.lowFx = lowFx;
    this.root.classList.toggle('low-fx', lowFx);
  }

  public syncEyeCareState(state: {
    readonly hubTheme?: HubThemeMode;
    readonly reducedFlash?: boolean;
    readonly restReminderEnabled?: boolean;
  }): void {
    let themeChanged = false;
    if (state.hubTheme && state.hubTheme !== this.hubTheme) {
      this.hubTheme = state.hubTheme;
      themeChanged = true;
    }
    if (typeof state.reducedFlash === 'boolean') {
      this.reducedFlash = state.reducedFlash;
    }
    if (typeof state.restReminderEnabled === 'boolean') {
      this.restReminderEnabled = state.restReminderEnabled;
    }
    if (themeChanged) {
      this.applyMechaTheme(this.selectedMechaId);
    }
    if (this.activeView === 'settings' && this.visible) {
      this.renderSettingsDrawer();
    }
  }

  public notifyToast(message: string, variant: 'info' | 'warn' | 'error' = 'info'): void {
    this.showToast(message, variant);
  }

  public getActiveMechaId(): MechaId {
    return this.getEquippedMechaId();
  }

  public getPlayerDisplayName(): string {
    return this.user?.displayName?.trim() || this.user?.username?.trim() || '';
  }

  public applyCatalog(catalog: PublicCatalog): void {
    this.catalog = catalog;
    const hydrated = hydrateRuntimeCatalog(catalog.mechas, catalog.skills);
    const defaultGrade = catalog.quizMeta?.defaultGrade || 'g5';
    this.populateGradeOptions(this.authGradeSelect, defaultGrade);
    this.populateOpponentSelect();
    if (hydrated.applied) {
      if (!MECHA_REGISTRY[this.selectedMechaId]) {
        this.selectedMechaId = MECHA_ORDER[0];
        this.applyMechaTheme(this.selectedMechaId);
      }
      this.renderEquippedSummary();
      this.renderHeroCard();
    } else if (hydrated.reason) {
      console.warn('[HubApp] 服务端目录校验未通过，保持内置配置:', hydrated.reason);
    }
    if (catalog.gachaPools?.pools?.length) {
      this.gachaPools = catalog.gachaPools.pools.map((p) => ({ ...p }));
      if (!this.gachaSelectedPoolId) {
        this.gachaSelectedPoolId = this.gachaPools[0].id;
      }
    }
  }

  public async refreshLobby(): Promise<void> {
    if (!this.api.isServerOnline() || !this.user) return;
    const reqSeq = ++this.lobbyRequestSeq;
    try {
      const lobby = await this.api.getLobby();
      if (this.disposed || reqSeq !== this.lobbyRequestSeq || !this.user) return;
      this.lobby = lobby;
      if (lobby.quizSummary && this.quizSession) {
        const s = lobby.quizSummary;
        const nextReached = s.dailyLimitReached ?? (s.dailyFullLimit > 0 && s.dailyAnsweredCount >= s.dailyFullLimit);
        this.quizSession = {
          ...this.quizSession,
          dailyAnsweredCount: s.dailyAnsweredCount,
          dailyFullLimit: s.dailyFullLimit,
          dailyHalfLimit: s.dailyFullLimit,
          dailyLimitReached: nextReached,
          isWeekendLimit: s.isWeekendLimit ?? this.quizSession.isWeekendLimit,
          dailyRewardMultiplier: nextReached
            ? 0
            : this.quizSession.dailyRewardMultiplier > 0
            ? this.quizSession.dailyRewardMultiplier
            : 1,
          roundProgress: s.roundProgress,
          roundFirstTryCorrect: s.roundFirstTryCorrect ?? this.quizSession.roundFirstTryCorrect,
          roundSize: s.roundSize,
          roundSlots: s.roundSlots ? [...s.roundSlots] : this.quizSession.roundSlots,
          streak: s.streak,
          focusMode: s.focusMode,
          pendingRetryCount: s.pendingRetryCount ?? this.quizSession.pendingRetryCount,
        };
      }
      const gift = lobby.firstWeek?.giftId;
      if (gift) {
        const key = 'first-week-gift-' + lobby.user.id;
        try {
          if (!localStorage.getItem(key)) {
            this.showToast('首周赠送的 SSR ' + (MECHA_REGISTRY[gift]?.displayName ?? gift) + ' 已入库！');
            localStorage.setItem(key, gift);
          }
        } catch { /* Storage may be disabled. The supply panel also shows the gift. */ }
      }
      this.user = lobby.user;
      this.gradeInfo = lobby.gradeInfo;
      if (lobby.unitProgress) {
        this.unitProgress = { ...lobby.unitProgress };
      } else if (lobby.user?.unitProgress) {
        this.unitProgress = { ...lobby.user.unitProgress };
      }
      this.mergeWallet(lobby.wallet);
      this.mechas = [...lobby.mechas];
      this.season = lobby.season;
      const equipped = lobby.equippedMecha ?? this.mechas.find((m) => m.isEquipped) ?? this.mechas[0];
      if (equipped) {
        this.selectedMechaId = equipped.mechaId;
      }
      this.syncTopRail();
      this.applyMechaTheme(this.selectedMechaId);
      this.renderEquippedSummary();
      this.renderHeroCard();
      this.syncNavDots();
    } catch (err) {
      if (this.disposed || reqSeq !== this.lobbyRequestSeq || !this.user) return;
      if (err instanceof ApiError && err.status === 401) {
        this.user = null;
        this.authOverlay.classList.remove('hidden');
        return;
      }
      // /api/lobby 尚未上线时回退使用 /api/auth/me 数据保证界面正常可用
      try {
        const me = await this.api.getMe();
        if (this.disposed || reqSeq !== this.lobbyRequestSeq || !this.user) return;
        this.applyMeResponse(me);
      } catch {
        // 静默保持当前内存快照
      }
    }
  }

  public openView(view: HubView): void {
    window.clearTimeout(this.rotationTimer);
    this.closeGachaMechaPreview();
    this.activeView = view;
    this.clearQuizTimers();
    document.body.classList.toggle('hub-quiz-active', view === 'quiz' && this.visible);
    if (view !== 'quiz') {
      this.coach.cancelSpeech();
      this.listenAudio.stop();
    }
    if (view === 'lobby') {
      this.panelLayer.classList.add('hidden');
      this.panelLayer.classList.remove('centered');
      clear(this.panelLayer);
      this.lobbyGrid.classList.remove('hidden');
      this.bottomRail.classList.remove('hidden');
      this.syncTopRail();
      this.renderEquippedSummary();
      this.renderHeroCard();
      return;
    }

    this.lobbyGrid.classList.add('hidden');
    this.bottomRail.classList.add('hidden');
    this.panelLayer.classList.remove('hidden');
    this.panelLayer.classList.toggle(
      'centered',
      view === 'quiz' || view === 'gacha' || view === 'shop' || view === 'leaderboard' || view === 'rooms' || view === 'settings',
    );

    switch (view) {
      case 'quiz':
        void this.openQuizDrawer();
        break;
      case 'gacha':
        void this.openGachaDrawer();
        break;
      case 'shop':
        void this.openShop();
        break;
      case 'bag':
        void this.openBagDrawer();
        break;
      case 'upgrade':
        void this.openUpgradeDrawer();
        break;
      case 'leaderboard':
        void this.openLeaderboardDrawer();
        break;
      case 'rooms':
        void this.openRoomsDrawer();
        break;
      case 'settings':
        this.renderSettingsDrawer();
        break;
    }
  }

  private readonly handleLobbyAudioGesture = (): void => {
    if (this.disposed || !this.visible) return;
    this.coach.unlock();
    if (!this.muted) {
      this.lobbyMusic.unlockAndStart();
    }
  };

  public dispose(): void {
    this.disposed = true;
    window.removeEventListener('keydown', this.handleQuizKeyDown);
    window.removeEventListener('pointerdown', this.handleLobbyAudioGesture);
    window.removeEventListener('keydown', this.handleLobbyAudioGesture);
    this.stopFullscreenListener();
    document.body.classList.remove('hub-quiz-active');
    this.clearQuizTimers();
    this.clearGachaTimers();
    this.closeGachaMechaPreview();
    this.teardownRoomSession();
    this.stopRestTimer();
    this.listenAudio.stop();
    this.coach.dispose();
    this.lobbyMusic.dispose();
    this.chestCeremony.dispose();
    for (const id of this.toastTimers) {
      window.clearTimeout(id);
    }
    this.toastTimers.clear();
    this.root.remove();
    this.panelLayer.remove();
    this.gachaOverlay.remove();
    this.authOverlay.remove();
    this.floatLayer.remove();
    this.toastLayer.remove();
    this.portraitGuard.remove();
  }

  // ============================================================================
  // UI 构造辅助
  // ============================================================================

  private makeCurrencyPill(icon: HubIconName, label: string): { el: HTMLElement; val: HTMLElement } {
    const wrap = el('div', `hub-currency-pill ${icon}`);
    wrap.appendChild(createIconEl(icon));
    wrap.appendChild(el('span', 'hub-currency-label', label));
    const val = el('span', 'hub-num', '0');
    wrap.appendChild(val);
    return { el: wrap, val };
  }

  private makeNavButton(
    icon: HubIconName,
    title: string,
    subtitle: string,
    onClick: () => void,
  ): { btn: HTMLButtonElement; dot: HTMLElement } {
    const btn = el('button', 'hub-nav-item hub-chamfer-sm') as HTMLButtonElement;
    btn.type = 'button';
    const main = el('div', 'hub-nav-item-main');
    main.append(createIconEl(icon), el('span', '', title));
    const right = el('div', 'hub-nav-item-main');
    const dot = el('span', 'hub-nav-dot');
    dot.hidden = true;
    right.append(el('span', 'hub-nav-sub', subtitle), dot);
    btn.append(main, right);
    btn.addEventListener('click', () => {
      this.coach.unlock();
      this.coach.playSelect();
      onClick();
    });
    return { btn, dot };
  }

  private makePanelShell(
    icon: HubIconName,
    title: string,
    subtitle: string,
    extraSheetClass = '',
  ): { sheet: HTMLElement; body: HTMLElement; footer: HTMLElement; headerRight: HTMLElement } {
    this.closeGachaMechaPreview();
    clear(this.panelLayer);
    const sheet = el('section', `hub-panel-sheet hub-chamfer-md ${extraSheetClass}`);
    const header = el('div', 'hub-panel-header');
    const titleWrap = el('div', 'hub-panel-title-wrap');
    const titleText = el('div');
    titleText.append(el('div', 'hub-panel-title', title), el('div', 'hub-panel-subtitle', subtitle));
    titleWrap.append(createIconEl(icon), titleText);

    const headerRight = el('div', 'hub-top-actions');
    const closeBtn = el('button', 'hub-btn hub-btn-icon hub-btn-ghost') as HTMLButtonElement;
    closeBtn.type = 'button';
    closeBtn.title = '返回机库';
    closeBtn.appendChild(createIconEl('close'));
    closeBtn.addEventListener('click', () => this.openView('lobby'));
    headerRight.appendChild(closeBtn);
    header.append(titleWrap, headerRight);

    const body = el('div', 'hub-panel-body');
    const footer = el('div', 'hub-panel-footer');
    sheet.append(header, body, footer);
    this.panelLayer.appendChild(sheet);
    return { sheet, body, footer, headerRight };
  }

  private showToast(message: string, kind: 'info' | 'warn' | 'error' = 'info'): void {
    const node = el('div', `hub-toast hub-chamfer-sm ${kind === 'info' ? '' : kind}`, message);
    this.toastLayer.appendChild(node);
    const tid = window.setTimeout(() => {
      this.toastTimers.delete(tid);
      node.remove();
    }, 2600);
    this.toastTimers.add(tid);
  }

  private syncMuteIcon(): void {
    clear(this.muteBtn);
    this.muteBtn.appendChild(createIconEl(this.muted ? 'sound_off' : 'sound_on'));
  }

  private syncFullscreenIcon(): void {
    const active = isFullscreenActive();
    clear(this.fullscreenBtn);
    this.fullscreenBtn.appendChild(createIconEl(active ? 'fullscreen_exit' : 'fullscreen'));
    this.fullscreenBtn.title = active ? '退出全屏' : '全屏模式（隐藏浏览器头）';
    this.fullscreenBtn.setAttribute('aria-label', this.fullscreenBtn.title);
  }

  private getGrades(): readonly GradeDef[] {
    const list = this.catalog?.quizMeta?.grades?.filter((g) => g.enabled) ?? [];
    return list.length > 0 ? list : DEFAULT_GRADES;
  }

  private getGradeLabel(gradeId: string): string {
    return this.getGrades().find((g) => g.id === gradeId)?.label ?? gradeId;
  }

  private getEffectiveTerm(): 'a' | 'b' {
    const t = this.gradeInfo?.effectiveTerm ?? this.user?.registeredTerm ?? this.catalog?.quizMeta.defaultTerm ?? 'a';
    return t === 'b' ? 'b' : 'a';
  }

  private getGradeTermLabel(gradeId: string, term: string | undefined): string {
    return `${this.getGradeLabel(gradeId)}${term === 'b' ? '下' : '上'}`;
  }

  private getTermQuestionCount(gradeId: string, term: 'a' | 'b'): number {
    const tc = this.catalog?.quizMeta.termCounts;
    if (tc && tc[`${gradeId}:${term}`] !== undefined) {
      return tc[`${gradeId}:${term}`];
    }
    return this.catalog?.quizMeta.questionCounts?.[gradeId] ?? 0;
  }

  private getBanksForGradeTerm(gradeId: string, term: 'a' | 'b'): QuizBankSummary[] {
    const banks = this.catalog?.quizMeta.banks ?? [];
    return banks.filter(
      (b) => b.enabled && b.grade === gradeId && (b.term === 'all' || b.term === term),
    );
  }

  private getCrossGradeUnitBanks(): QuizBankSummary[] {
    const banks = this.catalog?.quizMeta.banks ?? [];
    return banks.filter((b) => b.enabled && b.grade === 'all' && b.subject !== 'math_practice' && (b.units?.length ?? 0) > 1);
  }

  private isSubjectRewardEnabled(subjectId: string): boolean {
    if (!subjectId || subjectId === 'all') return true;
    const sub = this.catalog?.quizMeta.subjects?.find((s) => s.id === subjectId);
    if (sub && sub.rewardEnabled === false) return false;
    return true;
  }

  private isCurrentQuizPureStudy(): boolean {
    if (
      this.quizQuestion &&
      (this.quizSubject === 'all' || this.quizQuestion.subject === this.quizSubject) &&
      this.quizQuestion.rewardEnabled === false
    ) {
      return true;
    }
    return !this.isSubjectRewardEnabled(this.quizSubject);
  }

  private getDailyLimitStatus(): {
    readonly count: number;
    readonly limit: number;
    readonly reached: boolean;
    readonly isWeekend: boolean;
  } {
    const sess = this.quizSession;
    const summary = this.lobby?.quizSummary;
    const count = sess?.dailyAnsweredCount ?? summary?.dailyAnsweredCount ?? 0;
    const limit = sess?.dailyFullLimit ?? summary?.dailyFullLimit ?? 30;
    const reached = sess?.dailyLimitReached ?? summary?.dailyLimitReached ?? (limit > 0 && count >= limit);
    const isWeekend = sess?.isWeekendLimit ?? summary?.isWeekendLimit ?? limit >= 60;
    return { count, limit, reached, isWeekend };
  }

  private getEnabledPureStudySubjects(): Array<{ readonly id: string; readonly label: string; readonly mark: string; readonly desc: string }> {
    const descById: Readonly<Record<string, { readonly label: string; readonly mark: string; readonly desc: string }>> = {
      english_vocab: { label: '单词 1000', mark: 'Aa', desc: '艾宾浩斯智能复习 · 不限题数' },
      english_grammar: { label: '英语语法', mark: 'S+V', desc: '分单元语法巩固 · 不限题数' },
      math_practice: { label: '数学专项', mark: '÷', desc: '动态专项计算训练 · 不限题数' },
    };
    const fromCatalog = (this.catalog?.quizMeta.subjects ?? [])
      .filter((s) => s.enabled && s.rewardEnabled === false)
      .map((s) => ({
        id: s.id,
        label: descById[s.id]?.label ?? s.label,
        mark: descById[s.id]?.mark ?? '★',
        desc: descById[s.id]?.desc ?? '纯学巩固 · 不限题数、不计分',
      }));
    if (fromCatalog.length > 0) return fromCatalog;
    return practiceSubjects.map(([id, , mark]) => ({
      id,
      label: descById[id]?.label ?? id,
      mark,
      desc: descById[id]?.desc ?? '纯学巩固 · 不限题数、不计分',
    }));
  }

  private switchToPureStudySubject(subjectId: string): void {
    if (this.quizBusy || this.quizLockUntilMs > Date.now()) {
      this.showToast('请等当前题目处理完再切换专项', 'warn');
      return;
    }
    this.quizSubject = subjectId;
    if (subjectId === 'english_vocab') {
      void this.refreshVocabOverview(true);
    } else {
      this.vocabBookOpen = false;
    }
    if (subjectId === 'math_practice' && !this.mathTopic) {
      const units = this.catalog?.quizMeta.banks?.find((b) => b.subject === 'math_practice')?.units;
      this.mathTopic = units?.[0]?.id ?? 'brackets';
    }
    void this.fetchNextQuestion(true);
  }

  private enterDailyLimitGuideView(): void {
    this.clearQuizTimers();
    this.quizQuestion = null;
    this.quizResult = null;
    this.quizError = '';
    this.resetQuizAnswerState();
    this.renderQuizDrawer();
  }

  private applyDailyLimitError(err: ApiError): void {
    this.clearQuizTimers();
    this.resetQuizAnswerState();
    const details = err.details && typeof err.details === 'object' ? (err.details as Record<string, unknown>) : undefined;
    const prev = this.getDailyLimitStatus();
    const limit = Number(details?.daily_limit ?? details?.dailyLimit ?? prev.limit ?? 30);
    const count = Number(details?.daily_answered ?? details?.dailyAnswered ?? Math.max(prev.count, limit));
    const isWeekend =
      details?.is_weekend !== undefined
        ? Boolean(details.is_weekend)
        : details?.isWeekend !== undefined
        ? Boolean(details.isWeekend)
        : prev.isWeekend;
    if (this.quizSession) {
      this.quizSession = {
        ...this.quizSession,
        dailyAnsweredCount: count,
        dailyFullLimit: limit,
        dailyHalfLimit: limit,
        dailyLimitReached: true,
        isWeekendLimit: isWeekend,
        dailyRewardMultiplier: 0,
      };
    } else {
      this.quizSession = {
        dailyAnsweredCount: count,
        dailyFullLimit: limit,
        dailyHalfLimit: limit,
        dailyLimitReached: true,
        isWeekendLimit: isWeekend,
        dailyRewardMultiplier: 0,
        currentDifficulty: 'easy',
        streak: 0,
        consecutiveWrong: 0,
        roundProgress: 0,
        roundFirstTryCorrect: 0,
        roundSize: 5,
        roundSlots: ['pending', 'pending', 'pending', 'pending', 'pending'],
        focusMode: false,
        focusRecoveryStreak: 0,
        cooldownUntilMs: 0,
        pendingRetryCount: 0,
        unopenedChests: [],
      };
    }
    if (this.lobby?.quizSummary) {
      this.lobby = {
        ...this.lobby,
        quizSummary: {
          ...this.lobby.quizSummary,
          dailyAnsweredCount: count,
          dailyFullLimit: limit,
          dailyLimitReached: true,
          isWeekendLimit: isWeekend,
        },
      };
    }
    this.quizQuestion = null;
    this.quizError = '';
    this.renderHeroCard();
  }

  private async refreshVocabOverview(rerender = true): Promise<void> {
    if (!this.user || !this.api.isServerOnline()) return;
    const reqSeq = ++this.vocabRequestSeq;
    this.vocabOverviewLoading = true;
    try {
      const unitToLoad = this.vocabBookOpen ? Math.max(1, this.vocabUnit) : 0;
      const ov = await this.api.getVocabOverview(unitToLoad);
      if (reqSeq !== this.vocabRequestSeq) return;
      this.vocabOverview = ov;
      if (rerender && this.activeView === 'quiz' && this.quizSubject === 'english_vocab') {
        this.renderQuizDrawer();
      }
    } catch {
      // 单词本概览加载失败不阻断做题流程
    } finally {
      if (reqSeq === this.vocabRequestSeq) {
        this.vocabOverviewLoading = false;
      }
    }
  }

  private populateGradeOptions(selectEl: HTMLSelectElement, selectedId: string): void {
    clear(selectEl);
    const grades = this.getGrades();
    for (const g of grades) {
      const opt = el('option', '', g.label) as HTMLOptionElement;
      opt.value = g.id;
      if (g.id === selectedId) opt.selected = true;
      selectEl.appendChild(opt);
    }
    if (!selectEl.value && grades.length > 0) {
      selectEl.value = grades.find((g) => g.id === 'g5')?.id ?? grades[0].id;
    }
  }

  private populateOpponentSelect(): void {
    clear(this.opponentSelect);
    const randomOpt = el('option', '', '随机匹配') as HTMLOptionElement;
    randomOpt.value = 'random';
    this.opponentSelect.appendChild(randomOpt);
    for (const id of MECHA_ORDER) {
      const def = MECHA_REGISTRY[id];
      if (!def) continue;
      const opt = el('option', '', def.displayName) as HTMLOptionElement;
      opt.value = id;
      this.opponentSelect.appendChild(opt);
    }
    this.opponentSelect.value = this.opponentMechaId;
  }

  private resolveMechaAccent(mechaId: MechaId | undefined, fallback = '#94a3b8'): string {
    if (!mechaId) return this.hubTheme === 'jade' ? '#465b50' : fallback;
    if (this.hubTheme === 'jade') {
      return JADE_MECHA_ACCENT_MAP[mechaId]?.hex ?? '#0e5e56';
    }
    return MECHA_REGISTRY[mechaId]?.themeCss.accent ?? fallback;
  }

  private applyMechaTheme(mechaId: MechaId): void {
    const def = MECHA_REGISTRY[mechaId] ?? getMechaDef(MECHA_ORDER[0]);
    const t = def.themeCss;
    const isJade = this.hubTheme === 'jade';
    const jadeAccent = isJade
      ? (JADE_MECHA_ACCENT_MAP[def.id] ?? { hex: '#0e5e56', rgb: '14, 94, 86', deep: '#0a443e' })
      : null;
    const accentHex = jadeAccent ? jadeAccent.hex : t.accent;
    const accentRgb = jadeAccent ? jadeAccent.rgb : t.accentRgb;
    const accentDeep = jadeAccent ? jadeAccent.deep : t.deep;

    this.root.dataset.mecha = def.id;
    document.body.style.setProperty('--hub-bg-accent-rgb', accentRgb);
    const targets = [this.root, this.panelLayer, this.gachaOverlay, this.authOverlay, this.toastLayer];
    for (const node of targets) {
      node.style.setProperty('--mecha-accent', accentHex);
      node.style.setProperty('--mecha-accent-rgb', accentRgb);
      node.style.setProperty('--mecha-accent-soft', `rgba(${accentRgb}, ${isJade ? '0.13' : '0.16'})`);
      node.style.setProperty('--mecha-accent-border', `rgba(${accentRgb}, ${isJade ? '0.48' : '0.54'})`);
      node.style.setProperty('--mecha-accent-deep', accentDeep);
    }
  }

  private getUserMecha(id: MechaId): UserMecha | undefined {
    return this.mechas.find((m) => m.mechaId === id);
  }

  private getEquippedMechaId(): MechaId {
    return this.mechas.find((m) => m.isEquipped)?.mechaId ?? this.selectedMechaId ?? MECHA_ORDER[0];
  }

  private mergeWallet(next: Wallet): void {
    this.wallet = {
      ...next,
      battleFuel: next.battleFuel ?? this.wallet.battleFuel,
      maxBattleFuel: next.maxBattleFuel ?? this.wallet.maxBattleFuel,
      battleFuelProgress: next.battleFuelProgress ?? this.wallet.battleFuelProgress,
      questionsPerBattle: next.questionsPerBattle ?? this.wallet.questionsPerBattle,
    };
  }

  private syncTopRail(): void {
    this.pilotNameEl.textContent = this.user?.displayName ?? (this.guestOfflineMode ? '演示机师' : '未登录');
    const effGrade = this.gradeInfo?.effectiveGrade ?? this.user?.registeredGrade ?? 'g5';
    const effTerm = this.getEffectiveTerm();
    this.gradeChipText.textContent = this.getGradeTermLabel(effGrade, effTerm);
    this.seasonTextEl.textContent = formatSeasonRemaining(this.season);
    this.creditsValEl.textContent = formatNum(this.wallet.credits);
    this.ticketsValEl.textContent = formatNum(this.wallet.tickets);
    this.crystalsValEl.textContent = formatNum(this.wallet.crystals ?? 0);
    this.alloyValEl.textContent = formatNum(this.wallet.alloy);
    const fuel = this.wallet.battleFuel ?? 0;
    const maxFuel = this.wallet.maxBattleFuel ?? 6;
    const fuelProg = this.wallet.battleFuelProgress ?? 0;
    const qPerBattle = this.wallet.questionsPerBattle ?? 10;
    this.fuelValEl.textContent = this.user ? `${fuel}/${maxFuel}` : '演示';
    this.fuelPillEl.classList.toggle('is-empty', Boolean(this.user && fuel <= 0));
    this.fuelPillEl.title = `出击燃料：每次对战消耗 1 格 · 满 ${qPerBattle} 充能点充 1 格（易+1 / 中+2 / 难+3 / 数学中+3 / 数学难+4 · 判断题×0.75；当前 ${fuelProg}/${qPerBattle}）`;
    if (this.user && fuel <= 0) {
      this.deployBtn.classList.add('is-fuel-empty');
      this.deployTitleEl.textContent = '去答题充能';
      this.deploySubEl.textContent = `充能 ${fuelProg}/${qPerBattle} · 差 ${Math.max(1, qPerBattle - fuelProg)} 点`;
    } else {
      this.deployBtn.classList.remove('is-fuel-empty');
      this.deployTitleEl.textContent = '机甲对战';
      this.deploySubEl.textContent = this.user
        ? `消耗 1 燃料 · 剩 ${fuel}/${maxFuel}`
        : 'ARENA // 演示模式';
    }

    if (this.gradeInfo && this.gradeInfo.promotedCount > 0 && !this.promoteDismissed) {
      this.promoteText.textContent = `新学年快乐！系统已为你自动升至【${this.getGradeTermLabel(this.gradeInfo.effectiveGrade, this.getEffectiveTerm())}】，题库已同步切换，加油！`;
      this.promoteBanner.classList.remove('hidden');
    } else {
      this.promoteBanner.classList.add('hidden');
    }
  }

  private syncNavDots(): void {
    const eq = this.getUserMecha(this.getEquippedMechaId());
    const nextLvCost = this.getNextLevelCost(eq?.level ?? 1);
    const canLvUp =
      !!eq &&
      !!nextLvCost &&
      this.wallet.credits >= nextLvCost.credits &&
      this.wallet.alloy >= nextLvCost.alloy;
    const nextStar = this.getNextStarSpec(eq?.star ?? 0);
    const canStarUp =
      !!eq && !!nextStar && eq.shards >= nextStar.shards && this.wallet.credits >= nextStar.credits;
    this.navUpgradeDot.hidden = !(canLvUp || canStarUp);
  }

  private renderEquippedSummary(): void {
    const def = getMechaDef(this.getEquippedMechaId());
    if (this.portrait.dataset.id !== def.id) {
      this.portrait.dataset.id = def.id;
      this.portrait.alt = def.displayName;
      this.portrait.src = '/mechas/' + encodeURIComponent(def.id) + '.webp';
    }
    const owned = this.getUserMecha(def.id);
    this.summaryEyebrow.textContent = owned?.isEquipped
      ? `出战机甲  /  ${def.codename}`
      : `演示机甲  /  ${def.codename}`;
    this.summaryTitle.textContent = def.displayName;
    const stats = this.lobby?.seasonStats;
    const wl = stats ? `${stats.wins}胜 ${stats.losses}负` : def.roleSummary.split(' · ')[0];
    const lvText = owned ? `Lv.${owned.level} · ${owned.star}★` : '未拥有';
    this.summaryStats.textContent = `${lvText} · ${wl}`;
  }

  private bumpCurrencyPill(pill: HTMLElement): void {
    pill.classList.remove('is-bump');
    void pill.offsetWidth;
    pill.classList.add('is-bump');
  }

  private getRivalMechaDef() {
    const p1 = this.getEquippedMechaId();
    if (this.opponentMechaId !== 'random' && this.opponentMechaId !== p1 && MECHA_REGISTRY[this.opponentMechaId]) {
      return MECHA_REGISTRY[this.opponentMechaId];
    }
    const fallback = MECHA_ORDER.find((id) => id !== p1) ?? MECHA_ORDER[0];
    return MECHA_REGISTRY[fallback] ?? getMechaDef(MECHA_ORDER[0]);
  }

  private renderHeroCard(): void {
    clear(this.heroEmblemWrap);
    this.heroEmblemWrap.appendChild(createIconEl('chest', 'hub-hero-chest-icon'));

    const summary = this.lobby?.quizSummary;
    const sess = this.quizSession;
    const { count: dailyCount, limit: dailyFull, reached: dailyLimitReached, isWeekend } = this.getDailyLimitStatus();
    const roundSize = sess?.roundSize ?? summary?.roundSize ?? 5;
    const roundProgress = sess?.roundProgress ?? summary?.roundProgress ?? 0;
    const slots = sess?.roundSlots ?? summary?.roundSlots ?? [];
    const streak = sess?.streak ?? summary?.streak ?? 0;
    const unopenedCount = sess?.unopenedChests
      ? sess.unopenedChests.length
      : (this.lobby?.unopenedChests ?? 0);

    if (dailyLimitReached && unopenedCount === 0) {
      this.heroTitleEl.textContent = '今日常规答题已满额';
      this.heroSubEl.textContent = isWeekend
        ? `周末 ${dailyFull} 题已达上限 · 去下方专项训练继续巩固`
        : `周一至周五限 ${dailyFull} 题（周末 60 题）· 去专项训练吧`;
    } else {
      this.heroTitleEl.textContent = '答 ' + roundSize + ' 题，赢宝箱';
      this.heroSubEl.textContent = isWeekend ? '周末开放 60 题 · 本轮全对可得黄金箱' : '本轮全对可得黄金箱';
    }
    this.heroDailyEl.textContent = '本轮 ' + roundProgress + ' / ' + roundSize;
    this.heroStreakEl.textContent = '连续答对 ' + streak + ' 题';

    clear(this.heroSlotsEl);
    for (let i = 0; i < roundSize; i++) {
      const st = slots[i] ?? 'pending';
      const cell = el(
        'div',
        `hub-hero-slot ${st}`,
        st === 'correct' ? '✓' : st === 'wrong' || st === 'too_fast' ? '•' : String(i + 1),
      );
      this.heroSlotsEl.appendChild(cell);
    }

    this.heroCtaBtn.classList.toggle('has-chest', unopenedCount > 0);
    this.heroCtaBtn.classList.toggle('is-daily-capped', dailyLimitReached && unopenedCount === 0);
    this.heroCtaTextEl.textContent = unopenedCount > 0 ? '查看待开宝箱 × ' + unopenedCount
      : dailyLimitReached ? '常规已锁定 · 去纯学专项'
      : roundProgress ? '继续答题' : '开始答题';
    this.heroCtaBadgeEl.textContent = '今日 ' + dailyCount + ' / ' + dailyFull + ' 题  →';
    this.renderPractice();
  }

  private renderPractice(): void {
    clear(this.practiceGrid);
    for (const [subject, title, mark, initial] of practiceSubjects) {
      const meta = this.catalog?.quizMeta.subjects.find((s) => s.id === subject);
      if (this.catalog && !meta?.enabled) continue;
      const history = readPractice(this.user?.id, subject);
      const btn = el('button', 'academy-topic ' + subject) as HTMLButtonElement;
      btn.type = 'button';
      const icon = el('span', 'academy-symbol', mark);
      icon.setAttribute('aria-hidden', 'true');
      const topic = history[0]?.label || initial;
      const recent = history.filter((r) => r.label === topic).slice(0, 10);
      const hits = recent.filter((r) => r.correct).length;
      const review = recent.length >= 3 && hits * 3 < recent.length * 2;
      const prefix = subject === 'math_practice' ? (review ? '再练练' : '继续') : '上次';
      const caption = recent.length ? prefix + ' · ' + topic : initial;
      const detail = el('span', 'academy-detail', caption);
      detail.title = caption;
      btn.append(icon, el('strong', '', title), detail);
      if (recent.length) {
        btn.append(el('small', '', '近期答对 ' + hits + ' / ' + recent.length));
      }
      btn.addEventListener('click', () => {
        if (subject === 'math_practice') {
          const units = this.catalog?.quizMeta.banks?.find((b) => b.subject === subject)?.units;
          this.mathTopic = units?.find((u) => u.id === history[0]?.unit)?.id ?? 'brackets';
        }
        this.startLobbyQuiz(subject);
      });
      this.practiceGrid.appendChild(btn);
    }
  }

  private getPendingResultChest(): QuizChestItem | null {
    const chest = this.quizResult?.chestReward;
    if (!chest || chest.opened) return null;
    const unopened = this.quizSession?.unopenedChests;
    if (unopened && chest.id !== undefined && !unopened.some((c) => c.id === chest.id)) {
      return null;
    }
    return chest;
  }

  private finishCompletedQuizRoundState(): void {
    if (this.quizRoundSnapshot) {
      this.quizPrevRoundTier = this.quizRoundSnapshot.tier;
      this.quizRivalTilt = 0;
      this.persistQuizRivalTilt();
    }
    this.quizRoundSnapshot = null;
    if (this.quizResult) {
      this.quizRequestSeq++;
      this.quizQuestion = null;
      this.quizResult = null;
      this.quizError = '';
      this.quizLockUntilMs = 0;
      this.resetQuizAnswerState();
    }
  }

  private startLobbyQuiz(subject = 'all'): void {
    if (this.quizBusy || this.quizLockUntilMs > Date.now()) {
      this.showToast('上一题还在处理中，请稍后重试', 'warn');
      return;
    }
    const changeTopic = subject === 'math_practice' && this.quizQuestion?.unitId !== this.mathTopic;
    if (subject !== this.quizSubject || changeTopic || this.quizResult !== null) {
      this.quizRequestSeq++;
      this.quizQuestion = null;
      this.quizResult = null;
      this.quizRoundSnapshot = null;
      this.quizError = '';
      this.quizLastBubble = '';
      this.quizSubject = subject;
      this.vocabBookOpen = false;
      this.resetQuizAnswerState();
    }
    if (subject === 'english_vocab') void this.refreshVocabOverview(false);
    this.openView('quiz');
  }

  private setAuthMode(mode: 'login' | 'register'): void {
    this.authMode = mode;
    this.authTabLogin.classList.toggle('active', mode === 'login');
    this.authTabRegister.classList.toggle('active', mode === 'register');
    const isReg = mode === 'register';
    this.authDisplayNameField.hidden = !isReg;
    this.authGradeField.hidden = !isReg;
    this.authAutoPromoteRow.hidden = !isReg;
    this.authHintEl.hidden = !isReg;
    this.authPasswordInput.autocomplete = isReg ? 'new-password' : 'current-password';
    this.authSubmitBtn.textContent = isReg ? '创建机师档案并进入机库' : '接入机库';
    this.setAuthError('');
  }

  private setAuthError(msg: string): void {
    if (!msg) {
      this.authErrorEl.classList.add('hidden');
      this.authErrorText.textContent = '';
      return;
    }
    this.authErrorText.textContent = msg;
    this.authErrorEl.classList.remove('hidden');
  }

  private async handleAuthSubmit(): Promise<void> {
    const username = this.authUsernameInput.value.trim();
    const password = this.authPasswordInput.value;
    if (!username || !password) {
      this.setAuthError('请填写用户名和密码哦~');
      return;
    }
    if (this.authMode === 'register' && password.length < 6) {
      this.setAuthError('密码至少需要 6 位字符，请再多加一点点吧！');
      return;
    }

    this.authSubmitBtn.disabled = true;
    this.setAuthError('');
    try {
      if (this.authMode === 'register') {
        const res = await this.api.register({
          username,
          password,
          displayName: this.authDisplayNameInput.value.trim() || username,
          grade: this.authGradeSelect.value || 'g5',
          term: this.authTermSelect.value === 'b' ? 'b' : 'a',
          autoPromoteGrade: this.authAutoPromoteInput.checked,
        });
        this.user = res.user;
        this.gradeInfo = res.gradeInfo;
        this.unitProgress = { ...(res.user.unitProgress ?? {}) };
        this.mergeWallet(res.wallet);
        this.mechas = [...res.mechas];
        this.guestOfflineMode = false;
        this.offlineChip.hidden = true;
        this.showToast(`欢迎入列，${res.user.displayName}！初始补给已到账`, 'info');
      } else {
        const res = await this.api.login({ username, password });
        this.user = res.user;
        this.gradeInfo = res.gradeInfo;
        this.unitProgress = { ...(res.user.unitProgress ?? {}) };
        this.mergeWallet(res.wallet);
        this.mechas = [...res.mechas];
        this.guestOfflineMode = false;
        this.offlineChip.hidden = true;
        this.showToast(`欢迎回来，${res.user.displayName}！`);
      }

      this.authOverlay.classList.add('hidden');
      this.promoteDismissed = false;
      this.coach.unlock();
      this.coach.playFocusRecover();
      if (!this.muted) {
        this.lobbyMusic.unlockAndStart();
      }
      this.syncTopRail();
      this.renderEquippedSummary();
      await this.refreshLobby();
      if (this.activeView === 'lobby') {
        this.openView('lobby');
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : '操作失败，请稍后重试';
      this.setAuthError(msg);
    } finally {
      this.authSubmitBtn.disabled = false;
    }
  }

  private applyMeResponse(me: {
    user: User;
    effectiveGrade: string;
    registeredGrade: string;
    effectiveTerm?: 'a' | 'b' | string;
    registeredTerm?: 'a' | 'b' | string;
    unitProgress?: Readonly<Record<string, number>>;
    gradeAnchorYear: number;
    autoPromoteGrade: boolean;
    promotedCount: number;
    nextPromoteAt: string;
    wallet: Wallet;
    mechas: readonly UserMecha[];
    grades?: readonly GradeDef[];
  }): void {
    this.user = me.user;
    this.gradeInfo = {
      effectiveGrade: me.effectiveGrade,
      registeredGrade: me.registeredGrade,
      effectiveTerm: me.effectiveTerm ?? me.user.registeredTerm ?? 'a',
      registeredTerm: me.registeredTerm ?? me.user.registeredTerm ?? 'a',
      gradeAnchorYear: me.gradeAnchorYear,
      autoPromoteGrade: me.autoPromoteGrade,
      promotedCount: me.promotedCount,
      nextPromoteAt: me.nextPromoteAt,
    };
    this.unitProgress = { ...(me.unitProgress ?? me.user.unitProgress ?? {}) };
    this.mergeWallet(me.wallet);
    this.mechas = [...me.mechas];
    const eq = this.mechas.find((m) => m.isEquipped) ?? this.mechas[0];
    if (eq) this.selectedMechaId = eq.mechaId;
    if (me.grades?.length) {
      this.populateGradeOptions(this.authGradeSelect, me.effectiveGrade);
    }
    this.syncTopRail();
    this.applyMechaTheme(this.selectedMechaId);
    this.renderEquippedSummary();
    this.syncNavDots();
  }

  private async handleLogout(): Promise<void> {
    const hadUser = Boolean(this.user);
    const roomCodeToLeave = this.activeRoom?.code ?? '';
    const hadActiveRoom = Boolean(roomCodeToLeave);
    if (hadUser && roomCodeToLeave) {
      try {
        await this.api.leaveRoom(roomCodeToLeave);
      } catch {
        // 即使离房请求失败也继续执行登出与本地清理
      }
    }
    if (hadUser) {
      try {
        await this.api.logout();
      } catch {
        if (hadActiveRoom) this.teardownRoomSession();
        this.showToast('退出登录未成功，请检查网络后重试', 'error');
        return;
      }
    }
    this.user = null;
    this.guestOfflineMode = false;
    this.mechas = [];
    this.chips = [];
    this.lobby = null;
    this.wallet = { credits: 0, alloy: 0, crystals: 0, tickets: 0, battleFuel: 0, maxBattleFuel: 6, battleFuelProgress: 0, questionsPerBattle: 10 };
    this.clearQuizTimers();
    this.clearGachaTimers();
    this.closeGachaMechaPreview();
    this.gachaPools = [];
    this.gachaPoolsSynced = false;
    this.gachaRequestSeq += 1;
    this.chestCeremony.hide();
    this.quizRequestSeq += 1;
    this.quizSession = null;
    this.quizQuestion = null;
    this.quizResult = null;
    this.quizBusy = false;
    this.quizError = '';
    this.quizSubject = 'all';
    this.mathTopic = 'brackets';
    this.gradeInfo = null;
    this.promoteDismissed = false;
    this.lbData = null;
    this.lbSeasonId = '';
    this.lbLoading = false;
    this.lbError = '';
    this.lbRequestSeq += 1;
    this.lobbyRequestSeq += 1;
    this.bagRequestSeq += 1;
    this.bagMutationSeq += 1;
    this.teardownRoomSession();
    if (hadActiveRoom) {
      this.callbacks.onRoomStreamEvent?.({ type: 'closed', reason: '已退出登录' });
    }
    this.quizLockUntilMs = 0;
    this.stopRestTimer();
    this.resetQuizAnswerState();
    this.quizRoundSnapshot = null;
    this.quizPrevRoundTier = null;
    this.quizLastBubble = '';
    this.quizLastBurst = null;
    this.quizCooldownCard = null;
    this.quizRivalTilt = 0;
    this.quizHintOpen = false;
    this.unitProgress = {};
    this.vocabOverview = null;
    this.vocabOverviewLoading = false;
    this.vocabRequestSeq += 1;
    this.vocabBookOpen = false;
    this.vocabUnit = 1;
    this.vocabRevealedIds.clear();
    this.persistQuizRivalTilt();
    this.persistQuizCooldownCard(null);
    this.coach.resetMemory();
    this.authPasswordInput.value = '';
    this.openView('lobby');
    this.authOverlay.classList.remove('hidden');
  }

  public notify(msg: string, tone: 'info' | 'warn' | 'error' = 'info'): void {
    this.showToast(msg, tone);
  }

  public syncSessionFuel(session: MatchSession): void {
    if (session.battleFuel !== undefined) {
      this.wallet = {
        ...this.wallet,
        battleFuel: session.battleFuel,
        maxBattleFuel: session.maxBattleFuel ?? this.wallet.maxBattleFuel,
        battleFuelProgress: session.battleFuelProgress ?? this.wallet.battleFuelProgress,
        questionsPerBattle: session.questionsPerBattle ?? this.wallet.questionsPerBattle,
      };
      this.syncTopRail();
    }
  }

  public markFuelEmptyAndOpenQuiz(): void {
    this.wallet = { ...this.wallet, battleFuel: 0 };
    this.syncTopRail();
    this.startLobbyQuiz();
  }

  private async handleDeploy(): Promise<void> {
    const p1 = this.getEquippedMechaId();
    const pool = MECHA_ORDER.filter((id) => id !== p1);
    const p2: MechaId =
      this.opponentMechaId !== 'random' && MECHA_REGISTRY[this.opponentMechaId]
        ? this.opponentMechaId
        : pool[Math.floor(Math.random() * pool.length)] ?? MECHA_ORDER[1];

    if (!this.user || !this.api.isServerOnline()) {
      tryAutoFullscreenOnTouch();
      this.callbacks.onDeployMatch(p1, p2, null);
      return;
    }

    const curFuel = this.wallet.battleFuel;
    const fuelProg = this.wallet.battleFuelProgress ?? 0;
    const qPerBattle = this.wallet.questionsPerBattle ?? 10;
    if (curFuel !== undefined && curFuel <= 0) {
      this.showToast(`出击燃料不足！再攒 ${Math.max(1, qPerBattle - fuelProg)} 充能点即可补充 1 格燃料开战`, 'warn');
      this.startLobbyQuiz();
      return;
    }

    tryAutoFullscreenOnTouch();
    this.deployBtn.disabled = true;
    try {
      const session = await this.api.startMatch({ p1MechaId: p1, p2MechaId: p2 });
      if (session.battleFuel !== undefined) {
        this.wallet = {
          ...this.wallet,
          battleFuel: session.battleFuel,
          maxBattleFuel: session.maxBattleFuel ?? this.wallet.maxBattleFuel,
          battleFuelProgress: session.battleFuelProgress ?? this.wallet.battleFuelProgress,
          questionsPerBattle: session.questionsPerBattle ?? this.wallet.questionsPerBattle,
        };
        this.syncTopRail();
      }
      this.callbacks.onDeployMatch(session.p1MechaId || p1, session.p2MechaId || p2, session);
    } catch (err) {
      const isFuelEmpty = err instanceof ApiError && err.code === 'insufficient_battle_fuel';
      const msg = err instanceof Error ? err.message : '出击请求失败，请稍后重试';
      this.showToast(msg, 'warn');
      if (isFuelEmpty) {
        this.markFuelEmptyAndOpenQuiz();
      }
    } finally {
      this.deployBtn.disabled = false;
    }
  }

  // ============================================================================
  // 模块 3：做题抢箱抽屉 (QuizDrawer v6.1) — 嘴硬宿敌 5 球单挑 + 天降宝箱三阶段仪式
  // ============================================================================

  private restoreQuizSessionCache(): void {
    try {
      const rawTilt = window.sessionStorage.getItem(QUIZ_TILT_STORAGE_KEY);
      if (rawTilt !== null) {
        const n = Number(rawTilt);
        if (Number.isFinite(n)) this.quizRivalTilt = Math.max(0, Math.min(100, Math.round(n)));
      }
      const rawCd = window.sessionStorage.getItem(QUIZ_COOLDOWN_STORAGE_KEY);
      if (rawCd) {
        const parsed = JSON.parse(rawCd) as QuizCooldownCard;
        if (parsed && typeof parsed.tipBody === 'string') {
          this.quizCooldownCard = parsed;
        }
      }
    } catch {
      // sessionStorage 不可用时安全忽略
    }
  }

  private persistQuizRivalTilt(): void {
    try {
      window.sessionStorage.setItem(QUIZ_TILT_STORAGE_KEY, String(this.quizRivalTilt));
    } catch {
      // ignore
    }
  }

  private persistQuizCooldownCard(card: QuizCooldownCard | null): void {
    try {
      if (card) {
        window.sessionStorage.setItem(QUIZ_COOLDOWN_STORAGE_KEY, JSON.stringify(card));
      } else {
        window.sessionStorage.removeItem(QUIZ_COOLDOWN_STORAGE_KEY);
      }
    } catch {
      // ignore
    }
  }

  private stopRestTimer(): void {
    if (this.quizRestTimer !== null) {
      window.clearInterval(this.quizRestTimer);
      this.quizRestTimer = null;
    }
    this.quizRestSecondsLeft = 0;
  }

  private startEyeCareRest(): void {
    this.stopRestTimer();
    this.quizRestSecondsLeft = 20;
    this.quizRestTimer = window.setInterval(() => {
      if (this.disposed || this.activeView !== 'quiz') {
        this.stopRestTimer();
        return;
      }
      this.quizRestSecondsLeft -= 1;
      if (this.quizRestSecondsLeft <= 0) {
        this.stopRestTimer();
        this.coach.playFocusRecover();
        this.showToast('远眺 20 秒完成！眼睛充满电啦，继续出发吧！');
      }
      this.renderQuizDrawer();
    }, 1000);
    this.renderQuizDrawer();
  }

  private clearQuizTimers(): void {
    if (this.quizThinkTimer !== null) {
      window.clearInterval(this.quizThinkTimer);
      this.quizThinkTimer = null;
    }
  }

  private resetQuizAnswerState(): void {
    this.listenAudio.stop();
    this.quizChosenIdx = null;
    this.quizChosenIndices = [];
    this.quizFillText = '';
    this.quizFillTexts = [];
    this.quizOrderPoolIndices = [];
    this.quizPlotPoints = [];
    this.quizListenSlow = false;
    this.quizListenPlays = 0;
  }

  private hasValidQuizAnswer(): boolean {
    const q = this.quizQuestion;
    if (!q) return false;
    switch (q.questionType) {
      case 'choice':
      case 'true_false':
      case 'listen_choice':
        return this.quizChosenIdx !== null;
      case 'multi_choice':
        return this.quizChosenIndices.length >= 1;
      case 'fill_number':
      case 'fill_text':
        return this.quizFillText.trim().length > 0;
      case 'multi_blank': {
        const blanks = q.blanks ?? [];
        return blanks.length > 0 && blanks.every((_, i) => (this.quizFillTexts[i] ?? '').trim().length > 0);
      }
      case 'order_tokens':
        return this.quizOrderPoolIndices.length >= 1;
      case 'grid_plot': {
        const reqCount = getRequiredPlotPointCount(q.grid);
        const mode = q.grid?.mode;
        if (
          reqCount !== null &&
          (mode === 'triangle_area' || mode === 'parallelogram_area' || mode === 'trapezoid_area')
        ) {
          return this.quizPlotPoints.length === reqCount;
        }
        return this.quizPlotPoints.length >= 1;
      }
      default:
        return this.quizChosenIdx !== null;
    }
  }

  private spawnFloatPop(text: string, color: 'gold' | 'silver' | 'green' | 'amber' | 'cyan', offsetX = 0, offsetY = 0): void {
    const node = el('div', `quiz-float-pop ${color}`, text);
    node.style.left = `calc(50% + ${offsetX}px)`;
    node.style.top = `calc(46% + ${offsetY}px)`;
    this.floatLayer.appendChild(node);
    const tid = window.setTimeout(() => {
      this.toastTimers.delete(tid);
      node.remove();
    }, 1080);
    this.toastTimers.add(tid);
  }

  private spawnPosterStamp(text: string): void {
    const stamp = el('div', 'quiz-poster-stamp', text);
    this.floatLayer.appendChild(stamp);
    const tid = window.setTimeout(() => {
      this.toastTimers.delete(tid);
      stamp.remove();
    }, 960);
    this.toastTimers.add(tid);
  }

  private triggerCoach(
    event: CoachLineEvent,
    mood: CoachMood,
    verdict?: 'correct' | 'wrong' | 'too_fast',
    isRetry?: boolean,
    resetRound = false,
  ): string {
    this.quizLastMood = mood;
    const snap = this.quizRoundSnapshot;
    const sess = this.quizSession;
    const roundSize = snap?.roundSize ?? sess?.roundSize ?? 5;
    const roundProgress = snap ? roundSize : sess?.roundProgress ?? 0;
    const youScore = snap ? snap.you : sess?.roundFirstTryCorrect ?? 0;
    const rivalScore = snap ? snap.rival : Math.max(0, roundProgress - youScore);
    const line = this.coach.speakContext({
      event,
      verdict,
      youScore,
      rivalScore,
      roundProgress,
      roundSize,
      streak: sess?.streak ?? 0,
      consecutiveWrong: sess?.consecutiveWrong ?? 0,
      isRetry,
      prevRoundTier: this.quizPrevRoundTier,
      resetRound,
    });
    this.quizLastBubble = line;
    return line;
  }

  private createRivalMechaAvatar(mechaId: MechaId, tilt: number, lastVerdict?: string): HTMLElement {
    const state =
      tilt >= 100
        ? 'ko'
        : tilt >= 50
        ? 'sweat'
        : lastVerdict === 'wrong' || lastVerdict === 'too_fast' || tilt === 0
        ? 'smug'
        : 'focused';
    const wrap = el('div', `rival-portrait state-${state}`);
    const def = MECHA_REGISTRY[mechaId] ?? getMechaDef(MECHA_ORDER[0]);
    wrap.style.setProperty('--rival-accent', def.themeCss.accent);
    wrap.appendChild(createMechaEmblemEl(mechaId, 'rival-portrait-emblem'));

    // 纯静态硬编码 SVG 表情配件（4 态明显区分：嚣张斜眼/冷静/冒汗破防/裂屏白旗KO）
    const exprMap: Readonly<Record<string, string>> = {
      smug: `<svg viewBox="0 0 48 48" class="rival-expr-svg" aria-hidden="true"><path d="M9 17h12v5H9zM27 17h12v5H27zM21 19h6" fill="#0f172a" stroke="#fbbf24" stroke-width="1.5"/><path d="M26 31q6-1 10-4" fill="none" stroke="#fde047" stroke-width="2" stroke-linecap="round"/></svg>`,
      focused: `<svg viewBox="0 0 48 48" class="rival-expr-svg" aria-hidden="true"><path d="M12 19l8 2M36 19l-8 2" stroke="#ffffff" stroke-width="2" stroke-linecap="round"/><path d="M17 31h14" stroke="#cbd5e1" stroke-width="2" stroke-linecap="round"/></svg>`,
      sweat: `<svg viewBox="0 0 48 48" class="rival-expr-svg" aria-hidden="true"><path d="M38 11c2 3 3 5 3 7a3 3 0 01-6 0c0-2 1-4 3-7z" fill="#38bdf8"/><path d="M11 16l9 4M37 16l-9 4" stroke="#fb923c" stroke-width="2.2" stroke-linecap="round"/><path d="M18 32q6-5 12 0" fill="none" stroke="#fdba74" stroke-width="2" stroke-linecap="round"/></svg>`,
      ko: `<svg viewBox="0 0 48 48" class="rival-expr-svg" aria-hidden="true"><path d="M13 15l7 7M20 15l-7 7M28 15l7 7M35 15l-7 7" stroke="#fde047" stroke-width="2.4" stroke-linecap="round"/><path d="M4 12l8-3v7l-8 3z" fill="#f8fafc" stroke="#94a3b8" stroke-width="1"/><path d="M18 33q6-3 12 0" fill="none" stroke="#f8fafc" stroke-width="2" stroke-linecap="round"/></svg>`,
    };
    const expr = document.createElement('span');
    expr.className = 'rival-expr-layer';
    expr.innerHTML = exprMap[state] ?? exprMap.focused;
    wrap.appendChild(expr);
    return wrap;
  }

  private getTiltStatusLabel(): string {
    const t = this.quizRivalTilt;
    if (t >= 100) return '💥 彻底破防 KO';
    if (t >= 80) return '最后一口气';
    if (t >= 50) return '嘴硬红温中';
    if (t >= 25) return '开始不服气';
    if (t > 0) return '装作不在意';
    return '嚣张冷笑';
  }

  private computeChestTrackForecast(
    roundProgress: number,
    roundFirstTryCorrect: number,
    roundSize: number,
    dailyMult: number,
  ): { targetTier: 'gold' | 'silver' | 'bronze' | 'consolation'; badge: string; tip: string } {
    const isRival = this.coach.getPersona() === 'rival';
    const left = Math.max(0, roundSize - roundProgress);
    const maxPossible = roundFirstTryCorrect + left;
    const isFullRate = dailyMult >= 0.99;

    const badge =
      maxPossible >= 5
        ? isFullRate
          ? '黄金含券!'
          : '黄金轻享'
        : maxPossible === 4
        ? '白银 90晶核'
        : maxPossible === 3
        ? '青铜 45晶核'
        : '能量补给包';
    const targetTier: 'gold' | 'silver' | 'bronze' | 'consolation' =
      maxPossible >= 5 ? 'gold' : maxPossible === 4 ? 'silver' : maxPossible === 3 ? 'bronze' : 'consolation';

    const rivalScore = Math.max(0, roundProgress - roundFirstTryCorrect);
    let tip = '';
    if (left === 0) {
      if (roundFirstTryCorrect >= 5) {
        tip = isRival ? '5 : 0 全胜！黄金含券箱归你！' : '5/5 全对满星！黄金含券箱已空投！';
      } else if (roundFirstTryCorrect === 4) {
        tip = isRival ? '4 : 1 赢下！差 1 题全胜，收白银箱！' : '4/5 白银箱到手！只差 1 题就是金箱啦！';
      } else if (roundFirstTryCorrect === 3) {
        tip = isRival ? '3 : 2 险胜！青铜箱到手！' : '3/5 青铜箱到手！多对 1 题就能升白银';
      } else {
        tip = isRival
          ? `${roundFirstTryCorrect} : ${rivalScore} 这轮算它赢了，下轮找回来！`
          : '补给包已送达！记住错题，下轮翻盘！';
      }
    } else if (left === 1 && roundFirstTryCorrect === 4) {
      tip = isRival
        ? '4 : 0 赛点！拿下这题直接抢走黄金含券箱！'
        : '差 1 题黄金含券箱！稳住就是满星王！';
    } else if (left === 1 && roundFirstTryCorrect === 3) {
      tip = isRival
        ? '3 : 1 领先 · 宿敌快绷不住了，冲白银！'
        : '青铜已落袋！再对 1 题升档白银 90 晶核';
    } else if (left === 1 && roundFirstTryCorrect === 2) {
      tip = isRival
        ? '2 : 2 平局决胜！赢下这题抢走青铜箱！'
        : '最后一题冲青铜！对这题直接多拿 45 晶核';
    } else if (left === 1) {
      tip = isRival
        ? `${roundFirstTryCorrect} : ${rivalScore} 最后一题 · 别让它得意太久！`
        : '收尾稳住手感，下轮 5 格满血冲金箱！';
    } else if (roundProgress === 0) {
      tip = isRival
        ? '0 : 0 开局 · 5 题全对直接抢走黄金含券箱！'
        : '连对 5 题，含券黄金箱直接空投！';
    } else if (maxPossible >= 5) {
      tip = isRival
        ? `${roundFirstTryCorrect} : ${rivalScore} 领先 · 再对 ${left} 题让它彻底没话说！`
        : `黄金还在射程内！再对 ${left} 题就掉券！`;
    } else if (roundFirstTryCorrect < rivalScore) {
      tip = isRival
        ? `${roundFirstTryCorrect} : ${rivalScore} 落后 · 不服？连对两题反超它！`
        : `稳扎稳打！再对 ${left} 题还能拿${maxPossible === 4 ? '白银' : maxPossible === 3 ? '青铜' : '补给'}！`;
    } else {
      tip = isRival
        ? `${roundFirstTryCorrect} : ${rivalScore} 咬紧了 · 宿敌脸色越来越难看！`
        : `再对 ${left} 题冲刺${maxPossible === 4 ? '白银箱（90晶核）' : '青铜箱（45晶核）'}！`;
    }

    return { targetTier, badge, tip };
  }

  private buildChestRevealCtaConfig(chest: QuizChestItem): RevealCtaConfig {
    const remainingChests = this.quizSession?.unopenedChests?.length ?? 0;
    const isRival = this.coach.getPersona() === 'rival';
    const crystals = this.wallet.crystals ?? 0;
    const pullsByCrystal = Math.floor(crystals / CRYSTAL_PULL_COST);
    const gapCrystal = Math.max(0, CRYSTAL_PULL_COST - (crystals % CRYSTAL_PULL_COST));
    const eq = this.getUserMecha(this.getEquippedMechaId());
    const nextLv = eq ? this.getNextLevelCost(eq.level) : null;
    const canLvUp =
      !!eq && !!nextLv && this.wallet.credits >= nextLv.credits && this.wallet.alloy >= nextLv.alloy;

    if (remainingChests > 0) {
      return {
        hookText: `太爽了！仓库里还有 ${remainingChests} 个空投箱排队等你掀盖！`,
        primaryLabel: `再开下一个空投箱（剩 ${remainingChests} 个）`,
        secondaryLabel: '稍后再开',
        secondaryAction: 'close',
        keepOpenQueue: true,
      };
    }

    const { limit: dailyFull, reached: dailyLimitReached, isWeekend } = this.getDailyLimitStatus();
    if (dailyLimitReached) {
      return {
        hookText: isRival
          ? isWeekend
            ? `宿敌举白旗：“周末 ${dailyFull} 球打满！常规赛锁定，去纯学专项练功吧！”`
            : `宿敌举白旗：“今日 ${dailyFull} 球满额！常规赛锁定（周末开放 60 题），去纯学专项练功吧！”`
          : isWeekend
          ? `周末 ${dailyFull} 题常规额度满额毕业！远眺放松 20 秒，继续巩固请前往纯学专项～`
          : `工作日 ${dailyFull} 题常规额度满额毕业！周末开放 60 题，现在去纯学专项继续巩固吧～`,
        primaryLabel: '前往纯学专项',
        secondaryLabel: this.wallet.tickets > 0 ? `去抽新机甲(${this.wallet.tickets}券)` : '回机库看机甲',
        secondaryAction: this.wallet.tickets > 0 ? 'gacha' : 'close',
      };
    }

    const totalReadyPulls = this.wallet.tickets + pullsByCrystal;
    const crystalHint =
      totalReadyPulls > 0
        ? `（已凑够 ${totalReadyPulls} 次抽卡机会！）`
        : `（距 160 晶核抽卡仅差 ${gapCrystal}！）`;

    if (chest.tier === 'gold') {
      const goldTone = this.coach.getLastGoldChestTone();
      const rivalHook =
        goldTone === 'tribute'
          ? `含 1 券 · 约 200 水晶等值！宿敌双手捧箱：“大人请笑纳，下局轻点虐行不行？”${crystalHint}`
          : goldTone === 'robbed'
          ? `含 1 券 · 约 200 水晶等值！宿敌捂胸口：“你抢走了我的宝箱，有本事再来一局！”${crystalHint}`
          : `含 1 券 · 约 200 水晶等值！宿敌嘴硬：“算你运气好，敢不敢再来？”${crystalHint}`;
      const rivalPrimary =
        goldTone === 'tribute'
          ? '再来 5 题，继续收贡！'
          : goldTone === 'robbed'
          ? '再来 5 题，再抢一箱！'
          : '再来 5 题，看你还嘴硬！';
      return {
        hookText: isRival
          ? rivalHook
          : `金箱到手（含 1 券 · 约 200 水晶等值）！${crystalHint} 趁手感火热再拿一箱？`,
        primaryLabel: isRival ? rivalPrimary : '再冲 5 题，连拿黄金宝箱！',
        secondaryLabel: this.wallet.tickets > 0 ? `拿券抽新机甲 (${this.wallet.tickets}券)` : canLvUp ? `去升 Lv.${(eq?.level ?? 1) + 1}！` : '去抽卡',
        secondaryAction: this.wallet.tickets > 0 ? 'gacha' : canLvUp ? 'upgrade' : 'gacha',
      };
    }

    if (chest.tier === 'silver') {
      return {
        hookText: isRival
          ? `宿敌挑眉：“就差一题没全对，拿个白银也想得意？”${crystalHint}`
          : `只差 1 题就爆黄金含券箱（约 200 水晶等值）！${crystalHint}`,
        primaryLabel: isRival ? '下轮 5/5，看你还嘴不嘴硬！' : '再冲 5 题，冲刺黄金含券箱！',
        secondaryLabel: canLvUp ? `合金够啦，升 Lv.${(eq?.level ?? 1) + 1}！` : this.wallet.tickets > 0 ? '去抽新机甲！' : '回机库整备',
        secondaryAction: canLvUp ? 'upgrade' : this.wallet.tickets > 0 ? 'gacha' : 'close',
      };
    }

    if (chest.tier === 'bronze') {
      return {
        hookText: isRival
          ? `宿敌摇头：“青铜而已，也就刚及格的水平吧？”${crystalHint}`
          : `再多对 1 题就升白银 90 晶核，手感刚好！`,
        primaryLabel: isRival ? '不算！再开 5 题赢给你看！' : '再冲 5 题，升档白银/黄金！',
        secondaryLabel: canLvUp ? `合金够啦，去升级！` : this.wallet.tickets > 0 ? '去抽新机甲！' : '回机库',
        secondaryAction: canLvUp ? 'upgrade' : this.wallet.tickets > 0 ? 'gacha' : 'close',
      };
    }

    return {
      hookText: isRival
        ? '宿敌装大度：“谢了，这么轻松赢一轮我都快不好意思了。”'
        : '错题秘籍已存档！这轮先热手，下轮翻盘冲银/金箱！',
      primaryLabel: isRival ? '手滑而已！立刻重开一轮！' : '再试 5 题，热好手冲宝箱！',
      secondaryLabel: '先回机库练招',
      secondaryAction: 'close',
    };
  }

  private getDynamicSubmitCopy(leftMs: number, hasAnswer: boolean): { label: string; sub: string; cls: string } {
    const isRival = this.coach.getPersona() === 'rival';
    const isPureStudy = this.isCurrentQuizPureStudy();
    const q = this.quizQuestion;
    const sess = this.quizSession;
    const slotNo = Math.min(sess?.roundSize ?? 5, (sess?.roundProgress ?? 0) + 1);
    const isQ5Gold = !isPureStudy && !q?.isRetry && slotNo === (sess?.roundSize ?? 5) && (sess?.roundFirstTryCorrect ?? 0) === (sess?.roundSize ?? 5) - 1;
    const isQ5 = !isPureStudy && !q?.isRetry && slotNo === (sess?.roundSize ?? 5);

    if (leftMs > 0) {
      const sec = (leftMs / 1000).toFixed(1);
      if (q?.isRetry) {
        return {
          label: isPureStudy ? `再练一遍 ${sec}s` : isRival ? `再看一遍 ${sec}s` : `温故读题中 ${sec}s`,
          sub: isPureStudy ? '巩固错题，答对提升掌握度' : isRival ? '刚才错了，这次总该看清了吧？' : '换了新数字，再赢它一次！',
          cls: 'is-thinking',
        };
      }
      if (isQ5Gold) {
        return {
          label: isRival ? `决胜读题 ${sec}s` : `决胜金箱读题 ${sec}s`,
          sub: isRival ? '拿下这题全胜，黄金券直接归你' : '稳住！这题对了黄金箱到手',
          cls: 'is-thinking',
        };
      }
      if (isQ5) {
        return {
          label: isRival ? `最后读题 ${sec}s` : `宝箱冲刺读题 ${sec}s`,
          sub: isRival ? '最后一题，别急着送分！' : '最后 1 题啦，读清稳稳拿箱',
          cls: 'is-thinking',
        };
      }
      return {
        label: isRival ? `先看清题 ${sec}s` : `读题充能中 ${sec}s`,
        sub: isRival ? '连题都没看完就想赢我？' : '先瞄清题干，满电再出手',
        cls: 'is-thinking',
      };
    }

    if (!hasAnswer) {
      switch (q?.questionType) {
        case 'fill_number':
          return {
            label: isRival ? '先填你的答案' : '先填上你的答案',
            sub: '算准了再填，别慌',
            cls: '',
          };
        case 'fill_text':
          return {
            label: isRival ? '先写下你的答案' : '先写上你的答案',
            sub: q.inputMode === 'en' ? '拼写完成后再锁定哦' : '默写完成后再锁定哦',
            cls: '',
          };
        case 'multi_blank':
          return {
            label: '先填完全部空格',
            sub: '每一空都填好才能提交',
            cls: '',
          };
        case 'order_tokens':
          return {
            label: '先排好词块顺序',
            sub: '点击备选词块放入答案槽',
            cls: '',
          };
        case 'grid_plot': {
          const reqCount = getRequiredPlotPointCount(q.grid);
          const mode = q.grid?.mode;
          const exactArea =
            reqCount !== null &&
            (mode === 'triangle_area' || mode === 'parallelogram_area' || mode === 'trapezoid_area');
          return {
            label: exactArea ? `请选满 ${reqCount} 个顶点` : '先在网格点出顶点',
            sub: '点击网格交叉点完成作图',
            cls: '',
          };
        }
        case 'multi_choice':
          return {
            label: '至少选一个答案',
            sub: '多选题，全部选对才得分',
            cls: '',
          };
        case 'true_false':
          return {
            label: '先判断对或错',
            sub: '点击「正确」或「错误」锁定',
            cls: '',
          };
        case 'listen_choice':
          return {
            label: '先听音频再作答',
            sub: '点「播放听力」并选择答案',
            cls: '',
          };
        default:
          return {
            label: isRival ? '先选一个答案' : '先选一个答案',
            sub: '点 A/B/C/D 或按 1~4 锁定',
            cls: '',
          };
      }
    }

    if (isQ5Gold) {
      return {
        label: isRival ? '拿下全胜！抢黄金箱' : '绝杀！冲黄金宝箱！',
        sub: isRival ? '就看你敢不敢稳稳拿券了' : '答对就掉含券金箱，冲！',
        cls: 'is-ready-gold',
      };
    }
    if (isQ5) {
      return {
        label: isRival ? '交卷！揭开补给箱' : '交卷！召唤补给箱',
        sub: isRival ? '最后一题，看你怎么收场' : '最后一击，空投箱马上来！',
        cls: 'is-ready-gold',
      };
    }
    if (isPureStudy) {
      return {
        label: '提交答案',
        sub: '纯学模式 · 答对提升掌握度',
        cls: 'hub-btn-primary',
      };
    }
    return {
      label: isRival ? '锁定答案' : '锁定！发射答案',
      sub: isRival ? '确认好了？那就试试看' : '手感对了，点下去收补给！',
      cls: 'hub-btn-primary',
    };
  }

  private getDynamicNextCopy(lockLeftMs: number): { label: string; sub: string; cls: string } {
    const isRival = this.coach.getPersona() === 'rival';
    const isPureStudy = this.isCurrentQuizPureStudy();
    const r = this.quizResult;
    const sess = this.quizSession;
    const roundSize = sess?.roundSize ?? 5;
    const prog = sess?.roundProgress ?? 0;
    const firstTry = sess?.roundFirstTryCorrect ?? 0;
    const streak = sess?.streak ?? 0;

    if (isPureStudy && lockLeftMs <= 0) {
      if (r?.verdict === 'correct') {
        return {
          label: '掌握 +1 · 下一题 →',
          sub: '纯学巩固 · 已按艾宾浩斯安排复习',
          cls: 'is-ready-green',
        };
      }
      if (r?.verdict === 'too_fast') {
        return {
          label: '看清再练 →',
          sub: '慢一点读题，记忆更牢固',
          cls: 'is-ready-teal',
        };
      }
      return {
        label: '记住啦，下一题 →',
        sub: '已加入错题回顾，稍后巩固',
        cls: 'is-ready-teal',
      };
    }

    if (lockLeftMs > 0) {
      const s = Math.ceil(lockLeftMs / 1000);
      if (r?.verdict === 'correct') {
        return {
          label: isRival ? `看它嘴硬 (${s}s)` : `记下这招 (${s}s)`,
          sub: isRival ? '顺便记一下思路，下题继续' : '瞄一眼思路，马上飙下题',
          cls: 'is-thinking',
        };
      }
      return {
        label: isRival ? `看清楚了再走 (${s}s)` : `看完小提示再走 (${s}s)`,
        sub: isRival ? '别光气着，记住怎么解才是本事' : '记个小窍门，下轮翻盘它',
        cls: 'is-thinking',
      };
    }

    if (this.getPendingResultChest()) {
      return {
        label: isRival ? '抢走战利品 · 点我开箱！' : '✨ 点我接住空投箱！',
        sub: '5 题战罢，掀开看爆啥好货！',
        cls: 'is-ready-gold',
      };
    }

    const dailyStatus = this.getDailyLimitStatus();
    if (!isPureStudy && dailyStatus.reached) {
      return {
        label: '今日额度已满 · 去纯学专项 →',
        sub: dailyStatus.isWeekend
          ? `周末 ${dailyStatus.limit} 题已完成，常规科目已锁定`
          : `工作日 ${dailyStatus.limit} 题已完成（周末 60 题），常规科目已锁定`,
        cls: 'is-ready-teal',
      };
    }

    if (r?.verdict === 'too_fast') {
      return {
        label: isRival ? '看清再点 →' : '读满再出发 →',
        sub: isRival ? '题都没看完就点，白送分？' : '手速超快！多读两秒赚满额',
        cls: 'is-ready-teal',
      };
    }

    if (r?.verdict === 'correct') {
      if (prog === roundSize - 1 && firstTry === roundSize - 1) {
        return {
          label: isRival ? '4:0 了！去抢黄金箱 →' : '冲金箱！打第 5 题 →',
          sub: '差 1 题全胜拿券，别手抖！',
          cls: 'is-ready-gold',
        };
      }
      if (prog === roundSize - 1) {
        return {
          label: isRival ? '最后一题 · 揭宝箱 →' : '冲宝箱！打第 5 题 →',
          sub: '赢下这题直接开补给箱！',
          cls: 'is-ready-gold',
        };
      }
      if (r.attemptNo >= 2) {
        return {
          label: isRival ? '算你扳回一局 →' : '漂亮！继续下一题 →',
          sub: isRival ? '行吧，看两遍总算拿下了' : '旧题拿捏，能量回血啦！',
          cls: 'is-ready-green',
        };
      }
      return {
        label: streak >= 3
          ? isRival ? `${streak}连对了，下一题 →` : `${streak}连对！冲下题 →`
          : isRival ? '运气不错，下一题 →' : '连击！下一题 →',
        sub: isRival ? '宿敌：“凭什么又让你赢了？”' : '稳！信用点和合金都进兜啦',
        cls: 'is-ready-green',
      };
    }

    if (prog === roundSize - 1) {
      return {
        label: isRival ? '不服 · 最后一题 →' : '冲宝箱！打第 5 题 →',
        sub: '最后一题，别让它太得意！',
        cls: 'is-ready-teal',
      };
    }
    return {
      label: isRival ? '不服 · 下一题 →' : '学会啦，下一题 →',
      sub: isRival ? '就这还敢笑？下题赢回来！' : '已放进翻盘包，回头赢回来',
      cls: 'is-ready-teal',
    };
  }

  private readonly handleQuizKeyDown = (event: KeyboardEvent): void => {
    if (this.disposed || !this.visible || this.activeView !== 'quiz') return;
    if (this.chestCeremony.isVisible()) return;
    if (event.isComposing || event.repeat || event.ctrlKey || event.metaKey || event.altKey) return;

    const target = event.target;
    const isTyping =
      target instanceof HTMLInputElement ||
      target instanceof HTMLTextAreaElement ||
      target instanceof HTMLSelectElement;

    if (event.key === 'Escape') {
      if (isTyping && target instanceof HTMLElement) {
        target.blur();
        return;
      }
      this.openView('lobby');
      return;
    }

    if (this.quizQuestion && !this.quizResult && !isTyping) {
      const qt = this.quizQuestion.questionType;
      if (qt === 'choice' || qt === 'listen_choice') {
        const idxMap: Readonly<Record<string, number>> = {
          '1': 0, '2': 1, '3': 2, '4': 3,
          a: 0, b: 1, c: 2, d: 3,
          A: 0, B: 1, C: 2, D: 3,
        };
        if (event.key in idxMap) {
          const pickIdx = idxMap[event.key];
          if (pickIdx < this.quizQuestion.options.length) {
            event.preventDefault();
            this.selectQuizOptionInPlace(pickIdx);
          }
          return;
        }
      } else if (qt === 'true_false') {
        if (event.key === '1' || event.key === 't' || event.key === 'T') {
          event.preventDefault();
          this.selectQuizOptionInPlace(0);
          return;
        }
        if (event.key === '2' || event.key === 'f' || event.key === 'F') {
          event.preventDefault();
          this.selectQuizOptionInPlace(1);
          return;
        }
      }
    }

    if (event.key === 'Enter' || (event.key === ' ' && !isTyping)) {
      if (target instanceof HTMLButtonElement) return;
      if (isTyping && this.quizQuestion?.questionType === 'multi_blank') return;
      const inCooldown = !this.isCurrentQuizPureStudy() && (this.quizSession?.cooldownUntilMs ?? 0) > Date.now();
      if (this.quizResult) {
        const pendingChest = this.getPendingResultChest();
        if (pendingChest) {
          event.preventDefault();
          this.chestCeremony.showDrop(pendingChest, false);
        } else if (!this.isCurrentQuizPureStudy() && this.getDailyLimitStatus().reached) {
          if (this.quizLockUntilMs <= Date.now() && !this.quizBusy) {
            event.preventDefault();
            this.enterDailyLimitGuideView();
          }
        } else if (!inCooldown && this.quizLockUntilMs <= Date.now() && !this.quizBusy) {
          event.preventDefault();
          void this.fetchNextQuestion(true);
        }
        return;
      }
      if (this.quizQuestion && !this.quizBusy && !inCooldown) {
        const minMs = Math.max(1000, this.quizQuestion.minThinkMs || 2500);
        const left = minMs - Math.max(0, Date.now() - this.quizQuestion.issuedAtMs);
        if (left <= 0) {
          event.preventDefault();
          void this.submitQuiz();
        }
      }
    }
  };

  private selectQuizOptionInPlace(idx: number): void {
    if (this.quizResult || this.quizBusy || !this.quizQuestion) return;
    this.coach.unlock();
    this.coach.playSelect();
    this.quizChosenIdx = idx;
    this.quizOptionBtns.forEach((b, i) => {
      b.classList.toggle('selected', i === idx);
    });
    this.syncQuizSubmitButtonState();
  }

  private syncQuizSubmitButtonState(): void {
    if (!this.quizSubmitBtn || !this.quizQuestion || this.quizResult) return;
    const minMs = Math.max(1000, this.quizQuestion.minThinkMs || 2500);
    const left = Math.max(0, minMs - Math.max(0, Date.now() - this.quizQuestion.issuedAtMs));
    const hasAnswer = this.hasValidQuizAnswer();
    const copy = this.getDynamicSubmitCopy(left, hasAnswer);
    this.quizSubmitBtn.disabled = this.quizBusy || left > 0 || !hasAnswer;
    this.quizSubmitBtn.textContent = this.quizBusy ? '雷达批改中...' : copy.label;
    this.quizSubmitBtn.className = `hub-btn hub-chamfer-sm quiz-cta ${copy.cls}`;
    if (this.quizSubmitSubEl) {
      this.quizSubmitSubEl.textContent = this.quizBusy ? '能量计算中，马上有结果' : copy.sub;
    }
  }

  private async openQuizDrawer(): Promise<void> {
    this.coach.unlock();
    this.quizError = '';
    if (!this.user || !this.api.isServerOnline()) {
      this.renderQuizDrawer();
      return;
    }
    this.quizBusy = true;
    this.renderQuizDrawer();
    try {
      this.quizSession = await this.api.getQuizState();
      this.renderHeroCard();
      if ((this.quizSession.cooldownUntilMs ?? 0) <= Date.now()) {
        this.quizCooldownCard = null;
        this.persistQuizCooldownCard(null);
      }
      const curIsPure = !this.isSubjectRewardEnabled(this.quizSubject);
      const dailyCapped = !curIsPure && this.getDailyLimitStatus().reached;
      if (dailyCapped) {
        if (!this.quizResult) {
          this.quizQuestion = null;
          this.resetQuizAnswerState();
        }
      } else if (!this.quizQuestion && (curIsPure || !(this.quizSession.cooldownUntilMs > Date.now()))) {
        await this.fetchNextQuestion(false);
      }
      if (!this.quizLastBubble) {
        this.triggerCoach('welcome', 'idle');
      }
    } catch (err) {
      this.quizError = err instanceof Error ? err.message : '做题服务暂时不可用，请稍后再试';
    } finally {
      this.quizBusy = false;
      this.renderQuizDrawer();
    }
  }

  private async fetchNextQuestion(rerender = true): Promise<void> {
    if (this.quizLockUntilMs > Date.now()) {
      this.showToast('先瞄完小提示再切换下一题哦~', 'warn');
      return;
    }
    if (this.isSubjectRewardEnabled(this.quizSubject) && this.getDailyLimitStatus().reached) {
      this.clearQuizTimers();
      this.quizQuestion = null;
      this.quizResult = null;
      this.quizError = '';
      this.resetQuizAnswerState();
      if (rerender && this.activeView === 'quiz') this.renderQuizDrawer();
      return;
    }
    this.clearQuizTimers();
    this.quizBusy = true;
    this.quizError = '';
    this.quizResult = null;
    this.resetQuizAnswerState();
    this.quizHintOpen = false;
    this.quizLastBurst = null;
    if (this.quizRoundSnapshot) {
      this.quizPrevRoundTier = this.quizRoundSnapshot.tier;
      this.quizRivalTilt = 0;
      this.persistQuizRivalTilt();
    }
    this.quizRoundSnapshot = null;
    this.quizCooldownCard = null;
    this.persistQuizCooldownCard(null);
    this.quizLockUntilMs = 0;
    const reqSeq = ++this.quizRequestSeq;
    if (rerender) this.renderQuizDrawer();

    try {
      const q = await this.api.nextQuizQuestion(this.quizSubject, this.quizSubject === 'math_practice' ? this.mathTopic : undefined);
      if (reqSeq !== this.quizRequestSeq) return;
      this.quizQuestion = q;
      this.quizSession = q.session;
      this.quizFillTexts = (q.blanks ?? []).map(() => '');
      this.quizUnlockedPlayedForInstance = '';
      this.quizScrolledResultForInstance = '';
      // Q4 -> Q5 赛点提示（4:0 黄金赛点 / 2:2 抢五生死战）
      const sess = q.session;
      const isQ5 = !q.isRetry && sess.roundProgress === sess.roundSize - 1;
      if (isQ5 && (sess.roundFirstTryCorrect === sess.roundSize - 1 || sess.roundFirstTryCorrect === 2)) {
        if (this.quizMatchPointPlayedForKey !== q.instanceId) {
          this.quizMatchPointPlayedForKey = q.instanceId;
          if (sess.roundFirstTryCorrect === sess.roundSize - 1) {
            this.triggerCoach('streak4', 'cheer');
          }
        }
      }
      this.startQuizTicker();
    } catch (err) {
      if (reqSeq !== this.quizRequestSeq) return;
      if (err instanceof ApiError && err.code === 'QUIZ_DAILY_LIMIT_REACHED') {
        this.applyDailyLimitError(err);
        this.triggerCoach('daily_cap', 'rest');
      } else if (err instanceof ApiError && err.status === 429) {
        const retryMs = err.retryAfterMs ?? 10000;
        this.quizQuestion = null;
        if (this.quizSession) {
          this.quizSession = {
            ...this.quizSession,
            cooldownUntilMs: Date.now() + retryMs,
          };
        }
        this.triggerCoach('cooldown', 'rest');
        this.quizError = '';
        this.startQuizTicker();
      } else {
        this.quizQuestion = null;
        this.quizError = err instanceof Error ? err.message : '暂时拉取不到题目，请稍后再试';
      }
    } finally {
      if (reqSeq === this.quizRequestSeq) {
        this.quizBusy = false;
        if (rerender && this.activeView === 'quiz') this.renderQuizDrawer();
      }
    }
  }

  private async submitQuiz(): Promise<void> {
    if (!this.quizQuestion || this.quizResult || this.quizBusy) return;
    this.coach.unlock();
    const q = this.quizQuestion;
    const minMs = Math.max(1000, q.minThinkMs || 2500);
    const leftMs = minMs - Math.max(0, Date.now() - q.issuedAtMs);
    if (leftMs > 0) {
      this.coach.playTooFast();
      this.showToast(
        this.coach.getPersona() === 'rival'
          ? `急什么？连题都没看完就点！再等 ${(leftMs / 1000).toFixed(1)}s～`
          : `再读 ${(leftMs / 1000).toFixed(1)}s 题干，满电提交稳拿 100% 奖！`,
        'warn',
      );
      return;
    }

    if (!this.hasValidQuizAnswer()) {
      const tipByType: Readonly<Record<string, string>> = {
        choice: '先选一个你认为最对的答案再出手哦~',
        true_false: '先选择「正确」或「错误」再出手哦~',
        listen_choice: '先听完音频并选择一个选项哦~',
        multi_choice: '至少勾选一个选项再出手哦~',
        fill_number: '先写下计算结果再出手哦~',
        fill_text: '先写下你的答案再出手哦~',
        multi_blank: '先把每一空都填好再出手哦~',
        order_tokens: '先点击词块排好顺序再出手哦~',
        grid_plot: '先在坐标网格点齐要求的顶点哦~',
      };
      this.showToast(tipByType[q.questionType] ?? '先完成作答再出手哦~', 'warn');
      return;
    }

    this.listenAudio.stop();

    const prevProg = this.quizSession?.roundProgress ?? 0;
    const prevSlots = [...(this.quizSession?.roundSlots ?? [])];
    const prevCredits = this.wallet.credits;
    const prevAlloy = this.wallet.alloy;
    const prevFocus = Boolean(this.quizSession?.focusMode);
    const prevDaily = this.quizSession?.dailyAnsweredCount ?? 0;

    this.quizBusy = true;
    this.quizError = '';
    this.syncQuizSubmitButtonState();
    try {
      const qt = q.questionType;
      const reqPayload: Parameters<ApiClient['submitQuizAnswer']>[0] = {
        instanceId: q.instanceId,
        chosenIndex:
          qt === 'choice' || qt === 'true_false' || qt === 'listen_choice'
            ? this.quizChosenIdx ?? undefined
            : undefined,
        chosenIndices:
          qt === 'multi_choice'
            ? [...this.quizChosenIndices].sort((a, b) => a - b)
            : undefined,
        answerText:
          qt === 'fill_number'
            ? normalizeFullwidthMath(this.quizFillText.trim())
            : qt === 'fill_text'
            ? this.quizFillText.trim()
            : undefined,
        answerTexts:
          qt === 'multi_blank'
            ? (q.blanks ?? []).map((b, i) => {
                const raw = (this.quizFillTexts[i] ?? '').trim();
                return b.kind === 'number' ? normalizeFullwidthMath(raw) : raw;
              })
            : undefined,
        orderedTokens:
          qt === 'order_tokens'
            ? this.quizOrderPoolIndices
                .map((idx) => (q.tokens ?? [])[idx])
                .filter((tok): tok is string => tok !== undefined)
            : undefined,
        plotPoints:
          qt === 'grid_plot'
            ? this.quizPlotPoints.map(([x, y]) => [x, y] as [number, number])
            : undefined,
      };
      const userId = this.user?.id;
      const res = await this.api.submitQuizAnswer(reqPayload);
      if (this.user?.id !== userId) return;
      if (userId !== undefined && q.rewardEnabled === false) {
        recordPractice(userId, q, res.verdict === 'correct');
      }
      this.quizResult = res;
      this.quizSession = res.session;
      const isPureStudyRes = res.rewardEnabled === false || q.rewardEnabled === false;
      this.mergeWallet(res.wallet);
      this.syncTopRail();
      this.syncNavDots();
      this.renderHeroCard();
      if (!isPureStudyRes) {
        if (this.wallet.credits > prevCredits) this.bumpCurrencyPill(this.creditsPillEl);
        if (this.wallet.alloy > prevAlloy) this.bumpCurrencyPill(this.alloyPillEl);
      }

      if (q.subject === 'english_vocab' || this.quizSubject === 'english_vocab') {
        void this.refreshVocabOverview(true);
      }

      if (isPureStudyRes) {
        if (res.verdict === 'correct') {
          this.coach.playCorrect(1);
          this.quizLastMood = 'happy';
          this.quizLastBubble =
            res.noticeMessage || '掌握度已提升！系统将按艾宾浩斯曲线为你安排复习。';
        } else if (res.verdict === 'too_fast') {
          this.coach.playTooFast();
          this.quizLastMood = 'encourage';
          this.quizLastBubble = res.noticeMessage || '慢一点看清题目，稳步积累记忆更牢固哦~';
        } else {
          this.coach.playWrongSoft();
          this.quizLastMood = 'encourage';
          this.quizLastBubble = res.noticeMessage || '已加入错题回顾，稍后按记忆曲线巩固它~';
        }
        this.quizLastBurst = null;
        this.quizRoundSnapshot = null;
        this.quizLockUntilMs = 0;
        this.startQuizTicker();
        return;
      }

      // Q5 结算是锁定真实上一轮比分快照，防止服务重置 roundProgress=0 造成视觉闪回
      if (res.chestReward) {
        const roundSize = res.session.roundSize ?? 5;
        const q5Slot: 'correct' | 'wrong' | 'too_fast' =
          res.verdict === 'correct' ? 'correct' : res.verdict === 'too_fast' ? 'too_fast' : 'wrong';
        const filled: ('pending' | 'correct' | 'wrong' | 'too_fast')[] = [];
        const targetOk = Math.max(0, Math.min(roundSize, res.chestReward.firstTryCorrect));
        for (let i = 0; i < roundSize; i++) {
          if (i < prevProg && prevSlots[i] && prevSlots[i] !== 'pending') {
            filled.push(prevSlots[i]);
          } else if (i === prevProg || i === roundSize - 1) {
            filled.push(q5Slot);
          } else {
            filled.push(i < targetOk ? 'correct' : 'wrong');
          }
        }
        const you = targetOk;
        const rival = Math.max(0, roundSize - you);
        this.quizRoundSnapshot = {
          roundSize,
          roundSlots: filled,
          you,
          rival,
          tier: res.chestReward.tier,
        };
      }

      if (res.cooldownCard) {
        this.quizCooldownCard = res.cooldownCard;
        this.persistQuizCooldownCard(res.cooldownCard);
      }

      const isRival = this.coach.getPersona() === 'rival';
      const exitedFocus = prevFocus && !res.session.focusMode;
      const enteredFocus = !prevFocus && res.session.focusMode;

      // 仅触发单条最高优先级语音（避免同帧两次 triggerCoach 互相掐断语音）
      const hitDailyCap = prevDaily < res.session.dailyFullLimit && res.session.dailyAnsweredCount >= res.session.dailyFullLimit;
      const overrideEvent: { event: CoachLineEvent; mood: CoachMood } | null = exitedFocus
        ? { event: 'focus_recover', mood: 'cheer' }
        : enteredFocus
        ? { event: 'focus_enter', mood: 'rest' }
        : res.cooldownCard
        ? { event: 'cooldown', mood: 'rest' }
        : hitDailyCap
        ? { event: 'daily_cap', mood: 'rest' }
        : null;

      if (res.verdict === 'correct') {
        const isRetryOk = res.attemptNo >= 2;
        if (exitedFocus) {
          this.coach.playFocusRecover();
        } else if (isRetryOk) {
          this.coach.playRetrySuccess();
        } else {
          this.coach.playCorrect(res.session.streak ?? 1);
        }
        if (isRetryOk) {
          this.quizRivalTilt = Math.min(85, this.quizRivalTilt + 35);
          const fuelTag = res.reward.battleFuel && res.reward.battleFuel > 0 ? ` · +${res.reward.battleFuel} 出击燃料` : '';
          this.quizLastBurst = {
            text: isRival
              ? `复仇成功 · +${res.reward.credits} 信用点 · +${res.reward.alloy} 合金${fuelTag}`
              : `订正成功 · +${res.reward.credits} 信用点 · +${res.reward.alloy} 合金${fuelTag}`,
            tone: 'cyan',
          };
          if (isRival) this.spawnPosterStamp('扳回一局！');
          if (overrideEvent) {
            this.triggerCoach(overrideEvent.event, overrideEvent.mood, 'correct', true);
          } else {
            this.triggerCoach('retry_correct', 'cheer', 'correct', true);
          }
        } else {
          const st = res.session.streak ?? 1;
          const tiltGain = st >= 5 ? 30 : st >= 3 ? 25 : 22;
          this.quizRivalTilt =
            res.chestReward?.tier === 'gold'
              ? 100
              : Math.min(85, this.quizRivalTilt + tiltGain);
          const prefix = st >= 2 ? `${st} 连对！` : isRival ? '拿下！' : '漂亮！';
          const fuelTag = res.reward.battleFuel && res.reward.battleFuel > 0 ? ` · +${res.reward.battleFuel} 出击燃料` : '';
          this.quizLastBurst = {
            text: `${prefix} +${res.reward.credits} 信用点 · +${res.reward.alloy} 合金${fuelTag}`,
            tone: st >= 3 ? 'gold' : 'green',
          };
          if (res.chestReward?.tier === 'gold') {
            this.spawnPosterStamp(isRival ? '5:0 彻底破防 KO！' : '5/5 满分通关！');
          }
          if (overrideEvent) {
            this.triggerCoach(overrideEvent.event, overrideEvent.mood, 'correct', false);
          } else if (res.chestReward?.tier === 'gold') {
            this.triggerCoach('streak5', 'chest', 'correct', false);
          } else if (st >= 5) {
            this.triggerCoach('streak5', 'cheer', 'correct', false);
          } else if (st === 4) {
            this.triggerCoach('streak4', 'cheer', 'correct', false);
          } else if (st === 3) {
            this.triggerCoach('streak3', 'happy', 'correct', false);
          } else if (st === 2) {
            this.triggerCoach('streak2', 'happy', 'correct', false);
          } else {
            this.triggerCoach('correct', 'happy', 'correct', false);
          }
        }
      } else if (res.verdict === 'too_fast') {
        this.coach.playTooFast();
        this.quizRivalTilt = Math.max(0, this.quizRivalTilt - 10);
        this.quizLastBurst = {
          text: isRival ? '急什么？题没看完就乱点' : '手速太快啦，再多读两秒题干',
          tone: 'amber',
        };
        if (overrideEvent) {
          this.triggerCoach(overrideEvent.event, overrideEvent.mood, 'too_fast', false);
        } else {
          this.triggerCoach('too_fast', 'encourage', 'too_fast', false);
        }
      } else {
        this.coach.playWrongSoft();
        this.quizRivalTilt = Math.max(0, this.quizRivalTilt - 25);
        this.quizLastBurst = {
          text: isRival ? '就这？宿敌笑眯眯拿走 1 分' : '差一点点，已收入翻盘悬赏',
          tone: 'amber',
        };
        if (overrideEvent) {
          this.triggerCoach(overrideEvent.event, overrideEvent.mood, 'wrong', false);
        } else {
          this.triggerCoach('wrong', 'encourage', 'wrong', false);
        }
      }
      this.persistQuizRivalTilt();

      this.quizLockUntilMs = res.explanationLockMs > 0 ? Date.now() + res.explanationLockMs : 0;
      this.startQuizTicker();

      // 第 5 题达成宝箱：短暂停顿让玩家看清 Q5 战果后，自动空投宝箱！
      if (res.chestReward) {
        const droppedChest = res.chestReward;
        const dropDelay = window.setTimeout(() => {
          this.toastTimers.delete(dropDelay);
          if (!this.disposed && this.visible && this.activeView === 'quiz') {
            this.chestCeremony.showDrop(droppedChest, false);
          }
        }, 420);
        this.toastTimers.add(dropDelay);
      }
    } catch (err) {
      if (err instanceof ApiError && err.code === 'QUIZ_DAILY_LIMIT_REACHED') {
        this.applyDailyLimitError(err);
        this.showToast(err.message, 'warn');
      } else {
        this.quizError = err instanceof Error ? err.message : '提交失败，请重试';
      }
    } finally {
      this.quizBusy = false;
      if (this.activeView === 'quiz') this.renderQuizDrawer();
    }
  }

  private handleOpenChest(chestId?: number): void {
    this.coach.unlock();
    const unopened = this.quizSession?.unopenedChests ?? [];
    const target =
      chestId !== undefined
        ? unopened.find((c) => c.id === chestId) ?? unopened[0]
        : unopened[0];
    if (!target) {
      this.showToast('当前没有待开启的宝箱啦，快去做题抢箱吧！', 'warn');
      return;
    }
    this.chestCeremony.showDrop(target, true);
  }

  private startQuizTicker(): void {
    this.clearQuizTimers();
    const update = (): void => {
      if (this.disposed || this.activeView !== 'quiz') {
        this.clearQuizTimers();
        return;
      }
      const now = Date.now();
      const isRival = this.coach.getPersona() === 'rival';

      // L3 温和思考环 + 提交按钮实时充能同步
      if (this.quizQuestion && !this.quizResult && this.quizThinkRingFg && this.quizThinkLabel) {
        const minMs = Math.max(1000, this.quizQuestion.minThinkMs || 2500);
        const elapsed = Math.max(0, now - this.quizQuestion.issuedAtMs);
        const ratio = Math.min(1, elapsed / minMs);
        const circ = 2 * Math.PI * 11;
        this.quizThinkRingFg.style.strokeDasharray = `${circ}`;
        this.quizThinkRingFg.style.strokeDashoffset = `${circ * (1 - ratio)}`;
        if (ratio >= 1) {
          this.quizThinkLabel.textContent = isRival ? '可以作答' : '可以作答啦';
          this.quizThinkRingFg.style.stroke = this.hubTheme === 'jade' ? '#0f7a52' : '#34d399';
          if (this.quizUnlockedPlayedForInstance !== this.quizQuestion.instanceId) {
            this.quizUnlockedPlayedForInstance = this.quizQuestion.instanceId;
          }
        } else {
          const left = ((minMs - elapsed) / 1000).toFixed(1);
          this.quizThinkLabel.textContent = isRival ? `看题 ${left}s` : `先读题 ${left}s`;
          this.quizThinkRingFg.style.stroke = this.hubTheme === 'jade' ? '#b57a08' : '#fbbf24';
        }
        if (this.quizHintBtn && this.quizQuestion.hint) {
          this.quizHintBtn.disabled = elapsed < 1500 && !this.quizHintOpen;
        }
        this.syncQuizSubmitButtonState();
      }

      // 判卷后立刻更新右上状态环语义（绝不再绿环写“瞄准中”！）
      if (this.quizResult && this.quizThinkRingFg && this.quizThinkLabel) {
        const circ = 2 * Math.PI * 11;
        this.quizThinkRingFg.style.strokeDasharray = `${circ}`;
        this.quizThinkRingFg.style.strokeDashoffset = '0';
        const isJade = this.hubTheme === 'jade';
        if (this.quizResult.verdict === 'correct') {
          this.quizThinkRingFg.style.stroke = isJade ? '#0f7a52' : '#34d399';
          this.quizThinkLabel.textContent = '命中！';
        } else if (this.quizResult.verdict === 'too_fast') {
          this.quizThinkRingFg.style.stroke = isJade ? '#b57a08' : '#fbbf24';
          this.quizThinkLabel.textContent = '重读';
        } else {
          this.quizThinkRingFg.style.stroke = isJade ? '#c2591a' : '#fb923c';
          this.quizThinkLabel.textContent = isRival ? '失误' : '差一点';
        }
      }

      // L2 阅读解析倒计时锁（锁定期间禁切科；奖励轨冷静期或每日满额锁定期间仍允许切换至纯学无奖励学科）
      const isPure = this.isCurrentQuizPureStudy();
      const dailyStatus = this.getDailyLimitStatus();
      const lockLeft = Math.max(0, this.quizLockUntilMs - now);
      const cdUntil = this.quizSession?.cooldownUntilMs ?? 0;
      const tabCdLeft = Math.max(0, cdUntil - now);
      const cdLeft = isPure ? 0 : tabCdLeft;
      for (const tabBtn of this.quizSubjectBtns) {
        const tabRewarded = this.isSubjectRewardEnabled(tabBtn.dataset.subjectId ?? 'all');
        const cappedLock = tabRewarded && dailyStatus.reached;
        const tabLocked = lockLeft > 0 || (tabRewarded && tabCdLeft > 0) || cappedLock;
        tabBtn.disabled = tabLocked;
        tabBtn.classList.toggle('is-locked', cappedLock);
        tabBtn.title = cappedLock
          ? `今日常规答题已满 ${dailyStatus.limit} 题（周一至周五 30 题 / 周末 60 题），请切换到纯学专项`
          : tabLocked
          ? '读完解析/暂停结束后可切换该学科'
          : '';
      }

      if (this.quizNextBtn && (this.quizResult || cdLeft > 0 || !this.quizQuestion)) {
        const resultCappedBypassCd = !isPure && dailyStatus.reached && !!this.quizResult;
        if (!isPure && dailyStatus.reached && !this.quizResult) {
          const hasUnopened = (this.quizSession?.unopenedChests?.length ?? 0) > 0;
          const hasPure = this.getEnabledPureStudySubjects().length > 0;
          this.quizNextBtn.disabled = this.quizBusy || (!hasUnopened && !hasPure);
        } else if (cdLeft > 0 && !resultCappedBypassCd) {
          this.quizNextBtn.disabled = true;
          this.quizNextBtn.textContent = isRival
            ? `稍等呼吸一下 (${Math.ceil(cdLeft / 1000)}s)`
            : `充能小歇 (${Math.ceil(cdLeft / 1000)}s)`;
          this.quizNextBtn.className = 'hub-btn hub-chamfer-sm quiz-cta is-thinking';
        } else if (lockLeft > 0) {
          const copy = this.getDynamicNextCopy(lockLeft);
          this.quizNextBtn.disabled = true;
          this.quizNextBtn.textContent = copy.label;
          this.quizNextBtn.className = `hub-btn hub-chamfer-sm quiz-cta ${copy.cls}`;
          if (this.quizSubmitSubEl) this.quizSubmitSubEl.textContent = copy.sub;
        } else {
          this.quizLockUntilMs = 0;
          const copy = this.getDynamicNextCopy(0);
          this.quizNextBtn.disabled = this.quizBusy;
          this.quizNextBtn.textContent = copy.label;
          this.quizNextBtn.className = `hub-btn hub-chamfer-sm quiz-cta ${copy.cls}`;
          if (this.quizSubmitSubEl) this.quizSubmitSubEl.textContent = copy.sub;
        }
      }

      // L4 冷静期阅读条
      if (this.quizCooldownFill && this.quizCooldownLabel && cdUntil > 0) {
        const lockMs = this.quizCooldownCard?.lockMs ?? 10000;
        const pct = Math.max(0, Math.min(100, (1 - cdLeft / lockMs) * 100));
        this.quizCooldownFill.style.width = `${pct.toFixed(1)}%`;
        this.quizCooldownLabel.textContent =
          cdLeft > 0
            ? isRival
              ? `官方中场暂停 ${Math.ceil(cdLeft / 1000)}s，瞄一眼口诀找回准星！`
              : `休息充能中 ${Math.ceil(cdLeft / 1000)}s，看看小口诀吧~`
            : '充好电啦，点下面换道顺手球打回来！';
      }
    };
    update();
    this.quizThinkTimer = window.setInterval(update, 160);
  }

  private renderQuizDrawer(): void {
    const isRival = this.coach.getPersona() === 'rival';
    const rivalDef = this.getRivalMechaDef();
    const effGrade = this.gradeInfo?.effectiveGrade ?? this.user?.registeredGrade ?? 'g5';
    const effTerm = this.getEffectiveTerm();
    const gradeTermLabel = this.getGradeTermLabel(effGrade, effTerm);
    const practiceTitle = practiceSubjects.find(([id]) => id === this.quizSubject)?.[1];
    const { body, footer, headerRight } = this.makePanelShell(
      'quiz',
      practiceTitle ? practiceTitle + '专项训练' : isRival ? `5 题对决 · VS ${rivalDef.displayName}` : '做题领奖 · 集 5 格开箱',
      practiceTitle ? '专项练习不消耗每日额度' : `${gradeTermLabel}专属题库 · 按单元层层递进`,
      'wide',
    );

    const switchBtn = el(
      'button',
      'quiz-header-pill hub-chamfer-sm',
      `${gradeTermLabel} ▾`,
    ) as HTMLButtonElement;
    switchBtn.type = 'button';
    switchBtn.title = '切换年级、上/下学期与已学单元进度';
    switchBtn.addEventListener('click', () => this.openView('settings'));

    // 顶栏右侧：宿敌/暖心切换 + 独立语音开关（置于关闭按钮左侧）
    const personaBtn = el(
      'button',
      `quiz-header-pill hub-chamfer-sm ${isRival ? 'is-rival' : 'is-warm'}`,
      isRival ? '宿敌互怼' : '暖心搭档',
    ) as HTMLButtonElement;
    personaBtn.type = 'button';
    personaBtn.title = '点击切换嘴硬宿敌 / 暖心搭档语气';
    personaBtn.addEventListener('click', () => {
      const next: CoachPersona = this.coach.getPersona() === 'rival' ? 'warm' : 'rival';
      this.coach.setPersona(next);
      this.triggerCoach('welcome', next === 'rival' ? 'encourage' : 'idle');
      this.renderHeroCard();
      this.renderQuizDrawer();
    });

    const voiceOn = this.coach.isVoiceEnabled();
    const voiceBtn = el(
      'button',
      `quiz-header-pill hub-chamfer-sm ${isRival && voiceOn ? 'is-on' : 'is-off'}`,
    ) as HTMLButtonElement;
    voiceBtn.type = 'button';
    if (!isRival) {
      voiceBtn.disabled = true;
      voiceBtn.append(createIconEl('sound_off'), el('span', '', '仅字幕'));
      voiceBtn.title = '暖心模式暂无配音（仅显示字幕，切回宿敌可开语音）';
    } else {
      voiceBtn.append(
        createIconEl(voiceOn ? 'sound_on' : 'sound_off'),
        el('span', '', voiceOn ? '语音 开' : '语音 关'),
      );
      voiceBtn.title = '切换宿敌吐槽语音';
      voiceBtn.addEventListener('click', () => {
        this.coach.unlock();
        const next = !this.coach.isVoiceEnabled();
        this.coach.setVoiceEnabled(next);
        this.showToast(next ? '已开启宿敌吐槽语音' : '已关闭语音（保留字幕与大厅音乐）');
        this.renderQuizDrawer();
      });
    }
    headerRight.prepend(switchBtn, personaBtn, voiceBtn);

    if (!this.user || !this.api.isServerOnline()) {
      body.appendChild(
        el('div', 'hub-empty-state', '登录并连接 Go 服务端后即可开启 5 球单挑与天降空投宝箱！'),
      );
      return;
    }

    // 顶部合行：科目筛选（动态读取 catalog.subjects） + 每日 30 题 6 节点远征条 / 纯学进度指示
    this.quizSubjectBtns = [];
    const topCombo = el('div', 'quiz-top-combo-row');
    const tabs = el('div', 'hub-tabs quiz-subject-tabs');
    const enabledSubjects = (
      this.catalog?.quizMeta.subjects ?? [
        { id: 'math', label: '数学', colorHex: '#38BDF8', enabled: true },
        { id: 'chinese', label: '语文', colorHex: '#F59E0B', enabled: true },
        { id: 'english', label: '英语', colorHex: '#A855F7', enabled: true },
      ]
    ).filter((s) => s.enabled);
    const subjects = [
      { id: 'all', label: '全部' },
      ...enabledSubjects.map((s) => ({ id: s.id, label: s.label })),
    ];
    const isPureStudy = this.isCurrentQuizPureStudy();
    const sess = this.quizSession;
    const { count: dailyCount, limit: dailyFull, reached: dailyLimitReached, isWeekend } = this.getDailyLimitStatus();
    const dailyMult = sess?.dailyRewardMultiplier ?? (dailyLimitReached ? 0 : 1);
    const streak = sess?.streak ?? 0;

    for (const s of subjects) {
      const isRewardedTab = this.isSubjectRewardEnabled(s.id);
      const isLockedTab = isRewardedTab && dailyLimitReached;
      const btn = el(
        'button',
        `hub-tab ${this.quizSubject === s.id ? 'active' : ''}${isLockedTab ? ' is-locked' : ''}`,
        isLockedTab ? `🔒 ${s.label}` : s.label,
      ) as HTMLButtonElement;
      btn.type = 'button';
      btn.dataset.subjectId = s.id;
      if (isLockedTab) {
        btn.disabled = true;
        btn.title = `今日常规答题已满 ${dailyFull} 题（周一至周五 30 题 / 周末 60 题），请切换到纯学专项`;
      }
      btn.addEventListener('click', () => {
        if (!isRewardedTab) {
          this.switchToPureStudySubject(s.id);
          return;
        }
        if (this.getDailyLimitStatus().reached) return;
        this.quizSubject = s.id;
        this.vocabBookOpen = false;
        void this.fetchNextQuestion(true);
      });
      this.quizSubjectBtns.push(btn);
      tabs.appendChild(btn);
    }

    const statusStrip = el('div', 'quiz-status-strip');
    if (isPureStudy) {
      statusStrip.appendChild(
        el('span', 'quiz-tag pure-study-badge', '纯学模式 · 不限题数 / 不计分'),
      );
    } else {
      const eyeWrap = el('div', 'quiz-eyecare-bar-wrap');
      const eyeLabel = el('div', 'quiz-eyecare-label');
      const limitLabel = dailyLimitReached
        ? `今日已满额（${isWeekend ? '周末' : '工作日'}锁定）`
        : dailyMult < 1
        ? isWeekend
          ? '单科半额（周末换科全额）'
          : '单科半额（换科全额）'
        : isWeekend
        ? '周末充能（60题上限）'
        : '今日高效充能（30题上限）';
      eyeLabel.append(
        el('span', '', limitLabel),
        el('span', 'hub-num', `${dailyCount} / ${dailyFull} 题`),
      );
      const eyeTrack = el('div', 'quiz-progress-track');
      const eyeFill = el('div', 'quiz-progress-fill');
      eyeFill.style.width = `${Math.min(100, (dailyCount / Math.max(1, dailyFull)) * 100).toFixed(1)}%`;
      eyeTrack.appendChild(eyeFill);
      const nodes = el('div', 'quiz-expedition-nodes');
      const milestones =
        dailyFull >= 60
          ? [10, 20, 30, 40, 50, dailyFull]
          : [1, 2, 3, 4, 5, 6].map((i) => Math.round((dailyFull * i) / 6));
      for (const milestone of milestones) {
        const isCapNode = milestone === dailyFull;
        const nd = el(
          'span',
          `quiz-exp-node ${dailyCount >= milestone ? 'reached' : ''} ${isCapNode ? 'is-cap' : ''}`,
          isCapNode ? `${dailyFull} 满额` : String(milestone),
        );
        nodes.appendChild(nd);
      }
      eyeWrap.append(eyeLabel, eyeTrack, nodes);
      const streakCls = streak >= 5 ? 'quiz-tag hub-num streak-fire' : streak >= 3 ? 'quiz-tag hub-num streak-hot' : 'quiz-tag hub-num';
      const streakText =
        streak >= 5
          ? `⚡ ${streak}连爆 ×1.25`
          : streak >= 3
          ? `🔥 ${streak}连对 ×1.15`
          : streak === 2
          ? '2连对 · 差1×1.15'
          : `连对 ${streak}`;
      statusStrip.append(eyeWrap, el('span', streakCls, streakText));
    }
    topCombo.append(tabs, statusStrip);
    body.appendChild(topCombo);
    if (this.quizSubject === 'math_practice') {
      const topics = this.catalog?.quizMeta.banks?.find((b) => b.subject === 'math_practice')?.units ?? [];
      const select = el('select', 'hub-select') as HTMLSelectElement;
      select.setAttribute('aria-label', '数学专项知识点');
      for (const topic of topics) select.add(new Option(topic.label, topic.id));
      select.value = this.mathTopic;
      select.addEventListener('change', () => {
        if (this.quizBusy || this.quizLockUntilMs > Date.now()) {
          select.value = this.mathTopic;
          this.showToast('请等当前题目处理完再切换专项', 'warn');
          return;
        }
        this.mathTopic = select.value;
        void this.fetchNextQuestion(true);
      });
      const picker = el('label', 'vocab-progress-bar is-grammar hub-chamfer-sm', '选择知识点');
      picker.appendChild(select);
      body.appendChild(picker);
    }

    // 1000 词专属进度条 + 可折叠离线单词本闪卡
    if (this.quizSubject === 'english_vocab') {
      if (!this.vocabOverview && !this.vocabOverviewLoading) {
        void this.refreshVocabOverview(true);
      }
      const ov = this.vocabOverview;
      const total = ov?.totalWords ?? 1000;
      const learned = ov?.learnedWords ?? 0;
      const mastered = ov?.masteredWords ?? 0;
      const due = ov?.dueReviewCount ?? 0;

      const vocabBar = el('div', 'vocab-progress-bar hub-chamfer-sm');
      const vMeta = el('div', 'vocab-progress-meta');
      vMeta.appendChild(
        el(
          'span',
          'hub-num vocab-progress-text',
          `已学 ${learned} / ${total} 词 · 掌握 ${mastered} 词 · 待复习 ${due}`,
        ),
      );
      const vTrack = el('div', 'quiz-progress-track vocab-mini-track');
      const vFill = el('div', 'quiz-progress-fill vocab-mini-fill');
      vFill.style.width = `${Math.min(100, (learned / Math.max(1, total)) * 100).toFixed(1)}%`;
      vTrack.appendChild(vFill);
      vMeta.appendChild(vTrack);

      const bookBtn = el(
        'button',
        `qw-mini-btn vocab-book-btn hub-chamfer-sm ${this.vocabBookOpen ? 'is-active' : ''}`,
        this.vocabBookOpen ? '收起单词本' : '📖 单词本',
      ) as HTMLButtonElement;
      bookBtn.type = 'button';
      bookBtn.addEventListener('click', () => {
        this.vocabBookOpen = !this.vocabBookOpen;
        if (this.vocabBookOpen) {
          void this.refreshVocabOverview(true);
        }
        this.renderQuizDrawer();
      });
      vocabBar.append(vMeta, bookBtn);
      body.appendChild(vocabBar);

      if (this.vocabBookOpen) {
        const drawer = el('div', 'vocab-book-drawer hub-chamfer-sm');
        const unitRow = el('div', 'vocab-unit-strip');
        const units = ov?.units ?? [];
        for (const u of units) {
          const uBtn = el(
            'button',
            `vocab-unit-pill hub-chamfer-sm ${this.vocabUnit === u.order ? 'active' : ''}`,
            `第${u.order}关`,
          ) as HTMLButtonElement;
          uBtn.type = 'button';
          uBtn.title = `${u.label}（已学 ${u.learned}/${u.total} · 待复习 ${u.dueReviewCount ?? 0}）`;
          uBtn.addEventListener('click', () => {
            this.vocabUnit = u.order;
            void this.refreshVocabOverview(true);
          });
          unitRow.appendChild(uBtn);
        }
        drawer.appendChild(unitRow);

        const activeUnitMeta = units.find((u) => u.order === this.vocabUnit);
        if (activeUnitMeta) {
          drawer.appendChild(
            el(
              'div',
              'vocab-unit-caption hub-num',
              `第 ${activeUnitMeta.order} 关 · ${activeUnitMeta.label}（已学 ${activeUnitMeta.learned}/${activeUnitMeta.total} · 掌握 ${activeUnitMeta.mastered} · 待复习 ${activeUnitMeta.dueReviewCount ?? 0}）`,
            ),
          );
        }

        const words = ov?.words ?? [];
        if (this.vocabOverviewLoading && words.length === 0) {
          drawer.appendChild(el('div', 'hub-panel-subtitle', '正在读取本关词表...'));
        } else if (words.length === 0) {
          drawer.appendChild(el('div', 'hub-panel-subtitle', '当前单元暂无词条，可切换其他关卡查看。'));
        } else {
          const cardGrid = el('div', 'vocab-flashcard-grid');
          for (const w of words) {
            const cardBtn = el(
              'button',
              `vocab-flashcard hub-chamfer-sm ${w.mastered ? 'is-mastered' : w.timesSeen > 0 ? 'is-seen' : ''}`,
            ) as HTMLButtonElement;
            cardBtn.type = 'button';
            const renderCardContent = (revealed: boolean): void => {
              clear(cardBtn);
              cardBtn.classList.toggle('is-revealed', revealed);
              const head = el('div', 'vocab-fc-head');
              head.appendChild(el('span', 'vocab-fc-word', w.word));
              if (w.pos) head.appendChild(el('span', 'vocab-fc-pos', w.pos));
              if (w.mastered) {
                head.appendChild(el('span', 'vocab-fc-badge mastered', '✓'));
              } else if (w.timesSeen > 0) {
                head.appendChild(el('span', 'vocab-fc-badge seen', '·'));
              }
              cardBtn.appendChild(head);
              if (revealed) {
                if (w.phonetic) cardBtn.appendChild(el('div', 'vocab-fc-phonetic', w.phonetic));
                cardBtn.appendChild(el('div', 'vocab-fc-zh', w.zh));
                if (w.example) {
                  cardBtn.appendChild(
                    el('div', 'vocab-fc-ex', w.exampleZh ? `${w.example}（${w.exampleZh}）` : w.example),
                  );
                }
              } else {
                cardBtn.appendChild(el('div', 'vocab-fc-hint', '点击翻看释义'));
              }
            };
            renderCardContent(this.vocabRevealedIds.has(w.id));
            cardBtn.addEventListener('click', () => {
              if (this.vocabRevealedIds.has(w.id)) {
                this.vocabRevealedIds.delete(w.id);
              } else {
                this.vocabRevealedIds.add(w.id);
              }
              renderCardContent(this.vocabRevealedIds.has(w.id));
            });
            cardGrid.appendChild(cardBtn);
          }
          drawer.appendChild(cardGrid);
        }
        body.appendChild(drawer);
      }
    }

    // 每日满额护眼毕业横幅 + 20s 远眺呼吸计时器（仅奖励模式显示）
    if (!isPureStudy && dailyLimitReached) {
      const eyeReminder = el('div', 'quiz-notice-bar');
      eyeReminder.appendChild(
        el(
          'span',
          '',
          this.quizRestSecondsLeft > 0
            ? `远眺绿植放松中… 还剩 ${this.quizRestSecondsLeft} 秒！眼睛真舒服～`
            : isRival
            ? `今日 ${dailyFull} 球常规赛已锁门！先远眺 20 秒护眼，想继续练请切去纯学专项！`
            : `今日 ${dailyFull} 题常规额度已完成！常规科目已锁定，先远眺 20 秒，再去纯学专项巩固吧~`,
        ),
      );
      if (this.quizRestSecondsLeft === 0) {
        const restBtn = el('button', 'quiz-eyecare-rest-btn hub-chamfer-sm', '远眺 6 米外 · 20s 计时') as HTMLButtonElement;
        restBtn.type = 'button';
        restBtn.addEventListener('click', () => {
          if (this.options.onStartEyeCareRest) {
            this.options.onStartEyeCareRest();
          } else {
            this.startEyeCareRest();
          }
        });
        eyeReminder.appendChild(restBtn);
      }
      body.appendChild(eyeReminder);
    }

    // L5 静心校准模式（仅奖励模式显示，纯学专项零惩罚）
    if (!isPureStudy && sess?.focusMode) {
      const k = sess.focusRecoveryStreak ?? 0;
      const diamonds = k === 0 ? '◇ ◇' : k === 1 ? '◆ ◇' : '◆ ◆';
      const focusBar = el(
        'div',
        'quiz-notice-bar',
        isRival
          ? `先稳一稳 · 专注校准 ${diamonds}（静心连对 2 题恢复 100% 奖励！）`
          : `静心校准舱 ${diamonds} · 连续答对 2 题立刻恢复全部奖励与宝箱进度（${k}/2）`,
      );
      body.appendChild(focusBar);
    }

    // 宿敌机甲几何头像（4 套表情与真实宿敌色同步） / 暖心小羽领航员
    const coachStrip = el(
      'div',
      `quiz-coach-strip hub-chamfer-sm ${isRival ? 'is-rival' : ''} ${this.quizRivalTilt >= 100 ? 'is-ko' : ''}`,
    );
    const avatarWrap = el('div', 'quiz-coach-avatar hub-chamfer-sm');
    if (isRival) {
      avatarWrap.appendChild(
        this.createRivalMechaAvatar(rivalDef.id, this.quizRivalTilt, this.quizResult?.verdict),
      );
    } else {
      const mascot = createCoachMascotEl(this.quizLastMood, 'warm');
      avatarWrap.appendChild(mascot.el);
    }
    const coachBody = el('div', 'quiz-coach-body');
    const bubbleRow = el('div', 'quiz-coach-bubble-row');
    bubbleRow.append(
      el('span', 'quiz-coach-speaker', isRival ? `嘴硬宿敌 · ${rivalDef.displayName}` : '小羽领航员'),
      el('span', 'quiz-coach-bubble', this.quizLastBubble || (isRival ? '来啊，5 题全对才算本事，先说好我可不会让你。' : '小羽就位！5 题一轮拿宝箱，冲吧！')),
    );
    coachBody.appendChild(bubbleRow);
    if (isRival) {
      const tiltRow = el('div', 'quiz-tilt-row');
      tiltRow.appendChild(el('span', '', `破防值 ${this.quizRivalTilt}% · ${this.getTiltStatusLabel()}`));
      const tiltTrack = el('div', 'quiz-tilt-track');
      const tiltFill = el('div', `quiz-tilt-fill ${this.quizRivalTilt >= 65 ? 'is-high' : ''}`);
      tiltFill.style.width = `${this.quizRivalTilt}%`;
      tiltTrack.appendChild(tiltFill);
      tiltRow.appendChild(tiltTrack);
      coachBody.appendChild(tiltRow);
    }
    coachStrip.append(avatarWrap, coachBody);
    body.appendChild(coachStrip);

    // 5 球单挑记分牌 + 宝箱轨道（纯学模式隐藏记分牌与宝箱，专注艾宾浩斯掌握度）
    if (!isPureStudy) {
      const snap = this.quizRoundSnapshot;
      const roundSize = snap?.roundSize ?? sess?.roundSize ?? 5;
      const rawSlots = snap?.roundSlots ?? sess?.roundSlots ?? [];
      const roundProg = snap ? roundSize : sess?.roundProgress ?? 0;
      const youScore = snap ? snap.you : sess?.roundFirstTryCorrect ?? 0;
      const rivalScore = snap ? snap.rival : Math.max(0, roundProg - youScore);
      const isMatchPoint = !snap && roundProg === roundSize - 1 && (youScore === roundSize - 1 || youScore === 2);
      const forecast = this.computeChestTrackForecast(roundProg, youScore, roundSize, dailyMult);

      const scoreboard = el('div', `quiz-scoreboard hub-chamfer-sm ${isMatchPoint ? 'is-match-point' : ''}`);
      const sbMain = el('div', 'quiz-scoreboard-main');
      const youSide = el('div', 'quiz-score-side you');
      youSide.append(el('span', '', '你'), el('span', 'quiz-score-num', String(youScore)));
      const rivalSide = el('div', 'quiz-score-side rival');
      rivalSide.append(el('span', 'quiz-score-num', String(rivalScore)), el('span', '', isRival ? '宿敌' : '目标'));

      const chestSlots = el('div', 'quiz-chest-slots v61');
      for (let i = 0; i < roundSize; i++) {
        const st = rawSlots[i] ?? 'pending';
        const isCur = !snap && !this.quizResult && !this.quizQuestion?.isRetry && i === roundProg;
        const isMpSlot = isCur && i === roundSize - 1 && (youScore === roundSize - 1 || youScore === 2);
        const slotCls = `quiz-slot v61 ${st}${isCur ? ' active' : ''}${isMpSlot ? ' match-point' : ''}`;
        const label = st === 'correct' ? '✓' : st === 'wrong' || st === 'too_fast' ? '•' : String(i + 1);
        chestSlots.appendChild(el('div', slotCls, label));
      }
      const badgeEl = el('span', `quiz-mini-chest-badge hub-chamfer-sm ${forecast.targetTier}`);
      badgeEl.append(createIconEl('chest'), el('span', '', forecast.badge));
      sbMain.append(youSide, chestSlots, rivalSide, badgeEl);

      const sbTip = el('div', 'quiz-scoreboard-tip');
      sbTip.appendChild(el('strong', '', forecast.tip));
      const unopened = sess?.unopenedChests ?? [];
      if (unopened.length > 0) {
        const openBtn = el(
          'button',
          'hub-btn hub-btn-sm quiz-pending-chest-btn hub-chamfer-sm',
          `🎁 开宝箱 (${unopened.length})`,
        ) as HTMLButtonElement;
        openBtn.type = 'button';
        openBtn.addEventListener('click', () => this.handleOpenChest(unopened[0].id));
        sbTip.appendChild(openBtn);
      } else if (this.quizQuestion?.isRetry) {
        sbTip.appendChild(el('span', 'quiz-tag retry', '复仇加题 · 不占比分'));
      }
      scoreboard.append(sbMain, sbTip);
      body.appendChild(scoreboard);
    } else if (this.quizSubject === 'english_grammar') {
      body.appendChild(
        el(
          'div',
          'vocab-progress-bar is-grammar hub-chamfer-sm',
          '语法专项纯学轨 · 按单元与艾宾浩斯遗忘曲线智能安排薄弱点巩固（不计货币/宝箱/每日配额）',
        ),
      );
    }

    // 独立单行结果反馈胶囊（零撞车、零遮挡计分槽，切题即清空）
    if (this.quizLastBurst && this.quizResult) {
      body.appendChild(
        el('div', `quiz-burst-banner hub-chamfer-sm tone-${this.quizLastBurst.tone}`, this.quizLastBurst.text),
      );
    }

    if (this.quizError) {
      const errBox = el('div', 'hub-error-line');
      errBox.append(createIconEl('warning'), el('span', '', this.quizError));
      body.appendChild(errBox);
    }

    // L4 单一战术暂停卡（仅奖励模式受冷静期阻断，纯学模式豁免）
    const isDailyLockedView = !isPureStudy && dailyLimitReached && !this.quizResult;
    const inCooldown = !isPureStudy && !isDailyLockedView && (sess?.cooldownUntilMs ?? 0) > Date.now();
    this.quizCooldownFill = null;
    this.quizCooldownLabel = null;
    this.quizThinkRingFg = null;
    this.quizThinkLabel = null;
    this.quizNextBtn = null;
    this.quizSubmitBtn = null;
    this.quizSubmitSubEl = null;
    this.quizHintBtn = null;
    this.quizOptionBtns = [];
    this.quizFillInput = null;

    if (isDailyLockedView) {
      const lockCard = el('div', 'quiz-daily-limit-card hub-chamfer-md');
      const lockHead = el('div', 'quiz-daily-limit-head');
      lockHead.append(
        el('span', 'quiz-tag pure-study-badge', isWeekend ? `周末上限 · ${dailyCount} / ${dailyFull} 题` : `工作日上限 · ${dailyCount} / ${dailyFull} 题`),
        el('span', 'hub-panel-subtitle', '周一至周五限 30 题 · 周六周日开放 60 题'),
      );
      lockCard.append(
        lockHead,
        el('div', 'quiz-daily-limit-title', `今日常规答题已满 ${dailyFull} 题，常规科目已锁定`),
        el(
          'div',
          'quiz-daily-limit-desc',
          '数学、英语、语文等常规奖励科目今日已达护眼上限（明日 00:00 重置）。如果想继续巩固练习，欢迎切换到下方纯学专项——不限题数、不计分：',
        ),
      );
      const guideGrid = el('div', 'quiz-pure-guide-grid');
      for (const item of this.getEnabledPureStudySubjects()) {
        const gBtn = el('button', 'quiz-pure-guide-btn hub-chamfer-sm') as HTMLButtonElement;
        gBtn.type = 'button';
        const markEl = el('span', 'quiz-pure-guide-mark', item.mark);
        const textWrap = el('span', 'quiz-pure-guide-text');
        textWrap.append(el('strong', '', item.label), el('small', '', item.desc));
        gBtn.append(markEl, textWrap);
        gBtn.addEventListener('click', () => this.switchToPureStudySubject(item.id));
        guideGrid.appendChild(gBtn);
      }
      lockCard.appendChild(guideGrid);
      body.appendChild(lockCard);
    } else if (inCooldown) {
      const cdCard = el('div', 'quiz-cooldown-card hub-chamfer-sm');
      cdCard.appendChild(
        el(
          'div',
          'hub-panel-title',
          this.quizCooldownCard?.tipTitle || (isRival ? '中场休息 · 10 秒看个窍门' : '机甲维护小课堂'),
        ),
      );
      cdCard.appendChild(
        el(
          'div',
          '',
          this.quizCooldownCard?.tipBody ||
            (isRival
              ? '连续失误三次啦！深呼吸 10 秒看眼小窍门，马上换道题再跟我比！'
              : '连续遇到小难题啦！深呼吸放慢节奏，马上为你换一道更顺手的题目~'),
        ),
      );
      const track = el('div', 'quiz-progress-track');
      this.quizCooldownFill = el('div', 'quiz-progress-fill');
      this.quizCooldownFill.style.background = this.hubTheme === 'jade' ? '#0e5e56' : '#38bdf8';
      track.appendChild(this.quizCooldownFill);
      this.quizCooldownLabel = el('div', 'hub-panel-subtitle', '中场休息充能中...');
      cdCard.append(track, this.quizCooldownLabel);
      body.appendChild(cdCard);
    } else if (this.quizQuestion) {
      const q = this.quizQuestion;
      const card = el('div', `quiz-question-card hub-chamfer-md ${q.isRetry ? 'is-retry-card' : ''}`);
      const metaRow = el('div', 'quiz-meta-row');
      const tags = el('div', 'quiz-tags');
      const typeBadge = getQuestionTypeBadge(q.questionType);
      tags.append(
        el('span', `quiz-tag qw-type-badge ${typeBadge.cls}`, typeBadge.label),
        el('span', 'quiz-tag', q.curriculumTag || q.subject),
      );
      if (q.unitName) {
        const uText = q.unitOrder && q.unitOrder > 0 ? `第${q.unitOrder}单元 · ${q.unitName}` : q.unitName;
        tags.append(el('span', 'quiz-tag quiz-unit-tag', uText));
      }
      tags.append(el('span', 'quiz-tag', q.knowledgeTag || q.difficulty));
      if (q.isRetry) {
        tags.appendChild(
          el(
            'span',
            'quiz-tag retry',
            isPureStudy
              ? '错题巩固 · 答对重排明日复习'
              : isRival
              ? '复仇重战 · 50%赏金 + 高额破防'
              : '翻盘悬赏 · 答对拿 50% 赏金',
          ),
        );
      }
      metaRow.appendChild(tags);

      const isMathCtx = q.subject === 'math' || q.subject === 'math_practice';
      // 右上角合行：战术锦囊按钮 + L3 温和思考环 SVG（不单独占用一整行纵向高度）
      const metaRight = el('div', 'quiz-meta-right');
      let hintBoxEl: HTMLElement | null = null;
      if (q.hint && !this.quizResult) {
        const hBtn = el(
          'button',
          'quiz-hint-btn quiz-meta-hint-btn hub-chamfer-sm',
          this.quizHintOpen ? '收起锦囊' : '💡 锦囊',
        ) as HTMLButtonElement;
        hBtn.type = 'button';
        hBtn.title = '查看战术锦囊（不扣分）';
        hBtn.disabled = Date.now() - q.issuedAtMs < 1500 && !this.quizHintOpen;
        const hBox = el('div', 'quiz-hint-box hub-chamfer-sm');
        hBox.appendChild(document.createTextNode('锦囊提示：'));
        appendMathText(hBox, q.hint, { isMathContext: isMathCtx });
        hBox.hidden = !this.quizHintOpen;
        hintBoxEl = hBox;
        hBtn.addEventListener('click', () => {
          this.quizHintOpen = !this.quizHintOpen;
          hBox.hidden = !this.quizHintOpen;
          hBtn.textContent = this.quizHintOpen ? '收起锦囊' : '💡 锦囊';
        });
        this.quizHintBtn = hBtn;
        metaRight.appendChild(hBtn);
      }

      const ringWrap = el('div', 'quiz-think-ring-wrap');
      const ringSvg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      ringSvg.setAttribute('viewBox', '0 0 28 28');
      ringSvg.classList.add('quiz-think-ring');
      const cBg = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
      cBg.setAttribute('cx', '14');
      cBg.setAttribute('cy', '14');
      cBg.setAttribute('r', '11');
      cBg.classList.add('bg');
      const cFg = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
      cFg.setAttribute('cx', '14');
      cFg.setAttribute('cy', '14');
      cFg.setAttribute('r', '11');
      cFg.classList.add('fg');
      ringSvg.append(cBg, cFg);
      this.quizThinkRingFg = cFg;
      this.quizThinkLabel = el('span', 'hub-num', this.quizResult ? (this.quizResult.verdict === 'correct' ? '命中！' : this.quizResult.verdict === 'too_fast' ? '重读' : isRival ? '失误' : '差一点') : isRival ? '看题中' : '先读题');
      ringWrap.append(ringSvg, this.quizThinkLabel);
      metaRight.appendChild(ringWrap);
      metaRow.appendChild(metaRight);
      card.appendChild(metaRow);

      if (hintBoxEl) {
        card.appendChild(hintBoxEl);
      }

      if (q.passage) {
        card.appendChild(renderPassageCard(q.passageTitle, q.passage, isMathCtx));
      }

      const stemEl = el('div', 'quiz-stem');
      appendMathText(stemEl, q.stem, { isMathContext: isMathCtx });
      card.appendChild(stemEl);

      if (q.figure) {
        card.appendChild(renderQuizFigure(q.figure));
      }

      if (q.questionType === 'choice') {
        const grid = el('div', 'quiz-options-grid');
        const letters = ['A', 'B', 'C', 'D'];
        q.options.forEach((optText, idx) => {
          const btn = el('button', 'quiz-option-btn hub-chamfer-sm') as HTMLButtonElement;
          btn.type = 'button';
          if (this.quizResult) {
            btn.disabled = true;
            if (idx === this.quizResult.correctIndex) {
              btn.classList.add('correct');
            } else if (idx === this.quizChosenIdx && !this.quizResult.isAnswerCorrect) {
              btn.classList.add('wrong');
            }
          } else if (idx === this.quizChosenIdx) {
            btn.classList.add('selected');
          }
          const optSpan = el('span', 'qw-opt-text');
          const hasTall = appendMathText(optSpan, optText, { isMathContext: isMathCtx });
          if (hasTall) btn.classList.add('has-math-frac');
          btn.append(el('span', 'quiz-opt-idx', letters[idx] ?? String(idx + 1)), optSpan);
          if (this.quizResult && idx === this.quizChosenIdx && !this.quizResult.isAnswerCorrect) {
            btn.appendChild(el('span', 'quiz-opt-note', isRival ? '手滑了？' : '再瞅瞅'));
          }
          btn.addEventListener('click', () => {
            this.selectQuizOptionInPlace(idx);
          });
          this.quizOptionBtns.push(btn);
          grid.appendChild(btn);
        });
        card.appendChild(grid);
      } else if (q.questionType === 'true_false') {
        const tfEl = renderTrueFalseWidget({
          options: q.options,
          isMathContext: isMathCtx,
          selectedIndex: this.quizChosenIdx,
          correctIndex: this.quizResult?.correctIndex ?? null,
          isResult: Boolean(this.quizResult),
          isAnswerCorrect: Boolean(this.quizResult?.isAnswerCorrect),
          onButtons: (btns) => {
            this.quizOptionBtns = btns;
          },
          onSelect: (idx) => {
            this.selectQuizOptionInPlace(idx);
          },
        });
        card.appendChild(tfEl);
      } else if (q.questionType === 'multi_choice') {
        const mcEl = renderMultiChoiceWidget({
          options: q.options,
          isMathContext: isMathCtx,
          selectedIndices: this.quizChosenIndices,
          correctIndices: this.quizResult?.correctIndices,
          isResult: Boolean(this.quizResult),
          onToggle: (idx) => {
            if (this.quizResult || this.quizBusy) return;
            this.coach.unlock();
            this.coach.playSelect();
            const exists = this.quizChosenIndices.includes(idx);
            this.quizChosenIndices = exists
              ? this.quizChosenIndices.filter((x) => x !== idx)
              : [...this.quizChosenIndices, idx].sort((a, b) => a - b);
            this.syncQuizSubmitButtonState();
          },
        });
        card.appendChild(mcEl);
      } else if (q.questionType === 'multi_blank') {
        const mbEl = renderMultiBlankWidget({
          blanks: q.blanks ?? [],
          isMathContext: isMathCtx,
          values: this.quizFillTexts,
          disabled: Boolean(this.quizResult),
          onChange: (vals) => {
            this.quizFillTexts = vals;
            this.syncQuizSubmitButtonState();
          },
          onSubmit: () => {
            void this.submitQuiz();
          },
        });
        card.appendChild(mbEl);
      } else if (q.questionType === 'fill_text') {
        const ftEl = renderFillTextWidget({
          value: this.quizFillText,
          subject: q.subject,
          inputMode: q.inputMode,
          inputHint: q.inputHint,
          unitLabel: q.unitLabel,
          disabled: Boolean(this.quizResult),
          onChange: (val) => {
            this.quizFillText = val;
            this.syncQuizSubmitButtonState();
          },
          onSubmit: () => {
            void this.submitQuiz();
          },
        });
        card.appendChild(ftEl);
      } else if (q.questionType === 'order_tokens') {
        const otEl = renderOrderTokensWidget({
          tokens: q.tokens ?? [],
          isMathContext: isMathCtx,
          selectedPoolIndices: this.quizOrderPoolIndices,
          orderMode: q.orderMode,
          disabled: Boolean(this.quizResult),
          onChange: (poolIndices) => {
            this.coach.playSelect();
            this.quizOrderPoolIndices = poolIndices;
            this.syncQuizSubmitButtonState();
          },
        });
        card.appendChild(otEl);
      } else if (q.questionType === 'listen_choice') {
        const lcEl = renderListenChoiceWidget({
          audioUrl: q.audioUrl,
          controller: this.listenAudio,
          slow: this.quizListenSlow,
          playCount: this.quizListenPlays,
          options: q.options,
          isMathContext: isMathCtx,
          selectedIndex: this.quizChosenIdx,
          correctIndex: this.quizResult?.correctIndex ?? null,
          isResult: Boolean(this.quizResult),
          isAnswerCorrect: Boolean(this.quizResult?.isAnswerCorrect),
          rivalMode: isRival,
          onToggleSlow: (slow) => {
            this.quizListenSlow = slow;
          },
          onPlayed: () => {
            this.quizListenPlays += 1;
          },
          onButtons: (btns) => {
            this.quizOptionBtns = btns;
          },
          onSelectOption: (idx) => {
            this.selectQuizOptionInPlace(idx);
          },
        });
        card.appendChild(lcEl);
      } else if (q.questionType === 'grid_plot' && q.grid) {
        const gpEl = renderGridPlotWidget({
          spec: q.grid,
          selectedPoints: this.quizPlotPoints,
          correctPoints: this.quizResult?.correctPoints,
          disabled: this.quizBusy,
          isResult: Boolean(this.quizResult),
          onChange: (pts) => {
            this.coach.playSelect();
            this.quizPlotPoints = pts;
            this.syncQuizSubmitButtonState();
          },
        });
        card.appendChild(gpEl);
      } else {
        const fillArea = el('div', 'quiz-fill-area');
        const row = el('div', 'quiz-fill-row');
        const input = el('input', 'hub-input hub-num') as HTMLInputElement;
        input.type = 'text';
        input.inputMode = 'decimal';
        input.enterKeyHint = 'done';
        input.autocomplete = 'off';
        input.value = this.quizFillText;
        input.placeholder = q.inputHint || '输入数字或分数，如 12.5、3/4 或 1 1/2';
        input.disabled = !!this.quizResult;
        const mathPreview = createMathLivePreview();
        mathPreview.update(this.quizFillText);

        input.addEventListener('input', () => {
          const cleaned = normalizeFullwidthMath(input.value);
          if (cleaned !== input.value) input.value = cleaned;
          this.quizFillText = cleaned;
          mathPreview.update(cleaned);
          this.syncQuizSubmitButtonState();
        });
        this.quizFillInput = input;
        row.appendChild(input);
        if (q.unitLabel) {
          const unitEl = el('span', 'quiz-fill-unit');
          appendMathText(unitEl, q.unitLabel, { isMathContext: true });
          row.appendChild(unitEl);
        }
        let symDrawer: HTMLElement | null = null;
        if (!this.quizResult) {
          const fracBtn = el('button', 'qw-mini-btn qw-frac-accent-btn qw-space-btn hub-chamfer-sm', '分数 /') as HTMLButtonElement;
          fracBtn.type = 'button';
          fracBtn.title = '快速插入分数线（如 3/5 或 1 1/2）';
          fracBtn.addEventListener('click', () => {
            this.coach.playSelect();
            if (Array.from(this.quizFillText).length < 32) {
              const next = insertTextIntoInput(input, '/', 0);
              this.quizFillText = next;
              mathPreview.update(next);
              this.syncQuizSubmitButtonState();
            }
          });
          const spaceBtn = el('button', 'qw-mini-btn qw-space-btn hub-chamfer-sm', '空格') as HTMLButtonElement;
          spaceBtn.type = 'button';
          spaceBtn.title = '插入空格（如带分数 1 1/2）';
          spaceBtn.addEventListener('click', () => {
            this.coach.playSelect();
            if (Array.from(this.quizFillText).length < 32) {
              const next = insertTextIntoInput(input, ' ', 0);
              this.quizFillText = next;
              mathPreview.update(next);
              this.syncQuizSubmitButtonState();
            }
          });
          const symBtn = el('button', 'qw-mini-btn math-sym-toggle-btn qw-space-btn hub-chamfer-sm', '∑ 符号') as HTMLButtonElement;
          symBtn.type = 'button';
          symBtn.title = '展开教科书数学符号面板';
          symDrawer = renderMathSymbolDrawer((text, cursorBack) => {
            this.coach.playSelect();
            if (Array.from(this.quizFillText).length < 32) {
              const rawNext = insertTextIntoInput(input, text, cursorBack ?? 0);
              const next = normalizeFullwidthMath(rawNext);
              if (next !== input.value) input.value = next;
              this.quizFillText = next;
              mathPreview.update(next);
              this.syncQuizSubmitButtonState();
            }
          });
          symDrawer.hidden = true;
          let symOpen = false;
          symBtn.addEventListener('click', () => {
            symOpen = !symOpen;
            symBtn.classList.toggle('is-active', symOpen);
            if (symDrawer) {
              symDrawer.hidden = !symOpen;
              if (symOpen) {
                window.requestAnimationFrame(() => symDrawer?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }));
              }
            }
          });
          row.append(fracBtn, spaceBtn, symBtn);
        }
        fillArea.append(row, mathPreview.el);
        if (symDrawer) fillArea.appendChild(symDrawer);

        if (!this.quizResult) {
          const pad = el('div', 'quiz-numpad');
          const keys = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0', '.', '-', '/', 'DEL', 'CLR', 'OK'];
          for (const k of keys) {
            const kb = el('button', `quiz-numpad-btn hub-chamfer-sm ${k === 'OK' ? 'hub-btn-primary' : ''}`) as HTMLButtonElement;
            kb.type = 'button';
            if (k === 'DEL') {
              kb.appendChild(createIconEl('backspace'));
            } else if (k === 'CLR') {
              kb.textContent = '清空';
            } else if (k === 'OK') {
              kb.textContent = '出手';
            } else if (k === '/') {
              kb.textContent = '分数 /';
              kb.title = '分数线（如 3/5 或 1 1/2）';
              kb.style.fontSize = '13px';
            } else if (k === '-') {
              kb.textContent = '−';
              kb.title = '负号';
            } else {
              kb.textContent = k;
            }
            kb.addEventListener('click', () => {
              this.coach.playSelect();
              if (k === 'DEL') {
                this.quizFillText = this.quizFillText.slice(0, -1);
                input.value = this.quizFillText;
              } else if (k === 'CLR') {
                this.quizFillText = '';
                input.value = '';
              } else if (k === 'OK') {
                void this.submitQuiz();
              } else if (this.quizFillText.length < 32) {
                this.quizFillText = insertTextIntoInput(input, k, 0);
              }
              mathPreview.update(this.quizFillText);
              this.syncQuizSubmitButtonState();
            });
            pad.appendChild(kb);
          }
          fillArea.appendChild(pad);
        }
        card.appendChild(fillArea);
      }

      if (this.quizResult) {
        const r = this.quizResult;
        const fb = el('div', `quiz-feedback-card ${r.verdict} hub-chamfer-sm`);
        const answer = el('div', 'quiz-answer');
        answer.appendChild(el('strong', '', '标准答案：'));
        appendMathText(answer, r.correctAnswerDisplay, { isMathContext: isMathCtx });
        fb.appendChild(answer);
        if (r.explanation) {
          const expEl = el('div', 'quiz-explanation');
          expEl.appendChild(document.createTextNode('小口诀：'));
          appendMathText(expEl, r.explanation, { isMathContext: isMathCtx });
          fb.appendChild(expEl);
        }
        if (r.transcript) {
          fb.appendChild(el('div', 'qw-transcript-box', `听力原文：${r.transcript}`));
        }
        card.appendChild(fb);
        if (this.quizScrolledResultForInstance !== q.instanceId) {
          this.quizScrolledResultForInstance = q.instanceId;
          window.requestAnimationFrame(() => fb.scrollIntoView({ behavior: 'smooth', block: 'nearest' }));
        }
      }
      body.appendChild(card);
    } else if (!this.quizBusy) {
      const btnRow = el('div', 'hub-tabs');
      const startBtn = el(
        'button',
        'hub-btn hub-btn-primary hub-chamfer-sm',
        this.quizError ? '重试拉取题目' : isRival ? '开始吧 · 来看看第一题' : '开始挑战下一题',
      ) as HTMLButtonElement;
      startBtn.type = 'button';
      startBtn.addEventListener('click', () => {
        void this.fetchNextQuestion(true);
      });
      btnRow.appendChild(startBtn);
      if (this.quizError) {
        const goSettingsBtn = el(
          'button',
          'hub-btn hub-btn-sm hub-chamfer-sm',
          '调整学期与单元进度',
        ) as HTMLButtonElement;
        goSettingsBtn.type = 'button';
        goSettingsBtn.addEventListener('click', () => this.openView('settings'));
        btnRow.appendChild(goSettingsBtn);
      }
      body.appendChild(btnRow);
    }

    // 底部动态 CTA 区
    footer.appendChild(
      el(
        'span',
        'hub-panel-subtitle',
        isPureStudy
          ? `待巩固错题：${sess?.pendingRetryCount ?? 0} 题 · 纯学无奖励`
          : isRival
          ? `待复仇重战：${sess?.pendingRetryCount ?? 0} 题`
          : `待翻盘悬赏：${sess?.pendingRetryCount ?? 0} 题`,
      ),
    );
    const ctaWrap = el('div', 'quiz-cta-wrap');
    const subEl = el('span', 'quiz-cta-sub', '');
    this.quizSubmitSubEl = subEl;

    if (isDailyLockedView) {
      const unopened = sess?.unopenedChests ?? [];
      const firstPure = this.getEnabledPureStudySubjects()[0];
      const guideBtn = el(
        'button',
        'hub-btn hub-btn-primary hub-chamfer-sm quiz-cta is-ready-teal',
        unopened.length > 0
          ? `🎁 先开待领宝箱 (${unopened.length})`
          : firstPure
          ? `去练${firstPure.label}（不限题）→`
          : '常规科目明日再战',
      ) as HTMLButtonElement;
      guideBtn.type = 'button';
      guideBtn.disabled = this.quizBusy || (unopened.length === 0 && !firstPure);
      guideBtn.addEventListener('click', () => {
        if (unopened.length > 0 && unopened[0].id !== undefined) {
          this.handleOpenChest(unopened[0].id);
          return;
        }
        if (firstPure) {
          this.switchToPureStudySubject(firstPure.id);
        }
      });
      subEl.textContent = isWeekend
        ? `周末 ${dailyFull} 题常规额度已满 · 纯学专项不限题`
        : `工作日 ${dailyFull} 题常规额度已满 · 周末开放 60 题`;
      this.quizNextBtn = guideBtn;
      ctaWrap.append(guideBtn, subEl);
    } else if (this.quizResult || inCooldown || !this.quizQuestion) {
      const resultBypassCooldown = !isPureStudy && dailyLimitReached && !!this.quizResult;
      const nextBtn = el('button', 'hub-btn hub-btn-primary hub-chamfer-sm quiz-cta', '下一题') as HTMLButtonElement;
      nextBtn.type = 'button';
      nextBtn.disabled = this.quizBusy || this.quizLockUntilMs > Date.now() || (inCooldown && !resultBypassCooldown);
      nextBtn.addEventListener('click', () => {
        const pendingChest = this.getPendingResultChest();
        if (pendingChest) {
          this.chestCeremony.showDrop(pendingChest, false);
          return;
        }
        if (!this.isCurrentQuizPureStudy() && this.getDailyLimitStatus().reached) {
          this.enterDailyLimitGuideView();
          return;
        }
        void this.fetchNextQuestion(true);
      });
      this.quizNextBtn = nextBtn;
      ctaWrap.append(nextBtn, subEl);
    } else {
      const submitBtn = el('button', 'hub-btn hub-btn-primary hub-chamfer-sm quiz-cta', '提交答案') as HTMLButtonElement;
      submitBtn.type = 'button';
      submitBtn.addEventListener('click', () => {
        void this.submitQuiz();
      });
      this.quizSubmitBtn = submitBtn;
      ctaWrap.append(submitBtn, subEl);
    }
    footer.appendChild(ctaWrap);

    if (isDailyLockedView) {
      this.clearQuizTimers();
    } else if (this.quizQuestion || inCooldown || this.quizLockUntilMs > 0 || this.quizResult) {
      this.startQuizTicker();
    }
  }

  // ============================================================================
  // 模块 4：补给抽卡抽屉 (GachaDrawer) + 零眩晕黑芯光斩揭晓演出
  // ============================================================================

  private clearGachaTimers(): void {
    if (this.disposed || !this.user) window.clearTimeout(this.rotationTimer);
    if (this.gachaRevealTimer !== null) {
      window.clearTimeout(this.gachaRevealTimer);
      this.gachaRevealTimer = null;
    }
  }

  private async openShop(): Promise<void> {
    const { body, footer } = this.makePanelShell('credits', '信用点商店', '用信用点兑换物资，也可以留给机甲升级和升星', 'wide supply-sheet');
    if (!this.user || !this.api.isServerOnline()) {
      body.append(el('div', 'hub-empty-state', '登录后即可兑换物资'));
      return;
    }
    const userId = this.user.id;
    const names = { tickets: '抽卡券', alloy: '合金', shards: '机甲碎片' };
    const loading = el('div', 'hub-empty-state', '正在读取商品…');
    body.append(loading);
    let offers: readonly ShopOffer[];
    try {
      [offers] = await Promise.all([this.api.getShop(), this.refreshBagData()]);
    } catch {
      loading.textContent = '暂时无法读取商店，请稍后重试';
      return;
    }
    if (!body.isConnected || this.user?.id !== userId) return;
    const balance = el('strong', 'shop-balance');
    const grid = el('div', 'shop-grid');
    const confirm = el('button', 'hub-btn hub-btn-primary', '确认兑换') as HTMLButtonElement;
    const summary = el('span', 'shop-summary');
    summary.setAttribute('aria-live', 'polite');
    body.replaceChildren(balance, grid);
    footer.append(summary, confirm);
    let selected: ShopOffer | undefined;
    let target = this.getEquippedMechaId();
    const render = () => {
      const credits = this.wallet.credits;
      balance.textContent = '可用信用点  ' + formatNum(credits);
      clear(grid);
      for (const offer of offers) {
        const card = el('div', 'shop-card');
        const shards = offer.item === 'shards';
        const owned = this.getUserMecha(target);
        const stock = shards ? owned?.shards ?? 0 : this.wallet[offer.item];
        card.append(shards ? this.mechaArtwork(target) : createIconEl(offer.item),
          el('strong', '', names[offer.item] + ' × ' + offer.amount),
          el('span', '', '已持有 ' + stock));
        if (shards) {
          const select = el('select', 'hub-select') as HTMLSelectElement;
          select.setAttribute('aria-label', '选择碎片所属机甲');
          for (const m of this.mechas) select.add(new Option(getMechaDef(m.mechaId).displayName, m.mechaId));
          select.value = target;
          select.disabled = this.shopBusy;
          select.onchange = () => { target = select.value as MechaId; selected = undefined; render(); };
          card.append(select);
        }
        const buy = el('button', 'hub-btn', offer.price + ' 信用点') as HTMLButtonElement;
        buy.disabled = this.shopBusy || credits < offer.price || (shards && !owned);
        buy.setAttribute('aria-pressed', String(selected === offer));
        buy.onclick = () => { selected = offer; render(); confirm.focus(); };
        card.append(buy);
        grid.append(card);
      }
      confirm.disabled = !selected || this.shopBusy;
      summary.textContent = selected
        ? '花费 ' + selected.price + ' 信用点兑换 ' + (selected.item === 'shards' ? getMechaDef(target).displayName + '碎片' : names[selected.item]) + ' × ' + selected.amount
        : '选择商品后确认兑换';
    };
    confirm.onclick = async () => {
      if (!selected || this.shopBusy) return;
      this.shopBusy = true;
      render();
      try {
        const wallet = await this.api.exchangeCredits(selected.item, selected.item === 'shards' ? target : undefined);
        if (this.user?.id !== userId) return;
        this.mergeWallet(wallet);
        this.syncTopRail();
        await this.refreshBagData();
        this.showToast('已兑换' + names[selected.item] + ' × ' + selected.amount);
      } catch (err) {
        this.showToast(err instanceof Error ? err.message : '兑换失败', 'error');
      } finally {
        this.shopBusy = false;
        selected = undefined;
        if (this.activeView === 'shop') {
          if (body.isConnected) render();
          else void this.openShop();
        }
      }
    };
    render();
  }

  private async openGachaDrawer(): Promise<void> {
    if (this.gachaBusy) {
      if (this.gachaPoolsSynced && this.gachaPools.length > 0) this.renderGachaDrawer();
      return;
    }
    const reqSeq = ++this.gachaRequestSeq;
    if (this.gachaPoolsSynced && this.gachaPools.length > 0) {
      if (!this.gachaPools.some((p) => p.id === this.gachaSelectedPoolId)) {
        this.gachaSelectedPoolId = this.gachaPools[0].id;
      }
      this.renderGachaDrawer();
    } else {
      const { body } = this.makePanelShell(
        'gacha',
        '补给抽卡',
        '每周 1 台 SSR 和 1 台 SR · 保底跨周保留',
        'wide supply-sheet',
      );
      body.appendChild(el('div', 'hub-empty-state', '正在同步当周卡池与保底进度…'));
    }

    if (this.user && this.api.isServerOnline()) {
      try {
        const res = await this.api.getGachaPools(this.catalog?.gachaPools.pools);
        if (this.disposed || reqSeq !== this.gachaRequestSeq || !this.user || this.activeView !== 'gacha' || this.gachaBusy) {
          return;
        }
        if (res.pools?.length) {
          this.gachaPools = [...res.pools];
          if (res.pity) {
            this.gachaPools = this.gachaPools.map((p) => ({
              ...p,
              pityState: res.pity?.[p.id] ?? p.pityState,
            }));
          }
          this.gachaPoolsSynced = true;
        }
        if (res.wallet) {
          this.mergeWallet(res.wallet);
          this.syncTopRail();
        }
      } catch {
        // 回退使用 catalog 中的卡池元数据
      }
    }
    if (this.disposed || reqSeq !== this.gachaRequestSeq || this.activeView !== 'gacha' || this.gachaBusy) return;
    if (this.gachaPools.length === 0 && this.catalog?.gachaPools.pools.length) {
      this.gachaPools = [...this.catalog.gachaPools.pools];
    }
    if (!this.gachaPools.some(p => p.id === this.gachaSelectedPoolId) && this.gachaPools.length > 0) {
      this.gachaSelectedPoolId = this.gachaPools[0].id;
    }
    const previewId = this.gachaPreviewMechaId;
    this.renderGachaDrawer();
    if (previewId && this.activeView === 'gacha') {
      const curPool = this.gachaPools.find((p) => p.id === this.gachaSelectedPoolId) ?? this.gachaPools[0];
      if (curPool && curPool.featuredMechaIds.includes(previewId)) {
        this.openGachaMechaPreview(previewId, curPool.featuredMechaIds, curPool);
      }
    }
  }

  private async handlePullGacha(
    count: 1 | 10,
    costType: 'tickets' | 'crystals' = 'tickets',
  ): Promise<void> {
    const pool = this.gachaPools.find((p) => p.id === this.gachaSelectedPoolId);
    if (!pool || this.gachaBusy) return;
    if (!this.user || !this.api.isServerOnline()) {
      this.showToast('登录并连接 Go 服务端后即可进行补给抽卡！', 'warn');
      return;
    }

    const unitTicketCost = pool.ticketCost > 0 ? pool.ticketCost : 1;
    const unitCrystalCost = pool.crystalCost > 0 ? pool.crystalCost : CRYSTAL_PULL_COST;
    const needAmount = (costType === 'crystals' ? unitCrystalCost : unitTicketCost) * count;
    if (costType === 'tickets') {
      if (this.wallet.tickets < needAmount) {
        this.showToast(
          `抽卡券不足（需要 ${needAmount} 张，当前 ${this.wallet.tickets} 张），也可改用晶核抽卡！`,
          'warn',
        );
        return;
      }
    } else {
      const curCrystals = this.wallet.crystals ?? 0;
      if (curCrystals < needAmount) {
        this.showToast(
          `晶核不足（需要 ${needAmount}，当前 ${curCrystals}，差 ${needAmount - curCrystals} 晶核），去做题开箱攒晶核吧！`,
          'warn',
        );
        return;
      }
    }

    const pullSeq = ++this.gachaRequestSeq;
    const pullUserId = this.user.id;
    let shouldRefreshPools = false;
    this.gachaBusy = true;
    this.renderGachaDrawer();
    try {
      const res = await this.api.pullGacha({ poolId: pool.id, count, costType, rotatesAt: pool.rotatesAt });
      if (this.disposed || !this.user || this.user.id !== pullUserId || pullSeq !== this.gachaRequestSeq) {
        return;
      }
      this.bagMutationSeq += 1;
      this.mergeWallet(res.wallet);
      if (res.mechas) this.mechas = [...res.mechas];
      if (res.chips) this.chips = [...res.chips];
      if (!res.mechas || !res.chips) {
        void this.refreshBagData();
      }
      this.gachaPools = this.gachaPools.map((p) =>
        p.id === res.poolId ? { ...p, pityState: res.pity } : p,
      );
      this.syncTopRail();
      this.renderEquippedSummary();
      this.renderHeroCard();
      this.syncNavDots();
      const spentCostType: 'tickets' | 'crystals' =
        res.costType === 'crystals' || res.costType === 'tickets' ? res.costType : costType;
      const spentAmount = res.costAmount ?? needAmount;
      this.showToast(
        spentCostType === 'crystals'
          ? `已消耗 ${spentAmount} 晶核，空降补给抵达！`
          : `已消耗 ${spentAmount} 张抽卡券，空降补给抵达！`,
        'info',
      );
      this.playGachaReveal(res.items, spentCostType, spentAmount);
    } catch (err) {
      if (this.disposed || !this.user || this.user.id !== pullUserId) return;
      if (err instanceof ApiError && err.status === 409) shouldRefreshPools = true;
      this.showToast(err instanceof Error ? err.message : '抽卡失败，请稍后重试', 'error');
    } finally {
      this.gachaBusy = false;
      if (!this.disposed && this.activeView === 'gacha') {
        if (shouldRefreshPools && this.user?.id === pullUserId) {
          void this.openGachaDrawer();
        } else {
          this.renderGachaDrawer();
        }
      }
    }
  }

  private playGachaReveal(
    items: readonly GachaPullItem[],
    costType: 'tickets' | 'crystals',
    spentAmount: number,
  ): void {
    this.clearGachaTimers();
    let topItem = items[0];
    for (const it of items) {
      if ((RARITY_RANK[it.rarity] ?? 0) > (RARITY_RANK[topItem?.rarity ?? 'R'] ?? 0)) {
        topItem = it;
      }
    }
    const color = formatRarityColor(topItem?.rarity ?? 'R');

    clear(this.gachaOverlay);
    this.gachaOverlay.classList.remove('hidden');

    const skipBtn = el('button', 'hub-btn hub-btn-sm gacha-skip-btn hub-chamfer-sm', '跳过') as HTMLButtonElement;
    skipBtn.type = 'button';
    skipBtn.appendChild(createIconEl('skip'));
    skipBtn.addEventListener('click', () => this.showGachaResults(items, costType, spentAmount));

    const stage = el('div', 'gacha-slash-stage hub-chamfer-lg');
    stage.style.setProperty('--gacha-color', color.hex);
    stage.style.setProperty('--gacha-rgb', color.rgb);
    const ring = el('div', 'gacha-slash-ring');
    ring.appendChild(
      topItem?.itemType === 'mecha'
        ? createMechaEmblemEl(topItem.refId)
        : createIconEl('gacha'),
    );
    const slash = el('div', 'gacha-slash-line');
    const caption = el('div', 'hub-panel-title', `${topItem?.rarity ?? 'R'} · 空降信标已锁定`);
    caption.style.color = color.hex;
    stage.append(ring, slash, caption);
    this.gachaOverlay.append(skipBtn, stage);

    this.gachaRevealTimer = window.setTimeout(() => {
      this.gachaRevealTimer = null;
      this.showGachaResults(items, costType, spentAmount);
    }, 950);
  }

  private showGachaResults(
    items: readonly GachaPullItem[],
    costType: 'tickets' | 'crystals',
    spentAmount: number,
  ): void {
    this.clearGachaTimers();
    clear(this.gachaOverlay);

    const pool = this.gachaPools.find((p) => p.id === this.gachaSelectedPoolId) ?? this.gachaPools[0];
    const repeatCount: 1 | 10 = items.length === 10 ? 10 : 1;
    const unitTicketCost = pool && pool.ticketCost > 0 ? pool.ticketCost : 1;
    const unitCrystalCost = pool && pool.crystalCost > 0 ? pool.crystalCost : CRYSTAL_PULL_COST;
    const repeatNeed = (costType === 'crystals' ? unitCrystalCost : unitTicketCost) * repeatCount;
    const repeatBalance = costType === 'crystals' ? (this.wallet.crystals ?? 0) : this.wallet.tickets;
    const costLabel = costType === 'crystals' ? `${repeatNeed} 晶核` : `${repeatNeed} 张券`;

    const spent = spentAmount + (costType === 'crystals' ? ' 晶核' : ' 张抽卡券');
    const wrap = el('div', 'gacha-results-wrap');
    wrap.setAttribute('role', 'dialog');
    wrap.setAttribute('aria-label', '补给结果');
    const header = el('div', 'hub-panel-header hub-glass hub-chamfer-sm');
    header.append(
      el('div', 'hub-panel-title', repeatCount === 1 ? '单次补给结果' : '十连补给总览'),
      el('span', 'hub-panel-subtitle', '本次消耗 ' + spent),
    );

    const grid = el('div', `gacha-results-grid ${items.length === 1 ? 'single' : ''}`);
    for (const item of items) {
      const rarityCls = `rarity-${item.rarity.toUpperCase()}`;
      const card = el(
        'div',
        `gacha-result-card hub-chamfer-sm ${rarityCls} ${item.wasDuplicate ? 'dup' : ''}`,
      );
      const top = el('div', 'gacha-card-top');
      top.appendChild(el('span', `gacha-rarity-badge ${rarityCls}`, item.rarity));
      if (item.isNew) {
        top.appendChild(el('span', 'gacha-new-badge', 'NEW'));
      }
      const center =
        item.itemType === 'mecha' && MECHA_REGISTRY[item.refId]
          ? this.mechaArtwork(item.refId)
          : createIconEl(
              item.itemType === 'chip'
                ? 'chip'
                : item.itemType === 'alloy'
                ? 'alloy'
                : 'credits',
            );
      center.style.color = formatRarityColor(item.rarity, this.hubTheme === 'jade').hex;
      card.append(top, center, el('strong', 'gacha-item-name', item.name));

      if (item.wasDuplicate && item.convertedShards > 0) {
        card.appendChild(
          el(
            'div',
            'gacha-dup-badge',
            `重复 → +${item.convertedShards}碎片${item.bonusAlloy > 0 ? ` +${item.bonusAlloy}合金` : ''}`,
          ),
        );
      } else if (item.amount > 1) {
        card.appendChild(el('div', 'hub-num hub-panel-subtitle', `×${item.amount}`));
      }
      grid.appendChild(card);
    }

    const actions = el('div', 'hub-panel-footer hub-glass hub-chamfer-sm');
    const backBtn = el('button', 'hub-btn', '返回补给台') as HTMLButtonElement;
    backBtn.type = 'button';
    backBtn.addEventListener('click', () => this.gachaOverlay.classList.add('hidden'));
    const canRepeat = !this.user || repeatBalance >= repeatNeed;
    const repeatGap = Math.max(0, repeatNeed - repeatBalance);
    const repeatBase = repeatCount === 10 ? '再抽十次' : '再抽一次';
    const repeatBtnLabel = canRepeat
      ? `${repeatBase} (${costLabel})`
      : `${repeatBase} (差 ${repeatGap} ${costType === 'crystals' ? '晶核' : '券'})`;
    const pullAgainBtn = el('button', 'hub-btn hub-btn-primary', repeatBtnLabel) as HTMLButtonElement;
    pullAgainBtn.type = 'button';
    pullAgainBtn.disabled = !canRepeat;
    pullAgainBtn.addEventListener('click', () => {
      this.gachaOverlay.classList.add('hidden');
      void this.handlePullGacha(repeatCount, costType);
    });
    actions.append(backBtn, pullAgainBtn);

    wrap.append(header, grid, actions);
    this.gachaOverlay.appendChild(wrap);
    backBtn.focus({ preventScroll: true });
  }

  private mechaArtwork(id: string): HTMLImageElement {
    const img = new Image();
    img.src = '/mechas/' + encodeURIComponent(id) + '.webp';
    img.alt = '';
    img.className = 'gacha-art';
    return img;
  }

  private closeGachaMechaPreview(): void {
    this.gachaPreviewMechaId = null;
    if (this.gachaPreviewKeydown) {
      window.removeEventListener('keydown', this.gachaPreviewKeydown);
      this.gachaPreviewKeydown = null;
    }
    this.panelLayer.querySelector('.gacha-mecha-modal')?.remove();
  }

  private openGachaMechaPreview(
    mechaId: MechaId,
    featuredIds: readonly MechaId[],
    pool: GachaPoolView,
  ): void {
    const def = MECHA_REGISTRY[mechaId];
    if (!def) return;
    this.closeGachaMechaPreview();
    this.gachaPreviewMechaId = mechaId;

    const rarity = pool.entries.find((e) => e.itemType === 'mecha' && e.refId === mechaId)?.rarity ?? '';
    const owned = this.getUserMecha(mechaId);
    const accent = this.resolveMechaAccent(mechaId);

    const modal = el('div', 'gacha-mecha-modal');
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    modal.setAttribute('aria-label', `${def.displayName} 角色展示`);
    modal.style.setProperty('--card-accent', accent);
    modal.addEventListener('click', (e) => {
      if (e.target === modal) this.closeGachaMechaPreview();
    });

    const card = el('section', 'gacha-mecha-card');

    // 顶栏：稀有度、名称、代号、持有状态与关闭按钮
    const header = el('div', 'hub-panel-header gacha-mecha-header');
    const titleWrap = el('div', 'gacha-mecha-title-wrap');
    if (rarity) {
      const badge = el('span', `gacha-rarity-badge ${rarity.toLowerCase()}`, rarity);
      titleWrap.appendChild(badge);
    }
    const titleText = el('div', 'gacha-mecha-title-text');
    titleText.append(
      el('div', 'hub-panel-title', def.displayName),
      el('div', 'hub-panel-subtitle', `${def.codename} · ${def.roleSummary}`),
    );
    titleWrap.appendChild(titleText);

    const headerRight = el('div', 'hub-top-actions');
    const statusPill = el(
      'span',
      `gacha-mecha-status ${owned ? 'owned' : 'unowned'}`,
      owned ? `已拥有 · Lv.${owned.level} · ${owned.star}★` : '当周 UP · 未拥有',
    );
    const closeBtn = el('button', 'hub-btn hub-btn-icon hub-btn-ghost') as HTMLButtonElement;
    closeBtn.type = 'button';
    closeBtn.title = '关闭角色展示';
    closeBtn.appendChild(createIconEl('close'));
    closeBtn.addEventListener('click', () => this.closeGachaMechaPreview());
    headerRight.append(statusPill, closeBtn);
    header.append(titleWrap, headerRight);

    // 若卡池有多个 UP 机甲，支持在展示页内一键切换对比
    const body = el('div', 'hub-panel-body gacha-mecha-body');
    if (featuredIds.length > 1) {
      const switcher = el('div', 'hub-tabs gacha-mecha-switcher');
      for (const id of featuredIds) {
        const fDef = MECHA_REGISTRY[id];
        if (!fDef) continue;
        const fRarity = pool.entries.find((e) => e.itemType === 'mecha' && e.refId === id)?.rarity ?? '';
        const btn = el(
          'button',
          `hub-tab ${id === mechaId ? 'active' : ''}`,
          (fRarity ? `${fRarity} · ` : '') + fDef.displayName,
        ) as HTMLButtonElement;
        btn.type = 'button';
        btn.addEventListener('click', () => {
          if (id !== mechaId) this.openGachaMechaPreview(id, featuredIds, pool);
        });
        switcher.appendChild(btn);
      }
      body.appendChild(switcher);
    }

    const layout = el('div', 'gacha-mecha-layout');

    // 左侧：大图舞台 + 终极必杀名 + 基础属性
    const stageCol = el('div', 'gacha-mecha-stage-col');
    const stage = el('div', 'gacha-mecha-stage');
    const img = new Image();
    img.src = '/mechas/' + encodeURIComponent(mechaId) + '.webp';
    img.alt = def.displayName;
    img.className = 'gacha-mecha-portrait';
    stage.appendChild(img);
    stageCol.appendChild(stage);

    const ultBanner = el('div', 'gacha-mecha-ult');
    ultBanner.append(
      el('span', 'gacha-mecha-ult-kicker', '终极必杀'),
      el('strong', '', `${def.ultMoveName} · ${def.ultCnTitle}`),
    );
    stageCol.appendChild(ultBanner);

    const statGrid = el('div', 'gacha-mecha-stats hub-num');
    const statItems = [
      { label: '基础生命', value: formatNum(def.stats.maxHp) },
      { label: '基础护盾', value: formatNum(def.stats.maxShield) },
      { label: '机动速度', value: def.stats.moveSpeed.toFixed(1) },
      { label: '冲刺距离', value: `${def.stats.dashDistance.toFixed(1)}m` },
    ];
    for (const st of statItems) {
      const box = el('div', 'gacha-mecha-stat');
      box.append(el('span', 'gacha-mecha-stat-label', st.label), el('strong', '', st.value));
      statGrid.appendChild(box);
    }
    stageCol.appendChild(statGrid);

    // 右侧：5 槽位技能完整一览
    const skillCol = el('div', 'gacha-mecha-skills');
    skillCol.appendChild(el('div', 'gacha-mecha-section-title', '机甲武装与技能'));
    const skills = this.buildSkillViews(mechaId, owned?.star ?? 0);
    for (const sk of skills) {
      const item = el(
        'div',
        `gacha-mecha-skill-row ${sk.category === 'ULTIMATE' ? 'is-ultimate' : ''}`,
      );
      const iconWrap = el('div', 'gacha-mecha-skill-icon');
      iconWrap.appendChild(createIconEl(sk.icon));
      const meta = el('div', 'gacha-mecha-skill-meta');
      const top = el('div', 'gacha-mecha-skill-head');
      top.append(el('strong', '', sk.name), el('span', 'quiz-tag', sk.tag));
      meta.append(top, el('div', 'gacha-mecha-skill-desc', sk.summary));
      item.append(iconWrap, meta);
      skillCol.appendChild(item);
    }

    layout.append(stageCol, skillCol);
    body.appendChild(layout);

    // 底栏：保持在补给抽卡为主操作，若已拥有才提供可选入口去机库整备
    const footer = el('div', 'hub-panel-footer gacha-mecha-footer');
    footer.appendChild(
      el(
        'span',
        'hub-panel-subtitle',
        owned ? '已收录至个人机库，可直接整备出战或继续抽卡升星' : '当周概率 UP 机体，可通过当前补给池抽取获得',
      ),
    );
    const footerActions = el('div', 'gacha-mecha-footer-actions');
    if (owned) {
      const toBagBtn = el('button', 'hub-btn', '前往机库整备') as HTMLButtonElement;
      toBagBtn.type = 'button';
      toBagBtn.addEventListener('click', () => {
        this.closeGachaMechaPreview();
        this.selectedMechaId = mechaId;
        this.applyMechaTheme(mechaId);
        this.callbacks.onPreviewMecha(mechaId);
        this.openView('bag');
      });
      footerActions.appendChild(toBagBtn);
    }
    const backBtn = el('button', 'hub-btn hub-btn-primary', '返回补给抽卡') as HTMLButtonElement;
    backBtn.type = 'button';
    backBtn.addEventListener('click', () => this.closeGachaMechaPreview());
    footerActions.appendChild(backBtn);
    footer.appendChild(footerActions);

    card.append(header, body, footer);
    modal.appendChild(card);
    this.panelLayer.appendChild(modal);

    this.gachaPreviewKeydown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        ev.preventDefault();
        this.closeGachaMechaPreview();
      }
    };
    window.addEventListener('keydown', this.gachaPreviewKeydown);
    backBtn.focus({ preventScroll: true });
  }

  private renderGachaDrawer(): void {
    const { body, footer } = this.makePanelShell(
      'gacha',
      '补给抽卡',
      '每周 1 台 SSR 和 1 台 SR · 保底跨周保留',
      'wide supply-sheet',
    );

    if (this.gachaPools.length === 0) {
      body.appendChild(el('div', 'hub-empty-state', '正在同步卡池配置，请稍候...'));
      return;
    }

    const tabs = el('div', 'hub-tabs');
    for (const p of this.gachaPools) {
      const btn = el(
        'button',
        `hub-tab ${p.id === this.gachaSelectedPoolId ? 'active' : ''}`,
        p.name,
      ) as HTMLButtonElement;
      btn.type = 'button';
      btn.disabled = this.gachaBusy;
      btn.addEventListener('click', () => {
        this.gachaSelectedPoolId = p.id;
        this.renderGachaDrawer();
      });
      tabs.appendChild(btn);
    }
    if (this.gachaPools.length > 1) body.appendChild(tabs);

    const pool = this.gachaPools.find((p) => p.id === this.gachaSelectedPoolId) ?? this.gachaPools[0];
    const first = pool.pityState?.firstWeek;
    const hardLimit = first?.dueAt ? 20 : pool.pity.ssrHardPity;
    window.clearTimeout(this.rotationTimer);
    if (pool.rotatesAt) {
      const date = new Date(pool.rotatesAt).toLocaleString('zh-CN', {
        timeZone: 'Asia/Shanghai', month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false,
      });
      body.append(el('strong', 'supply-heading', '下次轮换 · ' + date + '（北京时间）'));
      const refreshAt = Math.min(pool.rotatesAt, first?.dueAt ?? Infinity);
      this.rotationTimer = window.setTimeout(() => {
        if (this.activeView === 'gacha' && !this.gachaBusy) void this.openGachaDrawer();
      }, refreshAt > Date.now() ? refreshAt - Date.now() + 500 : 30000);
    }
    const pity = pool.pityState ?? { poolId: pool.id, srPityCount: 0, ssrPityCount: 0, totalPulls: 0 };

    const card = el('div', 'gacha-pool-card hub-chamfer-md');
    card.append(el('div', 'hub-panel-title', pool.name), el('div', 'hub-panel-subtitle', pool.subtitle));

    // 保底进度条（10 SR+ / 30 软 / 40 硬）
    const pityGrid = el('div', 'gacha-pity-grid');
    const isJade = this.hubTheme === 'jade';
    const pityItems = [
      { label: 'SR+ 保底', cur: pity.srPityCount, max: pool.pity.srGuaranteeInterval, color: isJade ? '#006b80' : '#38bdf8' },
      { label: 'SSR 软保底', cur: Math.min(pity.ssrPityCount, pool.pity.ssrSoftPityStart), max: pool.pity.ssrSoftPityStart, color: isJade ? '#6f2dbd' : '#b44cff' },
      { label: first?.dueAt ? '首周 SSR 保底' : 'SSR 硬保底', cur: Math.min(pity.ssrPityCount, hardLimit), max: hardLimit, color: isJade ? '#9a4a00' : '#f59e0b' },
    ];
    for (const pi of pityItems) {
      const box = el('div', 'gacha-pity-item hub-chamfer-sm');
      const lbl = el('div', 'gacha-pity-label');
      lbl.append(el('span', '', pi.label), el('span', 'hub-num', `${pi.cur} / ${pi.max}`));
      const tr = el('div', 'quiz-progress-track');
      const fl = el('div', 'quiz-progress-fill');
      fl.style.width = `${Math.min(100, (pi.cur / Math.max(1, pi.max)) * 100).toFixed(1)}%`;
      fl.style.background = pi.color;
      tr.appendChild(fl);
      box.append(lbl, tr);
      pityGrid.appendChild(box);
    }
    card.appendChild(pityGrid);

    const rateNote = el('div', 'gacha-rate-note hub-num');
    rateNote.append(
      el('span', '', '基础概率'),
      el('span', '', `SSR ${((pool.rates.SSR ?? 0.025) * 100).toFixed(1)}%`),
      el('span', '', `SR ${((pool.rates.SR ?? 0.155) * 100).toFixed(1)}%`),
      el('span', '', `R ${((pool.rates.R ?? 0.82) * 100).toFixed(1)}%`),
      el('span', '', `累计已抽 ${pity.totalPulls} 次`),
    );
    card.appendChild(rateNote);

    const ticketCost = pool.ticketCost > 0 ? pool.ticketCost : 1;
    const crystalCost = pool.crystalCost > 0 ? pool.crystalCost : CRYSTAL_PULL_COST;
    const tickets = this.wallet.tickets;
    const crystals = this.wallet.crystals ?? 0;
    const need1T = ticketCost;
    const need10T = ticketCost * 10;
    const need1C = crystalCost;
    const need10C = crystalCost * 10;
    const canCheckBalance = Boolean(this.user);

    const can1T = !canCheckBalance || tickets >= need1T;
    const can10T = !canCheckBalance || tickets >= need10T;
    const can1C = !canCheckBalance || crystals >= need1C;
    const can10C = !canCheckBalance || crystals >= need10C;

    const actionsStack = el('div', 'gacha-actions-stack');
    actionsStack.appendChild(el('div', 'gacha-actions-label hub-num', `抽卡券补给（持有 ${tickets} 张）`));
    const ticketActions = el('div', 'gacha-actions');
    const oneBtn = el(
      'button',
      'hub-btn hub-chamfer-sm',
      can1T ? `单抽 (${need1T} 券)` : `单抽 (差 ${need1T - tickets} 券)`,
    ) as HTMLButtonElement;
    oneBtn.type = 'button';
    oneBtn.disabled = this.gachaBusy || !can1T;
    oneBtn.addEventListener('click', () => void this.handlePullGacha(1, 'tickets'));

    const tenBtn = el(
      'button',
      `hub-btn ${can10T ? 'hub-btn-primary' : ''} hub-chamfer-sm`,
      can10T ? `十连 (${need10T} 券 · 必出 SR+)` : `十连 (差 ${need10T - tickets} 券)`,
    ) as HTMLButtonElement;
    tenBtn.type = 'button';
    tenBtn.disabled = this.gachaBusy || !can10T;
    tenBtn.addEventListener('click', () => void this.handlePullGacha(10, 'tickets'));
    ticketActions.append(oneBtn, tenBtn);

    actionsStack.appendChild(ticketActions);
    actionsStack.appendChild(
      el('div', 'gacha-actions-label hub-num', `晶核补给（持有 ${formatNum(crystals)} 晶核 · ${crystalCost}/抽）`),
    );
    const crystalActions = el('div', 'gacha-actions');
    const cOneReady = Boolean(this.user && crystals >= need1C && tickets < need1T);
    const cOneBtn = el(
      'button',
      `hub-btn gacha-btn-crystal ${cOneReady ? 'is-ready' : ''} hub-chamfer-sm`,
      can1C ? `晶核单抽 (${need1C})` : `晶核单抽 (差 ${need1C - crystals} 晶核)`,
    ) as HTMLButtonElement;
    cOneBtn.type = 'button';
    cOneBtn.disabled = this.gachaBusy || !can1C;
    cOneBtn.addEventListener('click', () => void this.handlePullGacha(1, 'crystals'));

    const cTenBtn = el(
      'button',
      `hub-btn gacha-btn-crystal ${canCheckBalance && can10C ? 'is-ready' : ''} hub-chamfer-sm`,
      can10C ? `晶核十连 (${need10C} · 必出 SR+)` : `晶核十连 (差 ${need10C - crystals} 晶核)`,
    ) as HTMLButtonElement;
    cTenBtn.type = 'button';
    cTenBtn.disabled = this.gachaBusy || !can10C;
    cTenBtn.addEventListener('click', () => void this.handlePullGacha(10, 'crystals'));
    crystalActions.append(cOneBtn, cTenBtn);
    actionsStack.appendChild(crystalActions);

    card.appendChild(actionsStack);
    body.appendChild(card);

    // 概率预览列表
    const featuredRow = el('div', 'supply-lineup');
    for (const fId of pool.featuredMechaIds) {
      const def = MECHA_REGISTRY[fId];
      if (!def) continue;
      const rarity = pool.entries.find(e => e.itemType === 'mecha' && e.refId === fId)?.rarity ?? '';
      const fc = el('button', 'supply-unit') as HTMLButtonElement;
      fc.type = 'button';
      fc.style.setProperty('--card-accent', this.resolveMechaAccent(fId));
      const b = el('div', 'bag-card-body');
      b.appendChild(this.mechaArtwork(fId));
      const info = el('div', 'hub-roster-meta');
      info.append(
        el('span', 'hub-roster-name', (rarity ? rarity + ' · ' : '') + def.displayName),
        el('span', 'hub-roster-sub', def.roleSummary),
        el('span', 'supply-unit-cta', '点击查看角色详情'),
      );
      b.appendChild(info);
      fc.appendChild(b);
      fc.addEventListener('click', () => {
        this.openGachaMechaPreview(fId, pool.featuredMechaIds, pool);
      });
      featuredRow.appendChild(fc);
    }
    const dueLabel = first?.dueAt
      ? new Date(first.dueAt).toLocaleString('zh-CN', {
          timeZone: 'Asia/Shanghai', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false,
        })
      : '';
    const guarantee = first?.dueAt
      ? (pity.ssrPityCount >= hardLimit
          ? `首周 SSR 保底已达成，下次抽卡必得当周 SSR 机甲！若到北京时间 ${dueLabel} 仍未获得，免费送届时当周的 SSR 机甲。SSR 芯片不算。`
          : `首周 20 抽必得 SSR 机甲（含已有未出 SSR 的保底抽数）。若到北京时间 ${dueLabel} 仍未获得，免费送届时当周的 SSR 机甲。SSR 芯片不算。`)
      : `最多 ${hardLimit} 抽必得当周 SSR 机甲，SSR 芯片不重置机甲保底。重复机甲自动转为碎片和合金。`;
    card.before(featuredRow, el('strong', 'supply-heading', guarantee));
    if (first?.giftId) card.before(el('span', 'supply-heading', '首周赠送已入库 · ' + (MECHA_REGISTRY[first.giftId]?.displayName ?? first.giftId)));

    footer.appendChild(
      el('span', 'hub-num hub-panel-subtitle', `当前持有：${formatNum(tickets)} 张抽卡券 · ${formatNum(crystals)} 晶核`),
    );
    const toQuiz = el('button', 'hub-btn hub-btn-sm', '去做题赢券/晶核') as HTMLButtonElement;
    toQuiz.type = 'button';
    toQuiz.addEventListener('click', () => this.startLobbyQuiz());
    footer.appendChild(toQuiz);
  }

  // ============================================================================
  // 模块 5：个人卡包 (BagDrawer) & 三轴养成台 (UpgradeDrawer)
  // ============================================================================

  private buildSkillViews(mechaId: MechaId, star: number): SkillSlotView[] {
    const def = MECHA_REGISTRY[mechaId] ?? getMechaDef(MECHA_ORDER[0]);
    const resolved = resolveMechaSkills(def);
    return [
      {
        category: 'BASIC_COMBO',
        slotIndex: 0,
        icon: 'slot_combo',
        name: resolved.basicCombo.name,
        summary: `三段近战连击，稳步积攒能量。`,
        tag: `普攻 · ${resolved.basicCombo.comboSteps?.length ?? 3}段`,
        unlocked: true,
      },
      {
        category: 'DEFENSE',
        slotIndex: 0,
        icon: 'slot_defense',
        name: resolved.defense.name,
        summary: `举盾格挡减伤，完美防守触发 2× 爆拳充能！`,
        tag: `防御 · 完美2×充能`,
        unlocked: true,
      },
      {
        category: 'OFFENSE',
        slotIndex: 0,
        icon: 'slot_offense_a',
        name: resolved.offense[0].name,
        summary: `高机动突进破防技，撕开对手防线。`,
        tag: `进攻 I · CD ${resolved.offense[0].cooldown.toFixed(1)}s`,
        unlocked: true,
      },
      {
        category: 'OFFENSE',
        slotIndex: 1,
        icon: 'slot_offense_b',
        name: resolved.offense[1].name,
        summary: `压制砸击技，高破盾威慑与击退效果。`,
        tag: `进攻 II · CD ${resolved.offense[1].cooldown.toFixed(1)}s`,
        unlocked: star >= 0,
      },
      {
        category: 'ULTIMATE',
        slotIndex: 0,
        icon: 'slot_ult',
        name: def.ultMoveName,
        summary: `消耗 100 能量释放专属终极爆拳（${resolved.ultimate.name}）。`,
        tag: `终极必杀 · 100能量`,
        unlocked: true,
      },
    ];
  }

  private async refreshBagData(): Promise<boolean> {
    if (!this.user || !this.api.isServerOnline()) return false;
    const reqSeq = ++this.bagRequestSeq;
    const mutSeq = this.bagMutationSeq;
    try {
      const bag = await this.api.getBag();
      if (this.disposed || reqSeq !== this.bagRequestSeq || mutSeq !== this.bagMutationSeq || !this.user) {
        return false;
      }
      this.mergeWallet(bag.wallet);
      this.mechas = [...bag.mechas];
      this.chips = [...bag.chips];
      this.syncTopRail();
      this.syncNavDots();
      if (this.activeView === 'gacha' || this.activeView === 'lobby') {
        this.renderEquippedSummary();
        this.renderHeroCard();
      }
      return true;
    } catch {
      // 保留内存态已有的数据
      return false;
    }
  }

  private async openBagDrawer(): Promise<void> {
    this.renderBagDrawer();
    const applied = await this.refreshBagData();
    if (applied && !this.disposed && this.activeView === 'bag') this.renderBagDrawer();
  }

  private renderBagDrawer(): void {
    const ownedCount = this.mechas.length;
    const { body, footer } = this.makePanelShell(
      'bag',
      '卡包机库 · 整备台',
      `已拥有 ${ownedCount} / ${MECHA_ORDER.length} 台机甲 · 点击预览 3D 外观与技能`,
      'dock-right',
    );

    const tabs = el('div', 'hub-tabs');
    for (const f of [
      { id: 'all', label: '全部' },
      { id: 'owned', label: '已拥有' },
      { id: 'unowned', label: '未拥有' },
    ] as const) {
      const btn = el('button', `hub-tab ${this.bagFilter === f.id ? 'active' : ''}`, f.label) as HTMLButtonElement;
      btn.type = 'button';
      btn.addEventListener('click', () => {
        this.bagFilter = f.id;
        this.renderBagDrawer();
      });
      tabs.appendChild(btn);
    }
    body.appendChild(tabs);

    const grid = el('div', 'bag-grid');
    for (const id of MECHA_ORDER) {
      const def = MECHA_REGISTRY[id];
      if (!def) continue;
      const owned = this.getUserMecha(id);
      if (this.bagFilter === 'owned' && !owned) continue;
      if (this.bagFilter === 'unowned' && owned) continue;

      const card = el(
        'div',
        `bag-card hub-chamfer-sm ${this.selectedMechaId === id ? 'selected' : ''} ${owned ? '' : 'unowned'}`,
      );
      card.style.setProperty('--card-accent', this.resolveMechaAccent(id));
      const head = el('div', 'bag-card-head');
      head.appendChild(el('span', 'hub-num quiz-tag', owned ? `Lv.${owned.level}` : '未解锁'));
      if (owned?.isEquipped) {
        head.appendChild(el('span', 'bag-badge-equipped', '出战中'));
      } else if (!owned) {
        head.appendChild(createIconEl('lock'));
      }

      const mid = el('div', 'bag-card-body');
      mid.appendChild(createMechaEmblemEl(id));
      const info = el('div', 'hub-roster-meta');
      info.append(
        el('span', 'hub-roster-name', def.displayName),
        el('span', 'hub-roster-sub', def.roleSummary),
      );
      const stars = el('div', 'bag-stars');
      for (let i = 0; i < 5; i++) {
        const si = createIconEl(i < (owned?.star ?? 0) ? 'star_filled' : 'star_empty');
        stars.appendChild(si);
      }
      info.appendChild(stars);
      mid.appendChild(info);

      // 碎片进度细线
      const nextStar = this.getNextStarSpec(owned?.star ?? 0);
      const isMaxStar = Boolean(owned && (owned.star >= 5 || !nextStar));
      const needShards = nextStar?.shards ?? 15;
      const curShards = owned?.shards ?? 0;
      const shTrack = el('div', 'quiz-progress-track');
      const shFill = el('div', 'quiz-progress-fill');
      shFill.style.width = isMaxStar
        ? '100%'
        : `${Math.min(100, (curShards / Math.max(1, needShards)) * 100).toFixed(1)}%`;
      shFill.style.background =
        isMaxStar || curShards >= needShards
          ? this.hubTheme === 'jade'
            ? '#0f7a52'
            : '#34d399'
          : this.resolveMechaAccent(id);
      shTrack.appendChild(shFill);

      card.append(
        head,
        mid,
        shTrack,
        el('div', 'hub-num hub-panel-subtitle', isMaxStar ? '已满星' : `碎片 ${curShards} / ${needShards}`),
      );
      card.addEventListener('click', () => {
        this.selectedMechaId = id;
        this.applyMechaTheme(id);
        this.callbacks.onPreviewMecha(id);
        this.renderBagDrawer();
      });
      grid.appendChild(card);
    }
    body.appendChild(grid);

    if (this.user) {
      const spareCount = this.getSpareChips().length;
      if (spareCount > 0) {
        const hintRow = el('div', 'bag-spare-chip-hint hub-chamfer-sm');
        hintRow.appendChild(
          el('span', 'hub-panel-subtitle hub-num', `检测到 ${spareCount} 种多余芯片，可前往机甲养成台分解换信用点/合金`),
        );
        const goDismantleBtn = el('button', 'hub-btn hub-btn-sm hub-btn-ghost', '去分解') as HTMLButtonElement;
        goDismantleBtn.type = 'button';
        goDismantleBtn.addEventListener('click', () => this.openView('upgrade'));
        hintRow.appendChild(goDismantleBtn);
        body.appendChild(hintRow);
      }
    }

    // 4 分类 × 5 技能位纯 SVG 预览
    this.appendSkillSection(body, this.selectedMechaId, this.getUserMecha(this.selectedMechaId)?.star ?? 0);

    const selOwned = this.getUserMecha(this.selectedMechaId);
    const equipBtn = el(
      'button',
      'hub-btn hub-btn-primary hub-chamfer-sm',
      selOwned?.isEquipped ? '当前已出战' : '设为出战',
    ) as HTMLButtonElement;
    equipBtn.type = 'button';
    equipBtn.disabled = !selOwned || selOwned.isEquipped || !this.user;
    equipBtn.addEventListener('click', () => {
      void this.handleEquipMecha(this.selectedMechaId);
    });

    const goUpgradeBtn = el('button', 'hub-btn hub-chamfer-sm', '前往养成') as HTMLButtonElement;
    goUpgradeBtn.type = 'button';
    goUpgradeBtn.addEventListener('click', () => this.openView('upgrade'));
    footer.append(equipBtn, goUpgradeBtn);
  }

  private appendSkillSection(container: HTMLElement, mechaId: MechaId, star: number): void {
    const skills = this.buildSkillViews(mechaId, star);
    const cats: readonly { id: HubSkillCategory; label: string; icon: HubIconName }[] = [
      { id: 'BASIC_COMBO', label: '普攻', icon: 'cat_combo' },
      { id: 'DEFENSE', label: '防御', icon: 'cat_defense' },
      { id: 'OFFENSE', label: '进攻', icon: 'cat_offense' },
      { id: 'ULTIMATE', label: '必杀', icon: 'cat_ultimate' },
    ];
    const catRow = el('div', 'skill-cat-tabs');
    for (const c of cats) {
      const btn = el(
        'button',
        `skill-cat-btn hub-chamfer-sm ${this.skillCategory === c.id ? 'active' : ''}`,
      ) as HTMLButtonElement;
      btn.type = 'button';
      btn.append(createIconEl(c.icon), el('span', '', c.label));
      btn.addEventListener('click', () => {
        this.skillCategory = c.id;
        const firstIdx = skills.findIndex((s) => s.category === c.id);
        this.skillSlotIdx = firstIdx >= 0 ? firstIdx : 0;
        if (this.activeView === 'bag') this.renderBagDrawer();
        else this.renderUpgradeDrawer();
      });
      catRow.appendChild(btn);
    }
    container.appendChild(catRow);

    const track = el('div', 'skill-track hub-chamfer-sm');
    skills.forEach((sk, idx) => {
      const btn = el(
        'button',
        `skill-node-btn ${this.skillSlotIdx === idx ? 'active' : ''} ${sk.category === 'ULTIMATE' ? 'ultimate-node' : ''}`,
      ) as HTMLButtonElement;
      btn.type = 'button';
      btn.title = sk.name;
      btn.appendChild(createIconEl(sk.icon));
      btn.addEventListener('click', () => {
        this.skillSlotIdx = idx;
        this.skillCategory = sk.category;
        if (this.activeView === 'bag') this.renderBagDrawer();
        else this.renderUpgradeDrawer();
      });
      track.appendChild(btn);
    });
    container.appendChild(track);

    const cur = skills[this.skillSlotIdx] ?? skills[0];
    const detail = el('div', 'skill-detail-card hub-chamfer-sm');
    detail.append(
      el('strong', '', `${cur.name}  `),
      el('span', 'quiz-tag', cur.tag),
      el('div', '', cur.summary),
    );
    container.appendChild(detail);
  }

  private async handleEquipMecha(mechaId: MechaId): Promise<void> {
    if (!this.user || !this.api.isServerOnline()) return;
    const mutSeq = ++this.bagMutationSeq;
    const reqUserId = this.user.id;
    try {
      const res = await this.api.equipMecha(mechaId);
      if (this.disposed || !this.user || this.user.id !== reqUserId || mutSeq !== this.bagMutationSeq) return;
      if (res.mechas) this.mechas = [...res.mechas];
      else {
        this.mechas = this.mechas.map((m) => ({
          ...m,
          isEquipped: m.mechaId === mechaId,
        }));
      }
      if (res.wallet) this.mergeWallet(res.wallet);
      this.selectedMechaId = mechaId;
      this.syncTopRail();
      this.renderEquippedSummary();
      if (this.activeView === 'bag') this.renderBagDrawer();
      this.showToast(`已将【${getMechaDef(mechaId).displayName}】设为出战机甲！`);
    } catch (err) {
      if (!this.disposed && this.user?.id === reqUserId) {
        this.showToast(err instanceof Error ? err.message : '设置出战失败', 'error');
      }
    }
  }

  private getNextLevelCost(level: number): { credits: number; alloy: number } | null {
    const lvCfg = this.catalog?.progression?.leveling;
    if (lvCfg) {
      const found = lvCfg.costs.find((c) => c.toLevel === level + 1);
      return found ? { credits: found.credits, alloy: found.alloy } : null;
    }
    if (level >= 30) return null;
    const found = LEVEL_COST_FALLBACK.find((c) => c.toLevel === level + 1);
    return found ? { credits: found.credits, alloy: found.alloy } : null;
  }

  private getNextStarSpec(star: number) {
    const stCfg = this.catalog?.progression?.starUp;
    if (stCfg) {
      return stCfg.tiers.find((t) => t.toStar === star + 1) ?? null;
    }
    const defaults = [
      { toStar: 1, shards: 15, credits: 500, hpPct: 0.05, shieldPct: 0.05, damagePct: 0.04, energyGainPct: 0.03 },
      { toStar: 2, shards: 30, credits: 1000, hpPct: 0.1, shieldPct: 0.1, damagePct: 0.09, energyGainPct: 0.06 },
      { toStar: 3, shards: 50, credits: 1800, hpPct: 0.16, shieldPct: 0.16, damagePct: 0.14, energyGainPct: 0.1 },
      { toStar: 4, shards: 80, credits: 2800, hpPct: 0.23, shieldPct: 0.23, damagePct: 0.2, energyGainPct: 0.14 },
      { toStar: 5, shards: 120, credits: 4200, hpPct: 0.32, shieldPct: 0.32, damagePct: 0.28, energyGainPct: 0.2 },
    ];
    return defaults.find((t) => t.toStar === star + 1) ?? null;
  }

  private getChipCatalog(): readonly ChipDef[] {
    return this.catalog?.progression?.chips?.catalog ?? [];
  }

  private getSpareChips(): { chip: UserChipStack; keep: number; avail: number }[] {
    const equippedCounts = new Map<string, number>();
    for (const m of this.mechas) {
      if (m.chipSlot1) equippedCounts.set(m.chipSlot1, (equippedCounts.get(m.chipSlot1) ?? 0) + 1);
      if (m.chipSlot2) equippedCounts.set(m.chipSlot2, (equippedCounts.get(m.chipSlot2) ?? 0) + 1);
    }
    const result: { chip: UserChipStack; keep: number; avail: number }[] = [];
    for (const c of this.chips) {
      const keep = Math.max(1, equippedCounts.get(c.chipId) ?? 0);
      if (c.quantity > keep) {
        result.push({ chip: c, keep, avail: c.quantity - keep });
      }
    }
    return result;
  }

  private computeStatsPreview(mechaId: MechaId, level: number, star: number, chip1: string, chip2: string) {
    const def = MECHA_REGISTRY[mechaId] ?? getMechaDef(MECHA_ORDER[0]);
    const lvCfg = this.catalog?.progression?.leveling;
    const hpPerLv = lvCfg?.hpPctPerLevel ?? 0.015;
    const shPerLv = lvCfg?.shieldPctPerLevel ?? 0.012;
    const dmgPerLv = lvCfg?.damagePctPerLevel ?? 0.012;
    const spdPerLv = lvCfg?.moveSpeedPctPerLevel ?? 0.002;
    const stTiers = this.catalog?.progression?.starUp?.tiers ?? [];
    const st = stTiers.find((t) => t.toStar === star);
    const chips = this.getChipCatalog();
    const c1 = chips.find((c) => c.id === chip1);
    const c2 = chips.find((c) => c.id === chip2);

    const hpMult = 1 + (level - 1) * hpPerLv + (st?.hpPct ?? 0) + (c1?.hpPct ?? 0) + (c2?.hpPct ?? 0);
    const shMult = 1 + (level - 1) * shPerLv + (st?.shieldPct ?? 0) + (c1?.shieldPct ?? 0) + (c2?.shieldPct ?? 0);
    const dmgMult = 1 + (level - 1) * dmgPerLv + (st?.damagePct ?? 0) + (c1?.damagePct ?? 0) + (c2?.damagePct ?? 0);
    const spdMult = 1 + (level - 1) * spdPerLv + (c1?.moveSpeedPct ?? 0) + (c2?.moveSpeedPct ?? 0);
    const ultPct = 100 * (1 + (st?.energyGainPct ?? 0) + (c1?.energyGainPct ?? 0) + (c2?.energyGainPct ?? 0));

    return {
      hp: Math.round(def.stats.maxHp * hpMult),
      shield: Math.round(def.stats.maxShield * shMult),
      atk: Math.round(dmgMult * 100),
      spd: Number((def.stats.moveSpeed * spdMult).toFixed(1)),
      ult: Math.round(ultPct),
    };
  }

  private async openUpgradeDrawer(): Promise<void> {
    this.renderUpgradeDrawer();
    const applied = await this.refreshBagData();
    if (applied && !this.disposed && !this.upgradeBusy && this.activeView === 'upgrade') {
      this.renderUpgradeDrawer();
    }
  }

  private async handleLevelUp(mechaId: MechaId): Promise<void> {
    if (this.upgradeBusy || !this.user) return;
    const mutSeq = ++this.bagMutationSeq;
    const reqUserId = this.user.id;
    this.upgradeBusy = true;
    try {
      const res = await this.api.levelUpMecha(mechaId, 1);
      if (this.disposed || !this.user || this.user.id !== reqUserId || mutSeq !== this.bagMutationSeq) return;
      this.applyMechaMutation(res);
      this.showToast(`升级成功！当前 Lv.${res.mecha.level}`);
    } catch (err) {
      if (!this.disposed && this.user?.id === reqUserId) {
        this.showToast(err instanceof Error ? err.message : '升级失败', 'warn');
      }
    } finally {
      this.upgradeBusy = false;
      if (!this.disposed && this.activeView === 'upgrade') this.renderUpgradeDrawer();
    }
  }

  private async handleStarUp(mechaId: MechaId): Promise<void> {
    if (this.upgradeBusy || !this.user) return;
    const mutSeq = ++this.bagMutationSeq;
    const reqUserId = this.user.id;
    this.upgradeBusy = true;
    try {
      const res = await this.api.starUpMecha(mechaId);
      if (this.disposed || !this.user || this.user.id !== reqUserId || mutSeq !== this.bagMutationSeq) return;
      this.applyMechaMutation(res);
      this.showToast(`升星突破成功！当前 ${res.mecha.star}★`);
    } catch (err) {
      if (!this.disposed && this.user?.id === reqUserId) {
        this.showToast(err instanceof Error ? err.message : '升星失败', 'warn');
      }
    } finally {
      this.upgradeBusy = false;
      if (!this.disposed && this.activeView === 'upgrade') this.renderUpgradeDrawer();
    }
  }

  private async handleEquipChip(mechaId: MechaId, slot: 1 | 2, chipId: string): Promise<void> {
    if (this.upgradeBusy || !this.user) return;
    const mutSeq = ++this.bagMutationSeq;
    const reqUserId = this.user.id;
    this.upgradeBusy = true;
    try {
      const res = await this.api.equipChip(mechaId, slot, chipId);
      if (this.disposed || !this.user || this.user.id !== reqUserId || mutSeq !== this.bagMutationSeq) return;
      this.applyMechaMutation(res);
      this.showToast(chipId ? `槽位 ${slot} 芯片已装配！` : `槽位 ${slot} 芯片已卸下`);
    } catch (err) {
      if (!this.disposed && this.user?.id === reqUserId) {
        this.showToast(err instanceof Error ? err.message : '芯片装卸失败', 'warn');
      }
    } finally {
      this.upgradeBusy = false;
      if (!this.disposed && this.activeView === 'upgrade') this.renderUpgradeDrawer();
    }
  }

  private async handleDismantleChip(chipId: string): Promise<void> {
    if (this.upgradeBusy || !this.user) return;
    const mutSeq = ++this.bagMutationSeq;
    const reqUserId = this.user.id;
    this.upgradeBusy = true;
    try {
      const res = await this.api.dismantleChip(chipId, 1);
      if (this.disposed || !this.user || this.user.id !== reqUserId || mutSeq !== this.bagMutationSeq) return;
      this.chips = this.chips.map((c) =>
        c.chipId === res.chipId ? { ...c, quantity: res.remainingQty } : c,
      );
      this.mergeWallet(res.wallet);
      this.syncTopRail();
      this.showToast(`分解成功！获得信用点 +${res.creditsGained} · 合金 +${res.alloyGained}`);
    } catch (err) {
      if (!this.disposed && this.user?.id === reqUserId) {
        this.showToast(err instanceof Error ? err.message : '芯片分解失败', 'warn');
      }
    } finally {
      this.upgradeBusy = false;
      if (!this.disposed && this.activeView === 'upgrade') this.renderUpgradeDrawer();
    }
  }

  private applyMechaMutation(res: { mecha: UserMecha; mechas?: readonly UserMecha[]; wallet?: Wallet; chips?: readonly UserChipStack[] }): void {
    if (res.wallet) this.mergeWallet(res.wallet);
    if (res.mechas) {
      this.mechas = [...res.mechas];
    } else {
      const idx = this.mechas.findIndex((m) => m.mechaId === res.mecha.mechaId);
      if (idx >= 0) this.mechas[idx] = res.mecha;
      else this.mechas.push(res.mecha);
    }
    if (res.chips) this.chips = [...res.chips];
    this.syncTopRail();
    this.renderEquippedSummary();
    this.syncNavDots();
  }

  private renderUpgradeDrawer(): void {
    const def = MECHA_REGISTRY[this.selectedMechaId] ?? getMechaDef(MECHA_ORDER[0]);
    const owned = this.getUserMecha(def.id);
    const { body, footer } = this.makePanelShell(
      'upgrade',
      `机甲养成 · ${def.displayName}`,
      '三轴成长（Lv.1→30 / 0★→5★ / 2 槽芯片）· 所有对局 100% 全属性生效',
      'dock-right',
    );

    const lv = owned?.level ?? 1;
    const star = owned?.star ?? 0;
    const c1 = owned?.chipSlot1 ?? '';
    const c2 = owned?.chipSlot2 ?? '';

    const before = this.computeStatsPreview(def.id, lv, star, c1, c2);
    const after = this.computeStatsPreview(def.id, Math.min(30, lv + 1), star, c1, c2);

    // Before / After 属性对比斜纹微条
    const deltaBox = el('div', 'upgrade-box hub-chamfer-sm');
    deltaBox.appendChild(el('div', 'hub-panel-subtitle', `升级预览：Lv.${lv} → Lv.${Math.min(30, lv + 1)}`));
    const deltaBars = el('div', 'delta-bars');
    const rows = [
      { name: '主装甲 HP', cur: before.hp, next: after.hp, max: Math.round(def.stats.maxHp * 2.1), unit: '' },
      { name: '护盾值', cur: before.shield, next: after.shield, max: Math.round(def.stats.maxShield * 2.0), unit: '' },
      { name: '拳力系数', cur: before.atk, next: after.atk, max: 200, unit: '%' },
      { name: '推进移速', cur: before.spd, next: after.spd, max: 16, unit: '' },
      { name: '爆拳充能', cur: before.ult, next: after.ult, max: 150, unit: '%' },
    ];
    for (const r of rows) {
      const row = el('div', 'delta-row');
      row.appendChild(el('span', 'delta-name', r.name));
      const track = el('div', 'delta-track');
      const curPct = Math.min(100, (r.cur / Math.max(1, r.max)) * 100);
      const gainPct = Math.max(0, Math.min(100 - curPct, ((r.next - r.cur) / Math.max(1, r.max)) * 100));
      const curBar = el('div', 'delta-cur');
      curBar.style.width = `${curPct.toFixed(1)}%`;
      const gainBar = el('div', 'delta-gain');
      gainBar.style.left = `${curPct.toFixed(1)}%`;
      gainBar.style.width = `${gainPct.toFixed(1)}%`;
      track.append(curBar, gainBar);
      row.appendChild(track);

      const val = el('span', 'delta-val');
      const diff = Number((r.next - r.cur).toFixed(1));
      val.append(el('span', '', `${r.cur}${r.unit}`));
      if (diff > 0) {
        val.append(el('span', 'up', ` → +${diff}${r.unit}`));
      }
      row.appendChild(val);
      deltaBars.appendChild(row);
    }
    deltaBox.appendChild(deltaBars);
    body.appendChild(deltaBox);

    // 轴 1：升级 + 轴 2：升星
    const axes = el('div', 'upgrade-axes');
    const lvBox = el('div', 'upgrade-box hub-chamfer-sm');
    const lvCost = this.getNextLevelCost(lv);
    lvBox.append(
      el('strong', '', `等级强化  Lv.${lv} / 30`),
      el('span', 'hub-num hub-panel-subtitle', lvCost ? `消耗：信用点 ${lvCost.credits} · 合金 ${lvCost.alloy}` : '已达满级'),
    );
    const lvBtn = el('button', 'hub-btn hub-btn-primary hub-btn-sm hub-chamfer-sm', lvCost ? '强化 +1 级' : '已满级') as HTMLButtonElement;
    lvBtn.type = 'button';
    lvBtn.disabled =
      !owned ||
      !lvCost ||
      this.upgradeBusy ||
      this.wallet.credits < lvCost.credits ||
      this.wallet.alloy < lvCost.alloy;
    lvBtn.addEventListener('click', () => void this.handleLevelUp(def.id));
    lvBox.appendChild(lvBtn);

    const stBox = el('div', 'upgrade-box hub-chamfer-sm');
    const stSpec = this.getNextStarSpec(star);
    stBox.append(
      el('strong', '', `核心升星  ${star}★ / 5★`),
      el(
        'span',
        'hub-num hub-panel-subtitle',
        stSpec ? `碎片 ${owned?.shards ?? 0}/${stSpec.shards} · 信用点 ${stSpec.credits}` : '已达满星',
      ),
    );
    const stBtn = el('button', 'hub-btn hub-btn-primary hub-btn-sm hub-chamfer-sm', stSpec ? '升星突破' : '已满星') as HTMLButtonElement;
    stBtn.type = 'button';
    stBtn.disabled =
      !owned ||
      !stSpec ||
      this.upgradeBusy ||
      (owned?.shards ?? 0) < stSpec.shards ||
      this.wallet.credits < stSpec.credits;
    stBtn.addEventListener('click', () => void this.handleStarUp(def.id));
    stBox.appendChild(stBtn);
    axes.append(lvBox, stBox);
    body.appendChild(axes);

    // 轴 3：2 槽芯片装卸
    const chipBox = el('div', 'upgrade-box hub-chamfer-sm');
    const unlocks = this.catalog?.progression?.chips?.slotUnlockLevels ?? [1, 10];
    chipBox.appendChild(el('strong', '', '模组芯片插槽（双槽自由混搭）'));
    const slotsRow = el('div', 'chip-slots-row');
    const chipCatalog = this.getChipCatalog();
    const ownedChipIds = new Set(this.chips.filter((c) => c.quantity > 0).map((c) => c.chipId));

    for (const slot of [1, 2] as const) {
      const unlockLv = unlocks[slot - 1] ?? (slot === 1 ? 1 : 10);
      const unlocked = lv >= unlockLv;
      const curChipId = slot === 1 ? c1 : c2;
      const slotCard = el('div', `chip-slot-card hub-chamfer-sm ${curChipId ? 'filled' : ''}`);
      slotCard.appendChild(el('span', 'hub-panel-subtitle', `槽位 ${slot} · Lv.${unlockLv} 解锁`));
      if (!unlocked) {
        slotCard.appendChild(el('span', '', `升至 Lv.${unlockLv} 开启`));
      } else {
        const sel = el('select', 'hub-select') as HTMLSelectElement;
        const emptyOpt = el('option', '', '空（卸下芯片）') as HTMLOptionElement;
        emptyOpt.value = '';
        sel.appendChild(emptyOpt);
        for (const ch of chipCatalog) {
          if (ownedChipIds.size > 0 && !ownedChipIds.has(ch.id) && ch.id !== curChipId) continue;
          const opt = el('option', '', ch.name) as HTMLOptionElement;
          opt.value = ch.id;
          if (ch.id === curChipId) opt.selected = true;
          sel.appendChild(opt);
        }
        sel.value = curChipId;
        sel.disabled = !owned || this.upgradeBusy || !this.user;
        sel.addEventListener('change', () => {
          void this.handleEquipChip(def.id, slot, sel.value);
        });
        slotCard.appendChild(sel);
      }
      slotsRow.appendChild(slotCard);
    }
    chipBox.appendChild(slotsRow);

    const spareChips = this.getSpareChips();
    if (spareChips.length > 0 && this.user) {
      const dList = el('div', 'chip-dismantle-list');
      dList.appendChild(el('span', 'hub-panel-subtitle', '多余芯片可分解回收资源（自动保留已装备及至少 1 枚）：'));
      for (const { chip: sc, avail } of spareChips) {
        const meta = chipCatalog.find((c) => c.id === sc.chipId);
        const rarity = (meta?.rarity ?? 'R').toUpperCase();
        const yieldCr = rarity === 'SSR' ? 500 : rarity === 'SR' ? 200 : 80;
        const yieldAl = rarity === 'SSR' ? 90 : rarity === 'SR' ? 35 : 12;
        const rawName = meta?.name ?? sc.chipId;
        const cleanName = rawName.toUpperCase().startsWith(`${rarity} `)
          ? rawName.slice(rarity.length + 1).trim()
          : rawName;
        const row = el('div', 'chip-dismantle-row');
        row.appendChild(
          el(
            'span',
            'hub-num hub-panel-subtitle',
            `[${rarity}] ${cleanName} ×${sc.quantity}（可拆 ${avail} · +${yieldCr}信用/+${yieldAl}合金）`,
          ),
        );
        const dBtn = el('button', 'hub-btn hub-btn-sm hub-btn-ghost', '分解 +1') as HTMLButtonElement;
        dBtn.type = 'button';
        dBtn.disabled = this.upgradeBusy;
        dBtn.addEventListener('click', () => {
          void this.handleDismantleChip(sc.chipId);
        });
        row.appendChild(dBtn);
        dList.appendChild(row);
      }
      chipBox.appendChild(dList);
    }

    body.appendChild(chipBox);

    footer.appendChild(el('span', 'hub-panel-subtitle', owned ? `持有碎片：${owned.shards}` : '尚未解锁此机体'));
    const toBag = el('button', 'hub-btn hub-btn-sm', '返回卡包') as HTMLButtonElement;
    toBag.type = 'button';
    toBag.addEventListener('click', () => this.openView('bag'));
    footer.appendChild(toBag);
  }

  // ============================================================================
  // 模块 6：多榜赛季排行榜 (LeaderboardDrawer) + 吸底自身排名 myRank 条
  // ============================================================================

  private async openLeaderboardDrawer(): Promise<void> {
    const reqSeq = ++this.lbRequestSeq;
    this.lbLoading = true;
    this.lbError = '';
    this.renderLeaderboardDrawer();
    if (this.user && this.api.isServerOnline()) {
      try {
        const isStudy = isPureStudyBoard(this.lbBoard);
        if (!isStudy && this.seasons.length === 0) {
          const sr = await this.api.getSeasons();
          if (reqSeq !== this.lbRequestSeq) return;
          this.seasons = [...(sr.seasons ?? [])];
        }
        if (!isStudy && !this.lbSeasonId) {
          this.lbSeasonId = this.season?.id ?? this.seasons[0]?.id ?? '';
        }
        const data = await this.api.getLeaderboards({
          board: this.lbBoard,
          seasonId: isStudy ? undefined : (this.lbSeasonId || undefined),
          limit: 50,
        });
        if (reqSeq !== this.lbRequestSeq) return;
        this.lbData = data;
      } catch (err) {
        if (reqSeq !== this.lbRequestSeq) return;
        this.lbError = err instanceof Error ? err.message : '排行榜数据暂未上线';
      }
    }
    if (reqSeq !== this.lbRequestSeq) return;
    this.lbLoading = false;
    if (this.activeView === 'leaderboard') this.renderLeaderboardDrawer();
  }

  private resolveLeaderboardBoards(): LeaderboardBoardMeta[] {
    const merged: LeaderboardBoardMeta[] = [];
    const seen = new Set<string>();
    const serverMap = new Map<string, LeaderboardBoardMeta>();
    for (const b of this.lbData?.boards ?? []) {
      serverMap.set(b.key, b);
    }
    for (const base of DEFAULT_LB_BOARDS) {
      const fromSrv = serverMap.get(base.key);
      merged.push({
        key: base.key,
        label: fromSrv?.label || base.label,
        unit: resolveLeaderboardUnit(base.key, fromSrv?.unit ?? base.unit),
      });
      seen.add(base.key);
    }
    for (const b of this.lbData?.boards ?? []) {
      if (seen.has(b.key)) continue;
      merged.push({
        key: b.key,
        label: b.label,
        unit: resolveLeaderboardUnit(b.key, b.unit),
      });
      seen.add(b.key);
    }
    return merged;
  }

  private renderLeaderboardDrawer(): void {
    const isStudy = isPureStudyBoard(this.lbBoard);
    const isVocab = this.lbBoard === 'vocab_mastery';
    const isGrammar = this.lbBoard === 'grammar_mastery';
    const unit = resolveLeaderboardUnit(this.lbBoard);

    const { body, footer } = this.makePanelShell(
      'leaderboard',
      '赛季多榜排行',
      isStudy
        ? '纯学榜单累计掌握统计 · 不限赛季 · 零宝箱无干扰'
        : '30 天月度赛季 · 所有对局统一入榜 · 支持历史赛季归档查询',
      'wide',
    );

    const controls = el('div', 'lb-controls');
    const boards = this.resolveLeaderboardBoards();
    const tabs = el('div', 'hub-tabs');
    for (const b of boards) {
      const btn = el(
        'button',
        `hub-tab ${this.lbBoard === b.key ? 'active' : ''}`,
        b.label,
      ) as HTMLButtonElement;
      btn.type = 'button';
      btn.addEventListener('click', () => {
        if (this.lbBoard === b.key && !this.lbLoading) return;
        this.lbBoard = b.key;
        void this.openLeaderboardDrawer();
      });
      tabs.appendChild(btn);
    }
    controls.appendChild(tabs);

    if (isStudy) {
      const studyPill = el('span', 'lb-study-pill', '累计掌握 · 不限赛季（纯学无箱）');
      controls.appendChild(studyPill);
    } else {
      const seasonSel = el('select', 'hub-select') as HTMLSelectElement;
      if (this.seasons.length > 0) {
        for (const s of this.seasons) {
          const opt = el(
            'option',
            '',
            `${s.name}${s.status === 'active' ? ' (当前)' : ' (归档)'}`,
          ) as HTMLOptionElement;
          opt.value = s.id;
          if (s.id === this.lbSeasonId) opt.selected = true;
          seasonSel.appendChild(opt);
        }
      } else {
        const opt = el('option', '', this.season?.name ?? '当前赛季') as HTMLOptionElement;
        opt.value = this.season?.id ?? '';
        seasonSel.appendChild(opt);
      }
      seasonSel.addEventListener('change', () => {
        this.lbSeasonId = seasonSel.value;
        void this.openLeaderboardDrawer();
      });
      controls.appendChild(seasonSel);
    }
    body.appendChild(controls);

    if (!this.user || !this.api.isServerOnline()) {
      body.appendChild(el('div', 'hub-empty-state', '登录并连接 Go 服务端后即可查看实时赛季排行榜！'));
      return;
    }
    if (this.lbLoading) {
      body.appendChild(el('div', 'hub-empty-state', isStudy ? '正在读取学习掌握榜单...' : '正在读取赛季榜单...'));
      return;
    }
    if (this.lbError) {
      const errBox = el('div', 'hub-error-line');
      errBox.append(createIconEl('warning'), el('span', '', this.lbError));
      body.appendChild(errBox);
      return;
    }

    const entries = this.lbData?.entries ?? [];
    if (entries.length === 0) {
      body.appendChild(
        el(
          'div',
          'hub-empty-state',
          isVocab
            ? '单词量榜虚位以待，快去单词本打卡积累掌握量吧！'
            : isGrammar
            ? '语法榜虚位以待，快去挑战语法专项练习上榜吧！'
            : '本赛季榜单虚位以待，快去打响第一场铁拳对决吧！',
        ),
      );
    } else {
      // Top 3 金属徽章梯队
      const top3 = entries.slice(0, 3);
      if (top3.length > 0) {
        const podium = el('div', 'lb-podium');
        for (const e of top3) {
          const pCard = el('div', `lb-podium-card rank-${e.rank} hub-chamfer-sm`);
          const badge = el('div', 'lb-rank-badge');
          badge.append(createIconEl('medal'), el('span', '', `#${e.rank}`));
          const safeName = e.displayName.trim() || '机师';
          let podiumSubText = '';
          if (isVocab) {
            const mastered = e.vocabMastered ?? e.score ?? 0;
            const learned = e.vocabLearned ?? 0;
            const total = e.vocabTotal ?? 0;
            const due = e.vocabDue ?? 0;
            podiumSubText = `${mastered} 词 · 已学 ${learned}/${total}${due > 0 ? ` · 待复习 ${due}` : ''}`;
          } else if (isGrammar) {
            const mastered = e.grammarMastered ?? e.score ?? 0;
            const seen = e.grammarSeen ?? 0;
            const total = e.grammarTotal ?? 0;
            const correct = e.grammarCorrect ?? 0;
            podiumSubText = `${mastered} 题 · 已练 ${seen}/${total} · 累计答对 ${correct} 次`;
          } else {
            const scoreVal = this.lbBoard === 'best_streak' ? (e.bestWinStreak ?? e.score) : e.score;
            podiumSubText = `${scoreVal} ${unit} · ${e.rating} 分`;
          }
          pCard.append(
            badge,
            el('strong', '', safeName),
            el('span', 'hub-num hub-panel-subtitle', podiumSubText),
          );
          podium.appendChild(pCard);
        }
        body.appendChild(podium);
      }

      const list = el('div', 'lb-list');
      let myRowEl: HTMLElement | null = null;
      for (const e of entries) {
        const isSelf = Boolean(e.isMe || (this.user !== null && e.userId === this.user.id));
        const row = el('div', `lb-row hub-chamfer-sm ${isSelf ? 'me' : ''} ${isStudy ? 'is-study' : ''}`);
        row.appendChild(el('span', 'hub-num', `#${e.rank}`));
        row.appendChild(el('span', '', e.displayName.trim() || '机师'));
        const mDef = e.mechaId ? MECHA_REGISTRY[e.mechaId] : null;
        const mCell = el('span', '');
        const dot = el('span', 'lb-mecha-dot');
        dot.style.backgroundColor = this.resolveMechaAccent(e.mechaId as MechaId | undefined, '#94a3b8');
        mCell.append(dot, el('span', '', mDef?.displayName ?? '未知机体'));
        row.appendChild(mCell);

        if (isVocab) {
          const mastered = e.vocabMastered ?? e.score ?? 0;
          const learned = e.vocabLearned ?? 0;
          const total = e.vocabTotal ?? 0;
          const due = e.vocabDue ?? 0;
          row.appendChild(el('span', 'hub-num lb-col-rate', `已学 ${learned}/${total}`));
          const scoreWrap = el('div', 'lb-score-stack');
          const scoreCell = el('strong', 'hub-num', `${mastered} 词`);
          scoreWrap.appendChild(scoreCell);
          if (due > 0) {
            const sub = el('span', 'lb-score-sub hub-num', `待复习 ${due}`);
            scoreWrap.appendChild(sub);
            scoreWrap.title = `已掌握 ${mastered} 词 · 已学 ${learned}/${total} · 待复习 ${due}`;
          } else {
            scoreWrap.title = `已掌握 ${mastered} 词 · 已学 ${learned}/${total}`;
          }
          row.appendChild(scoreWrap);
        } else if (isGrammar) {
          const mastered = e.grammarMastered ?? e.score ?? 0;
          const seen = e.grammarSeen ?? 0;
          const total = e.grammarTotal ?? 0;
          const correct = e.grammarCorrect ?? 0;
          row.appendChild(el('span', 'hub-num lb-col-rate', `已练 ${seen}/${total}`));
          const scoreWrap = el('div', 'lb-score-stack');
          scoreWrap.appendChild(el('strong', 'hub-num', `${mastered} 题`));
          scoreWrap.appendChild(el('span', 'lb-score-sub hub-num', `累计答对 ${correct} 次`));
          scoreWrap.title = `已掌握 ${mastered} 题 · 已练 ${seen}/${total} · 累计答对 ${correct} 次`;
          row.appendChild(scoreWrap);
        } else {
          const total = Math.max(1, e.wins + e.losses);
          const wr = e.winRate !== undefined ? Math.round(e.winRate * 100) : Math.round((e.wins / total) * 100);
          row.appendChild(el('span', 'hub-num lb-col-rate', `${wr}%`));
          const scoreVal = this.lbBoard === 'best_streak' ? (e.bestWinStreak ?? e.score) : e.score;
          const scoreCell = el('strong', 'hub-num', `${scoreVal} ${unit}`);
          scoreCell.style.textAlign = 'right';
          row.appendChild(scoreCell);
        }

        list.appendChild(row);
        if (isSelf) myRowEl = row;
      }
      body.appendChild(list);

      // 吸底自身排名 myRank 条（永久锚定不遮挡）
      const selfWrap = el('div', 'lb-sticky-self');
      const me = this.lbData?.myRank;
      const selfInfo = el('div');
      if (me) {
        const gapText =
          me.gapToPrev !== undefined && me.gapToPrev !== null && me.gapToPrev > 0
            ? ` · 距 #${me.prevRank ?? (me.rank ? me.rank - 1 : '?')} 差 ${me.gapToPrev}`
            : '';
        let selfSubText = '';
        if (isVocab) {
          const mastered = me.vocabMastered ?? me.score ?? 0;
          const learned = me.vocabLearned ?? 0;
          const total = me.vocabTotal ?? 0;
          const due = me.vocabDue ?? 0;
          selfSubText = `已学 ${learned}/${total} · 掌握 ${mastered} 词${due > 0 ? ` · 待复习 ${due}` : ''}${gapText}`;
        } else if (isGrammar) {
          const mastered = me.grammarMastered ?? me.score ?? 0;
          const seen = me.grammarSeen ?? 0;
          const total = me.grammarTotal ?? 0;
          const correct = me.grammarCorrect ?? 0;
          selfSubText = `已练 ${seen}/${total} · 掌握 ${mastered} 题 · 累计答对 ${correct} 次${gapText}`;
        } else {
          const scoreVal = this.lbBoard === 'best_streak' ? (me.bestWinStreak ?? me.score) : me.score;
          selfSubText = `${me.wins}胜 ${me.losses}负 · ${scoreVal} ${unit}${gapText}`;
        }
        selfInfo.append(
          el('strong', 'hub-num', `我的排名 ${me.rank ? `#${me.rank}` : '未入榜'} · ${me.displayName.trim() || '我'}`),
          el('div', 'hub-panel-subtitle hub-num', selfSubText),
        );
      } else {
        selfInfo.appendChild(
          el(
            'span',
            'hub-panel-subtitle',
            isStudy ? '暂无学习统计，完成一次单词或语法练习即可上榜！' : '暂无本赛季战绩，完成一局即可上榜！',
          ),
        );
      }
      const locateBtn = el('button', 'hub-btn hub-btn-sm', '定位我') as HTMLButtonElement;
      locateBtn.type = 'button';
      locateBtn.appendChild(createIconEl('locate'));
      locateBtn.disabled = !myRowEl;
      locateBtn.addEventListener('click', () => {
        if (!myRowEl) return;
        myRowEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
        myRowEl.classList.remove('rank-pulse');
        void myRowEl.offsetWidth;
        myRowEl.classList.add('rank-pulse');
      });
      selfWrap.append(selfInfo, locateBtn);
      footer.appendChild(selfWrap);
    }
  }

  // ============================================================================
  // 模块 7：局域网约战房间与观战加油 (RoomsDrawer · 双方各耗 1 燃料)
  // ============================================================================

  public getActiveRoom(): RoomView | null {
    return this.activeRoom;
  }

  public getActiveRoomSide(): RoomSide | 'spectator' {
    return this.activeRoom ? this.getMySideForRoom(this.activeRoom) : 'spectator';
  }

  public openRoomsView(): void {
    this.openView('rooms');
  }

  public async sendRoomCheer(
    side: RoomSide,
  ): Promise<{ cheer: RoomCheerEvent; room: RoomView } | null> {
    const room = this.activeRoom;
    if (!room) return null;
    const res = await this.api.cheerRoom(room.code, side);
    this.mergeRoomState(res.room);
    return res;
  }

  public async startActiveRoomRematch(): Promise<RoomView | null> {
    const room = this.activeRoom;
    if (!room) return null;
    const next = await this.api.startRoomMatch(room.code);
    this.mergeRoomState(next);
    void this.refreshLobby();
    this.callbacks.onRoomStreamEvent?.({
      type: 'start',
      room: next,
      mySide: this.getMySideForRoom(next),
    });
    return next;
  }

  public async finishActiveRoomMatch(payload: {
    winnerSlot: RoomSide;
    reason: 'ko' | 'timeout';
    durationSec: number;
  }): Promise<RoomView | null> {
    const room = this.activeRoom;
    if (!room) return null;
    const next = await this.api.finishRoomMatch(room.code, payload);
    this.mergeRoomState(next);
    void this.refreshLobby();
    return next;
  }

  private getMySideForRoom(room: RoomView): RoomSide | 'spectator' {
    if (room.mySide === 'p1' || room.mySide === 'p2' || room.mySide === 'spectator') {
      return room.mySide;
    }
    const uid = this.user?.id;
    if (uid && room.host.userId === uid) return 'p1';
    if (uid && room.guest?.userId === uid) return 'p2';
    return 'spectator';
  }

  private getRoomSelectableMechaId(): MechaId {
    if (this.roomSelectedMechaId && this.getUserMecha(this.roomSelectedMechaId)) {
      return this.roomSelectedMechaId;
    }
    const eq = this.getEquippedMechaId();
    this.roomSelectedMechaId = eq;
    return eq;
  }

  private mergeRoomState(next: RoomView): void {
    const prev = this.activeRoom;
    const sameRound =
      prev !== null &&
      prev.code === next.code &&
      (prev.startedAtMs ?? 0) === (next.startedAtMs ?? 0) &&
      (prev.seed ?? 0) === (next.seed ?? 0);
    if (sameRound && prev.lastCheerSeq > next.lastCheerSeq) {
      this.activeRoom = {
        ...next,
        p1Cheers: Math.max(prev.p1Cheers, next.p1Cheers),
        p2Cheers: Math.max(prev.p2Cheers, next.p2Cheers),
        lastCheerSeq: prev.lastCheerSeq,
      };
    } else {
      this.activeRoom = next;
    }
  }

  private ensureRoomSubscription(code: string): void {
    if (!code) return;
    if (this.roomUnsubscribe && this.roomSubscribedCode === code) return;
    this.unsubscribeRoomStream();
    this.roomSubscribedCode = code;
    this.roomStreamStatus = 'connecting';
    this.roomUnsubscribe = this.api.subscribeRoomEvents(code, {
      onStatusChange: (status) => {
        if (this.disposed) return;
        this.roomStreamStatus = status;
        this.syncRoomStatusBadge();
        this.callbacks.onRoomStreamEvent?.({ type: 'status', status });
      },
      onState: (room) => {
        if (this.disposed) return;
        this.mergeRoomState(room);
        const mySide = this.getMySideForRoom(this.activeRoom ?? room);
        if (this.activeView === 'rooms') this.renderRoomsDrawer();
        this.callbacks.onRoomStreamEvent?.({
          type: 'state',
          room: this.activeRoom ?? room,
          mySide,
        });
      },
      onUpdate: (room) => {
        if (this.disposed) return;
        this.mergeRoomState(room);
        const mySide = this.getMySideForRoom(this.activeRoom ?? room);
        if (this.activeView === 'rooms') this.renderRoomsDrawer();
        this.callbacks.onRoomStreamEvent?.({
          type: 'update',
          room: this.activeRoom ?? room,
          mySide,
        });
      },
      onStart: (room) => {
        if (this.disposed) return;
        this.activeRoom = room;
        void this.refreshLobby();
        const mySide = this.getMySideForRoom(room);
        if (this.activeView === 'rooms') this.renderRoomsDrawer();
        this.callbacks.onRoomStreamEvent?.({ type: 'start', room, mySide });
      },
      onCheer: (cheer, maybeRoom) => {
        if (this.disposed) return;
        if (maybeRoom) {
          this.mergeRoomState(maybeRoom);
        } else if (this.activeRoom) {
          this.activeRoom = {
            ...this.activeRoom,
            p1Cheers: Math.max(this.activeRoom.p1Cheers, cheer.p1Cheers),
            p2Cheers: Math.max(this.activeRoom.p2Cheers, cheer.p2Cheers),
            lastCheerSeq: Math.max(this.activeRoom.lastCheerSeq, cheer.cheerSeq),
          };
        }
        const snap = this.activeRoom;
        if (snap) {
          const mySide = this.getMySideForRoom(snap);
          this.callbacks.onRoomStreamEvent?.({
            type: 'cheer',
            cheer,
            room: snap,
            mySide,
          });
        }
      },
      onFinish: (room) => {
        if (this.disposed) return;
        this.mergeRoomState(room);
        void this.refreshLobby();
        const mySide = this.getMySideForRoom(this.activeRoom ?? room);
        if (this.activeView === 'rooms') this.renderRoomsDrawer();
        this.callbacks.onRoomStreamEvent?.({
          type: 'finish',
          room: this.activeRoom ?? room,
          mySide,
        });
      },
      onClosed: (reason) => {
        if (this.disposed) return;
        this.unsubscribeRoomStream();
        this.activeRoom = null;
        this.roomError = '';
        const friendlyReason =
          reason === 'host_left'
            ? '房主已离开，房间已关闭'
            : reason === 'host_new_room'
            ? '房主已创建新房间，旧房间已关闭'
            : reason === 'idle_expired'
            ? '房间长时间未操作，已自动关闭'
            : reason === 'server_shutdown'
            ? '服务器正在重启，房间已关闭'
            : reason || '约战房间已关闭';
        this.showToast(friendlyReason, 'warn');
        this.callbacks.onRoomStreamEvent?.({ type: 'closed', reason: friendlyReason });
        if (this.activeView === 'rooms') {
          void this.refreshRoomList();
        }
      },
    });
  }

  private unsubscribeRoomStream(): void {
    if (this.roomUnsubscribe) {
      this.roomUnsubscribe();
      this.roomUnsubscribe = null;
    }
    this.roomSubscribedCode = '';
    this.roomStreamStatus = 'closed';
  }

  private teardownRoomSession(): void {
    this.unsubscribeRoomStream();
    this.activeRoom = null;
    this.roomList = [];
    this.roomListLoading = false;
    this.roomBusy = false;
    this.roomError = '';
    this.roomJoinCode = '';
    this.roomSelectedMechaId = '';
    this.roomSyncDotEl = null;
    this.roomSyncTextEl = null;
  }

  private syncRoomStatusBadge(): void {
    if (!this.roomSyncDotEl || !this.roomSyncTextEl) return;
    this.roomSyncDotEl.classList.remove('is-ok', 'is-warn', 'is-err');
    switch (this.roomStreamStatus) {
      case 'connected':
        this.roomSyncDotEl.classList.add('is-ok');
        this.roomSyncTextEl.textContent = '实时同步中';
        break;
      case 'connecting':
        this.roomSyncDotEl.classList.add('is-warn');
        this.roomSyncTextEl.textContent = '连接中';
        break;
      case 'reconnecting':
        this.roomSyncDotEl.classList.add('is-warn');
        this.roomSyncTextEl.textContent = '重连中';
        break;
      case 'closed':
      default:
        this.roomSyncDotEl.classList.add('is-err');
        this.roomSyncTextEl.textContent = '未连接';
        break;
    }
  }

  private async openRoomsDrawer(): Promise<void> {
    this.roomError = '';
    if (!this.roomSelectedMechaId) {
      this.roomSelectedMechaId = this.getEquippedMechaId();
    }
    if (this.activeRoom) {
      this.ensureRoomSubscription(this.activeRoom.code);
      this.renderRoomsDrawer();
      return;
    }
    this.renderRoomsDrawer();
    if (this.user && this.api.isServerOnline()) {
      await this.refreshRoomList();
    }
  }

  private async refreshRoomList(): Promise<void> {
    if (!this.user || !this.api.isServerOnline()) return;
    this.roomListLoading = true;
    this.roomError = '';
    if (this.activeView === 'rooms') this.renderRoomsDrawer();
    try {
      this.roomList = await this.api.listRooms();
    } catch (err) {
      this.roomError = err instanceof Error ? err.message : '暂时无法获取房间列表';
    } finally {
      this.roomListLoading = false;
      if (this.activeView === 'rooms') this.renderRoomsDrawer();
    }
  }

  private async handleCreateRoom(): Promise<void> {
    if (this.roomBusy) return;
    this.roomBusy = true;
    this.roomError = '';
    this.renderRoomsDrawer();
    try {
      const room = await this.api.createRoom(this.getRoomSelectableMechaId());
      this.activeRoom = room;
      this.ensureRoomSubscription(room.code);
      this.showToast(`房间 ${room.code} 已创建，快把房号告诉伙伴吧！`);
    } catch (err) {
      this.roomError = err instanceof Error ? err.message : '创建房间失败';
    } finally {
      this.roomBusy = false;
      if (this.activeView === 'rooms') this.renderRoomsDrawer();
    }
  }

  private async handleJoinRoom(codeInput: string): Promise<void> {
    const clean = codeInput.trim();
    if (!/^\d{4}$/.test(clean)) {
      this.roomError = '请输入 4 位数字房号';
      this.renderRoomsDrawer();
      return;
    }
    if (this.roomBusy) return;
    this.roomBusy = true;
    this.roomError = '';
    this.renderRoomsDrawer();
    try {
      const room = await this.api.joinRoom(clean, this.getRoomSelectableMechaId());
      this.activeRoom = room;
      this.ensureRoomSubscription(room.code);
      this.showToast(`已加入房间 ${room.code}`);
      if (room.status === 'fighting') {
        this.callbacks.onRoomStreamEvent?.({ type: 'start', room, mySide: this.getMySideForRoom(room) });
      }
    } catch (err) {
      this.roomError = err instanceof Error ? err.message : '加入房间失败，请核对房号';
    } finally {
      this.roomBusy = false;
      if (this.activeView === 'rooms') this.renderRoomsDrawer();
    }
  }

  private async handleLeaveRoom(): Promise<void> {
    const room = this.activeRoom;
    if (!room || this.roomBusy) return;
    this.roomBusy = true;
    this.roomError = '';
    this.renderRoomsDrawer();
    try {
      await this.api.leaveRoom(room.code);
    } catch {
      // 即使房间已过期也清理本地状态
    } finally {
      this.unsubscribeRoomStream();
      this.activeRoom = null;
      this.roomBusy = false;
      this.callbacks.onRoomStreamEvent?.({ type: 'closed', reason: '你已离开约战房间' });
      if (this.activeView === 'rooms') {
        await this.refreshRoomList();
      }
    }
  }

  private renderRoomsDrawer(): void {
    this.roomSyncDotEl = null;
    this.roomSyncTextEl = null;

    const { body, footer } = this.makePanelShell(
      'swap',
      '约战房间',
      '双方各耗 1 燃料 · 观战加油 · 不计排位',
      'wide',
    );

    if (!this.user || !this.api.isServerOnline()) {
      body.appendChild(el('div', 'hub-empty-state', '登录并连接机库服务器后即可创建或加入局域网约战房间！'));
      const backBtn = el('button', 'hub-btn hub-btn-ghost hub-btn-sm', '返回大厅') as HTMLButtonElement;
      backBtn.type = 'button';
      backBtn.addEventListener('click', () => this.openView('lobby'));
      footer.appendChild(backBtn);
      return;
    }

    const ownedMechas = this.mechas.length > 0
      ? this.mechas
      : [{ mechaId: this.getEquippedMechaId(), level: 1, star: 0, shards: 0, chipSlot1: '', chipSlot2: '', isEquipped: true }];
    const pickedMechaId = this.getRoomSelectableMechaId();

    const makeMechaSelector = (disabled: boolean, onPick: (id: MechaId) => void): HTMLElement => {
      const strip = el('div', 'room-mecha-strip');
      for (const um of ownedMechas) {
        const def = MECHA_REGISTRY[um.mechaId];
        if (!def) continue;
        const active = um.mechaId === pickedMechaId;
        const btn = el('button', `room-mecha-chip hub-chamfer-sm ${active ? 'active' : ''}`) as HTMLButtonElement;
        btn.type = 'button';
        btn.disabled = disabled;
        const accent = this.resolveMechaAccent(um.mechaId);
        btn.style.setProperty('--card-accent', accent);
        const dot = el('span', 'lb-mecha-dot');
        dot.style.backgroundColor = accent;
        btn.append(dot, el('span', 'room-mecha-chip-name', def.displayName), el('span', 'hub-num room-mecha-chip-lv', `Lv.${um.level} · ${um.star}★`));
        btn.addEventListener('click', () => onPick(um.mechaId));
        strip.appendChild(btn);
      }
      return strip;
    };

    if (this.activeRoom) {
      const room = this.activeRoom;
      const mySide = this.getMySideForRoom(room);
      const isHost = mySide === 'p1';
      const isGuest = mySide === 'p2';
      const canEditMecha = room.status !== 'fighting' && (isHost || isGuest);
      if (isHost) this.roomSelectedMechaId = room.host.mechaId;
      else if (isGuest && room.guest) this.roomSelectedMechaId = room.guest.mechaId;

      const hero = el('div', 'room-code-hero hub-chamfer-md');
      const codeCol = el('div', 'room-code-col');
      codeCol.append(
        el('div', 'hub-summary-eyebrow', 'ROOM CODE // 局域网约战房号'),
        el('div', 'room-code-digits hub-num', room.code),
      );
      const heroRight = el('div', 'room-code-meta');
      const syncPill = el('div', 'room-sync-pill');
      this.roomSyncDotEl = el('span', 'room-sync-dot');
      this.roomSyncTextEl = el('span', '', '连接中');
      syncPill.append(this.roomSyncDotEl, this.roomSyncTextEl);
      this.syncRoomStatusBadge();

      const statusLabel =
        room.status === 'fighting'
          ? room.guestLeft
            ? '激战中 · 对手已暂时离场'
            : '激战进行中'
          : room.status === 'finished'
          ? '本局已完赛'
          : room.guest
          ? '双方已就位'
          : '等待伙伴加入';
      const isFair = room.fairMode !== false;
      heroRight.append(
        syncPill,
        el('span', 'room-friendly-pill', isFair ? '公平竞技 · Lv1 0★ · 各耗 1 燃料' : '养成实战 · 各耗 1 燃料'),
        el('span', 'hub-panel-subtitle', statusLabel),
      );
      if (isHost && room.status !== 'fighting') {
        const fairToggle = el(
          'button',
          'hub-btn hub-btn-sm hub-btn-ghost room-fair-toggle',
          isFair ? '切至养成实战' : '切回公平竞技',
        ) as HTMLButtonElement;
        fairToggle.type = 'button';
        fairToggle.disabled = this.roomBusy;
        fairToggle.addEventListener('click', () => {
          if (this.roomBusy) return;
          this.roomBusy = true;
          this.roomError = '';
          this.renderRoomsDrawer();
          void this.api
            .setRoomFairMode(room.code, !isFair)
            .then((next) => {
              this.mergeRoomState(next);
            })
            .catch((err) => {
              this.roomError = err instanceof Error ? err.message : '切换竞技模式失败';
            })
            .finally(() => {
              this.roomBusy = false;
              if (this.activeView === 'rooms') this.renderRoomsDrawer();
            });
        });
        heroRight.appendChild(fairToggle);
      }
      hero.append(codeCol, heroRight);
      body.appendChild(hero);

      // P1 vs P2 对阵卡
      const grid = el('div', 'room-matchup-grid');
      const makeSlotCard = (slotLabel: string, member: RoomView['host'] | null, side: RoomSide) => {
        const card = el('div', `room-slot-card hub-chamfer-md is-${side} ${member ? '' : 'is-empty'}`);
        const head = el('div', 'room-slot-head');
        head.appendChild(el('span', 'hub-num room-slot-tag', slotLabel));
        if (member) {
          const badgeText = side === 'p1' ? '房主' : member.ready ? '已准备' : '未准备';
          const badgeCls =
            side === 'p1' ? 'is-host' : member.ready ? 'is-ready' : 'is-wait';
          head.appendChild(el('span', `room-ready-badge ${badgeCls}`, badgeText));
        }
        card.appendChild(head);
        if (!member) {
          card.append(
            el('div', 'room-slot-empty-title', '虚位以待'),
            el('div', 'hub-panel-subtitle', `把房号 ${room.code} 告诉小伙伴即可加入`),
          );
          return card;
        }
        const mDef = MECHA_REGISTRY[member.mechaId];
        const accent = this.resolveMechaAccent(member.mechaId, '#94a3b8');
        card.style.setProperty('--slot-accent', accent);
        const info = el('div', 'room-slot-mecha');
        const dot = el('span', 'room-slot-dot');
        dot.style.backgroundColor = accent;
        const nameCol = el('div', 'room-slot-names');
        const fairHint = isFair
          ? room.status === 'waiting'
            ? ' (开战拉平 Lv.1 0★)'
            : room.status === 'finished'
            ? ' (公平拉平)'
            : ''
          : '';
        nameCol.append(
          el('strong', 'room-slot-player', `${member.displayName}${mySide === side ? '（我）' : ''}`),
          el('div', 'hub-panel-subtitle hub-num', `${mDef?.displayName ?? member.mechaId} · Lv.${member.level} · ${member.star}★${fairHint}`),
        );
        info.append(dot, nameCol);
        card.appendChild(info);
        if (room.status === 'fighting' || room.status === 'finished') {
          const cheers = side === 'p1' ? room.p1Cheers : room.p2Cheers;
          card.appendChild(el('div', 'hub-num room-slot-cheer', `本局应援 ${cheers}/${room.maxCheersPerSide}`));
        }
        return card;
      };

      grid.append(
        makeSlotCard('P1 // 房主席', room.host, 'p1'),
        el('div', 'room-vs-badge hub-num', 'VS'),
        makeSlotCard('P2 // 挑战席', room.guest, 'p2'),
      );
      body.appendChild(grid);

      if (canEditMecha) {
        const switchBox = el('div', 'room-section-box hub-chamfer-sm');
        switchBox.appendChild(el('div', 'room-section-label', '切换本局出战机甲'));
        switchBox.appendChild(
          makeMechaSelector(this.roomBusy, (mechaId) => {
            if (mechaId === pickedMechaId || this.roomBusy) return;
            this.roomSelectedMechaId = mechaId;
            this.roomBusy = true;
            this.roomError = '';
            this.renderRoomsDrawer();
            void this.api
              .updateRoomMecha(room.code, mechaId)
              .then((next) => {
                this.mergeRoomState(next);
              })
              .catch((err) => {
                this.roomError = err instanceof Error ? err.message : '切换机甲失败';
              })
              .finally(() => {
                this.roomBusy = false;
                if (this.activeView === 'rooms') this.renderRoomsDrawer();
              });
          }),
        );
        body.appendChild(switchBox);
      }

      if (this.roomError) {
        const errBox = el('div', 'hub-error-line');
        errBox.append(createIconEl('warning'), el('span', '', this.roomError));
        if (this.roomError.includes('燃料')) {
          const goQuizBtn = el('button', 'hub-btn hub-btn-sm hub-btn-primary', '去做题充能') as HTMLButtonElement;
          goQuizBtn.type = 'button';
          goQuizBtn.addEventListener('click', () => this.startLobbyQuiz());
          errBox.appendChild(goQuizBtn);
        }
        body.appendChild(errBox);
      }

      const leftActs = el('div', 'room-footer-acts');
      const leaveBtn = el('button', 'hub-btn hub-btn-ghost hub-btn-sm', '离开房间') as HTMLButtonElement;
      leaveBtn.type = 'button';
      leaveBtn.disabled = this.roomBusy;
      leaveBtn.addEventListener('click', () => {
        void this.handleLeaveRoom();
      });
      leftActs.append(
        leaveBtn,
        el('span', 'hub-panel-subtitle hub-num', `我的燃料 ${this.wallet.battleFuel ?? 0}/${this.wallet.maxBattleFuel ?? 6} · 每日奖励上限 5 局`),
      );

      const rightActs = el('div', 'room-footer-acts');
      if (room.status === 'fighting') {
        const watchBtn = el('button', 'hub-btn hub-btn-primary hub-chamfer-sm', '进入观战加油') as HTMLButtonElement;
        watchBtn.type = 'button';
        watchBtn.addEventListener('click', () => {
          this.callbacks.onRoomStreamEvent?.({ type: 'start', room, mySide });
        });
        rightActs.appendChild(watchBtn);
      } else if (isHost) {
        const startBtn = el(
          'button',
          'hub-btn hub-btn-primary hub-chamfer-sm',
          room.status === 'finished' ? '再来一局' : '开始对决',
        ) as HTMLButtonElement;
        startBtn.type = 'button';
        startBtn.disabled = this.roomBusy || !room.guest;
        if (!room.guest) {
          startBtn.title = '需等待一名伙伴加入房间后方可开始';
        }
        startBtn.addEventListener('click', () => {
          if (this.roomBusy || !room.guest) return;
          this.roomBusy = true;
          this.roomError = '';
          this.renderRoomsDrawer();
          void this.api
            .startRoomMatch(room.code)
            .then((next) => {
              this.mergeRoomState(next);
              void this.refreshLobby();
              this.callbacks.onRoomStreamEvent?.({ type: 'start', room: next, mySide: this.getMySideForRoom(next) });
            })
            .catch((err) => {
              this.roomError = err instanceof Error ? err.message : '发起对决失败';
            })
            .finally(() => {
              this.roomBusy = false;
              if (this.activeView === 'rooms') this.renderRoomsDrawer();
            });
        });
        if (!room.guest) {
          rightActs.appendChild(el('span', 'hub-panel-subtitle', '等待对手加入...'));
        } else if (!room.guest.ready) {
          rightActs.appendChild(el('span', 'hub-panel-subtitle', '对手未准备，也可直接开战'));
        }
        rightActs.appendChild(startBtn);
      } else if (isGuest && room.guest) {
        const curReady = room.guest.ready;
        const readyBtn = el(
          'button',
          `hub-btn ${curReady ? '' : 'hub-btn-primary'} hub-chamfer-sm`,
          curReady ? '取消准备' : '准备',
        ) as HTMLButtonElement;
        readyBtn.type = 'button';
        readyBtn.disabled = this.roomBusy;
        readyBtn.addEventListener('click', () => {
          if (this.roomBusy) return;
          this.roomBusy = true;
          this.roomError = '';
          this.renderRoomsDrawer();
          void this.api
            .setRoomReady(room.code, !curReady)
            .then((next) => {
              this.mergeRoomState(next);
            })
            .catch((err) => {
              this.roomError = err instanceof Error ? err.message : '切换准备状态失败';
            })
            .finally(() => {
              this.roomBusy = false;
              if (this.activeView === 'rooms') this.renderRoomsDrawer();
            });
        });
        rightActs.appendChild(readyBtn);
      }

      footer.append(leftActs, rightActs);
      return;
    }

    // ---- 未入房大厅视图 ----
    const introBanner = el('div', 'room-intro-banner hub-chamfer-sm');
    introBanner.append(
      el('span', 'room-friendly-pill', '双方各耗 1 燃料 · 默认公平竞技'),
      el('span', 'hub-panel-subtitle', '满 10 充能点充 1 格燃料（易+1/中+2/难+3/数学中+3/数学难+4 · 判断题×0.75）· 默认拉平至 Lv1 0★ · 每日最多 5 局发奖励'),
    );
    body.appendChild(introBanner);

    const mechaBox = el('div', 'room-section-box hub-chamfer-sm');
    mechaBox.appendChild(el('div', 'room-section-label', '选择出战机甲'));
    mechaBox.appendChild(
      makeMechaSelector(this.roomBusy, (mechaId) => {
        this.roomSelectedMechaId = mechaId;
        this.renderRoomsDrawer();
      }),
    );
    body.appendChild(mechaBox);

    const actionRow = el('div', 'room-entry-grid');
    const createCard = el('div', 'room-entry-card hub-chamfer-sm');
    createCard.append(
      el('strong', '', '创建新房间'),
      el('span', 'hub-panel-subtitle', '生成 4 位房号，邀请小伙伴同屏/双端观战加油'),
    );
    const createBtn = el('button', 'hub-btn hub-btn-primary hub-chamfer-sm', '创建房间') as HTMLButtonElement;
    createBtn.type = 'button';
    createBtn.disabled = this.roomBusy;
    createBtn.addEventListener('click', () => {
      void this.handleCreateRoom();
    });
    createCard.appendChild(createBtn);

    const joinCard = el('div', 'room-entry-card hub-chamfer-sm');
    joinCard.append(
      el('strong', '', '输入房号加入'),
      el('span', 'hub-panel-subtitle', '输入房主屏幕显示的 4 位数字房号'),
    );
    const joinForm = el('form', 'room-join-form') as HTMLFormElement;
    const codeInput = el('input', 'hub-input room-code-input hub-num') as HTMLInputElement;
    codeInput.type = 'text';
    codeInput.inputMode = 'numeric';
    codeInput.maxLength = 4;
    codeInput.placeholder = '例如 8848';
    codeInput.value = this.roomJoinCode;
    codeInput.addEventListener('input', () => {
      const cleaned = codeInput.value.replace(/\D/g, '').slice(0, 4);
      codeInput.value = cleaned;
      this.roomJoinCode = cleaned;
    });
    const joinBtn = el('button', 'hub-btn hub-chamfer-sm', '输入房号加入') as HTMLButtonElement;
    joinBtn.type = 'submit';
    joinBtn.disabled = this.roomBusy;
    joinForm.append(codeInput, joinBtn);
    joinForm.addEventListener('submit', (e) => {
      e.preventDefault();
      void this.handleJoinRoom(this.roomJoinCode);
    });
    joinCard.appendChild(joinForm);
    actionRow.append(createCard, joinCard);
    body.appendChild(actionRow);

    if (this.roomError) {
      const errBox = el('div', 'hub-error-line');
      errBox.append(createIconEl('warning'), el('span', '', this.roomError));
      body.appendChild(errBox);
    }

    const listHead = el('div', 'room-list-head');
    listHead.appendChild(el('strong', '', '当前可加入房间'));
    const refreshBtn = el('button', 'hub-btn hub-btn-sm hub-btn-ghost') as HTMLButtonElement;
    refreshBtn.type = 'button';
    refreshBtn.disabled = this.roomListLoading;
    refreshBtn.append(createIconEl('refresh'), el('span', '', this.roomListLoading ? '刷新中...' : '刷新'));
    refreshBtn.addEventListener('click', () => {
      void this.refreshRoomList();
    });
    listHead.appendChild(refreshBtn);
    body.appendChild(listHead);

    if (this.roomListLoading && this.roomList.length === 0) {
      body.appendChild(el('div', 'hub-empty-state', '正在扫描局域网活跃房间...'));
    } else if (this.roomList.length === 0) {
      body.appendChild(el('div', 'hub-empty-state', '当前暂无开放房间，点击上方「创建房间」开启约战对决吧！'));
    } else {
      const listEl = el('div', 'room-list-grid');
      for (const r of this.roomList) {
        const card = el('div', 'room-summary-card hub-chamfer-sm');
        const hDef = MECHA_REGISTRY[r.hostMechaId];
        const left = el('div', 'room-summary-left');
        const codeTag = el('span', 'room-summary-code hub-num', r.code);
        const info = el('div', 'room-summary-info');
        const dot = el('span', 'lb-mecha-dot');
        dot.style.backgroundColor = this.resolveMechaAccent(r.hostMechaId, '#38bdf8');
        const line1 = el('div', 'room-summary-host');
        line1.append(dot, el('strong', '', r.hostName || '房主'));
        const statusText =
          r.status === 'fighting'
            ? '激战中'
            : r.status === 'finished'
            ? '刚完赛'
            : '等待中';
        const lvStr = r.hostLevel ? ` · Lv.${r.hostLevel}` : '';
        const modeLabel = r.fairMode === false ? '养成' : '公平';
        info.append(
          line1,
          el('div', 'hub-panel-subtitle hub-num', `${hDef?.displayName ?? r.hostMechaId}${lvStr} · ${modeLabel} · ${r.playerCount}/${r.maxPlayers} · ${statusText}`),
        );
        left.append(codeTag, info);

        const canJoin = r.status === 'waiting' && r.playerCount < r.maxPlayers;
        const jBtn = el(
          'button',
          `hub-btn hub-btn-sm ${canJoin ? 'hub-btn-primary' : ''}`,
          canJoin ? '加入' : r.status === 'fighting' ? '已开战' : '已满',
        ) as HTMLButtonElement;
        jBtn.type = 'button';
        jBtn.disabled = this.roomBusy || !canJoin;
        jBtn.addEventListener('click', () => {
          void this.handleJoinRoom(r.code);
        });
        card.append(left, jBtn);
        listEl.appendChild(card);
      }
      body.appendChild(listEl);
    }

    const backBtn = el('button', 'hub-btn hub-btn-ghost hub-btn-sm', '返回大厅') as HTMLButtonElement;
    backBtn.type = 'button';
    backBtn.addEventListener('click', () => this.openView('lobby'));
    footer.appendChild(backBtn);
  }

  // ============================================================================
  // 轻量设置与修改年级浮层（单层，不叠模态框）
  // ============================================================================

  private renderSettingsDrawer(): void {
    const { body, footer } = this.makePanelShell(
      'settings',
      '年级、学期与进度设置',
      '按上/下学期切换专属分册题库，按已学单元层层递进',
      'dock-right',
    );

    const gradeBox = el('div', 'upgrade-box hub-chamfer-sm');
    gradeBox.appendChild(el('strong', '', '练习年级与学期'));
    const curEff = this.gradeInfo?.effectiveGrade ?? this.user?.registeredGrade ?? 'g5';
    let selectedTerm: 'a' | 'b' = this.getEffectiveTerm();

    const rowWrap = el('div', 'hub-grade-term-row');
    const sel = el('select', 'hub-input') as HTMLSelectElement;
    this.populateGradeOptions(sel, curEff);

    const termSel = el('select', 'hub-input') as HTMLSelectElement;
    const syncTermOptionLabels = (gradeId: string): void => {
      const cntA = this.getTermQuestionCount(gradeId, 'a');
      const cntB = this.getTermQuestionCount(gradeId, 'b');
      clear(termSel);
      const optA = el('option', '', `上学期（${cntA} 题）`) as HTMLOptionElement;
      optA.value = 'a';
      const optB = el('option', '', `下学期（${cntB} 题）`) as HTMLOptionElement;
      optB.value = 'b';
      termSel.append(optA, optB);
      termSel.value = selectedTerm;
    };
    syncTermOptionLabels(sel.value || curEff);
    rowWrap.append(sel, termSel);

    const termWarnEl = el('div', 'hub-auth-hint');
    const progressWrap = el('div', 'hub-unit-progress-wrap');
    const draftProgress: Record<string, number> = { ...this.unitProgress };

    const renderUnitSelectors = (): void => {
      const gId = sel.value || curEff;
      selectedTerm = termSel.value === 'b' ? 'b' : 'a';
      const termCnt = this.getTermQuestionCount(gId, selectedTerm);
      termWarnEl.textContent =
        termCnt < 15
          ? `${this.getGradeTermLabel(gId, selectedTerm)}当前仅 ${termCnt} 题（建设中），建议寒假/预习期结合${this.getGradeTermLabel(gId, selectedTerm === 'b' ? 'a' : 'b')}一起练习。`
          : `${this.getGradeTermLabel(gId, selectedTerm)}共 ${termCnt} 题 · 出题将严格限定在当前学期与已学单元内，并按单元顺序由易到难推进。`;

      clear(progressWrap);
      const banks = this.getBanksForGradeTerm(gId, selectedTerm);
      const subOrder = ['math', 'english', 'chinese'];
      const subLabelMap = new Map<string, string>(
        (this.catalog?.quizMeta.subjects ?? [
          { id: 'math', label: '数学' },
          { id: 'english', label: '英语' },
          { id: 'chinese', label: '语文' },
        ]).map((s) => [s.id, s.label]),
      );

      // 仅对按学科拆分的分册（含 >= 2 个有序单元）展示进度滑选
      const unitBanks = banks
        .filter((b) => b.subject !== 'all' && (b.units?.length ?? 0) > 1)
        .sort((a, b) => subOrder.indexOf(a.subject) - subOrder.indexOf(b.subject));

      if (unitBanks.length === 0) {
        progressWrap.appendChild(
          el('div', 'hub-auth-hint', '该年级当前为通用示例题库，暂无需设置单元上限。'),
        );
        return;
      }

      progressWrap.appendChild(el('strong', '', '已学单元进度（层层递进，不出未学内容）'));
      for (const b of unitBanks) {
        const key = `${gId}_${selectedTerm}:${b.subject}`;
        const units = [...(b.units ?? [])].sort((x, y) => x.order - y.order);
        const field = el('div', 'hub-unit-progress-row');
        const label = el('label', '', subLabelMap.get(b.subject) ?? b.subject);
        const uSel = el('select', 'hub-input') as HTMLSelectElement;
        const allOpt = el('option', '', `全部已学（${units.length} 单元 · ${b.questionCount} 题）`) as HTMLOptionElement;
        allOpt.value = '0';
        uSel.appendChild(allOpt);
        let cumulative = 0;
        for (const u of units) {
          cumulative += u.questionCount;
          const tag = cumulative === 0 ? '暂无题' : `累计 ${cumulative} 题`;
          const opt = el('option', '', `学到第${u.order}单元：${u.label}（${tag}）`) as HTMLOptionElement;
          opt.value = String(u.order);
          uSel.appendChild(opt);
        }
        const curCap = draftProgress[key] ?? 0;
        uSel.value = units.some((u) => u.order === curCap) ? String(curCap) : '0';
        uSel.addEventListener('change', () => {
          draftProgress[key] = Number(uSel.value) || 0;
        });
        field.append(label, uSel);
        progressWrap.appendChild(field);
      }
    };

    sel.addEventListener('change', () => {
      syncTermOptionLabels(sel.value || curEff);
      renderUnitSelectors();
    });
    termSel.addEventListener('change', () => {
      renderUnitSelectors();
    });
    renderUnitSelectors();

    const crossGradeWrap = el('div', 'hub-unit-progress-wrap hub-cross-grade-wrap');
    const crossBanks = this.getCrossGradeUnitBanks();
    if (crossBanks.length > 0) {
      const subLabelMap = new Map<string, string>(
        (this.catalog?.quizMeta.subjects ?? []).map((s) => [s.id, s.label]),
      );
      crossGradeWrap.appendChild(el('strong', '', '跨年级专项进度（1000词 / 英语语法 · 纯学无奖励）'));
      for (const b of crossBanks) {
        const key = `all:${b.subject}`;
        const units = [...(b.units ?? [])].sort((x, y) => x.order - y.order);
        const field = el('div', 'hub-unit-progress-row is-cross-grade');
        const label = el('label', '', subLabelMap.get(b.subject) ?? b.label);
        const uSel = el('select', 'hub-input') as HTMLSelectElement;
        const allOpt = el('option', '', `全部关卡（${units.length} 关 · ${b.questionCount} 题）`) as HTMLOptionElement;
        allOpt.value = '0';
        uSel.appendChild(allOpt);
        for (const u of units) {
          const opt = el('option', '', `学到第 ${u.order} 关：${u.label}`) as HTMLOptionElement;
          opt.value = String(u.order);
          uSel.appendChild(opt);
        }
        const curCap = draftProgress[key] ?? 0;
        uSel.value = units.some((u) => u.order === curCap) ? String(curCap) : '0';
        uSel.addEventListener('change', () => {
          draftProgress[key] = Number(uSel.value) || 0;
        });
        field.append(label, uSel);
        crossGradeWrap.appendChild(field);
      }
    }

    const autoRow = el('label', 'hub-check-row');
    const autoChk = el('input') as HTMLInputElement;
    autoChk.type = 'checkbox';
    autoChk.checked = this.gradeInfo?.autoPromoteGrade ?? true;
    autoRow.append(autoChk, el('span', '', '每年 9 月 1 日自动升年级（升学后重置为上学期）'));
    const nextHint = this.gradeInfo?.nextPromoteAt
      ? `下次自动升年级时间：${this.gradeInfo.nextPromoteAt}`
      : '当前已启用手动/最高年级设置';
    gradeBox.append(rowWrap, termWarnEl, progressWrap);
    if (crossBanks.length > 0) {
      gradeBox.appendChild(crossGradeWrap);
    }
    gradeBox.append(autoRow, el('div', 'hub-auth-hint', nextHint));

    const saveBtn = el('button', 'hub-btn hub-btn-primary hub-btn-sm hub-chamfer-sm', '保存年级与进度') as HTMLButtonElement;
    saveBtn.type = 'button';
    saveBtn.disabled = !this.user || !this.api.isServerOnline();
    saveBtn.addEventListener('click', () => {
      void (async () => {
        try {
          const nextTerm: 'a' | 'b' = termSel.value === 'b' ? 'b' : 'a';
          const updated = await this.api.updateGrade({
            grade: sel.value,
            term: nextTerm,
            unitProgress: draftProgress,
            autoPromoteGrade: autoChk.checked,
          });
          this.applyMeResponse(updated);
          this.quizQuestion = null;
          this.quizError = '';
          this.showToast(
            `已更新为【${this.getGradeTermLabel(updated.effectiveGrade, updated.effectiveTerm ?? nextTerm)}】，下次出题按单元递进切换！`,
          );
          this.renderSettingsDrawer();
        } catch (err) {
          this.showToast(err instanceof Error ? err.message : '保存设置失败', 'error');
        }
      })();
    });
    gradeBox.appendChild(saveBtn);
    body.appendChild(gradeBox);

    const fxBox = el('div', 'upgrade-box hub-chamfer-sm');
    fxBox.appendChild(el('strong', '', '画面与声音'));
    const row = el('div', 'hub-tabs');
    const mBtn = el('button', 'hub-btn hub-btn-sm', this.muted ? '开启音效' : '静音音效') as HTMLButtonElement;
    mBtn.type = 'button';
    mBtn.addEventListener('click', () => {
      const next = this.options.onToggleMute?.();
      this.muted = typeof next === 'boolean' ? next : !this.muted;
      this.coach.setMuted(this.muted);
      this.lobbyMusic.setMuted(this.muted);
      this.syncMuteIcon();
      if (!this.muted && this.visible) this.lobbyMusic.unlockAndStart();
      this.renderSettingsDrawer();
    });
    const qBtn = el('button', 'hub-btn hub-btn-sm', this.lowFx ? '切回高画质磨砂' : '标准省电模式') as HTMLButtonElement;
    qBtn.type = 'button';
    qBtn.addEventListener('click', () => {
      const next = this.options.onToggleQuality?.();
      this.setLowFx(typeof next === 'boolean' ? next : !this.lowFx);
      this.renderSettingsDrawer();
    });
    const bgmBtn = el(
      'button',
      'hub-btn hub-btn-sm',
      this.lobbyMusic.isEnabled() ? '关闭大厅音乐' : '开启大厅音乐',
    ) as HTMLButtonElement;
    bgmBtn.type = 'button';
    bgmBtn.addEventListener('click', () => {
      this.coach.unlock();
      const next = !this.lobbyMusic.isEnabled();
      this.lobbyMusic.setEnabled(next);
      if (next && !this.muted) this.lobbyMusic.unlockAndStart();
      this.renderSettingsDrawer();
    });
    row.append(mBtn, bgmBtn, qBtn);
    fxBox.appendChild(row);
    body.appendChild(fxBox);

    // 护眼与视觉舒适度设置区
    const eyeBox = el('div', 'upgrade-box hub-chamfer-sm');
    eyeBox.appendChild(el('strong', '', '护眼与视觉主题'));

    const themeOptions: readonly {
      readonly id: HubThemeMode;
      readonly name: string;
      readonly desc: string;
      readonly dots: readonly string[];
    }[] = [
      {
        id: 'jade',
        name: '玉石青绿（推荐）',
        desc: '柔和青玉纸感，适合白天长时间答题与浏览大厅',
        dots: ['#cfe6d3', '#e4f2e6', '#0e5e56'],
      },
      {
        id: 'slate',
        name: '静夜暗蓝',
        desc: '柔和深灰蓝答题面板，适合夜间弱光学习',
        dots: ['#18232d', '#243340', '#b18ade'],
      },
      {
        id: 'cyber',
        name: '科幻深色',
        desc: '原生深海科幻霓虹风格，与 3D 舞台一致',
        dots: ['#06090e', '#101622', '#b44cff'],
      },
    ];

    const themeGrid = el('div', 'hub-theme-grid');
    for (const opt of themeOptions) {
      const cardBtn = el(
        'button',
        `hub-theme-card hub-chamfer-sm ${this.hubTheme === opt.id ? 'active' : ''}`,
      ) as HTMLButtonElement;
      cardBtn.type = 'button';
      const swatchRow = el('div', 'hub-theme-swatch-row');
      for (const hex of opt.dots) {
        const dot = el('span', 'hub-theme-dot');
        dot.style.backgroundColor = hex;
        swatchRow.appendChild(dot);
      }
      cardBtn.append(
        swatchRow,
        el('div', 'hub-theme-name', opt.name),
        el('div', 'hub-theme-desc', opt.desc),
      );
      cardBtn.addEventListener('click', () => {
        if (this.options.onSelectHubTheme) {
          this.options.onSelectHubTheme(opt.id);
        } else {
          this.hubTheme = opt.id;
          document.body.dataset.hubTheme = opt.id;
          document.body.classList.toggle('quiz-comfort-theme', opt.id === 'slate');
          this.applyMechaTheme(this.selectedMechaId);
          this.renderSettingsDrawer();
        }
        this.showToast(`已切换为「${opt.name.replace('（推荐）', '')}」主题`);
      });
      themeGrid.appendChild(cardBtn);
    }
    eyeBox.appendChild(themeGrid);

    const eyeRow = el('div', 'hub-tabs');

    const flashBtn = el(
      'button',
      `hub-btn hub-btn-sm ${this.reducedFlash ? 'hub-btn-primary' : ''}`,
      this.reducedFlash ? '降低闪光特效：开' : '降低闪光特效：关',
    ) as HTMLButtonElement;
    flashBtn.type = 'button';
    flashBtn.title = '减弱战斗黑白冲击帧、大招闪光、剧烈震屏与强辉光刺激';
    flashBtn.addEventListener('click', () => {
      const next = this.options.onToggleReducedFlash?.();
      this.reducedFlash = typeof next === 'boolean' ? next : !this.reducedFlash;
      document.body.classList.toggle('reduced-flash', this.reducedFlash);
      this.showToast(
        this.reducedFlash ? '已开启柔和特效：降低战斗闪光与黑白反转强度' : '已恢复标准战斗特效强度',
      );
      this.renderSettingsDrawer();
    });

    const reminderBtn = el(
      'button',
      `hub-btn hub-btn-sm ${this.restReminderEnabled ? 'hub-btn-primary' : ''}`,
      this.restReminderEnabled ? '20分钟远眺提醒：开' : '20分钟远眺提醒：关',
    ) as HTMLButtonElement;
    reminderBtn.type = 'button';
    reminderBtn.title = '每连续使用 20 分钟，提醒远眺 6 米外至少 20 秒';
    reminderBtn.addEventListener('click', () => {
      const next = this.options.onToggleRestReminder?.();
      this.restReminderEnabled = typeof next === 'boolean' ? next : !this.restReminderEnabled;
      this.showToast(
        this.restReminderEnabled ? '已开启每 20 分钟远眺护眼提醒' : '已关闭 20 分钟远眺提醒',
      );
      this.renderSettingsDrawer();
    });

    const restNowBtn = el('button', 'hub-btn hub-btn-sm', '立即远眺 20 秒') as HTMLButtonElement;
    restNowBtn.type = 'button';
    restNowBtn.addEventListener('click', () => {
      if (this.options.onStartEyeCareRest) {
        this.options.onStartEyeCareRest();
      } else {
        this.showToast('请抬头远眺 6 米外景物至少 20 秒，放松眼部肌肉～');
      }
    });

    eyeRow.append(flashBtn, reminderBtn, restNowBtn);
    const usedMins = this.options.getContinuousUsageMinutes?.() ?? 0;
    const eyeHint = el(
      'div',
      'hub-eyecare-status',
      `本次已连续使用约 ${usedMins} 分钟 · 遵循 20-20-20 原则：每用眼 20 分钟，远眺 6 米外至少 20 秒（3D 实战与开箱仪式保持深色光影）。`,
    );
    eyeBox.append(eyeRow, eyeHint);
    body.appendChild(eyeBox);

    footer.appendChild(el('span', 'hub-panel-subtitle', this.api.isServerOnline() ? 'Go 服务端在线' : '离线演示模式'));
    const backBtn = el('button', 'hub-btn hub-btn-sm', '返回机库') as HTMLButtonElement;
    backBtn.type = 'button';
    backBtn.addEventListener('click', () => this.openView('lobby'));
    footer.appendChild(backBtn);
  }
}
