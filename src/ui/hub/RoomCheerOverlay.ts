/**
 * IRON CLASH // 铁拳对决 v6.1 — 局域网约战观战加油浮层 (`src/ui/hub/RoomCheerOverlay.ts`)
 *
 * - 纯观战加油体验（零手动战斗操控，不干扰 3D 格斗主视线）
 * - 零 innerHTML（全部使用 document.createElement / document.createElementNS）
 * - 实时显示双方应援计数、3 秒冷却倒计时、12/12 上限锁定、飘浮应援提示条与完局卡片
 */

import type {
  RoomCheerEvent,
  RoomSide,
  RoomStreamStatus,
  RoomView,
} from '../../api/client';
import { MECHA_REGISTRY } from '../../config/mechas';

export interface RoomCheerOverlayCallbacks {
  readonly onCheer: (side: RoomSide) => Promise<void> | void;
  readonly onRematch: () => Promise<void> | void;
  readonly onReturnToRoom: () => void;
  readonly onReturnToLobby: () => void;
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

function createFlameSvg(): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', '15');
  svg.setAttribute('height', '15');
  svg.setAttribute('fill', 'currentColor');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(ns, 'path');
  path.setAttribute(
    'd',
    'M12.5 2.4c.2 2.4-.9 4.5-2.2 6.1-.8 1-1.3 2.1-1.3 3.3 0 1.2.6 2.2 1.5 2.8-.2-.9 0-1.9.7-2.6.8-.9 1.6-1.8 1.9-3 1.4 1.3 2.4 3.2 2.4 5.2 0 3.2-2.4 5.8-5.5 6.4 4.5.3 8.5-2.9 8.5-7.6 0-4.2-2.6-7.7-6-10.6zm-3 11.4c-.7.6-1 1.4-1 2.2 0 1.6 1.3 2.9 2.9 2.9.6 0 1.2-.2 1.7-.5-1.1-.1-2-.9-2.2-2-.1-.9.2-1.8.8-2.4-.7-.4-1.5-.4-2.2-.2z',
  );
  svg.appendChild(path);
  return svg;
}

function resolveMechaName(mechaId?: string): string {
  if (!mechaId) return '机甲';
  return MECHA_REGISTRY[mechaId]?.displayName ?? mechaId;
}

function resolveMechaAccent(mechaId?: string): string {
  if (!mechaId) return '#38bdf8';
  return MECHA_REGISTRY[mechaId]?.themeCss.accent ?? '#38bdf8';
}

export class RoomCheerOverlay {
  private readonly host: HTMLElement;
  private readonly callbacks: RoomCheerOverlayCallbacks;

  private readonly root: HTMLDivElement;
  private readonly toastLayer: HTMLDivElement;
  private readonly bar: HTMLDivElement;

  private readonly roomMetaBadge: HTMLSpanElement;
  private readonly syncDot: HTMLSpanElement;
  private readonly syncText: HTMLSpanElement;

  private readonly p1NameEl: HTMLSpanElement;
  private readonly p1DotEl: HTMLSpanElement;
  private readonly p1CountEl: HTMLSpanElement;
  private readonly p2NameEl: HTMLSpanElement;
  private readonly p2DotEl: HTMLSpanElement;
  private readonly p2CountEl: HTMLSpanElement;

  private readonly btnRow: HTMLDivElement;
  private readonly primaryCheerBtn: HTMLButtonElement;
  private readonly specP1Btn: HTMLButtonElement;
  private readonly specP2Btn: HTMLButtonElement;
  private readonly cooldownNoteEl: HTMLSpanElement;

  private readonly exitRoomBtn: HTMLButtonElement;

  private readonly finishWrap: HTMLDivElement;
  private readonly finishTitleEl: HTMLDivElement;
  private readonly finishWinnerEl: HTMLDivElement;
  private readonly finishSubEl: HTMLDivElement;
  private readonly finishCheersEl: HTMLDivElement;
  private readonly finishWaitEl: HTMLDivElement;
  private readonly rematchBtn: HTMLButtonElement;
  private readonly finishBackRoomBtn: HTMLButtonElement;
  private readonly finishBackLobbyBtn: HTMLButtonElement;

  private room: RoomView | null = null;
  private mySide: RoomSide | 'spectator' = 'spectator';
  private cheerBusy = false;
  private rematchBusy = false;
  private cooldownUntilMs = 0;
  private cooldownTimer: number | null = null;
  private readonly toastTimers = new Set<number>();
  private disposed = false;

  constructor(host: HTMLElement, callbacks: RoomCheerOverlayCallbacks) {
    this.host = host;
    this.callbacks = callbacks;

    this.root = el('div', 'room-cheer-root hidden');

    // 浮层飘字区
    this.toastLayer = el('div', 'room-cheer-toast-layer');

    // 底部中央紧凑应援条（零遮挡战斗中心）
    this.bar = el('div', 'room-cheer-bar hub-chamfer-md');

    const topMeta = el('div', 'room-cheer-meta');
    this.roomMetaBadge = el('span', 'room-cheer-pill', '约战房间 ---- · 0 燃料');
    const syncWrap = el('span', 'room-cheer-sync');
    this.syncDot = el('span', 'room-sync-dot');
    this.syncText = el('span', '', '实时同步中');
    syncWrap.append(this.syncDot, this.syncText);

    this.exitRoomBtn = el('button', 'room-cheer-exit-btn', '返回房间') as HTMLButtonElement;
    this.exitRoomBtn.type = 'button';
    this.exitRoomBtn.addEventListener('click', () => {
      this.callbacks.onReturnToRoom();
    });
    topMeta.append(this.roomMetaBadge, syncWrap, this.exitRoomBtn);

    const scoreRow = el('div', 'room-cheer-score-row');
    const p1Side = el('div', 'room-cheer-side is-p1');
    this.p1DotEl = el('span', 'lb-mecha-dot');
    this.p1NameEl = el('span', 'room-cheer-name', 'P1');
    this.p1CountEl = el('span', 'room-cheer-count hub-num', '0/12');
    const p1CountWrap = el('span', 'room-cheer-count-wrap');
    p1CountWrap.append(createFlameSvg(), this.p1CountEl);
    p1Side.append(this.p1DotEl, this.p1NameEl, p1CountWrap);

    const vsEl = el('span', 'room-cheer-vs hub-num', 'VS');

    const p2Side = el('div', 'room-cheer-side is-p2');
    const p2CountWrap = el('span', 'room-cheer-count-wrap');
    p2CountWrap.append(createFlameSvg(), (this.p2CountEl = el('span', 'room-cheer-count hub-num', '0/12')));
    this.p2NameEl = el('span', 'room-cheer-name', 'P2');
    this.p2DotEl = el('span', 'lb-mecha-dot');
    p2Side.append(p2CountWrap, this.p2NameEl, this.p2DotEl);

    scoreRow.append(p1Side, vsEl, p2Side);

    this.btnRow = el('div', 'room-cheer-actions');
    this.primaryCheerBtn = el('button', 'room-cheer-btn hub-chamfer-sm') as HTMLButtonElement;
    this.primaryCheerBtn.type = 'button';
    this.primaryCheerBtn.addEventListener('click', () => {
      if (this.mySide === 'p1' || this.mySide === 'p2') {
        void this.callbacks.onCheer(this.mySide);
      }
    });

    this.specP1Btn = el('button', 'room-cheer-btn is-spec hub-chamfer-sm') as HTMLButtonElement;
    this.specP1Btn.type = 'button';
    this.specP1Btn.textContent = '为 P1 加油';
    this.specP1Btn.addEventListener('click', () => {
      void this.callbacks.onCheer('p1');
    });

    this.specP2Btn = el('button', 'room-cheer-btn is-spec hub-chamfer-sm') as HTMLButtonElement;
    this.specP2Btn.type = 'button';
    this.specP2Btn.textContent = '为 P2 加油';
    this.specP2Btn.addEventListener('click', () => {
      void this.callbacks.onCheer('p2');
    });

    this.cooldownNoteEl = el('span', 'room-cheer-note hub-num', '能量+14 · 气血+3%');
    this.btnRow.append(this.primaryCheerBtn, this.specP1Btn, this.specP2Btn, this.cooldownNoteEl);

    this.bar.append(topMeta, scoreRow, this.btnRow);

    // 完局结算卡
    this.finishWrap = el('div', 'room-finish-backdrop hidden');
    const finishCard = el('div', 'room-finish-card hub-chamfer-lg');
    const finishBadge = el('div', 'room-finish-badge', '友谊约战 · 0 燃料 · 不计排位');
    this.finishTitleEl = el('div', 'room-finish-title', '友谊约战结束');
    this.finishWinnerEl = el('div', 'room-finish-winner', '');
    this.finishSubEl = el('div', 'room-finish-sub', '');
    this.finishCheersEl = el('div', 'room-finish-cheers hub-num', '应援比 0 : 0');
    this.finishWaitEl = el('div', 'room-finish-wait hidden', '等待房主发起下一局...');

    const finishActions = el('div', 'room-finish-actions');
    this.rematchBtn = el('button', 'hub-btn hub-btn-primary hub-chamfer-sm', '再来一局') as HTMLButtonElement;
    this.rematchBtn.type = 'button';
    this.rematchBtn.addEventListener('click', () => {
      if (this.rematchBusy) return;
      this.rematchBusy = true;
      this.rematchBtn.disabled = true;
      Promise.resolve(this.callbacks.onRematch()).finally(() => {
        this.rematchBusy = false;
        this.rematchBtn.disabled = false;
      });
    });

    this.finishBackRoomBtn = el('button', 'hub-btn hub-chamfer-sm', '返回房间') as HTMLButtonElement;
    this.finishBackRoomBtn.type = 'button';
    this.finishBackRoomBtn.addEventListener('click', () => {
      this.callbacks.onReturnToRoom();
    });

    this.finishBackLobbyBtn = el('button', 'hub-btn hub-btn-ghost hub-chamfer-sm', '返回大厅') as HTMLButtonElement;
    this.finishBackLobbyBtn.type = 'button';
    this.finishBackLobbyBtn.addEventListener('click', () => {
      this.callbacks.onReturnToLobby();
    });

    finishActions.append(this.rematchBtn, this.finishBackRoomBtn, this.finishBackLobbyBtn);
    finishCard.append(
      finishBadge,
      this.finishTitleEl,
      this.finishWinnerEl,
      this.finishSubEl,
      this.finishCheersEl,
      this.finishWaitEl,
      finishActions,
    );
    this.finishWrap.appendChild(finishCard);

    this.root.append(this.toastLayer, this.bar, this.finishWrap);
    this.host.appendChild(this.root);
  }

  public show(room: RoomView, mySide: RoomSide | 'spectator'): void {
    const prev = this.room;
    const isNewMatch =
      !prev ||
      prev.code !== room.code ||
      (prev.seed ?? 0) !== (room.seed ?? 0) ||
      (prev.startedAtMs ?? 0) !== (room.startedAtMs ?? 0);
    if (isNewMatch) {
      this.cooldownUntilMs = 0;
      this.clearCooldownTimer();
    }
    this.room = room;
    this.mySide = mySide;
    this.cheerBusy = false;
    this.rematchBusy = false;
    this.rematchBtn.disabled = false;
    this.finishWrap.classList.add('hidden');
    this.bar.classList.remove('hidden');
    this.root.classList.remove('hidden');
    this.renderState();
  }

  public updateRoom(room: RoomView, mySide?: RoomSide | 'spectator'): void {
    this.room = room;
    if (mySide) this.mySide = mySide;
    this.renderState();
  }

  public setStreamStatus(status: RoomStreamStatus): void {
    this.syncDot.classList.remove('is-ok', 'is-warn', 'is-err');
    switch (status) {
      case 'connected':
        this.syncDot.classList.add('is-ok');
        this.syncText.textContent = '实时同步中';
        break;
      case 'connecting':
        this.syncDot.classList.add('is-warn');
        this.syncText.textContent = '连接中';
        break;
      case 'reconnecting':
        this.syncDot.classList.add('is-warn');
        this.syncText.textContent = '重连中';
        break;
      case 'closed':
      default:
        this.syncDot.classList.add('is-err');
        this.syncText.textContent = '连接已断开';
        break;
    }
  }

  public setCheerBusy(busy: boolean): void {
    this.cheerBusy = busy;
    this.renderButtons();
  }

  public startCooldown(durationMs?: number): void {
    const ms = durationMs !== undefined && durationMs > 0
      ? durationMs
      : (this.room?.cheerCooldownMs ?? 3000);
    this.cooldownUntilMs = Math.max(this.cooldownUntilMs, Date.now() + ms);
    this.ensureCooldownTimer();
    this.renderButtons();
  }

  public pushCheerToast(event: RoomCheerEvent, mechaDisplayName?: string): void {
    if (this.disposed) return;
    const room = this.room;
    const fallbackMecha =
      event.side === 'p1' ? room?.host.mechaId : room?.guest?.mechaId;
    const mName = mechaDisplayName || resolveMechaName(event.mechaId ?? fallbackMecha);
    const pctText = `${Math.round((event.healPct ?? 0.03) * 100)}%`;
    const who = event.displayName || '伙伴';

    const toast = el('div', `room-cheer-toast hub-chamfer-sm is-${event.side}`);
    toast.append(
      createFlameSvg(),
      el('span', '', `${who} 为【${mName}】加油！能量+${Math.round(event.energyGain ?? 14)} · 气血+${pctText}`),
    );
    this.toastLayer.appendChild(toast);

    while (this.toastLayer.childElementCount > 3 && this.toastLayer.firstChild) {
      this.toastLayer.firstChild.remove();
    }

    const tid = window.setTimeout(() => {
      this.toastTimers.delete(tid);
      toast.remove();
    }, 2600);
    this.toastTimers.add(tid);
  }

  public showFinish(room: RoomView, mySide?: RoomSide | 'spectator'): void {
    this.room = room;
    if (mySide) this.mySide = mySide;
    this.bar.classList.add('hidden');
    this.root.classList.remove('hidden');
    this.finishWrap.classList.remove('hidden');

    const fin = room.finish;
    const winnerSlot: RoomSide = fin?.winnerSlot ?? 'p1';
    const winnerMember = winnerSlot === 'p1' ? room.host : room.guest;
    const winnerName = fin?.winnerName || winnerMember?.displayName || (winnerSlot === 'p1' ? 'P1' : 'P2');
    const winnerMecha = resolveMechaName(winnerMember?.mechaId);
    const p1Cheers = fin?.p1Cheers ?? room.p1Cheers;
    const p2Cheers = fin?.p2Cheers ?? room.p2Cheers;
    const reasonLabel = fin?.reason === 'timeout' ? '时间判定获胜' : 'KO 决胜';
    const durLabel = fin?.durationSec ? ` · 用时 ${Math.round(fin.durationSec)}s` : '';

    this.finishTitleEl.textContent =
      this.mySide === winnerSlot
        ? '胜利！全场沸腾'
        : this.mySide === 'spectator'
        ? '约战落幕'
        : '精彩惜败 · 再接再厉';
    this.finishWinnerEl.textContent = `${winnerName} ·【${winnerMecha}】`;
    this.finishSubEl.textContent = `${reasonLabel}${durLabel}`;
    this.finishCheersEl.textContent = `应援比 ${p1Cheers} : ${p2Cheers}`;

    const isHost = this.mySide === 'p1';
    this.rematchBtn.classList.toggle('hidden', !isHost);
    this.finishWaitEl.classList.toggle('hidden', isHost || this.mySide === 'spectator');
    this.renderState();
  }

  public hide(): void {
    this.clearCooldownTimer();
    this.clearToasts();
    this.root.classList.add('hidden');
    this.finishWrap.classList.add('hidden');
    this.cheerBusy = false;
    this.rematchBusy = false;
  }

  public dispose(): void {
    this.disposed = true;
    this.clearCooldownTimer();
    this.clearToasts();
    this.root.remove();
  }

  private renderState(): void {
    const room = this.room;
    if (!room) return;
    const cap = Math.max(1, room.maxCheersPerSide || 12);
    const p1Name = room.host.displayName || '房主';
    const p2Name = room.guest?.displayName || '等待加入';
    const p1Mecha = resolveMechaName(room.host.mechaId);
    const p2Mecha = resolveMechaName(room.guest?.mechaId);

    this.roomMetaBadge.textContent = room.guestLeft
      ? `房号 ${room.code} · 对手已暂时离场`
      : `房号 ${room.code} · 友谊约战 · 0 燃料`;
    this.p1DotEl.style.backgroundColor = resolveMechaAccent(room.host.mechaId);
    this.p2DotEl.style.backgroundColor = resolveMechaAccent(room.guest?.mechaId);
    this.p1NameEl.textContent = `${p1Name} (${p1Mecha})`;
    this.p2NameEl.textContent = `${p2Name} (${p2Mecha})`;
    this.p1CountEl.textContent = `${Math.min(cap, room.p1Cheers)}/${cap}`;
    this.p2CountEl.textContent = `${Math.min(cap, room.p2Cheers)}/${cap}`;

    this.renderButtons();
  }

  private renderButtons(): void {
    const room = this.room;
    if (!room) return;
    const cap = Math.max(1, room.maxCheersPerSide || 12);
    const remMs = Math.max(0, this.cooldownUntilMs - Date.now());
    const inCooldown = remMs > 0;
    const cdText = `${(remMs / 1000).toFixed(1)}s`;
    const isPlaying = room.status === 'fighting' && !room.finish;

    if (this.mySide === 'p1' || this.mySide === 'p2') {
      this.primaryCheerBtn.classList.remove('hidden');
      this.specP1Btn.classList.add('hidden');
      this.specP2Btn.classList.add('hidden');

      const myCount = this.mySide === 'p1' ? room.p1Cheers : room.p2Cheers;
      const myMechaName = resolveMechaName(
        this.mySide === 'p1' ? room.host.mechaId : room.guest?.mechaId,
      );
      const capped = myCount >= cap;
      this.primaryCheerBtn.disabled = !isPlaying || this.cheerBusy || inCooldown || capped;
      this.primaryCheerBtn.textContent = '';

      if (capped) {
        this.primaryCheerBtn.append(el('span', '', `应援已满 ${cap}/${cap}`));
        this.cooldownNoteEl.textContent = '本局加油上限已达';
      } else if (inCooldown) {
        this.primaryCheerBtn.append(el('span', 'hub-num', `加油冷却 ${cdText}`));
        this.cooldownNoteEl.textContent = '稍等片刻继续应援';
      } else if (this.cheerBusy) {
        this.primaryCheerBtn.append(el('span', '', '发送应援中...'));
        this.cooldownNoteEl.textContent = '正在同步给对方';
      } else {
        this.primaryCheerBtn.append(createFlameSvg(), el('span', '', `为【${myMechaName}】加油！`));
        this.cooldownNoteEl.textContent = `能量+14 · 气血+3% (${myCount}/${cap})`;
      }
      this.primaryCheerBtn.classList.toggle('is-cooling', inCooldown);
    } else {
      this.primaryCheerBtn.classList.add('hidden');
      this.specP1Btn.classList.remove('hidden');
      this.specP2Btn.classList.remove('hidden');

      const p1Cap = room.p1Cheers >= cap;
      const p2Cap = room.p2Cheers >= cap;
      this.specP1Btn.disabled = !isPlaying || this.cheerBusy || inCooldown || p1Cap;
      this.specP2Btn.disabled = !isPlaying || this.cheerBusy || inCooldown || p2Cap;

      this.specP1Btn.textContent = p1Cap
        ? `P1 已满 ${cap}/${cap}`
        : inCooldown
        ? `P1 (${cdText})`
        : '为 P1 加油';
      this.specP2Btn.textContent = p2Cap
        ? `P2 已满 ${cap}/${cap}`
        : inCooldown
        ? `P2 (${cdText})`
        : '为 P2 加油';
      this.cooldownNoteEl.textContent = inCooldown
        ? `冷却 ${cdText}`
        : '观战加油 · 能量+14 · 气血+3%';
    }
  }

  private ensureCooldownTimer(): void {
    if (this.cooldownTimer !== null) return;
    this.cooldownTimer = window.setInterval(() => {
      if (this.disposed) {
        this.clearCooldownTimer();
        return;
      }
      if (Date.now() >= this.cooldownUntilMs) {
        this.clearCooldownTimer();
      }
      this.renderButtons();
    }, 100);
  }

  private clearCooldownTimer(): void {
    if (this.cooldownTimer !== null) {
      window.clearInterval(this.cooldownTimer);
      this.cooldownTimer = null;
    }
  }

  private clearToasts(): void {
    for (const id of this.toastTimers) {
      window.clearTimeout(id);
    }
    this.toastTimers.clear();
    this.toastLayer.textContent = '';
  }
}
