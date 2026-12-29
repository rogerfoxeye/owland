/**
 * IRON CLASH // 铁拳对决 v6.0 — 强类型 HTTP API 客户端 (`src/api/client.ts`)
 *
 * - 自动 `/api/health` 探测 Go 服务端（默认同源或 Vite 代理，兼容自定义 baseUrl）
 * - 默认携带 HttpOnly Cookie (`credentials: 'include'`) + 可选 `Authorization: Bearer` 双通道鉴权
 * - 完整覆盖 `/api/auth/*`, `/api/catalog`, `/api/lobby`, `/api/quiz/*`, `/api/gacha/*`,
 *   `/api/bag`, `/api/mecha/*`, `/api/match/*`, `/api/seasons/*`, `/api/leaderboards`
 * - 与 `server/internal/catalog/types.go` 和 `server/internal/auth/service.go` 逐字段对齐
 */

import type { MechaId } from '../types/game';

// ============================================================================
// 1. 错误类型与基础响应
// ============================================================================

export class ApiError extends Error {
  public readonly status: number;
  public readonly code: string;
  public readonly details?: unknown;
  public readonly retryAfterMs?: number;

  constructor(
    status: number,
    code: string,
    message: string,
    details?: unknown,
    retryAfterMs?: number,
  ) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
    this.retryAfterMs = retryAfterMs;
  }
}

export interface HealthResponse {
  readonly ok: boolean;
  readonly status?: string;
  readonly uptimeSec?: number;
  readonly timestampMs?: number;
  readonly catalogHash?: string;
  readonly seasonId?: string;
  readonly mechas?: number;
  readonly skills?: number;
  readonly questions?: number;
}

// ============================================================================
// 2. 共享目录与配置类型（对齐 server/internal/catalog/types.go）
// ============================================================================

export interface GradeDef {
  readonly id: string;
  readonly label: string;
  readonly order: number;
  readonly nextGradeId: string | null;
  readonly region: string;
  readonly defaultDailyFullLimit: number;
  readonly textbookNote: string;
  readonly enabled: boolean;
}

export interface SubjectDef {
  readonly id: string;
  readonly label: string;
  readonly colorHex: string;
  readonly enabled: boolean;
  readonly rewardEnabled?: boolean;
}

export interface AcademicYearConfig {
  readonly timezone: string;
  readonly rolloverMonth: number;
  readonly rolloverDay: number;
}

export interface ChipDef {
  readonly id: string;
  readonly name: string;
  readonly rarity: 'R' | 'SR' | 'SSR' | 'UR' | string;
  readonly hpPct: number;
  readonly shieldPct: number;
  readonly damagePct: number;
  readonly moveSpeedPct: number;
  readonly critChanceAdd: number;
  readonly energyGainPct: number;
}

export interface LevelCostEntry {
  readonly toLevel: number;
  readonly credits: number;
  readonly alloy: number;
}

export interface LevelingConfig {
  readonly minLevel: number;
  readonly maxLevel: number;
  readonly hpPctPerLevel: number;
  readonly shieldPctPerLevel: number;
  readonly damagePctPerLevel: number;
  readonly moveSpeedPctPerLevel: number;
  readonly costs: readonly LevelCostEntry[];
}

export interface StarTierSpec {
  readonly toStar: number;
  readonly shards: number;
  readonly credits: number;
  readonly hpPct: number;
  readonly shieldPct: number;
  readonly damagePct: number;
  readonly energyGainPct: number;
}

export interface StarUpConfig {
  readonly minStar: number;
  readonly maxStar: number;
  readonly tiers: readonly StarTierSpec[];
}

export interface ChipsConfig {
  readonly maxSlotsPerMecha: number;
  readonly slotUnlockLevels: readonly number[];
  readonly catalog: readonly ChipDef[];
}

export interface SeasonTierDef {
  readonly id: string;
  readonly name: string;
  readonly minRating: number;
  readonly seasonRewardTickets: number;
  readonly seasonRewardCrystals: number;
}

export interface SeasonConfig {
  readonly durationDays: number;
  readonly initialRating: number;
  readonly minRating: number;
  readonly winDeltaBase: number;
  readonly lossDeltaBase: number;
  readonly matchCreditsWin: number;
  readonly matchCreditsLoss: number;
  readonly matchAlloyWin: number;
  readonly matchAlloyLoss: number;
  readonly tiers: readonly SeasonTierDef[];
}

export interface GachaPitySpec {
  readonly srGuaranteeInterval: number;
  readonly ssrSoftPityStart: number;
  readonly ssrSoftPityStepRate: number;
  readonly ssrHardPity: number;
}

export interface GachaEntryDef {
  readonly id: string;
  readonly itemType: 'mecha' | 'chip' | 'alloy' | 'credits' | 'shards' | string;
  readonly refId: string;
  readonly name: string;
  readonly rarity: 'R' | 'SR' | 'SSR' | 'UR' | string;
  readonly weight: number;
  readonly amount: number;
}

export interface ShopOffer {
  readonly item: 'tickets' | 'alloy' | 'shards';
  readonly amount: number;
  readonly price: number;
}

export interface GachaPoolDef {
  readonly rotatesAt?: number;
  readonly id: string;
  readonly name: string;
  readonly subtitle: string;
  readonly active: boolean;
  readonly ticketCost: number;
  readonly crystalCost: number;
  readonly pity: GachaPitySpec;
  readonly rates: Readonly<Record<string, number>>;
  readonly featuredMechaIds: readonly string[];
  readonly featuredRateUpShare: number;
  readonly entries: readonly GachaEntryDef[];
}

export interface GachaPoolsFile {
  readonly schemaVersion: string;
  readonly ticketCostPerPull: number;
  readonly crystalCostPerPull: number;
  readonly duplicateToShards: Readonly<
    Record<string, { readonly shards: number; readonly bonusAlloy: number }>
  >;
  readonly pools: readonly GachaPoolDef[];
}

export interface ChestRewardSpec {
  readonly tier: QuizChestTier;
  readonly label: string;
  readonly tickets: number;
  readonly crystals: number;
  readonly credits: number;
  readonly alloy: number;
  readonly message: string;
}

export interface QuizProgressionConfig {
  readonly incentiveModel: string;
  readonly setSize: number;
  readonly dailyEyeCareCap: {
    readonly fullRewardLimit: number;
    readonly fullRewardMultiplier: number;
    readonly halfRewardLimit: number;
    readonly halfRewardMultiplier: number;
    readonly overCapMultiplier: number;
    readonly reminderMessage: string;
  };
  readonly perCorrectRewards: Readonly<
    Record<string, { readonly credits: number; readonly alloy: number }>
  >;
  readonly attemptMultipliers: {
    readonly firstTry: number;
    readonly secondTry: number;
    readonly thirdOrMore: number;
  };
  readonly explanationReadLockSec: number;
  readonly chestsByFirstTryCorrect: Readonly<Record<string, ChestRewardSpec>>;
  readonly antiGuess: {
    readonly minThinkSec: Readonly<Record<string, number>>;
    readonly wrongRequeueGapMin: number;
    readonly wrongRequeueGapMax: number;
    readonly consecutiveWrongTrigger: number;
    readonly consecutiveWrongCooldownSec: number;
    readonly downgradeOnCooldown: boolean;
    readonly blindTapSameSlotStreak: number;
    readonly blindTapRecentWindow: number;
    readonly blindTapMaxAccuracy: number;
    readonly blindTapCooldownSec: number;
  };
}

export interface ProgressionConfig {
  readonly schemaVersion: string;
  readonly rules: {
    readonly allMatchesFullStatsActive: boolean;
    readonly allMatchesRanked: boolean;
    readonly targetAudience: string;
    readonly battleFuel?: {
      readonly starterFuel: number;
      readonly questionsPerBattle: number;
      readonly maxFuel: number;
    };
  };
  readonly starterKit: {
    readonly mechaId: string;
    readonly tickets: number;
    readonly credits: number;
    readonly alloy: number;
    readonly crystals: number;
  };
  readonly leveling: LevelingConfig;
  readonly starUp: StarUpConfig;
  readonly chips: ChipsConfig;
  readonly season: SeasonConfig;
  readonly quiz: QuizProgressionConfig;
}

export interface QuizUnitSummary {
  readonly id: string;
  readonly order: number;
  readonly label: string;
  readonly questionCount: number;
}

export interface QuizBankSummary {
  readonly id: string;
  readonly label: string;
  readonly grade: string;
  readonly term: 'a' | 'b' | 'all' | string;
  readonly subject: string;
  readonly textbookNote?: string;
  readonly questionCount: number;
  readonly enabled: boolean;
  readonly units?: readonly QuizUnitSummary[];
}

export interface PublicQuizMetadata {
  readonly defaultRegion: string;
  readonly defaultGrade: string;
  readonly defaultTerm?: 'a' | 'b' | string;
  readonly academicYear: AcademicYearConfig;
  readonly grades: readonly GradeDef[];
  readonly subjects: readonly SubjectDef[];
  readonly banks?: readonly QuizBankSummary[];
  readonly questionCounts: Readonly<Record<string, number>>;
  readonly termCounts?: Readonly<Record<string, number>>;
  readonly totalEnabled: number;
}

export interface PublicCatalog {
  readonly schemaVersion: string;
  readonly catalogHash: string;
  readonly mechas: {
    readonly order: readonly string[];
    readonly defaultP1MechaId?: string;
    readonly defaultP2MechaId?: string;
    readonly mechas: Readonly<Record<string, unknown>>;
  };
  readonly skills: {
    readonly order: readonly string[];
    readonly skills: Readonly<Record<string, unknown>>;
  };
  readonly gachaPools: GachaPoolsFile;
  readonly progression: ProgressionConfig;
  readonly quizMeta: PublicQuizMetadata;
}

// ============================================================================
// 3. 账号、资产与机库类型（对齐 server/internal/auth/service.go）
// ============================================================================

export interface User {
  readonly id: number;
  readonly username: string;
  readonly displayName: string;
  readonly registeredGrade: string;
  readonly registeredTerm?: 'a' | 'b' | string;
  readonly unitProgress?: Readonly<Record<string, number>>;
  readonly region: string;
  readonly gradeAnchorYear: number;
  readonly autoPromoteGrade: boolean;
  readonly createdAt: number;
  readonly lastLoginAt: number;
}

export interface EffectiveGradeInfo {
  readonly effectiveGrade: string;
  readonly registeredGrade: string;
  readonly effectiveTerm?: 'a' | 'b' | string;
  readonly registeredTerm?: 'a' | 'b' | string;
  readonly gradeAnchorYear: number;
  readonly autoPromoteGrade: boolean;
  readonly promotedCount: number;
  readonly nextPromoteAt: string;
}

export interface Wallet {
  readonly credits: number;
  readonly alloy: number;
  readonly crystals: number;
  readonly tickets: number;
  readonly battleFuel?: number;
  readonly maxBattleFuel?: number;
  readonly battleFuelProgress?: number;
  readonly questionsPerBattle?: number;
}

export interface UserMecha {
  readonly mechaId: MechaId;
  readonly level: number;
  readonly star: number;
  readonly shards: number;
  readonly chipSlot1: string;
  readonly chipSlot2: string;
  readonly isEquipped: boolean;
}

export interface UserChipStack {
  readonly chipId: string;
  readonly quantity: number;
}

export interface RegisterRequest {
  readonly username: string;
  readonly password: string;
  readonly displayName: string;
  readonly grade: string;
  readonly term?: 'a' | 'b';
  readonly region?: string;
  readonly autoPromoteGrade?: boolean;
}

export interface LoginRequest {
  readonly username: string;
  readonly password: string;
}

export interface UpdateGradeRequest {
  readonly grade: string;
  readonly term?: 'a' | 'b';
  readonly unitProgress?: Readonly<Record<string, number>>;
  readonly region?: string;
  readonly autoPromoteGrade?: boolean;
}

export interface AuthResult {
  readonly token: string;
  readonly expiresAt: number;
  readonly user: User;
  readonly gradeInfo: EffectiveGradeInfo;
  readonly wallet: Wallet;
  readonly mechas: readonly UserMecha[];
}

export interface MeResponse {
  readonly user: User;
  readonly effectiveGrade: string;
  readonly registeredGrade: string;
  readonly effectiveTerm?: 'a' | 'b' | string;
  readonly registeredTerm?: 'a' | 'b' | string;
  readonly unitProgress?: Readonly<Record<string, number>>;
  readonly gradeAnchorYear: number;
  readonly autoPromoteGrade: boolean;
  readonly promotedCount: number;
  readonly nextPromoteAt: string;
  readonly region: string;
  readonly wallet: Wallet;
  readonly mechas: readonly UserMecha[];
  readonly grades: readonly GradeDef[];
  readonly subjects: readonly SubjectDef[];
  readonly catalogHash: string;
}

// ============================================================================
// 4. 大厅、赛季与排行榜类型
// ============================================================================

export interface SeasonInfo {
  readonly id: string;
  readonly name: string;
  readonly startsAt: number;
  readonly endsAt: number;
  readonly durationDays: number;
  readonly status: 'active' | 'settling' | 'archived' | string;
}

export interface SeasonStatsSummary {
  readonly rating: number;
  readonly peakRating?: number;
  readonly wins: number;
  readonly losses: number;
  readonly matchesPlayed: number;
  readonly winStreak?: number;
  readonly bestWinStreak?: number;
  readonly tierName?: string;
  readonly rankWins?: number;
  readonly rankLosses?: number;
}

export interface LobbyResponse {
  readonly firstWeek?: FirstWeek;
  readonly user: User;
  readonly gradeInfo: EffectiveGradeInfo;
  readonly unitProgress?: Readonly<Record<string, number>>;
  readonly wallet: Wallet;
  readonly equippedMecha: UserMecha | null;
  readonly mechas: readonly UserMecha[];
  readonly season: SeasonInfo | null;
  readonly seasonStats: SeasonStatsSummary | null;
  readonly unopenedChests?: number;
  readonly quizSummary?: {
    readonly dailyAnsweredCount: number;
    readonly dailyFullLimit: number;
    readonly dailyLimitReached?: boolean;
    readonly isWeekendLimit?: boolean;
    readonly roundProgress: number;
    readonly roundFirstTryCorrect?: number;
    readonly roundSize: number;
    readonly roundSlots?: readonly QuizSlotState[];
    readonly streak: number;
    readonly focusMode: boolean;
    readonly pendingRetryCount?: number;
  };
  readonly gachaPity?: Readonly<Record<string, GachaPityState>>;
}

export interface LeaderboardBoardMeta {
  readonly key: string;
  readonly label: string;
  readonly unit?: string;
}

export interface LeaderboardEntry {
  readonly rank: number;
  readonly userId: number;
  readonly displayName: string;
  readonly grade?: string;
  readonly mechaId?: MechaId;
  readonly mechaStar?: number;
  readonly wins: number;
  readonly losses: number;
  readonly bestWinStreak?: number;
  readonly rating: number;
  readonly winRate?: number;
  readonly score: number;
  readonly isMe?: boolean;
  readonly vocabMastered?: number;
  readonly vocabLearned?: number;
  readonly vocabDue?: number;
  readonly vocabTotal?: number;
  readonly grammarMastered?: number;
  readonly grammarSeen?: number;
  readonly grammarCorrect?: number;
  readonly grammarTotal?: number;
}

export interface LeaderboardMyRank {
  readonly rank: number | null;
  readonly displayName: string;
  readonly mechaId?: MechaId;
  readonly wins: number;
  readonly losses: number;
  readonly bestWinStreak?: number;
  readonly rating: number;
  readonly score: number;
  readonly gapToPrev?: number | null;
  readonly prevRank?: number | null;
  readonly vocabMastered?: number;
  readonly vocabLearned?: number;
  readonly vocabDue?: number;
  readonly vocabTotal?: number;
  readonly grammarMastered?: number;
  readonly grammarSeen?: number;
  readonly grammarCorrect?: number;
  readonly grammarTotal?: number;
}

export interface LeaderboardResponse {
  readonly board: string;
  readonly seasonId: string;
  readonly season?: SeasonInfo | null;
  readonly boards?: readonly LeaderboardBoardMeta[];
  readonly entries: readonly LeaderboardEntry[];
  readonly myRank: LeaderboardMyRank | null;
  readonly totalPlayers?: number;
}

// ============================================================================
// 5. 做题领奖与 5 题宝箱类型（对齐 V60_QUIZ_ANTIGUESS_SPEC）
// ============================================================================

export type QuizSubject = 'math' | 'english' | 'chinese' | string;
export type QuizQuestionType =
  | 'choice'
  | 'true_false'
  | 'multi_choice'
  | 'fill_number'
  | 'multi_blank'
  | 'fill_text'
  | 'order_tokens'
  | 'listen_choice'
  | 'grid_plot';
export type QuizOrderMode = 'sentence' | 'sequence' | 'spell_chars';
export type QuizInputMode = 'number' | 'text' | 'en' | 'math';
export type QuizFigureKind =
  | 'rect'
  | 'parallelogram'
  | 'triangle'
  | 'trapezoid'
  | 'composite_L'
  | 'shaded_rect_triangle'
  | 'grid_shape'
  | 'fraction_bar'
  | 'fraction_circle'
  | 'cuboid'
  | 'compass_direction'
  | 'double_bar_chart'
  | 'irregular_blob'
  | 'curtain_pull';
export type QuizGridMode =
  | 'symmetry'
  | 'translate'
  | 'triangle_area'
  | 'parallelogram_area'
  | 'trapezoid_area'
  | 'plot_points';
export type QuizDifficulty = 'easy' | 'medium' | 'hard';
export type QuizVerdict = 'correct' | 'wrong' | 'too_fast';
export type QuizChestTier = 'gold' | 'silver' | 'bronze' | 'consolation';
export type QuizSlotState = 'pending' | 'correct' | 'wrong' | 'too_fast';

export interface QuizBlankSpec {
  readonly label: string;
  readonly kind: 'number' | 'text';
  readonly unit?: string;
  readonly placeholder?: string;
}

export interface QuizFigure {
  readonly kind: QuizFigureKind;
  readonly width?: number;
  readonly height?: number;
  readonly length?: number;
  readonly openTop?: boolean;
  readonly base?: number;
  readonly top?: number;
  readonly bottom?: number;
  readonly slant?: number;
  readonly w1?: number;
  readonly h1?: number;
  readonly w2?: number;
  readonly h2?: number;
  readonly cutBase?: number;
  readonly cutHeight?: number;
  readonly variant?: 'acute' | 'right' | 'obtuse' | string;
  readonly unit?: string;
  readonly showAltitude?: boolean;
  readonly label?: string;
  readonly cols?: number;
  readonly rows?: number;
  readonly points?: readonly (readonly [number, number])[];
  readonly shade?: boolean | string;
  readonly num?: number;
  readonly den?: number;
  readonly showFractionLbl?: boolean;
  readonly angleDeg?: number;
  readonly quadrant?: 'NE' | 'NW' | 'SE' | 'SW' | string;
  readonly fromLabel?: string;
  readonly toLabel?: string;
  readonly distanceLabel?: string;
  readonly categories?: readonly string[];
  readonly seriesAName?: string;
  readonly seriesBName?: string;
  readonly seriesA?: readonly number[];
  readonly seriesB?: readonly number[];
}

export interface VocabUnitProgress {
  readonly id: string;
  readonly order: number;
  readonly label: string;
  readonly total: number;
  readonly learned: number;
  readonly mastered: number;
  readonly dueReviewCount?: number;
}

export interface VocabWordItem {
  readonly id: string;
  readonly word: string;
  readonly phonetic?: string;
  readonly pos?: string;
  readonly zh: string;
  readonly unitId: string;
  readonly unitOrder: number;
  readonly example?: string;
  readonly exampleZh?: string;
  readonly timesSeen: number;
  readonly timesCorrect: number;
  readonly masteryLevel?: number;
  readonly srIntervalDays?: number;
  readonly nextReviewAt?: number;
  readonly mastered: boolean;
}

export interface VocabOverview {
  readonly totalWords: number;
  readonly learnedWords: number;
  readonly masteredWords: number;
  readonly dueReviewCount?: number;
  readonly units: readonly VocabUnitProgress[];
  readonly words?: readonly VocabWordItem[];
}

export interface VocabBattleDeck {
  readonly unitOrder: number;
  readonly unitLabel: string;
  readonly totalWords: number;
  readonly learnedWords: number;
  readonly masteredWords: number;
  readonly dueReviewCount: number;
  readonly units: readonly VocabUnitProgress[];
  readonly words: readonly VocabWordItem[];
  readonly distractors: readonly VocabWordItem[];
}

export interface VocabBattleWordOutcome {
  readonly wordId: string;
  readonly correct: boolean;
  readonly elapsedMs?: number;
}

export interface VocabBattleResultRequest {
  readonly unitOrder: number;
  readonly mode: 'solo' | 'duo';
  readonly syncSrs: boolean;
  readonly outcomes: readonly VocabBattleWordOutcome[];
}

export interface VocabBattleResultResponse {
  readonly syncedWords: number;
  readonly totalWords: number;
  readonly learnedWords: number;
  readonly masteredWords: number;
  readonly dueReviewCount: number;
  readonly units: readonly VocabUnitProgress[];
}

export interface VocabRoomPlayer {
  readonly userId: number;
  readonly displayName: string;
  readonly ready: boolean;
}

export interface VocabRoomSummary {
  readonly code: string;
  readonly hostName: string;
  readonly unitOrder: number;
  readonly unitLabel: string;
  readonly promptMode: 'en_to_zh' | 'zh_to_en' | 'mixed';
  readonly status: 'waiting' | 'playing' | 'finished';
  readonly playerCount: number;
  readonly createdAtMs: number;
}

export interface VocabRoomView {
  readonly code: string;
  readonly unitOrder: number;
  readonly unitLabel: string;
  readonly promptMode: 'en_to_zh' | 'zh_to_en' | 'mixed';
  readonly status: 'waiting' | 'playing' | 'finished';
  readonly host: VocabRoomPlayer;
  readonly guest?: VocabRoomPlayer;
  readonly matchId: number;
  readonly winner?: 'left' | 'right' | 'draw';
  readonly endReason?: string;
  readonly updatedAtMs: number;
}

export interface VocabRoomSideSnap {
  readonly nestHp: number;
  readonly nestMaxHp: number;
  readonly shieldHp: number;
  readonly shieldTimer: number;
  readonly energy: number;
  readonly maxEnergy: number;
  readonly streak: number;
  readonly maxStreak: number;
  readonly answered: number;
  readonly correct: number;
  readonly summoned: number;
  readonly skillsUsed: number;
}

export interface VocabRoomUnitSnap {
  readonly id: number;
  readonly side: 'left' | 'right';
  readonly kind: 'stegosaurus' | 'triceratops' | 'pterodactyl' | 'trex';
  readonly x: number;
  readonly laneOffset: number;
  readonly hp: number;
  readonly maxHp: number;
  readonly attacking: boolean;
  readonly hitFlash: boolean;
}

export interface VocabRoomTickSnap {
  readonly matchId: number;
  readonly seq: number;
  readonly timeLeftSec: number;
  readonly doubleGrowth: boolean;
  readonly left: VocabRoomSideSnap;
  readonly right: VocabRoomSideSnap;
  readonly units: readonly VocabRoomUnitSnap[];
}

export interface VocabRoomActionEvent {
  readonly matchId: number;
  readonly seq: number;
  readonly side: 'left' | 'right';
  readonly kind: 'answer' | 'skill' | 'double_growth';
  readonly correct?: boolean;
  readonly dinoKind?: string;
  readonly dinoTier?: number;
  readonly skill?: 'meteor' | 'shield' | 'reinforce';
  readonly targets?: readonly number[];
  readonly timestampMs: number;
}

export interface VocabRoomEventHandlers {
  readonly onStatusChange?: (status: RoomStreamStatus) => void;
  readonly onState?: (room: VocabRoomView, battle?: VocabRoomTickSnap) => void;
  readonly onUpdate?: (room: VocabRoomView) => void;
  readonly onStart?: (room: VocabRoomView, battle?: VocabRoomTickSnap) => void;
  readonly onAction?: (action: VocabRoomActionEvent) => void;
  readonly onTick?: (battle: VocabRoomTickSnap) => void;
  readonly onFinish?: (room: VocabRoomView, winner: 'left' | 'right' | 'draw', reason?: string, battle?: VocabRoomTickSnap) => void;
  readonly onClosed?: (reason?: string) => void;
}

export interface QuizGridSpec {
  readonly cols: number;
  readonly rows: number;
  readonly mode: QuizGridMode;
  readonly axisX?: number;
  readonly axisY?: number;
  readonly givenPoints?: readonly (readonly [number, number])[];
  readonly targetArea?: number;
  readonly translateDx?: number;
  readonly translateDy?: number;
  readonly promptLabel?: string;
  readonly requiredPointCount?: number;
}

export interface QuizChestItem {
  readonly id?: number;
  readonly setId?: string;
  readonly tier: QuizChestTier;
  readonly label?: string;
  readonly firstTryCorrect: number;
  readonly setSize?: number;
  readonly credits: number;
  readonly alloy: number;
  readonly crystals?: number;
  readonly tickets: number;
  readonly bonusChipId?: string | null;
  readonly opened?: boolean;
  readonly message?: string | null;
}

export interface QuizCooldownCard {
  readonly knowledgeTag: string;
  readonly tipTitle: string;
  readonly tipBody: string;
  readonly downgradedTo: QuizDifficulty;
  readonly lockMs: number;
}

export interface QuizSessionState {
  readonly effectiveGrade?: string;
  readonly effectiveTerm?: 'a' | 'b' | string;
  readonly dailyAnsweredCount: number;
  readonly dailyFullLimit: number;
  readonly dailyHalfLimit: number;
  readonly dailyLimitReached?: boolean;
  readonly isWeekendLimit?: boolean;
  readonly dailyRewardMultiplier: number;
  readonly currentDifficulty: QuizDifficulty;
  readonly streak: number;
  readonly consecutiveWrong: number;
  readonly roundProgress: number;
  readonly roundFirstTryCorrect: number;
  readonly roundSize: number;
  readonly roundSlots: readonly QuizSlotState[];
  readonly focusMode: boolean;
  readonly focusRecoveryStreak: number;
  readonly cooldownUntilMs: number;
  readonly pendingRetryCount: number;
  readonly unopenedChests?: readonly QuizChestItem[];
}

export interface QuizQuestion {
  readonly instanceId: string;
  readonly questionKey: string;
  readonly subject: QuizSubject;
  readonly grade?: string;
  readonly term?: 'a' | 'b' | string;
  readonly unitId?: string;
  readonly unitName?: string;
  readonly unitOrder?: number;
  readonly curriculumTag: string;
  readonly knowledgeTag: string;
  readonly questionType: QuizQuestionType;
  readonly difficulty: QuizDifficulty;
  readonly stem: string;
  readonly options: readonly string[];
  readonly inputHint: string | null;
  readonly unitLabel: string | null;
  readonly hint?: string;
  readonly blanks?: readonly QuizBlankSpec[];
  readonly tokens?: readonly string[];
  readonly orderMode?: QuizOrderMode;
  readonly audioUrl?: string;
  readonly passageId?: string;
  readonly passageTitle?: string;
  readonly passage?: string;
  readonly inputMode?: QuizInputMode;
  readonly figure?: QuizFigure;
  readonly grid?: QuizGridSpec;
  readonly issuedAtMs: number;
  readonly minThinkMs: number;
  readonly isRetry: boolean;
  readonly attemptNo: number;
  readonly rewardEnabled?: boolean;
  readonly session: QuizSessionState;
}

export interface QuizSubmitRequest {
  readonly instanceId: string;
  readonly chosenIndex?: number;
  readonly chosenIndices?: number[];
  readonly answerText?: string;
  readonly answerTexts?: string[];
  readonly orderedTokens?: string[];
  readonly plotPoints?: [number, number][];
}

export interface QuizSubmitResponse {
  readonly instanceId: string;
  readonly verdict: QuizVerdict;
  readonly isAnswerCorrect: boolean;
  readonly correctIndex: number | null;
  readonly correctIndices?: readonly number[];
  readonly correctAnswerDisplay: string;
  readonly transcript?: string;
  readonly correctPoints?: readonly [number, number][];
  readonly explanation: string;
  readonly elapsedMs: number;
  readonly attemptNo: number;
  readonly attemptRewardRatio: number;
  readonly explanationLockMs: number;
  readonly reward: {
    readonly credits: number;
    readonly alloy: number;
    readonly tickets: number;
    readonly crystals?: number;
    readonly battleFuel?: number;
  };
  readonly chestReward: QuizChestItem | null;
  readonly cooldownCard: QuizCooldownCard | null;
  readonly noticeMessage: string | null;
  readonly session: QuizSessionState;
  readonly wallet: Wallet;
  readonly rewardEnabled?: boolean;
}

export interface QuizOpenChestResponse {
  readonly chest: QuizChestItem;
  readonly wallet: Wallet;
  readonly session?: QuizSessionState;
  readonly grantedChips?: readonly UserChipStack[];
}

// ============================================================================
// 6. 抽卡、卡包、养成与对局会话类型
// ============================================================================

interface FirstWeek {
  readonly dueAt?: number;
  readonly giftId?: string;
}

export interface GachaPityState {
  readonly firstWeek?: FirstWeek;
  readonly poolId: string;
  readonly srPityCount: number;
  readonly ssrPityCount: number;
  readonly totalPulls: number;
}

export interface GachaPoolView extends GachaPoolDef {
  readonly pityState?: GachaPityState;
}

export interface GachaPoolsResponse {
  readonly pools: readonly GachaPoolView[];
  readonly pity?: Readonly<Record<string, GachaPityState>>;
  readonly wallet?: Wallet;
}

export interface GachaPullRequest {
  readonly rotatesAt?: number;
  readonly poolId: string;
  readonly count: 1 | 10;
  readonly payWith?: 'tickets' | 'crystals';
  readonly costType?: 'tickets' | 'crystals';
  readonly idempotencyKey?: string;
}

export interface GachaPullItem {
  readonly pullIndex: number;
  readonly rarity: 'R' | 'SR' | 'SSR' | 'UR' | string;
  readonly itemType: 'mecha' | 'chip' | 'alloy' | 'credits' | 'shards' | string;
  readonly refId: string;
  readonly name: string;
  readonly amount: number;
  readonly isNew?: boolean;
  readonly wasDuplicate: boolean;
  readonly convertedShards: number;
  readonly bonusAlloy: number;
}

export interface GachaPullResponse {
  readonly poolId: string;
  readonly batchId?: string;
  readonly idempotentReplay?: boolean;
  readonly costType?: string;
  readonly costAmount?: number;
  readonly items: readonly GachaPullItem[];
  readonly pity: GachaPityState;
  readonly wallet: Wallet;
  readonly mechas?: readonly UserMecha[];
  readonly chips?: readonly UserChipStack[];
}

export interface GachaHistoryEntry {
  readonly id: number;
  readonly batchId: string;
  readonly poolId: string;
  readonly pullIndex: number;
  readonly rarity: string;
  readonly itemType: string;
  readonly refId: string;
  readonly itemName: string;
  readonly amount: number;
  readonly wasDuplicate: boolean;
  readonly convertedShards: number;
  readonly createdAtMs: number;
}

export interface MechaBagPreviewItem extends UserMecha {
  readonly owned: boolean;
  readonly totalWins?: number;
  readonly totalLosses?: number;
}

export interface BagResponse {
  readonly wallet: Wallet;
  readonly activeMechaId?: MechaId;
  readonly mechas: readonly UserMecha[];
  readonly allMechas?: readonly MechaBagPreviewItem[];
  readonly chips: readonly UserChipStack[];
  readonly unopenedChests?: readonly QuizChestItem[];
}

export interface MechaMutationResponse {
  readonly mecha: UserMecha;
  readonly mechas?: readonly UserMecha[];
  readonly wallet?: Wallet;
  readonly chips?: readonly UserChipStack[];
  readonly activeMechaId?: MechaId;
}

export interface MatchMechaModifiers {
  readonly mechaId: MechaId;
  readonly level: number;
  readonly star: number;
  readonly hpMult: number;
  readonly shieldMult: number;
  readonly damageMult: number;
  readonly skillMult: number;
  readonly moveSpeedMult: number;
  readonly critChanceAdd: number;
  readonly critBonus: number;
  readonly energyGainMult: number;
  readonly energyRegenBonus: number;
  readonly powerScore?: number;
  readonly chipSlot1?: string;
  readonly chipSlot2?: string;
}

export interface MatchSession {
  readonly matchId: number;
  readonly matchTicket: string;
  readonly token?: string;
  readonly seasonId?: string;
  readonly seed?: number;
  readonly p1MechaId: MechaId;
  readonly p2MechaId: MechaId;
  readonly p1Level?: number;
  readonly p1Star?: number;
  readonly p1Modifiers?: MatchMechaModifiers;
  readonly p2Modifiers?: MatchMechaModifiers;
  readonly allMatchesFullStatsActive?: boolean;
  readonly allMatchesRanked?: boolean;
  readonly expiresAtMs?: number;
  readonly opponentName?: string;
  readonly battleFuel?: number;
  readonly maxBattleFuel?: number;
  readonly battleFuelProgress?: number;
  readonly questionsPerBattle?: number;
}

export interface MatchStartRequest {
  readonly p1MechaId: MechaId;
  readonly p2MechaId?: MechaId;
  readonly p2Level?: number;
  readonly p2Star?: number;
}

export interface MatchFinishRequest {
  readonly matchId: number | string;
  readonly matchTicket?: string;
  readonly token?: string;
  readonly winnerSlot: 'p1' | 'p2';
  readonly reason: 'ko' | 'timeout';
  readonly durationSec: number;
  readonly totalParries?: number;
  readonly totalDamageDealt?: number;
  readonly maxCombo?: number;
  readonly ultsUsed?: number;
  readonly armorBreaks?: number;
  readonly seed?: number;
  readonly stats?: unknown;
}

export interface MatchFinishResponse {
  readonly matchId: number;
  readonly seasonId?: string;
  readonly winnerSlot?: 'p1' | 'p2';
  readonly userWon: boolean;
  readonly ratingBefore?: number;
  readonly ratingAfter?: number;
  readonly ratingDelta?: number;
  readonly creditsReward: number;
  readonly alloyReward: number;
  readonly wallet?: Wallet;
  readonly seasonStats?: SeasonStatsSummary;
}

// ============================================================================
// 6.5 局域网约战房间与观战加油类型（局域网约战 · 双方各耗 1 燃料 · 不计排位）
// ============================================================================

export type RoomStatus = 'waiting' | 'fighting' | 'finished' | 'closed' | string;
export type RoomSide = 'p1' | 'p2';
export type RoomStreamStatus = 'connecting' | 'connected' | 'reconnecting' | 'closed';

export interface RoomSlot {
  readonly userId: number;
  readonly displayName: string;
  readonly grade?: string;
  readonly mechaId: MechaId;
  readonly level: number;
  readonly star: number;
  readonly ready: boolean;
  readonly modifiers?: MatchMechaModifiers;
  readonly cheers: number;
  readonly lastCheerAtMs?: number;
}

export interface RoomFinishResult {
  readonly winnerSlot: RoomSide;
  readonly winnerUserId?: number;
  readonly winnerName?: string;
  readonly reason: 'ko' | 'timeout';
  readonly durationSec: number;
  readonly p1Cheers: number;
  readonly p2Cheers: number;
  readonly finishedAtMs?: number;
}

export interface RoomCheerEvent {
  readonly code?: string;
  readonly cheerSeq: number;
  readonly side: RoomSide;
  readonly userId?: number;
  readonly displayName: string;
  readonly mechaId?: MechaId;
  readonly energyGain: number;
  readonly healPct: number;
  readonly p1Cheers: number;
  readonly p2Cheers: number;
  readonly sideCheers?: number;
  readonly maxCheersPerSide?: number;
  readonly cooldownMs?: number;
  readonly createdAtMs?: number;
}

export interface RoomView {
  readonly code: string;
  readonly status: RoomStatus;
  readonly fairMode?: boolean;
  readonly seed?: number;
  readonly roundNo?: number;
  readonly maxCheersPerSide: number;
  readonly cheerCooldownMs: number;
  readonly host: RoomSlot;
  readonly guest: RoomSlot | null;
  readonly guestLeft?: boolean;
  readonly p1Cheers: number;
  readonly p2Cheers: number;
  readonly lastCheerSeq: number;
  readonly viewerCount?: number;
  readonly startedAtMs?: number;
  readonly mySide?: RoomSide | 'spectator';
  readonly myUserId?: number;
  readonly finish?: RoomFinishResult | null;
  readonly createdAtMs?: number;
  readonly updatedAtMs?: number;
}

export interface RoomSummary {
  readonly code: string;
  readonly status: RoomStatus;
  readonly fairMode?: boolean;
  readonly hostName: string;
  readonly hostMechaId: MechaId;
  readonly hostLevel?: number;
  readonly hostStar?: number;
  readonly guestName?: string;
  readonly guestMechaId?: MechaId;
  readonly cheerP1?: number;
  readonly cheerP2?: number;
  readonly viewerCount?: number;
  readonly playerCount: number;
  readonly maxPlayers: number;
  readonly createdAtMs?: number;
  readonly updatedAtMs?: number;
}

export interface RoomEventHandlers {
  readonly onState?: (room: RoomView) => void;
  readonly onUpdate?: (room: RoomView) => void;
  readonly onStart?: (room: RoomView) => void;
  readonly onCheer?: (event: RoomCheerEvent, room?: RoomView) => void;
  readonly onFinish?: (room: RoomView) => void;
  readonly onClosed?: (reason?: string) => void;
  readonly onStatusChange?: (status: RoomStreamStatus) => void;
}

// ============================================================================
// 7. JSON 字段兼容规范化工具（兼容 snake_case / camelCase 服务端响应）
// ============================================================================

type AnyRec = Record<string, unknown>;

function pick<T>(obj: AnyRec, camel: string, snake: string, fallback: T): T {
  if (obj[camel] !== undefined) return obj[camel] as T;
  if (obj[snake] !== undefined) return obj[snake] as T;
  return fallback;
}

function normalizeQuizChest(raw: unknown): QuizChestItem | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as AnyRec;
  const tierRaw = String(pick(o, 'tier', 'tier', 'consolation'));
  const tier: QuizChestTier =
    tierRaw === 'gold' || tierRaw === 'silver' || tierRaw === 'bronze' ? tierRaw : 'consolation';
  return {
    id: o.id !== undefined ? Number(o.id) : undefined,
    setId: pick<string | undefined>(o, 'setId', 'set_id', undefined),
    tier,
    label: pick<string | undefined>(o, 'label', 'label', undefined),
    firstTryCorrect: Number(pick(o, 'firstTryCorrect', 'first_try_correct', 0)),
    setSize: Number(pick(o, 'setSize', 'set_size', 5)),
    credits: Number(o.credits ?? 0),
    alloy: Number(pick(o, 'alloy', 'alloys', 0)),
    crystals: Number(o.crystals ?? 0),
    tickets: Number(o.tickets ?? 0),
    bonusChipId: pick<string | null>(o, 'bonusChipId', 'bonus_chip_id', null),
    opened: o.opened !== undefined ? Boolean(o.opened) : undefined,
    message: pick<string | null>(o, 'message', 'message', null),
  };
}

function normalizeQuizSession(raw: unknown): QuizSessionState {
  const o = (raw && typeof raw === 'object' ? raw : {}) as AnyRec;
  const rawSlots = pick<unknown[]>(o, 'roundSlots', 'round_slots', []);
  const roundSize = Math.max(1, Number(pick(o, 'roundSize', 'set_size', rawSlots.length || 5)));
  const roundSlots: QuizSlotState[] = [];
  for (let i = 0; i < roundSize; i++) {
    const s = rawSlots[i];
    if (s === 'correct' || s === 'wrong' || s === 'too_fast') {
      roundSlots.push(s);
    } else {
      roundSlots.push('pending');
    }
  }
  const rawChests = pick<unknown[]>(o, 'unopenedChests', 'unopened_chests', []);
  const unopenedChests: QuizChestItem[] = [];
  if (Array.isArray(rawChests)) {
    for (const c of rawChests) {
      const norm = normalizeQuizChest(c);
      if (norm) unopenedChests.push(norm);
    }
  }
  const diffRaw = String(pick(o, 'currentDifficulty', 'current_difficulty', 'easy'));
  const currentDifficulty: QuizDifficulty =
    diffRaw === 'medium' || diffRaw === 'hard' ? diffRaw : 'easy';

  const dailyAnsweredCount = Number(pick(o, 'dailyAnsweredCount', 'daily_answered_count', 0));
  const dailyFullLimit = Number(pick(o, 'dailyFullLimit', 'daily_full_limit', 30));
  const dailyLimitReachedRaw = pick<unknown>(o, 'dailyLimitReached', 'daily_limit_reached', undefined);
  const dailyLimitReached =
    dailyLimitReachedRaw !== undefined
      ? Boolean(dailyLimitReachedRaw)
      : dailyFullLimit > 0 && dailyAnsweredCount >= dailyFullLimit;
  const isWeekendLimit = Boolean(pick(o, 'isWeekendLimit', 'is_weekend_limit', false));

  return {
    effectiveGrade: o.effectiveGrade !== undefined ? String(o.effectiveGrade) : undefined,
    effectiveTerm: o.effectiveTerm !== undefined ? String(o.effectiveTerm) : undefined,
    dailyAnsweredCount,
    dailyFullLimit,
    dailyHalfLimit: Number(pick(o, 'dailyHalfLimit', 'daily_half_limit', dailyFullLimit)),
    dailyLimitReached,
    isWeekendLimit,
    dailyRewardMultiplier: Number(pick(o, 'dailyRewardMultiplier', 'daily_reward_multiplier', dailyLimitReached ? 0 : 1)),
    currentDifficulty,
    streak: Number(o.streak ?? 0),
    consecutiveWrong: Number(pick(o, 'consecutiveWrong', 'consecutive_wrong', 0)),
    roundProgress: Number(pick(o, 'roundProgress', 'round_progress', 0)),
    roundFirstTryCorrect: Number(pick(o, 'roundFirstTryCorrect', 'round_first_try_correct', 0)),
    roundSize,
    roundSlots,
    focusMode: Boolean(pick(o, 'focusMode', 'focus_mode', false)),
    focusRecoveryStreak: Number(pick(o, 'focusRecoveryStreak', 'focus_recovery_streak', 0)),
    cooldownUntilMs: Number(pick(o, 'cooldownUntilMs', 'cooldown_until_ms', 0)),
    pendingRetryCount: Number(pick(o, 'pendingRetryCount', 'pending_retry_count', 0)),
    unopenedChests,
  };
}

const VALID_QUIZ_TYPES = new Set<QuizQuestionType>([
  'choice',
  'true_false',
  'multi_choice',
  'fill_number',
  'multi_blank',
  'fill_text',
  'order_tokens',
  'listen_choice',
  'grid_plot',
]);

const VALID_FIGURE_KINDS = new Set<QuizFigureKind>([
  'rect',
  'parallelogram',
  'triangle',
  'trapezoid',
  'composite_L',
  'shaded_rect_triangle',
  'grid_shape',
  'fraction_bar',
  'fraction_circle',
  'cuboid',
  'compass_direction',
  'double_bar_chart',
  'irregular_blob',
  'curtain_pull',
]);

const VALID_GRID_MODES = new Set<QuizGridMode>([
  'symmetry',
  'translate',
  'triangle_area',
  'parallelogram_area',
  'trapezoid_area',
  'plot_points',
]);

function optNum(obj: AnyRec, camel: string, snake: string): number | undefined {
  const v = obj[camel] !== undefined ? obj[camel] : obj[snake];
  if (v === undefined || v === null || v === '') return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
}

function normalizePoints(raw: unknown): [number, number][] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: [number, number][] = [];
  for (const item of raw) {
    if (Array.isArray(item) && item.length >= 2) {
      const x = Number(item[0]);
      const y = Number(item[1]);
      if (Number.isFinite(x) && Number.isFinite(y)) {
        out.push([x, y]);
      }
    }
  }
  return out;
}

function normalizeQuizFigure(raw: unknown): QuizFigure | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const o = raw as AnyRec;
  const kindRaw = String(o.kind ?? '') as QuizFigureKind;
  if (!VALID_FIGURE_KINDS.has(kindRaw)) return undefined;
  const showAltRaw = pick<unknown>(o, 'showAltitude', 'show_altitude', undefined);
  const showFracRaw = pick<unknown>(o, 'showFractionLbl', 'show_fraction_lbl', undefined);
  const openTopRaw = pick<unknown>(o, 'openTop', 'open_top', undefined);
  const unitRaw = o.unit;
  const labelRaw = o.label;
  const shadeRaw = o.shade;
  const variantRaw = o.variant;
  const quadrantRaw = o.quadrant;
  const fromLabelRaw = pick<unknown>(o, 'fromLabel', 'from_label', undefined);
  const toLabelRaw = pick<unknown>(o, 'toLabel', 'to_label', undefined);
  const distLabelRaw = pick<unknown>(o, 'distanceLabel', 'distance_label', undefined);
  const seriesANameRaw = pick<unknown>(o, 'seriesAName', 'series_a_name', undefined);
  const seriesBNameRaw = pick<unknown>(o, 'seriesBName', 'series_b_name', undefined);
  const rawCats = Array.isArray(o.categories)
    ? o.categories.map((c) => String(c))
    : undefined;
  const rawSeriesA = pick<unknown>(o, 'seriesA', 'series_a', undefined);
  const rawSeriesB = pick<unknown>(o, 'seriesB', 'series_b', undefined);
  const toNumArr = (arr: unknown): number[] | undefined => {
    if (!Array.isArray(arr)) return undefined;
    const out: number[] = [];
    for (const v of arr) {
      const n = Number(v);
      if (!Number.isFinite(n)) return [];
      out.push(n);
    }
    return out;
  };
  return {
    kind: kindRaw,
    width: optNum(o, 'width', 'width'),
    height: optNum(o, 'height', 'height'),
    length: optNum(o, 'length', 'length'),
    openTop: openTopRaw !== undefined ? Boolean(openTopRaw) : undefined,
    base: optNum(o, 'base', 'base'),
    top: optNum(o, 'top', 'top'),
    bottom: optNum(o, 'bottom', 'bottom'),
    slant: optNum(o, 'slant', 'slant'),
    w1: optNum(o, 'w1', 'w1'),
    h1: optNum(o, 'h1', 'h1'),
    w2: optNum(o, 'w2', 'w2'),
    h2: optNum(o, 'h2', 'h2'),
    cutBase: optNum(o, 'cutBase', 'cut_base'),
    cutHeight: optNum(o, 'cutHeight', 'cut_height'),
    variant: typeof variantRaw === 'string' && variantRaw.trim() ? variantRaw.trim() : undefined,
    unit: typeof unitRaw === 'string' && unitRaw.trim() ? unitRaw.trim() : undefined,
    showAltitude: showAltRaw !== undefined ? Boolean(showAltRaw) : undefined,
    label: typeof labelRaw === 'string' && labelRaw.trim() ? labelRaw.trim() : undefined,
    cols: optNum(o, 'cols', 'cols'),
    rows: optNum(o, 'rows', 'rows'),
    points: normalizePoints(o.points),
    shade:
      typeof shadeRaw === 'boolean'
        ? shadeRaw
        : typeof shadeRaw === 'string' && shadeRaw.trim()
        ? shadeRaw.trim()
        : undefined,
    num: optNum(o, 'num', 'num'),
    den: optNum(o, 'den', 'den'),
    showFractionLbl: showFracRaw !== undefined ? Boolean(showFracRaw) : undefined,
    angleDeg: optNum(o, 'angleDeg', 'angle_deg'),
    quadrant: typeof quadrantRaw === 'string' && quadrantRaw.trim() ? quadrantRaw.trim().toUpperCase() : undefined,
    fromLabel: typeof fromLabelRaw === 'string' && fromLabelRaw.trim() ? fromLabelRaw.trim() : undefined,
    toLabel: typeof toLabelRaw === 'string' && toLabelRaw.trim() ? toLabelRaw.trim() : undefined,
    distanceLabel: typeof distLabelRaw === 'string' && distLabelRaw.trim() ? distLabelRaw.trim() : undefined,
    categories: rawCats,
    seriesAName: typeof seriesANameRaw === 'string' && seriesANameRaw.trim() ? seriesANameRaw.trim() : undefined,
    seriesBName: typeof seriesBNameRaw === 'string' && seriesBNameRaw.trim() ? seriesBNameRaw.trim() : undefined,
    seriesA: toNumArr(rawSeriesA),
    seriesB: toNumArr(rawSeriesB),
  };
}

function normalizeQuizGrid(raw: unknown): QuizGridSpec | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const o = raw as AnyRec;
  const modeRaw = String(o.mode ?? 'plot_points') as QuizGridMode;
  const mode: QuizGridMode = VALID_GRID_MODES.has(modeRaw) ? modeRaw : 'plot_points';
  const promptRaw = pick<unknown>(o, 'promptLabel', 'prompt_label', undefined);
  return {
    cols: Math.max(2, Math.min(20, Math.round(Number(o.cols ?? 10)))),
    rows: Math.max(2, Math.min(16, Math.round(Number(o.rows ?? 6)))),
    mode,
    axisX: optNum(o, 'axisX', 'axis_x'),
    axisY: optNum(o, 'axisY', 'axis_y'),
    givenPoints: normalizePoints(pick<unknown>(o, 'givenPoints', 'given_points', undefined)),
    targetArea: optNum(o, 'targetArea', 'target_area'),
    translateDx: optNum(o, 'translateDx', 'translate_dx'),
    translateDy: optNum(o, 'translateDy', 'translate_dy'),
    promptLabel: typeof promptRaw === 'string' && promptRaw.trim() ? promptRaw.trim() : undefined,
    requiredPointCount: optNum(o, 'requiredPointCount', 'required_point_count'),
  };
}

function normalizeQuizQuestion(raw: unknown): QuizQuestion {
  const o = (raw && typeof raw === 'object' ? raw : {}) as AnyRec;
  const qTypeRaw = String(pick(o, 'questionType', 'question_type', 'choice')) as QuizQuestionType;
  const questionType: QuizQuestionType = VALID_QUIZ_TYPES.has(qTypeRaw) ? qTypeRaw : 'choice';
  const diffRaw = String(o.difficulty ?? 'easy');
  const difficulty: QuizDifficulty =
    diffRaw === 'medium' || diffRaw === 'hard' ? diffRaw : 'easy';
  const optionsRaw = o.options;
  const options = Array.isArray(optionsRaw) ? optionsRaw.map((x) => String(x)) : [];

  const blanksRaw = o.blanks;
  const blanks: QuizBlankSpec[] | undefined = Array.isArray(blanksRaw)
    ? blanksRaw.map((item) => {
        const bo = (item && typeof item === 'object' ? item : {}) as AnyRec;
        const unit = bo.unit !== undefined && String(bo.unit).trim() ? String(bo.unit).trim() : undefined;
        const placeholder =
          bo.placeholder !== undefined && String(bo.placeholder).trim()
            ? String(bo.placeholder).trim()
            : undefined;
        return {
          label: String(bo.label ?? ''),
          kind: bo.kind === 'text' ? 'text' : 'number',
          unit,
          placeholder,
        };
      })
    : undefined;

  const tokensRaw = o.tokens;
  const tokens = Array.isArray(tokensRaw) ? tokensRaw.map((x) => String(x)) : undefined;

  const orderModeRaw = String(pick(o, 'orderMode', 'order_mode', ''));
  const orderMode: QuizOrderMode | undefined =
    orderModeRaw === 'sentence' || orderModeRaw === 'sequence' || orderModeRaw === 'spell_chars'
      ? orderModeRaw
      : undefined;

  const inputModeRaw = String(pick(o, 'inputMode', 'input_mode', ''));
  const inputMode: QuizInputMode | undefined =
    inputModeRaw === 'number' ||
    inputModeRaw === 'text' ||
    inputModeRaw === 'en' ||
    inputModeRaw === 'math'
      ? inputModeRaw
      : undefined;

  const audioUrlRaw = String(pick(o, 'audioUrl', 'audio_url', '')).trim();
  const passageIdRaw = String(pick(o, 'passageId', 'passage_id', '')).trim();
  const passageTitleRaw = String(pick(o, 'passageTitle', 'passage_title', '')).trim();
  const passageRaw = typeof o.passage === 'string' && o.passage.trim() ? o.passage : undefined;

  return {
    instanceId: String(pick(o, 'instanceId', 'instance_id', '')),
    questionKey: String(pick(o, 'questionKey', 'question_key', '')),
    subject: String(o.subject ?? 'math'),
    grade: o.grade !== undefined ? String(o.grade) : undefined,
    term: o.term !== undefined ? String(o.term) : undefined,
    unitId: pick<string | undefined>(o, 'unitId', 'unit_id', undefined),
    unitName: pick<string | undefined>(o, 'unitName', 'unit_name', undefined),
    unitOrder: o.unit_order !== undefined ? Number(o.unit_order) : o.unitOrder !== undefined ? Number(o.unitOrder) : undefined,
    curriculumTag: String(pick(o, 'curriculumTag', 'curriculum_tag', '')),
    knowledgeTag: String(pick(o, 'knowledgeTag', 'knowledge_tag', '')),
    questionType,
    difficulty,
    stem: String(pick(o, 'stem', 'prompt', '')),
    options,
    inputHint: pick<string | null>(o, 'inputHint', 'input_hint', null),
    unitLabel: pick<string | null>(o, 'unitLabel', 'unit_label', null),
    hint: String(o.hint ?? '').trim() || undefined,
    blanks,
    tokens,
    orderMode,
    audioUrl: audioUrlRaw || undefined,
    passageId: passageIdRaw || undefined,
    passageTitle: passageTitleRaw || undefined,
    passage: passageRaw,
    inputMode,
    figure: normalizeQuizFigure(o.figure),
    grid: normalizeQuizGrid(o.grid),
    issuedAtMs: Number(pick(o, 'issuedAtMs', 'issued_at_ms', Date.now())),
    minThinkMs: Number(pick(o, 'minThinkMs', 'min_think_ms', 2500)),
    isRetry: Boolean(pick(o, 'isRetry', 'is_retry', false)),
    attemptNo: Number(pick(o, 'attemptNo', 'attempt_no', 1)),
    rewardEnabled: (() => {
      const re = pick<unknown>(o, 'rewardEnabled', 'reward_enabled', undefined);
      return re === undefined ? true : Boolean(re);
    })(),
    session: normalizeQuizSession(o.session),
  };
}

function normalizeQuizSubmitResponse(raw: unknown): QuizSubmitResponse {
  const o = (raw && typeof raw === 'object' ? raw : {}) as AnyRec;
  const verdictRaw = String(o.verdict ?? 'wrong');
  const verdict: QuizVerdict =
    verdictRaw === 'correct' || verdictRaw === 'too_fast' ? verdictRaw : 'wrong';
  const rewardObj = (o.reward && typeof o.reward === 'object' ? o.reward : {}) as AnyRec;
  const walletObj = (o.wallet && typeof o.wallet === 'object' ? o.wallet : {}) as AnyRec;
  const cdRaw = pick<AnyRec | null>(o, 'cooldownCard', 'cooldown_card', null);
  const cooldownCard: QuizCooldownCard | null = cdRaw
    ? {
        knowledgeTag: String(pick(cdRaw, 'knowledgeTag', 'knowledge_tag', '')),
        tipTitle: String(pick(cdRaw, 'tipTitle', 'tip_title', '小休一下，充能再战')),
        tipBody: String(pick(cdRaw, 'tipBody', 'tip_body', '')),
        downgradedTo: (() => {
          const d = String(pick(cdRaw, 'downgradedTo', 'downgraded_to', 'easy'));
          return d === 'medium' || d === 'hard' ? d : 'easy';
        })(),
        lockMs: Number(pick(cdRaw, 'lockMs', 'lock_ms', 10000)),
      }
    : null;

  const rawCorrectIndices = pick<unknown>(o, 'correctIndices', 'correct_indices', undefined);
  const correctIndices = Array.isArray(rawCorrectIndices)
    ? rawCorrectIndices.map(Number).filter(Number.isFinite)
    : undefined;
  const rawTranscript = typeof o.transcript === 'string' && o.transcript.trim() ? o.transcript.trim() : undefined;
  const correctPoints = normalizePoints(pick<unknown>(o, 'correctPoints', 'correct_points', undefined));

  return {
    instanceId: String(pick(o, 'instanceId', 'instance_id', '')),
    verdict,
    isAnswerCorrect: Boolean(pick(o, 'isAnswerCorrect', 'is_answer_correct', verdict === 'correct')),
    correctIndex: pick<number | null>(o, 'correctIndex', 'correct_index', null),
    correctIndices,
    correctAnswerDisplay: String(pick(o, 'correctAnswerDisplay', 'correct_answer_display', '')),
    transcript: rawTranscript,
    correctPoints,
    explanation: String(o.explanation ?? ''),
    elapsedMs: Number(pick(o, 'elapsedMs', 'elapsed_ms', 0)),
    attemptNo: Number(pick(o, 'attemptNo', 'attempt_no', 1)),
    attemptRewardRatio: Number(pick(o, 'attemptRewardRatio', 'attempt_reward_ratio', 0)),
    explanationLockMs: Number(pick(o, 'explanationLockMs', 'explanation_lock_ms', 0)),
    reward: {
      credits: Number(rewardObj.credits ?? 0),
      alloy: Number(pick(rewardObj, 'alloy', 'alloys', 0)),
      tickets: Number(rewardObj.tickets ?? 0),
      crystals: Number(rewardObj.crystals ?? 0),
      battleFuel: Number(pick(rewardObj, 'battleFuel', 'battle_fuel', 0)),
    },
    chestReward: normalizeQuizChest(pick(o, 'chestReward', 'chest_reward', null)),
    cooldownCard,
    noticeMessage: pick<string | null>(o, 'noticeMessage', 'notice_message', null),
    session: normalizeQuizSession(o.session),
    wallet: normalizeWallet(walletObj),
    rewardEnabled: (() => {
      const re = pick<unknown>(o, 'rewardEnabled', 'reward_enabled', undefined);
      return re === undefined ? true : Boolean(re);
    })(),
  };
}

function normalizeWallet(raw: unknown): Wallet {
  const o = (raw && typeof raw === 'object' ? raw : {}) as AnyRec;
  const bf = pick<unknown>(o, 'battleFuel', 'battle_fuel', undefined);
  const mbf = pick<unknown>(o, 'maxBattleFuel', 'max_battle_fuel', undefined);
  const bfp = pick<unknown>(o, 'battleFuelProgress', 'battle_fuel_progress', undefined);
  const qpb = pick<unknown>(o, 'questionsPerBattle', 'questions_per_battle', undefined);
  return {
    credits: Number(o.credits ?? 0),
    alloy: Number(pick(o, 'alloy', 'alloys', 0)),
    crystals: Number(o.crystals ?? 0),
    tickets: Number(o.tickets ?? 0),
    battleFuel: bf !== undefined ? Number(bf) : undefined,
    maxBattleFuel: mbf !== undefined ? Number(mbf) : undefined,
    battleFuelProgress: bfp !== undefined ? Number(bfp) : undefined,
    questionsPerBattle: qpb !== undefined ? Number(qpb) : undefined,
  };
}

function normalizeUserMecha(raw: unknown, activeMechaId?: string): MechaBagPreviewItem {
  const o = (raw && typeof raw === 'object' ? raw : {}) as AnyRec;
  const mechaId = String(pick(o, 'mechaId', 'mecha_id', 'valkyrie'));
  const owned = o.owned !== undefined ? Boolean(o.owned) : true;
  const isActive =
    o.isEquipped !== undefined
      ? Boolean(o.isEquipped)
      : o.isActive !== undefined
      ? Boolean(o.isActive)
      : activeMechaId !== undefined && mechaId === activeMechaId;
  return {
    mechaId,
    level: Math.max(1, Number(o.level ?? 1)),
    star: Math.max(0, Number(o.star ?? 0)),
    shards: Math.max(0, Number(o.shards ?? 0)),
    chipSlot1: String(pick(o, 'chipSlot1', 'chip_slot_1', '')),
    chipSlot2: String(pick(o, 'chipSlot2', 'chip_slot_2', '')),
    isEquipped: owned && isActive,
    owned,
    totalWins: o.totalWins !== undefined ? Number(o.totalWins) : undefined,
    totalLosses: o.totalLosses !== undefined ? Number(o.totalLosses) : undefined,
  };
}

function normalizeCombatModifiers(
  raw: unknown,
  mechaId: MechaId,
  level = 1,
  star = 0,
): MatchMechaModifiers | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const o = raw as AnyRec;
  const hpMult = Number(o.hpMult ?? 1) || 1;
  const shieldMult = Number(o.shieldMult ?? 1) || 1;
  const damageMult = Number(o.damageMult ?? 1) || 1;
  const skillMult = Number(o.skillMult ?? damageMult) || damageMult;
  const moveSpeedMult = Number(o.moveSpeedMult ?? 1) || 1;
  const critBonus = Number(o.critBonus ?? o.critChanceAdd ?? 0) || 0;
  const energyRegenBonus =
    o.energyRegenBonus !== undefined
      ? Number(o.energyRegenBonus) || 0
      : o.energyGainMult !== undefined
      ? Math.max(0, Number(o.energyGainMult) - 1)
      : 0;
  return {
    mechaId,
    level: Math.max(1, Number(o.level ?? level)),
    star: Math.max(0, Number(o.star ?? star)),
    hpMult,
    shieldMult,
    damageMult,
    skillMult,
    moveSpeedMult,
    critChanceAdd: critBonus,
    critBonus,
    energyGainMult: 1 + energyRegenBonus,
    energyRegenBonus,
    powerScore: o.powerScore !== undefined ? Number(o.powerScore) : undefined,
    chipSlot1: typeof o.chipSlot1 === 'string' ? o.chipSlot1 : undefined,
    chipSlot2: typeof o.chipSlot2 === 'string' ? o.chipSlot2 : undefined,
  };
}

function normalizeSeasonInfo(raw: unknown): SeasonInfo | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as AnyRec;
  if (!o.id) return null;
  return {
    id: String(o.id),
    name: String(o.name ?? o.id),
    startsAt: Number(pick(o, 'startsAt', 'starts_at', 0)),
    endsAt: Number(pick(o, 'endsAt', 'ends_at', 0)),
    durationDays: Number(pick(o, 'durationDays', 'duration_days', 30)),
    status: String(o.status ?? 'active'),
  };
}

function normalizeSeasonStats(raw: unknown): SeasonStatsSummary | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as AnyRec;
  return {
    rating: Number(o.rating ?? 1000),
    peakRating: o.peakRating !== undefined ? Number(o.peakRating) : undefined,
    wins: Number(o.wins ?? 0),
    losses: Number(o.losses ?? 0),
    matchesPlayed: Number(pick(o, 'matchesPlayed', 'matches_played', 0)),
    winStreak: Number(o.currentWinStreak ?? o.winStreak ?? 0),
    bestWinStreak: Number(o.bestWinStreak ?? 0),
    tierName: typeof o.tierName === 'string' ? o.tierName : undefined,
    rankWins:
      o.winsRank !== undefined && o.winsRank !== null
        ? Number(o.winsRank)
        : o.rankWins !== undefined && o.rankWins !== null
        ? Number(o.rankWins)
        : undefined,
    rankLosses:
      o.lossesRank !== undefined && o.lossesRank !== null
        ? Number(o.lossesRank)
        : o.rankLosses !== undefined && o.rankLosses !== null
        ? Number(o.rankLosses)
        : undefined,
  };
}

function resolveBoardUnit(boardKey: string, rawUnit?: unknown): string {
  if (typeof rawUnit === 'string' && rawUnit.trim()) return rawUnit.trim();
  switch (boardKey) {
    case 'wins':
      return '胜';
    case 'best_streak':
      return '连胜';
    case 'losses':
      return '负';
    case 'vocab_mastery':
      return '词';
    case 'grammar_mastery':
      return '题';
    default:
      return '';
  }
}

function cleanDisplayName(rawName: unknown, rawUsername: unknown, fallback: string): string {
  const dn = typeof rawName === 'string' ? rawName.trim() : '';
  if (dn) return dn;
  const un = typeof rawUsername === 'string' ? rawUsername.trim() : '';
  if (un) return un;
  return fallback;
}

function extractBoardScore(boardType: string, o: AnyRec): number {
  if (boardType === 'vocab_mastery') {
    const vm = optNum(o, 'vocabMastered', 'vocab_mastered');
    if (vm !== undefined) return vm;
    if (o.score !== undefined) return Number(o.score);
    return 0;
  }
  if (boardType === 'grammar_mastery') {
    const gm = optNum(o, 'grammarMastered', 'grammar_mastered');
    if (gm !== undefined) return gm;
    if (o.score !== undefined) return Number(o.score);
    return 0;
  }
  if (o.score !== undefined) return Number(o.score);
  switch (boardType) {
    case 'losses':
      return Number(o.losses ?? 0);
    case 'net_wins':
      return Number(o.wins ?? 0) - Number(o.losses ?? 0);
    case 'win_rate':
      return Math.round(Number(o.winRate ?? 0) * 100);
    case 'best_streak':
      return Number(o.bestWinStreak ?? 0);
    case 'total_parries':
      return Number(o.totalParries ?? 0);
    case 'wins':
    default:
      return Number(o.wins ?? 0);
  }
}

function normalizeStudyFields(o: AnyRec) {
  return {
    vocabMastered: optNum(o, 'vocabMastered', 'vocab_mastered'),
    vocabLearned: optNum(o, 'vocabLearned', 'vocab_learned'),
    vocabDue: optNum(o, 'vocabDue', 'vocab_due'),
    vocabTotal: optNum(o, 'vocabTotal', 'vocab_total'),
    grammarMastered: optNum(o, 'grammarMastered', 'grammar_mastered'),
    grammarSeen: optNum(o, 'grammarSeen', 'grammar_seen'),
    grammarCorrect: optNum(o, 'grammarCorrect', 'grammar_correct'),
    grammarTotal: optNum(o, 'grammarTotal', 'grammar_total'),
  };
}

function normalizeLeaderboardResponse(raw: unknown, fallbackBoard = 'wins'): LeaderboardResponse {
  const o = (raw && typeof raw === 'object' ? raw : {}) as AnyRec;
  const board = String(o.boardType ?? o.board ?? fallbackBoard);
  const season = normalizeSeasonInfo(o.season);
  const seasonId = String(o.seasonId ?? season?.id ?? '');

  const rawBoards = Array.isArray(o.availableBoards)
    ? o.availableBoards
    : Array.isArray(o.boards)
    ? o.boards
    : [];
  const boards: LeaderboardBoardMeta[] = [];
  for (const b of rawBoards) {
    if (!b || typeof b !== 'object') continue;
    const bo = b as AnyRec;
    if (bo.enabled === false) continue;
    const key = String(bo.type ?? bo.key ?? '');
    if (!key) continue;
    const label = String(bo.label ?? key);
    const unit = resolveBoardUnit(key, bo.unit);
    boards.push({ key, label, unit });
  }

  const rawEntries = Array.isArray(o.entries) ? o.entries : [];
  const entries: LeaderboardEntry[] = rawEntries.map((item, idx) => {
    const e = (item && typeof item === 'object' ? item : {}) as AnyRec;
    const wins = Number(e.wins ?? 0);
    const losses = Number(e.losses ?? 0);
    const matchesPlayed = Number(e.matchesPlayed ?? wins + losses);
    const winRate =
      e.winRate !== undefined
        ? Number(e.winRate)
        : matchesPlayed > 0
        ? wins / matchesPlayed
        : 0;
    const study = normalizeStudyFields(e);
    return {
      rank: Number(e.rank ?? idx + 1),
      userId: Number(e.userId ?? 0),
      displayName: cleanDisplayName(e.displayName, e.username, '机师'),
      grade:
        typeof e.effectiveGrade === 'string'
          ? e.effectiveGrade
          : typeof e.grade === 'string'
          ? e.grade
          : undefined,
      mechaId:
        typeof e.activeMechaId === 'string'
          ? e.activeMechaId
          : typeof e.mechaId === 'string'
          ? e.mechaId
          : undefined,
      mechaStar: e.mechaStar !== undefined ? Number(e.mechaStar) : undefined,
      wins,
      losses,
      bestWinStreak: e.bestWinStreak !== undefined ? Number(e.bestWinStreak) : undefined,
      rating: Number(e.rating ?? 1000),
      winRate,
      score: extractBoardScore(board, e),
      isMe: Boolean(e.isMe),
      ...study,
    };
  });

  let myRank: LeaderboardMyRank | null = null;
  const rawMyEntry = o.myEntry && typeof o.myEntry === 'object' ? (o.myEntry as AnyRec) : null;
  if (rawMyEntry) {
    const rankNum =
      o.myRank !== undefined && o.myRank !== null
        ? Number(o.myRank)
        : rawMyEntry.rank !== undefined && rawMyEntry.rank !== null
        ? Number(rawMyEntry.rank)
        : null;
    myRank = {
      rank: rankNum,
      displayName: cleanDisplayName(rawMyEntry.displayName, rawMyEntry.username, '我'),
      mechaId:
        typeof rawMyEntry.activeMechaId === 'string'
          ? rawMyEntry.activeMechaId
          : typeof rawMyEntry.mechaId === 'string'
          ? rawMyEntry.mechaId
          : undefined,
      wins: Number(rawMyEntry.wins ?? 0),
      losses: Number(rawMyEntry.losses ?? 0),
      bestWinStreak: rawMyEntry.bestWinStreak !== undefined ? Number(rawMyEntry.bestWinStreak) : undefined,
      rating: Number(rawMyEntry.rating ?? 1000),
      score: extractBoardScore(board, rawMyEntry),
      ...normalizeStudyFields(rawMyEntry),
    };
  } else if (o.myRank && typeof o.myRank === 'object') {
    const mr = o.myRank as AnyRec;
    myRank = {
      rank: mr.rank !== undefined && mr.rank !== null ? Number(mr.rank) : null,
      displayName: cleanDisplayName(mr.displayName, mr.username, '我'),
      mechaId: typeof mr.mechaId === 'string' ? mr.mechaId : undefined,
      wins: Number(mr.wins ?? 0),
      losses: Number(mr.losses ?? 0),
      bestWinStreak: mr.bestWinStreak !== undefined ? Number(mr.bestWinStreak) : undefined,
      rating: Number(mr.rating ?? 1000),
      score: extractBoardScore(board, mr),
      gapToPrev: mr.gapToPrev !== undefined ? Number(mr.gapToPrev) : null,
      prevRank: mr.prevRank !== undefined ? Number(mr.prevRank) : null,
      ...normalizeStudyFields(mr),
    };
  }

  return {
    board,
    seasonId,
    season,
    boards: boards.length > 0 ? boards : undefined,
    entries,
    myRank,
    totalPlayers: o.total !== undefined ? Number(o.total) : o.totalPlayers !== undefined ? Number(o.totalPlayers) : entries.length,
  };
}

function normalizeRoomSide(raw: unknown, fallback: RoomSide = 'p1'): RoomSide {
  return raw === 'p2' ? 'p2' : raw === 'p1' ? 'p1' : fallback;
}

function normalizeRoomSlot(raw: unknown, fallbackMecha: MechaId = 'valkyrie'): RoomSlot {
  const o = (raw && typeof raw === 'object' ? raw : {}) as AnyRec;
  const mechaId = String(pick(o, 'mechaId', 'mecha_id', fallbackMecha)) || fallbackMecha;
  const level = Math.max(1, Number(o.level ?? 1));
  const star = Math.max(0, Number(o.star ?? 0));
  const rawMod = pick<unknown>(o, 'modifiers', 'combatModifiers', undefined);
  return {
    userId: Number(pick(o, 'userId', 'user_id', 0)),
    displayName: cleanDisplayName(
      pick(o, 'displayName', 'display_name', ''),
      o.username,
      '机师',
    ),
    grade:
      typeof o.effectiveGrade === 'string'
        ? o.effectiveGrade
        : typeof o.grade === 'string'
        ? o.grade
        : undefined,
    mechaId,
    level,
    star,
    ready: Boolean(o.ready),
    modifiers: normalizeCombatModifiers(rawMod, mechaId, level, star),
    cheers: Math.max(0, Number(pick(o, 'cheers', 'cheer_count', 0))),
    lastCheerAtMs: optNum(o, 'lastCheerAtMs', 'last_cheer_at_ms'),
  };
}

function normalizeRoomFinish(raw: unknown): RoomFinishResult | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as AnyRec;
  const winnerRaw = pick(o, 'winnerSlot', 'winner_slot', 'p1');
  const reasonRaw = String(o.reason ?? 'ko');
  const p1Cheers = optNum(o, 'cheerP1', 'cheer_p1') ?? optNum(o, 'p1Cheers', 'p1_cheers') ?? 0;
  const p2Cheers = optNum(o, 'cheerP2', 'cheer_p2') ?? optNum(o, 'p2Cheers', 'p2_cheers') ?? 0;
  return {
    winnerSlot: normalizeRoomSide(winnerRaw, 'p1'),
    winnerUserId: optNum(o, 'winnerUserId', 'winner_user_id'),
    winnerName: typeof pick(o, 'winnerName', 'winner_name', undefined) === 'string'
      ? String(pick(o, 'winnerName', 'winner_name', ''))
      : undefined,
    reason: reasonRaw === 'timeout' ? 'timeout' : 'ko',
    durationSec: Number(pick(o, 'durationSec', 'duration_sec', 0)),
    p1Cheers: Math.max(0, p1Cheers),
    p2Cheers: Math.max(0, p2Cheers),
    finishedAtMs: optNum(o, 'finishedAtMs', 'finished_at_ms'),
  };
}

function normalizeRoomCheerEvent(raw: unknown): RoomCheerEvent {
  const o = (raw && typeof raw === 'object' ? raw : {}) as AnyRec;
  const inner = o.cheer && typeof o.cheer === 'object' ? (o.cheer as AnyRec) : o;
  const p1Cheers = Math.max(
    0,
    optNum(inner, 'cheerP1', 'cheer_p1')
      ?? optNum(inner, 'p1Cheers', 'p1_cheers')
      ?? optNum(o, 'cheerP1', 'cheer_p1')
      ?? optNum(o, 'p1Cheers', 'p1_cheers')
      ?? 0,
  );
  const p2Cheers = Math.max(
    0,
    optNum(inner, 'cheerP2', 'cheer_p2')
      ?? optNum(inner, 'p2Cheers', 'p2_cheers')
      ?? optNum(o, 'cheerP2', 'cheer_p2')
      ?? optNum(o, 'p2Cheers', 'p2_cheers')
      ?? 0,
  );
  const side = normalizeRoomSide(inner.side, 'p1');
  const codeRaw = pick<unknown>(inner, 'code', 'code', pick(o, 'code', 'code', undefined));
  return {
    code: typeof codeRaw === 'string' && codeRaw ? codeRaw : undefined,
    cheerSeq: Number(pick(inner, 'cheerSeq', 'cheer_seq', inner.seq ?? 0)),
    side,
    userId: optNum(inner, 'senderUserId', 'sender_user_id') ?? optNum(inner, 'userId', 'user_id'),
    displayName: cleanDisplayName(
      pick(inner, 'senderName', 'sender_name', pick(inner, 'displayName', 'display_name', '')),
      pick(inner, 'cheererName', 'username', ''),
      '观众',
    ),
    mechaId:
      typeof pick(inner, 'mechaId', 'mecha_id', undefined) === 'string'
        ? String(pick(inner, 'mechaId', 'mecha_id', ''))
        : undefined,
    energyGain: Number(pick(inner, 'energyGain', 'energy_gain', 8)),
    healPct: Number(pick(inner, 'healPct', 'heal_pct', 0.015)),
    p1Cheers,
    p2Cheers,
    sideCheers: optNum(inner, 'sideCheers', 'side_cheers'),
    maxCheersPerSide: optNum(inner, 'cheerCap', 'cheer_cap') ?? optNum(inner, 'maxCheersPerSide', 'max_cheers_per_side'),
    cooldownMs: optNum(inner, 'cheerCdMs', 'cheer_cd_ms') ?? optNum(inner, 'cooldownMs', 'cooldown_ms'),
    createdAtMs: optNum(inner, 'tsMs', 'ts_ms') ?? optNum(inner, 'createdAtMs', 'created_at_ms'),
  };
}

function normalizeRoomView(raw: unknown): RoomView {
  const o = (raw && typeof raw === 'object' ? raw : {}) as AnyRec;
  const root = o.room && typeof o.room === 'object' ? (o.room as AnyRec) : o;
  const host = normalizeRoomSlot(root.host ?? root.p1, 'valkyrie');
  const guestRaw = root.guest ?? root.p2;
  const guest = guestRaw && typeof guestRaw === 'object' ? normalizeRoomSlot(guestRaw, 'ronin') : null;
  const p1Cheers = Math.max(
    0,
    optNum(root, 'cheerP1', 'cheer_p1')
      ?? optNum(root, 'p1Cheers', 'p1_cheers')
      ?? host.cheers,
  );
  const p2Cheers = Math.max(
    0,
    optNum(root, 'cheerP2', 'cheer_p2')
      ?? optNum(root, 'p2Cheers', 'p2_cheers')
      ?? guest?.cheers
      ?? 0,
  );
  const maxCheersPerSide = Math.max(
    1,
    optNum(root, 'cheerCap', 'cheer_cap')
      ?? optNum(root, 'maxCheersPerSide', 'max_cheers_per_side')
      ?? 6,
  );
  const cheerCooldownMs = Math.max(
    0,
    optNum(root, 'cheerCdMs', 'cheer_cd_ms')
      ?? optNum(root, 'cheerCooldownMs', 'cheer_cooldown_ms')
      ?? 3000,
  );
  const lastCheerSeq = Math.max(
    0,
    optNum(root, 'cheerSeq', 'cheer_seq')
      ?? optNum(root, 'lastCheerSeq', 'last_cheer_seq')
      ?? 0,
  );
  const mySideRaw = pick<unknown>(root, 'mySide', 'my_side', undefined);
  const mySide: RoomView['mySide'] =
    mySideRaw === 'p1' || mySideRaw === 'p2' || mySideRaw === 'spectator'
      ? mySideRaw
      : undefined;
  return {
    code: String(root.code ?? ''),
    status: String(root.status ?? 'waiting'),
    fairMode:
      root.fairMode !== undefined
        ? Boolean(root.fairMode)
        : root.fair_mode !== undefined
        ? Boolean(root.fair_mode)
        : true,
    seed: optNum(root, 'seed', 'seed'),
    roundNo: optNum(root, 'roundNo', 'round_no'),
    maxCheersPerSide,
    cheerCooldownMs,
    host,
    guest,
    guestLeft: Boolean(root.guestLeft ?? root.guest_left ?? false),
    p1Cheers,
    p2Cheers,
    lastCheerSeq,
    viewerCount: optNum(root, 'viewerCount', 'viewer_count'),
    startedAtMs: optNum(root, 'startedAtMs', 'started_at_ms'),
    mySide,
    myUserId: optNum(root, 'myUserId', 'my_user_id'),
    finish: normalizeRoomFinish(root.finishResult ?? root.finish_result ?? root.finish ?? root.result),
    createdAtMs: optNum(root, 'createdAtMs', 'created_at_ms'),
    updatedAtMs: optNum(root, 'updatedAtMs', 'updated_at_ms'),
  };
}

function normalizeRoomSummary(raw: unknown): RoomSummary {
  const o = (raw && typeof raw === 'object' ? raw : {}) as AnyRec;
  const hostObj = o.host && typeof o.host === 'object' ? (o.host as AnyRec) : null;
  const guestObj = o.guest && typeof o.guest === 'object' ? (o.guest as AnyRec) : null;
  const guestName =
    typeof pick(o, 'guestName', 'guest_name', undefined) === 'string'
      ? String(pick(o, 'guestName', 'guest_name', '')).trim() || undefined
      : guestObj
      ? cleanDisplayName(pick(guestObj, 'displayName', 'display_name', ''), guestObj.username, '') || undefined
      : undefined;
  const guestMechaRaw = pick(o, 'guestMechaId', 'guest_mecha_id', guestObj?.mechaId);
  const guestMechaId = typeof guestMechaRaw === 'string' && guestMechaRaw ? guestMechaRaw : undefined;
  const playerCount = Number(
    pick(o, 'playerCount', 'player_count', guestName || guestMechaId ? 2 : 1),
  );
  return {
    code: String(o.code ?? ''),
    status: String(o.status ?? 'waiting'),
    fairMode:
      o.fairMode !== undefined
        ? Boolean(o.fairMode)
        : o.fair_mode !== undefined
        ? Boolean(o.fair_mode)
        : true,
    hostName: cleanDisplayName(
      pick(o, 'hostName', 'host_name', hostObj?.displayName ?? ''),
      hostObj?.username,
      '房主',
    ),
    hostMechaId: String(
      pick(o, 'hostMechaId', 'host_mecha_id', hostObj?.mechaId ?? 'valkyrie'),
    ),
    hostLevel: optNum(o, 'hostLevel', 'host_level') ?? (hostObj ? optNum(hostObj, 'level', 'level') : undefined),
    hostStar: optNum(o, 'hostStar', 'host_star') ?? (hostObj ? optNum(hostObj, 'star', 'star') : undefined),
    guestName,
    guestMechaId,
    cheerP1: optNum(o, 'cheerP1', 'cheer_p1'),
    cheerP2: optNum(o, 'cheerP2', 'cheer_p2'),
    viewerCount: optNum(o, 'viewerCount', 'viewer_count'),
    playerCount: Math.max(1, playerCount),
    maxPlayers: Math.max(2, Number(pick(o, 'maxPlayers', 'max_players', 2))),
    createdAtMs: optNum(o, 'createdAtMs', 'created_at_ms'),
    updatedAtMs: optNum(o, 'updatedAtMs', 'updated_at_ms'),
  };
}

function makeIdempotencyKey(prefix: string): string {
  const rand = Math.random().toString(36).slice(2, 10);
  return `${prefix}-${Date.now().toString(36)}-${rand}`;
}

// ============================================================================
// 8. ApiClient 核心类
// ============================================================================

const TOKEN_STORAGE_KEY = 'owland_hub_token';

function readStoredToken(): string | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage.getItem(TOKEN_STORAGE_KEY) : null;
  } catch {
    return null;
  }
}

function writeStoredToken(token: string | null): void {
  try {
    if (typeof window === 'undefined') return;
    if (token) {
      window.localStorage.setItem(TOKEN_STORAGE_KEY, token);
    } else {
      window.localStorage.removeItem(TOKEN_STORAGE_KEY);
    }
  } catch {
    // 无痕模式或禁用存储时静默回退到内存态 + HttpOnly Cookie
  }
}

export class ApiClient {
  private baseUrl: string;
  private bearerToken: string | null;
  private serverOnline = false;
  private lastHealth: HealthResponse | null = null;

  constructor(baseUrl = '') {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    this.bearerToken = readStoredToken();
  }

  public setBaseUrl(baseUrl: string): void {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
  }

  public getBaseUrl(): string {
    return this.baseUrl;
  }

  public setBearerToken(token: string | null): void {
    this.bearerToken = token;
    writeStoredToken(token);
  }

  public getBearerToken(): string | null {
    return this.bearerToken;
  }

  public isServerOnline(): boolean {
    return this.serverOnline;
  }

  public getLastHealth(): HealthResponse | null {
    return this.lastHealth;
  }

  private async request<T>(
    path: string,
    init: RequestInit = {},
    timeoutMs = 10000,
  ): Promise<T> {
    const headers = new Headers(init.headers);
    if (!headers.has('Accept')) {
      headers.set('Accept', 'application/json');
    }
    if (init.body !== undefined && !headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json');
    }
    if (this.bearerToken && !headers.has('Authorization')) {
      headers.set('Authorization', `Bearer ${this.bearerToken}`);
    }

    const controller = new AbortController();
    const timer =
      typeof window !== 'undefined'
        ? window.setTimeout(() => controller.abort(), timeoutMs)
        : null;

    let res: Response;
    try {
      res = await fetch(`${this.baseUrl}${path}`, {
        ...init,
        headers,
        credentials: 'include',
        signal: controller.signal,
      });
    } catch (err) {
      if (timer !== null) window.clearTimeout(timer);
      const isAbort = err instanceof Error && err.name === 'AbortError';
      throw new ApiError(
        0,
        isAbort ? 'timeout' : 'network_error',
        isAbort ? '网络连接超时，请稍后再试' : '未能连接到机库服务器',
        err,
      );
    } finally {
      if (timer !== null) window.clearTimeout(timer);
    }

    const text = await res.text();
    let parsed: unknown = null;
    if (text) {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = text;
      }
    }

    if (!res.ok) {
      const obj = parsed && typeof parsed === 'object' ? (parsed as AnyRec) : null;
      const code = String(obj?.error ?? `http_${res.status}`);
      const message = String(obj?.message ?? `请求失败 (${res.status})`);
      const retryAfterMs =
        obj && obj.retry_after_ms !== undefined
          ? Number(obj.retry_after_ms)
          : obj && obj.retryAfterMs !== undefined
          ? Number(obj.retryAfterMs)
          : undefined;
      throw new ApiError(res.status, code, message, parsed, retryAfterMs);
    }

    return parsed as T;
  }

  /** 探测 Go 服务端 `/api/health`（永不抛错，兼容 `{ status: 'ok' }` 与 `{ ok: true }`） */
  public async probeHealth(timeoutMs = 2500): Promise<HealthResponse | null> {
    try {
      const raw = await this.request<AnyRec>('/api/health', { method: 'GET' }, timeoutMs);
      const isOk = Boolean(raw && (raw.ok === true || raw.status === 'ok'));
      if (isOk) {
        const normalized: HealthResponse = {
          ok: true,
          status: typeof raw.status === 'string' ? raw.status : 'ok',
          uptimeSec: raw.uptimeSec !== undefined ? Number(raw.uptimeSec) : undefined,
          timestampMs: raw.timestampMs !== undefined ? Number(raw.timestampMs) : undefined,
          catalogHash: typeof raw.catalogHash === 'string' ? raw.catalogHash : undefined,
          seasonId: typeof raw.seasonId === 'string' ? raw.seasonId : undefined,
          mechas: raw.mechas !== undefined ? Number(raw.mechas) : undefined,
          skills: raw.skills !== undefined ? Number(raw.skills) : undefined,
          questions: raw.questions !== undefined ? Number(raw.questions) : undefined,
        };
        this.serverOnline = true;
        this.lastHealth = normalized;
        return normalized;
      }
      this.serverOnline = false;
      return null;
    } catch {
      this.serverOnline = false;
      return null;
    }
  }

  // ---- 目录配置 ----
  public async getCatalog(): Promise<PublicCatalog> {
    return this.request<PublicCatalog>('/api/catalog', { method: 'GET' });
  }

  // ---- 认证 / 年级 ----
  public async register(req: RegisterRequest): Promise<AuthResult> {
    const res = await this.request<AuthResult>('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify(req),
    });
    if (res.token) this.setBearerToken(res.token);
    return res;
  }

  public async login(req: LoginRequest): Promise<AuthResult> {
    const res = await this.request<AuthResult>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify(req),
    });
    if (res.token) this.setBearerToken(res.token);
    return res;
  }

  public async logout(): Promise<void> {
    await this.request<{ ok: boolean }>('/api/auth/logout', { method: 'POST' });
    this.setBearerToken(null);
  }

  public async getMe(): Promise<MeResponse> {
    return this.request<MeResponse>('/api/auth/me', { method: 'GET' });
  }

  public async updateGrade(req: UpdateGradeRequest): Promise<MeResponse> {
    return this.request<MeResponse>('/api/auth/grade', {
      method: 'PATCH',
      body: JSON.stringify(req),
    });
  }

  // ---- 主界面大厅（对齐 Go `GET /api/lobby` + 自动补全完整已拥有机甲清单） ----
  public async getLobby(): Promise<LobbyResponse> {
    const raw = await this.request<AnyRec>('/api/lobby', { method: 'GET' });
    const user = raw.user as User;
    const rawGradeInfo = raw.gradeInfo && typeof raw.gradeInfo === 'object' ? (raw.gradeInfo as AnyRec) : null;
    const gradeInfo: EffectiveGradeInfo = rawGradeInfo
      ? {
          effectiveGrade: String(rawGradeInfo.effectiveGrade ?? 'g5'),
          registeredGrade: String(rawGradeInfo.registeredGrade ?? 'g5'),
          effectiveTerm: String(rawGradeInfo.effectiveTerm ?? user?.registeredTerm ?? 'a'),
          registeredTerm: String(rawGradeInfo.registeredTerm ?? user?.registeredTerm ?? 'a'),
          gradeAnchorYear: Number(rawGradeInfo.gradeAnchorYear ?? new Date().getFullYear()),
          autoPromoteGrade: Boolean(rawGradeInfo.autoPromoteGrade ?? true),
          promotedCount: Number(rawGradeInfo.promotedCount ?? 0),
          nextPromoteAt: String(rawGradeInfo.nextPromoteAt ?? ''),
        }
      : {
          effectiveGrade: String(raw.effectiveGrade ?? user?.registeredGrade ?? 'g5'),
          registeredGrade: String(raw.registeredGrade ?? user?.registeredGrade ?? 'g5'),
          effectiveTerm: String(raw.effectiveTerm ?? user?.registeredTerm ?? 'a'),
          registeredTerm: String(raw.registeredTerm ?? user?.registeredTerm ?? 'a'),
          gradeAnchorYear: Number(raw.gradeAnchorYear ?? user?.gradeAnchorYear ?? new Date().getFullYear()),
          autoPromoteGrade: Boolean(raw.autoPromoteGrade ?? user?.autoPromoteGrade ?? true),
          promotedCount: Number(raw.promotedCount ?? 0),
          nextPromoteAt: String(raw.nextPromoteAt ?? ''),
        };
    const unitProgress =
      raw.unitProgress && typeof raw.unitProgress === 'object'
        ? (raw.unitProgress as Record<string, number>)
        : user?.unitProgress;

    const wallet = normalizeWallet(raw.wallet);
    const activeRaw = raw.equippedMecha ?? raw.activeMecha ?? null;
    const equippedMecha: UserMecha | null = activeRaw ? normalizeUserMecha(activeRaw) : null;

    let mechas: UserMecha[] = [];
    if (Array.isArray(raw.mechas)) {
      mechas = raw.mechas
        .map((m) => normalizeUserMecha(m, equippedMecha?.mechaId))
        .filter((m) => m.owned);
    } else {
      try {
        const bag = await this.getBag();
        mechas = [...bag.mechas];
      } catch {
        if (equippedMecha) mechas = [equippedMecha];
      }
    }

    const season = normalizeSeasonInfo(raw.season ?? raw.currentSeason);
    const seasonStats = normalizeSeasonStats(raw.seasonStats ?? raw.mySeasonStats);
    const quizState = raw.quizState ? normalizeQuizSession(raw.quizState) : null;
    const unopenedChests =
      raw.unopenedChestCount !== undefined
        ? Number(raw.unopenedChestCount)
        : raw.unopenedChests !== undefined
        ? Number(raw.unopenedChests)
        : 0;

    return {
      user,
      gradeInfo,
      unitProgress,
      wallet,
      equippedMecha: equippedMecha ?? mechas.find((m) => m.isEquipped) ?? mechas[0] ?? null,
      mechas,
      season,
      seasonStats,
      unopenedChests,
      quizSummary: quizState
        ? {
            dailyAnsweredCount: quizState.dailyAnsweredCount,
            dailyFullLimit: quizState.dailyFullLimit,
            dailyLimitReached: quizState.dailyLimitReached,
            isWeekendLimit: quizState.isWeekendLimit,
            roundProgress: quizState.roundProgress,
            roundFirstTryCorrect: quizState.roundFirstTryCorrect,
            roundSize: quizState.roundSize,
            roundSlots: quizState.roundSlots,
            streak: quizState.streak,
            focusMode: quizState.focusMode,
            pendingRetryCount: quizState.pendingRetryCount,
          }
        : (raw.quizSummary as LobbyResponse['quizSummary']),
      gachaPity: raw.gachaPity as LobbyResponse['gachaPity'],
      firstWeek: raw.firstWeek as FirstWeek | undefined,
    };
  }

  // ---- 做题领奖与宝箱 ----
  public async getQuizState(): Promise<QuizSessionState> {
    const raw = await this.request<AnyRec>('/api/quiz/state', { method: 'GET' });
    const session = normalizeQuizSession(raw);
    const rawChestCount = Number(raw.unopened_chests ?? 0);
    if (rawChestCount > 0 && (!session.unopenedChests || session.unopenedChests.length === 0)) {
      try {
        const chests = await this.listQuizChests();
        const unopened = chests.filter((c) => !c.opened);
        return { ...session, unopenedChests: unopened };
      } catch {
        // 宝箱查询失败不阻断答题主流程
      }
    }
    return session;
  }

  public async getVocabOverview(unitOrder?: number): Promise<VocabOverview> {
    const qs = unitOrder && unitOrder > 0 ? `?unit=${encodeURIComponent(String(unitOrder))}` : '';
    const raw = await this.request<AnyRec>(`/api/vocab/overview${qs}`, { method: 'GET' });
    const units: VocabUnitProgress[] = Array.isArray(raw?.units)
      ? raw.units.map((u: AnyRec) => ({
          id: String(u?.id ?? ''),
          order: Number(u?.order ?? 0),
          label: String(u?.label ?? ''),
          total: Number(u?.total ?? 0),
          learned: Number(u?.learned ?? 0),
          mastered: Number(u?.mastered ?? 0),
          dueReviewCount: Number(u?.dueReviewCount ?? 0),
        }))
      : [];
    const words: VocabWordItem[] | undefined = Array.isArray(raw?.words)
      ? raw.words.map((w: AnyRec) => ({
          id: String(w?.id ?? ''),
          word: String(w?.word ?? ''),
          phonetic: typeof w?.phonetic === 'string' && w.phonetic ? w.phonetic : undefined,
          pos: typeof w?.pos === 'string' && w.pos ? w.pos : undefined,
          zh: String(w?.zh ?? ''),
          unitId: String(w?.unitId ?? ''),
          unitOrder: Number(w?.unitOrder ?? 0),
          example: typeof w?.example === 'string' && w.example ? w.example : undefined,
          exampleZh: typeof w?.exampleZh === 'string' && w.exampleZh ? w.exampleZh : undefined,
          timesSeen: Number(w?.timesSeen ?? 0),
          timesCorrect: Number(w?.timesCorrect ?? 0),
          masteryLevel: Number(w?.masteryLevel ?? 0),
          srIntervalDays: Number(w?.srIntervalDays ?? 0),
          nextReviewAt: Number(w?.nextReviewAt ?? 0),
          mastered: Boolean(w?.mastered),
        }))
      : undefined;
    return {
      totalWords: Number(raw?.totalWords ?? 0),
      learnedWords: Number(raw?.learnedWords ?? 0),
      masteredWords: Number(raw?.masteredWords ?? 0),
      dueReviewCount: Number(raw?.dueReviewCount ?? 0),
      units,
      words,
    };
  }

  public async getVocabBattleDeck(unitOrder = 0, count = 80): Promise<VocabBattleDeck> {
    const params = new URLSearchParams();
    if (unitOrder > 0) params.set('unit', String(unitOrder));
    if (count > 0) params.set('count', String(count));
    const qs = params.toString() ? `?${params.toString()}` : '';
    const raw = await this.request<AnyRec>(`/api/vocab/battle-deck${qs}`, { method: 'GET' });
    const mapUnit = (u: AnyRec): VocabUnitProgress => ({
      id: String(u?.id ?? ''),
      order: Number(u?.order ?? 0),
      label: String(u?.label ?? ''),
      total: Number(u?.total ?? 0),
      learned: Number(u?.learned ?? 0),
      mastered: Number(u?.mastered ?? 0),
      dueReviewCount: Number(u?.dueReviewCount ?? 0),
    });
    const mapWord = (w: AnyRec): VocabWordItem => ({
      id: String(w?.id ?? ''),
      word: String(w?.word ?? ''),
      phonetic: typeof w?.phonetic === 'string' && w.phonetic ? w.phonetic : undefined,
      pos: typeof w?.pos === 'string' && w.pos ? w.pos : undefined,
      zh: String(w?.zh ?? ''),
      unitId: String(w?.unitId ?? ''),
      unitOrder: Number(w?.unitOrder ?? 0),
      example: typeof w?.example === 'string' && w.example ? w.example : undefined,
      exampleZh: typeof w?.exampleZh === 'string' && w.exampleZh ? w.exampleZh : undefined,
      timesSeen: Number(w?.timesSeen ?? 0),
      timesCorrect: Number(w?.timesCorrect ?? 0),
      masteryLevel: Number(w?.masteryLevel ?? 0),
      srIntervalDays: Number(w?.srIntervalDays ?? 0),
      nextReviewAt: Number(w?.nextReviewAt ?? 0),
      mastered: Boolean(w?.mastered),
    });
    return {
      unitOrder: Number(raw?.unitOrder ?? unitOrder),
      unitLabel: String(raw?.unitLabel ?? '全部 1000 词'),
      totalWords: Number(raw?.totalWords ?? 0),
      learnedWords: Number(raw?.learnedWords ?? 0),
      masteredWords: Number(raw?.masteredWords ?? 0),
      dueReviewCount: Number(raw?.dueReviewCount ?? 0),
      units: Array.isArray(raw?.units) ? raw.units.map(mapUnit) : [],
      words: Array.isArray(raw?.words) ? raw.words.map(mapWord) : [],
      distractors: Array.isArray(raw?.distractors) ? raw.distractors.map(mapWord) : [],
    };
  }

  public async submitVocabBattleResult(payload: VocabBattleResultRequest): Promise<VocabBattleResultResponse> {
    const raw = await this.request<AnyRec>('/api/vocab/battle-result', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    const units: VocabUnitProgress[] = Array.isArray(raw?.units)
      ? raw.units.map((u: AnyRec) => ({
          id: String(u?.id ?? ''),
          order: Number(u?.order ?? 0),
          label: String(u?.label ?? ''),
          total: Number(u?.total ?? 0),
          learned: Number(u?.learned ?? 0),
          mastered: Number(u?.mastered ?? 0),
          dueReviewCount: Number(u?.dueReviewCount ?? 0),
        }))
      : [];
    return {
      syncedWords: Number(raw?.syncedWords ?? 0),
      totalWords: Number(raw?.totalWords ?? 0),
      learnedWords: Number(raw?.learnedWords ?? 0),
      masteredWords: Number(raw?.masteredWords ?? 0),
      dueReviewCount: Number(raw?.dueReviewCount ?? 0),
      units,
    };
  }

  public async listQuizChests(): Promise<readonly QuizChestItem[]> {
    const raw = await this.request<AnyRec>('/api/quiz/chests', { method: 'GET' });
    const list = Array.isArray(raw?.chests) ? raw.chests : [];
    const out: QuizChestItem[] = [];
    for (const item of list) {
      const norm = normalizeQuizChest(item);
      if (norm) out.push(norm);
    }
    return out;
  }

  public async nextQuizQuestion(subject: QuizSubject = 'all', topic?: string): Promise<QuizQuestion> {
    const cleanSubject = !subject || subject === 'all' ? '' : subject;
    const raw = await this.request<AnyRec>('/api/quiz/next', {
      method: 'POST',
      body: JSON.stringify({ subject: cleanSubject, topic }),
    });
    const q = normalizeQuizQuestion(raw);
    const rawSession = raw?.session as AnyRec | undefined;
    const rawChestCount = Number(rawSession?.unopened_chests ?? 0);
    if (
      q.session &&
      rawChestCount > 0 &&
      (!q.session.unopenedChests || q.session.unopenedChests.length === 0)
    ) {
      const chests = await this.listQuizChests().catch(() => []);
      return { ...q, session: { ...q.session, unopenedChests: chests.filter((c) => !c.opened) } };
    }
    return q;
  }

  public async submitQuizAnswer(req: QuizSubmitRequest): Promise<QuizSubmitResponse> {
    const payload: AnyRec = {
      instance_id: req.instanceId,
    };
    if (req.chosenIndex !== undefined) {
      payload.chosen_index = req.chosenIndex;
    }
    if (req.chosenIndices !== undefined) {
      payload.chosen_indices = req.chosenIndices;
    }
    if (req.answerText !== undefined) {
      payload.answer_text = req.answerText;
    }
    if (req.answerTexts !== undefined) {
      payload.answer_texts = req.answerTexts;
    }
    if (req.orderedTokens !== undefined) {
      payload.ordered_tokens = req.orderedTokens;
    }
    if (req.plotPoints !== undefined) {
      payload.plot_points = req.plotPoints;
    }
    const raw = await this.request<AnyRec>('/api/quiz/submit', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    const res = normalizeQuizSubmitResponse(raw);
    const rawSession = raw?.session as AnyRec | undefined;
    const rawChestCount = Number(rawSession?.unopened_chests ?? 0);
    const hasPendingChest = rawChestCount > 0 || (!!res.chestReward && !res.chestReward.opened);
    if (hasPendingChest && (!res.session.unopenedChests || res.session.unopenedChests.length === 0)) {
      const chests = await this.listQuizChests().catch(() => []);
      return {
        ...res,
        session: { ...res.session, unopenedChests: chests.filter((c) => !c.opened) },
      };
    }
    return res;
  }

  public async openQuizChest(chestId?: number): Promise<QuizOpenChestResponse> {
    let targetId = chestId;
    if (targetId === undefined) {
      const chests = await this.listQuizChests();
      const firstUnopened = chests.find((c) => !c.opened && c.id !== undefined);
      if (!firstUnopened || firstUnopened.id === undefined) {
        throw new ApiError(404, 'CHEST_NOT_FOUND', '当前没有未开启的补给宝箱');
      }
      targetId = firstUnopened.id;
    }
    const raw = await this.request<AnyRec>(
      `/api/quiz/chests/${encodeURIComponent(String(targetId))}/open`,
      { method: 'POST' },
    );
    const chest = normalizeQuizChest(raw.chest ?? raw) ?? {
      id: targetId,
      tier: 'consolation',
      firstTryCorrect: 0,
      credits: 0,
      alloy: 0,
      tickets: 0,
      opened: true,
    };
    const bonusChipId = pick<string | null>(raw, 'bonusChipId', 'bonus_chip_id', null);
    const mergedChest: QuizChestItem = bonusChipId && !chest.bonusChipId ? { ...chest, bonusChipId } : chest;
    let session = raw.session ? normalizeQuizSession(raw.session) : undefined;
    if (!session) {
      try {
        session = await this.getQuizState();
      } catch {
        // 刷新答题状态失败不影响宝箱展示
      }
    }
    return {
      chest: mergedChest,
      wallet: normalizeWallet(raw.wallet),
      session,
      grantedChips: bonusChipId ? [{ chipId: bonusChipId, quantity: 1 }] : undefined,
    };
  }

  public async getShop(): Promise<readonly ShopOffer[]> {
    return (await this.request<{ offers: ShopOffer[] }>('/api/shop', { method: 'GET' })).offers;
  }

  public async exchangeCredits(item: ShopOffer['item'], mechaId?: string): Promise<Wallet> {
    const result = await this.request<AnyRec>('/api/shop/exchange', {
      method: 'POST',
      body: JSON.stringify({ item, mechaId, idempotencyKey: makeIdempotencyKey('shop') }),
    });
    return normalizeWallet(result.wallet);
  }

  // ---- 补给抽卡 ----
  public async getGachaPools(definitions?: readonly GachaPoolDef[]): Promise<GachaPoolsResponse> {
    // /gacha/pools 的 pity 是玩家进度，保底规则来自公共目录的同名字段。
    const poolsById = new Map((definitions ?? (await this.getCatalog()).gachaPools.pools).map(p => [p.id, p]));
    const raw = await this.request<AnyRec>('/api/gacha/pools', { method: 'GET' });
    const rawPools = Array.isArray(raw.pools) ? raw.pools : [];
    const pityMap: Record<string, GachaPityState> = {};
    const pools: GachaPoolView[] = rawPools.map((item) => {
      const po = (item && typeof item === 'object' ? item : {}) as AnyRec;
      const definition = poolsById.get(String(po.id));
      if (!definition) throw new Error('卡池配置已更新，请刷新页面');
      const pityState = (po.pityState ?? po.pity) as GachaPityState | undefined;
      if (pityState && typeof po.id === 'string') {
        pityMap[po.id] = pityState;
      }
      return {
        ...(po as unknown as GachaPoolDef),
        pity: definition.pity,
        pityState,
      };
    });
    return {
      pools,
      pity: Object.keys(pityMap).length > 0 ? pityMap : undefined,
      wallet: raw.wallet ? normalizeWallet(raw.wallet) : undefined,
    };
  }

  public async pullGacha(req: GachaPullRequest): Promise<GachaPullResponse> {
    const costType = req.costType ?? req.payWith ?? 'tickets';
    const idempotencyKey = req.idempotencyKey ?? makeIdempotencyKey('pull');
    const raw = await this.request<AnyRec>('/api/gacha/pull', {
      method: 'POST',
      body: JSON.stringify({
        poolId: req.poolId,
        rotatesAt: req.rotatesAt,
        count: req.count,
        costType,
        idempotencyKey,
      }),
    });
    return {
      poolId: String(raw.poolId ?? req.poolId),
      batchId: typeof raw.batchId === 'string' ? raw.batchId : undefined,
      idempotentReplay: Boolean(raw.idempotentReplay),
      costType: typeof raw.costType === 'string' ? raw.costType : costType,
      costAmount: raw.costAmount !== undefined ? Number(raw.costAmount) : undefined,
      items: Array.isArray(raw.items) ? (raw.items as GachaPullItem[]) : [],
      pity: raw.pity as GachaPityState,
      wallet: normalizeWallet(raw.wallet),
      mechas: Array.isArray(raw.mechas) ? (raw.mechas as UserMecha[]) : undefined,
      chips: Array.isArray(raw.chips) ? (raw.chips as UserChipStack[]) : undefined,
    };
  }

  public async getGachaHistory(limit = 50): Promise<{ readonly history: readonly GachaHistoryEntry[] }> {
    const raw = await this.request<AnyRec>(`/api/gacha/history?limit=${encodeURIComponent(String(limit))}`, {
      method: 'GET',
    });
    return {
      history: Array.isArray(raw.history) ? (raw.history as GachaHistoryEntry[]) : [],
    };
  }

  // ---- 个人卡包与机甲三轴养成 ----
  public async getBag(): Promise<BagResponse> {
    const raw = await this.request<AnyRec>('/api/bag', { method: 'GET' });
    const activeMechaId = typeof raw.activeMechaId === 'string' ? raw.activeMechaId : undefined;
    const rawMechas = Array.isArray(raw.mechas) ? raw.mechas : [];
    const allMechas = rawMechas.map((m) => normalizeUserMecha(m, activeMechaId));
    const ownedMechas = allMechas.filter((m) => m.owned);
    const rawChips = Array.isArray(raw.chips) ? raw.chips : [];
    const chips: UserChipStack[] = rawChips.map((c) => {
      const co = (c && typeof c === 'object' ? c : {}) as AnyRec;
      return {
        chipId: String(pick(co, 'chipId', 'chip_id', '')),
        quantity: Number(co.quantity ?? 0),
      };
    });
    return {
      wallet: normalizeWallet(raw.wallet),
      activeMechaId,
      mechas: ownedMechas,
      allMechas,
      chips,
      unopenedChests: Array.isArray(raw.unopenedChests)
        ? (raw.unopenedChests as QuizChestItem[])
        : undefined,
    };
  }

  public async selectActiveMecha(mechaId: MechaId): Promise<MechaMutationResponse> {
    const raw = await this.request<AnyRec>(
      `/api/mecha/${encodeURIComponent(mechaId)}/select-active`,
      { method: 'POST' },
    );
    const activeId = typeof raw.activeMechaId === 'string' ? raw.activeMechaId : mechaId;
    return {
      mecha: normalizeUserMecha(raw.mecha ?? { mechaId: activeId, owned: true, isActive: true }, activeId),
      activeMechaId: activeId,
      wallet: raw.wallet ? normalizeWallet(raw.wallet) : undefined,
    };
  }

  public async equipMecha(mechaId: MechaId): Promise<MechaMutationResponse> {
    return this.selectActiveMecha(mechaId);
  }

  public async levelUpMecha(mechaId: MechaId, targetLevels = 1): Promise<MechaMutationResponse> {
    const raw = await this.request<AnyRec>(
      `/api/mecha/${encodeURIComponent(mechaId)}/upgrade`,
      {
        method: 'POST',
        body: JSON.stringify({ targetLevels }),
      },
    );
    return {
      mecha: normalizeUserMecha(raw.mecha),
      wallet: raw.wallet ? normalizeWallet(raw.wallet) : undefined,
    };
  }

  public async starUpMecha(mechaId: MechaId): Promise<MechaMutationResponse> {
    const raw = await this.request<AnyRec>(
      `/api/mecha/${encodeURIComponent(mechaId)}/star-up`,
      { method: 'POST' },
    );
    return {
      mecha: normalizeUserMecha(raw.mecha),
      wallet: raw.wallet ? normalizeWallet(raw.wallet) : undefined,
    };
  }

  public async equipChip(
    mechaId: MechaId,
    slot: 1 | 2,
    chipId: string,
  ): Promise<MechaMutationResponse> {
    const raw = await this.request<AnyRec>(
      `/api/mecha/${encodeURIComponent(mechaId)}/equip`,
      {
        method: 'POST',
        body: JSON.stringify({ slot, chipId }),
      },
    );
    return {
      mecha: normalizeUserMecha(raw.mecha),
      wallet: raw.wallet ? normalizeWallet(raw.wallet) : undefined,
    };
  }

  public async dismantleChip(
    chipId: string,
    quantity = 1,
  ): Promise<{
    readonly chipId: string;
    readonly dismantled: number;
    readonly remainingQty: number;
    readonly creditsGained: number;
    readonly alloyGained: number;
    readonly wallet: Wallet;
  }> {
    const raw = await this.request<AnyRec>(
      `/api/chips/${encodeURIComponent(chipId)}/dismantle`,
      {
        method: 'POST',
        body: JSON.stringify({ quantity }),
      },
    );
    return {
      chipId: String(raw.chipId ?? chipId),
      dismantled: Number(raw.dismantled ?? quantity),
      remainingQty: Number(raw.remainingQty ?? 0),
      creditsGained: Number(raw.creditsGained ?? 0),
      alloyGained: Number(raw.alloyGained ?? 0),
      wallet: normalizeWallet(raw.wallet),
    };
  }

  // ---- 对局会话上报 ----
  public async startMatch(req: MatchStartRequest): Promise<MatchSession> {
    const raw = await this.request<AnyRec>('/api/match/start', {
      method: 'POST',
      body: JSON.stringify(req),
    });
    const p1MechaId = String(raw.p1MechaId ?? req.p1MechaId);
    const p2MechaId = String(raw.p2MechaId ?? req.p2MechaId ?? 'ronin');
    const p1Level = raw.p1Level !== undefined ? Number(raw.p1Level) : 1;
    const p1Star = raw.p1Star !== undefined ? Number(raw.p1Star) : 0;
    const matchTicket = String(raw.matchTicket ?? raw.token ?? '');
    return {
      matchId: Number(raw.matchId ?? 0),
      matchTicket,
      token: matchTicket,
      seasonId: typeof raw.seasonId === 'string' ? raw.seasonId : undefined,
      seed: raw.seed !== undefined ? Number(raw.seed) : undefined,
      p1MechaId,
      p2MechaId,
      p1Level,
      p1Star,
      p1Modifiers: normalizeCombatModifiers(
        raw.p1CombatModifiers ?? raw.p1Modifiers,
        p1MechaId,
        p1Level,
        p1Star,
      ),
      p2Modifiers: normalizeCombatModifiers(
        raw.p2CombatModifiers ?? raw.p2Modifiers,
        p2MechaId,
        1,
        0,
      ),
      allMatchesFullStatsActive: raw.allMatchesFullStatsActive !== undefined ? Boolean(raw.allMatchesFullStatsActive) : true,
      allMatchesRanked: raw.allMatchesRanked !== undefined ? Boolean(raw.allMatchesRanked) : true,
      expiresAtMs: raw.expiresAtMs !== undefined ? Number(raw.expiresAtMs) : undefined,
      opponentName: typeof raw.opponentName === 'string' ? raw.opponentName : undefined,
      battleFuel: raw.battleFuel !== undefined ? Number(raw.battleFuel) : undefined,
      maxBattleFuel: raw.maxBattleFuel !== undefined ? Number(raw.maxBattleFuel) : undefined,
      battleFuelProgress: raw.battleFuelProgress !== undefined ? Number(raw.battleFuelProgress) : undefined,
      questionsPerBattle: raw.questionsPerBattle !== undefined ? Number(raw.questionsPerBattle) : undefined,
    };
  }

  public async finishMatch(req: MatchFinishRequest): Promise<MatchFinishResponse> {
    const payload = {
      matchId: Number(req.matchId),
      matchTicket: req.matchTicket ?? req.token ?? '',
      winnerSlot: req.winnerSlot,
      reason: req.reason,
      durationSec: req.durationSec,
      totalParries: req.totalParries ?? 0,
      totalDamageDealt: req.totalDamageDealt ?? 0,
      maxCombo: req.maxCombo ?? 0,
      ultsUsed: req.ultsUsed ?? 0,
      armorBreaks: req.armorBreaks ?? 0,
      stats: req.stats,
    };
    const raw = await this.request<AnyRec>('/api/match/finish', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    return {
      matchId: Number(raw.matchId ?? payload.matchId),
      seasonId: typeof raw.seasonId === 'string' ? raw.seasonId : undefined,
      winnerSlot: raw.winnerSlot === 'p1' || raw.winnerSlot === 'p2' ? raw.winnerSlot : req.winnerSlot,
      userWon: Boolean(raw.userWon ?? req.winnerSlot === 'p1'),
      ratingBefore: raw.ratingBefore !== undefined ? Number(raw.ratingBefore) : undefined,
      ratingAfter: raw.ratingAfter !== undefined ? Number(raw.ratingAfter) : undefined,
      ratingDelta: raw.ratingDelta !== undefined ? Number(raw.ratingDelta) : undefined,
      creditsReward: Number(raw.creditsReward ?? 0),
      alloyReward: Number(raw.alloyReward ?? 0),
      wallet: raw.wallet ? normalizeWallet(raw.wallet) : undefined,
      seasonStats: normalizeSeasonStats(raw.seasonStats) ?? undefined,
    };
  }

  // ---- 赛季与多榜排行榜 ----
  public async getCurrentSeason(): Promise<SeasonInfo> {
    const raw = await this.request<unknown>('/api/seasons/current', { method: 'GET' });
    const s = normalizeSeasonInfo(raw);
    if (!s) throw new ApiError(500, 'invalid_season', '当前赛季信息格式异常');
    return s;
  }

  public async getSeasons(): Promise<{ readonly seasons: readonly SeasonInfo[] }> {
    const raw = await this.request<AnyRec>('/api/seasons', { method: 'GET' });
    const list = Array.isArray(raw.seasons) ? raw.seasons : [];
    const seasons: SeasonInfo[] = [];
    for (const item of list) {
      const s = normalizeSeasonInfo(item);
      if (s) seasons.push(s);
    }
    return { seasons };
  }

  public async getSeasonDetail(seasonId: string): Promise<SeasonInfo> {
    if (!seasonId || seasonId === 'current') {
      return this.getCurrentSeason();
    }
    const { seasons } = await this.getSeasons();
    const found = seasons.find((s) => s.id === seasonId);
    if (found) return found;
    return this.getCurrentSeason();
  }

  public async getLeaderboards(params: {
    readonly board?: string;
    readonly type?: string;
    readonly seasonId?: string;
    readonly season?: string;
    readonly limit?: number;
    readonly offset?: number;
  }): Promise<LeaderboardResponse> {
    const boardType = params.type ?? params.board ?? 'wins';
    const season = params.season ?? params.seasonId ?? 'current';
    const q = new URLSearchParams();
    q.set('type', boardType);
    if (season) q.set('season', season);
    if (params.limit !== undefined) q.set('limit', String(params.limit));
    if (params.offset !== undefined) q.set('offset', String(params.offset));
    const raw = await this.request<unknown>(`/api/leaderboards?${q.toString()}`, { method: 'GET' });
    return normalizeLeaderboardResponse(raw, boardType);
  }

  // ---- 局域网约战房间与观战加油 ----
  public async listRooms(): Promise<RoomSummary[]> {
    const raw = await this.request<unknown>('/api/rooms', { method: 'GET' });
    const list = Array.isArray(raw)
      ? raw
      : raw && typeof raw === 'object' && Array.isArray((raw as AnyRec).rooms)
      ? ((raw as AnyRec).rooms as unknown[])
      : [];
    return list.map(normalizeRoomSummary).filter((r) => r.code.length > 0);
  }

  public async createRoom(mechaId: string): Promise<RoomView> {
    const raw = await this.request<unknown>('/api/rooms', {
      method: 'POST',
      body: JSON.stringify({ mechaId }),
    });
    return normalizeRoomView(raw);
  }

  public async joinRoom(code: string, mechaId: string): Promise<RoomView> {
    const clean = encodeURIComponent(code.trim());
    const raw = await this.request<unknown>(`/api/rooms/${clean}/join`, {
      method: 'POST',
      body: JSON.stringify({ mechaId }),
    });
    return normalizeRoomView(raw);
  }

  public async updateRoomMecha(code: string, mechaId: string): Promise<RoomView> {
    const clean = encodeURIComponent(code.trim());
    const raw = await this.request<unknown>(`/api/rooms/${clean}/mecha`, {
      method: 'POST',
      body: JSON.stringify({ mechaId }),
    });
    return normalizeRoomView(raw);
  }

  public async setRoomReady(code: string, ready: boolean): Promise<RoomView> {
    const clean = encodeURIComponent(code.trim());
    const raw = await this.request<unknown>(`/api/rooms/${clean}/ready`, {
      method: 'POST',
      body: JSON.stringify({ ready }),
    });
    return normalizeRoomView(raw);
  }

  public async setRoomFairMode(code: string, fairMode: boolean): Promise<RoomView> {
    const clean = encodeURIComponent(code.trim());
    const raw = await this.request<unknown>(`/api/rooms/${clean}/fair-mode`, {
      method: 'POST',
      body: JSON.stringify({ fairMode }),
    });
    return normalizeRoomView(raw);
  }

  public async startRoomMatch(code: string): Promise<RoomView> {
    const clean = encodeURIComponent(code.trim());
    const raw = await this.request<unknown>(`/api/rooms/${clean}/start`, {
      method: 'POST',
    });
    return normalizeRoomView(raw);
  }

  public async cheerRoom(
    code: string,
    side: RoomSide,
  ): Promise<{ cheer: RoomCheerEvent; room: RoomView }> {
    const clean = encodeURIComponent(code.trim());
    const raw = await this.request<AnyRec>(`/api/rooms/${clean}/cheer`, {
      method: 'POST',
      body: JSON.stringify({ side }),
    });
    const cheer = normalizeRoomCheerEvent(raw.cheer ?? raw);
    const room = normalizeRoomView(raw.room ?? raw);
    return { cheer, room };
  }

  public async finishRoomMatch(
    code: string,
    payload: { winnerSlot: RoomSide; reason: 'ko' | 'timeout'; durationSec: number },
  ): Promise<RoomView> {
    const clean = encodeURIComponent(code.trim());
    const raw = await this.request<unknown>(`/api/rooms/${clean}/finish`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    return normalizeRoomView(raw);
  }

  public async leaveRoom(code: string): Promise<void> {
    const clean = encodeURIComponent(code.trim());
    await this.request<unknown>(`/api/rooms/${clean}/leave`, {
      method: 'POST',
    });
  }

  public subscribeRoomEvents(code: string, handlers: RoomEventHandlers): () => void {
    const clean = encodeURIComponent(code.trim());
    const url = `${this.baseUrl}/api/rooms/${clean}/events`;
    let closed = false;
    handlers.onStatusChange?.('connecting');

    const es = new EventSource(url, { withCredentials: true });

    const parseJson = (ev: MessageEvent): AnyRec | null => {
      if (!ev || typeof ev.data !== 'string' || !ev.data) return null;
      try {
        const parsed = JSON.parse(ev.data);
        return parsed && typeof parsed === 'object' ? (parsed as AnyRec) : null;
      } catch {
        return null;
      }
    };

    const dispatch = (eventType: string, payload: AnyRec | null): void => {
      if (closed || !payload) return;
      switch (eventType) {
        case 'room_state':
        case 'state':
          handlers.onState?.(normalizeRoomView(payload));
          break;
        case 'room_update':
        case 'update':
          handlers.onUpdate?.(normalizeRoomView(payload));
          break;
        case 'room_start':
        case 'start':
          handlers.onStart?.(normalizeRoomView(payload));
          break;
        case 'room_cheer':
        case 'cheer': {
          const cheer = normalizeRoomCheerEvent(payload);
          const room =
            payload.room && typeof payload.room === 'object'
              ? normalizeRoomView(payload.room)
              : undefined;
          handlers.onCheer?.(cheer, room);
          break;
        }
        case 'room_finish':
        case 'finish':
          handlers.onFinish?.(normalizeRoomView(payload));
          break;
        case 'room_closed':
        case 'closed': {
          const reason = typeof payload.reason === 'string' ? payload.reason : undefined;
          handlers.onClosed?.(reason);
          break;
        }
        default:
          break;
      }
    };

    const bind = (eventName: string): void => {
      es.addEventListener(eventName, (rawEv) => {
        dispatch(eventName, parseJson(rawEv as MessageEvent));
      });
    };

    for (const name of [
      'room_state',
      'state',
      'room_update',
      'update',
      'room_start',
      'start',
      'room_cheer',
      'cheer',
      'room_finish',
      'finish',
      'room_closed',
      'closed',
    ]) {
      bind(name);
    }

    es.onopen = () => {
      if (!closed) handlers.onStatusChange?.('connected');
    };
    es.onerror = () => {
      if (closed) return;
      handlers.onStatusChange?.(
        es.readyState === EventSource.CLOSED ? 'closed' : 'reconnecting',
      );
    };
    es.onmessage = (ev) => {
      if (closed) return;
      const payload = parseJson(ev);
      if (!payload) return;
      const kind = String(payload.type ?? payload.event ?? '');
      if (kind) dispatch(kind, payload);
    };

    return () => {
      if (closed) return;
      closed = true;
      es.close();
      handlers.onStatusChange?.('closed');
    };
  }

  public async listVocabRooms(): Promise<readonly VocabRoomSummary[]> {
    const raw = await this.request<AnyRec>('/api/vocab/rooms', { method: 'GET' });
    const list = Array.isArray(raw?.rooms) ? raw.rooms : [];
    return list.map((r: AnyRec) => ({
      code: String(r?.code ?? ''),
      hostName: String(r?.hostName ?? '房主'),
      unitOrder: Number(r?.unitOrder ?? 0),
      unitLabel: String(r?.unitLabel ?? '全部 1000 词'),
      promptMode: (r?.promptMode === 'en_to_zh' || r?.promptMode === 'zh_to_en' ? r.promptMode : 'mixed') as 'en_to_zh' | 'zh_to_en' | 'mixed',
      status: (r?.status === 'playing' || r?.status === 'finished' ? r.status : 'waiting') as 'waiting' | 'playing' | 'finished',
      playerCount: Number(r?.playerCount ?? 1),
      createdAtMs: Number(r?.createdAtMs ?? 0),
    }));
  }

  public async createVocabRoom(unitOrder: number, promptMode: 'en_to_zh' | 'zh_to_en' | 'mixed'): Promise<VocabRoomView> {
    const raw = await this.request<AnyRec>('/api/vocab/rooms', {
      method: 'POST',
      body: JSON.stringify({ unitOrder, promptMode }),
    });
    return raw.room as VocabRoomView;
  }

  public async joinVocabRoom(code: string): Promise<VocabRoomView> {
    const clean = encodeURIComponent(code.trim());
    const raw = await this.request<AnyRec>(`/api/vocab/rooms/${clean}/join`, { method: 'POST' });
    return raw.room as VocabRoomView;
  }

  public async updateVocabRoomConfig(
    code: string,
    unitOrder: number,
    promptMode: 'en_to_zh' | 'zh_to_en' | 'mixed',
  ): Promise<VocabRoomView> {
    const clean = encodeURIComponent(code.trim());
    const raw = await this.request<AnyRec>(`/api/vocab/rooms/${clean}/config`, {
      method: 'POST',
      body: JSON.stringify({ unitOrder, promptMode }),
    });
    return raw.room as VocabRoomView;
  }

  public async setVocabRoomReady(code: string, ready: boolean): Promise<VocabRoomView> {
    const clean = encodeURIComponent(code.trim());
    const raw = await this.request<AnyRec>(`/api/vocab/rooms/${clean}/ready`, {
      method: 'POST',
      body: JSON.stringify({ ready }),
    });
    return raw.room as VocabRoomView;
  }

  public async startVocabRoom(code: string): Promise<VocabRoomView> {
    const clean = encodeURIComponent(code.trim());
    const raw = await this.request<AnyRec>(`/api/vocab/rooms/${clean}/start`, { method: 'POST' });
    return raw.room as VocabRoomView;
  }

  public async sendVocabRoomAction(
    code: string,
    payload:
      | { readonly matchId?: number; readonly kind: 'answer'; readonly correct: boolean }
      | { readonly matchId?: number; readonly kind: 'skill'; readonly skill: 'meteor' | 'shield' | 'reinforce' },
  ): Promise<VocabRoomTickSnap> {
    const clean = encodeURIComponent(code.trim());
    const raw = await this.request<AnyRec>(`/api/vocab/rooms/${clean}/action`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    return raw.battle as VocabRoomTickSnap;
  }

  public async rematchVocabRoom(code: string): Promise<VocabRoomView> {
    const clean = encodeURIComponent(code.trim());
    const raw = await this.request<AnyRec>(`/api/vocab/rooms/${clean}/rematch`, { method: 'POST' });
    return raw.room as VocabRoomView;
  }

  public async leaveVocabRoom(code: string): Promise<{ readonly closed: boolean }> {
    const clean = encodeURIComponent(code.trim());
    const raw = await this.request<AnyRec>(`/api/vocab/rooms/${clean}/leave`, { method: 'POST' });
    return { closed: Boolean(raw?.closed) };
  }

  public subscribeVocabRoomEvents(code: string, handlers: VocabRoomEventHandlers): () => void {
    const clean = encodeURIComponent(code.trim());
    const url = `${this.baseUrl}/api/vocab/rooms/${clean}/events`;
    let closed = false;
    handlers.onStatusChange?.('connecting');

    const es = new EventSource(url, { withCredentials: true });
    const parseJson = (ev: MessageEvent): AnyRec | null => {
      if (!ev || typeof ev.data !== 'string' || !ev.data) return null;
      try {
        const parsed = JSON.parse(ev.data);
        return parsed && typeof parsed === 'object' ? (parsed as AnyRec) : null;
      } catch {
        return null;
      }
    };

    const bind = (eventName: string, cb: (payload: AnyRec) => void): void => {
      es.addEventListener(eventName, (rawEv) => {
        if (closed) return;
        const payload = parseJson(rawEv as MessageEvent);
        if (payload) cb(payload);
      });
    };

    bind('room_state', (p) => {
      if (p.room) handlers.onState?.(p.room as VocabRoomView, p.battle as VocabRoomTickSnap | undefined);
    });
    bind('room_update', (p) => {
      if (p.room) handlers.onUpdate?.(p.room as VocabRoomView);
    });
    bind('room_start', (p) => {
      if (p.room) handlers.onStart?.(p.room as VocabRoomView, p.battle as VocabRoomTickSnap | undefined);
    });
    bind('room_action', (p) => {
      handlers.onAction?.(p as unknown as VocabRoomActionEvent);
    });
    bind('room_tick', (p) => {
      handlers.onTick?.(p as unknown as VocabRoomTickSnap);
    });
    bind('room_finish', (p) => {
      const winner = (p.winner === 'left' || p.winner === 'right' ? p.winner : 'draw') as 'left' | 'right' | 'draw';
      const reason = typeof p.reason === 'string' ? p.reason : undefined;
      if (p.room) handlers.onFinish?.(p.room as VocabRoomView, winner, reason, p.battle as VocabRoomTickSnap | undefined);
    });
    bind('room_closed', (p) => {
      const reason = typeof p.reason === 'string' ? p.reason : undefined;
      handlers.onClosed?.(reason);
    });

    es.onopen = () => {
      if (!closed) handlers.onStatusChange?.('connected');
    };
    es.onerror = () => {
      if (closed) return;
      handlers.onStatusChange?.(es.readyState === EventSource.CLOSED ? 'closed' : 'reconnecting');
    };

    return () => {
      if (closed) return;
      closed = true;
      es.close();
      handlers.onStatusChange?.('closed');
    };
  }
}

export const apiClient = new ApiClient();
