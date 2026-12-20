/**
 * AEGIS ZERO // 机甲决斗 — 美术与视效模块统一入口 (`src/art/index.ts`)
 * 导出满足 `CreateArtContextFn` 契约的 `createArtContext` 工厂函数。
 */

import * as THREE from 'three';
import type {
  ArenaRenderState,
  CreateArtContextFn,
  IArtContext,
  IMechaRig,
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

export const createArtContext: CreateArtContextFn = (
  container: HTMLElement,
  camera: THREE.PerspectiveCamera,
  initialQuality: QualityLevel = 'high',
): IArtContext => {
  const scene = new THREE.Scene();
  scene.name = 'AegisZeroScene';

  // 1. HDR 后处理渲染管线 (WebGL2/HalfFloat/MSAA 三级兜底 + Render->Bloom->Output->VignetteChromatic)
  const pipeline = new RenderPipeline(container, scene, camera, initialQuality);

  // 2. 赛博工业 PMREM 反射灯箱 + 2048 PCFSoft 主光 + Camera-Relative Rim Light Rig
  const environment = new CyberEnvironment(scene, pipeline.renderer);

  // 3. 程序化 PBR 微纹理缓存 (仅离屏生成一次，双机与舞台只读共享)
  const textures = acquireProceduralTextures();

  // 4. 双层赛博高轨竞技场 + 深空星环 + 2根全息屏障柱 + 中央超载节点
  const arena = createArenaVisual(textures);
  scene.add(arena.group);

  // 5. 双台 7.5~8 头身 360° 精雕硬表面机甲 (各自独立材质集，绝不串色)
  const rigs: Record<MechaId, IMechaRig> = {
    valkyrie: createMechaRig('valkyrie', textures),
    ronin: createMechaRig('ronin', textures),
  };
  scene.add(rigs.valkyrie.root, rigs.ronin.root);

  // 6. 零 GC 专精对象池 VFX 管理器
  const vfx = createVfxManager(scene);

  // 7. 纯 Web Audio 科幻音效与小节边界变速升调动态 BGM 引擎
  const audio = createAudioEngine();

  let disposed = false;

  return {
    scene,
    pipeline,
    arena,
    rigs,
    vfx,
    audio,

    updateEnvironment(cam: THREE.Camera, arenaState: ArenaRenderState, _dt: number): void {
      environment.update(cam, arenaState);
      pipeline.setOverdrive(arenaState.isOverdrive);
      pipeline.setUltDim?.(arenaState.ultDimIntensity);
    },

    reset(): void {
      arena.reset();
      rigs.valkyrie.reset();
      rigs.ronin.reset();
      vfx.reset();
      environment.reset();
      pipeline.setOverdrive(false);
      pipeline.setUltDim?.(0);
      pipeline.reset();
    },

    dispose(): void {
      if (disposed) return;
      disposed = true;
      audio.dispose();
      vfx.dispose();
      rigs.valkyrie.dispose();
      rigs.ronin.dispose();
      arena.dispose();
      environment.dispose();
      pipeline.dispose();
      releaseProceduralTextures();
    },
  };
};

export { RenderPipeline } from './scene/RenderPipeline';
export { CyberEnvironment } from './scene/CyberEnvironment';
export { createArenaVisual } from './arenaBuilder';
export { createMechaRig } from './mechaFactory';
export { createVfxManager } from './vfxManager';
export { createAudioEngine } from './audioEngine';
export { MECHA_PALETTES } from './materials/mechaPalette';
