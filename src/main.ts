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

import * as THREE from 'three';
import './ui/styles.css';
import {
  ApiError,
  apiClient,
  type MatchFinishResponse,
  type MatchSession,
  type RoomCheerEvent,
  type RoomSide,
  type RoomView,
} from './api/client';
import { createArtContext, createMechaRig } from './art/index';
import { acquireProceduralTextures } from './art/materials/proceduralTextures';
import { DEFAULT_MATCHUP, MECHA_ORDER, MECHA_REGISTRY, getMechaDef } from './config/mechas';
import { RegistryValidationError, validateRegistries } from './config/validator';
import { BattleEngine, type OnlineCombatModifiers } from './core/BattleEngine';
import { DirectorCamera } from './core/DirectorCamera';
import type {
  ActionState,
  ArenaRenderState,
  IArtContext,
  IMechaRig,
  MatchResult,
  MatchupConfig,
  MechaId,
  MechaRenderState,
  PosePrimitiveId,
  SpectatorControls,
  VfxPresetId,
} from './types/game';
import { EyeCareManager } from './ui/EyeCareManager';
import { HudOverlay } from './ui/HudOverlay';
import { HubApp, type HubRoomStreamEvent } from './ui/hub/HubApp';
import { RoomCheerOverlay } from './ui/hub/RoomCheerOverlay';

interface OwlandReviewApi {
  getRoster(): readonly string[];
  setLineup(silhouetteMode: boolean, subsetIds?: readonly string[]): void;
  setLineupYaw(yawRad: number): void;
  stagePose(
    mechaId: string,
    poseId: string,
    progress: number,
    preset?: string,
    facingYaw?: number,
  ): void;
  stagePair(
    p1Id: string,
    p2Id: string,
    pose1: string,
    p1Prog: number,
    vfx1?: string,
    pose2?: string,
    p2Prog?: number,
  ): void;
  renderNow(): void;
}

declare global {
  interface Window {
    __OWLAND_REVIEW__?: OwlandReviewApi;
  }
}

const REVIEW_LINEUP_XS = [-6.9, -2.3, 2.3, 6.9] as const;
const REVIEW_FX_MESH_RE =
  /(shield|barrier|flame|plume|halo|aura|trail|ribbon|spark|beam|hitbox|slash|contact.?shadow|ground.?shadow)/i;

function isReviewModeEnabled(): boolean {
  try {
    return new URLSearchParams(window.location.search).get('review') === '1';
  } catch {
    return false;
  }
}

function inferActionFromPoseId(poseId: string): ActionState {
  if (poseId.includes('ult_charge')) return 'ult_startup';
  if (poseId.includes('ult')) return 'ult_active';
  if (poseId.includes('guard') || poseId.includes('brace')) return 'guard';
  if (poseId.includes('counter') || poseId.includes('riposte')) return 'parry_counter';
  if (
    poseId.includes('slam') ||
    poseId.includes('dive') ||
    poseId.includes('meteor') ||
    poseId.includes('drop') ||
    poseId.includes('sky_pole')
  ) {
    return 'aerial_slam';
  }
  if (
    poseId.includes('spin') ||
    poseId.includes('whirl') ||
    poseId.includes('scissor') ||
    poseId.includes('spiral') ||
    poseId.includes('cyclone') ||
    poseId.includes('nova')
  ) {
    return 'spin_kick';
  }
  if (poseId.includes('ko')) return 'ko';
  if (poseId.includes('skid')) return 'skid_knockback';
  if (poseId.includes('clash')) return 'fist_clash';
  if (poseId.includes('hitstun')) return 'hitstun';
  if (poseId.includes('armor_break')) return 'armor_break';
  if (poseId.includes('core_shatter')) return 'core_shatter';
  if (
    poseId.includes('dash') ||
    poseId.includes('lunge') ||
    poseId.includes('ram') ||
    poseId.includes('knee') ||
    poseId.includes('vault') ||
    poseId.includes('joust') ||
    poseId.includes('rush')
  ) {
    return 'dash_attack';
  }
  if (
    poseId.includes('uppercut') ||
    poseId.includes('cleave') ||
    poseId.includes('smash') ||
    poseId.includes('pillar') ||
    poseId.includes('drill') ||
    poseId.includes('guillotine') ||
    poseId.includes('clap')
  ) {
    return 'melee3';
  }
  if (
    poseId.includes('hook') ||
    poseId.includes('sweep') ||
    poseId.includes('slash') ||
    poseId.includes('rise') ||
    poseId.includes('cross')
  ) {
    return 'melee2';
  }
  if (
    poseId.includes('jab') ||
    poseId.includes('hammer') ||
    poseId.includes('hilt') ||
    poseId.includes('strike') ||
    poseId.includes('poke')
  ) {
    return 'melee1';
  }
  if (poseId.includes('run')) return 'move';
  return 'idle';
}

function computeReviewAirHeight(poseId: string, progress: number): number {
  if (
    poseId === 'aerial_slam' ||
    poseId === 'katana_meteor_cleave' ||
    poseId === 'bunker_quake_slam' ||
    poseId === 'phase_dive_xcut' ||
    poseId === 'staff_sky_pole' ||
    poseId === 'lance_meteor_drop' ||
    poseId === 'scythe_execution_drop' ||
    poseId === 'maul_thunder_drop'
  ) {
    return progress < 0.65 ? Math.sin((progress / 0.65) * Math.PI) * 2.1 : 0;
  }
  if (
    poseId === 'spin_kick' ||
    poseId === 'katana_whirl_slash' ||
    poseId === 'twin_scissor_spin' ||
    poseId === 'staff_whirlwind' ||
    poseId === 'scythe_death_spiral'
  ) {
    return Math.sin(progress * Math.PI) * 1.05;
  }
  return 0;
}

function buildReviewArenaState(
  p1Pos: { x: number; y: number; z: number },
  p2Pos: { x: number; y: number; z: number },
): ArenaRenderState {
  return {
    arenaRadius: 15.5,
    initialRadius: 15.5,
    minRadius: 9.5,
    isCollapsing: false,
    isOverdrive: false,
    overdriveIntensity: 0,
    ultDimIntensity: 0,
    pillarDissolve: 1,
    pillars: [
      {
        id: 'north',
        position: { x: 0, y: 0, z: 7.5 },
        radius: 1.3,
        height: 2.5,
        pillarDissolve: 1,
        hitFlash: 0,
        lastHitPos: { x: 0, y: 0, z: 7.5 },
      },
      {
        id: 'south',
        position: { x: 0, y: 0, z: -7.5 },
        radius: 1.3,
        height: 2.5,
        pillarDissolve: 1,
        hitFlash: 0,
        lastHitPos: { x: 0, y: 0, z: -7.5 },
      },
    ],
    centralNode: {
      state: 'inactive',
      active: false,
      position: { x: 0, y: 0, z: 0 },
      radius: 3,
      warningProgress: 0,
      captureProgress: 0,
      capturingUnit: null,
      capturingSlot: null,
      contested: false,
      lastCapturedBy: null,
      lastCapturedSlot: null,
      nextSpawnIn: 0,
    },
    p1Pos,
    p2Pos,
    matchTime: 0,
  };
}

function createReviewController(
  art: IArtContext,
  directorCam: DirectorCamera,
  onFreezeAndHideHud: () => void,
): { readonly api: OwlandReviewApi; dispose: () => void } {
  const reviewRigs = new Map<MechaId, IMechaRig>();
  let mirrorExtraRig: { id: MechaId; rig: IMechaRig } | null = null;
  const silhouetteBlackMat = new THREE.MeshBasicMaterial({
    color: 0x000000,
    side: THREE.DoubleSide,
  });
  let silhouetteActive = false;
  let savedBackground: THREE.Scene['background'] = null;
  let savedFog: THREE.Scene['fog'] = null;
  let savedEnvironment: THREE.Scene['environment'] = null;
  const savedSceneChildVis = new Map<THREE.Object3D, boolean>();
  const savedRigMat = new Map<THREE.Mesh, THREE.Material | THREE.Material[]>();
  const savedRigMeshVis = new Map<THREE.Object3D, boolean>();
  const tmpOrigin = new THREE.Vector3();
  const tmpDir = new THREE.Vector3();
  const tmpTarget = new THREE.Vector3();

  const ensureRig = (id: MechaId): IMechaRig => {
    let rig = reviewRigs.get(id);
    if (!rig) {
      rig = createMechaRig(id, acquireProceduralTextures());
      rig.root.visible = false;
      art.scene.add(rig.root);
      reviewRigs.set(id, rig);
    }
    return rig;
  };

  const ensureMirrorRig = (id: MechaId): IMechaRig => {
    if (mirrorExtraRig && mirrorExtraRig.id !== id) {
      art.scene.remove(mirrorExtraRig.rig.root);
      mirrorExtraRig.rig.dispose();
      mirrorExtraRig = null;
    }
    if (!mirrorExtraRig) {
      const rig = createMechaRig(id, acquireProceduralTextures());
      rig.root.visible = false;
      art.scene.add(rig.root);
      mirrorExtraRig = { id, rig };
    }
    return mirrorExtraRig.rig;
  };

  const hideCombatRigs = (): void => {
    if (art.rigs.p1) art.rigs.p1.root.visible = false;
    if (art.rigs.p2) art.rigs.p2.root.visible = false;
    for (const rig of reviewRigs.values()) {
      rig.root.visible = false;
    }
    if (mirrorExtraRig) {
      mirrorExtraRig.rig.root.visible = false;
    }
  };

  const isTransientFxMesh = (mesh: THREE.Mesh): boolean => {
    if (REVIEW_FX_MESH_RE.test(mesh.name)) return true;
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    if (mats.length === 0) return false;
    return mats.every((m) => {
      if (!m) return true;
      return (
        m.transparent &&
        (m.blending === THREE.AdditiveBlending || m.opacity < 0.88 || !m.depthWrite)
      );
    });
  };

  const exitSilhouetteMode = (): void => {
    if (!silhouetteActive) return;
    silhouetteActive = false;
    art.scene.background = savedBackground;
    art.scene.fog = savedFog;
    art.scene.environment = savedEnvironment;
    for (const [obj, vis] of savedSceneChildVis) {
      obj.visible = vis;
    }
    savedSceneChildVis.clear();
    for (const [mesh, mat] of savedRigMat) {
      mesh.material = mat;
    }
    savedRigMat.clear();
    for (const [obj, vis] of savedRigMeshVis) {
      obj.visible = vis;
    }
    savedRigMeshVis.clear();
  };

  const enterSilhouetteMode = (activeRoots: readonly THREE.Object3D[]): void => {
    if (silhouetteActive) return;
    silhouetteActive = true;
    const rootSet = new Set(activeRoots);
    savedBackground = art.scene.background;
    savedFog = art.scene.fog;
    savedEnvironment = art.scene.environment;
    art.scene.background = new THREE.Color(0xffffff);
    art.scene.fog = null;
    art.scene.environment = null;

    for (const child of art.scene.children) {
      if (rootSet.has(child) || child instanceof THREE.Light) continue;
      savedSceneChildVis.set(child, child.visible);
      child.visible = false;
    }

    for (const root of activeRoots) {
      root.traverse((obj) => {
        if (
          (obj as THREE.Points).isPoints ||
          (obj as THREE.Line).isLine ||
          (obj as THREE.Sprite).isSprite
        ) {
          savedRigMeshVis.set(obj, obj.visible);
          obj.visible = false;
          return;
        }
        const mesh = obj as THREE.Mesh;
        if (!mesh.isMesh) return;
        if (isTransientFxMesh(mesh)) {
          savedRigMeshVis.set(mesh, mesh.visible);
          mesh.visible = false;
        } else {
          savedRigMat.set(mesh, mesh.material);
          mesh.material = silhouetteBlackMat;
        }
      });
    }
  };

  const buildPoseState = (
    mechaId: MechaId,
    x: number,
    z: number,
    yaw: number,
    poseId: string,
    progress: number,
    targetX: number,
    targetZ: number,
  ): MechaRenderState => {
    const def = getMechaDef(mechaId);
    const p = THREE.MathUtils.clamp(progress, 0, 1);
    const action = inferActionFromPoseId(poseId);
    const airHeight = computeReviewAirHeight(poseId, p);
    const isGuard = action === 'guard';
    const isUlt = action === 'ult_active' || action === 'ult_startup';
    const isHeavy =
      action === 'aerial_slam' ||
      action === 'melee3' ||
      action === 'parry_counter' ||
      action === 'fist_clash';
    const isSlash =
      action === 'melee1' ||
      action === 'melee2' ||
      action === 'melee3' ||
      action === 'spin_kick' ||
      action === 'aerial_slam' ||
      action === 'parry_counter' ||
      action === 'ult_active';
    return {
      id: mechaId,
      position: { x, y: 0, z },
      velocity: { x: 0, y: 0, z: 0 },
      yaw,
      action,
      actionProgress: p,
      comboStep: action === 'melee1' ? 1 : action === 'melee2' ? 2 : action === 'melee3' ? 3 : 0,
      boostIntensity: action === 'idle' ? 0.1 : 0.65,
      isDashing: action === 'dash',
      isGuarding: isGuard,
      shieldRatio: 1,
      shieldActive: false,
      shieldHitFlash: 0,
      parryFlash: action === 'parry_counter' ? 0.25 : 0,
      hitFlash: 0,
      chargeRatio: isUlt ? 0.9 : isHeavy ? 0.5 : 0.18,
      isArmorBroken: action === 'armor_break',
      isPhaseTwo: false,
      isOverclocked: false,
      isOverdrive: false,
      isKo: action === 'ko',
      phaseShiftAlpha: 1,
      isSlashActive: isSlash && p >= 0.15 && p <= 0.85,
      targetPos: { x: targetX, y: 2.0, z: targetZ },
      fistChargeGlow: isUlt ? 0.9 : isHeavy ? 0.55 : 0.12,
      airHeight,
      poseId: poseId as PosePrimitiveId,
      poseModifier: def.poseModifier,
      ultTelegraph: 0,
    };
  };

  const settleRigPose = (rig: IMechaRig, state: MechaRenderState, steps = 16): void => {
    rig.reset();
    for (let i = 0; i < steps; i++) {
      rig.updatePose(state, 0.03, 0.03);
    }
  };

  let activeLineupIds: readonly MechaId[] = MECHA_ORDER;

  const applyLineupTransforms = (yawRad: number, resetPoses: boolean): THREE.Object3D[] => {
    const roots: THREE.Object3D[] = [];
    const ids = activeLineupIds;
    for (const [id, rig] of reviewRigs.entries()) {
      if (!ids.includes(id)) rig.root.visible = false;
    }
    const count = ids.length;
    const spacing = count > 4 ? 3.55 : 4.6;
    for (let i = 0; i < count; i++) {
      const id = ids[i];
      const def = getMechaDef(id);
      const rig = ensureRig(id);
      const x = (i - (count - 1) * 0.5) * spacing;
      const z = count > 4 ? (i % 2 === 0 ? -0.45 : 0.45) : 0;
      rig.root.visible = true;
      const idlePoseId = def.animProfile.actionOverrides?.idle?.poseId ?? 'idle_stance';
      const state = buildPoseState(
        id,
        x,
        z,
        yawRad,
        idlePoseId,
        0,
        x + Math.sin(yawRad) * 6,
        z + Math.cos(yawRad) * 6,
      );
      if (resetPoses) {
        settleRigPose(rig, state, 14);
      } else {
        for (let k = 0; k < 8; k++) {
          rig.updatePose(state, 0.03, 0.03);
        }
      }
      roots.push(rig.root);
    }
    return roots;
  };

  const frameLineupCamera = (): void => {
    const fovRad = THREE.MathUtils.degToRad(directorCam.camera.fov || 41);
    const aspect = Math.max(0.8, directorCam.camera.aspect || 16 / 9);
    const count = activeLineupIds.length;
    const halfSpan = count > 4 ? (count - 1) * 0.5 * 3.55 + 2.4 : 9.8;
    const neededZ = halfSpan / (Math.tan(fovRad * 0.5) * aspect);
    const camZ = THREE.MathUtils.clamp(neededZ, 14.2, 26.5);
    directorCam.camera.position.set(0, count > 4 ? 3.05 : 2.65, camZ);
    directorCam.camera.lookAt(0, 2.45, 0);
    directorCam.camera.updateMatrixWorld(true);
  };

  const renderNow = (): void => {
    art.pipeline.render(0.016);
  };

  const api: OwlandReviewApi = {
    getRoster(): readonly string[] {
      return [...MECHA_ORDER];
    },

    setLineup(silhouetteMode: boolean, subsetIds?: readonly string[]): void {
      onFreezeAndHideHud();
      exitSilhouetteMode();
      art.vfx.reset();
      art.pipeline.setOverdrive(false);
      art.pipeline.setUltDim?.(0);
      hideCombatRigs();
      activeLineupIds = subsetIds && subsetIds.length > 0 ? subsetIds : MECHA_ORDER;

      const roots = applyLineupTransforms(0.28, true);
      frameLineupCamera();

      if (silhouetteMode) {
        enterSilhouetteMode(roots);
      } else {
        const arenaState = buildReviewArenaState(
          { x: REVIEW_LINEUP_XS[0], y: 0, z: 0 },
          { x: REVIEW_LINEUP_XS[3], y: 0, z: 0 },
        );
        art.arena.update(arenaState, 0.016, directorCam.camera);
        art.updateEnvironment(directorCam.camera, arenaState, 0.016);
      }
      renderNow();
    },

    setLineupYaw(yawRad: number): void {
      onFreezeAndHideHud();
      applyLineupTransforms(yawRad, false);
      frameLineupCamera();
      renderNow();
    },

    stagePose(
      mechaId: string,
      poseId: string,
      progress: number,
      preset?: string,
      facingYaw = 0,
    ): void {
      onFreezeAndHideHud();
      exitSilhouetteMode();
      art.vfx.reset();
      art.pipeline.setOverdrive(false);
      art.pipeline.setUltDim?.(0);
      hideCombatRigs();

      const def = getMechaDef(mechaId);
      const rig = ensureRig(mechaId);
      rig.root.visible = true;
      const p = THREE.MathUtils.clamp(progress, 0, 1);
      const fx = Math.sin(facingYaw);
      const fz = Math.cos(facingYaw);
      const state = buildPoseState(
        mechaId,
        0,
        0,
        facingYaw,
        poseId,
        p,
        fx * 3.2,
        fz * 3.2,
      );
      settleRigPose(rig, state, 16);

      const isTitan = mechaId === 'titan';
      const isUltShot =
        state.action === 'ult_active' ||
        state.action === 'ult_startup' ||
        Boolean(preset && preset.startsWith('ult_'));
      const isAirSpin =
        poseId === 'spin_kick' ||
        poseId === 'katana_whirl_slash' ||
        poseId === 'twin_scissor_spin' ||
        preset === 'katana_whirl_ring' ||
        preset === 'mirage_scissor_rings';
      const isAirSlam =
        poseId === 'aerial_slam' ||
        poseId === 'katana_meteor_cleave' ||
        poseId === 'bunker_quake_slam' ||
        poseId === 'phase_dive_xcut' ||
        Boolean(preset && (preset.includes('crater') || preset.includes('quake')));
      const isTallTitanFx =
        isTitan &&
        Boolean(
          preset &&
            (preset.includes('magma') ||
              preset.includes('quake') ||
              preset.includes('bunker') ||
              preset.includes('ult')),
        );
      const isSolarMeteor = preset === 'ult_solar_meteor' || poseId === 'iaido_moon_ult';

      let camDist = isTitan ? 11.4 : 9.6;
      let camAngleOffset = 1.05;
      let targetY = isTitan ? 2.65 : 2.25;
      let camY = isTitan ? 3.55 : 3.0;
      let lookForward = isTitan ? 0.65 : 0.75;

      if (isAirSpin) {
        const isTwinScissor =
          poseId === 'twin_scissor_spin' || preset === 'mirage_scissor_rings';
        camDist = isTitan ? 12.2 : isTwinScissor ? 14.2 : 11.6;
        targetY = (isTwinScissor ? 3.08 : 2.6) + (state.airHeight ?? 0) * 0.45;
        camY = (isTwinScissor ? 3.85 : 3.3) + (state.airHeight ?? 0) * 0.45;
        lookForward = 0.45;
      } else if (isAirSlam) {
        camDist = isTitan ? 12.8 : 12.2;
        targetY = (isTitan ? 2.95 : 2.65) + (state.airHeight ?? 0) * 0.45;
        camY = (isTitan ? 3.85 : 3.5) + (state.airHeight ?? 0) * 0.45;
        lookForward = 0.55;
      } else if (isTallTitanFx) {
        camDist = 12.6;
        targetY = 3.05;
        camY = 3.95;
        lookForward = 0.55;
      } else if (poseId === 'phase_strike' || preset === 'phase_strike_slash') {
        camDist += 2.0;
        targetY += 0.38;
      } else if (preset === 'uppercut_launch' || poseId === 'combo_uppercut') {
        camDist += 1.4;
      }

      if (isUltShot) {
        camDist = isTitan ? 13.4 : isSolarMeteor ? 14.8 : 12.6;
        targetY = isTitan ? 2.9 : isSolarMeteor ? 3.0 : 2.65;
        camY = isTitan ? 3.85 : isSolarMeteor ? 3.4 : 3.45;
        lookForward = 0.45;
        if (isSolarMeteor) {
          camAngleOffset = THREE.MathUtils.degToRad(32);
        }
      }

      const camAngle = facingYaw + camAngleOffset;
      directorCam.camera.position.set(
        Math.sin(camAngle) * camDist,
        camY,
        Math.cos(camAngle) * camDist,
      );
      directorCam.camera.lookAt(
        fx * lookForward,
        targetY,
        fz * lookForward,
      );
      directorCam.camera.updateMatrixWorld(true);

      if (preset) {
        const isCrater =
          preset.includes('crater') || preset.includes('quake') || preset.includes('slam');
        const isGuardPreset =
          preset === 'guard_deflect' ||
          preset === 'parry_shockwave' ||
          preset === 'blade_deflect_arc' ||
          preset === 'parry_blink';
        if (isCrater) {
          tmpOrigin.set(fx * 1.9, 0.16, fz * 1.9);
          tmpTarget.set(fx * 3.2, 0.18, fz * 3.2);
        } else {
          rig.getSocketWorldPos('rightHand', tmpOrigin);
          if (tmpOrigin.lengthSq() < 0.01) {
            tmpOrigin.set(fx * 1.1, isGuardPreset ? 1.55 : 2.0, fz * 1.1);
          } else if (isGuardPreset) {
            tmpOrigin.y = Math.min(tmpOrigin.y, 1.65);
          }
          if (preset === 'guard_deflect') {
            tmpOrigin.x += fx * 0.55;
            tmpOrigin.z += fz * 0.55;
          }
          tmpTarget.set(fx * 3.2, isGuardPreset ? 1.6 : 2.0, fz * 3.2);
        }
        tmpDir.set(fx, 0, fz).normalize();
        art.vfx.spawnSkillVfx?.(
          preset as VfxPresetId,
          tmpOrigin,
          tmpDir,
          tmpTarget,
          def.palette.fistGlow.activeHex,
          isGuardPreset ? 0.92 : 1.15,
          mechaId,
        );
        art.vfx.update(0.08);
      }

      const arenaState = buildReviewArenaState(
        { x: 0, y: state.airHeight ?? 0, z: 0 },
        { x: fx * 3.2, y: 0, z: fz * 3.2 },
      );
      art.arena.update(arenaState, 0.016, directorCam.camera);
      art.updateEnvironment(directorCam.camera, arenaState, 0.016);
      renderNow();
    },

    stagePair(
      p1Id: string,
      p2Id: string,
      pose1: string,
      p1Prog: number,
      vfx1?: string,
      pose2 = 'guard',
      p2Prog = 0.45,
    ): void {
      onFreezeAndHideHud();
      exitSilhouetteMode();
      art.vfx.reset();
      art.pipeline.setOverdrive(false);
      art.pipeline.setUltDim?.(0);
      hideCombatRigs();

      const def1 = getMechaDef(p1Id);
      const rig1 = ensureRig(p1Id);
      const rig2 = p1Id === p2Id ? ensureMirrorRig(p2Id) : ensureRig(p2Id);
      rig1.root.visible = true;
      rig2.root.visible = true;

      const s1 = buildPoseState(p1Id, -2.2, 0, Math.PI / 2, pose1, p1Prog, 2.2, 0);
      const s2 = buildPoseState(p2Id, 2.2, 0, -Math.PI / 2, pose2, p2Prog, -2.2, 0);
      settleRigPose(rig1, s1, 16);
      settleRigPose(rig2, s2, 16);

      const hasTitanOrBigFx =
        p1Id === 'titan' ||
        p2Id === 'titan' ||
        Boolean(vfx1 && (vfx1.startsWith('ult_') || vfx1.includes('crater') || vfx1.includes('quake')));
      directorCam.camera.position.set(0, hasTitanOrBigFx ? 3.55 : 3.2, hasTitanOrBigFx ? 13.4 : 11.8);
      directorCam.camera.lookAt(0, hasTitanOrBigFx ? 2.55 : 2.3, 0);
      directorCam.camera.updateMatrixWorld(true);

      if (vfx1) {
        const isCrater =
          vfx1.includes('crater') || vfx1.includes('quake') || vfx1.includes('slam');
        if (isCrater) {
          tmpOrigin.set(0.3, 0.16, 0);
          tmpTarget.set(2.2, 0.18, 0);
        } else {
          rig1.getSocketWorldPos('rightHand', tmpOrigin);
          tmpTarget.set(2.2, 2.0, 0);
        }
        tmpDir.set(1, 0, 0);
        art.vfx.spawnSkillVfx?.(
          vfx1 as VfxPresetId,
          tmpOrigin,
          tmpDir,
          tmpTarget,
          def1.palette.fistGlow.activeHex,
          1.15,
          p1Id,
        );
        art.vfx.update(0.08);
      }

      const arenaState = buildReviewArenaState(
        { x: -2.2, y: s1.airHeight ?? 0, z: 0 },
        { x: 2.2, y: s2.airHeight ?? 0, z: 0 },
      );
      art.arena.update(arenaState, 0.016, directorCam.camera);
      art.updateEnvironment(directorCam.camera, arenaState, 0.016);
      renderNow();
    },

    renderNow,
  };

  return {
    api,
    dispose: () => {
      exitSilhouetteMode();
      for (const rig of reviewRigs.values()) {
        art.scene.remove(rig.root);
        rig.dispose();
      }
      reviewRigs.clear();
      if (mirrorExtraRig) {
        art.scene.remove(mirrorExtraRig.rig.root);
        mirrorExtraRig.rig.dispose();
        mirrorExtraRig = null;
      }
      silhouetteBlackMat.dispose();
    },
  };
}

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

function parseInitialMatchupFromUrl(): MatchupConfig | null {
  try {
    const params = new URLSearchParams(window.location.search);
    const rawP1 = params.get('p1')?.trim();
    const rawP2 = params.get('p2')?.trim();
    if (!rawP1 || !rawP2 || rawP1 === rawP2) return null;
    if (
      !Object.prototype.hasOwnProperty.call(MECHA_REGISTRY, rawP1) ||
      !Object.prototype.hasOwnProperty.call(MECHA_REGISTRY, rawP2)
    ) {
      return null;
    }
    return { p1: rawP1, p2: rawP2 };
  } catch {
    return null;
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


  const audioProbe = art.audio as unknown as AudioStatusReadable;
  const isAudioRunning = (): boolean => {
    if (typeof audioProbe.isRunning === 'function') {
      return audioProbe.isRunning();
    }
    return audioProbe.ctx?.state === 'running';
  };

  const engine = new BattleEngine(art, directorCam);
  const urlMatchup = parseInitialMatchupFromUrl();
  if (urlMatchup) {
    engine.setMatchup(urlMatchup);
  }

  // ---- v6.0 在线/离线双模状态 ----
  const reviewMode = isReviewModeEnabled();
  let reviewFrozen = reviewMode;
  let reviewController: ReturnType<typeof createReviewController> | null = null;
  let onlineHub: HubApp | null = null;
  let onlineOverlay: ReturnType<typeof createOnlineBattleOverlay> | null = null;
  let roomCheerOverlay: RoomCheerOverlay | null = null;
  let inHubView = false;
  let lowFxEnabled = false;
  let eyeCare: EyeCareManager | null = null;
  let activeOnlineSession: MatchSession | null = null;
  let activeSessionFinished = false;
  let activeOnlineMatchup: MatchupConfig = urlMatchup ? { ...urlMatchup } : { ...DEFAULT_MATCHUP };
  let rematchBusy = false;

  // v6.1 局域网约战房间对局状态（双方各耗 1 燃料、观战加油、SSE 严格去重同步）
  let activeRoomDuel: RoomView | null = null;
  let activeRoomMySide: RoomSide | 'spectator' = 'spectator';
  let activeRoomLaunchKey = '';
  let lastAppliedCheerSeq = 0;
  let roomFinishSubmitted = false;
  let roomGuestFinishTimer: number | null = null;

  const clearRoomGuestFinishTimer = (): void => {
    if (roomGuestFinishTimer !== null) {
      window.clearTimeout(roomGuestFinishTimer);
      roomGuestFinishTimer = null;
    }
  };

  const resetRoomDuelState = (): void => {
    clearRoomGuestFinishTimer();
    activeRoomDuel = null;
    activeRoomMySide = 'spectator';
    activeRoomLaunchKey = '';
    lastAppliedCheerSeq = 0;
    roomFinishSubmitted = false;
    roomCheerOverlay?.hide();
  };

  const setCombatHudVisible = (visible: boolean): void => {
    const nodes = appEl.querySelectorAll<HTMLElement>(
      '.hud-root, .title-overlay, .corner-dock, .result-panel, .cinema-letterbox',
    );
    nodes.forEach((node) => {
      node.style.display = visible ? '' : 'none';
    });
  };

  // 登录大厅/做题时彻底隐藏并暂停 3D 战斗画面，避免机甲打斗动画干扰阅读思考，同时大幅省电降温
  const setViewportActiveForHub = (hubActive: boolean): void => {
    document.body.classList.toggle('hub-focused-mode', hubActive);
    viewportEl.style.visibility = hubActive ? 'hidden' : '';
    viewportEl.style.opacity = hubActive ? '0' : '1';
    viewportEl.style.pointerEvents = hubActive ? 'none' : '';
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
    onlineHub?.hide({ preserveRoom: true });
    setViewportActiveForHub(false);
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

  const returnToOnlineHangar = (targetView: 'lobby' | 'rooms' = 'lobby'): void => {
    if (!onlineHub) return;
    inHubView = true;
    activeOnlineSession = null;
    activeSessionFinished = false;
    resetRoomDuelState();
    engine.setOnlineCombatContext(null);
    onlineOverlay?.hideAll();
    setCombatHudVisible(false);
    art.audio.stopBgm();
    setViewportActiveForHub(true);
    onlineHub.show();
    if (targetView === 'rooms') {
      onlineHub.openRoomsView();
    } else {
      void onlineHub.refreshLobby();
    }
  };

  const submitRoomFinish = (payload: {
    winnerSlot: RoomSide;
    reason: 'ko' | 'timeout';
    durationSec: number;
  }): void => {
    const hub = onlineHub;
    if (!hub || !activeRoomDuel || roomFinishSubmitted) return;
    roomFinishSubmitted = true;
    void hub
      .finishActiveRoomMatch(payload)
      .then((finishedRoom) => {
        if (!finishedRoom || !activeRoomDuel) return;
        activeRoomDuel = finishedRoom;
        roomCheerOverlay?.showFinish(finishedRoom, activeRoomMySide);
      })
      .catch(() => {
        // 如果房间已由房主或服务器结算完毕，等待 SSE room_finish 同步即可
        roomFinishSubmitted = false;
      });
  };

  const handleRoomMatchEnd = (result: MatchResult): void => {
    engine.cancelAutoCountdown();
    const room = activeRoomDuel;
    if (!room) return;
    const winnerSlot: RoomSide =
      result.winnerSlot ?? (result.winner === activeOnlineMatchup.p1 ? 'p1' : 'p2');
    const payload = {
      winnerSlot,
      reason: result.reason,
      durationSec: Math.max(1, Number(result.duration.toFixed(1))),
    };

    if (activeRoomMySide === 'p1') {
      submitRoomFinish(payload);
    } else if (activeRoomMySide === 'p2') {
      clearRoomGuestFinishTimer();
      roomGuestFinishTimer = window.setTimeout(() => {
        roomGuestFinishTimer = null;
        if (activeRoomDuel && activeRoomDuel.status === 'fighting' && !roomFinishSubmitted) {
          submitRoomFinish(payload);
        }
      }, 4000);
    }
  };

  const launchRoomBattle = (room: RoomView, mySide: RoomSide | 'spectator'): void => {
    const launchKey = `${room.code}:${room.seed ?? 0}:${room.startedAtMs ?? room.roundNo ?? 0}`;
    if (!inHubView && activeRoomDuel && activeRoomLaunchKey === launchKey && room.status === 'fighting') {
      // 已在当前这一局中，忽略重复 start 推送
      return;
    }

    clearRoomGuestFinishTimer();
    inHubView = false;
    activeOnlineSession = null;
    activeSessionFinished = false;
    activeRoomDuel = room;
    activeRoomMySide = mySide;
    activeRoomLaunchKey = launchKey;
    lastAppliedCheerSeq = 0;
    roomFinishSubmitted = false;

    const p1: MechaId = room.host.mechaId;
    const p2: MechaId = room.guest?.mechaId ?? (MECHA_ORDER.find((id) => id !== p1) ?? 'ronin');
    activeOnlineMatchup = { p1, p2 };

    art.audio.unlock();
    onlineHub?.hide({ preserveRoom: true });
    setViewportActiveForHub(false);
    setCombatHudVisible(true);
    onlineOverlay?.hideAll();
    roomCheerOverlay?.show(room, mySide);

    engine.setOnlineCombatContext({
      p1Modifiers: toEngineModifiers(room.host.modifiers),
      p2Modifiers: toEngineModifiers(room.guest?.modifiers),
      seed: room.seed,
      isRoomDuel: true,
      onMatchEnd: (result) => {
        handleRoomMatchEnd(result);
      },
    });
    engine.setMatchup({ p1, p2 });
  };

  const applyIncomingCheer = (
    cheer: RoomCheerEvent,
    room: RoomView,
    mySide: RoomSide | 'spectator',
  ): void => {
    if (!activeRoomDuel || activeRoomDuel.code !== room.code) return;
    if (
      activeRoomDuel.startedAtMs !== undefined &&
      room.startedAtMs !== undefined &&
      activeRoomDuel.startedAtMs !== room.startedAtMs
    ) {
      return;
    }
    if (
      activeRoomDuel.seed !== undefined &&
      room.seed !== undefined &&
      activeRoomDuel.seed !== room.seed
    ) {
      return;
    }
    if (cheer.cheerSeq <= lastAppliedCheerSeq) return;
    const applied = engine.applyCheerBoost(cheer.side, {
      energyGain: cheer.energyGain,
      healPct: cheer.healPct,
    });
    if (!applied) return;
    lastAppliedCheerSeq = cheer.cheerSeq;
    activeRoomDuel = room;
    activeRoomMySide = mySide;

    roomCheerOverlay?.updateRoom(room, mySide);
    const mechaId = cheer.side === 'p1' ? room.host.mechaId : room.guest?.mechaId;
    roomCheerOverlay?.pushCheerToast(cheer, mechaId ? MECHA_REGISTRY[mechaId]?.displayName : undefined);
  };

  const handleRoomStreamEvent = (ev: HubRoomStreamEvent): void => {
    if (ev.type === 'status') {
      roomCheerOverlay?.setStreamStatus(ev.status);
      return;
    }
    if (ev.type === 'closed') {
      const wasInRoomBattle = !inHubView && activeRoomDuel !== null;
      resetRoomDuelState();
      if (wasInRoomBattle) {
        returnToOnlineHangar('rooms');
        onlineHub?.notify(ev.reason || '约战房间已关闭', 'warn');
      }
      return;
    }
    if (ev.type === 'start') {
      launchRoomBattle(ev.room, ev.mySide);
      return;
    }
    if (ev.type === 'cheer') {
      applyIncomingCheer(ev.cheer, ev.room, ev.mySide);
      return;
    }
    if (ev.type === 'finish') {
      clearRoomGuestFinishTimer();
      roomFinishSubmitted = true;
      if (activeRoomDuel && activeRoomDuel.code === ev.room.code) {
        activeRoomDuel = ev.room;
        activeRoomMySide = ev.mySide;
        if (!inHubView) {
          roomCheerOverlay?.showFinish(ev.room, ev.mySide);
        }
      }
      return;
    }
    if ((ev.type === 'state' || ev.type === 'update') && activeRoomDuel && activeRoomDuel.code === ev.room.code) {
      activeRoomDuel = ev.room;
      activeRoomMySide = ev.mySide;
      if (!inHubView) {
        roomCheerOverlay?.updateRoom(ev.room, ev.mySide);
        if (ev.room.status === 'finished' && ev.room.finish) {
          clearRoomGuestFinishTimer();
          roomCheerOverlay?.showFinish(ev.room, ev.mySide);
        }
      }
    }
  };

  const restartDuelSmart = (): void => {
    if (activeRoomDuel) {
      // 约战房间的重开由房主通过 /api/rooms/:code/start 广播种子统一驱动
      return;
    }
    const hub = onlineHub;
    if (!hub || !apiClient.isServerOnline() || !activeOnlineSession) {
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
        hub.syncSessionFuel(nextSession);
        launchOnlineBattle(
          nextSession.p1MechaId || activeOnlineMatchup.p1,
          nextSession.p2MechaId || activeOnlineMatchup.p2,
          nextSession,
        );
      })
      .catch((err) => {
        const isFuelEmpty =
          err instanceof ApiError && err.code === 'insufficient_battle_fuel';
        const msg =
          err instanceof Error ? err.message : '出击请求失败，请先返回机库';
        returnToOnlineHangar();
        hub.notify(msg, 'warn');
        if (isFuelEmpty) {
          hub.markFuelEmptyAndOpenQuiz();
        }
      })
      .finally(() => {
        rematchBusy = false;
      });
  };

  const controls: SpectatorControls = {
    startDuel: () => {
      if (activeRoomDuel) return;
      engine.startDuel();
    },
    restartDuel: () => restartDuelSmart(),
    togglePause: () => engine.togglePause(),
    setCameraMode: (mode) => engine.setCameraMode(mode),
    setPlaybackSpeed: (speed) => engine.setPlaybackSpeed(speed),
    setQuality: (quality) => {
      lowFxEnabled = quality === 'standard';
      engine.setQuality(quality);
      onlineHub?.setLowFx(lowFxEnabled);
    },
    setReducedFlash: (enabled) => {
      eyeCare?.setReducedFlash(enabled);
      engine.setReducedFlash(enabled);
    },
    toggleMute: () => {
      engine.toggleMute();
      onlineHub?.setMuted(art.audio.isMuted());
    },
    cancelAutoCountdown: () => engine.cancelAutoCountdown(),
    setMatchup: (matchup: MatchupConfig) => {
      if (activeRoomDuel) return;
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

  eyeCare = new EyeCareManager(appEl, {
    disableReminder: reviewMode,
    isInActiveBattle: () => {
      if (inHubView) return false;
      const phase = engine.getPhase();
      return phase === 'intro' || phase === 'fighting' || phase === 'overdrive' || phase === 'ko_slowmo';
    },
    onSettingsChange: (settings) => {
      engine.setReducedFlash(settings.reducedFlash);
      onlineHub?.syncEyeCareState(settings);
    },
  });
  engine.setReducedFlash(eyeCare.isReducedFlash());

  let rafId = 0;
  let lastNow = performance.now();
  let disposed = false;

  if (reviewMode) {
    engine.cancelAutoCountdown();
    setCombatHudVisible(false);
    reviewController = createReviewController(art, directorCam, () => {
      reviewFrozen = true;
      setCombatHudVisible(false);
    });
    window.__OWLAND_REVIEW__ = reviewController.api;
  } else {
    // 启动探测期间先隐藏旧版离线竞技场画面，避免在线用户刷新时先闪出旧版暗黑竞技场
    inHubView = true;
    setCombatHudVisible(false);
    setViewportActiveForHub(true);

    // 异步探测 Go 服务端：离线保持 100% 原 v5.0 零登录直进观赏模式；在线直接启用 HubApp 机库大厅
    void apiClient.probeHealth(1800).then((health) => {
      if (disposed) {
        return;
      }
      if (!health) {
        inHubView = false;
        setViewportActiveForHub(false);
        setCombatHudVisible(true);
        return;
      }
      engine.cancelAutoCountdown();
      art.audio.stopBgm();

      onlineOverlay = createOnlineBattleOverlay(appEl, () => returnToOnlineHangar('lobby'));
      roomCheerOverlay = new RoomCheerOverlay(appEl, {
        onCheer: async (side) => {
          const hub = onlineHub;
          if (!hub || !activeRoomDuel) return;
          roomCheerOverlay?.setCheerBusy(true);
          try {
            const res = await hub.sendRoomCheer(side);
            if (!res) return;
            roomCheerOverlay?.startCooldown(
              res.cheer.cooldownMs ?? res.room.cheerCooldownMs ?? 3000,
            );
            applyIncomingCheer(res.cheer, res.room, hub.getActiveRoomSide());
          } catch (err) {
            if (err instanceof ApiError && (err.status === 429 || err.retryAfterMs)) {
              roomCheerOverlay?.startCooldown(err.retryAfterMs ?? 2000);
            }
            const msg = err instanceof Error ? err.message : '加油太快啦，稍等片刻';
            hub.notify(msg, 'warn');
          } finally {
            roomCheerOverlay?.setCheerBusy(false);
          }
        },
        onRematch: async () => {
          const hub = onlineHub;
          if (!hub || !activeRoomDuel) return;
          try {
            await hub.startActiveRoomRematch();
          } catch (err) {
            const msg = err instanceof Error ? err.message : '暂时无法发起下一局';
            hub.notify(msg, 'warn');
          }
        },
        onReturnToRoom: () => {
          returnToOnlineHangar('rooms');
        },
        onReturnToLobby: () => {
          returnToOnlineHangar('lobby');
        },
      });
      onlineHub = new HubApp(
        appEl,
        {
          onDeployMatch: (p1, p2, session) => {
            launchOnlineBattle(p1, p2, session);
          },
          onPreviewMecha: (_mechaId) => {
            // 保持主界面与做题零干扰：不在大厅背景运行 3D 机甲待机/对打动画
          },
          onReturnToHub: () => {
            inHubView = true;
            setCombatHudVisible(false);
            setViewportActiveForHub(true);
            art.audio.stopBgm();
          },
          onRoomBattleStart: (room, mySide) => {
            launchRoomBattle(room, mySide);
          },
          onRoomStreamEvent: (ev) => {
            handleRoomStreamEvent(ev);
          },
        },
        {
          api: apiClient,
          initialMuted: art.audio.isMuted(),
          initialLowFx: lowFxEnabled,
          initialHubTheme: eyeCare?.getHubTheme() ?? 'jade',
          initialReducedFlash: eyeCare?.isReducedFlash() ?? false,
          initialRestReminderEnabled: eyeCare?.isRestReminderEnabled() ?? true,
          onToggleMute: () => {
            engine.toggleMute();
            return art.audio.isMuted();
          },
          onToggleQuality: () => {
            lowFxEnabled = !lowFxEnabled;
            engine.setQuality(lowFxEnabled ? 'standard' : 'high');
            return lowFxEnabled;
          },
          onSelectHubTheme: (mode) => {
            eyeCare?.setHubTheme(mode);
            return eyeCare?.getHubTheme() ?? mode;
          },
          onToggleReducedFlash: () => {
            const next = !(eyeCare?.isReducedFlash() ?? false);
            eyeCare?.setReducedFlash(next);
            engine.setReducedFlash(next);
            return next;
          },
          onToggleRestReminder: () => {
            const next = !(eyeCare?.isRestReminderEnabled() ?? true);
            eyeCare?.setRestReminderEnabled(next);
            return next;
          },
          onStartEyeCareRest: () => {
            eyeCare?.startRestCountdown();
          },
          getContinuousUsageMinutes: () => eyeCare?.getContinuousMinutes() ?? 0,
        },
      );

      void onlineHub.init(true);
    });
  }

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

  const markerP1 = new THREE.Vector3();
  const markerP2 = new THREE.Vector3();
  const projectMarker = (side: RoomSide, out: THREE.Vector3) => {
    const rig = art.rigs[side];
    out.copy(rig.root.position);
    out.y += getMechaDef(rig.id).stats.height + 0.45;
    return out.project(directorCam.camera);
  };

  const tick = (now: number): void => {
    if (disposed) return;
    rafId = requestAnimationFrame(tick);

    const rawDt = Math.max(0.0001, (now - lastNow) * 0.001);
    lastNow = now;

    if (reviewFrozen || inHubView) {
      return;
    }

    engine.update(rawDt);
    const snapshot = engine.getHudSnapshot();
    const isResult = snapshot.phase === 'result';
    const winnerSlot: RoomSide | null = isResult
      ? snapshot.result?.winnerSlot === 'p1' || snapshot.result?.winnerSlot === 'p2'
        ? snapshot.result.winnerSlot
        : snapshot.result?.winner === snapshot.p1.id && snapshot.p1.id !== snapshot.p2.id
        ? 'p1'
        : snapshot.p1.hp >= snapshot.p2.hp
        ? 'p1'
        : 'p2'
      : null;
    const showP1Marker = !directorCam.portraitSlot && snapshot.phase !== 'title' && (!isResult || winnerSlot === 'p1');
    const showP2Marker = !directorCam.portraitSlot && snapshot.phase !== 'title' && (!isResult || winnerSlot === 'p2');
    const mine = activeRoomLaunchKey ? activeRoomMySide : onlineHub ? 'p1' : 'spectator';
    const markerNames = activeRoomDuel
      ? { p1: activeRoomDuel.host.displayName, p2: activeRoomDuel.guest?.displayName }
      : onlineHub
      ? { p1: onlineHub.getPlayerDisplayName() }
      : undefined;
    hud.syncFighterMarkers(
      mine,
      showP1Marker ? projectMarker('p1', markerP1) : null,
      showP2Marker ? projectMarker('p2', markerP2) : null,
      markerNames,
    );
    hud.sync(snapshot);
  };

  rafId = requestAnimationFrame(tick);

  const cleanup = (): void => {
    if (disposed) return;
    disposed = true;
    cancelAnimationFrame(rafId);
    window.removeEventListener('resize', handleResize);
    window.removeEventListener('beforeunload', cleanup);
    document.removeEventListener('visibilitychange', handleVisibilityChange);
    document.body.classList.remove('hub-focused-mode');
    clearRoomGuestFinishTimer();
    onlineHub?.dispose();
    onlineOverlay?.dispose();
    roomCheerOverlay?.dispose();
    eyeCare?.dispose();
    eyeCare = null;
    if (reviewController) {
      reviewController.dispose();
      reviewController = null;
      delete window.__OWLAND_REVIEW__;
    }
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
