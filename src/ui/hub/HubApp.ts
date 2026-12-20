/**
 * IRON CLASH // 铁拳对决 v6.0 — 主界面 3D 机库大厅与元循环 UI 控制器 (`src/ui/hub/HubApp.ts`)
 *
 * 完整包含 6 大模块：
 * 1. 登录 / 注册浮层（动态读取年级默认五年级 + 每年 9 月 1 日自动升年级温馨提示）
 * 2. 主界面 3D 机库大厅（中央 3D 机甲安全走廊零遮挡 + 极薄顶栏 + 升年级祝贺横幅 + 出击对决）
 * 3. 做题领奖抽屉 (QuizDrawer) + 5 题补给宝箱开箱 + 手机便捷数字键盘 + 温和思考环
 * 4. 补给抽卡抽屉 (GachaDrawer) + 零眩晕黑芯光斩揭晓演出 + 2×5 重复转碎片结果阵
 * 5. 个人卡包 (BagDrawer) + 三轴养成台 (UpgradeDrawer: Lv.1→30 / 0★→5★ / 2 槽芯片 + 前后斜纹微条)
 * 6. 多榜赛季排行榜 (LeaderboardDrawer: 胜场/败场 + 赛季切换 + Top 3 金属徽章 + 吸底自身排名)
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
  type GradeDef,
  type LeaderboardBoardMeta,
  type LeaderboardResponse,
  type LobbyResponse,
  type MatchSession,
  type PublicCatalog,
  type QuizChestItem,
  type QuizCooldownCard,
  type QuizQuestion,
  type QuizSessionState,
  type QuizSubmitResponse,
  type SeasonInfo,
  type User,
  type UserChipStack,
  type UserMecha,
  type Wallet,
} from '../../api/client';
import { MECHA_ORDER, MECHA_REGISTRY, getMechaDef, resolveMechaSkills } from '../../config/mechas';
import type { MechaId } from '../../types/game';
import './hub.css';
import { createIconEl, createMechaEmblemEl, type HubIconName } from './icons';

export type HubView = 'lobby' | 'quiz' | 'gacha' | 'bag' | 'upgrade' | 'leaderboard' | 'settings';

export interface HubAppCallbacks {
  onDeployMatch(p1MechaId: MechaId, p2MechaId: MechaId, session?: MatchSession | null): void;
  onPreviewMecha(mechaId: MechaId): void;
  onReturnToHub(): void;
}

export interface HubAppOptions {
  readonly api?: ApiClient;
  readonly initialMuted?: boolean;
  readonly initialLowFx?: boolean;
  readonly onToggleMute?: () => boolean | void;
  readonly onToggleQuality?: () => boolean | void;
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

const CHEST_META: Readonly<
  Record<string, { readonly label: string; readonly cls: string }>
> = {
  gold: { label: '黄金空投宝箱', cls: 'gold' },
  silver: { label: '白银空投宝箱', cls: 'silver' },
  bronze: { label: '青铜空投宝箱', cls: 'bronze' },
  consolation: { label: '鼓励合金补给包', cls: 'consolation' },
};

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

function formatRarityColor(rarity: string): { hex: string; rgb: string } {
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
  private readonly creditsValEl: HTMLElement;
  private readonly ticketsValEl: HTMLElement;
  private readonly alloyValEl: HTMLElement;
  private readonly muteBtn: HTMLButtonElement;
  private readonly offlineChip: HTMLElement;

  // 大厅可变节点
  private readonly rosterStrip: HTMLElement;
  private readonly summaryEyebrow: HTMLElement;
  private readonly summaryTitle: HTMLElement;
  private readonly summaryStats: HTMLElement;
  private readonly opponentSelect: HTMLSelectElement;
  private readonly deployBtn: HTMLButtonElement;
  private readonly navChestDot: HTMLElement;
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
  private readonly authAutoPromoteInput: HTMLInputElement;
  private readonly authErrorEl: HTMLElement;
  private readonly authErrorText: HTMLElement;
  private readonly authSubmitBtn: HTMLButtonElement;
  private readonly authOfflineBtn: HTMLButtonElement;

  // 数据状态
  private catalog: PublicCatalog | null = null;
  private user: User | null = null;
  private gradeInfo: EffectiveGradeInfo | null = null;
  private wallet: Wallet = { credits: 1500, alloy: 60, crystals: 0, tickets: 3 };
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
  private promoteDismissed = false;
  private guestOfflineMode = false;

  // 做题状态
  private quizSubject: string = 'all';
  private quizSession: QuizSessionState | null = null;
  private quizQuestion: QuizQuestion | null = null;
  private quizResult: QuizSubmitResponse | null = null;
  private quizChosenIdx: number | null = null;
  private quizFillText = '';
  private quizChestReveal: QuizChestItem | null = null;
  private quizCooldownCard: QuizCooldownCard | null = null;
  private quizBusy = false;
  private quizError = '';
  private quizThinkTimer: number | null = null;
  private quizLockUntilMs = 0;
  private quizNextBtn: HTMLButtonElement | null = null;
  private quizThinkRingFg: SVGCircleElement | null = null;
  private quizThinkLabel: HTMLElement | null = null;
  private quizCooldownFill: HTMLElement | null = null;
  private quizCooldownLabel: HTMLElement | null = null;

  // 抽卡状态
  private gachaPools: GachaPoolView[] = [];
  private gachaSelectedPoolId = '';
  private gachaBusy = false;
  private gachaRevealTimer: number | null = null;
  private gachaPendingItems: GachaPullItem[] | null = null;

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
    this.creditsValEl = cCredits.val;
    const cTickets = this.makeCurrencyPill('tickets', '抽卡券');
    this.ticketsValEl = cTickets.val;
    const cAlloy = this.makeCurrencyPill('alloy', '合金');
    this.alloyValEl = cAlloy.val;
    currencies.append(cCredits.el, cTickets.el, cAlloy.el);

    const topActions = el('div', 'hub-top-actions');
    this.muteBtn = el('button', 'hub-btn hub-btn-icon hub-btn-ghost') as HTMLButtonElement;
    this.muteBtn.type = 'button';
    this.muteBtn.title = '切换音效';
    this.syncMuteIcon();
    this.muteBtn.addEventListener('click', () => {
      const next = this.options.onToggleMute?.();
      this.muted = typeof next === 'boolean' ? next : !this.muted;
      this.syncMuteIcon();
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

    topActions.append(this.muteBtn, settingsBtn, logoutBtn);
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

    // ---- 2. 主大厅左右坞（中央 3D 展示走廊完全留空透传拖拽） ----
    this.lobbyGrid = el('div', 'hub-lobby-grid');

    const leftDock = el('aside', 'hub-left-dock');
    const navList = el('nav', 'hub-nav-list');
    navList.setAttribute('aria-label', '机库主导航');

    const navQuiz = this.makeNavButton('quiz', '做题领奖', '双轨充能', () => this.openView('quiz'));
    this.navChestDot = navQuiz.dot;
    const navGacha = this.makeNavButton('gacha', '补给抽卡', '40抽保底', () => this.openView('gacha'));
    const navBag = this.makeNavButton('bag', '卡包机库', '整备出战', () => this.openView('bag'));
    const navUpgrade = this.makeNavButton('upgrade', '机甲养成', '三轴强化', () => this.openView('upgrade'));
    this.navUpgradeDot = navUpgrade.dot;
    const navRank = this.makeNavButton('leaderboard', '赛季排行', '胜负多榜', () => this.openView('leaderboard'));
    navList.append(navQuiz.btn, navGacha.btn, navBag.btn, navUpgrade.btn, navRank.btn);

    this.rosterStrip = el('div', 'hub-roster-strip');
    leftDock.append(navList, this.rosterStrip);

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

    this.deployBtn = el('button', 'hub-deploy-btn') as HTMLButtonElement;
    this.deployBtn.type = 'button';
    const deployText = el('div', 'hub-deploy-text');
    deployText.append(
      el('span', 'hub-deploy-title', '出击对决'),
      el('span', 'hub-deploy-sub', 'DEPLOY // 60-90s'),
    );
    this.deployBtn.append(deployText, createIconEl('deploy'));
    this.deployBtn.addEventListener('click', () => {
      void this.handleDeploy();
    });

    deployBox.append(oppRow, this.deployBtn);
    rightDock.append(summaryCard, deployBox);
    this.lobbyGrid.append(leftDock, rightDock);

    // 底部极细 coords 栏
    this.bottomRail = el('footer', 'hub-bottom-rail');
    this.bottomRail.appendChild(el('span', '', '拖动中央舞台可 360° 欣赏机甲'));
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
        '登录你的专属雨夜停机坪。认真答题攒补给，解锁更多强力机甲，打造你的冠军流派！',
      ),
    );
    const starterBox = el('div', 'hub-auth-starter');
    starterBox.append(el('div', '', '新机师入列礼：'));
    const starterStrong = el('strong', '', '珍珠女武神 · 3 张抽卡券 · 1,500 信用点 · 60 强化合金');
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
    this.authTabLogin.addEventListener('click', () => this.setAuthMode('login'));
    this.authTabRegister = el('button', 'hub-tab', '注册新机师') as HTMLButtonElement;
    this.authTabRegister.type = 'button';
    this.authTabRegister.addEventListener('click', () => this.setAuthMode('register'));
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
    this.authGradeField.appendChild(el('label', '', '当前年级（匹配专属练习题库）'));
    this.authGradeSelect = el('select', 'hub-input') as HTMLSelectElement;
    this.authGradeField.appendChild(this.authGradeSelect);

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

    this.host.append(
      this.root,
      this.panelLayer,
      this.gachaOverlay,
      this.authOverlay,
      this.toastLayer,
      this.portraitGuard,
    );

    this.populateGradeOptions(this.authGradeSelect, 'g5');
    this.populateOpponentSelect();
    this.setAuthMode('login');
    this.applyMechaTheme(this.selectedMechaId);
    this.renderRosterStrip();
    this.renderEquippedSummary();
  }

  // ============================================================================
  // 对外生命周期接口
  // ============================================================================

  /** 启动大厅：探测服务端 `/api/health`、拉取目录并尝试恢复登录态 */
  public async init(): Promise<void> {
    this.show();
    const health = await this.api.probeHealth();
    if (!health) {
      this.offlineChip.hidden = false;
      this.setAuthError('暂未连上机库服务器，可先点击下方体验本地演示对决');
      this.authOverlay.classList.remove('hidden');
      return;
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
    if (this.user || this.guestOfflineMode) {
      this.authOverlay.classList.add('hidden');
      this.openView(this.activeView);
    } else {
      this.authOverlay.classList.remove('hidden');
    }
  }

  public hide(): void {
    this.visible = false;
    this.clearQuizTimers();
    this.clearGachaTimers();
    this.root.classList.add('hidden');
    this.panelLayer.classList.add('hidden');
    this.gachaOverlay.classList.add('hidden');
    this.authOverlay.classList.add('hidden');
  }

  public setMuted(muted: boolean): void {
    this.muted = muted;
    this.syncMuteIcon();
  }

  public setLowFx(lowFx: boolean): void {
    this.lowFx = lowFx;
    this.root.classList.toggle('low-fx', lowFx);
  }

  public notifyToast(message: string, variant: 'info' | 'warn' | 'error' = 'info'): void {
    this.showToast(message, variant);
  }

  public getActiveMechaId(): MechaId {
    return this.getEquippedMechaId();
  }

  public applyCatalog(catalog: PublicCatalog): void {
    this.catalog = catalog;
    const defaultGrade = catalog.quizMeta?.defaultGrade || 'g5';
    this.populateGradeOptions(this.authGradeSelect, defaultGrade);
    this.populateOpponentSelect();
    if (catalog.gachaPools?.pools?.length) {
      this.gachaPools = catalog.gachaPools.pools.map((p) => ({ ...p }));
      if (!this.gachaSelectedPoolId) {
        this.gachaSelectedPoolId = this.gachaPools[0].id;
      }
    }
  }

  public async refreshLobby(): Promise<void> {
    if (!this.api.isServerOnline() || !this.user) return;
    try {
      const lobby = await this.api.getLobby();
      this.lobby = lobby;
      this.user = lobby.user;
      this.gradeInfo = lobby.gradeInfo;
      this.wallet = lobby.wallet;
      this.mechas = [...lobby.mechas];
      this.season = lobby.season;
      const equipped = lobby.equippedMecha ?? this.mechas.find((m) => m.isEquipped) ?? this.mechas[0];
      if (equipped) {
        this.selectedMechaId = equipped.mechaId;
      }
      this.syncTopRail();
      this.applyMechaTheme(this.selectedMechaId);
      this.renderRosterStrip();
      this.renderEquippedSummary();
      this.syncNavDots();
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        this.user = null;
        this.authOverlay.classList.remove('hidden');
        return;
      }
      // /api/lobby 尚未上线时回退使用 /api/auth/me 数据保证界面正常可用
      try {
        const me = await this.api.getMe();
        this.applyMeResponse(me);
      } catch {
        // 静默保持当前内存快照
      }
    }
  }

  public openView(view: HubView): void {
    this.activeView = view;
    this.clearQuizTimers();
    if (view === 'lobby') {
      this.panelLayer.classList.add('hidden');
      this.panelLayer.classList.remove('centered');
      clear(this.panelLayer);
      this.lobbyGrid.classList.remove('hidden');
      this.bottomRail.classList.remove('hidden');
      this.syncTopRail();
      this.renderRosterStrip();
      this.renderEquippedSummary();
      return;
    }

    this.lobbyGrid.classList.add('hidden');
    this.bottomRail.classList.add('hidden');
    this.panelLayer.classList.remove('hidden');
    this.panelLayer.classList.toggle('centered', view === 'quiz' || view === 'gacha' || view === 'leaderboard' || view === 'settings');

    switch (view) {
      case 'quiz':
        void this.openQuizDrawer();
        break;
      case 'gacha':
        void this.openGachaDrawer();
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
      case 'settings':
        this.renderSettingsDrawer();
        break;
    }
  }

  public dispose(): void {
    this.disposed = true;
    this.clearQuizTimers();
    this.clearGachaTimers();
    for (const id of this.toastTimers) {
      window.clearTimeout(id);
    }
    this.toastTimers.clear();
    this.root.remove();
    this.panelLayer.remove();
    this.gachaOverlay.remove();
    this.authOverlay.remove();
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
    btn.addEventListener('click', onClick);
    return { btn, dot };
  }

  private makePanelShell(
    icon: HubIconName,
    title: string,
    subtitle: string,
    extraSheetClass = '',
  ): { sheet: HTMLElement; body: HTMLElement; footer: HTMLElement; headerRight: HTMLElement } {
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

  private getGrades(): readonly GradeDef[] {
    const list = this.catalog?.quizMeta?.grades?.filter((g) => g.enabled) ?? [];
    return list.length > 0 ? list : DEFAULT_GRADES;
  }

  private getGradeLabel(gradeId: string): string {
    return this.getGrades().find((g) => g.id === gradeId)?.label ?? gradeId;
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

  private applyMechaTheme(mechaId: MechaId): void {
    const def = MECHA_REGISTRY[mechaId] ?? getMechaDef(MECHA_ORDER[0]);
    const t = def.themeCss;
    this.root.dataset.mecha = def.id;
    const targets = [this.root, this.panelLayer, this.gachaOverlay, this.authOverlay, this.toastLayer];
    for (const node of targets) {
      node.style.setProperty('--mecha-accent', t.accent);
      node.style.setProperty('--mecha-accent-rgb', t.accentRgb);
      node.style.setProperty('--mecha-accent-soft', `rgba(${t.accentRgb}, 0.16)`);
      node.style.setProperty('--mecha-accent-border', `rgba(${t.accentRgb}, 0.54)`);
      node.style.setProperty('--mecha-accent-deep', t.deep);
    }
  }

  private getUserMecha(id: MechaId): UserMecha | undefined {
    return this.mechas.find((m) => m.mechaId === id);
  }

  private getEquippedMechaId(): MechaId {
    return this.mechas.find((m) => m.isEquipped)?.mechaId ?? this.selectedMechaId ?? MECHA_ORDER[0];
  }

  private syncTopRail(): void {
    this.pilotNameEl.textContent = this.user?.displayName ?? (this.guestOfflineMode ? '演示机师' : '未登录');
    const effGrade = this.gradeInfo?.effectiveGrade ?? this.user?.registeredGrade ?? 'g5';
    this.gradeChipText.textContent = this.getGradeLabel(effGrade);
    this.seasonTextEl.textContent = formatSeasonRemaining(this.season);
    this.creditsValEl.textContent = formatNum(this.wallet.credits);
    this.ticketsValEl.textContent = formatNum(this.wallet.tickets);
    this.alloyValEl.textContent = formatNum(this.wallet.alloy);

    if (this.gradeInfo && this.gradeInfo.promotedCount > 0 && !this.promoteDismissed) {
      this.promoteText.textContent = `新学年快乐！系统已为你自动升至【${this.getGradeLabel(this.gradeInfo.effectiveGrade)}】，题库已同步升级啦，加油！`;
      this.promoteBanner.classList.remove('hidden');
    } else {
      this.promoteBanner.classList.add('hidden');
    }
  }

  private syncNavDots(): void {
    const chestCount = this.quizSession?.unopenedChests
      ? this.quizSession.unopenedChests.length
      : (this.lobby?.unopenedChests ?? 0);
    this.navChestDot.hidden = chestCount <= 0;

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

  private renderRosterStrip(): void {
    clear(this.rosterStrip);
    for (const id of MECHA_ORDER) {
      const def = MECHA_REGISTRY[id];
      if (!def) continue;
      const owned = this.getUserMecha(id);
      const isSelected = this.selectedMechaId === id;
      const card = el(
        'button',
        `hub-roster-card hub-chamfer-sm ${isSelected ? 'active' : ''} ${owned ? '' : 'locked'}`,
      ) as HTMLButtonElement;
      card.type = 'button';
      card.style.setProperty('--card-accent', def.themeCss.accent);
      card.appendChild(createMechaEmblemEl(id));
      const meta = el('div', 'hub-roster-meta');
      meta.appendChild(el('span', 'hub-roster-name', def.displayName));
      const subText = owned
        ? `Lv.${owned.level} · ${owned.star}★${owned.isEquipped ? ' · 出战' : ''}`
        : this.guestOfflineMode
        ? '演示可试玩'
        : '未解锁';
      meta.appendChild(el('span', 'hub-roster-sub', subText));
      card.appendChild(meta);
      if (!owned && !this.guestOfflineMode) {
        const lockEl = createIconEl('lock');
        lockEl.style.width = '14px';
        lockEl.style.height = '14px';
        card.appendChild(lockEl);
      }
      card.addEventListener('click', () => {
        this.selectedMechaId = id;
        this.applyMechaTheme(id);
        this.callbacks.onPreviewMecha(id);
        this.renderRosterStrip();
        this.renderEquippedSummary();
      });
      this.rosterStrip.appendChild(card);
    }
  }

  private renderEquippedSummary(): void {
    const def = MECHA_REGISTRY[this.selectedMechaId] ?? getMechaDef(MECHA_ORDER[0]);
    const owned = this.getUserMecha(def.id);
    this.summaryEyebrow.textContent = owned?.isEquipped
      ? `DEPLOYED // ${def.codename}`
      : `PREVIEW // ${def.codename}`;
    this.summaryTitle.textContent = def.displayName;
    const stats = this.lobby?.seasonStats;
    const wl = stats ? `${stats.wins}胜 ${stats.losses}负` : def.roleSummary.split(' · ')[0];
    const lvText = owned ? `Lv.${owned.level} · ${owned.star}★` : '未拥有';
    this.summaryStats.textContent = `${lvText} · ${wl}`;
  }

  // ============================================================================
  // 模块 1：登录 / 注册
  // ============================================================================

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
          autoPromoteGrade: this.authAutoPromoteInput.checked,
        });
        this.user = res.user;
        this.gradeInfo = res.gradeInfo;
        this.wallet = res.wallet;
        this.mechas = [...res.mechas];
        this.guestOfflineMode = false;
        this.offlineChip.hidden = true;
        this.showToast(`欢迎入列，${res.user.displayName}！初始补给已到账`, 'info');
      } else {
        const res = await this.api.login({ username, password });
        this.user = res.user;
        this.gradeInfo = res.gradeInfo;
        this.wallet = res.wallet;
        this.mechas = [...res.mechas];
        this.guestOfflineMode = false;
        this.offlineChip.hidden = true;
        this.showToast(`欢迎回来，${res.user.displayName}！`);
      }

      this.authOverlay.classList.add('hidden');
      this.promoteDismissed = false;
      this.syncTopRail();
      this.renderRosterStrip();
      this.renderEquippedSummary();
      await this.refreshLobby();
      this.openView('lobby');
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
      gradeAnchorYear: me.gradeAnchorYear,
      autoPromoteGrade: me.autoPromoteGrade,
      promotedCount: me.promotedCount,
      nextPromoteAt: me.nextPromoteAt,
    };
    this.wallet = me.wallet;
    this.mechas = [...me.mechas];
    const eq = this.mechas.find((m) => m.isEquipped) ?? this.mechas[0];
    if (eq) this.selectedMechaId = eq.mechaId;
    if (me.grades?.length) {
      this.populateGradeOptions(this.authGradeSelect, me.effectiveGrade);
    }
    this.syncTopRail();
    this.applyMechaTheme(this.selectedMechaId);
    this.renderRosterStrip();
    this.renderEquippedSummary();
    this.syncNavDots();
  }

  private async handleLogout(): Promise<void> {
    if (this.user) {
      try {
        await this.api.logout();
      } catch {
        // 即使登出请求失败也清理本地视图状态
      }
    }
    this.user = null;
    this.guestOfflineMode = false;
    this.mechas = [];
    this.chips = [];
    this.lobby = null;
    this.authPasswordInput.value = '';
    this.openView('lobby');
    this.authOverlay.classList.remove('hidden');
  }

  private async handleDeploy(): Promise<void> {
    const p1 = this.getEquippedMechaId();
    const pool = MECHA_ORDER.filter((id) => id !== p1);
    const p2: MechaId =
      this.opponentMechaId !== 'random' && MECHA_REGISTRY[this.opponentMechaId]
        ? this.opponentMechaId
        : pool[Math.floor(Math.random() * pool.length)] ?? MECHA_ORDER[1];

    if (!this.user || !this.api.isServerOnline()) {
      this.callbacks.onDeployMatch(p1, p2, null);
      return;
    }

    this.deployBtn.disabled = true;
    try {
      const session = await this.api.startMatch({ p1MechaId: p1, p2MechaId: p2 });
      this.callbacks.onDeployMatch(session.p1MechaId || p1, session.p2MechaId || p2, session);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '匹配接口暂未响应，已切换本地对决';
      this.showToast(msg, 'warn');
      this.callbacks.onDeployMatch(p1, p2, null);
    } finally {
      this.deployBtn.disabled = false;
    }
  }

  // ============================================================================
  // 模块 3：做题领奖抽屉 (QuizDrawer) + 5 题补给宝箱开箱
  // ============================================================================

  private clearQuizTimers(): void {
    if (this.quizThinkTimer !== null) {
      window.clearInterval(this.quizThinkTimer);
      this.quizThinkTimer = null;
    }
  }

  private async openQuizDrawer(): Promise<void> {
    this.quizError = '';
    if (!this.user || !this.api.isServerOnline()) {
      this.renderQuizDrawer();
      return;
    }
    this.quizBusy = true;
    this.renderQuizDrawer();
    try {
      this.quizSession = await this.api.getQuizState();
      if (!this.quizQuestion && !(this.quizSession.cooldownUntilMs > Date.now())) {
        await this.fetchNextQuestion(false);
      }
    } catch (err) {
      this.quizError = err instanceof Error ? err.message : '做题服务暂时不可用，请稍后再试';
    } finally {
      this.quizBusy = false;
      this.renderQuizDrawer();
    }
  }

  private async fetchNextQuestion(rerender = true): Promise<void> {
    this.clearQuizTimers();
    this.quizBusy = true;
    this.quizError = '';
    this.quizResult = null;
    this.quizChosenIdx = null;
    this.quizFillText = '';
    this.quizCooldownCard = null;
    this.quizLockUntilMs = 0;
    if (rerender) this.renderQuizDrawer();

    try {
      const q = await this.api.nextQuizQuestion(this.quizSubject);
      this.quizQuestion = q;
      this.quizSession = q.session;
      this.startQuizTicker();
    } catch (err) {
      if (err instanceof ApiError && err.status === 429) {
        const retryMs = err.retryAfterMs ?? 10000;
        if (this.quizSession) {
          this.quizSession = {
            ...this.quizSession,
            cooldownUntilMs: Date.now() + retryMs,
          };
        }
        this.quizError = '';
        this.startQuizTicker();
      } else {
        this.quizError = err instanceof Error ? err.message : '暂时拉取不到题目，请稍后再试';
      }
    } finally {
      this.quizBusy = false;
      if (rerender && this.activeView === 'quiz') this.renderQuizDrawer();
    }
  }

  private async submitQuiz(): Promise<void> {
    if (!this.quizQuestion || this.quizResult || this.quizBusy) return;
    const q = this.quizQuestion;
    if (q.questionType === 'choice' && this.quizChosenIdx === null) {
      this.showToast('先选一个你认为最对的答案再提交哦~', 'warn');
      return;
    }
    if (q.questionType === 'fill_number' && !this.quizFillText.trim()) {
      this.showToast('请输入计算结果再提交哦~', 'warn');
      return;
    }

    this.quizBusy = true;
    this.quizError = '';
    this.renderQuizDrawer();
    try {
      const res = await this.api.submitQuizAnswer({
        instanceId: q.instanceId,
        chosenIndex: q.questionType === 'choice' ? this.quizChosenIdx ?? undefined : undefined,
        answerText: q.questionType === 'fill_number' ? this.quizFillText.trim() : undefined,
      });
      this.quizResult = res;
      this.quizSession = res.session;
      this.wallet = res.wallet;
      this.syncTopRail();
      this.syncNavDots();
      if (res.chestReward) {
        this.quizChestReveal = res.chestReward;
      }
      if (res.cooldownCard) {
        this.quizCooldownCard = res.cooldownCard;
      }
      this.quizLockUntilMs = res.explanationLockMs > 0 ? Date.now() + res.explanationLockMs : 0;
      this.startQuizTicker();
    } catch (err) {
      this.quizError = err instanceof Error ? err.message : '提交失败，请重试';
    } finally {
      this.quizBusy = false;
      if (this.activeView === 'quiz') this.renderQuizDrawer();
    }
  }

  private async handleOpenChest(chestId?: number): Promise<void> {
    if (this.quizBusy) return;
    this.quizBusy = true;
    this.renderQuizDrawer();
    try {
      const res = await this.api.openQuizChest(chestId);
      this.quizChestReveal = res.chest;
      this.wallet = res.wallet;
      if (res.session) this.quizSession = res.session;
      this.syncTopRail();
      this.syncNavDots();
      this.showToast('补给宝箱已开启，奖励已放进仓库！');
    } catch (err) {
      this.showToast(err instanceof Error ? err.message : '宝箱暂不可开启', 'warn');
    } finally {
      this.quizBusy = false;
      if (this.activeView === 'quiz') this.renderQuizDrawer();
    }
  }

  private startQuizTicker(): void {
    this.clearQuizTimers();
    const update = (): void => {
      if (this.disposed || this.activeView !== 'quiz') {
        this.clearQuizTimers();
        return;
      }
      const now = Date.now();
      // 温和思考环（仅提示先读题，绝不催促扣分）
      if (this.quizQuestion && !this.quizResult && this.quizThinkRingFg && this.quizThinkLabel) {
        const minMs = Math.max(1000, this.quizQuestion.minThinkMs || 2500);
        const elapsed = Math.max(0, now - this.quizQuestion.issuedAtMs);
        const ratio = Math.min(1, elapsed / minMs);
        const circ = 2 * Math.PI * 11;
        this.quizThinkRingFg.style.strokeDasharray = `${circ}`;
        this.quizThinkRingFg.style.strokeDashoffset = `${circ * (1 - ratio)}`;
        if (ratio >= 1) {
          this.quizThinkLabel.textContent = '可以作答啦';
          this.quizThinkRingFg.style.stroke = '#34d399';
        } else {
          const left = ((minMs - elapsed) / 1000).toFixed(1);
          this.quizThinkLabel.textContent = `先读题 ${left}s`;
          this.quizThinkRingFg.style.stroke = '#fbbf24';
        }
      }

      // L2 阅读解析倒计时锁
      if (this.quizNextBtn && this.quizLockUntilMs > 0) {
        const left = this.quizLockUntilMs - now;
        if (left > 0) {
          this.quizNextBtn.disabled = true;
          this.quizNextBtn.textContent = `仔细读完解析再出发 (${Math.ceil(left / 1000)}s)...`;
        } else {
          this.quizLockUntilMs = 0;
          this.quizNextBtn.disabled = false;
          this.quizNextBtn.textContent = '下一题';
        }
      }

      // L4 冷静期阅读条
      const cdUntil = this.quizSession?.cooldownUntilMs ?? 0;
      if (this.quizCooldownFill && this.quizCooldownLabel && cdUntil > 0) {
        const lockMs = this.quizCooldownCard?.lockMs ?? 10000;
        const left = Math.max(0, cdUntil - now);
        const pct = Math.max(0, Math.min(100, (1 - left / lockMs) * 100));
        this.quizCooldownFill.style.width = `${pct.toFixed(1)}%`;
        this.quizCooldownLabel.textContent =
          left > 0
            ? `休息充能中 ${Math.ceil(left / 1000)}s，看看小口诀吧~`
            : '充好电啦，点下面换道顺手题试试！';
        if (left === 0 && this.quizNextBtn) {
          this.quizNextBtn.disabled = false;
          this.quizNextBtn.textContent = '充好电啦，继续挑战！';
        }
      }
    };
    update();
    this.quizThinkTimer = window.setInterval(update, 160);
  }

  private renderQuizDrawer(): void {
    const gradeLabel = this.getGradeLabel(this.gradeInfo?.effectiveGrade ?? 'g5');
    const { body, footer } = this.makePanelShell(
      'quiz',
      '做题领奖 · 双轨充能',
      `${gradeLabel}专属题库 · 认真思考拿满分宝箱`,
      'wide',
    );

    if (!this.user || !this.api.isServerOnline()) {
      body.appendChild(
        el('div', 'hub-empty-state', '登录并连接 Go 服务端后即可开启做题领奖与 5 题补给宝箱！'),
      );
      return;
    }

    // 科目筛选
    const tabs = el('div', 'hub-tabs');
    const subjects = [
      { id: 'all', label: '全部学科' },
      { id: 'math', label: '数学' },
      { id: 'chinese', label: '语文' },
      { id: 'english', label: '英语' },
    ];
    for (const s of subjects) {
      const btn = el('button', `hub-tab ${this.quizSubject === s.id ? 'active' : ''}`, s.label) as HTMLButtonElement;
      btn.type = 'button';
      btn.addEventListener('click', () => {
        this.quizSubject = s.id;
        void this.fetchNextQuestion(true);
      });
      tabs.appendChild(btn);
    }
    body.appendChild(tabs);

    // 每日 30 题护眼进度条 & 连对徽章
    const sess = this.quizSession;
    const dailyCount = sess?.dailyAnsweredCount ?? 0;
    const dailyFull = sess?.dailyFullLimit ?? 30;
    const statusStrip = el('div', 'quiz-status-strip');
    const eyeWrap = el('div', 'quiz-eyecare-bar-wrap');
    const eyeLabel = el('div', 'quiz-eyecare-label');
    eyeLabel.append(
      el('span', '', `今日高效练习（护眼全额）`),
      el('span', 'hub-num', `${dailyCount} / ${dailyFull} 题`),
    );
    const eyeTrack = el('div', 'quiz-progress-track');
    const eyeFill = el('div', 'quiz-progress-fill');
    eyeFill.style.width = `${Math.min(100, (dailyCount / Math.max(1, dailyFull)) * 100).toFixed(1)}%`;
    eyeTrack.appendChild(eyeFill);
    eyeWrap.append(eyeLabel, eyeTrack);
    statusStrip.append(
      eyeWrap,
      el('span', 'quiz-tag hub-num', `连对 ${sess?.streak ?? 0}`),
      el('span', 'quiz-tag hub-num', `收益 ×${sess?.dailyRewardMultiplier ?? 1}`),
    );
    body.appendChild(statusStrip);

    // 每日满 30 题温柔提醒
    if (dailyCount >= dailyFull) {
      const eyeReminder = el(
        'div',
        'quiz-notice-bar',
        `今日 ${dailyFull} 题高效充能已完成！太厉害啦，快去看看机甲对决并让眼睛休息远眺 20 秒吧~`,
      );
      body.appendChild(eyeReminder);
    }

    // L5 专注充能模式温和提醒（零指责词）
    if (sess?.focusMode) {
      const focusBar = el(
        'div',
        'quiz-notice-bar',
        `已进入专注充能模式 · 静心连续答对 2 题就能恢复全部奖励哦（${sess.focusRecoveryStreak ?? 0}/2）`,
      );
      body.appendChild(focusBar);
    }

    // 5 题补给宝箱进度条 + 待开宝箱按钮
    const chestBar = el('div', 'quiz-chest-bar');
    chestBar.appendChild(createIconEl('chest'));
    const chestSlots = el('div', 'quiz-chest-slots');
    const roundSize = sess?.roundSize ?? 5;
    const rawSlots = sess?.roundSlots ?? [];
    for (let i = 0; i < roundSize; i++) {
      const st = rawSlots[i] ?? 'pending';
      chestSlots.appendChild(el('div', `quiz-slot ${st}`));
    }
    chestBar.append(
      chestSlots,
      el('span', 'hub-num', `${sess?.roundProgress ?? 0}/${roundSize}`),
    );
    const unopened = sess?.unopenedChests ?? [];
    if (unopened.length > 0) {
      const openBtn = el('button', 'hub-btn hub-btn-primary hub-btn-sm', `开宝箱 (${unopened.length})`) as HTMLButtonElement;
      openBtn.type = 'button';
      openBtn.addEventListener('click', () => {
        void this.handleOpenChest(unopened[0].id);
      });
      chestBar.appendChild(openBtn);
    }
    body.appendChild(chestBar);

    // 宝箱开箱揭晓卡
    if (this.quizChestReveal) {
      const c = this.quizChestReveal;
      const meta = CHEST_META[c.tier] ?? CHEST_META.consolation;
      const reveal = el('div', `quiz-chest-reveal ${meta.cls} hub-chamfer-sm`);
      const left = el('div');
      left.append(
        el('div', 'hub-panel-title', c.label || meta.label),
        el(
          'div',
          'hub-num',
          `首答 ${c.firstTryCorrect}/5 · 信用点 +${c.credits} · 合金 +${c.alloy}${c.tickets > 0 ? ` · 抽卡券 +${c.tickets}` : ''}${c.bonusChipId ? ` · 惊喜芯片!` : ''}`,
        ),
      );
      if (c.message) left.appendChild(el('div', 'hub-panel-subtitle', c.message));
      const actionBtn =
        !c.opened && c.id !== undefined
          ? (el('button', 'hub-btn hub-btn-primary hub-btn-sm', '立即开箱') as HTMLButtonElement)
          : (el('button', 'hub-btn hub-btn-sm', '收下') as HTMLButtonElement);
      actionBtn.type = 'button';
      actionBtn.addEventListener('click', () => {
        if (!c.opened && c.id !== undefined) {
          void this.handleOpenChest(c.id);
        } else {
          this.quizChestReveal = null;
          this.renderQuizDrawer();
        }
      });
      reveal.append(left, actionBtn);
      body.appendChild(reveal);
    }

    if (this.quizError) {
      const errBox = el('div', 'hub-error-line');
      errBox.append(createIconEl('warning'), el('span', '', this.quizError));
      body.appendChild(errBox);
    }

    // L4 冷静期阅读卡
    const inCooldown = (sess?.cooldownUntilMs ?? 0) > Date.now();
    this.quizCooldownFill = null;
    this.quizCooldownLabel = null;
    if (inCooldown || this.quizCooldownCard) {
      const cdCard = el('div', 'quiz-cooldown-card hub-chamfer-sm');
      cdCard.appendChild(
        el('div', 'hub-panel-title', this.quizCooldownCard?.tipTitle || '机甲维护小课堂'),
      );
      cdCard.appendChild(
        el(
          'div',
          '',
          this.quizCooldownCard?.tipBody ||
            '连续遇到小难题啦！深呼吸放慢节奏，马上为你换一道更顺手的题目~',
        ),
      );
      const track = el('div', 'quiz-progress-track');
      this.quizCooldownFill = el('div', 'quiz-progress-fill');
      this.quizCooldownFill.style.background = '#38bdf8';
      track.appendChild(this.quizCooldownFill);
      this.quizCooldownLabel = el('div', 'hub-panel-subtitle', '休息充能中...');
      cdCard.append(track, this.quizCooldownLabel);
      body.appendChild(cdCard);
    }

    // 当前题目卡片
    this.quizThinkRingFg = null;
    this.quizThinkLabel = null;
    this.quizNextBtn = null;

    if (this.quizQuestion) {
      const q = this.quizQuestion;
      const card = el('div', 'quiz-question-card hub-chamfer-md');
      const metaRow = el('div', 'quiz-meta-row');
      const tags = el('div', 'quiz-tags');
      tags.append(
        el('span', 'quiz-tag', q.curriculumTag || q.subject),
        el('span', 'quiz-tag', q.knowledgeTag || q.difficulty),
      );
      if (q.isRetry) tags.appendChild(el('span', 'quiz-tag retry', '温故小挑战'));
      metaRow.appendChild(tags);

      // 温和思考环 SVG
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
      this.quizThinkLabel = el('span', 'hub-num', '先读题');
      ringWrap.append(ringSvg, this.quizThinkLabel);
      metaRow.appendChild(ringWrap);
      card.appendChild(metaRow);

      card.appendChild(el('div', 'quiz-stem', q.stem));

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
          btn.append(el('span', 'quiz-opt-idx', letters[idx] ?? String(idx + 1)), el('span', '', optText));
          btn.addEventListener('click', () => {
            if (this.quizResult || this.quizBusy) return;
            this.quizChosenIdx = idx;
            this.renderQuizDrawer();
          });
          grid.appendChild(btn);
        });
        card.appendChild(grid);
      } else {
        const fillArea = el('div', 'quiz-fill-area');
        const row = el('div', 'quiz-fill-row');
        const input = el('input', 'hub-input hub-num') as HTMLInputElement;
        input.type = 'text';
        input.inputMode = 'decimal';
        input.value = this.quizFillText;
        input.placeholder = q.inputHint || '输入数字或分数，如 12.5 或 3/4';
        input.disabled = !!this.quizResult;
        input.addEventListener('input', () => {
          this.quizFillText = input.value;
        });
        row.appendChild(input);
        if (q.unitLabel) {
          row.appendChild(el('span', 'quiz-fill-unit', q.unitLabel));
        }
        fillArea.appendChild(row);

        if (!this.quizResult) {
          const pad = el('div', 'quiz-numpad');
          const keys = ['7', '8', '9', 'DEL', '4', '5', '6', 'CLR', '1', '2', '3', '.', '0', '-', '/', 'OK'];
          for (const k of keys) {
            const kb = el('button', `quiz-numpad-btn hub-chamfer-sm ${k === 'OK' ? 'hub-btn-primary' : ''}`) as HTMLButtonElement;
            kb.type = 'button';
            if (k === 'DEL') {
              kb.appendChild(createIconEl('backspace'));
            } else if (k === 'CLR') {
              kb.textContent = '清空';
            } else if (k === 'OK') {
              kb.textContent = '提交';
            } else {
              kb.textContent = k;
            }
            kb.addEventListener('click', () => {
              if (k === 'DEL') {
                this.quizFillText = this.quizFillText.slice(0, -1);
                input.value = this.quizFillText;
              } else if (k === 'CLR') {
                this.quizFillText = '';
                input.value = '';
              } else if (k === 'OK') {
                void this.submitQuiz();
              } else {
                if (this.quizFillText.length < 24) {
                  this.quizFillText += k;
                  input.value = this.quizFillText;
                }
              }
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
        const headline =
          r.verdict === 'correct'
            ? r.attemptNo === 1
              ? '太棒啦！一次答对，机甲满额充能！'
              : '订正成功，真棒！'
            : r.verdict === 'too_fast'
            ? '手速超快！多读两秒题干，机甲才能充满 100% 能量哦~'
            : '差一点就对啦！看看小提示，过几题再来挑战它~';
        fb.appendChild(el('strong', '', r.noticeMessage || headline));
        fb.appendChild(el('div', 'hub-num', `标准答案：${r.correctAnswerDisplay}  ·  信用点 +${r.reward.credits} · 合金 +${r.reward.alloy}`));
        if (r.explanation) fb.appendChild(el('div', '', `小提示：${r.explanation}`));
        card.appendChild(fb);
      }
      body.appendChild(card);
    } else if (!this.quizBusy && !this.quizError && !inCooldown) {
      const startBtn = el('button', 'hub-btn hub-btn-primary', '开始挑战下一题') as HTMLButtonElement;
      startBtn.type = 'button';
      startBtn.addEventListener('click', () => {
        void this.fetchNextQuestion(true);
      });
      body.appendChild(startBtn);
    }

    // 底部操作按钮
    footer.appendChild(el('span', 'hub-panel-subtitle', `待回炉温故：${sess?.pendingRetryCount ?? 0} 题`));
    if (this.quizResult || inCooldown || !this.quizQuestion) {
      const nextBtn = el('button', 'hub-btn hub-btn-primary hub-chamfer-sm', '下一题') as HTMLButtonElement;
      nextBtn.type = 'button';
      nextBtn.disabled = this.quizBusy || this.quizLockUntilMs > Date.now() || inCooldown;
      nextBtn.addEventListener('click', () => {
        void this.fetchNextQuestion(true);
      });
      this.quizNextBtn = nextBtn;
      footer.appendChild(nextBtn);
    } else {
      const submitBtn = el('button', 'hub-btn hub-btn-primary hub-chamfer-sm', this.quizBusy ? '批改中...' : '提交答案') as HTMLButtonElement;
      submitBtn.type = 'button';
      submitBtn.disabled = this.quizBusy;
      submitBtn.addEventListener('click', () => {
        void this.submitQuiz();
      });
      footer.appendChild(submitBtn);
    }

    if (this.quizQuestion || inCooldown || this.quizLockUntilMs > 0) {
      this.startQuizTicker();
    }
  }

  // ============================================================================
  // 模块 4：补给抽卡抽屉 (GachaDrawer) + 零眩晕黑芯光斩揭晓演出
  // ============================================================================

  private clearGachaTimers(): void {
    if (this.gachaRevealTimer !== null) {
      window.clearTimeout(this.gachaRevealTimer);
      this.gachaRevealTimer = null;
    }
  }

  private async openGachaDrawer(): Promise<void> {
    if (this.user && this.api.isServerOnline()) {
      try {
        const res = await this.api.getGachaPools();
        if (res.pools?.length) {
          this.gachaPools = [...res.pools];
          if (res.pity) {
            this.gachaPools = this.gachaPools.map((p) => ({
              ...p,
              pityState: res.pity?.[p.id] ?? p.pityState,
            }));
          }
        }
        if (res.wallet) {
          this.wallet = res.wallet;
          this.syncTopRail();
        }
      } catch {
        // 回退使用 catalog 中的卡池元数据
      }
    }
    if (!this.gachaSelectedPoolId && this.gachaPools.length > 0) {
      this.gachaSelectedPoolId = this.gachaPools[0].id;
    }
    this.renderGachaDrawer();
  }

  private async handlePullGacha(count: 1 | 10): Promise<void> {
    const pool = this.gachaPools.find((p) => p.id === this.gachaSelectedPoolId);
    if (!pool || this.gachaBusy) return;
    if (!this.user || !this.api.isServerOnline()) {
      this.showToast('登录并连接 Go 服务端后即可进行补给抽卡！', 'warn');
      return;
    }

    const needTickets = pool.ticketCost * count;
    if (this.wallet.tickets < needTickets) {
      this.showToast(`抽卡券不足（需要 ${needTickets} 张），去「做题领奖」开宝箱获取吧！`, 'warn');
      return;
    }

    this.gachaBusy = true;
    this.renderGachaDrawer();
    try {
      const res = await this.api.pullGacha({ poolId: pool.id, count, costType: 'tickets' });
      this.wallet = res.wallet;
      if (res.mechas) this.mechas = [...res.mechas];
      if (res.chips) this.chips = [...res.chips];
      if (!res.mechas || !res.chips) {
        void this.refreshBagData();
      }
      this.gachaPools = this.gachaPools.map((p) =>
        p.id === res.poolId ? { ...p, pityState: res.pity } : p,
      );
      this.syncTopRail();
      this.renderRosterStrip();
      this.syncNavDots();
      this.playGachaReveal(res.items);
    } catch (err) {
      this.showToast(err instanceof Error ? err.message : '抽卡失败，请稍后重试', 'error');
    } finally {
      this.gachaBusy = false;
      if (this.activeView === 'gacha') this.renderGachaDrawer();
    }
  }

  private playGachaReveal(items: readonly GachaPullItem[]): void {
    this.clearGachaTimers();
    this.gachaPendingItems = [...items];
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
    skipBtn.addEventListener('click', () => this.showGachaResults(items));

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
      this.showGachaResults(items);
    }, 950);
  }

  private showGachaResults(items: readonly GachaPullItem[]): void {
    this.clearGachaTimers();
    this.gachaPendingItems = null;
    clear(this.gachaOverlay);

    const wrap = el('div', 'gacha-results-wrap');
    const header = el('div', 'hub-panel-header hub-glass hub-chamfer-sm');
    header.append(
      el('div', 'hub-panel-title', items.length === 1 ? '单次补给结果' : '十连补给总览'),
      el('span', 'hub-panel-subtitle', '重复整机已自动转化为升星碎片与合金'),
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
        item.itemType === 'mecha'
          ? createMechaEmblemEl(item.refId)
          : createIconEl(
              item.itemType === 'chip'
                ? 'chip'
                : item.itemType === 'alloy'
                ? 'alloy'
                : 'credits',
            );
      center.style.color = formatRarityColor(item.rarity).hex;
      card.append(top, center, el('div', '', item.name));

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
    const pullAgainBtn = el('button', 'hub-btn hub-btn-primary', items.length === 10 ? '再抽十次' : '再抽一次') as HTMLButtonElement;
    pullAgainBtn.type = 'button';
    pullAgainBtn.addEventListener('click', () => {
      this.gachaOverlay.classList.add('hidden');
      void this.handlePullGacha(items.length === 10 ? 10 : 1);
    });
    actions.append(backBtn, pullAgainBtn);

    wrap.append(header, grid, actions);
    this.gachaOverlay.appendChild(wrap);
  }

  private renderGachaDrawer(): void {
    const { body, footer } = this.makePanelShell(
      'gacha',
      '补给抽卡 · 轨道空降',
      '10 抽必出 SR+ · 30 抽软保底 · 40 抽硬保底必出 SSR',
      'wide',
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
      btn.addEventListener('click', () => {
        this.gachaSelectedPoolId = p.id;
        this.renderGachaDrawer();
      });
      tabs.appendChild(btn);
    }
    body.appendChild(tabs);

    const pool = this.gachaPools.find((p) => p.id === this.gachaSelectedPoolId) ?? this.gachaPools[0];
    const pity = pool.pityState ?? { poolId: pool.id, srPityCount: 0, ssrPityCount: 0, totalPulls: 0 };

    const card = el('div', 'gacha-pool-card hub-chamfer-md');
    card.append(el('div', 'hub-panel-title', pool.name), el('div', 'hub-panel-subtitle', pool.subtitle));

    // 保底进度条（10 SR+ / 30 软 / 40 硬）
    const pityGrid = el('div', 'gacha-pity-grid');
    const pityItems = [
      { label: 'SR+ 保底', cur: pity.srPityCount, max: pool.pity.srGuaranteeInterval, color: '#38bdf8' },
      { label: 'SSR 软保底', cur: Math.min(pity.ssrPityCount, pool.pity.ssrSoftPityStart), max: pool.pity.ssrSoftPityStart, color: '#b44cff' },
      { label: 'SSR 硬保底', cur: pity.ssrPityCount, max: pool.pity.ssrHardPity, color: '#f59e0b' },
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
      el('span', '', `SSR ${((pool.rates.SSR ?? 0.025) * 100).toFixed(1)}%`),
      el('span', '', `SR ${((pool.rates.SR ?? 0.155) * 100).toFixed(1)}%`),
      el('span', '', `R ${((pool.rates.R ?? 0.82) * 100).toFixed(1)}%`),
      el('span', '', `累计已抽 ${pity.totalPulls} 次`),
    );
    card.appendChild(rateNote);

    const actions = el('div', 'gacha-actions');
    const oneBtn = el('button', 'hub-btn hub-chamfer-sm', `单抽 ×1（${pool.ticketCost} 券）`) as HTMLButtonElement;
    oneBtn.type = 'button';
    oneBtn.disabled = this.gachaBusy;
    oneBtn.addEventListener('click', () => void this.handlePullGacha(1));

    const tenBtn = el('button', 'hub-btn hub-btn-primary hub-chamfer-sm', `十连 ×10（${pool.ticketCost * 10} 券 · 必出 SR+）`) as HTMLButtonElement;
    tenBtn.type = 'button';
    tenBtn.disabled = this.gachaBusy;
    tenBtn.addEventListener('click', () => void this.handlePullGacha(10));
    actions.append(oneBtn, tenBtn);
    card.appendChild(actions);

    body.appendChild(card);

    // 概率预览列表
    const featuredRow = el('div', 'bag-grid');
    for (const fId of pool.featuredMechaIds) {
      const def = MECHA_REGISTRY[fId];
      if (!def) continue;
      const fc = el('div', 'bag-card hub-chamfer-sm');
      fc.style.setProperty('--card-accent', def.themeCss.accent);
      const b = el('div', 'bag-card-body');
      b.appendChild(createMechaEmblemEl(fId));
      const info = el('div', 'hub-roster-meta');
      info.append(
        el('span', 'hub-roster-name', `UP · ${def.displayName}`),
        el('span', 'hub-roster-sub', def.roleSummary),
      );
      b.appendChild(info);
      fc.appendChild(b);
      fc.addEventListener('click', () => {
        this.selectedMechaId = fId;
        this.applyMechaTheme(fId);
        this.callbacks.onPreviewMecha(fId);
      });
      featuredRow.appendChild(fc);
    }
    body.appendChild(featuredRow);

    footer.appendChild(el('span', 'hub-num hub-panel-subtitle', `当前持有抽卡券：${this.wallet.tickets} 张`));
    const toQuiz = el('button', 'hub-btn hub-btn-sm', '去做题赢抽卡券') as HTMLButtonElement;
    toQuiz.type = 'button';
    toQuiz.addEventListener('click', () => this.openView('quiz'));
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

  private async refreshBagData(): Promise<void> {
    if (!this.user || !this.api.isServerOnline()) return;
    try {
      const bag = await this.api.getBag();
      this.wallet = bag.wallet;
      this.mechas = [...bag.mechas];
      this.chips = [...bag.chips];
      this.syncTopRail();
      this.syncNavDots();
    } catch {
      // 保留内存态已有的数据
    }
  }

  private async openBagDrawer(): Promise<void> {
    await this.refreshBagData();
    this.renderBagDrawer();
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
      card.style.setProperty('--card-accent', def.themeCss.accent);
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
      const needShards = nextStar?.shards ?? 20;
      const curShards = owned?.shards ?? 0;
      const shTrack = el('div', 'quiz-progress-track');
      const shFill = el('div', 'quiz-progress-fill');
      shFill.style.width = `${Math.min(100, (curShards / Math.max(1, needShards)) * 100).toFixed(1)}%`;
      shFill.style.background = curShards >= needShards ? '#34d399' : def.themeCss.accent;
      shTrack.appendChild(shFill);

      card.append(head, mid, shTrack, el('div', 'hub-num hub-panel-subtitle', `碎片 ${curShards} / ${needShards}`));
      card.addEventListener('click', () => {
        this.selectedMechaId = id;
        this.applyMechaTheme(id);
        this.callbacks.onPreviewMecha(id);
        this.renderBagDrawer();
      });
      grid.appendChild(card);
    }
    body.appendChild(grid);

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
    try {
      const res = await this.api.equipMecha(mechaId);
      if (res.mechas) this.mechas = [...res.mechas];
      else {
        this.mechas = this.mechas.map((m) => ({
          ...m,
          isEquipped: m.mechaId === mechaId,
        }));
      }
      if (res.wallet) this.wallet = res.wallet;
      this.selectedMechaId = mechaId;
      this.syncTopRail();
      this.renderRosterStrip();
      this.renderEquippedSummary();
      this.renderBagDrawer();
      this.showToast(`已将【${getMechaDef(mechaId).displayName}】设为出战机甲！`);
    } catch (err) {
      this.showToast(err instanceof Error ? err.message : '设置出战失败', 'error');
    }
  }

  private getNextLevelCost(level: number): { credits: number; alloy: number } | null {
    const lvCfg = this.catalog?.progression?.leveling;
    if (lvCfg) {
      const found = lvCfg.costs.find((c) => c.toLevel === level + 1);
      return found ? { credits: found.credits, alloy: found.alloy } : null;
    }
    if (level >= 30) return null;
    return { credits: 120 + (level - 1) * 90, alloy: 6 + (level - 1) * 4 };
  }

  private getNextStarSpec(star: number) {
    const stCfg = this.catalog?.progression?.starUp;
    if (stCfg) {
      return stCfg.tiers.find((t) => t.toStar === star + 1) ?? null;
    }
    const defaults = [
      { toStar: 1, shards: 20, credits: 400, hpPct: 0.05, shieldPct: 0.05, damagePct: 0.04, energyGainPct: 0.03 },
      { toStar: 2, shards: 40, credits: 800, hpPct: 0.1, shieldPct: 0.1, damagePct: 0.09, energyGainPct: 0.06 },
      { toStar: 3, shards: 70, credits: 1400, hpPct: 0.16, shieldPct: 0.16, damagePct: 0.14, energyGainPct: 0.1 },
      { toStar: 4, shards: 110, credits: 2200, hpPct: 0.23, shieldPct: 0.23, damagePct: 0.2, energyGainPct: 0.14 },
      { toStar: 5, shards: 160, credits: 3200, hpPct: 0.32, shieldPct: 0.32, damagePct: 0.28, energyGainPct: 0.2 },
    ];
    return defaults.find((t) => t.toStar === star + 1) ?? null;
  }

  private getChipCatalog(): readonly ChipDef[] {
    return this.catalog?.progression?.chips?.catalog ?? [];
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
    await this.refreshBagData();
    this.renderUpgradeDrawer();
  }

  private async handleLevelUp(mechaId: MechaId): Promise<void> {
    if (this.upgradeBusy || !this.user) return;
    this.upgradeBusy = true;
    try {
      const res = await this.api.levelUpMecha(mechaId, 1);
      this.applyMechaMutation(res);
      this.showToast(`升级成功！当前 Lv.${res.mecha.level}`);
    } catch (err) {
      this.showToast(err instanceof Error ? err.message : '升级失败', 'warn');
    } finally {
      this.upgradeBusy = false;
      this.renderUpgradeDrawer();
    }
  }

  private async handleStarUp(mechaId: MechaId): Promise<void> {
    if (this.upgradeBusy || !this.user) return;
    this.upgradeBusy = true;
    try {
      const res = await this.api.starUpMecha(mechaId);
      this.applyMechaMutation(res);
      this.showToast(`升星突破成功！当前 ${res.mecha.star}★`);
    } catch (err) {
      this.showToast(err instanceof Error ? err.message : '升星失败', 'warn');
    } finally {
      this.upgradeBusy = false;
      this.renderUpgradeDrawer();
    }
  }

  private async handleEquipChip(mechaId: MechaId, slot: 1 | 2, chipId: string): Promise<void> {
    if (this.upgradeBusy || !this.user) return;
    this.upgradeBusy = true;
    try {
      const res = await this.api.equipChip(mechaId, slot, chipId);
      this.applyMechaMutation(res);
      this.showToast(chipId ? `槽位 ${slot} 芯片已装配！` : `槽位 ${slot} 芯片已卸下`);
    } catch (err) {
      this.showToast(err instanceof Error ? err.message : '芯片装卸失败', 'warn');
    } finally {
      this.upgradeBusy = false;
      this.renderUpgradeDrawer();
    }
  }

  private applyMechaMutation(res: { mecha: UserMecha; mechas?: readonly UserMecha[]; wallet?: Wallet; chips?: readonly UserChipStack[] }): void {
    if (res.wallet) this.wallet = res.wallet;
    if (res.mechas) {
      this.mechas = [...res.mechas];
    } else {
      const idx = this.mechas.findIndex((m) => m.mechaId === res.mecha.mechaId);
      if (idx >= 0) this.mechas[idx] = res.mecha;
      else this.mechas.push(res.mecha);
    }
    if (res.chips) this.chips = [...res.chips];
    this.syncTopRail();
    this.renderRosterStrip();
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
    this.lbLoading = true;
    this.lbError = '';
    this.renderLeaderboardDrawer();
    if (this.user && this.api.isServerOnline()) {
      try {
        if (this.seasons.length === 0) {
          const sr = await this.api.getSeasons();
          this.seasons = [...(sr.seasons ?? [])];
        }
        if (!this.lbSeasonId) {
          this.lbSeasonId = this.season?.id ?? this.seasons[0]?.id ?? '';
        }
        this.lbData = await this.api.getLeaderboards({
          board: this.lbBoard,
          seasonId: this.lbSeasonId || undefined,
          limit: 50,
        });
      } catch (err) {
        this.lbError = err instanceof Error ? err.message : '排行榜数据暂未上线';
      }
    }
    this.lbLoading = false;
    if (this.activeView === 'leaderboard') this.renderLeaderboardDrawer();
  }

  private renderLeaderboardDrawer(): void {
    const { body, footer } = this.makePanelShell(
      'leaderboard',
      '赛季多榜排行',
      '30 天月度赛季 · 所有对局统一入榜 · 支持历史赛季归档查询',
      'wide',
    );

    const controls = el('div', 'lb-controls');
    const boards: readonly LeaderboardBoardMeta[] =
      this.lbData?.boards?.length
        ? this.lbData.boards
        : [
            { key: 'wins', label: '胜场榜', unit: '胜' },
            { key: 'losses', label: '败场榜', unit: '负' },
          ];
    const tabs = el('div', 'hub-tabs');
    for (const b of boards) {
      const btn = el(
        'button',
        `hub-tab ${this.lbBoard === b.key ? 'active' : ''}`,
        b.label,
      ) as HTMLButtonElement;
      btn.type = 'button';
      btn.addEventListener('click', () => {
        this.lbBoard = b.key;
        void this.openLeaderboardDrawer();
      });
      tabs.appendChild(btn);
    }
    controls.appendChild(tabs);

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
    body.appendChild(controls);

    if (!this.user || !this.api.isServerOnline()) {
      body.appendChild(el('div', 'hub-empty-state', '登录并连接 Go 服务端后即可查看实时赛季排行榜！'));
      return;
    }
    if (this.lbLoading) {
      body.appendChild(el('div', 'hub-empty-state', '正在读取赛季榜单...'));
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
      body.appendChild(el('div', 'hub-empty-state', '本赛季榜单虚位以待，快去打响第一场铁拳对决吧！'));
    } else {
      // Top 3 金属徽章梯队
      const top3 = entries.slice(0, 3);
      if (top3.length > 0) {
        const podium = el('div', 'lb-podium');
        for (const e of top3) {
          const pCard = el('div', `lb-podium-card rank-${e.rank} hub-chamfer-sm`);
          const badge = el('div', 'lb-rank-badge');
          badge.append(createIconEl('medal'), el('span', '', `#${e.rank}`));
          pCard.append(
            badge,
            el('strong', '', e.displayName),
            el('span', 'hub-num hub-panel-subtitle', `${e.score} ${this.lbBoard === 'losses' ? '负' : '胜'} · ${e.rating} 分`),
          );
          podium.appendChild(pCard);
        }
        body.appendChild(podium);
      }

      const list = el('div', 'lb-list');
      let myRowEl: HTMLElement | null = null;
      for (const e of entries) {
        const row = el('div', `lb-row hub-chamfer-sm ${e.isMe ? 'me' : ''}`);
        row.appendChild(el('span', 'hub-num', `#${e.rank}`));
        row.appendChild(el('span', '', e.displayName));
        const mDef = e.mechaId ? MECHA_REGISTRY[e.mechaId] : null;
        const mCell = el('span', '');
        const dot = el('span', 'lb-mecha-dot');
        dot.style.backgroundColor = mDef?.themeCss.accent ?? '#94a3b8';
        mCell.append(dot, el('span', '', mDef?.displayName ?? '未知机体'));
        row.appendChild(mCell);
        const total = Math.max(1, e.wins + e.losses);
        const wr = e.winRate !== undefined ? Math.round(e.winRate * 100) : Math.round((e.wins / total) * 100);
        row.appendChild(el('span', 'hub-num lb-col-rate', `${wr}%`));
        const scoreCell = el('strong', 'hub-num', `${e.score} ${this.lbBoard === 'losses' ? '负' : '胜'}`);
        scoreCell.style.textAlign = 'right';
        row.appendChild(scoreCell);
        list.appendChild(row);
        if (e.isMe) myRowEl = row;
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
        selfInfo.append(
          el('strong', 'hub-num', `我的排名 ${me.rank ? `#${me.rank}` : '未入榜'} · ${me.displayName}`),
          el('div', 'hub-panel-subtitle hub-num', `${me.wins}胜 ${me.losses}负 · ${me.score} ${this.lbBoard === 'losses' ? '负' : '胜'}${gapText}`),
        );
      } else {
        selfInfo.appendChild(el('span', 'hub-panel-subtitle', '暂无本赛季战绩，完成一局即可上榜！'));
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
  // 轻量设置与修改年级浮层（单层，不叠模态框）
  // ============================================================================

  private renderSettingsDrawer(): void {
    const { body, footer } = this.makePanelShell(
      'settings',
      '年级与机库设置',
      '随时调整当前年级与画质，每年 9 月 1 日自动升年级',
      'dock-right',
    );

    const gradeBox = el('div', 'upgrade-box hub-chamfer-sm');
    gradeBox.appendChild(el('strong', '', '练习年级设置'));
    const curEff = this.gradeInfo?.effectiveGrade ?? this.user?.registeredGrade ?? 'g5';
    const sel = el('select', 'hub-input') as HTMLSelectElement;
    this.populateGradeOptions(sel, curEff);
    const autoRow = el('label', 'hub-check-row');
    const autoChk = el('input') as HTMLInputElement;
    autoChk.type = 'checkbox';
    autoChk.checked = this.gradeInfo?.autoPromoteGrade ?? true;
    autoRow.append(autoChk, el('span', '', '每年 9 月 1 日自动升年级'));
    const nextHint = this.gradeInfo?.nextPromoteAt
      ? `下次自动升年级时间：${this.gradeInfo.nextPromoteAt}`
      : '当前已启用手动/最高年级设置';
    gradeBox.append(sel, autoRow, el('div', 'hub-auth-hint', nextHint));

    const saveBtn = el('button', 'hub-btn hub-btn-primary hub-btn-sm hub-chamfer-sm', '保存年级设置') as HTMLButtonElement;
    saveBtn.type = 'button';
    saveBtn.disabled = !this.user || !this.api.isServerOnline();
    saveBtn.addEventListener('click', () => {
      void (async () => {
        try {
          const updated = await this.api.updateGrade({
            grade: sel.value,
            autoPromoteGrade: autoChk.checked,
          });
          this.applyMeResponse(updated);
          this.quizQuestion = null;
          this.showToast(`已更新为【${this.getGradeLabel(updated.effectiveGrade)}】，下次出题自动切换！`);
          this.renderSettingsDrawer();
        } catch (err) {
          this.showToast(err instanceof Error ? err.message : '保存年级失败', 'error');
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
      this.syncMuteIcon();
      this.renderSettingsDrawer();
    });
    const qBtn = el('button', 'hub-btn hub-btn-sm', this.lowFx ? '切回高画质磨砂' : '标准省电模式') as HTMLButtonElement;
    qBtn.type = 'button';
    qBtn.addEventListener('click', () => {
      const next = this.options.onToggleQuality?.();
      this.setLowFx(typeof next === 'boolean' ? next : !this.lowFx);
      this.renderSettingsDrawer();
    });
    row.append(mBtn, qBtn);
    fxBox.appendChild(row);
    body.appendChild(fxBox);

    footer.appendChild(el('span', 'hub-panel-subtitle', this.api.isServerOnline() ? 'Go 服务端在线' : '离线演示模式'));
    const backBtn = el('button', 'hub-btn hub-btn-sm', '返回机库') as HTMLButtonElement;
    backBtn.type = 'button';
    backBtn.addEventListener('click', () => this.openView('lobby'));
    footer.appendChild(backBtn);
  }
}
