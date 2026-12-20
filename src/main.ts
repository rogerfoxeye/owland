/**
 * IRON CLASH // 赛博楼顶机甲对拳 v6.0 — 应用主入口 (`src/main.ts`)
 *
 * - 装配 3D 美术上下文、智能导演相机、60Hz 核心战斗引擎、赛博 HUD 与窗口生命周期管理
 * - 在线 / 离线双模无缝装配：
 *   1. 启动自动探测 `/api/health`：
 *      - 离线（如独立 `vite preview :4173` / `qa-verify.mjs`）：100% 保持 v5.0 零登录直进观赏模式（恒定 1.0x 零漂移）
 *      - 在线（Go `:18947` 托管 `dist/`）：展示 `HubApp` 登录 / 3D 雨夜机库大厅，支持实时换机预览、
 *        全属性养成出击对决、完局自动 `/api/match/finish` 结算发奖记入 30 天赛季榜与一键「返回机库」
 */

import './ui/styles.css';
import { apiClient, type MatchFinishResponse, type MatchSession } from './api/client';
import { createArtContext } from './art/index';
import { DEFAULT_MATCHUP } from './config/mechas';
import { RegistryValidationError, validateRegistries } from './config/validator';
import { BattleEngine, type OnlineCombatModifiers } from './core/BattleEngine';
import { DirectorCamera } from './core/DirectorCamera';
import type { MatchResult, MatchupConfig, MechaId, SpectatorControls } from './types/game';
import { HudOverlay } from './ui/HudOverlay';
import { HubApp } from './ui/hub/HubApp';

interface AudioStatusReadable {
  readonly isRunning?: () => boolean;
  readonly ctx?: AudioContext | null;
}

function runRegistryStartupCheck(): void {
  try {
    const report = validateRegistries();
    if (report.warnings.length > 0) {
      console.warn(
        `[IRON CLASH] 注册表校验通过，含 ${report.warnings.length} 项告警：`,
        report.warnings,
      );
    }
  } catch (err) {
    if (err instanceof RegistryValidationError) {
      console.error('[IRON CLASH] 注册表校验失败（启动已中止）：', err.message, err.report.errors);
    } else {
      console.error('[IRON CLASH] 注册表校验异常（启动已中止）：', err);
    }
    throw err;
  }
}

function toEngineModifiers(
  mod?: MatchSession['p1Modifiers'],
): OnlineCombatModifiers | null {
  if (!mod) return null;
  return {
    hpMult: mod.hpMult,
    shieldMult: mod.shieldMult,
    damageMult: mod.damageMult,
    skillMult: mod.skillMult,
    moveSpeedMult: mod.moveSpeedMult,
    energyRegenBonus: mod.energyRegenBonus,
    critBonus: mod.critBonus,
  };
}

function createOnlineBattleOverlay(
  host: HTMLElement,
  onReturnToHangar: () => void,
): {
  readonly container: HTMLDivElement;
  readonly returnBtn: HTMLButtonElement;
  readonly toastEl: HTMLDivElement;
  showReturnBar: (highlight?: boolean) => void;
  hideAll: () => void;
  showRewardToast: (title: string, subtitle: string, isWin?: boolean, isWarn?: boolean) => void;
  dispose: () => void;
} {
  const container = document.createElement('div');
  container.className = 'online-battle-overlay';
  Object.assign(container.style, {
    position: 'fixed',
    left: '16px',
    bottom: '16px',
    zIndex: '65',
    display: 'none',
    flexDirection: 'column',
    alignItems: 'flex-start',
    gap: '10px',
    pointerEvents: 'none',
    maxWidth: 'min(420px, calc(100vw - 120px))',
  });

  const toastEl = document.createElement('div');
  toastEl.className = 'online-match-reward-toast';
  Object.assign(toastEl.style, {
    display: 'none',
    padding: '10px 14px',
    borderRadius: '10px',
    background: 'rgba(10, 15, 28, 0.90)',
    border: '1px solid rgba(180, 76, 255, 0.55)',
    boxShadow: '0 8px 28px rgba(0, 0, 0, 0.55), inset 0 1px 0 rgba(255, 255, 255, 0.08)',
    backdropFilter: 'blur(10px)',
    color: '#F1F5F9',
    fontSize: '13px',
    lineHeight: '1.45',
    pointerEvents: 'auto',
  });

  const returnBtn = document.createElement('button');
  returnBtn.type = 'button';
  returnBtn.className = 'online-return-hangar-btn';
  returnBtn.textContent = '← 返回机库';
  Object.assign(returnBtn.style, {
    padding: '9px 16px',
    borderRadius: '999px',
    border: '1px solid rgba(226, 232, 240, 0.35)',
    background: 'rgba(12, 18, 32, 0.84)',
    color: '#F8FAFC',
    fontSize: '13px',
    fontWeight: '700',
    letterSpacing: '0.06em',
    cursor: 'pointer',
    pointerEvents: 'auto',
    backdropFilter: 'blur(8px)',
    boxShadow: '0 4px 18px rgba(0, 0, 0, 0.42)',
    transition: 'transform 140ms ease, box-shadow 180ms ease, border-color 180ms ease, background 180ms ease',
  });
  returnBtn.addEventListener('click', onReturnToHangar);

  container.append(toastEl, returnBtn);
  host.appendChild(container);

  const showReturnBar = (highlight = false): void => {
    container.style.display = 'flex';
    if (highlight) {
      returnBtn.style.borderColor = 'rgba(255, 180, 64, 0.92)';
      returnBtn.style.background =
        'linear-gradient(135deg, rgba(180, 76, 255, 0.92), rgba(255, 152, 26, 0.92))';
      returnBtn.style.boxShadow =
        '0 0 22px rgba(255, 152, 26, 0.45), 0 6px 20px rgba(0, 0, 0, 0.5)';
      returnBtn.textContent = '← 领取战果 · 返回机库';
    } else {
      returnBtn.style.borderColor = 'rgba(226, 232, 240, 0.35)';
      returnBtn.style.background = 'rgba(12, 18, 32, 0.84)';
      returnBtn.style.boxShadow = '0 4px 18px rgba(0, 0, 0, 0.42)';
      returnBtn.textContent = '← 返回机库';
    }
  };

  const hideAll = (): void => {
    container.style.display = 'none';
    toastEl.style.display = 'none';
    toastEl.textContent = '';
  };

  const showRewardToast = (
    title: string,
    subtitle: string,
    isWin = true,
    isWarn = false,
  ): void => {
    toastEl.textContent = '';
    const titleEl = document.createElement('div');
    titleEl.textContent = title;
    Object.assign(titleEl.style, {
      fontWeight: '700',
      fontSize: '13.5px',
      color: isWarn ? '#FBBF24' : isWin ? '#FDE68A' : '#CBD5E1',
      marginBottom: '3px',
    });
    const subEl = document.createElement('div');
    subEl.textContent = subtitle;
    Object.assign(subEl.style, {
      fontSize: '12px',
      color: '#CBD5E1',
    });
    toastEl.style.borderColor = isWarn
      ? 'rgba(251, 191, 36, 0.6)'
      : isWin
      ? 'rgba(255, 168, 38, 0.72)'
      : 'rgba(148, 163, 184, 0.52)';
    toastEl.append(titleEl, subEl);
    toastEl.style.display = 'block';
  };

  return {
    container,
    returnBtn,
    toastEl,
    showReturnBar,
    hideAll,
    showRewardToast,
    dispose: () => container.remove(),
  };
}

function bootstrap(): () => void {
  runRegistryStartupCheck();

  const appEl = document.getElementById('app');
  const viewportEl = document.getElementById('viewport');
  if (!appEl || !viewportEl) {
    throw new Error('Missing #app or #viewport mount container');
  }

  const initW = Math.max(viewportEl.clientWidth || window.innerWidth, 1);
  const initH = Math.max(viewportEl.clientHeight || window.innerHeight, 1);

  const directorCam = new DirectorCamera(initW / initH);
  const art = createArtContext(viewportEl, directorCam.camera, 'high');
  directorCam.attachControls(art.pipeline.domElement);

  const audioProbe = art.audio as unknown as AudioStatusReadable;
  const isAudioRunning = (): boolean => {
    if (typeof audioProbe.isRunning === 'function') {
      return audioProbe.isRunning();
    }
    return audioProbe.ctx?.state === 'running';
  };

  const engine = new BattleEngine(art, directorCam);

  // ---- v6.0 在线/离线双模状态 ----
  let onlineHub: HubApp | null = null;
  let onlineOverlay: ReturnType<typeof createOnlineBattleOverlay> | null = null;
  let inHubView = false;
  let lowFxEnabled = false;
  let activeOnlineSession: MatchSession | null = null;
  let activeSessionFinished = false;
  let activeOnlineMatchup: MatchupConfig = { ...DEFAULT_MATCHUP };
  let rematchBusy = false;

  const setCombatHudVisible = (visible: boolean): void => {
    const hudRoot = appEl.querySelector<HTMLElement>('.hud-root');
    if (hudRoot) {
      hudRoot.style.display = visible ? '' : 'none';
    }
  };

  const formatFinishSummary = (res: MatchFinishResponse): { title: string; subtitle: string } => {
    const delta = res.ratingDelta ?? 0;
    const deltaStr = delta >= 0 ? `+${delta}` : `${delta}`;
    const ratingStr = res.ratingAfter !== undefined ? `${res.ratingAfter} (${deltaStr})` : deltaStr;
    const title = res.userWon
      ? `胜利结算 · 已记入 30 天赛季榜`
      : `完赛结算 · 已记入 30 天赛季榜`;
    const recordStr = res.seasonStats
      ? ` · 本赛季 ${res.seasonStats.wins}胜/${res.seasonStats.losses}负`
      : '';
    const subtitle = `+${res.creditsReward} 信用点 · +${res.alloyReward} 合金 · 赛季分 ${ratingStr}${recordStr}`;
    return { title, subtitle };
  };

  const handleOnlineMatchEnd = async (result: MatchResult): Promise<void> => {
    // 在线对局完赛后暂停自动续播倒计时，方便机师查看收益并一键返回机库
    engine.cancelAutoCountdown();
    onlineOverlay?.showReturnBar(true);

    const session = activeOnlineSession;
    if (!session || activeSessionFinished) {
      return;
    }
    activeSessionFinished = true;

    const p1Stats = result.slotStats?.p1 ?? result.stats[activeOnlineMatchup.p1];
    const p2Stats = result.slotStats?.p2 ?? result.stats[activeOnlineMatchup.p2];
    const winnerSlot: 'p1' | 'p2' =
      result.winnerSlot ?? (result.winner === activeOnlineMatchup.p1 ? 'p1' : 'p2');
    try {
      const finishRes = await apiClient.finishMatch({
        matchId: session.matchId,
        matchTicket: session.matchTicket,
        winnerSlot,
        reason: result.reason,
        durationSec: Math.max(10, Number(result.duration.toFixed(1))),
        totalParries: p1Stats?.perfectParries ?? 0,
        totalDamageDealt: Math.round(p1Stats?.damageDealt ?? 0),
        maxCombo: p1Stats?.maxCombo ?? 0,
        ultsUsed: p1Stats?.ultsUsed ?? 0,
        armorBreaks: p1Stats?.armorBreaksInflicted ?? 0,
        seed: result.seed,
        stats: {
          p1: p1Stats,
          p2: p2Stats,
          reason: result.reason,
        },
      });
      const summary = formatFinishSummary(finishRes);
      onlineOverlay?.showRewardToast(summary.title, summary.subtitle, finishRes.userWon, false);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '对局上报暂未完成';
      onlineOverlay?.showRewardToast(
        '本局战绩结算提示',
        `${msg}（返回机库后可重新出击）`,
        false,
        true,
      );
    }
  };

  const launchOnlineBattle = (
    p1: MechaId,
    p2: MechaId,
    session: MatchSession | null | undefined,
  ): void => {
    inHubView = false;
    activeOnlineMatchup = { p1, p2 };
    activeOnlineSession = session ?? null;
    activeSessionFinished = false;

    art.audio.unlock();
    onlineHub?.hide();
    setCombatHudVisible(true);
    onlineOverlay?.hideAll();
    onlineOverlay?.showReturnBar(false);

    if (session) {
      engine.setOnlineCombatContext({
        p1Modifiers: toEngineModifiers(session.p1Modifiers),
        p2Modifiers: toEngineModifiers(session.p2Modifiers),
        seed: session.seed,
        onMatchEnd: (result) => {
          void handleOnlineMatchEnd(result);
        },
      });
    } else {
      engine.setOnlineCombatContext({
        p1Modifiers: null,
        p2Modifiers: null,
        onMatchEnd: () => {
          engine.cancelAutoCountdown();
          onlineOverlay?.showReturnBar(true);
        },
      });
    }

    engine.setMatchup({ p1, p2 });
  };

  const returnToOnlineHangar = (): void => {
    if (!onlineHub) return;
    inHubView = true;
    activeOnlineSession = null;
    activeSessionFinished = false;
    engine.setOnlineCombatContext(null);
    onlineOverlay?.hideAll();
    setCombatHudVisible(false);
    art.audio.stopBgm();
    engine.enterHangarPreview(onlineHub.getActiveMechaId());
    onlineHub.show();
    void onlineHub.refreshLobby();
  };

  const restartDuelSmart = (): void => {
    if (!onlineHub || !apiClient.isServerOnline() || !activeOnlineSession) {
      engine.restartDuel();
      return;
    }
    if (rematchBusy) return;
    rematchBusy = true;
    void apiClient
      .startMatch({
        p1MechaId: activeOnlineMatchup.p1,
        p2MechaId: activeOnlineMatchup.p2,
      })
      .then((nextSession) => {
        launchOnlineBattle(
          nextSession.p1MechaId || activeOnlineMatchup.p1,
          nextSession.p2MechaId || activeOnlineMatchup.p2,
          nextSession,
        );
      })
      .catch(() => {
        // 续局接口失败时无缝回退本地再来一局，不卡死
        activeOnlineSession = null;
        activeSessionFinished = false;
        engine.setOnlineCombatContext(null);
        engine.restartDuel();
      })
      .finally(() => {
        rematchBusy = false;
      });
  };

  const controls: SpectatorControls = {
    startDuel: () => engine.startDuel(),
    restartDuel: () => restartDuelSmart(),
    togglePause: () => engine.togglePause(),
    setCameraMode: (mode) => engine.setCameraMode(mode),
    setPlaybackSpeed: (speed) => engine.setPlaybackSpeed(speed),
    setQuality: (quality) => {
      lowFxEnabled = quality === 'standard';
      engine.setQuality(quality);
      onlineHub?.setLowFx(lowFxEnabled);
    },
    toggleMute: () => {
      engine.toggleMute();
      onlineHub?.setMuted(art.audio.isMuted());
    },
    cancelAutoCountdown: () => engine.cancelAutoCountdown(),
    setMatchup: (matchup: MatchupConfig) => {
      activeOnlineMatchup = { ...matchup };
      engine.setMatchup(matchup);
    },
  };

  const hud = new HudOverlay(
    appEl,
    controls,
    () => {
      art.audio.unlock();
      const phase = engine.getPhase();
      if (phase === 'fighting' || phase === 'overdrive' || phase === 'intro') {
        art.audio.startBgm();
      }
      return isAudioRunning();
    },
    isAudioRunning,
  );

  let rafId = 0;
  let lastNow = performance.now();
  let disposed = false;

  // 异步探测 Go 服务端：离线保持 100% 原 v5.0 零登录直进观赏模式；在线自动启用 HubApp 3D 机库大厅
  void apiClient.probeHealth(1800).then((health) => {
    if (disposed || !health) {
      return;
    }
    inHubView = true;
    setCombatHudVisible(false);
    engine.enterHangarPreview(DEFAULT_MATCHUP.p1);

    onlineOverlay = createOnlineBattleOverlay(appEl, returnToOnlineHangar);
    onlineHub = new HubApp(
      appEl,
      {
        onDeployMatch: (p1, p2, session) => {
          launchOnlineBattle(p1, p2, session);
        },
        onPreviewMecha: (mechaId) => {
          if (inHubView) {
            engine.enterHangarPreview(mechaId);
          }
        },
        onReturnToHub: () => {
          inHubView = true;
          setCombatHudVisible(false);
        },
      },
      {
        api: apiClient,
        initialMuted: art.audio.isMuted(),
        initialLowFx: lowFxEnabled,
        onToggleMute: () => {
          engine.toggleMute();
          return art.audio.isMuted();
        },
        onToggleQuality: () => {
          lowFxEnabled = !lowFxEnabled;
          engine.setQuality(lowFxEnabled ? 'standard' : 'high');
          return lowFxEnabled;
        },
      },
    );

    void onlineHub.init();
  });

  const handleResize = (): void => {
    const w = Math.max(viewportEl.clientWidth || window.innerWidth, 1);
    const h = Math.max(viewportEl.clientHeight || window.innerHeight, 1);
    directorCam.resize(w, h);
    art.pipeline.resize(w, h);
  };
  window.addEventListener('resize', handleResize);

  const handleVisibilityChange = (): void => {
    if (!document.hidden) {
      // 切回前台时重置时间基准，防止切屏瞬态产生巨额 dt 尖峰
      lastNow = performance.now();
    }
  };
  document.addEventListener('visibilitychange', handleVisibilityChange);

  const tick = (now: number): void => {
    if (disposed) return;
    rafId = requestAnimationFrame(tick);

    const rawDt = Math.max(0.0001, (now - lastNow) * 0.001);
    lastNow = now;

    engine.update(rawDt);
    if (!inHubView) {
      hud.sync(engine.getHudSnapshot());
    }
  };

  rafId = requestAnimationFrame(tick);

  const cleanup = (): void => {
    if (disposed) return;
    disposed = true;
    cancelAnimationFrame(rafId);
    window.removeEventListener('resize', handleResize);
    window.removeEventListener('beforeunload', cleanup);
    document.removeEventListener('visibilitychange', handleVisibilityChange);
    onlineHub?.dispose();
    onlineOverlay?.dispose();
    hud.dispose();
    engine.dispose();
    directorCam.dispose();
    art.dispose();
  };

  window.addEventListener('beforeunload', cleanup);
  return cleanup;
}

const disposeApp = bootstrap();

if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    disposeApp();
  });
}
