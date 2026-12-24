/**
 * IRON CLASH // 铁拳对决 v6.0 — 补给宝箱空投开箱仪式 (`src/ui/hub/ChestCeremony.ts`)
 *
 * - 零外链资源、纯内联 SVG 机械分体宝箱（盖/体/锁扣/光缝/内腔独立分层）
 * - 三段式正向情绪心流：
 *   1. `phase-drop`     空投砸落回弹 + 地面冲击波双环 + 14 粒星光微尘 + 语音字幕
 *   2. `phase-opening`  520ms 震动蓄力 + 光缝爆亮 + 并发请求后端开箱接口
 *   3. `phase-revealed` 掀盖 + 旋转放射光芒 + 36 彩带爆射 + 错峰翻牌奖励卡 + 动量 CTA
 * - 严格安全防线：动态文案全部走 `textContent`，`innerHTML` 仅用于纯静态 SVG 常量
 */

import type { QuizChestItem, QuizChestTier } from '../../api/client';
import { createIconEl, type HubIconName } from './icons';

export type ChestVoiceEvent =
  | 'chest_drop_gold'
  | 'chest_drop_silver'
  | 'chest_drop_bronze'
  | 'chest_drop_consolation'
  | 'chest_open_ticket'
  | 'chest_open_chip'
  | 'chest_open_normal';

export interface RevealCtaConfig {
  readonly hookText?: string;
  readonly primaryLabel?: string;
  readonly secondaryLabel?: string;
  readonly secondaryAction?: 'gacha' | 'upgrade' | 'close';
  readonly keepOpenQueue?: boolean;
}

export interface ChestCeremonyCallbacks {
  readonly onRequestOpen: (chestId: number) => Promise<{
    readonly chest: QuizChestItem;
    readonly bonusChipId?: string | null;
  }>;
  readonly onPlayDropSfx: (tier: string) => void;
  readonly onPlayShakeSfx: () => void;
  readonly onPlayOpenSfx: (tier: string) => void;
  readonly onSpeakEvent: (event: ChestVoiceEvent) => string;
  readonly onContinueQuiz: (skipRemainingChests?: boolean) => void;
  readonly onGoGacha?: () => void;
  readonly onGoUpgrade?: () => void;
  readonly onClose?: () => void;
  readonly resolveChipDisplay?: (chipId: string) => { readonly label: string; readonly badge?: string } | null;
  readonly resolveCrystalBadge?: (crystalsAwarded: number) => string | undefined;
  readonly getRevealConfig?: (chest: QuizChestItem) => RevealCtaConfig;
  readonly getDropPrimaryLabel?: (chest: QuizChestItem) => string;
}

type CeremonyPhase = 'hidden' | 'drop' | 'opening' | 'revealed';

interface TierMeta {
  readonly tier: QuizChestTier;
  readonly label: string;
  readonly dropEvent:
    | 'chest_drop_gold'
    | 'chest_drop_silver'
    | 'chest_drop_bronze'
    | 'chest_drop_consolation';
  readonly confettiColors: readonly string[];
}

interface RewardCardSpec {
  readonly modifier: string;
  readonly icon: HubIconName;
  readonly label: string;
  readonly value: string;
  readonly highlight?: boolean;
  readonly badge?: string;
}

const AUTO_OPEN_DELAY_MS = 250;
const OPEN_ANTICIPATION_MS = 520;
const SPARK_DOT_COUNT = 14;
const CONFETTI_COUNT = 36;
const REWARD_STAGGER_MS = 140;
const DEFAULT_SET_SIZE = 5;
let nextCeremonyInstanceId = 1;

const TIER_META_MAP: Readonly<Record<QuizChestTier, TierMeta>> = {
  gold: {
    tier: 'gold',
    label: '黄金补给宝箱',
    dropEvent: 'chest_drop_gold',
    confettiColors: ['#fff1a8', '#fbbf24', '#f59e0b', '#fde68a', '#fb923c', '#ffffff', '#eab308'],
  },
  silver: {
    tier: 'silver',
    label: '白银补给宝箱',
    dropEvent: 'chest_drop_silver',
    confettiColors: ['#f8fafc', '#cbd5e1', '#94a3b8', '#38bdf8', '#7dd3fc', '#e0f2fe', '#ffffff'],
  },
  bronze: {
    tier: 'bronze',
    label: '青铜补给宝箱',
    dropEvent: 'chest_drop_bronze',
    confettiColors: ['#fed7aa', '#fdba74', '#f59e0b', '#d97706', '#fca5a5', '#fff7ed', '#fb923c'],
  },
  consolation: {
    tier: 'consolation',
    label: '暖心鼓励宝箱',
    dropEvent: 'chest_drop_consolation',
    confettiColors: ['#a7f3d0', '#34d399', '#38bdf8', '#c4b5fd', '#fde68a', '#f9a8d4', '#e0f2fe'],
  },
};

const ALL_TIER_CLASSES = ['tier-gold', 'tier-silver', 'tier-bronze', 'tier-consolation'] as const;
const ALL_PHASE_CLASSES = ['phase-drop', 'phase-opening', 'phase-revealed'] as const;

/**
 * 纯静态硬编码 SVG 分体补给宝箱（viewBox="0 0 180 150"）
 * - 严格禁止拼接任何动态数据
 * - 独立分层：`chest-svg-interior` / `chest-svg-body` / `chest-seam-glow` / `chest-svg-lid` / `chest-svg-lock`
 * - 4 档徽记独立分组：`chest-emblem-gold|silver|bronze|consolation`
 */
const CHEST_SVG_MARKUP = `<svg class="chest-ceremony-svg" viewBox="0 0 180 150" width="180" height="150" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
  <defs>
    <linearGradient id="cc-grad-body" x1="90" y1="74" x2="90" y2="132" gradientUnits="userSpaceOnUse">
      <stop class="cc-stop-body-hi" offset="0%" stop-color="#334155"/>
      <stop class="cc-stop-body-mid" offset="48%" stop-color="#1e293b"/>
      <stop class="cc-stop-body-lo" offset="100%" stop-color="#0f172a"/>
    </linearGradient>
    <linearGradient id="cc-grad-panel" x1="90" y1="82" x2="90" y2="124" gradientUnits="userSpaceOnUse">
      <stop class="cc-stop-panel-hi" offset="0%" stop-color="#273549"/>
      <stop class="cc-stop-panel-lo" offset="100%" stop-color="#0c1320"/>
    </linearGradient>
    <linearGradient id="cc-grad-lid" x1="90" y1="36" x2="90" y2="74" gradientUnits="userSpaceOnUse">
      <stop class="cc-stop-lid-hi" offset="0%" stop-color="#475569"/>
      <stop class="cc-stop-lid-mid" offset="56%" stop-color="#283548"/>
      <stop class="cc-stop-lid-lo" offset="100%" stop-color="#172132"/>
    </linearGradient>
    <linearGradient id="cc-grad-lid-roof" x1="90" y1="36" x2="90" y2="52" gradientUnits="userSpaceOnUse">
      <stop class="cc-stop-roof-hi" offset="0%" stop-color="#64748b"/>
      <stop class="cc-stop-roof-lo" offset="100%" stop-color="#334155"/>
    </linearGradient>
    <linearGradient id="cc-grad-band" x1="0" y1="0" x2="1" y2="1">
      <stop class="cc-stop-band-hi" offset="0%" stop-color="#fef08a"/>
      <stop class="cc-stop-band-mid" offset="46%" stop-color="#f59e0b"/>
      <stop class="cc-stop-band-lo" offset="100%" stop-color="#92400e"/>
    </linearGradient>
    <linearGradient id="cc-grad-clasp" x1="90" y1="56" x2="90" y2="92" gradientUnits="userSpaceOnUse">
      <stop class="cc-stop-clasp-hi" offset="0%" stop-color="#fef3c7"/>
      <stop class="cc-stop-clasp-mid" offset="50%" stop-color="#f59e0b"/>
      <stop class="cc-stop-clasp-lo" offset="100%" stop-color="#78350f"/>
    </linearGradient>
    <radialGradient id="cc-grad-interior" cx="50%" cy="85%" r="72%">
      <stop class="cc-stop-inner-core" offset="0%" stop-color="#fffef0" stop-opacity="0.98"/>
      <stop class="cc-stop-inner-mid" offset="45%" stop-color="#fbbf24" stop-opacity="0.82"/>
      <stop class="cc-stop-inner-edge" offset="100%" stop-color="#b45309" stop-opacity="0"/>
    </radialGradient>
    <linearGradient id="cc-grad-seam" x1="24" y1="74" x2="156" y2="74" gradientUnits="userSpaceOnUse">
      <stop class="cc-stop-seam-edge" offset="0%" stop-color="#fbbf24" stop-opacity="0"/>
      <stop class="cc-stop-seam-mid" offset="22%" stop-color="#fde68a" stop-opacity="0.92"/>
      <stop class="cc-stop-seam-core" offset="50%" stop-color="#ffffff" stop-opacity="1"/>
      <stop class="cc-stop-seam-mid2" offset="78%" stop-color="#fde68a" stop-opacity="0.92"/>
      <stop class="cc-stop-seam-edge2" offset="100%" stop-color="#fbbf24" stop-opacity="0"/>
    </linearGradient>
    <filter id="cc-glow-soft" x="-30%" y="-30%" width="160%" height="160%">
      <feGaussianBlur stdDeviation="2.4" result="blur"/>
      <feMerge>
        <feMergeNode in="blur"/>
        <feMergeNode in="SourceGraphic"/>
      </feMerge>
    </filter>
  </defs>

  <!-- 宝箱内腔能量溢光（开盖/蓄力时点亮） -->
  <g class="chest-svg-interior">
    <polygon points="34,76 146,76 134,54 46,54" fill="#1b1407" stroke="#f59e0b" stroke-width="1" stroke-opacity="0.5"/>
    <ellipse cx="90" cy="72" rx="54" ry="26" fill="url(#cc-grad-interior)"/>
    <polygon points="90,34 102,68 90,78 78,68" fill="#fffbeb" fill-opacity="0.88" filter="url(#cc-glow-soft)"/>
  </g>

  <!-- 宝箱箱体（含侧提手、底脚、金属束带、角铆钉） -->
  <g class="chest-svg-body">
    <!-- 底座减震支脚 -->
    <polygon points="38,128 65,128 61,136 42,136" fill="#0b1120" stroke="#475569" stroke-width="1.1"/>
    <polygon points="115,128 142,128 138,136 119,136" fill="#0b1120" stroke="#475569" stroke-width="1.1"/>

    <!-- 左右重工提手 -->
    <polygon points="27,89 17,93 17,106 27,110 27,105 21,103 21,96 27,94" fill="url(#cc-grad-band)" stroke="#451a03" stroke-width="1"/>
    <polygon points="153,89 163,93 163,106 153,110 153,105 159,103 159,96 153,94" fill="url(#cc-grad-band)" stroke="#451a03" stroke-width="1"/>

    <!-- 箱体主装甲壳 -->
    <polygon points="26,74 154,74 154,119 142,130 38,130 26,119" fill="url(#cc-grad-body)" stroke="#94a3b8" stroke-width="1.35" stroke-linejoin="miter"/>

    <!-- 前置内凹装甲板 -->
    <polygon points="34,82 146,82 146,114 138,122 42,122 34,114" fill="url(#cc-grad-panel)" stroke="#475569" stroke-width="1.1"/>

    <!-- 装甲水平加强筋 -->
    <path d="M62 96H118M62 106H118" stroke="#64748b" stroke-width="1.1" stroke-opacity="0.45"/>
    <path d="M36 96H45M36 106H45M135 96H144M135 106H144" stroke="#64748b" stroke-width="1.1" stroke-opacity="0.45"/>

    <!-- 底部金属包边饰条 -->
    <polygon points="38,125 142,125 140,130 40,130" fill="url(#cc-grad-band)" stroke="#451a03" stroke-width="0.9"/>

    <!-- 左右纵向金属束带 -->
    <rect x="46" y="74" width="14" height="56" fill="url(#cc-grad-band)" stroke="#451a03" stroke-width="1.1"/>
    <line x1="50" y1="76" x2="50" y2="128" stroke="#fef9c3" stroke-width="1" stroke-opacity="0.58"/>
    <line x1="56.5" y1="76" x2="56.5" y2="128" stroke="#78350f" stroke-width="1" stroke-opacity="0.55"/>

    <rect x="120" y="74" width="14" height="56" fill="url(#cc-grad-band)" stroke="#451a03" stroke-width="1.1"/>
    <line x1="124" y1="76" x2="124" y2="128" stroke="#fef9c3" stroke-width="1" stroke-opacity="0.58"/>
    <line x1="130.5" y1="76" x2="130.5" y2="128" stroke="#78350f" stroke-width="1" stroke-opacity="0.55"/>

    <!-- 盖体接缝暗槽 -->
    <rect x="26" y="74" width="128" height="4" fill="#090d16" fill-opacity="0.65"/>

    <!-- 箱体角部与束带铆钉 -->
    <g class="chest-svg-rivets">
      <circle cx="33" cy="84" r="2.6" fill="#0f172a"/><circle cx="33" cy="84" r="1.8" fill="#cbd5e1"/><circle cx="32.4" cy="83.4" r="0.65" fill="#ffffff"/>
      <circle cx="33" cy="114" r="2.6" fill="#0f172a"/><circle cx="33" cy="114" r="1.8" fill="#cbd5e1"/><circle cx="32.4" cy="113.4" r="0.65" fill="#ffffff"/>
      <circle cx="147" cy="84" r="2.6" fill="#0f172a"/><circle cx="147" cy="84" r="1.8" fill="#cbd5e1"/><circle cx="146.4" cy="83.4" r="0.65" fill="#ffffff"/>
      <circle cx="147" cy="114" r="2.6" fill="#0f172a"/><circle cx="147" cy="114" r="1.8" fill="#cbd5e1"/><circle cx="146.4" cy="113.4" r="0.65" fill="#ffffff"/>
      <circle cx="53" cy="87" r="2.3" fill="#451a03"/><circle cx="53" cy="87" r="1.5" fill="#fef08a"/>
      <circle cx="53" cy="120" r="2.3" fill="#451a03"/><circle cx="53" cy="120" r="1.5" fill="#fef08a"/>
      <circle cx="127" cy="87" r="2.3" fill="#451a03"/><circle cx="127" cy="87" r="1.5" fill="#fef08a"/>
      <circle cx="127" cy="120" r="2.3" fill="#451a03"/><circle cx="127" cy="120" r="1.5" fill="#fef08a"/>
    </g>
  </g>

  <!-- 蓄力震动时迸发的接缝光刃 -->
  <g class="chest-seam-glow" aria-hidden="true">
    <polygon points="32,74 148,74 166,62 14,62" fill="url(#cc-grad-interior)" opacity="0.62"/>
    <rect x="20" y="70.5" width="140" height="7" rx="3.5" fill="url(#cc-grad-seam)" filter="url(#cc-glow-soft)"/>
  </g>

  <!-- 宝箱上盖（以 y=72 铰链向上向后掀开） -->
  <g class="chest-svg-lid">
    <!-- 顶部护梁把手 -->
    <polygon points="72,30 108,30 113,38 67,38" fill="url(#cc-grad-band)" stroke="#451a03" stroke-width="1.1"/>
    <line x1="76" y1="33" x2="104" y2="33" stroke="#fffbeb" stroke-width="1" stroke-opacity="0.65"/>

    <!-- 上盖主体斜面装甲 -->
    <polygon points="36,36 144,36 158,55 158,74 22,74 22,55" fill="url(#cc-grad-lid)" stroke="#cbd5e1" stroke-width="1.35" stroke-linejoin="miter"/>

    <!-- 顶面受光倒角 -->
    <polygon points="38,38 142,38 152,51 28,51" fill="url(#cc-grad-lid-roof)" fill-opacity="0.82"/>

    <!-- 拉丝高光斜切带 -->
    <polygon points="66,38 78,38 70,66 58,66" fill="#ffffff" fill-opacity="0.09"/>
    <polygon points="104,38 111,38 105,66 98,66" fill="#ffffff" fill-opacity="0.07"/>

    <!-- 左右上盖金属束带 -->
    <polygon points="48,36 62,36 60,55 60,74 46,74 46,55" fill="url(#cc-grad-band)" stroke="#451a03" stroke-width="1.1"/>
    <line x1="51" y1="38" x2="49.5" y2="72" stroke="#fef9c3" stroke-width="1" stroke-opacity="0.6"/>
    <polygon points="118,36 132,36 134,55 134,74 120,74 120,55" fill="url(#cc-grad-band)" stroke="#451a03" stroke-width="1.1"/>
    <line x1="121" y1="38" x2="122.5" y2="72" stroke="#fef9c3" stroke-width="1" stroke-opacity="0.6"/>

    <!-- 盖沿重型包边 -->
    <rect x="22" y="66" width="136" height="8" fill="url(#cc-grad-band)" stroke="#451a03" stroke-width="1.1"/>
    <line x1="24" y1="68" x2="156" y2="68" stroke="#fef9c3" stroke-width="1" stroke-opacity="0.62"/>

    <!-- 两侧战术警示斜纹 -->
    <path d="M31 56L37 62M38 56L42 60" stroke="#94a3b8" stroke-width="1.2" stroke-opacity="0.5"/>
    <path d="M149 56L143 62M142 56L138 60" stroke="#94a3b8" stroke-width="1.2" stroke-opacity="0.5"/>

    <!-- 上盖铆钉 -->
    <g class="chest-svg-rivets">
      <circle cx="30" cy="70" r="2.2" fill="#451a03"/><circle cx="30" cy="70" r="1.4" fill="#fef08a"/>
      <circle cx="53" cy="45" r="2.2" fill="#451a03"/><circle cx="53" cy="45" r="1.4" fill="#fef08a"/>
      <circle cx="53" cy="70" r="2.2" fill="#451a03"/><circle cx="53" cy="70" r="1.4" fill="#fef08a"/>
      <circle cx="127" cy="45" r="2.2" fill="#451a03"/><circle cx="127" cy="45" r="1.4" fill="#fef08a"/>
      <circle cx="127" cy="70" r="2.2" fill="#451a03"/><circle cx="127" cy="70" r="1.4" fill="#fef08a"/>
      <circle cx="150" cy="70" r="2.2" fill="#451a03"/><circle cx="150" cy="70" r="1.4" fill="#fef08a"/>
    </g>
  </g>

  <!-- 中央发光锁扣与分档专属徽记 -->
  <g class="chest-svg-lock">
    <!-- 侧翼卡榫 -->
    <rect x="61" y="69" width="10" height="10" fill="#1e293b" stroke="#94a3b8" stroke-width="1"/>
    <rect x="109" y="69" width="10" height="10" fill="#1e293b" stroke="#94a3b8" stroke-width="1"/>

    <!-- 八角装甲锁壳 -->
    <polygon points="78,56 102,56 111,65 111,83 102,92 78,92 69,83 69,65" fill="url(#cc-grad-clasp)" stroke="#451a03" stroke-width="1.3"/>
    <polygon points="80,60 100,60 106,66 106,82 100,88 80,88 74,82 74,66" fill="#0f172a" stroke="#fef3c7" stroke-width="0.9" stroke-opacity="0.72"/>

    <!-- 发光能量菱芯底 -->
    <polygon class="chest-lock-core" points="90,62 103,74 90,86 77,74" fill="url(#cc-grad-clasp)" fill-opacity="0.28" filter="url(#cc-glow-soft)"/>

    <!-- 黄金徽记：金翼菱芯 -->
    <g class="chest-emblem chest-emblem-gold">
      <path d="M72 71L82 67L85 72L75 76Z" fill="#fde047" stroke="#92400e" stroke-width="0.7"/>
      <path d="M108 71L98 67L95 72L105 76Z" fill="#fde047" stroke="#92400e" stroke-width="0.7"/>
      <path d="M74 77L83 74L85 78L78 81Z" fill="#f59e0b" stroke="#78350f" stroke-width="0.6"/>
      <path d="M106 77L97 74L95 78L102 81Z" fill="#f59e0b" stroke="#78350f" stroke-width="0.6"/>
      <polygon points="90,63 97.5,74 90,85 82.5,74" fill="#fffbeb" stroke="#d97706" stroke-width="1"/>
      <polygon points="90,67 94,74 90,81 86,74" fill="#fbbf24"/>
    </g>

    <!-- 白银徽记：双层锐利 V 型臂章 -->
    <g class="chest-emblem chest-emblem-silver">
      <polygon points="79,69 90,77 101,69 101,74 90,82.5 79,74" fill="#e2e8f0" stroke="#38bdf8" stroke-width="0.9"/>
      <polygon points="81.5,64 90,70.5 98.5,64 98.5,68 90,74.5 81.5,68" fill="#f8fafc" stroke="#0ea5e9" stroke-width="0.8"/>
      <polygon points="90,61.5 92.5,65 90,68.5 87.5,65" fill="#7dd3fc"/>
    </g>

    <!-- 青铜徽记：六角坚盾 -->
    <g class="chest-emblem chest-emblem-bronze">
      <polygon points="90,63 100,67.5 98.5,78 90,84.5 81.5,78 80,67.5" fill="#fdba74" stroke="#7c2d12" stroke-width="1"/>
      <polygon points="90,66.5 96.5,69.5 95.5,76.5 90,81 84.5,76.5 83.5,69.5" fill="#d97706"/>
      <line x1="90" y1="66.5" x2="90" y2="81" stroke="#fff7ed" stroke-width="1.3" stroke-opacity="0.85"/>
    </g>

    <!-- 鼓励徽记：暖心星芒 -->
    <g class="chest-emblem chest-emblem-consolation">
      <path d="M90 83C85.5 79.8 80 76 80 71C80 67.6 82.6 65.2 85.8 65.2C87.7 65.2 89.2 66.2 90 67.6C90.8 66.2 92.3 65.2 94.2 65.2C97.4 65.2 100 67.6 100 71C100 76 94.5 79.8 90 83Z" fill="#f472b6" fill-opacity="0.85" stroke="#fdf2f8" stroke-width="0.9"/>
      <polygon points="90,67.5 91.9,72.1 96.5,74 91.9,75.9 90,80.5 88.1,75.9 83.5,74 88.1,72.1" fill="#fef9c3"/>
    </g>

    <!-- 锁壳高光斜边 -->
    <path d="M80 58H100" stroke="#fffbeb" stroke-width="1.1" stroke-opacity="0.72"/>
  </g>
</svg>`;

function normalizeTier(raw: string | undefined): QuizChestTier {
  if (raw === 'gold' || raw === 'silver' || raw === 'bronze' || raw === 'consolation') {
    return raw;
  }
  return 'consolation';
}

function formatCount(n: number): string {
  return Math.max(0, Math.floor(n)).toLocaleString('zh-CN');
}

function formatTierPill(chest: QuizChestItem, meta: TierMeta): string {
  const title = chest.label?.trim() || meta.label;
  if (Number.isFinite(chest.firstTryCorrect)) {
    const setSize =
      typeof chest.setSize === 'number' && Number.isFinite(chest.setSize) && chest.setSize > 0
        ? Math.floor(chest.setSize)
        : DEFAULT_SET_SIZE;
    const correct = Math.max(0, Math.min(setSize, Math.round(chest.firstTryCorrect)));
    return `首答 ${correct}/${setSize} · ${title}`;
  }
  return title;
}

function extractSafeErrorMessage(err: unknown): string {
  if (err instanceof Error) {
    const trimmed = err.message.trim();
    if (trimmed.length > 0 && trimmed.length <= 84) {
      return trimmed;
    }
  }
  return '网络开小差了，再点一次试试吧！';
}

function createEl<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export class ChestCeremony {
  private readonly host: HTMLElement;
  private readonly callbacks: ChestCeremonyCallbacks;

  private readonly overlayEl: HTMLDivElement;
  private readonly backdropEl: HTMLDivElement;
  private readonly dialogEl: HTMLDivElement;
  private readonly closeXBtn: HTMLButtonElement;
  private readonly tierPillEl: HTMLDivElement;
  private readonly voiceBadgeEl: HTMLDivElement;
  private readonly voiceTextEl: HTMLSpanElement;
  private readonly stageEl: HTMLDivElement;
  private readonly raysEl: HTMLDivElement;
  private readonly sparksEl: HTMLDivElement;
  private readonly confettiEl: HTMLDivElement;
  private readonly chestBtn: HTMLButtonElement;
  private readonly lidGroupEl: SVGGElement | null;
  private readonly emblemGroups: ReadonlyMap<QuizChestTier, SVGGElement>;
  private readonly floorEl: HTMLDivElement;
  private readonly rewardsEl: HTMLDivElement;
  private readonly hookEl: HTMLDivElement;
  private readonly statusEl: HTMLDivElement;
  private readonly actionsEl: HTMLDivElement;
  private readonly primaryBtn: HTMLButtonElement;
  private readonly secondaryBtn: HTMLButtonElement;

  private readonly timers = new Set<number>();
  private readonly waitResolvers = new Set<() => void>();

  private phase: CeremonyPhase = 'hidden';
  private visible = false;
  private disposed = false;
  private openingBusy = false;
  private openToken = 0;
  private currentChest: QuizChestItem | null = null;
  private bonusChipId: string | null = null;
  private currentSecondaryAction: 'gacha' | 'upgrade' | 'close' = 'close';
  private restoreFocusEl: HTMLElement | null = null;

  constructor(host: HTMLElement, callbacks: ChestCeremonyCallbacks) {
    this.host = host;
    this.callbacks = callbacks;

    this.overlayEl = createEl('div', 'chest-ceremony-overlay tier-consolation');
    this.overlayEl.style.zIndex = '90';
    this.overlayEl.setAttribute('aria-hidden', 'true');

    this.backdropEl = createEl('div', 'chest-ceremony-backdrop');
    this.backdropEl.addEventListener('click', () => this.handleDismissAttempt());

    const titleId = `chest-ceremony-tier-title-${nextCeremonyInstanceId++}`;
    this.dialogEl = createEl('div', 'chest-ceremony-dialog');
    this.dialogEl.setAttribute('role', 'dialog');
    this.dialogEl.setAttribute('aria-modal', 'true');
    this.dialogEl.setAttribute('aria-labelledby', titleId);
    this.dialogEl.addEventListener('click', (ev) => ev.stopPropagation());

    this.closeXBtn = createEl('button', 'chest-ceremony-close-x');
    this.closeXBtn.type = 'button';
    this.closeXBtn.setAttribute('aria-label', '关闭宝箱弹窗');
    this.closeXBtn.appendChild(createIconEl('close', 'chest-ceremony-close-icon'));
    this.closeXBtn.addEventListener('click', () => this.handleDismissAttempt());

    const headerEl = createEl('div', 'chest-ceremony-header');
    this.tierPillEl = createEl('div', 'chest-ceremony-tier-pill');
    this.tierPillEl.id = titleId;

    this.voiceBadgeEl = createEl('div', 'chest-ceremony-voice-badge');
    this.voiceBadgeEl.hidden = true;
    this.voiceBadgeEl.appendChild(createIconEl('spark', 'chest-ceremony-voice-icon'));
    this.voiceTextEl = createEl('span', 'chest-ceremony-voice-text');
    this.voiceBadgeEl.appendChild(this.voiceTextEl);
    headerEl.append(this.tierPillEl, this.voiceBadgeEl);

    this.stageEl = createEl('div', 'chest-ceremony-stage');
    this.raysEl = createEl('div', 'chest-rays');
    this.raysEl.setAttribute('aria-hidden', 'true');
    this.sparksEl = createEl('div', 'chest-ceremony-sparks');
    this.sparksEl.setAttribute('aria-hidden', 'true');
    this.confettiEl = createEl('div', 'chest-ceremony-confetti');
    this.confettiEl.setAttribute('aria-hidden', 'true');

    this.floorEl = createEl('div', 'chest-ceremony-floor');
    this.floorEl.setAttribute('aria-hidden', 'true');
    this.floorEl.append(
      createEl('span', 'chest-ceremony-shadow'),
      createEl('span', 'chest-floor-ring chest-floor-ring-a'),
      createEl('span', 'chest-floor-ring chest-floor-ring-b'),
    );

    this.chestBtn = createEl('button', 'chest-ceremony-chest-btn');
    this.chestBtn.type = 'button';
    this.chestBtn.setAttribute('aria-label', '点击开启补给宝箱');
    // 纯静态硬编码 SVG 常量，不含任何动态拼接
    this.chestBtn.innerHTML = CHEST_SVG_MARKUP;
    this.chestBtn.addEventListener('click', () => {
      if (this.phase === 'drop' && !this.openingBusy) {
        void this.startOpen();
      }
    });

    this.lidGroupEl = this.chestBtn.querySelector<SVGGElement>('.chest-svg-lid');
    const emblemMap = new Map<QuizChestTier, SVGGElement>();
    for (const tier of ['gold', 'silver', 'bronze', 'consolation'] as const) {
      const node = this.chestBtn.querySelector<SVGGElement>(`.chest-emblem-${tier}`);
      if (node) emblemMap.set(tier, node);
    }
    this.emblemGroups = emblemMap;

    this.stageEl.append(this.raysEl, this.floorEl, this.sparksEl, this.chestBtn, this.confettiEl);

    this.rewardsEl = createEl('div', 'chest-ceremony-rewards');
    this.rewardsEl.setAttribute('aria-live', 'polite');

    this.hookEl = createEl('div', 'chest-ceremony-hook');
    this.hookEl.hidden = true;

    this.statusEl = createEl('div', 'chest-ceremony-status');
    this.statusEl.setAttribute('role', 'status');
    this.statusEl.hidden = true;

    this.actionsEl = createEl('div', 'chest-ceremony-actions');
    this.primaryBtn = createEl('button', 'chest-ceremony-btn-primary');
    this.primaryBtn.type = 'button';
    this.primaryBtn.addEventListener('click', () => this.handlePrimaryClick());

    this.secondaryBtn = createEl('button', 'chest-ceremony-btn-secondary');
    this.secondaryBtn.type = 'button';
    this.secondaryBtn.addEventListener('click', () => this.handleSecondaryClick());

    this.actionsEl.append(this.primaryBtn, this.secondaryBtn);

    this.dialogEl.append(
      this.closeXBtn,
      headerEl,
      this.stageEl,
      this.rewardsEl,
      this.hookEl,
      this.statusEl,
      this.actionsEl,
    );
    this.overlayEl.append(this.backdropEl, this.dialogEl);
  }

  public showDrop(chest: QuizChestItem, autoStartOpen = false): void {
    if (this.disposed) return;

    this.openToken += 1;
    this.clearTimers();
    this.clearParticles();

    if (!this.visible) {
      const active = document.activeElement;
      this.restoreFocusEl = active instanceof HTMLElement ? active : null;
    }

    const tier = normalizeTier(chest.tier);
    const meta = TIER_META_MAP[tier];
    this.currentChest = chest;
    this.bonusChipId = chest.bonusChipId ?? null;
    this.openingBusy = false;

    this.applyTierVisuals(tier);
    this.tierPillEl.textContent = formatTierPill(chest, meta);
    this.rebuildSparkMotes();
    this.resetChestPose();
    this.rewardsEl.replaceChildren();
    this.hookEl.textContent = '';
    this.hookEl.hidden = true;
    this.currentSecondaryAction = 'close';
    this.setStatus('', false);

    if (!this.overlayEl.isConnected) {
      this.host.appendChild(this.overlayEl);
    }
    this.overlayEl.classList.add('is-visible');
    this.overlayEl.setAttribute('aria-hidden', 'false');
    if (!this.visible) {
      this.visible = true;
      window.addEventListener('keydown', this.handleKeyDown);
    }

    if (chest.opened) {
      this.enterRevealedView(chest, this.bonusChipId, false);
      return;
    }

    this.setPhase('drop');
    // 强制重排确保连续空投宝箱时 sky-drop 与双环冲击波动画完整重播
    this.restartStageAnimations();
    this.syncDropControls();

    const dropCaption = this.callbacks.onSpeakEvent(meta.dropEvent);
    this.setVoiceCaption(dropCaption);
    this.callbacks.onPlayDropSfx(tier);

    this.primaryBtn.focus({ preventScroll: true });

    if (autoStartOpen) {
      this.schedule(() => {
        if (!this.disposed && this.visible && this.phase === 'drop' && !this.openingBusy) {
          void this.startOpen();
        }
      }, AUTO_OPEN_DELAY_MS);
    }
  }

  public hide(): void {
    this.openToken += 1;
    this.clearTimers();
    this.clearParticles();

    if (this.visible) {
      this.visible = false;
      window.removeEventListener('keydown', this.handleKeyDown);
    }

    this.phase = 'hidden';
    this.openingBusy = false;
    this.currentChest = null;
    this.bonusChipId = null;

    this.overlayEl.classList.remove('is-visible', ...ALL_PHASE_CLASSES);
    this.overlayEl.setAttribute('aria-hidden', 'true');
    this.resetChestPose();
    this.rewardsEl.replaceChildren();
    this.hookEl.textContent = '';
    this.hookEl.hidden = true;
    this.currentSecondaryAction = 'close';
    this.setStatus('', false);
    this.setVoiceCaption('');
    this.overlayEl.remove();

    const focusTarget = this.restoreFocusEl;
    this.restoreFocusEl = null;
    if (focusTarget && focusTarget.isConnected) {
      focusTarget.focus({ preventScroll: true });
    }
  }

  public isVisible(): boolean {
    return this.visible;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.hide();
  }

  private async startOpen(): Promise<void> {
    if (this.disposed || !this.visible || this.openingBusy || this.phase !== 'drop') return;
    const targetChest = this.currentChest;
    if (!targetChest) return;

    const chestId = targetChest.id;
    if (typeof chestId !== 'number' || !Number.isFinite(chestId)) {
      this.setStatus('宝箱编号异常，请返回答题页刷新重试。', true);
      return;
    }

    this.openingBusy = true;
    const reqToken = this.openToken;

    this.setPhase('opening');
    this.chestBtn.classList.remove('chest-lid-open');
    this.chestBtn.classList.add('chest-rattling');
    this.lidGroupEl?.classList.remove('chest-lid-open');
    this.setControlsDisabled(true);
    this.primaryBtn.textContent = '正在开启补给…';
    this.primaryBtn.classList.remove('is-pulse');
    this.secondaryBtn.textContent = '先存着 · 继续做题';
    this.setStatus('正在解锁能量锁扣…', false);

    this.callbacks.onPlayShakeSfx();

    const settled = await Promise.allSettled([
      this.callbacks.onRequestOpen(chestId),
      this.waitMs(OPEN_ANTICIPATION_MS),
    ]);

    if (this.disposed || reqToken !== this.openToken || !this.visible) {
      return;
    }

    const apiOutcome = settled[0];
    this.openingBusy = false;
    this.chestBtn.classList.remove('chest-rattling');

    if (apiOutcome.status === 'rejected') {
      this.setPhase('drop');
      this.syncDropControls();
      this.setStatus(extractSafeErrorMessage(apiOutcome.reason), true);
      this.primaryBtn.focus({ preventScroll: true });
      return;
    }

    const { chest: opened, bonusChipId } = apiOutcome.value;
    const mergedChipId =
      typeof bonusChipId === 'string' && bonusChipId.trim().length > 0
        ? bonusChipId.trim()
        : typeof opened.bonusChipId === 'string' && opened.bonusChipId.trim().length > 0
          ? opened.bonusChipId.trim()
          : null;

    const finalizedChest: QuizChestItem = {
      ...opened,
      opened: true,
      bonusChipId: mergedChipId,
    };

    this.currentChest = finalizedChest;
    this.bonusChipId = mergedChipId;
    this.enterRevealedView(finalizedChest, mergedChipId, true);
  }

  private enterRevealedView(
    opened: QuizChestItem,
    bonusChipId: string | null,
    celebrate: boolean,
  ): void {
    const tier = normalizeTier(opened.tier);
    const meta = TIER_META_MAP[tier];
    this.applyTierVisuals(tier);
    this.tierPillEl.textContent = formatTierPill(opened, meta);

    this.setPhase('revealed');
    this.chestBtn.classList.remove('chest-rattling');
    this.chestBtn.classList.add('chest-lid-open');
    this.lidGroupEl?.classList.add('chest-lid-open');
    this.chestBtn.disabled = true;
    this.chestBtn.setAttribute('aria-label', '补给宝箱已开启');
    this.setControlsDisabled(false);
    this.setStatus('', false);

    this.renderRewardCards(opened, bonusChipId);

    if (celebrate) {
      this.spawnConfetti(meta.confettiColors);
      this.callbacks.onPlayOpenSfx(tier);
      const openEvent: ChestVoiceEvent =
        opened.tickets > 0
          ? 'chest_open_ticket'
          : bonusChipId
            ? 'chest_open_chip'
            : 'chest_open_normal';
      const caption = this.callbacks.onSpeakEvent(openEvent);
      this.setVoiceCaption(caption);
    } else {
      const existingMsg = opened.message?.trim() || '奖励已收入机库背包，继续加油！';
      this.setVoiceCaption(existingMsg);
    }

    const revealCfg = this.callbacks.getRevealConfig?.(opened);
    if (revealCfg?.hookText) {
      this.hookEl.textContent = revealCfg.hookText;
      this.hookEl.hidden = false;
    } else {
      this.hookEl.textContent = '';
      this.hookEl.hidden = true;
    }

    this.primaryBtn.textContent = revealCfg?.primaryLabel || '再开 5 球，冲黄金箱！';
    this.primaryBtn.classList.add('is-pulse');

    if (revealCfg?.secondaryAction && revealCfg.secondaryLabel) {
      this.currentSecondaryAction = revealCfg.secondaryAction;
      this.secondaryBtn.textContent = revealCfg.secondaryLabel;
      this.secondaryBtn.classList.toggle(
        'is-gacha',
        revealCfg.secondaryAction === 'gacha' || revealCfg.secondaryAction === 'upgrade',
      );
    } else if (opened.tickets > 0 && this.callbacks.onGoGacha) {
      this.currentSecondaryAction = 'gacha';
      this.secondaryBtn.textContent = '拿券抽新机甲！';
      this.secondaryBtn.classList.add('is-gacha');
    } else {
      this.currentSecondaryAction = 'close';
      this.secondaryBtn.textContent = '收下奖励';
      this.secondaryBtn.classList.remove('is-gacha');
    }

    this.primaryBtn.focus({ preventScroll: true });
  }

  private renderRewardCards(opened: QuizChestItem, bonusChipId: string | null): void {
    const specs: RewardCardSpec[] = [
      {
        modifier: 'is-credits',
        icon: 'credits',
        label: '信用点',
        value: `+${formatCount(opened.credits)}`,
      },
      {
        modifier: 'is-alloy',
        icon: 'alloy',
        label: '强化合金',
        value: `+${formatCount(opened.alloy)}`,
      },
    ];

    if (opened.tickets > 0) {
      specs.push({
        modifier: 'is-tickets',
        icon: 'tickets',
        label: '抽卡券',
        value: `+${formatCount(opened.tickets)}`,
        highlight: true,
        badge: `约 ${formatCount(opened.tickets * 160)} 水晶等值`,
      });
    }

    const crystals = typeof opened.crystals === 'number' ? opened.crystals : 0;
    if (crystals > 0) {
      specs.push({
        modifier: 'is-crystals',
        icon: 'crystals',
        label: '晶核',
        value: `+${formatCount(crystals)}`,
        highlight: true,
        badge: this.callbacks.resolveCrystalBadge?.(crystals),
      });
    }

    if (bonusChipId) {
      const chipDisplay = this.callbacks.resolveChipDisplay?.(bonusChipId);
      specs.push({
        modifier: 'is-chip',
        icon: 'chip',
        label: chipDisplay?.label || '惊喜强化芯片',
        value: '+1',
        highlight: true,
        badge: chipDisplay?.badge || bonusChipId,
      });
    }

    const frag = document.createDocumentFragment();
    specs.forEach((spec, idx) => {
      const delayMs = idx * REWARD_STAGGER_MS;
      const card = createEl(
        'div',
        `chest-ceremony-reward-card ${spec.modifier}${spec.highlight ? ' is-highlight' : ''}`,
      );
      card.style.animationDelay = `${delayMs}ms`;
      card.style.setProperty('--card-delay', `${delayMs}ms`);
      card.style.setProperty('--card-index', String(idx));

      const iconWrap = createEl('div', 'chest-ceremony-reward-icon-wrap');
      iconWrap.appendChild(createIconEl(spec.icon, 'chest-ceremony-reward-icon'));

      const labelEl = createEl('div', 'chest-ceremony-reward-label', spec.label);
      const valueEl = createEl('div', 'chest-ceremony-reward-value', spec.value);
      card.append(iconWrap, labelEl, valueEl);

      if (spec.badge) {
        card.appendChild(createEl('span', 'chest-ceremony-reward-badge', spec.badge));
      }

      frag.appendChild(card);
    });

    this.rewardsEl.replaceChildren(frag);
  }

  private rebuildSparkMotes(): void {
    const frag = document.createDocumentFragment();
    for (let i = 0; i < SPARK_DOT_COUNT; i++) {
      const dot = createEl('span', 'chest-spark-dot');
      const angleRad = (i / SPARK_DOT_COUNT) * Math.PI * 2 + (Math.random() - 0.5) * 0.28;
      const radiusX = 76 + Math.random() * 54;
      const radiusY = 48 + Math.random() * 44;
      const size = 4 + Math.round(Math.random() * 5);
      const delay = Math.random() * 1.4;
      const dur = 1.6 + Math.random() * 1.3;
      const driftY = -(18 + Math.random() * 34);

      dot.style.setProperty('--sx', `${Math.round(Math.cos(angleRad) * radiusX)}px`);
      dot.style.setProperty('--sy', `${Math.round(Math.sin(angleRad) * radiusY - 12)}px`);
      dot.style.setProperty('--drift-y', `${Math.round(driftY)}px`);
      dot.style.setProperty('--size', `${size}px`);
      dot.style.setProperty('--delay', `${delay.toFixed(2)}s`);
      dot.style.setProperty('--dur', `${dur.toFixed(2)}s`);
      frag.appendChild(dot);
    }
    this.sparksEl.replaceChildren(frag);
  }

  private spawnConfetti(palette: readonly string[]): void {
    const frag = document.createDocumentFragment();
    for (let i = 0; i < CONFETTI_COUNT; i++) {
      const piece = createEl('span', 'chest-confetti-piece');
      // 向上偏置的 360° 扇形礼炮爆射分布，视觉喜庆且层次饱满
      const baseAngle = -Math.PI * 0.5;
      const spread = (i / CONFETTI_COUNT) * Math.PI * 2 + (Math.random() - 0.5) * 0.24;
      const angle = baseAngle + spread;
      const dist = 105 + Math.random() * 135;
      const cx = Math.cos(angle) * dist;
      const cy = Math.sin(angle) * dist - 22;
      const rot = Math.round((Math.random() - 0.5) * 920);
      const delay = Math.round(Math.random() * 180);
      const dur = Math.round(850 + Math.random() * 480);
      const color = palette[i % palette.length];
      const w = 6 + Math.round(Math.random() * 6);
      const h = 10 + Math.round(Math.random() * 8);

      piece.style.setProperty('--cx', `${Math.round(cx)}px`);
      piece.style.setProperty('--cy', `${Math.round(cy)}px`);
      piece.style.setProperty('--rot', `${rot}deg`);
      piece.style.setProperty('--delay', `${delay}ms`);
      piece.style.setProperty('--dur', `${dur}ms`);
      piece.style.setProperty('--color', color);
      piece.style.setProperty('--w', `${w}px`);
      piece.style.setProperty('--h', `${h}px`);
      piece.style.animationDelay = `${delay}ms`;
      piece.style.backgroundColor = color;
      frag.appendChild(piece);
    }
    this.confettiEl.replaceChildren(frag);
  }

  private clearParticles(): void {
    this.sparksEl.replaceChildren();
    this.confettiEl.replaceChildren();
  }

  private applyTierVisuals(tier: QuizChestTier): void {
    this.overlayEl.classList.remove(...ALL_TIER_CLASSES);
    this.overlayEl.classList.add(`tier-${tier}`);
    this.overlayEl.dataset.tier = tier;

    for (const [key, node] of this.emblemGroups.entries()) {
      const active = key === tier;
      node.style.display = active ? '' : 'none';
      node.setAttribute('data-active', active ? 'true' : 'false');
    }
  }

  private setPhase(phase: CeremonyPhase): void {
    this.phase = phase;
    this.overlayEl.classList.remove(...ALL_PHASE_CLASSES);
    if (phase === 'drop' || phase === 'opening' || phase === 'revealed') {
      this.overlayEl.classList.add(`phase-${phase}`);
    }
    this.overlayEl.dataset.phase = phase;
  }

  private resetChestPose(): void {
    this.chestBtn.classList.remove('chest-rattling', 'chest-lid-open');
    this.lidGroupEl?.classList.remove('chest-lid-open');
  }

  private restartStageAnimations(): void {
    this.stageEl.classList.remove('is-replaying');
    // eslint-disable-next-line @typescript-eslint/no-unused-expressions
    void this.stageEl.offsetWidth;
    this.stageEl.classList.add('is-replaying');
  }

  private syncDropControls(): void {
    this.setControlsDisabled(false);
    this.hookEl.textContent = '';
    this.hookEl.hidden = true;
    this.chestBtn.setAttribute('aria-label', '点击开启补给宝箱');
    const customDropLabel = this.currentChest
      ? this.callbacks.getDropPrimaryLabel?.(this.currentChest)
      : undefined;
    this.primaryBtn.textContent = customDropLabel || '点击开启宝箱！';
    this.primaryBtn.classList.add('is-pulse');
    this.secondaryBtn.textContent = '先存着 · 继续战斗';
    this.secondaryBtn.classList.remove('is-gacha');
  }

  private setControlsDisabled(disabled: boolean): void {
    this.primaryBtn.disabled = disabled;
    this.secondaryBtn.disabled = disabled;
    this.closeXBtn.disabled = disabled;
    this.chestBtn.disabled = disabled;
  }

  private setVoiceCaption(text: string): void {
    const trimmed = text.trim();
    this.voiceTextEl.textContent = trimmed;
    this.voiceBadgeEl.hidden = trimmed.length === 0;
  }

  private setStatus(text: string, isError: boolean): void {
    const trimmed = text.trim();
    this.statusEl.textContent = trimmed;
    this.statusEl.classList.toggle('is-error', isError && trimmed.length > 0);
    this.statusEl.hidden = trimmed.length === 0;
  }

  private handlePrimaryClick(): void {
    if (this.openingBusy) return;
    if (this.phase === 'drop') {
      void this.startOpen();
    } else if (this.phase === 'revealed') {
      this.hide();
      this.callbacks.onContinueQuiz();
    }
  }

  private handleSecondaryClick(): void {
    if (this.openingBusy) return;
    if (this.phase === 'drop') {
      this.hide();
      this.callbacks.onContinueQuiz(true);
      return;
    }
    if (this.phase === 'revealed') {
      const action = this.currentSecondaryAction;
      const goGacha = action === 'gacha' ? this.callbacks.onGoGacha : undefined;
      const goUpgrade = action === 'upgrade' ? this.callbacks.onGoUpgrade : undefined;
      this.hide();
      if (goGacha) {
        goGacha();
      } else if (goUpgrade) {
        goUpgrade();
      } else {
        this.callbacks.onClose?.();
      }
    }
  }

  private handleDismissAttempt(): void {
    if (this.openingBusy || !this.visible) return;
    this.hide();
    this.callbacks.onClose?.();
  }

  private readonly handleKeyDown = (event: KeyboardEvent): void => {
    if (!this.visible || this.disposed) return;

    if (event.key === 'Escape') {
      if (this.openingBusy) {
        event.preventDefault();
        return;
      }
      event.preventDefault();
      this.handleDismissAttempt();
      return;
    }

    if (event.key !== 'Enter' && event.key !== ' ') return;
    if (event.repeat || this.openingBusy) return;

    // 若焦点位于按钮或输入元素上，交由浏览器原生激活，避免误触或重复触发
    const target = event.target;
    if (target instanceof HTMLElement) {
      const tag = target.tagName;
      if (tag === 'BUTTON' || tag === 'A' || tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') {
        return;
      }
    }

    if (this.phase === 'drop') {
      event.preventDefault();
      void this.startOpen();
    } else if (this.phase === 'revealed') {
      event.preventDefault();
      this.hide();
      this.callbacks.onContinueQuiz();
    }
  };

  private schedule(fn: () => void, ms: number): number {
    const id = window.setTimeout(() => {
      this.timers.delete(id);
      fn();
    }, ms);
    this.timers.add(id);
    return id;
  }

  private waitMs(ms: number): Promise<void> {
    return new Promise<void>((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        this.waitResolvers.delete(finish);
        resolve();
      };
      this.waitResolvers.add(finish);
      this.schedule(finish, ms);
    });
  }

  private clearTimers(): void {
    for (const id of this.timers) {
      window.clearTimeout(id);
    }
    this.timers.clear();
    const pendingResolvers = Array.from(this.waitResolvers);
    this.waitResolvers.clear();
    for (const resolve of pendingResolvers) {
      resolve();
    }
  }
}
