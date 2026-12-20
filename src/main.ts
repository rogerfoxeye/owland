/**
 * AEGIS ZERO // 机甲决斗 — 应用主入口 (`src/main.ts`)
 * 负责装配 3D 美术上下文、智能导演相机、60Hz 核心战斗引擎、赛博 HUD 与窗口生命周期管理。
 */

import './ui/styles.css';
import { createArtContext } from './art/index';
import { BattleEngine } from './core/BattleEngine';
import { DirectorCamera } from './core/DirectorCamera';
import { HudOverlay } from './ui/HudOverlay';

interface AudioStatusReadable {
  readonly isRunning?: () => boolean;
  readonly ctx?: AudioContext | null;
}

function bootstrap(): () => void {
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
  const hud = new HudOverlay(
    appEl,
    engine,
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

  const handleResize = (): void => {
    const w = Math.max(viewportEl.clientWidth || window.innerWidth, 1);
    const h = Math.max(viewportEl.clientHeight || window.innerHeight, 1);
    directorCam.resize(w, h);
    art.pipeline.resize(w, h);
  };
  window.addEventListener('resize', handleResize);

  let rafId = 0;
  let lastNow = performance.now();
  let disposed = false;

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
    hud.sync(engine.getHudSnapshot());
  };

  rafId = requestAnimationFrame(tick);

  const cleanup = (): void => {
    if (disposed) return;
    disposed = true;
    cancelAnimationFrame(rafId);
    window.removeEventListener('resize', handleResize);
    window.removeEventListener('beforeunload', cleanup);
    document.removeEventListener('visibilitychange', handleVisibilityChange);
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
