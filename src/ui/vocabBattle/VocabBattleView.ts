/**
 * 《单词侏罗纪》 JURASSIC WORDS — 主视图控制器
 * - 纯 4 选 1 认词对推（零默写/零拼写输入）
 * - 支持两种模式：
 *   1. 单人冒险闯关（本地 2D 引擎 vs 恐龙 AI，自动同步艾宾浩斯复习）
 *   2. 好友开房间联机对战（4 位房间号 + 开放房间列表 + 服务端权威 SSE 实时同步 + 各自设备全宽大屏作答 + 各自同步艾宾浩斯）
 * - 内置 1000 词闪卡单词本浮层与战后错词复盘卡
 */

import type {
  ApiClient,
  RoomStreamStatus,
  VocabBattleDeck,
  VocabBattleResultResponse,
  VocabBattleWordOutcome,
  VocabOverview,
  VocabRoomActionEvent,
  VocabRoomSummary,
  VocabRoomTickSnap,
  VocabRoomView,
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
  readonly userId?: number;
  readonly playerName?: string;
  readonly callbacks: VocabBattleViewCallbacks;
}

type ScreenState = 'home' | 'room_lobby' | 'room_waiting' | 'battle' | 'result';

interface PlayerPadState {
  readonly side: BattleSide;
  deck: VocabQuestionDeck;
  question: JurassicChoiceQuestion | null;
  lockedUntilMs: number;
  feedbackChoiceIdx: number | null;
  feedbackCorrectIdx: number | null;
  nextTimer: number | null;
  pendingAdvance: boolean;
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

function promptModeLabel(mode: VocabPromptMode): string {
  if (mode === 'en_to_zh') return '看英选中';
  if (mode === 'zh_to_en') return '看中选英';
  return '英汉混合';
}

export class VocabBattleView {
  public readonly root: HTMLElement;

  private readonly api: ApiClient;
  private readonly callbacks: VocabBattleViewCallbacks;
  private readonly audio: VocabBattleAudio;
  private readonly userId: number;
  private readonly playerName: string;
  private reducedFlash: boolean;

  private screen: ScreenState = 'home';
  private overview: VocabOverview | null = null;
  private selectedUnit = 1;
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

  // 联机开房间状态
  private roomList: readonly VocabRoomSummary[] = [];
  private roomListLoading = false;
  private roomListSeq = 0;
  private roomBusy = false;
  private joinCodeDraft = '';
  private activeRoom: VocabRoomView | null = null;
  private roomStreamStatus: RoomStreamStatus = 'closed';
  private roomUnsub: (() => void) | null = null;
  private prefetchedRoomDeck: VocabBattleDeck | null = null;
  private roomDeckSeq = 0;
  private roomStartSeq = 0;
  private activeMatchId = 0;
  private launchingMatchId = 0;
  private lastTickSeq = 0;
  private pendingRoomTick: VocabRoomTickSnap | null = null;
  private skillInFlight = false;
  private rematchInFlight = false;
  private lastActionErrToastMs = 0;
  private lastHostName = '红方房主';
  private lastGuestName = '蓝方挑战者';
  private lastEndReason = '';
  private roomListContainerEl?: HTMLElement;
  private roomRefreshBtnEl?: HTMLButtonElement;

  // 实时对战状态
  private engine: VocabBattleEngine | null = null;
  private renderer: VocabBattleRenderer | null = null;
  private currentDeck: VocabBattleDeck | null = null;
  private myPad: PlayerPadState | null = null;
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
  private lastSyncedOutcomes: readonly VocabBattleWordOutcome[] = [];
  private lastSyncedUnitOrder = 0;
  private syncInFlight = false;
  private syncRequestSeq = 0;

  private readonly topbarEl: HTMLElement;
  private readonly bodyEl: HTMLElement;

  public constructor(options: VocabBattleViewOptions) {
    this.api = options.api;
    this.callbacks = options.callbacks;
    this.userId = options.userId ?? 0;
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

  private getMyRoomSide(): BattleSide {
    if (this.myPad) return this.myPad.side;
    if (this.activeRoom) {
      return this.activeRoom.host.userId === this.userId ? 'left' : 'right';
    }
    return 'left';
  }

  public async leaveActiveRoom(): Promise<void> {
    const code = this.activeRoom?.code;
    this.disconnectRoom(false);
    if (code && this.api.isServerOnline()) {
      await this.api.leaveVocabRoom(code);
    }
  }

  private isRoomHost(): boolean {
    return Boolean(this.activeRoom && this.activeRoom.host.userId === this.userId);
  }

  private isBattleScreen(): boolean {
    return this.screen === 'battle';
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
      if (this.screen === 'battle' && this.engine?.mode === 'solo') {
        this.togglePause();
        return true;
      }
      if (this.screen === 'room_lobby') {
        this.screen = 'home';
        this.render();
        return true;
      }
      if (this.screen === 'home') {
        this.callbacks.onExitToLobby();
        return true;
      }
      return false;
    }

    if (this.screen !== 'battle' || this.paused || !this.engine || this.engine.finished || !this.myPad) {
      return false;
    }

    const key = event.key.toLowerCase();
    const choiceMap: Record<string, number> = { '1': 0, '2': 1, '3': 2, '4': 3 };
    if (key in choiceMap) {
      event.preventDefault();
      this.onSelectOption(this.myPad, choiceMap[key]!);
      return true;
    }
    const skillMap: Record<string, JurassicSkillId> = { q: 'meteor', w: 'shield', e: 'reinforce' };
    if (key in skillMap) {
      event.preventDefault();
      this.onCastSkill(this.myPad.side, skillMap[key]!);
      return true;
    }
    return false;
  }

  public dispose(): void {
    this.disposed = true;
    this.stopBattleLoop();
    this.clearPadTimer();
    this.disconnectRoom(true);
    this.audio.dispose();
    this.root.remove();
  }

  private togglePause(): void {
    if (this.screen !== 'battle' || !this.engine || this.engine.finished || this.engine.mode !== 'solo') return;
    this.paused = !this.paused;
    if (this.paused) {
      this.audio.cancelSpeech();
    } else {
      this.lastFrameMs = performance.now();
      if (this.myPad?.pendingAdvance) {
        this.myPad.pendingAdvance = false;
        this.advancePadQuestion(this.myPad);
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
  // 词库概览 & 单词本
  // ==========================================================================

  private async loadOverview(): Promise<void> {
    if (!this.api.isServerOnline()) return;
    try {
      const ov = await this.api.getVocabOverview(0);
      if (this.disposed) return;
      this.overview = ov;
      this.callbacks.onProgressUpdated?.(ov);
      if (
        !this.unitManuallySelected &&
        this.screen === 'home' &&
        !this.bookOpen &&
        ov.units.length > 0 &&
        this.selectedUnit === 1
      ) {
        const recommended =
          ov.units.find((u) => (u.dueReviewCount ?? 0) > 0) ??
          ov.units.find((u) => u.learned < u.total) ??
          ov.units[0]!;
        this.selectedUnit = recommended.order;
        this.bookUnit = recommended.order;
      }
      if (this.screen === 'room_lobby') {
        this.renderTopbar();
      } else if (this.screen !== 'battle') {
        this.render();
      } else {
        this.renderTopbar();
      }
    } catch {
      // ignore transient network errors
    }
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

  // ==========================================================================
  // 单人冒险流程
  // ==========================================================================

  private async startSoloMatch(): Promise<void> {
    if (this.loadingDeck) return;
    this.audio.unlock();
    this.loadingDeck = true;
    this.lastBattleMode = 'solo';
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
      this.beginSoloBattle(deck);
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

  private beginSoloBattle(deck: VocabBattleDeck): void {
    this.stopBattleLoop();
    this.clearPadTimer();
    this.bookOpen = false;
    this.bookRequestSeq += 1;
    this.paused = false;
    this.lastEndReason = '';
    this.lastSyncResult = null;
    this.lastSyncError = '';
    this.lastSyncedOutcomes = [];
    this.lastSyncedUnitOrder = deck.unitOrder;
    this.syncInFlight = false;
    this.syncRequestSeq += 1;

    const myDeck = new VocabQuestionDeck(deck.words, deck.distractors, this.promptMode, false);
    this.myPad = {
      side: 'left',
      deck: myDeck,
      question: myDeck.nextQuestion(),
      lockedUntilMs: 0,
      feedbackChoiceIdx: null,
      feedbackCorrectIdx: null,
      nextTimer: null,
      pendingAdvance: false,
      optBtns: [],
      skillBtns: {},
    };

    this.engine = new VocabBattleEngine('solo', this.aiDifficulty, deck.unitOrder, {
      onSummon: (_side, species) => this.audio.playSummon(species.tier),
      onSkill: (_side, skill) => this.audio.playSkill(skill),
      onHit: () => this.audio.playHit(),
      onDoubleGrowth: () => this.audio.playSkill('reinforce'),
      onMatchEnd: (winner) => this.handleBattleFinished(winner, ''),
    });

    this.screen = 'battle';
    this.render();

    if (this.myPad.question?.direction === 'en_to_zh') {
      this.audio.speakWord(this.myPad.question.word.word);
    }

    this.lastFrameMs = performance.now();
    this.rafId = window.requestAnimationFrame(this.tickBattle);
  }

  // ==========================================================================
  // 联机开房间流程
  // ==========================================================================

  private openRoomLobby(): void {
    this.audio.unlock();
    this.disconnectRoom(true);
    this.screen = 'room_lobby';
    this.render();
    void this.refreshRoomList();
  }

  private async refreshRoomList(): Promise<void> {
    if (!this.api.isServerOnline()) return;
    const seq = ++this.roomListSeq;
    this.roomListLoading = true;
    this.updateRoomListDom();
    try {
      const list = await this.api.listVocabRooms();
      if (this.disposed || seq !== this.roomListSeq) return;
      this.roomList = list;
    } catch {
      if (this.disposed || seq !== this.roomListSeq) return;
    } finally {
      if (!this.disposed && seq === this.roomListSeq) {
        this.roomListLoading = false;
        this.updateRoomListDom();
      }
    }
  }

  private updateRoomListDom(): void {
    if (this.screen !== 'room_lobby') return;
    if (this.roomRefreshBtnEl) {
      this.roomRefreshBtnEl.disabled = this.roomListLoading;
      this.roomRefreshBtnEl.textContent = this.roomListLoading ? '刷新中...' : '🔄 刷新列表';
    }
    const listWrap = this.roomListContainerEl;
    if (!listWrap) return;
    clearNode(listWrap);
    if (this.roomListLoading && this.roomList.length === 0) {
      listWrap.appendChild(el('div', 'jw-tip-note', '正在搜索附近开放的恐龙房间...'));
    } else if (this.roomList.length === 0) {
      listWrap.appendChild(el('div', 'jw-tip-note', '当前暂无等待中的公开房间，点击左侧「立即创建房间」邀请好友吧！'));
    } else {
      for (const rm of this.roomList) {
        const row = el('div', 'jw-room-row');
        const info = el('div', 'jw-room-row-info');
        info.append(
          el('div', 'jw-room-row-title', `房号 ${rm.code} · ${rm.hostName} 的龙巢`),
          el('div', 'jw-room-row-meta', `${rm.unitLabel} · ${promptModeLabel(rm.promptMode)} · ${rm.playerCount}/2 人`),
        );
        const btn = el('button', 'jw-top-btn is-active', rm.playerCount >= 2 ? '已满' : '加入对战') as HTMLButtonElement;
        btn.type = 'button';
        btn.disabled = rm.playerCount >= 2 || this.roomBusy;
        btn.addEventListener('click', () => void this.handleJoinRoom(rm.code));
        row.append(info, btn);
        listWrap.appendChild(row);
      }
    }
  }

  private async handleCreateRoom(): Promise<void> {
    if (this.roomBusy) return;
    this.audio.unlock();
    this.roomBusy = true;
    this.render();
    try {
      const room = await this.api.createVocabRoom(this.selectedUnit, this.promptMode);
      if (this.disposed) return;
      this.enterRoom(room);
    } catch (err) {
      if (this.disposed) return;
      this.callbacks.onToast?.(err instanceof Error ? err.message : '创建房间失败', 'error');
    } finally {
      this.roomBusy = false;
      if (!this.disposed && this.screen === 'room_lobby') this.render();
    }
  }

  private async handleJoinRoom(code: string): Promise<void> {
    const clean = code.trim();
    if (!/^\d{4}$/.test(clean)) {
      this.callbacks.onToast?.('请输入 4 位数字房间号', 'warn');
      return;
    }
    if (this.roomBusy) return;
    this.audio.unlock();
    this.roomBusy = true;
    this.render();
    try {
      const room = await this.api.joinVocabRoom(clean);
      if (this.disposed) return;
      this.enterRoom(room);
    } catch (err) {
      if (this.disposed) return;
      this.callbacks.onToast?.(err instanceof Error ? err.message : '加入房间失败', 'error');
    } finally {
      this.roomBusy = false;
      if (!this.disposed && this.screen === 'room_lobby') this.render();
    }
  }

  private clearBattleArtifacts(): void {
    this.clearPadTimer();
    this.engine = null;
    this.myPad = null;
    this.currentDeck = null;
    this.lastSyncResult = null;
    this.lastSyncError = '';
    this.lastSyncedOutcomes = [];
    this.lastSyncedUnitOrder = 0;
    this.syncInFlight = false;
    this.syncRequestSeq += 1;
  }

  private recordRoomNames(rm: VocabRoomView): void {
    if (rm.host.displayName) this.lastHostName = rm.host.displayName;
    if (rm.guest?.displayName) this.lastGuestName = rm.guest.displayName;
  }

  private enterRoom(room: VocabRoomView): void {
    this.disconnectRoom(false);
    this.clearBattleArtifacts();
    this.activeRoom = room;
    this.recordRoomNames(room);
    this.lastBattleMode = 'room';
    this.screen = 'room_waiting';
    this.roomStreamStatus = 'connecting';
    this.prefetchedRoomDeck = null;
    this.render();

    // 预拉取当前房间关卡词包，开战瞬间零延迟进入战场
    void this.prefetchDeckForRoom(room.unitOrder);

    this.roomUnsub = this.api.subscribeVocabRoomEvents(room.code, {
      onStatusChange: (st) => {
        if (this.disposed) return;
        this.roomStreamStatus = st;
        if (st === 'closed' && this.activeRoom) {
          const wasPlaying = this.screen === 'battle';
          const deck = this.currentDeck;
          const outcomes = this.myPad?.deck.getOutcomes() ?? [];
          this.disconnectRoom(false);
          if (wasPlaying) {
            this.stopBattleLoop();
            this.clearPadTimer();
            this.audio.cancelSpeech();
            if (deck && outcomes.length > 0) {
              this.callbacks.onRecordLocalPractice?.(`vocab_u${deck.unitOrder}`, deck.unitLabel, outcomes);
              void this.syncBattleResultToServer(deck.unitOrder, outcomes);
            }
          }
          this.callbacks.onToast?.('房间连接已断开，请重新加入', 'warn');
          this.screen = 'room_lobby';
          this.render();
          void this.refreshRoomList();
          return;
        }
        if (this.screen === 'room_waiting') this.render();
      },
      onState: (rm, battleSnap) => {
        if (this.disposed) return;
        const prevUnit = this.activeRoom?.unitOrder;
        this.activeRoom = rm;
        this.recordRoomNames(rm);
        if (prevUnit !== rm.unitOrder) {
          void this.prefetchDeckForRoom(rm.unitOrder);
        }
        const isParticipant =
          rm.host.userId === this.userId || (rm.guest !== undefined && rm.guest.userId === this.userId);
        if (!isParticipant) {
          this.disconnectRoom(false);
          this.stopBattleLoop();
          this.clearPadTimer();
          this.screen = 'room_lobby';
          this.render();
          void this.refreshRoomList();
          return;
        }
        if (rm.status === 'playing' && battleSnap) {
          if (this.screen === 'battle' && this.engine && this.activeMatchId === rm.matchId) {
            this.applyMonotonicTick(battleSnap, true);
          } else if (this.launchingMatchId !== rm.matchId && this.activeMatchId !== rm.matchId) {
            void this.launchRoomBattle(rm, battleSnap);
          }
        } else if (rm.status === 'finished') {
          this.roomStartSeq += 1;
          const wasLaunching = this.launchingMatchId > 0;
          this.launchingMatchId = 0;
          if (this.screen === 'battle' || this.screen === 'room_waiting' || wasLaunching) {
            if (battleSnap && this.engine && battleSnap.matchId === this.activeMatchId) {
              this.applyMonotonicTick(battleSnap, false);
            }
            const winner = rm.winner ?? 'draw';
            this.engine?.forceFinish(winner);
            this.handleBattleFinished(winner, rm.endReason ?? '');
          }
        } else if (rm.status === 'waiting') {
          this.roomStartSeq += 1;
          this.launchingMatchId = 0;
          if (this.screen === 'battle') {
            this.stopBattleLoop();
            this.clearPadTimer();
            this.audio.cancelSpeech();
            this.clearBattleArtifacts();
            this.screen = 'room_waiting';
            this.render();
          } else if (this.screen === 'result') {
            this.clearBattleArtifacts();
            this.screen = 'room_waiting';
            this.render();
          } else if (this.screen === 'room_waiting') {
            this.render();
          }
        }
      },
      onUpdate: (rm) => {
        if (this.disposed) return;
        const prevUnit = this.activeRoom?.unitOrder;
        this.activeRoom = rm;
        this.recordRoomNames(rm);
        if (prevUnit !== rm.unitOrder) {
          void this.prefetchDeckForRoom(rm.unitOrder);
        }
        if (rm.status === 'waiting') {
          this.roomStartSeq += 1;
          this.launchingMatchId = 0;
          if (this.screen === 'result') {
            this.clearBattleArtifacts();
            this.screen = 'room_waiting';
            this.callbacks.onToast?.('已返回房间，准备开启新一局对决！');
            this.render();
          } else if (this.screen === 'room_waiting') {
            this.render();
          }
        }
      },
      onStart: (rm, battleSnap) => {
        if (this.disposed) return;
        this.activeRoom = rm;
        this.recordRoomNames(rm);
        if (
          (this.screen === 'battle' && this.activeMatchId === rm.matchId) ||
          this.launchingMatchId === rm.matchId
        ) {
          return;
        }
        void this.launchRoomBattle(rm, battleSnap);
      },
      onAction: (evt) => {
        if (this.disposed || this.screen !== 'battle' || !this.engine) return;
        if (evt.matchId !== this.activeMatchId) return;
        this.engine.applyServerAction(evt);
      },
      onTick: (snap) => {
        if (this.disposed) return;
        if (this.screen !== 'battle' || !this.engine) {
          if (this.activeRoom?.status === 'playing' && snap.matchId === this.activeRoom.matchId) {
            if (!this.pendingRoomTick || snap.seq >= this.pendingRoomTick.seq) {
              this.pendingRoomTick = snap;
            }
          }
          return;
        }
        this.applyMonotonicTick(snap, false);
      },
      onFinish: (rm, winner, reason, battleSnap) => {
        if (this.disposed) return;
        this.activeRoom = rm;
        this.recordRoomNames(rm);
        this.roomStartSeq += 1;
        const wasLaunchingThisMatch = this.launchingMatchId === rm.matchId;
        this.launchingMatchId = 0;
        if (battleSnap && this.engine && battleSnap.matchId === this.activeMatchId) {
          this.applyMonotonicTick(battleSnap, false);
        }
        this.engine?.forceFinish(winner);
        if (this.screen === 'battle' || this.screen === 'room_waiting' || wasLaunchingThisMatch) {
          this.handleBattleFinished(winner, reason || '');
        }
      },
      onClosed: (reason) => {
        if (this.disposed) return;
        const wasPlaying = this.screen === 'battle';
        const deck = this.currentDeck;
        const outcomes = this.myPad?.deck.getOutcomes() ?? [];
        this.disconnectRoom(false);
        if (wasPlaying) {
          this.stopBattleLoop();
          this.clearPadTimer();
          this.audio.cancelSpeech();
          if (deck && outcomes.length > 0) {
            this.callbacks.onRecordLocalPractice?.(`vocab_u${deck.unitOrder}`, deck.unitLabel, outcomes);
            void this.syncBattleResultToServer(deck.unitOrder, outcomes);
          }
        }
        this.callbacks.onToast?.(
          reason === 'host_left' ? '房主已离开，房间已关闭' : '房间已关闭',
          'warn',
        );
        this.screen = 'room_lobby';
        this.render();
        void this.refreshRoomList();
      },
    });
  }

  private applyMonotonicTick(snap: VocabRoomTickSnap, isInitial: boolean): void {
    if (!this.engine || snap.matchId !== this.activeMatchId) return;
    if (!isInitial && snap.seq < this.lastTickSeq) return;
    this.lastTickSeq = Math.max(this.lastTickSeq, snap.seq);
    this.engine.applyServerTick(snap, isInitial);
    this.syncBattleHud();
    if (this.myPad) this.syncPadStats(this.myPad);
  }

  private async prefetchDeckForRoom(unitOrder: number): Promise<void> {
    const seq = ++this.roomDeckSeq;
    try {
      const deck = await this.api.getVocabBattleDeck(unitOrder, 90);
      if (this.disposed || seq !== this.roomDeckSeq) return;
      this.prefetchedRoomDeck = deck;
    } catch {
      // 开战时再按需补拉
    }
  }

  private async launchRoomBattle(room: VocabRoomView, initialSnap?: VocabRoomTickSnap): Promise<void> {
    const seq = ++this.roomStartSeq;
    this.launchingMatchId = room.matchId;
    this.pendingRoomTick = initialSnap ?? null;
    let deck =
      this.prefetchedRoomDeck && this.prefetchedRoomDeck.unitOrder === room.unitOrder
        ? this.prefetchedRoomDeck
        : null;
    if (!deck) {
      try {
        deck = await this.api.getVocabBattleDeck(room.unitOrder, 90);
      } catch (err) {
        if (this.disposed || seq !== this.roomStartSeq) return;
        this.launchingMatchId = 0;
        this.callbacks.onToast?.(
          err instanceof Error ? err.message : '加载联机词包失败，请重试',
          'error',
        );
        return;
      }
    }
    if (
      this.disposed ||
      seq !== this.roomStartSeq ||
      !this.activeRoom ||
      this.activeRoom.code !== room.code ||
      this.activeRoom.status !== 'playing' ||
      this.activeRoom.matchId !== room.matchId
    ) {
      return;
    }

    this.currentDeck = deck;
    this.stopBattleLoop();
    this.clearPadTimer();
    this.bookOpen = false;
    this.bookRequestSeq += 1;
    this.paused = false;
    this.lastBattleMode = 'room';
    this.activeMatchId = room.matchId;
    this.launchingMatchId = 0;
    this.lastTickSeq = 0;
    this.skillInFlight = false;
    this.rematchInFlight = false;
    this.lastHostName = room.host.displayName || '红方房主';
    this.lastGuestName = room.guest?.displayName || '蓝方挑战者';
    this.lastEndReason = '';
    this.lastSyncResult = null;
    this.lastSyncError = '';
    this.lastSyncedOutcomes = [];
    this.lastSyncedUnitOrder = deck.unitOrder;
    this.syncInFlight = false;
    this.syncRequestSeq += 1;

    const mySide: BattleSide = room.host.userId === this.userId ? 'left' : 'right';
    const myDeck = new VocabQuestionDeck(deck.words, deck.distractors, room.promptMode, mySide === 'right');
    this.myPad = {
      side: mySide,
      deck: myDeck,
      question: myDeck.nextQuestion(),
      lockedUntilMs: 0,
      feedbackChoiceIdx: null,
      feedbackCorrectIdx: null,
      nextTimer: null,
      pendingAdvance: false,
      optBtns: [],
      skillBtns: {},
    };

    this.engine = new VocabBattleEngine('room', 'normal', room.unitOrder, {
      onSummon: (_side, species) => this.audio.playSummon(species.tier),
      onSkill: (_side, skill) => this.audio.playSkill(skill),
      onDoubleGrowth: () => this.audio.playSkill('reinforce'),
    });

    const snap = this.pendingRoomTick ?? initialSnap;
    this.pendingRoomTick = null;
    if (snap && snap.matchId === this.activeMatchId) {
      this.lastTickSeq = snap.seq;
      this.engine.applyServerTick(snap, true);
    }

    this.screen = 'battle';
    this.render();

    if (this.myPad.question?.direction === 'en_to_zh') {
      this.audio.speakWord(this.myPad.question.word.word);
    }

    this.lastFrameMs = performance.now();
    this.rafId = window.requestAnimationFrame(this.tickBattle);
  }

  private disconnectRoom(notifyServer: boolean): void {
    const code = this.activeRoom?.code;
    this.activeRoom = null;
    this.roomStreamStatus = 'closed';
    this.roomStartSeq += 1;
    this.roomDeckSeq += 1;
    this.activeMatchId = 0;
    this.launchingMatchId = 0;
    this.lastTickSeq = 0;
    this.pendingRoomTick = null;
    this.prefetchedRoomDeck = null;
    this.skillInFlight = false;
    this.rematchInFlight = false;
    this.clearBattleArtifacts();
    if (this.roomUnsub) {
      const unsub = this.roomUnsub;
      this.roomUnsub = null;
      unsub();
    }
    if (notifyServer && code && this.api.isServerOnline()) {
      void this.api.leaveVocabRoom(code).catch(() => {});
    }
  }

  // ==========================================================================
  // 实时渲染循环 & 结算同步
  // ==========================================================================

  private readonly tickBattle = (nowMs: number): void => {
    if (this.disposed || this.screen !== 'battle' || !this.engine) return;
    const dt = Math.min(0.05, Math.max(0, (nowMs - this.lastFrameMs) / 1000));
    this.lastFrameMs = nowMs;

    if (!this.engine.finished) {
      if (this.engine.mode === 'solo') {
        if (!this.paused) this.engine.step(dt);
      } else {
        this.engine.stepVisualOnly(dt);
      }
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

  private clearPadTimer(): void {
    if (this.myPad?.nextTimer !== null && this.myPad?.nextTimer !== undefined) {
      window.clearTimeout(this.myPad.nextTimer);
      this.myPad.nextTimer = null;
    }
  }

  private handleBattleFinished(winner: BattleSide | 'draw', reason: string): void {
    this.stopBattleLoop();
    this.clearPadTimer();
    this.audio.cancelSpeech();
    this.lastWinner = winner;
    this.lastEndReason = reason;

    const isRoom = this.engine ? this.engine.mode === 'room' : this.lastBattleMode === 'room';
    const mySide: BattleSide = isRoom ? this.getMyRoomSide() : 'left';
    if (winner === mySide) {
      this.audio.playVictory();
    } else {
      this.audio.playDefeat();
    }

    this.screen = 'result';
    this.render();

    // 单人冒险 & 联机开房间均只同步当前登录账号本人的作答记录到艾宾浩斯曲线
    const deck = this.currentDeck;
    const outcomes = this.myPad?.deck.getOutcomes() ?? [];
    if (deck && outcomes.length > 0) {
      this.lastSyncedOutcomes = outcomes;
      this.lastSyncedUnitOrder = deck.unitOrder;
      this.callbacks.onRecordLocalPractice?.(`vocab_u${deck.unitOrder}`, deck.unitLabel, outcomes);
      void this.syncBattleResultToServer(deck.unitOrder, outcomes);
    }
  }

  private async syncBattleResultToServer(
    unitOrder: number,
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
        mode: 'solo',
        syncSrs: true,
        outcomes: compacted,
      });
      if (this.disposed) return;
      const ov: VocabOverview = {
        totalWords: resp.totalWords,
        learnedWords: resp.learnedWords,
        masteredWords: resp.masteredWords,
        dueReviewCount: resp.dueReviewCount,
        units: resp.units,
      };
      this.overview = ov;
      this.callbacks.onProgressUpdated?.(ov);
      if (reqSeq !== this.syncRequestSeq) {
        if (this.screen === 'home') this.render();
        else this.renderTopbar();
        return;
      }
      this.lastSyncResult = resp;
      this.lastSyncError = '';
    } catch {
      if (this.disposed || reqSeq !== this.syncRequestSeq) return;
      this.lastSyncError = '网络波动，本次词库进度同步失败，可点击下方按钮重试';
      this.callbacks.onToast?.('网络波动，本次词库进度同步稍后重试', 'warn');
    } finally {
      if (!this.disposed && reqSeq === this.syncRequestSeq) {
        this.syncInFlight = false;
        if (this.screen === 'result' || this.screen === 'home') {
          this.render();
        } else {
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

    if (this.engine.mode === 'solo') {
      this.engine.handleAnswer(pad.side, isCorrect);
    } else if (this.activeRoom) {
      const code = this.activeRoom.code;
      const matchId = this.activeMatchId;
      void this.api
        .sendVocabRoomAction(code, { matchId, kind: 'answer', correct: isCorrect })
        .then((snap) => {
          if (this.disposed || this.screen !== 'battle' || !this.engine || this.engine.finished) return;
          this.applyMonotonicTick(snap, false);
        })
        .catch((err) => {
          if (this.disposed || this.screen !== 'battle') return;
          const status = (err as { status?: number })?.status;
          if (status === 409) return;
          const nowMs = Date.now();
          if (nowMs - this.lastActionErrToastMs > 3000) {
            this.lastActionErrToastMs = nowMs;
            this.callbacks.onToast?.('网络波动，操作同步失败，请稍候重试', 'warn');
          }
        });
    }

    pad.feedbackChoiceIdx = chosenIndex;
    pad.feedbackCorrectIdx = q.correctIndex;

    if (isCorrect) {
      const streak = this.engine.getSide(pad.side).streak + (this.engine.mode === 'room' ? 1 : 0);
      this.audio.playCorrect(streak);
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

    if (pad.question?.direction === 'en_to_zh') {
      this.audio.speakWord(pad.question.word.word);
    }
  }

  private onCastSkill(side: BattleSide, skill: JurassicSkillId): void {
    if (!this.engine || this.engine.finished || this.paused) return;
    this.audio.unlock();
    if (this.engine.mode === 'solo') {
      const ok = this.engine.castSkill(side, skill);
      if (ok && this.myPad) this.syncPadStats(this.myPad);
    } else if (this.activeRoom) {
      if (this.skillInFlight) return;
      const st = this.engine.getSide(side);
      if (st.energy < st.maxEnergy) return;
      const code = this.activeRoom.code;
      const matchId = this.activeMatchId;
      this.skillInFlight = true;
      void this.api
        .sendVocabRoomAction(code, { matchId, kind: 'skill', skill })
        .then((snap) => {
          if (this.disposed || this.screen !== 'battle' || !this.engine || this.engine.finished) return;
          this.applyMonotonicTick(snap, false);
        })
        .catch((err) => {
          if (this.disposed || this.screen !== 'battle') return;
          const status = (err as { status?: number })?.status;
          if (status !== 409) {
            this.callbacks.onToast?.('技能释放同步失败，请重试', 'warn');
          }
        })
        .finally(() => {
          this.skillInFlight = false;
        });
    }
  }

  // ==========================================================================
  // DOM 渲染
  // ==========================================================================

  private render(): void {
    this.renderTopbar();
    clearNode(this.bodyEl);

    switch (this.screen) {
      case 'home':
        this.renderHome();
        break;
      case 'room_lobby':
        this.renderRoomLobby();
        break;
      case 'room_waiting':
        this.renderRoomWaiting();
        break;
      case 'battle':
        this.renderBattle();
        break;
      case 'result':
        this.renderResult();
        break;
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
    if (this.activeRoom && (this.screen === 'room_waiting' || this.screen === 'battle')) {
      leftGroup.appendChild(
        el('span', 'jw-progress-chip', `房号 ${this.activeRoom.code} · ${this.activeRoom.unitLabel}`),
      );
    } else if (ov) {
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
      if (this.engine?.mode === 'solo') {
        const pauseBtn = el('button', `jw-top-btn ${this.paused ? 'is-active' : ''}`, this.paused ? '▶ 继续' : '⏸ 暂停') as HTMLButtonElement;
        pauseBtn.type = 'button';
        pauseBtn.addEventListener('click', () => this.togglePause());
        actions.appendChild(pauseBtn);
      }

      const quitBtn = el(
        'button',
        'jw-top-btn is-danger',
        this.engine?.mode === 'room' ? '退出房间' : '结束本局',
      ) as HTMLButtonElement;
      quitBtn.type = 'button';
      quitBtn.addEventListener('click', () => {
        const wasRoom = this.engine?.mode === 'room';
        const deck = this.currentDeck;
        const outcomes = this.myPad?.deck.getOutcomes() ?? [];
        this.stopBattleLoop();
        this.clearPadTimer();
        this.audio.cancelSpeech();
        this.paused = false;
        if (wasRoom) {
          this.disconnectRoom(true);
          this.screen = 'room_lobby';
          this.render();
          void this.refreshRoomList();
        } else {
          this.screen = 'home';
          this.render();
        }
        if (deck && outcomes.length > 0) {
          this.callbacks.onRecordLocalPractice?.(`vocab_u${deck.unitOrder}`, deck.unitLabel, outcomes);
          void this.syncBattleResultToServer(deck.unitOrder, outcomes);
        }
      });
      actions.appendChild(quitBtn);
    } else {
      if (this.screen === 'room_lobby') {
        const backHome = el('button', 'jw-top-btn', '← 返回选关') as HTMLButtonElement;
        backHome.type = 'button';
        backHome.addEventListener('click', () => {
          this.screen = 'home';
          this.render();
        });
        actions.appendChild(backHome);
      } else if (this.screen === 'room_waiting') {
        const leaveBtn = el('button', 'jw-top-btn is-danger', '离开房间') as HTMLButtonElement;
        leaveBtn.type = 'button';
        leaveBtn.addEventListener('click', () => {
          this.disconnectRoom(true);
          this.screen = 'room_lobby';
          this.render();
          void this.refreshRoomList();
        });
        actions.appendChild(leaveBtn);
      }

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

      if (this.callbacks.onSwitchSubject && this.screen === 'home') {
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
      if (this.screen === 'battle' && this.currentDeck) {
        const outcomes = this.myPad?.deck.getOutcomes() ?? [];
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
      this.disconnectRoom(true);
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

    const roomBtn = el('button', 'jw-mode-btn is-duo') as HTMLButtonElement;
    roomBtn.type = 'button';
    roomBtn.disabled = this.loadingDeck;
    roomBtn.append(
      el('span', 'jw-mode-btn-title', '🏰 好友开房间'),
      el('span', 'jw-mode-btn-desc', '创建或输入 4 位房号 · 联机实时 PK'),
    );
    roomBtn.addEventListener('click', () => this.openRoomLobby());

    const soloBtn = el('button', 'jw-mode-btn is-solo') as HTMLButtonElement;
    soloBtn.type = 'button';
    soloBtn.disabled = this.loadingDeck;
    soloBtn.append(
      el('span', 'jw-mode-btn-title', this.loadingDeck ? '正在加载词包...' : '🦖 单人冒险'),
      el('span', 'jw-mode-btn-desc', '挑战恐龙 AI · 自动同步艾宾浩斯复习'),
    );
    soloBtn.addEventListener('click', () => void this.startSoloMatch());

    modeRow.append(roomBtn, soloBtn);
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
        '💡 电脑快捷键：数字键 1~4 选答案，Q/W/E 放技能；手机/平板直接触屏点击。好友开房间不扣燃料，双方各自记录艾宾浩斯复习进度！',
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
      dc.append(thumb, el('strong', '', sp.name), el('span', '', req), el('small', '', sp.role));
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
      sc.append(el('div', `jw-skill-badge-icon ${cls}`, icon), el('strong', '', name), el('small', '', desc));
      skillStrip.appendChild(sc);
    }
    skillCard.appendChild(skillStrip);

    guideRow.append(dinoCard, skillCard);
    home.appendChild(guideRow);

    this.bodyEl.appendChild(home);
  }

  private renderRoomLobby(): void {
    const shell = el('div', 'jw-room-shell');
    const grid = el('div', 'jw-room-lobby-grid');

    // 左卡：创建房间
    const createCard = el('div', 'jw-card');
    createCard.appendChild(el('div', 'jw-card-title', '🏰 创建单词对战房间（免燃料 · 纯学 PK）'));

    const unitLabel =
      this.selectedUnit === 0
        ? '全部 1000 词'
        : this.overview?.units.find((u) => u.order === this.selectedUnit)?.label ?? `第 ${this.selectedUnit} 关`;
    createCard.appendChild(
      el('div', 'jw-tip-note', `当前配置：${unitLabel} · ${promptModeLabel(this.promptMode)}（建房后房主也可随时切换）`),
    );

    // 快捷切题型
    const modeRow = el('div', 'jw-pill-row');
    for (const po of [
      { id: 'en_to_zh' as const, label: '看英选中' },
      { id: 'zh_to_en' as const, label: '看中选英' },
      { id: 'mixed' as const, label: '英汉混合' },
    ]) {
      const b = el('button', `jw-pill-btn ${this.promptMode === po.id ? 'is-active' : ''}`, po.label) as HTMLButtonElement;
      b.type = 'button';
      b.addEventListener('click', () => {
        this.promptMode = po.id;
        this.render();
      });
      modeRow.appendChild(b);
    }
    createCard.appendChild(modeRow);

    const createBtn = el('button', 'jw-mode-btn is-duo') as HTMLButtonElement;
    createBtn.type = 'button';
    createBtn.disabled = this.roomBusy;
    createBtn.style.width = '100%';
    createBtn.style.marginTop = '6px';
    createBtn.append(
      el('span', 'jw-mode-btn-title', this.roomBusy ? '正在创建房间...' : '🔥 立即创建房间'),
      el('span', 'jw-mode-btn-desc', '生成 4 位房间号，发给好友即可实时开战'),
    );
    createBtn.addEventListener('click', () => void this.handleCreateRoom());
    createCard.appendChild(createBtn);

    // 右卡：输入房号加入 + 开放房间列表
    const joinCard = el('div', 'jw-card');
    const joinHead = el('div', 'jw-card-title');
    joinHead.appendChild(el('span', '', '🔎 输入 4 位房号或选择开放房间'));
    const refreshBtn = el('button', 'jw-top-btn', this.roomListLoading ? '刷新中...' : '🔄 刷新列表') as HTMLButtonElement;
    refreshBtn.type = 'button';
    refreshBtn.disabled = this.roomListLoading;
    refreshBtn.addEventListener('click', () => void this.refreshRoomList());
    this.roomRefreshBtnEl = refreshBtn;
    joinHead.appendChild(refreshBtn);
    joinCard.appendChild(joinHead);

    const joinRow = el('div', 'jw-room-join-row');
    const codeInput = el('input', 'jw-room-code-input') as HTMLInputElement;
    codeInput.type = 'text';
    codeInput.inputMode = 'numeric';
    codeInput.maxLength = 4;
    codeInput.placeholder = '输入 4 位房号';
    codeInput.value = this.joinCodeDraft;
    codeInput.addEventListener('input', () => {
      codeInput.value = codeInput.value.replace(/\D/g, '').slice(0, 4);
      this.joinCodeDraft = codeInput.value;
    });
    codeInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        void this.handleJoinRoom(codeInput.value);
      }
    });

    const joinBtn = el('button', 'jw-mode-btn is-solo') as HTMLButtonElement;
    joinBtn.type = 'button';
    joinBtn.disabled = this.roomBusy;
    joinBtn.style.minWidth = '110px';
    joinBtn.style.padding = '9px 16px';
    joinBtn.appendChild(el('span', 'jw-mode-btn-title', '加入'));
    joinBtn.addEventListener('click', () => void this.handleJoinRoom(codeInput.value));
    joinRow.append(codeInput, joinBtn);
    joinCard.appendChild(joinRow);

    const listWrap = el('div', 'jw-room-list');
    this.roomListContainerEl = listWrap;
    joinCard.appendChild(listWrap);
    this.updateRoomListDom();

    grid.append(createCard, joinCard);
    shell.appendChild(grid);
    this.bodyEl.appendChild(shell);
  }

  private renderRoomWaiting(): void {
    const rm = this.activeRoom;
    if (!rm) {
      this.screen = 'room_lobby';
      this.renderRoomLobby();
      return;
    }

    const isHost = this.isRoomHost();
    const shell = el('div', 'jw-room-shell');

    // 1. 顶部房间号横幅
    const banner = el('div', 'jw-room-code-banner');
    const codeBlock = el('div');
    codeBlock.append(
      el('div', 'jw-card-title', '🏰 好友联机房间号（告诉好友输入即可加入）'),
      el('div', 'jw-room-code-big', rm.code),
    );
    const rightMeta = el('div', 'jw-topbar-actions');
    const statusText =
      this.roomStreamStatus === 'connected'
        ? '🟢 联机实时同步中'
        : this.roomStreamStatus === 'reconnecting'
        ? '🟡 正在重连...'
        : '⚪ 连接中...';
    rightMeta.appendChild(el('span', 'jw-room-ready-pill', statusText));

    const copyBtn = el('button', 'jw-top-btn is-active', '📋 复制房号') as HTMLButtonElement;
    copyBtn.type = 'button';
    copyBtn.addEventListener('click', () => {
      if (navigator.clipboard?.writeText) {
        void navigator.clipboard.writeText(rm.code).then(
          () => this.callbacks.onToast?.(`已复制房间号 ${rm.code}`),
          () => this.callbacks.onToast?.(`房间号：${rm.code}`),
        );
      } else {
        this.callbacks.onToast?.(`房间号：${rm.code}`);
      }
    });
    rightMeta.appendChild(copyBtn);
    banner.append(codeBlock, rightMeta);
    shell.appendChild(banner);

    // 2. 红蓝双阵营对峙卡片
    const vsGrid = el('div', 'jw-room-vs-grid');

    const hostCamp = el('div', 'jw-room-camp');
    const hostAvatar = el('img', 'jw-room-camp-avatar') as HTMLImageElement;
    hostAvatar.src = jurassicAssetUrl('trex-red.webp');
    hostAvatar.alt = '红方房主';
    hostCamp.append(
      hostAvatar,
      el('strong', '', `🔥 红方房主 · ${rm.host.displayName}${isHost ? '（你）' : ''}`),
      el('span', 'jw-room-ready-pill', '房主就绪'),
    );

    const vsBadge = el('div', 'jw-room-vs-badge', 'VS');

    const guestCamp = el('div', `jw-room-camp is-blue ${rm.guest ? '' : 'is-empty'}`);
    const guestAvatar = el('img', 'jw-room-camp-avatar is-flipped') as HTMLImageElement;
    guestAvatar.src = jurassicAssetUrl('tricera-blue.webp');
    guestAvatar.alt = '蓝方挑战者';
    guestCamp.appendChild(guestAvatar);
    if (rm.guest) {
      guestCamp.append(
        el('strong', '', `❄️ 蓝方挑战者 · ${rm.guest.displayName}${!isHost ? '（你）' : ''}`),
        el(
          'span',
          `jw-room-ready-pill ${rm.guest.ready ? '' : 'is-waiting'}`,
          rm.guest.ready ? '✅ 已准备' : '等待准备...',
        ),
      );
    } else {
      guestCamp.append(
        el('strong', '', '❄️ 等待好友加入蓝方龙巢...'),
        el('span', 'jw-room-ready-pill is-waiting', `在好友设备上输入房号 ${rm.code}`),
      );
    }

    vsGrid.append(hostCamp, vsBadge, guestCamp);
    shell.appendChild(vsGrid);

    // 3. 关卡配置（房主可调，挑战者只读同步）+ 开始/准备按钮
    const ctrlCard = el('div', 'jw-card');
    ctrlCard.appendChild(
      el(
        'div',
        'jw-card-title',
        isHost
          ? `🗺️ 本局考题设置（当前：${rm.unitLabel} · ${promptModeLabel(rm.promptMode)}）`
          : `🗺️ 本局考题：${rm.unitLabel} · ${promptModeLabel(rm.promptMode)}（由房主设置）`,
      ),
    );

    if (isHost) {
      const unitRow = el('div', 'jw-pill-row');
      const allPill = el('button', `jw-pill-btn ${rm.unitOrder === 0 ? 'is-active' : ''}`, '全部 1000 词') as HTMLButtonElement;
      allPill.type = 'button';
      allPill.addEventListener('click', () => {
        void this.api.updateVocabRoomConfig(rm.code, 0, rm.promptMode).catch(() => {});
      });
      unitRow.appendChild(allPill);
      for (let u = 1; u <= 10; u++) {
        const b = el('button', `jw-pill-btn ${rm.unitOrder === u ? 'is-active' : ''}`, `第${u}关`) as HTMLButtonElement;
        b.type = 'button';
        b.addEventListener('click', () => {
          void this.api.updateVocabRoomConfig(rm.code, u, rm.promptMode).catch(() => {});
        });
        unitRow.appendChild(b);
      }
      ctrlCard.appendChild(unitRow);

      const modeRow = el('div', 'jw-pill-row');
      for (const po of [
        { id: 'en_to_zh' as const, label: '看英选中' },
        { id: 'zh_to_en' as const, label: '看中选英' },
        { id: 'mixed' as const, label: '英汉混合' },
      ]) {
        const b = el('button', `jw-pill-btn ${rm.promptMode === po.id ? 'is-active' : ''}`, po.label) as HTMLButtonElement;
        b.type = 'button';
        b.addEventListener('click', () => {
          void this.api.updateVocabRoomConfig(rm.code, rm.unitOrder, po.id).catch(() => {});
        });
        modeRow.appendChild(b);
      }
      ctrlCard.appendChild(modeRow);
    }

    const actionRow = el('div', 'jw-result-actions');
    if (isHost) {
      const canStart = Boolean(rm.guest && rm.guest.ready);
      const startBtn = el('button', 'jw-mode-btn is-solo') as HTMLButtonElement;
      startBtn.type = 'button';
      startBtn.disabled = !canStart || this.roomBusy;
      startBtn.append(
        el('span', 'jw-mode-btn-title', '⚔️ 开始恐龙对决'),
        el('span', 'jw-mode-btn-desc', canStart ? '双方已就绪，点击立刻开战！' : '等待蓝方好友加入并准备'),
      );
      startBtn.addEventListener('click', () => {
        if (!canStart || this.roomBusy) return;
        this.audio.unlock();
        this.roomBusy = true;
        this.render();
        void this.api
          .startVocabRoom(rm.code)
          .catch((err) => {
            if (!this.disposed) {
              this.callbacks.onToast?.(err instanceof Error ? err.message : '开始对战失败', 'error');
            }
          })
          .finally(() => {
            this.roomBusy = false;
            if (!this.disposed && this.screen === 'room_waiting') this.render();
          });
      });
      actionRow.appendChild(startBtn);
    } else if (rm.guest) {
      const readyBtn = el(
        'button',
        `jw-mode-btn ${rm.guest.ready ? 'is-duo' : 'is-solo'}`,
      ) as HTMLButtonElement;
      readyBtn.type = 'button';
      readyBtn.disabled = this.roomBusy;
      readyBtn.append(
        el('span', 'jw-mode-btn-title', rm.guest.ready ? '✅ 已准备（等待房主开战）' : '🙋 点击准备'),
        el('span', 'jw-mode-btn-desc', rm.guest.ready ? '点击可取消准备' : '准备后房主即可开始'),
      );
      readyBtn.addEventListener('click', () => {
        if (this.roomBusy || !rm.guest) return;
        this.audio.unlock();
        this.roomBusy = true;
        void this.api
          .setVocabRoomReady(rm.code, !rm.guest.ready)
          .catch(() => {})
          .finally(() => {
            this.roomBusy = false;
            if (!this.disposed && this.screen === 'room_waiting') this.render();
          });
      });
      actionRow.appendChild(readyBtn);
    }
    ctrlCard.appendChild(actionRow);

    shell.appendChild(ctrlCard);
    this.bodyEl.appendChild(shell);
  }

  private renderBattle(): void {
    const engine = this.engine;
    if (!engine || !this.myPad) return;

    const isRoom = engine.mode === 'room';
    const mySide = this.myPad.side;
    const leftName = isRoom ? (this.activeRoom?.host.displayName ?? '红方房主') : this.playerName;
    const rightName = isRoom ? (this.activeRoom?.guest?.displayName ?? '蓝方挑战者') : '恐龙军团 AI';

    const battle = el('div', 'jw-battle');

    // 1. 顶部双方血条 & 计时器 HUD
    const hud = el('div', 'jw-battle-hud');

    const leftBar = el('div', 'jw-nest-bar is-left');
    const leftLbl = el('div', 'jw-nest-label');
    const leftIcon = el('img', 'jw-nest-avatar') as HTMLImageElement;
    leftIcon.src = jurassicAssetUrl('nest-red.webp');
    leftIcon.alt = '红方龙巢';
    leftLbl.append(leftIcon, el('span', '', leftName));
    if (mySide === 'left') leftLbl.appendChild(el('span', 'jw-my-side-tag', '我方'));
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
    rightLbl.append(this.hudRightHpText);
    if (mySide === 'right') rightLbl.appendChild(el('span', 'jw-my-side-tag', '我方'));
    rightLbl.append(el('span', '', rightName), rightIcon);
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

    // 3. 下半屏全宽个人答题控制台（单人与联机均独享大按键，红方暖橙 / 蓝方天蓝）
    const consoleWrap = el('div', 'jw-console-wrap is-solo');
    consoleWrap.appendChild(this.buildPlayerPad(this.myPad, ['1', '2', '3', '4']));
    battle.appendChild(consoleWrap);

    this.bodyEl.appendChild(battle);
    this.syncBattleHud();
    this.syncPadUI(this.myPad);
    this.renderer.render(engine, this.paused);
  }

  private buildPlayerPad(pad: PlayerPadState, keyHints: readonly string[]): HTMLElement {
    const padEl = el('div', `jw-player-pad ${pad.side === 'right' ? 'is-right' : 'is-left'}`);
    pad.padEl = padEl;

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

    if (this.myPad) this.syncPadEnergy(this.myPad);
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

  private syncPadStats(pad: PlayerPadState): void {
    if (!this.engine) return;
    const st = this.engine.getSide(pad.side);
    if (pad.streakEl) {
      pad.streakEl.textContent = `🔥 ×${st.streak}`;
    }
    if (pad.nextDinoEl) {
      const goal = getNextDinoGoal(st.streak);
      pad.nextDinoEl.textContent = goal
        ? `再连对 ${goal.remaining} 招${goal.nextName}`
        : '🦖 霸王龙火力全开！';
    }
    this.syncPadEnergy(pad);
  }

  private syncPadUI(pad: PlayerPadState): void {
    if (!this.engine) return;
    const q = pad.question;

    if (pad.hintEl) {
      const sideHint =
        this.engine.mode === 'room'
          ? pad.side === 'left'
            ? '🔥 红方 · '
            : '❄️ 蓝方 · '
          : '';
      pad.hintEl.textContent = `${sideHint}${q?.promptHint ?? ''}`;
    }
    if (pad.wordEl) pad.wordEl.textContent = q?.promptMain ?? '准备中...';
    if (pad.subEl) pad.subEl.textContent = q?.promptSub ?? '';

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

    this.syncPadStats(pad);
  }

  private renderResult(): void {
    const engine = this.engine;
    const isRoom = engine ? engine.mode === 'room' : this.lastBattleMode === 'room';
    const mySide: BattleSide = isRoom ? this.getMyRoomSide() : 'left';
    const result = el('div', 'jw-result');

    const hero = el('div', 'jw-result-hero');
    const mascot = el('img', 'jw-result-mascot') as HTMLImageElement;
    mascot.src = jurassicAssetUrl(this.lastWinner === 'right' ? 'trex-blue.webp' : 'trex-red.webp');
    mascot.alt = '霸王龙';
    const heroText = el('div', 'jw-result-hero-text');

    let title = '🤝 平局！势均力敌';
    let sub = '双方龙巢血量完全一致，再来一局分出胜负吧！';
    if (this.lastWinner === mySide) {
      title = isRoom ? '🏆 联机对决胜利！' : '🎉 胜利！攻破恐龙军团龙巢！';
      sub =
        this.lastEndReason === 'opponent_left'
          ? '对手提前离开房间，我方恐龙军团直接获胜！'
          : '你的英语词汇力势不可挡，恐龙大军凯旋而归！';
    } else if (this.lastWinner !== 'draw') {
      title = isRoom ? '💪 惜败！下一局反推回去' : '💪 惜败！恐龙再集结';
      sub = '先看看下面的错词复盘，下一局用霸王龙反推回去！';
    }
    heroText.append(el('h2', 'jw-result-title', title), el('div', 'jw-result-sub', sub));

    const syncLine = this.syncInFlight
      ? '⏳ 正在同步个人艾宾浩斯记忆曲线...'
      : this.lastSyncResult
      ? `✅ 已同步 ${this.lastSyncResult.syncedWords} 个单词到艾宾浩斯复习曲线（累计已学 ${this.lastSyncResult.learnedWords} / ${this.lastSyncResult.totalWords} 词）`
      : this.lastSyncError
      ? `⚠️ ${this.lastSyncError}`
      : '本局未产生有效作答记录';
    heroText.appendChild(el('div', 'jw-result-sub', syncLine));
    if (this.lastSyncError && !this.syncInFlight && this.lastSyncedOutcomes.length > 0) {
      const retryBtn = el('button', 'jw-top-btn is-active', '🔄 重试同步进度') as HTMLButtonElement;
      retryBtn.type = 'button';
      retryBtn.style.marginTop = '6px';
      retryBtn.addEventListener('click', () => {
        void this.syncBattleResultToServer(this.lastSyncedUnitOrder, this.lastSyncedOutcomes);
      });
      heroText.appendChild(retryBtn);
    }

    hero.append(mascot, heroText);
    result.appendChild(hero);

    if (engine) {
      const statsRow = el('div', 'jw-stats-row');
      const addStat = (val: string, lbl: string): void => {
        const card = el('div', 'jw-stat-card');
        card.append(el('div', 'jw-stat-val', val), el('div', 'jw-stat-lbl', lbl));
        statsRow.appendChild(card);
      };
      if (!isRoom) {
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
        const hostName = this.activeRoom?.host.displayName || this.lastHostName;
        const guestName = this.activeRoom?.guest?.displayName || this.lastGuestName;
        addStat(`${l.correct} 题 (连对 ${l.maxStreak})`, `🔥 ${hostName}`);
        addStat(`${r.correct} 题 (连对 ${r.maxStreak})`, `❄️ ${guestName}`);
        addStat(`${l.summoned} vs ${r.summoned}`, '召唤恐龙对比');
        addStat(`${l.nestHp} vs ${r.nestHp}`, '剩余龙巢血量');
      }
      result.appendChild(statsRow);
    }

    // 本人错词复盘卡
    const wrongWords = this.myPad?.deck.getWrongWords() ?? [];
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

    const actions = el('div', 'jw-result-actions');
    if (isRoom && this.activeRoom) {
      const roomCode = this.activeRoom.code;
      const rematchBtn = el('button', 'jw-mode-btn is-duo') as HTMLButtonElement;
      rematchBtn.type = 'button';
      rematchBtn.disabled = this.rematchInFlight;
      rematchBtn.append(
        el('span', 'jw-mode-btn-title', this.rematchInFlight ? '正在返回房间...' : '🔁 返回房间再来一局'),
        el('span', 'jw-mode-btn-desc', '保留同一房号，继续和好友 PK'),
      );
      rematchBtn.addEventListener('click', () => {
        if (!this.activeRoom || this.rematchInFlight) return;
        this.rematchInFlight = true;
        this.render();
        void this.api
          .rematchVocabRoom(roomCode)
          .then((rm) => {
            if (this.disposed || this.screen !== 'result' || this.activeRoom?.code !== roomCode || rm.status !== 'waiting') {
              return;
            }
            this.activeRoom = rm;
            this.recordRoomNames(rm);
            this.clearBattleArtifacts();
            this.screen = 'room_waiting';
            this.render();
          })
          .catch(() => {
            if (this.disposed || this.screen !== 'result') return;
            this.disconnectRoom(false);
            this.screen = 'room_lobby';
            this.render();
            void this.refreshRoomList();
          })
          .finally(() => {
            this.rematchInFlight = false;
          });
      });
      actions.appendChild(rematchBtn);
    } else {
      const replayBtn = el('button', 'jw-mode-btn is-solo') as HTMLButtonElement;
      replayBtn.type = 'button';
      replayBtn.disabled = this.loadingDeck;
      replayBtn.append(
        el('span', 'jw-mode-btn-title', this.loadingDeck ? '正在加载词包...' : '🔁 再来一局'),
        el('span', 'jw-mode-btn-desc', '重新抽词，强化本关错词'),
      );
      replayBtn.addEventListener('click', () => void this.startSoloMatch());
      actions.appendChild(replayBtn);
    }

    const homeBtn = el('button', 'jw-top-btn', '🗺️ 换一关 / 返回首页') as HTMLButtonElement;
    homeBtn.type = 'button';
    homeBtn.style.padding = '11px 16px';
    homeBtn.style.fontSize = '13.5px';
    homeBtn.addEventListener('click', () => {
      if (isRoom) this.disconnectRoom(true);
      this.screen = 'home';
      this.render();
    });

    const exitBtn = el('button', 'jw-top-btn', '返回机库大厅') as HTMLButtonElement;
    exitBtn.type = 'button';
    exitBtn.style.padding = '11px 16px';
    exitBtn.style.fontSize = '13.5px';
    exitBtn.addEventListener('click', () => {
      if (isRoom) this.disconnectRoom(true);
      this.callbacks.onExitToLobby();
    });

    actions.append(homeBtn, exitBtn);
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
