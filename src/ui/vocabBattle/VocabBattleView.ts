/**
 * 《单词侏罗纪》 JURASSIC WORDS — 主视图控制器
 * - 完全替代原有英语单词刷题页，纯 4 选 1 认词对推（零默写/零拼写输入）
 * - 三大视图状态：首页选关大厅（home） / 实时横版对战（battle） / 战后结算与错词复盘（result）
 * - 内置 1000 词闪卡单词本浮层，自动对接后端 /api/vocab/battle-deck 与 /api/vocab/battle-result
 */

import type {
  ApiClient,
  VocabBattleDeck,
  VocabBattleResultResponse,
  VocabBattleWordOutcome,
  VocabOverview,
  VocabUnitProgress,
  VocabWordItem,
} from '../../api/client';
import { VocabBattleAudio, type JurassicSkillId } from './VocabBattleAudio';
import {
  DINO_SPECIES,
  VocabBattleEngine,
  getNextDinoGoal,
  type AiDifficulty,
  type BattleMode,
  type BattleSide,
} from './VocabBattleEngine';
import { VocabBattleRenderer, jurassicAssetUrl, preloadJurassicAssets } from './VocabBattleRenderer';
import {
  VocabQuestionDeck,
  type JurassicChoiceQuestion,
  type VocabPromptMode,
} from './VocabQuestionDeck';
import './vocabBattle.css';

export interface VocabBattleViewCallbacks {
  readonly onExitToLobby: () => void;
  readonly onSwitchSubject?: (subjectId: string) => void;
  readonly onProgressUpdated?: (overview: VocabOverview) => void;
  readonly onRecordLocalPractice?: (unitId: string, unitLabel: string, outcomes: readonly { correct: boolean }[]) => void;
  readonly onToast?: (msg: string, kind?: 'info' | 'warn' | 'error') => void;
}

export interface VocabBattleViewOptions {
  readonly api: ApiClient;
  readonly initialMuted?: boolean;
  readonly initialReducedFlash?: boolean;
  readonly playerName?: string;
  readonly callbacks: VocabBattleViewCallbacks;
}

type ScreenState = 'home' | 'battle' | 'result';

interface PlayerPadState {
  readonly side: BattleSide;
  deck: VocabQuestionDeck;
  question: JurassicChoiceQuestion | null;
  lockedUntilMs: number;
  feedbackChoiceIdx: number | null;
  feedbackCorrectIdx: number | null;
  nextTimer: number | null;
  pendingAdvance: boolean;
  // DOM refs for zero-flicker incremental updates
  padEl?: HTMLElement;
  hintEl?: HTMLElement;
  wordEl?: HTMLElement;
  subEl?: HTMLElement;
  streakEl?: HTMLElement;
  nextDinoEl?: HTMLElement;
  optBtns: HTMLButtonElement[];
  energyTextEl?: HTMLElement;
  energyFillEl?: HTMLElement;
  skillBtns: Partial<Record<JurassicSkillId, HTMLButtonElement>>;
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className = '',
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function clearNode(node: HTMLElement): void {
  while (node.firstChild) node.removeChild(node.firstChild);
}

function formatClock(sec: number): string {
  const total = Math.max(0, Math.ceil(sec));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${s < 10 ? '0' : ''}${s}`;
}

export class VocabBattleView {
  public readonly root: HTMLElement;

  private readonly api: ApiClient;
  private readonly callbacks: VocabBattleViewCallbacks;
  private readonly audio: VocabBattleAudio;
  private readonly playerName: string;
  private reducedFlash: boolean;

  private screen: ScreenState = 'home';
  private overview: VocabOverview | null = null;
  private selectedUnit = 1; // 0 = 全部 1000 词, 1..10 = 第 N 关
  private unitManuallySelected = false;
  private promptMode: VocabPromptMode = 'mixed';
  private aiDifficulty: AiDifficulty = 'normal';
  private lastBattleMode: BattleMode = 'solo';
  private loadingDeck = false;
  private paused = false;

  // 单词本浮层状态
  private bookOpen = false;
  private bookUnit = 1;
  private bookWords: readonly VocabWordItem[] = [];
  private bookLoading = false;
  private bookRequestSeq = 0;
  private readonly bookRevealed = new Set<string>();

  // 实时对战状态
  private engine: VocabBattleEngine | null = null;
  private renderer: VocabBattleRenderer | null = null;
  private currentDeck: VocabBattleDeck | null = null;
  private leftPad: PlayerPadState | null = null;
  private rightPad: PlayerPadState | null = null;
  private rafId = 0;
  private lastFrameMs = 0;
  private disposed = false;

  // 实时 HUD DOM refs
  private hudLeftHpText?: HTMLElement;
  private hudLeftHpFill?: HTMLElement;
  private hudRightHpText?: HTMLElement;
  private hudRightHpFill?: HTMLElement;
  private hudTimerBox?: HTMLElement;
  private hudTimerVal?: HTMLElement;
  private hudTimerPhase?: HTMLElement;

  // 结算同步结果
  private lastWinner: BattleSide | 'draw' = 'draw';
  private lastSyncResult: VocabBattleResultResponse | null = null;
  private lastSyncError = '';
  private lastSoloOutcomes: readonly VocabBattleWordOutcome[] = [];
  private lastSoloUnitOrder = 0;
  private syncInFlight = false;
  private syncRequestSeq = 0;

  private readonly topbarEl: HTMLElement;
  private readonly bodyEl: HTMLElement;

  public constructor(options: VocabBattleViewOptions) {
    this.api = options.api;
    this.callbacks = options.callbacks;
    this.playerName = options.playerName?.trim() || '我方龙巢';
    this.reducedFlash = Boolean(options.initialReducedFlash);
    this.audio = new VocabBattleAudio(Boolean(options.initialMuted));

    this.root = el('section', 'jw-shell');
    this.topbarEl = el('header', 'jw-topbar');
    this.bodyEl = el('div', 'jw-stage-body');
    this.root.append(this.topbarEl, this.bodyEl);

    preloadJurassicAssets();
    this.render();
    void this.loadOverview();
  }

  public setMuted(muted: boolean): void {
    this.audio.setMuted(muted);
  }

  public setReducedFlash(reduced: boolean): void {
    this.reducedFlash = reduced;
    this.renderer?.setReducedFlash(reduced);
  }

  public handleKeyDown(event: KeyboardEvent): boolean {
    if (this.disposed) return false;
    if (event.isComposing || event.repeat || event.ctrlKey || event.metaKey || event.altKey) return false;

    if (event.key === 'Escape') {
      if (this.bookOpen) {
        this.bookOpen = false;
        this.bookRequestSeq += 1;
        this.render();
        return true;
      }
      if (this.screen === 'battle') {
        this.togglePause();
        return true;
      }
      this.callbacks.onExitToLobby();
      return true;
    }

    if (this.screen !== 'battle' || this.paused || !this.engine || this.engine.finished) {
      return false;
    }

    const key = event.key.toLowerCase();

    // P1（单人 & 双人左侧）：1/2/3/4 选答案，Q/W/E 放技能
    const leftChoiceMap: Record<string, number> = { '1': 0, '2': 1, '3': 2, '4': 3 };
    if (key in leftChoiceMap && this.leftPad) {
      event.preventDefault();
      this.onSelectOption(this.leftPad, leftChoiceMap[key]!);
      return true;
    }
    const leftSkillMap: Record<string, JurassicSkillId> = { q: 'meteor', w: 'shield', e: 'reinforce' };
    if (key in leftSkillMap && this.leftPad) {
      event.preventDefault();
      this.onCastSkill('left', leftSkillMap[key]!);
      return true;
    }

    // P2（仅双人右侧）：7/8/9/0 或 u/i/j/k 选答案，o/p/[ 放技能
    if (this.engine.mode === 'duo' && this.rightPad) {
      const rightChoiceMap: Record<string, number> = {
        '7': 0, '8': 1, '9': 2, '0': 3,
        u: 0, i: 1, j: 2, k: 3,
      };
      if (key in rightChoiceMap) {
        event.preventDefault();
        this.onSelectOption(this.rightPad, rightChoiceMap[key]!);
        return true;
      }
      const rightSkillMap: Record<string, JurassicSkillId> = { o: 'meteor', p: 'shield', '[': 'reinforce' };
      if (key in rightSkillMap) {
        event.preventDefault();
        this.onCastSkill('right', rightSkillMap[key]!);
        return true;
      }
    }

    return false;
  }

  public dispose(): void {
    this.disposed = true;
    this.stopBattleLoop();
    this.clearPadTimers();
    this.audio.dispose();
    this.root.remove();
  }

  private togglePause(): void {
    if (this.screen !== 'battle' || !this.engine || this.engine.finished) return;
    this.paused = !this.paused;
    if (this.paused) {
      this.audio.cancelSpeech();
    } else {
      this.lastFrameMs = performance.now();
      for (const pad of [this.leftPad, this.rightPad]) {
        if (pad?.pendingAdvance) {
          pad.pendingAdvance = false;
          this.advancePadQuestion(pad);
        }
      }
    }
    this.renderTopbar();
  }

  private compactOutcomes(outcomes: readonly VocabBattleWordOutcome[]): VocabBattleWordOutcome[] {
    const order: string[] = [];
    const map = new Map<string, VocabBattleWordOutcome>();
    for (const item of outcomes) {
      const existing = map.get(item.wordId);
      if (!existing) {
        map.set(item.wordId, { wordId: item.wordId, correct: item.correct, elapsedMs: item.elapsedMs });
        order.push(item.wordId);
      } else if (!item.correct && existing.correct) {
        map.set(item.wordId, { wordId: item.wordId, correct: false, elapsedMs: item.elapsedMs });
      }
    }
    return order.slice(0, 300).map((id) => map.get(id)!);
  }

  // ==========================================================================
  // 数据加载与进度同步
  // ==========================================================================

  private async loadOverview(): Promise<void> {
    if (!this.api.isServerOnline()) return;
    try {
      const ov = await this.api.getVocabOverview(0);
      if (this.disposed) return;
      this.overview = ov;
      this.callbacks.onProgressUpdated?.(ov);
      // 仅在用户尚未手动选关且仍处于首页（未打开单词本）时推荐优先复习关
      if (!this.unitManuallySelected && this.screen === 'home' && !this.bookOpen && ov.units.length > 0 && this.selectedUnit === 1) {
        const recommended =
          ov.units.find((u) => (u.dueReviewCount ?? 0) > 0) ??
          ov.units.find((u) => u.learned < u.total) ??
          ov.units[0]!;
        this.selectedUnit = recommended.order;
        this.bookUnit = recommended.order;
      }
      if (this.screen !== 'battle') {
        this.render();
      } else {
        this.renderTopbar();
      }
    } catch {
      // 网络波动时保留界面可用
    }
  }

  private isBattleScreen(): boolean {
    return this.screen === 'battle';
  }

  private async openWordBook(unitOrder?: number): Promise<void> {
    if (this.isBattleScreen()) return;
    const reqSeq = ++this.bookRequestSeq;
    this.bookOpen = true;
    this.bookUnit = unitOrder ?? (this.selectedUnit > 0 ? this.selectedUnit : 1);
    this.bookWords = [];
    this.bookLoading = true;
    this.render();
    try {
      const ov = await this.api.getVocabOverview(this.bookUnit);
      if (this.disposed || reqSeq !== this.bookRequestSeq) return;
      this.overview = ov;
      this.bookWords = ov.words ?? [];
      this.callbacks.onProgressUpdated?.(ov);
    } catch {
      if (this.disposed || reqSeq !== this.bookRequestSeq) return;
      this.callbacks.onToast?.('单词本加载失败，请稍后重试', 'warn');
    } finally {
      if (!this.disposed && reqSeq === this.bookRequestSeq) {
        this.bookLoading = false;
        if (!this.isBattleScreen()) this.render();
      }
    }
  }

  private async startMatch(mode: BattleMode): Promise<void> {
    if (this.loadingDeck) return;
    this.audio.unlock();
    this.loadingDeck = true;
    this.lastBattleMode = mode;
    if (this.screen === 'home' || this.screen === 'result') {
      this.render();
    }

    try {
      const deck = await this.api.getVocabBattleDeck(this.selectedUnit, 90);
      if (this.disposed) return;
      if (!deck.words || deck.words.length < 4) {
        this.callbacks.onToast?.('当前关卡词库不足 4 词，请切换其他关卡', 'warn');
        this.loadingDeck = false;
        if (this.screen === 'home' || this.screen === 'result') this.render();
        return;
      }
      this.currentDeck = deck;
      this.overview = {
        totalWords: deck.totalWords,
        learnedWords: deck.learnedWords,
        masteredWords: deck.masteredWords,
        dueReviewCount: deck.dueReviewCount,
        units: deck.units,
      };
      this.beginBattle(mode, deck);
    } catch (err) {
      if (this.disposed) return;
      this.callbacks.onToast?.(
        err instanceof Error ? err.message : '加载对战词包失败，请重试',
        'error',
      );
    } finally {
      this.loadingDeck = false;
      if (!this.disposed && (this.screen === 'home' || this.screen === 'result')) {
        this.render();
      }
    }
  }

  private beginBattle(mode: BattleMode, deck: VocabBattleDeck): void {
    this.stopBattleLoop();
    this.clearPadTimers();
    this.bookOpen = false;
    this.bookRequestSeq += 1;
    this.paused = false;
    this.lastSyncResult = null;
    this.lastSyncError = '';
    this.lastSoloOutcomes = [];
    this.lastSoloUnitOrder = deck.unitOrder;
    this.syncInFlight = false;
    this.syncRequestSeq += 1;

    // 1. 构建每侧独立题库（双人同屏时右侧洗牌，避免两侧同时看到同一词互相抄答案）
    const leftDeck = new VocabQuestionDeck(deck.words, deck.distractors, this.promptMode, false);
    this.leftPad = {
      side: 'left',
      deck: leftDeck,
      question: leftDeck.nextQuestion(),
      lockedUntilMs: 0,
      feedbackChoiceIdx: null,
      feedbackCorrectIdx: null,
      nextTimer: null,
      pendingAdvance: false,
      optBtns: [],
      skillBtns: {},
    };

    if (mode === 'duo') {
      const rightDeck = new VocabQuestionDeck(deck.words, deck.distractors, this.promptMode, true);
      this.rightPad = {
        side: 'right',
        deck: rightDeck,
        question: rightDeck.nextQuestion(),
        lockedUntilMs: 0,
        feedbackChoiceIdx: null,
        feedbackCorrectIdx: null,
        nextTimer: null,
        pendingAdvance: false,
        optBtns: [],
        skillBtns: {},
      };
    } else {
      this.rightPad = null;
    }

    // 2. 启动 2D 实时对推引擎
    this.engine = new VocabBattleEngine(mode, this.aiDifficulty, deck.unitOrder, {
      onSummon: (_side, species) => this.audio.playSummon(species.tier),
      onSkill: (_side, skill) => this.audio.playSkill(skill),
      onHit: () => this.audio.playHit(),
      onDoubleGrowth: () => this.audio.playSkill('reinforce'),
      onMatchEnd: (winner) => this.handleBattleFinished(winner),
    });

    this.screen = 'battle';
    this.render();

    // 单人模式下首题自动朗读英文词
    if (mode === 'solo' && this.leftPad.question?.direction === 'en_to_zh') {
      this.audio.speakWord(this.leftPad.question.word.word);
    }

    this.lastFrameMs = performance.now();
    this.rafId = window.requestAnimationFrame(this.tickBattle);
  }

  private readonly tickBattle = (nowMs: number): void => {
    if (this.disposed || this.screen !== 'battle' || !this.engine) return;
    const dt = Math.min(0.05, Math.max(0, (nowMs - this.lastFrameMs) / 1000));
    this.lastFrameMs = nowMs;

    if (!this.paused && !this.engine.finished) {
      this.engine.step(dt);
    }

    if (this.disposed || this.screen !== 'battle' || this.engine.finished) {
      return;
    }

    this.renderer?.render(this.engine, this.paused);
    this.syncBattleHud();

    this.rafId = window.requestAnimationFrame(this.tickBattle);
  };

  private stopBattleLoop(): void {
    if (this.rafId) {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = 0;
    }
    this.renderer = null;
  }

  private clearPadTimers(): void {
    for (const pad of [this.leftPad, this.rightPad]) {
      if (pad?.nextTimer !== null && pad?.nextTimer !== undefined) {
        window.clearTimeout(pad.nextTimer);
        pad.nextTimer = null;
      }
    }
  }

  private handleBattleFinished(winner: BattleSide | 'draw'): void {
    this.stopBattleLoop();
    this.clearPadTimers();
    this.audio.cancelSpeech();
    this.lastWinner = winner;

    if (winner === 'left' || (this.engine?.mode === 'duo' && winner !== 'draw')) {
      this.audio.playVictory();
    } else {
      this.audio.playDefeat();
    }

    this.screen = 'result';
    this.render();

    // 单人冒险自动回写艾宾浩斯记忆进度；双人同屏默认不污染单人复习曲线
    const engine = this.engine;
    const deck = this.currentDeck;
    const outcomes = this.leftPad?.deck.getOutcomes() ?? [];
    if (engine && deck && outcomes.length > 0 && engine.mode === 'solo') {
      this.lastSoloOutcomes = outcomes;
      this.lastSoloUnitOrder = deck.unitOrder;
      this.callbacks.onRecordLocalPractice?.(
        `vocab_u${deck.unitOrder}`,
        deck.unitLabel,
        outcomes,
      );
      void this.syncBattleResultToServer(deck.unitOrder, 'solo', true, outcomes);
    }
  }

  private async syncBattleResultToServer(
    unitOrder: number,
    mode: BattleMode,
    syncSrs: boolean,
    outcomes: readonly VocabBattleWordOutcome[],
  ): Promise<void> {
    const compacted = this.compactOutcomes(outcomes);
    if (!this.api.isServerOnline() || compacted.length === 0) return;
    const reqSeq = ++this.syncRequestSeq;
    this.syncInFlight = true;
    this.lastSyncError = '';
    if (this.screen === 'result') this.render();
    try {
      const resp = await this.api.submitVocabBattleResult({
        unitOrder,
        mode,
        syncSrs,
        outcomes: compacted,
      });
      if (this.disposed || reqSeq !== this.syncRequestSeq) return;
      this.lastSyncResult = resp;
      this.lastSyncError = '';
      const ov: VocabOverview = {
        totalWords: resp.totalWords,
        learnedWords: resp.learnedWords,
        masteredWords: resp.masteredWords,
        dueReviewCount: resp.dueReviewCount,
        units: resp.units,
      };
      this.overview = ov;
      this.callbacks.onProgressUpdated?.(ov);
    } catch {
      if (this.disposed || reqSeq !== this.syncRequestSeq) return;
      this.lastSyncError = '网络波动，本次词库进度同步失败，可点击下方按钮重试';
      this.callbacks.onToast?.('网络波动，本次词库进度同步稍后重试', 'warn');
    } finally {
      if (!this.disposed && reqSeq === this.syncRequestSeq) {
        this.syncInFlight = false;
        if (this.screen === 'result' || this.screen === 'home') {
          this.render();
        } else if (this.screen === 'battle') {
          this.renderTopbar();
        }
      }
    }
  }

  // ==========================================================================
  // 答题与技能交互
  // ==========================================================================

  private onSelectOption(pad: PlayerPadState, chosenIndex: number): void {
    if (!this.engine || this.engine.finished || this.paused) return;
    const q = pad.question;
    if (!q) return;
    const now = Date.now();
    if (pad.nextTimer !== null || pad.feedbackChoiceIdx !== null || now < pad.lockedUntilMs) return;

    this.audio.unlock();
    const isCorrect = chosenIndex === q.correctIndex;
    pad.deck.recordAnswer(q, isCorrect);
    this.engine.handleAnswer(pad.side, isCorrect);

    pad.feedbackChoiceIdx = chosenIndex;
    pad.feedbackCorrectIdx = q.correctIndex;

    if (isCorrect) {
      const streak = this.engine.getSide(pad.side).streak;
      this.audio.playCorrect(streak);
      // 极快反馈（190ms）后立刻切下一题，保持视频里的爽快连击节奏
      pad.lockedUntilMs = now + 190;
      this.syncPadUI(pad);
      pad.nextTimer = window.setTimeout(() => {
        pad.nextTimer = null;
        if (this.paused) {
          pad.pendingAdvance = true;
          return;
        }
        this.advancePadQuestion(pad);
      }, 190);
    } else {
      this.audio.playWrong();
      // 答错高亮正确答案 780ms，确保记住词义同时防止盲点刷兵
      pad.lockedUntilMs = now + 780;
      pad.padEl?.classList.remove('is-stunned');
      void pad.padEl?.offsetWidth;
      pad.padEl?.classList.add('is-stunned');
      this.syncPadUI(pad);
      pad.nextTimer = window.setTimeout(() => {
        pad.nextTimer = null;
        if (this.paused) {
          pad.pendingAdvance = true;
          return;
        }
        this.advancePadQuestion(pad);
      }, 780);
    }
  }

  private advancePadQuestion(pad: PlayerPadState): void {
    if (this.disposed || this.screen !== 'battle' || !this.engine || this.engine.finished) return;
    pad.question = pad.deck.nextQuestion();
    pad.feedbackChoiceIdx = null;
    pad.feedbackCorrectIdx = null;
    pad.lockedUntilMs = 0;
    this.syncPadUI(pad);

    if (this.engine.mode === 'solo' && pad.side === 'left' && pad.question?.direction === 'en_to_zh') {
      this.audio.speakWord(pad.question.word.word);
    }
  }

  private onCastSkill(side: BattleSide, skill: JurassicSkillId): void {
    if (!this.engine || this.engine.finished || this.paused) return;
    this.audio.unlock();
    const ok = this.engine.castSkill(side, skill);
    if (ok) {
      const pad = side === 'left' ? this.leftPad : this.rightPad;
      if (pad) this.syncPadUI(pad);
    }
  }

  // ==========================================================================
  // DOM 渲染
  // ==========================================================================

  private render(): void {
    this.renderTopbar();
    clearNode(this.bodyEl);

    if (this.screen === 'home') {
      this.renderHome();
    } else if (this.screen === 'battle') {
      this.renderBattle();
    } else {
      this.renderResult();
    }

    if (this.bookOpen) {
      this.renderWordBookOverlay();
    }
  }

  private renderTopbar(): void {
    clearNode(this.topbarEl);

    const leftGroup = el('div', 'jw-brand-group');
    leftGroup.appendChild(el('span', 'jw-brand-badge', '🦖 单词侏罗纪'));
    const ov = this.overview;
    if (ov) {
      leftGroup.appendChild(
        el(
          'span',
          'jw-progress-chip',
          `已学 ${ov.learnedWords}/${ov.totalWords} · 掌握 ${ov.masteredWords} · 待复习 ${ov.dueReviewCount ?? 0}`,
        ),
      );
    } else {
      leftGroup.appendChild(el('span', 'jw-progress-chip', '小学英语 1000 词 · 纯学不扣额度'));
    }

    const actions = el('div', 'jw-topbar-actions');

    if (this.screen === 'battle') {
      const pauseBtn = el('button', `jw-top-btn ${this.paused ? 'is-active' : ''}`, this.paused ? '▶ 继续' : '⏸ 暂停') as HTMLButtonElement;
      pauseBtn.type = 'button';
      pauseBtn.addEventListener('click', () => this.togglePause());
      actions.appendChild(pauseBtn);

      const quitBtn = el('button', 'jw-top-btn is-danger', '结束本局') as HTMLButtonElement;
      quitBtn.type = 'button';
      quitBtn.addEventListener('click', () => {
        const engine = this.engine;
        const deck = this.currentDeck;
        const outcomes = this.leftPad?.deck.getOutcomes() ?? [];
        this.stopBattleLoop();
        this.clearPadTimers();
        this.audio.cancelSpeech();
        this.paused = false;
        this.screen = 'home';
        this.render();
        if (engine?.mode === 'solo' && deck && outcomes.length > 0) {
          this.callbacks.onRecordLocalPractice?.(`vocab_u${deck.unitOrder}`, deck.unitLabel, outcomes);
          void this.syncBattleResultToServer(deck.unitOrder, 'solo', true, outcomes);
        }
      });
      actions.appendChild(quitBtn);
    } else {
      const bookBtn = el('button', `jw-top-btn ${this.bookOpen ? 'is-active' : ''}`, '📖 单词本') as HTMLButtonElement;
      bookBtn.type = 'button';
      bookBtn.addEventListener('click', () => {
        if (this.bookOpen) {
          this.bookOpen = false;
          this.bookRequestSeq += 1;
          this.render();
        } else {
          void this.openWordBook();
        }
      });
      actions.appendChild(bookBtn);

      if (this.callbacks.onSwitchSubject) {
        const mathBtn = el('button', 'jw-top-btn', '÷ 数学专项') as HTMLButtonElement;
        mathBtn.type = 'button';
        mathBtn.addEventListener('click', () => this.callbacks.onSwitchSubject?.('math_practice'));
        const gramBtn = el('button', 'jw-top-btn', 'S+V 英语语法') as HTMLButtonElement;
        gramBtn.type = 'button';
        gramBtn.addEventListener('click', () => this.callbacks.onSwitchSubject?.('english_grammar'));
        actions.append(mathBtn, gramBtn);
      }
    }

    const voiceBtn = el(
      'button',
      `jw-top-btn ${this.audio.isVoiceEnabled() ? 'is-active' : ''}`,
      this.audio.isVoiceEnabled() ? '🔊 朗读开' : '🔇 朗读关',
    ) as HTMLButtonElement;
    voiceBtn.type = 'button';
    voiceBtn.addEventListener('click', () => {
      this.audio.setVoiceEnabled(!this.audio.isVoiceEnabled());
      this.renderTopbar();
    });
    actions.appendChild(voiceBtn);

    const exitBtn = el('button', 'jw-top-btn', '返回大厅') as HTMLButtonElement;
    exitBtn.type = 'button';
    exitBtn.addEventListener('click', () => {
      if (this.screen === 'battle' && this.engine?.mode === 'solo' && this.currentDeck) {
        const outcomes = this.leftPad?.deck.getOutcomes() ?? [];
        if (outcomes.length > 0) {
          this.callbacks.onRecordLocalPractice?.(
            `vocab_u${this.currentDeck.unitOrder}`,
            this.currentDeck.unitLabel,
            outcomes,
          );
          const compacted = this.compactOutcomes(outcomes);
          if (compacted.length > 0) {
            void this.api
              .submitVocabBattleResult({
                unitOrder: this.currentDeck.unitOrder,
                mode: 'solo',
                syncSrs: true,
                outcomes: compacted,
              })
              .then((resp) => {
                this.callbacks.onProgressUpdated?.({
                  totalWords: resp.totalWords,
                  learnedWords: resp.learnedWords,
                  masteredWords: resp.masteredWords,
                  dueReviewCount: resp.dueReviewCount,
                  units: resp.units,
                });
              })
              .catch(() => {});
          }
        }
      }
      this.callbacks.onExitToLobby();
    });
    actions.appendChild(exitBtn);

    this.topbarEl.append(leftGroup, actions);
  }

  private renderHome(): void {
    const home = el('div', 'jw-home');

    // 1. 顶部绘本风主题 Hero：左霸王龙 + 中央立体标题与双主按钮 + 右蓝三角龙
    const hero = el('div', 'jw-hero-banner');

    const leftMascot = el('img', 'jw-hero-mascot is-left') as HTMLImageElement;
    leftMascot.src = jurassicAssetUrl('trex-red.webp');
    leftMascot.alt = '霸王龙';

    const centerWrap = el('div', 'jw-hero-center');
    centerWrap.append(
      el('h2', 'jw-hero-title', '单词侏罗纪'),
      el('div', 'jw-hero-tagline', '纯 4 选 1 极速认词 · 连对召唤恐龙军团 · 攻破对方龙巢'),
    );

    const modeRow = el('div', 'jw-mode-cta-row');

    const duoBtn = el('button', 'jw-mode-btn is-duo') as HTMLButtonElement;
    duoBtn.type = 'button';
    duoBtn.disabled = this.loadingDeck;
    duoBtn.append(
      el('span', 'jw-mode-btn-title', this.loadingDeck && this.lastBattleMode === 'duo' ? '正在召唤恐龙...' : '⚔️ 双人同屏'),
      el('span', 'jw-mode-btn-desc', '一台平板/电脑左右 PK'),
    );
    duoBtn.addEventListener('click', () => void this.startMatch('duo'));

    const soloBtn = el('button', 'jw-mode-btn is-solo') as HTMLButtonElement;
    soloBtn.type = 'button';
    soloBtn.disabled = this.loadingDeck;
    soloBtn.append(
      el('span', 'jw-mode-btn-title', this.loadingDeck && this.lastBattleMode === 'solo' ? '正在加载词包...' : '🦖 单人冒险'),
      el('span', 'jw-mode-btn-desc', '自动同步艾宾浩斯复习'),
    );
    soloBtn.addEventListener('click', () => void this.startMatch('solo'));

    modeRow.append(duoBtn, soloBtn);
    centerWrap.appendChild(modeRow);

    const rightMascot = el('img', 'jw-hero-mascot is-right') as HTMLImageElement;
    rightMascot.src = jurassicAssetUrl('tricera-blue.webp');
    rightMascot.alt = '蓝方三角龙';

    hero.append(leftMascot, centerWrap, rightMascot);
    home.appendChild(hero);

    // 2. 选关 + 题型/难度配置区
    const cfgGrid = el('div', 'jw-config-grid');

    const unitCard = el('div', 'jw-card');
    const unitTitle = el('div', 'jw-card-title');
    unitTitle.append(
      el('span', '', '🗺️ 选择词库关卡（优先推送待复习词与新词）'),
      el('span', '', this.selectedUnit === 0 ? '当前：全部 1000 词' : `当前：第 ${this.selectedUnit} 关`),
    );
    unitCard.appendChild(unitTitle);

    const unitGrid = el('div', 'jw-unit-grid');
    const units: readonly VocabUnitProgress[] = this.overview?.units ?? [];

    const allBtn = el('button', `jw-unit-btn ${this.selectedUnit === 0 ? 'is-active' : ''}`) as HTMLButtonElement;
    allBtn.type = 'button';
    allBtn.append(
      el('span', 'jw-unit-btn-name', '🌟 全部 1000 词'),
      el(
        'span',
        'jw-unit-btn-meta',
        this.overview ? `已学 ${this.overview.learnedWords}/${this.overview.totalWords}` : '全库智能抽词',
      ),
    );
    allBtn.addEventListener('click', () => {
      this.unitManuallySelected = true;
      this.selectedUnit = 0;
      this.render();
    });
    unitGrid.appendChild(allBtn);

    const fallbackUnits: VocabUnitProgress[] =
      units.length > 0
        ? [...units]
        : Array.from({ length: 10 }, (_, idx) => ({
            id: `u${idx + 1}`,
            order: idx + 1,
            label: `第${idx + 1}关`,
            total: 100,
            learned: 0,
            mastered: 0,
            dueReviewCount: 0,
          }));

    for (const u of fallbackUnits) {
      const shortLabel = u.label.includes('·') ? u.label.split('·')[1]!.trim() : u.label;
      const btn = el('button', `jw-unit-btn ${this.selectedUnit === u.order ? 'is-active' : ''}`) as HTMLButtonElement;
      btn.type = 'button';
      btn.title = u.label;
      btn.append(
        el('span', 'jw-unit-btn-name', `第${u.order}关 · ${shortLabel}`),
        el(
          'span',
          'jw-unit-btn-meta',
          (u.dueReviewCount ?? 0) > 0
            ? `已学 ${u.learned}/${u.total} · 待复习 ${u.dueReviewCount}`
            : `已学 ${u.learned}/${u.total} · 掌握 ${u.mastered}`,
        ),
      );
      btn.addEventListener('click', () => {
        this.unitManuallySelected = true;
        this.selectedUnit = u.order;
        this.render();
      });
      unitGrid.appendChild(btn);
    }
    unitCard.appendChild(unitGrid);

    // 右侧：题型 + 单人 AI 难度
    const optCard = el('div', 'jw-card');
    optCard.appendChild(el('div', 'jw-card-title', '🎯 出题方向（4 选 1）'));
    const modePills = el('div', 'jw-pill-row');
    const promptOpts: Array<{ id: VocabPromptMode; label: string }> = [
      { id: 'en_to_zh', label: '看英选中' },
      { id: 'zh_to_en', label: '看中选英' },
      { id: 'mixed', label: '英汉混合（推荐）' },
    ];
    for (const po of promptOpts) {
      const b = el('button', `jw-pill-btn ${this.promptMode === po.id ? 'is-active' : ''}`, po.label) as HTMLButtonElement;
      b.type = 'button';
      b.addEventListener('click', () => {
        this.promptMode = po.id;
        this.render();
      });
      modePills.appendChild(b);
    }
    optCard.appendChild(modePills);

    optCard.appendChild(el('div', 'jw-card-title', '🤖 单人冒险 AI 强度'));
    const diffPills = el('div', 'jw-pill-row');
    const diffOpts: Array<{ id: AiDifficulty; label: string }> = [
      { id: 'easy', label: '幼龙 · 轻松' },
      { id: 'normal', label: '猎手 · 标准' },
      { id: 'hard', label: '霸主 · 挑战' },
    ];
    for (const d of diffOpts) {
      const b = el('button', `jw-pill-btn ${this.aiDifficulty === d.id ? 'is-active' : ''}`, d.label) as HTMLButtonElement;
      b.type = 'button';
      b.addEventListener('click', () => {
        this.aiDifficulty = d.id;
        this.render();
      });
      diffPills.appendChild(b);
    }
    optCard.appendChild(diffPills);

    optCard.appendChild(
      el(
        'div',
        'jw-tip-note',
        '💡 电脑快捷键：P1 用 1~4 答题、Q/W/E 放技能；双人 P2 用 7~0（或 U/I/J/K）答题、O/P/[ 放技能。平板直接触屏点击！',
      ),
    );

    cfgGrid.append(unitCard, optCard);
    home.appendChild(cfgGrid);

    // 3. 底部恐龙精绘图鉴 & 三技能说明
    const guideRow = el('div', 'jw-guide-row');

    const dinoCard = el('div', 'jw-card');
    dinoCard.appendChild(el('div', 'jw-card-title', '🦕 连对召唤恐龙升阶图鉴'));
    const dinoStrip = el('div', 'jw-dino-strip');
    const dinoThumbUrls = [
      jurassicAssetUrl('stego-red.webp'),
      jurassicAssetUrl('tricera-red.webp'),
      jurassicAssetUrl('ptero-red.webp'),
      jurassicAssetUrl('trex-red.webp'),
    ];
    DINO_SPECIES.forEach((sp, i) => {
      const dc = el('div', 'jw-dino-card');
      const thumb = el('img', 'jw-dino-thumb') as HTMLImageElement;
      thumb.src = dinoThumbUrls[i]!;
      thumb.alt = sp.name;
      const req = sp.tier === 1 ? '连对 1~2' : sp.tier === 2 ? '连对 3~4' : sp.tier === 3 ? '连对 5~6' : '连对 7+';
      dc.append(
        thumb,
        el('strong', '', sp.name),
        el('span', '', req),
        el('small', '', sp.role),
      );
      dinoStrip.appendChild(dc);
    });
    dinoCard.appendChild(dinoStrip);

    const skillCard = el('div', 'jw-card');
    skillCard.appendChild(el('div', 'jw-card-title', '⚡ 攒满能量释放三大技能'));
    const skillStrip = el('div', 'jw-skill-strip');
    const skills: Array<[string, string, string, string]> = [
      ['☄️', 'is-meteor', '陨石', '群体轰炸敌军'],
      ['🛡️', 'is-shield', '护盾', '守护龙巢回血'],
      ['🦕', 'is-reinforce', '增援', '立刻召唤援军'],
    ];
    for (const [icon, cls, name, desc] of skills) {
      const sc = el('div', 'jw-skill-guide');
      sc.append(
        el('div', `jw-skill-badge-icon ${cls}`, icon),
        el('strong', '', name),
        el('small', '', desc),
      );
      skillStrip.appendChild(sc);
    }
    skillCard.appendChild(skillStrip);

    guideRow.append(dinoCard, skillCard);
    home.appendChild(guideRow);

    this.bodyEl.appendChild(home);
  }

  private renderBattle(): void {
    const engine = this.engine;
    if (!engine || !this.leftPad) return;

    const battle = el('div', 'jw-battle');

    // 1. 顶部双方血条 & 计时器 HUD
    const hud = el('div', 'jw-battle-hud');

    const leftBar = el('div', 'jw-nest-bar is-left');
    const leftLbl = el('div', 'jw-nest-label');
    const leftIcon = el('img', 'jw-nest-avatar') as HTMLImageElement;
    leftIcon.src = jurassicAssetUrl('nest-red.webp');
    leftIcon.alt = '红方龙巢';
    leftLbl.append(
      leftIcon,
      el('span', '', engine.mode === 'duo' ? '玩家 1 龙巢' : this.playerName),
    );
    this.hudLeftHpText = el('span', '', `${engine.left.nestHp}/${engine.left.nestMaxHp}`);
    leftLbl.appendChild(this.hudLeftHpText);
    const leftTrack = el('div', 'jw-nest-track');
    this.hudLeftHpFill = el('div', 'jw-nest-fill is-left');
    leftTrack.appendChild(this.hudLeftHpFill);
    leftBar.append(leftLbl, leftTrack);

    this.hudTimerBox = el('div', 'jw-timer-box');
    this.hudTimerVal = el('div', 'jw-timer-val', formatClock(engine.timeLeftSec));
    this.hudTimerPhase = el('div', 'jw-timer-phase', this.currentDeck?.unitLabel ?? '单词对推');
    this.hudTimerBox.append(this.hudTimerVal, this.hudTimerPhase);

    const rightBar = el('div', 'jw-nest-bar is-right');
    const rightLbl = el('div', 'jw-nest-label');
    const rightIcon = el('img', 'jw-nest-avatar') as HTMLImageElement;
    rightIcon.src = jurassicAssetUrl('nest-blue.webp');
    rightIcon.alt = '蓝方龙巢';
    this.hudRightHpText = el('span', '', `${engine.right.nestHp}/${engine.right.nestMaxHp}`);
    rightLbl.append(
      this.hudRightHpText,
      el('span', '', engine.mode === 'duo' ? '玩家 2 龙巢' : '恐龙军团 AI'),
      rightIcon,
    );
    const rightTrack = el('div', 'jw-nest-track');
    this.hudRightHpFill = el('div', 'jw-nest-fill is-right');
    rightTrack.appendChild(this.hudRightHpFill);
    rightBar.append(rightLbl, rightTrack);

    hud.append(leftBar, this.hudTimerBox, rightBar);
    battle.appendChild(hud);

    // 2. 上半屏 2D 实时战场 Canvas
    const canvasWrap = el('div', 'jw-canvas-wrap');
    const canvas = el('canvas', 'jw-canvas') as HTMLCanvasElement;
    canvasWrap.appendChild(canvas);
    battle.appendChild(canvasWrap);
    this.renderer = new VocabBattleRenderer(canvas, this.reducedFlash);

    // 3. 下半屏答题控制台（单人居中 / 双人左右分屏）
    const consoleWrap = el('div', `jw-console-wrap ${engine.mode === 'duo' ? 'is-duo' : 'is-solo'}`);
    consoleWrap.appendChild(this.buildPlayerPad(this.leftPad, ['1', '2', '3', '4']));
    if (engine.mode === 'duo' && this.rightPad) {
      consoleWrap.appendChild(this.buildPlayerPad(this.rightPad, ['7', '8', '9', '0']));
    }
    battle.appendChild(consoleWrap);

    this.bodyEl.appendChild(battle);
    this.syncBattleHud();
    this.syncPadUI(this.leftPad);
    if (this.rightPad) this.syncPadUI(this.rightPad);
    this.renderer.render(engine);
  }

  private buildPlayerPad(pad: PlayerPadState, keyHints: readonly string[]): HTMLElement {
    const padEl = el('div', `jw-player-pad ${pad.side === 'right' ? 'is-right' : 'is-left'}`);
    pad.padEl = padEl;

    // 头部：发音按钮 + 题目词 + 连击与下阶恐龙提示
    const head = el('div', 'jw-pad-head');
    const promptBlock = el('div', 'jw-pad-prompt-block');

    const speakBtn = el('button', 'jw-speak-btn', '🔊') as HTMLButtonElement;
    speakBtn.type = 'button';
    speakBtn.title = '点击朗读英文单词';
    const triggerSpeak = (): void => {
      this.audio.unlock();
      if (pad.question) {
        this.audio.speakWord(pad.question.word.word, true);
      }
    };
    speakBtn.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      e.preventDefault();
      triggerSpeak();
    });
    speakBtn.addEventListener('click', (e) => {
      if (e.detail === 0) triggerSpeak();
    });

    const promptTexts = el('div', 'jw-prompt-texts');
    pad.hintEl = el('div', 'jw-prompt-hint');
    pad.wordEl = el('div', 'jw-prompt-word');
    pad.subEl = el('div', 'jw-prompt-sub');
    promptTexts.append(pad.hintEl, pad.wordEl, pad.subEl);

    promptBlock.append(speakBtn, promptTexts);

    const streakBox = el('div', 'jw-streak-box');
    pad.streakEl = el('span', 'jw-streak-badge', '🔥 ×0');
    pad.nextDinoEl = el('span', 'jw-next-dino-hint', '答对召唤剑龙');
    streakBox.append(pad.streakEl, pad.nextDinoEl);

    head.append(promptBlock, streakBox);
    padEl.appendChild(head);

    // 2×2 四选一按钮网格（使用 pointerdown 实现平板零延迟双人同时触控）
    const grid = el('div', 'jw-options-grid');
    pad.optBtns = [];
    for (let i = 0; i < 4; i++) {
      const btn = el('button', 'jw-opt-btn') as HTMLButtonElement;
      btn.type = 'button';
      const keySpan = el('span', 'jw-opt-key', keyHints[i] ?? '');
      const textSpan = el('span', 'jw-opt-text', '');
      btn.append(keySpan, textSpan);
      btn.addEventListener('pointerdown', (e) => {
        if (e.pointerType === 'mouse' && e.button !== 0) return;
        e.preventDefault();
        this.onSelectOption(pad, i);
      });
      btn.addEventListener('click', (e) => {
        if (e.detail === 0) this.onSelectOption(pad, i);
      });
      pad.optBtns.push(btn);
      grid.appendChild(btn);
    }
    padEl.appendChild(grid);

    // 底部：能量条 + 陨石 / 护盾 / 增援三技能
    const dock = el('div', 'jw-skill-dock');
    const energyWrap = el('div', 'jw-energy-wrap');
    const energyMeta = el('div', 'jw-energy-meta');
    energyMeta.appendChild(el('span', '', '⚡ 技能能量'));
    pad.energyTextEl = el('span', '', '0%');
    energyMeta.appendChild(pad.energyTextEl);
    const energyTrack = el('div', 'jw-energy-track');
    pad.energyFillEl = el('div', 'jw-energy-fill');
    energyTrack.appendChild(pad.energyFillEl);
    energyWrap.append(energyMeta, energyTrack);

    const skillBtnsWrap = el('div', 'jw-skill-btns');
    pad.skillBtns = {};
    const skillDefs: Array<{ id: JurassicSkillId; label: string; cls: string }> = [
      { id: 'meteor', label: '☄️ 陨石', cls: 'is-meteor' },
      { id: 'shield', label: '🛡️ 护盾', cls: 'is-shield' },
      { id: 'reinforce', label: '🦕 增援', cls: 'is-reinforce' },
    ];
    for (const sd of skillDefs) {
      const sb = el('button', `jw-skill-btn ${sd.cls}`, sd.label) as HTMLButtonElement;
      sb.type = 'button';
      sb.addEventListener('pointerdown', (e) => {
        if (e.pointerType === 'mouse' && e.button !== 0) return;
        e.preventDefault();
        this.onCastSkill(pad.side, sd.id);
      });
      sb.addEventListener('click', (e) => {
        if (e.detail === 0) this.onCastSkill(pad.side, sd.id);
      });
      pad.skillBtns[sd.id] = sb;
      skillBtnsWrap.appendChild(sb);
    }

    dock.append(energyWrap, skillBtnsWrap);
    padEl.appendChild(dock);

    return padEl;
  }

  private syncBattleHud(): void {
    const engine = this.engine;
    if (!engine) return;

    if (this.hudLeftHpText) {
      const shieldTag = engine.left.shieldHp > 0 ? ` (+${engine.left.shieldHp}盾)` : '';
      this.hudLeftHpText.textContent = `${engine.left.nestHp}/${engine.left.nestMaxHp}${shieldTag}`;
    }
    if (this.hudLeftHpFill) {
      this.hudLeftHpFill.style.width = `${Math.max(0, (engine.left.nestHp / engine.left.nestMaxHp) * 100).toFixed(1)}%`;
    }
    if (this.hudRightHpText) {
      const shieldTag = engine.right.shieldHp > 0 ? ` (+${engine.right.shieldHp}盾)` : '';
      this.hudRightHpText.textContent = `${engine.right.nestHp}/${engine.right.nestMaxHp}${shieldTag}`;
    }
    if (this.hudRightHpFill) {
      this.hudRightHpFill.style.width = `${Math.max(0, (engine.right.nestHp / engine.right.nestMaxHp) * 100).toFixed(1)}%`;
    }
    if (this.hudTimerVal) {
      this.hudTimerVal.textContent = formatClock(engine.timeLeftSec);
    }
    if (this.hudTimerBox) {
      this.hudTimerBox.classList.toggle('is-double', engine.doubleGrowth);
    }
    if (this.hudTimerPhase) {
      this.hudTimerPhase.textContent = engine.doubleGrowth ? '⚡ 双倍成长中' : (this.currentDeck?.unitLabel ?? '单词对推');
    }

    // 同步能量条（确保 AI 或双倍成长状态实时反映到按钮）
    if (this.leftPad) this.syncPadEnergy(this.leftPad);
    if (this.rightPad) this.syncPadEnergy(this.rightPad);
  }

  private syncPadEnergy(pad: PlayerPadState): void {
    if (!this.engine) return;
    const st = this.engine.getSide(pad.side);
    const pct = Math.min(100, Math.round((st.energy / st.maxEnergy) * 100));
    const ready = st.energy >= st.maxEnergy;
    if (pad.energyTextEl) {
      pad.energyTextEl.textContent = ready ? '已满！选技能' : `${pct}%`;
    }
    if (pad.energyFillEl) {
      pad.energyFillEl.style.width = `${pct}%`;
      pad.energyFillEl.classList.toggle('is-full', ready);
    }
    for (const id of ['meteor', 'shield', 'reinforce'] as const) {
      const btn = pad.skillBtns[id];
      if (!btn) continue;
      btn.disabled = !ready;
      btn.classList.toggle('is-ready', ready);
    }
  }

  private syncPadUI(pad: PlayerPadState): void {
    if (!this.engine) return;
    const st = this.engine.getSide(pad.side);
    const q = pad.question;

    if (pad.hintEl) pad.hintEl.textContent = q?.promptHint ?? '';
    if (pad.wordEl) pad.wordEl.textContent = q?.promptMain ?? '准备中...';
    if (pad.subEl) pad.subEl.textContent = q?.promptSub ?? '';

    if (pad.streakEl) {
      pad.streakEl.textContent = `🔥 ×${st.streak}`;
    }
    if (pad.nextDinoEl) {
      const goal = getNextDinoGoal(st.streak);
      pad.nextDinoEl.textContent = goal
        ? `再连对 ${goal.remaining} 招${goal.nextName}`
        : '🦖 霸王龙火力全开！';
    }

    const locked = pad.feedbackChoiceIdx !== null;
    for (let i = 0; i < pad.optBtns.length; i++) {
      const btn = pad.optBtns[i]!;
      const textEl = btn.querySelector('.jw-opt-text');
      if (textEl) textEl.textContent = q?.options[i] ?? '';
      btn.disabled = locked;
      btn.classList.toggle('is-correct', locked && pad.feedbackCorrectIdx === i);
      btn.classList.toggle(
        'is-wrong',
        locked && pad.feedbackChoiceIdx === i && pad.feedbackChoiceIdx !== pad.feedbackCorrectIdx,
      );
    }

    this.syncPadEnergy(pad);
  }

  private renderResult(): void {
    const engine = this.engine;
    const result = el('div', 'jw-result');

    const hero = el('div', 'jw-result-hero');
    const mascot = el('img', 'jw-result-mascot') as HTMLImageElement;
    mascot.src = jurassicAssetUrl(this.lastWinner === 'right' ? 'trex-blue.webp' : 'trex-red.webp');
    mascot.alt = '霸王龙';
    const heroText = el('div', 'jw-result-hero-text');
    let title = '平局！势均力敌';
    let sub = '双方龙巢血量完全一致，再来一局分出胜负吧！';
    if (engine?.mode === 'duo') {
      if (this.lastWinner === 'left') {
        title = '🏆 玩家 1 获胜！';
        sub = '红橙恐龙军团成功攻破蓝方龙巢！';
      } else if (this.lastWinner === 'right') {
        title = '🏆 玩家 2 获胜！';
        sub = '天蓝恐龙军团成功攻破红方龙巢！';
      }
    } else {
      if (this.lastWinner === 'left') {
        title = '🎉 胜利！攻破恐龙军团龙巢！';
        sub = '你的英语词汇力势不可挡，恐龙大军凯旋而归！';
      } else if (this.lastWinner === 'right') {
        title = '💪 惜败！恐龙再集结';
        sub = '先看看下面的错词复盘，下一局用霸王龙反推回去！';
      }
    }
    heroText.append(el('h2', 'jw-result-title', title), el('div', 'jw-result-sub', sub));

    if (engine?.mode === 'solo') {
      const syncLine = this.syncInFlight
        ? '⏳ 正在同步艾宾浩斯记忆曲线...'
        : this.lastSyncResult
        ? `✅ 已同步 ${this.lastSyncResult.syncedWords} 个单词到艾宾浩斯复习曲线（累计已学 ${this.lastSyncResult.learnedWords} / ${this.lastSyncResult.totalWords} 词）`
        : this.lastSyncError
        ? `⚠️ ${this.lastSyncError}`
        : '本局未产生有效作答记录';
      heroText.appendChild(el('div', 'jw-result-sub', syncLine));
      if (this.lastSyncError && !this.syncInFlight && this.lastSoloOutcomes.length > 0) {
        const retryBtn = el('button', 'jw-top-btn is-active', '🔄 重试同步进度') as HTMLButtonElement;
        retryBtn.type = 'button';
        retryBtn.style.marginTop = '6px';
        retryBtn.addEventListener('click', () => {
          void this.syncBattleResultToServer(this.lastSoloUnitOrder, 'solo', true, this.lastSoloOutcomes);
        });
        heroText.appendChild(retryBtn);
      }
    } else {
      heroText.appendChild(
        el('div', 'jw-result-sub', '双人同屏模式为纯友谊对战，不计入个人艾宾浩斯记忆进度'),
      );
    }
    hero.append(mascot, heroText);
    result.appendChild(hero);

    // 战绩统计
    if (engine) {
      const statsRow = el('div', 'jw-stats-row');
      const addStat = (val: string, lbl: string): void => {
        const card = el('div', 'jw-stat-card');
        card.append(el('div', 'jw-stat-val', val), el('div', 'jw-stat-lbl', lbl));
        statsRow.appendChild(card);
      };
      if (engine.mode === 'solo') {
        const l = engine.left;
        const acc = l.answered > 0 ? Math.round((l.correct / l.answered) * 100) : 0;
        addStat(`${l.correct} / ${l.answered}`, '答对 / 总题数');
        addStat(`${acc}%`, '正确率');
        addStat(`${l.maxStreak}`, '最高连对');
        addStat(`${l.summoned}`, '召唤恐龙数');
        addStat(`${l.skillsUsed}`, '释放大招');
      } else {
        const l = engine.left;
        const r = engine.right;
        addStat(`${l.correct} 题 (连对 ${l.maxStreak})`, '🔥 玩家 1 战绩');
        addStat(`${r.correct} 题 (连对 ${r.maxStreak})`, '❄️ 玩家 2 战绩');
        addStat(`${l.summoned} vs ${r.summoned}`, '召唤恐龙对比');
        addStat(`${l.nestHp} vs ${r.nestHp}`, '剩余龙巢血量');
      }
      result.appendChild(statsRow);
    }

    // 战后错词复盘卡（收集 P1 + P2 的错词去重展示）
    const wrongMap = new Map<string, VocabWordItem>();
    for (const w of this.leftPad?.deck.getWrongWords() ?? []) wrongMap.set(w.id, w);
    for (const w of this.rightPad?.deck.getWrongWords() ?? []) wrongMap.set(w.id, w);
    const wrongWords = Array.from(wrongMap.values());

    const reviewCard = el('div', 'jw-card');
    reviewCard.appendChild(
      el(
        'div',
        'jw-card-title',
        wrongWords.length > 0
          ? `📝 本局错词复盘（共 ${wrongWords.length} 词 · 点击喇叭听发音）`
          : '🌟 本局零错词！词汇掌握非常扎实！',
      ),
    );
    if (wrongWords.length > 0) {
      const list = el('div', 'jw-wrong-list');
      for (const w of wrongWords) {
        const item = el('div', 'jw-wrong-item');
        const head = el('div', 'jw-wrong-head');
        const wordLabel = w.phonetic ? `${w.word}  ${w.phonetic}` : w.word;
        head.appendChild(el('span', 'jw-wrong-word', wordLabel));
        const spk = el('button', 'jw-speak-btn', '🔊') as HTMLButtonElement;
        spk.type = 'button';
        spk.addEventListener('click', () => {
          this.audio.unlock();
          this.audio.speakWord(w.word, true);
        });
        head.appendChild(spk);
        item.append(head, el('div', 'jw-wrong-zh', `${w.pos ? `[${w.pos}] ` : ''}${w.zh}`));
        if (w.example) {
          item.appendChild(el('div', 'jw-wrong-ex', w.exampleZh ? `${w.example}（${w.exampleZh}）` : w.example));
        }
        list.appendChild(item);
      }
      reviewCard.appendChild(list);
    }
    result.appendChild(reviewCard);

    // 底部操作按钮
    const actions = el('div', 'jw-result-actions');
    const replayBtn = el(
      'button',
      `jw-mode-btn ${this.lastBattleMode === 'duo' ? 'is-duo' : 'is-solo'}`,
    ) as HTMLButtonElement;
    replayBtn.type = 'button';
    replayBtn.disabled = this.loadingDeck;
    replayBtn.append(
      el('span', 'jw-mode-btn-title', this.loadingDeck ? '正在加载词包...' : '🔁 再来一局'),
      el('span', 'jw-mode-btn-desc', '重新抽词，强化本关错词'),
    );
    replayBtn.addEventListener('click', () => void this.startMatch(this.lastBattleMode));

    const homeBtn = el('button', 'jw-top-btn', '🗺️ 换一关 / 切模式') as HTMLButtonElement;
    homeBtn.type = 'button';
    homeBtn.style.padding = '12px 18px';
    homeBtn.style.fontSize = '14px';
    homeBtn.addEventListener('click', () => {
      this.screen = 'home';
      this.render();
    });

    const exitBtn = el('button', 'jw-top-btn', '返回机库大厅') as HTMLButtonElement;
    exitBtn.type = 'button';
    exitBtn.style.padding = '12px 18px';
    exitBtn.style.fontSize = '14px';
    exitBtn.addEventListener('click', () => this.callbacks.onExitToLobby());

    actions.append(replayBtn, homeBtn, exitBtn);
    result.appendChild(actions);

    this.bodyEl.appendChild(result);
  }

  private renderWordBookOverlay(): void {
    const overlay = el('div', 'jw-book-overlay');
    const head = el('div', 'jw-book-head');
    head.appendChild(el('strong', '', `📖 小学英语 1000 词 · 第 ${this.bookUnit} 关词表（点击卡片翻看/听读音）`));
    const closeBtn = el('button', 'jw-top-btn is-danger', '关闭单词本') as HTMLButtonElement;
    closeBtn.type = 'button';
    closeBtn.addEventListener('click', () => {
      this.bookOpen = false;
      this.bookRequestSeq += 1;
      this.render();
    });
    head.appendChild(closeBtn);
    overlay.appendChild(head);

    const unitRow = el('div', 'jw-pill-row');
    const units = this.overview?.units ?? [];
    for (const u of units) {
      const b = el('button', `jw-pill-btn ${this.bookUnit === u.order ? 'is-active' : ''}`, `第${u.order}关`) as HTMLButtonElement;
      b.type = 'button';
      b.addEventListener('click', () => void this.openWordBook(u.order));
      unitRow.appendChild(b);
    }
    overlay.appendChild(unitRow);

    if (this.bookLoading && this.bookWords.length === 0) {
      overlay.appendChild(el('div', 'jw-tip-note', '正在加载本关词表...'));
    } else {
      const grid = el('div', 'jw-book-grid');
      for (const w of this.bookWords) {
        const card = el(
          'button',
          `jw-book-card ${w.mastered ? 'is-mastered' : w.timesSeen > 0 ? 'is-seen' : ''}`,
        ) as HTMLButtonElement;
        card.type = 'button';
        const renderCard = (): void => {
          clearNode(card);
          const revealed = this.bookRevealed.has(w.id);
          card.appendChild(
            el('strong', '', `${w.word} ${w.mastered ? '✓' : w.timesSeen > 0 ? '·' : ''}`),
          );
          if (revealed) {
            if (w.phonetic) card.appendChild(el('small', '', `${w.phonetic} ${w.pos ?? ''}`));
            card.appendChild(el('span', '', w.zh));
            if (w.example) card.appendChild(el('small', '', w.example));
          } else {
            card.appendChild(el('small', '', '点击翻看释义并听发音'));
          }
        };
        renderCard();
        card.addEventListener('click', () => {
          this.audio.unlock();
          this.audio.speakWord(w.word, true);
          if (this.bookRevealed.has(w.id)) this.bookRevealed.delete(w.id);
          else this.bookRevealed.add(w.id);
          renderCard();
        });
        grid.appendChild(card);
      }
      overlay.appendChild(grid);
    }

    this.bodyEl.appendChild(overlay);
  }
}
