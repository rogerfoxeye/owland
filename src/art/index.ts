/**
 * AEGIS ZERO // 机甲决斗 — 美术与视效模块统一入口 (`src/art/index.ts`)
 * 导出满足 `CreateArtContextFn` 契约的 `createArtContext` 工厂函数：
 * - v5.0 支持可选第 4 参 `matchup?: MatchupConfig`（默认 `{ p1: 'valkyrie', p2: 'ronin' }`）；
 * - 按 `rigsBySlot: { p1, p2 }` 与 `rigs: { p1, p2, [p1Id], [p2Id] }` 双轨兼容，彻底防镜像战键撞车；
 * - 支持 `setMatchup(matchup)` 热重建双机 Rig，安全 `dispose()` 旧 Rig 并归零环境/管线/VFX/音效。
 */

import * as THREE from 'three';
import type {
  ArenaRenderState,
  CreateArtContextFn,
  IArtContext,
  IMechaRig,
  MatchSlot,
  MatchupConfig,
  MechaId,
  QualityLevel,
} from '../types/game';
import {
  acquireProceduralTextures,
  releaseProceduralTextures,
} from './materials/proceduralTextures';
import { RenderPipeline } from './scene/RenderPipeline';
import { CyberEnvironment } from './scene/CyberEnvironment';
import { createArenaVisual } from './arenaBuilder';
import { createMechaRig } from './mechaFactory';
import { createVfxManager } from './vfxManager';
import { createAudioEngine } from './audioEngine';

const DEFAULT_MATCHUP: MatchupConfig = {
  p1: 'valkyrie',
  p2: 'ronin',
};

export interface ArtContextWithSlots extends IArtContext {
  /** v5.0 按席位隔离的双机 Rig 引用，镜像战零键碰撞 */
  readonly rigsBySlot: Readonly<Record<MatchSlot, IMechaRig>>;
}

export const createArtContext: CreateArtContextFn = (
  container: HTMLElement,
  camera: THREE.PerspectiveCamera,
  initialQuality: QualityLevel = 'high',
  initialMatchup: MatchupConfig = DEFAULT_MATCHUP,
): ArtContextWithSlots => {
  const scene = new THREE.Scene();
  scene.name = 'AegisZeroScene';

  // 1. HDR 后处理渲染管线 (WebGL2/HalfFloat/MSAA 三级兜底 + Render->Bloom->Output->VignetteChromatic)
  const pipeline = new RenderPipeline(container, scene, camera, initialQuality);

  // 2. 阴雨天幕柔光 PMREM + 2048 PCF 主光 + Camera-Relative Rim Light Rig
  const environment = new CyberEnvironment(scene, pipeline.renderer);

  // 3. 程序化 PBR 微纹理缓存 (仅离屏生成一次，双机与舞台只读共享)
  const textures = acquireProceduralTextures();

  // 4. 雨雾赛博摩天楼顶停机坪与城市天际线
  const arena = createArenaVisual(textures);
  scene.add(arena.group);

  // 5. 双席位机甲 Rig 装配（默认 valkyrie / ronin，支持对调、任意新机与镜像战热重建）
  const rigsBySlot: Record<MatchSlot, IMechaRig> = {
    p1: createMechaRig(initialMatchup.p1, textures),
    p2: createMechaRig(initialMatchup.p2, textures),
  };
  scene.add(rigsBySlot.p1.root, rigsBySlot.p2.root);

  // 兼容旧外部通过 rigs[mechaId] 或新调用方通过 rigs.p1 / rigs.p2 访问（原地维护同一对象引用）
  const rigs: Record<MechaId, IMechaRig> = {};
  const syncRigsDictionary = (matchup: MatchupConfig): void => {
    for (const key of Object.keys(rigs)) {
      delete rigs[key];
    }
    rigs.p1 = rigsBySlot.p1;
    rigs.p2 = rigsBySlot.p2;
    rigs[matchup.p1] = rigsBySlot.p1;
    // 非镜像战保留 rigs[p2Id] 兼容键；镜像战时双席通过 rigs.p1 / rigs.p2 或 rigsBySlot 访问避免覆盖撞车
    if (matchup.p2 !== matchup.p1) {
      rigs[matchup.p2] = rigsBySlot.p2;
    }
  };
  syncRigsDictionary(initialMatchup);

  // 6. 零 GC 专精对象池 VFX 管理器
  const vfx = createVfxManager(scene);

  // 7. 纯 Web Audio 科幻音效与小节边界变速升调动态 BGM 引擎
  const audio = createAudioEngine();

  let disposed = false;

  const disposeCurrentRigs = (): void => {
    const uniqueRigs = new Set<IMechaRig>([rigsBySlot.p1, rigsBySlot.p2]);
    for (const rig of uniqueRigs) {
      scene.remove(rig.root);
      rig.dispose();
    }
  };

  const resetTransientState = (): void => {
    arena.reset();
    rigsBySlot.p1.reset();
    rigsBySlot.p2.reset();
    vfx.reset();
    environment.reset();
    pipeline.setOverdrive(false);
    pipeline.setUltDim?.(0);
    pipeline.reset();
    audio.stopUltTelegraphCharge?.();
    audio.setOverdrive(false);
  };

  const context: ArtContextWithSlots = {
    scene,
    pipeline,
    arena,
    rigs,
    rigsBySlot,
    vfx,
    audio,

    updateEnvironment(cam: THREE.Camera, arenaState: ArenaRenderState, _dt: number): void {
      environment.update(cam, arenaState);
      pipeline.setOverdrive(arenaState.isOverdrive);
      pipeline.setUltDim?.(arenaState.ultDimIntensity);
    },

    setMatchup(matchup: MatchupConfig): void {
      if (disposed) return;
      disposeCurrentRigs();
      rigsBySlot.p1 = createMechaRig(matchup.p1, textures);
      rigsBySlot.p2 = createMechaRig(matchup.p2, textures);
      scene.add(rigsBySlot.p1.root, rigsBySlot.p2.root);
      syncRigsDictionary(matchup);
      resetTransientState();
    },

    reset(): void {
      if (disposed) return;
      resetTransientState();
    },

    dispose(): void {
      if (disposed) return;
      disposed = true;
      audio.dispose();
      vfx.dispose();
      disposeCurrentRigs();
      arena.dispose();
      environment.dispose();
      pipeline.dispose();
      releaseProceduralTextures();
    },
  };

  return context;
};

export { RenderPipeline } from './scene/RenderPipeline';
export { CyberEnvironment } from './scene/CyberEnvironment';
export { createArenaVisual } from './arenaBuilder';
export { createMechaRig } from './mechaFactory';
export { createVfxManager } from './vfxManager';
export { createAudioEngine } from './audioEngine';
export { MECHA_PALETTES } from './materials/mechaPalette';
