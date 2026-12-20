/** Automatic fight coverage, free-look controls and result framing. */
import * as THREE from 'three';
import { ARENA_CONFIG, CAMERA_CONFIG } from '../config/balance';
import type {
  CameraMode,
  DirectorCameraEvent,
  ImpactFrameStyle,
  MatchPhase,
  MechaId,
  MechaRenderState,
  ReadonlyVec3,
} from '../types/game';

const DEG2RAD = Math.PI / 180;


export interface ImpactFrameRequest {
  readonly style: ImpactFrameStyle;
  readonly durationSec: number;
}

export interface DirectorCameraFrameInput {
  readonly phase: MatchPhase;
  readonly introProgress: number;
  readonly p1: MechaRenderState;
  readonly p2: MechaRenderState;
  readonly arenaRadius: number;
  readonly winnerId: MechaId | null;
  readonly lastAttacker: MechaId | null;
  readonly playbackSpeed: number;
}

interface ActiveStoryboard {
  readonly event: DirectorCameraEvent;
  elapsed: number;
  side: number;
  impactShown: boolean;
}

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function damp(current: number, target: number, lambda: number, dt: number): number {
  return current + (target - current) * (1 - Math.exp(-lambda * dt));
}

function wrapAngle(a: number): number {
  let r = a % (Math.PI * 2);
  if (r > Math.PI) r -= Math.PI * 2;
  if (r < -Math.PI) r += Math.PI * 2;
  return r;
}

function dampAngle(current: number, target: number, lambda: number, dt: number): number {
  const diff = wrapAngle(target - current);
  return current + diff * (1 - Math.exp(-lambda * dt));
}

/** 获取机甲含凌空跃击高度 (airHeight) 在内的实际垂直基准 */
function getMechaVisualY(m: MechaRenderState): number {
  return m.position.y + (m.airHeight ?? 0);
}

/** 计算从 from 指向 to 的 XZ 单位轴与垂直法向 */
function computeBattleAxes(
  from: ReadonlyVec3,
  to: ReadonlyVec3,
): { dirX: number; dirZ: number; sideX: number; sideZ: number; dist: number } {
  const dx = to.x - from.x;
  const dz = to.z - from.z;
  const dist = Math.hypot(dx, dz);
  const dirX = dist > 1e-4 ? dx / dist : 1;
  const dirZ = dist > 1e-4 ? dz / dist : 0;
  const sideX = -dirZ;
  const sideZ = dirX;
  return { dirX, dirZ, sideX, sideZ, dist };
}

export class DirectorCamera {
  public readonly camera: THREE.PerspectiveCamera;

  private mode: CameraMode = CAMERA_CONFIG.defaultMode;
  private domElement: HTMLElement | null = null;

  // 当前平滑相机姿态（默认紧贴功夫侧拍）
  private readonly currentPos = new THREE.Vector3(0, 2.05, 8.8);
  private readonly currentTarget = new THREE.Vector3(0, 1.95, 0);
  private readonly desiredPos = new THREE.Vector3(0, 2.05, 8.8);
  private readonly desiredTarget = new THREE.Vector3(0, 1.95, 0);
  private currentRollRad = 0;
  private currentFov = CAMERA_CONFIG.baseFovDeg;

  // 2.35:1 电影黑边 & 冲击帧输出通道
  private letterboxRatio = 0;
  private pendingImpactFrame: ImpactFrameRequest | null = null;

  // 克制打击反馈脉冲（无切镜）
  private fovPunchDeg = 0;
  private breakZoomPunch = 0;

  // L0 180° 轴线锁定状态（绝不越轴翻转）
  private orbitAzimuth = 0;
  private stablePairAngle = Math.PI * 0.5;
  private gentleDriftPhase = 0;
  private introShot2CutApplied = false;

  // High-priority side coverage for clash, slam, counter, ultimate and KO.
  private storyboard: ActiveStoryboard | null = null;

  // 鼠标临时接管状态
  private isDragging = false;
  private lastPointerX = 0;
  private lastPointerY = 0;
  private userOverrideTimer = 0;
  private userAzimuth = 0;
  private userPitchRad = 12 * DEG2RAD;
  private userDistance = 9.5;

  // 相机震屏
  private shakeAmplitude = 0;
  private shakeTimer = 0;
  private shakeDuration = 0.001;
  private shakePhase = 0;

  // 复用临时向量（热循环零 GC）
  private readonly tmpVecA = new THREE.Vector3();
  private readonly tmpShake = new THREE.Vector3();
  private readonly tmpUp = new THREE.Vector3(0, 1, 0);
  private readonly tmpForward = new THREE.Vector3();

  // 绑定的事件监听器引用
  private readonly onPointerDownBound: (e: PointerEvent) => void;
  private readonly onPointerMoveBound: (e: PointerEvent) => void;
  private readonly onPointerUpBound: () => void;
  private readonly onWheelBound: (e: WheelEvent) => void;

  constructor(aspect = 16 / 9) {
    this.camera = new THREE.PerspectiveCamera(
      CAMERA_CONFIG.baseFovDeg,
      aspect,
      0.25,
      620,
    );
    this.camera.position.copy(this.currentPos);
    this.camera.lookAt(this.currentTarget);

    this.onPointerDownBound = (e: PointerEvent) => this.handlePointerDown(e);
    this.onPointerMoveBound = (e: PointerEvent) => this.handlePointerMove(e);
    this.onPointerUpBound = () => this.handlePointerUp();
    this.onWheelBound = (e: WheelEvent) => this.handleWheel(e);
  }

  public attachControls(domElement: HTMLElement): void {
    this.detachControls();
    this.domElement = domElement;
    domElement.addEventListener('pointerdown', this.onPointerDownBound);
    domElement.addEventListener('wheel', this.onWheelBound, { passive: false });
    if (typeof window !== 'undefined') {
      window.addEventListener('pointermove', this.onPointerMoveBound);
      window.addEventListener('pointerup', this.onPointerUpBound);
      window.addEventListener('pointercancel', this.onPointerUpBound);
      window.addEventListener('blur', this.onPointerUpBound);
    }
  }

  public detachControls(): void {
    if (this.domElement) {
      this.domElement.removeEventListener('pointerdown', this.onPointerDownBound);
      this.domElement.removeEventListener('wheel', this.onWheelBound);
      this.domElement = null;
    }
    if (typeof window !== 'undefined') {
      window.removeEventListener('pointermove', this.onPointerMoveBound);
      window.removeEventListener('pointerup', this.onPointerUpBound);
      window.removeEventListener('pointercancel', this.onPointerUpBound);
      window.removeEventListener('blur', this.onPointerUpBound);
    }
  }

  public setMode(mode: CameraMode): void {
    this.mode = mode;
    this.userOverrideTimer = 0;
    this.isDragging = false;
  }

  public getMode(): CameraMode {
    return this.mode;
  }

  public isUserOverriding(): boolean {
    return this.isDragging || this.userOverrideTimer > 0;
  }

  public getLetterboxRatio(): number {
    return this.letterboxRatio;
  }

  public consumeImpactFrame(): ImpactFrameRequest | null {
    const req = this.pendingImpactFrame;
    this.pendingImpactFrame = null;
    return req;
  }

  /** 克制重拳 FOV 冲击呼吸（42° ~ 47°） */
  public triggerHitFovPunch(amountDeg = 3.2): void {
    this.fovPunchDeg = Math.max(this.fovPunchDeg, Math.min(amountDeg, 3.8));
  }

  public resize(width: number, height: number): void {
    this.camera.aspect = Math.max(width, 1) / Math.max(height, 1);
    this.camera.updateProjectionMatrix();
  }

  public addShake(amplitude: number, duration = 0.2): void {
    if (amplitude >= this.shakeAmplitude * 0.7 || this.shakeTimer <= 0) {
      this.shakeAmplitude = Math.max(this.shakeAmplitude, amplitude);
      this.shakeDuration = Math.max(duration, 0.08);
      this.shakeTimer = Math.max(this.shakeTimer, duration);
    }
  }

  public triggerEvent(event: DirectorCameraEvent): void {
    if (event.shakeIntensity > 0) {
      this.addShake(event.shakeIntensity, Math.min(0.55, event.duration * 0.65));
    }

    // 破盾与核心碎裂不切镜、不压黑边，仅给震屏 + 平滑焦距微推
    if (event.type === 'armor_break' || event.type === 'core_shatter') {
      this.breakZoomPunch = Math.max(
        this.breakZoomPunch,
        event.type === 'core_shatter' ? 1.0 : 0.75,
      );
      return;
    }

    if (this.mode !== 'auto_cinematic' && event.priority < 4) {
      return;
    }

    if (this.storyboard && event.priority < this.storyboard.event.priority) {
      return;
    }

    this.storyboard = { event, elapsed: 0, side: 0, impactShown: false };
  }

  public reset(): void {
    this.storyboard = null;
    this.pendingImpactFrame = null;
    this.letterboxRatio = 0;
    this.fovPunchDeg = 0;
    this.breakZoomPunch = 0;
    this.shakeAmplitude = 0;
    this.shakeTimer = 0;
    this.currentRollRad = 0;
    this.currentFov = CAMERA_CONFIG.baseFovDeg;
    this.orbitAzimuth = 0;
    this.stablePairAngle = Math.PI * 0.5;
    this.gentleDriftPhase = 0;
    this.introShot2CutApplied = false;
    this.userOverrideTimer = 0;
    this.isDragging = false;
    this.currentPos.set(0, 1.45, 13.5);
    this.currentTarget.set(0, 2.0, 0);
    this.camera.fov = CAMERA_CONFIG.baseFovDeg;
    this.camera.updateProjectionMatrix();
  }

  public dispose(): void {
    this.detachControls();
  }

  // ============================================================================
  // 鼠标自由旋镜临时接管 (松开 3.5s 后平滑交还)
  // ============================================================================

  private syncUserAnglesFromCurrent(): void {
    this.tmpVecA.subVectors(this.currentPos, this.currentTarget);
    const dist = Math.max(4.8, this.tmpVecA.length());
    this.userDistance = clamp(dist, 4.8, 28);
    this.userAzimuth = Math.atan2(this.tmpVecA.x, this.tmpVecA.z);
    const horiz = Math.max(0.01, Math.hypot(this.tmpVecA.x, this.tmpVecA.z));
    this.userPitchRad = clamp(
      Math.atan2(this.tmpVecA.y, horiz),
      -4 * DEG2RAD,
      78 * DEG2RAD,
    );
  }

  private handlePointerDown(e: PointerEvent): void {
    if (e.button !== 0) return;
    if (this.storyboard && this.storyboard.event.priority < 4) {
      this.storyboard = null;
    }
    if (!this.isUserOverriding()) {
      this.syncUserAnglesFromCurrent();
    }
    this.isDragging = true;
    this.lastPointerX = e.clientX;
    this.lastPointerY = e.clientY;
    this.userOverrideTimer = CAMERA_CONFIG.freeLookReturnDelaySec;
  }

  private handlePointerMove(e: PointerEvent): void {
    if (!this.isDragging) return;
    const dx = e.clientX - this.lastPointerX;
    const dy = e.clientY - this.lastPointerY;
    this.lastPointerX = e.clientX;
    this.lastPointerY = e.clientY;

    this.userAzimuth -= dx * 0.0065;
    this.userPitchRad = clamp(
      this.userPitchRad + dy * 0.0055,
      -4 * DEG2RAD,
      78 * DEG2RAD,
    );
    this.userOverrideTimer = CAMERA_CONFIG.freeLookReturnDelaySec;
  }

  private handlePointerUp(): void {
    if (!this.isDragging) return;
    this.isDragging = false;
    this.userOverrideTimer = CAMERA_CONFIG.freeLookReturnDelaySec;
  }

  private handleWheel(e: WheelEvent): void {
    e.preventDefault();
    if (this.storyboard && this.storyboard.event.priority < 4) {
      this.storyboard = null;
    }
    if (!this.isUserOverriding()) {
      this.syncUserAnglesFromCurrent();
    }
    this.userDistance = clamp(this.userDistance + e.deltaY * 0.014, 4.8, 28.0);
    this.userOverrideTimer = CAMERA_CONFIG.freeLookReturnDelaySec;
  }

  // ============================================================================
  // 主帧更新 (始终消费 unscaledDt，保证慢动作与顿帧期间画面丝滑稳健)
  // ============================================================================

  public update(input: DirectorCameraFrameInput, unscaledDt: number): void {
    if (!Number.isFinite(unscaledDt)) return;
    const dt = Math.min(Math.max(unscaledDt, 0.0001), 0.05);

    if (!this.isDragging && this.userOverrideTimer > 0) {
      this.userOverrideTimer = Math.max(0, this.userOverrideTimer - dt);
    }

    this.fovPunchDeg = this.fovPunchDeg > 0.01 ? damp(this.fovPunchDeg, 0, 12.0, dt) : 0;
    this.breakZoomPunch =
      this.breakZoomPunch > 0.005 ? damp(this.breakZoomPunch, 0, 4.5, dt) : 0;

    let desiredRoll = 0;
    let desiredFov = CAMERA_CONFIG.baseFovDeg;
    let desiredLetterbox = 0;
    let posLambda = 6.5;
    let targetLambda = 10.0;
    let hardCutThisFrame = false;

    const p1Pos = input.p1.position;
    const p2Pos = input.p2.position;
    const midX = (p1Pos.x + p2Pos.x) * 0.5;
    const midZ = (p1Pos.z + p2Pos.z) * 0.5;

    // 死守 180° 轴线低通追踪：仅当双机拉开足够距离时缓慢随轴微调，绝不越轴翻转！
    const sepX = p2Pos.x - p1Pos.x;
    const sepZ = p2Pos.z - p1Pos.z;
    const sepDist = Math.hypot(sepX, sepZ);
    if (sepDist > 2.0) {
      const rawPairAngle = Math.atan2(sepX, sepZ);
      const trackSpeed = 1.35 * clamp((sepDist - 1.8) / 3.8, 0.15, 1.0);
      this.stablePairAngle = dampAngle(this.stablePairAngle, rawPairAngle, trackSpeed, dt);
    }

    if (this.isUserOverriding()) {
      this.desiredTarget.set(midX, 2.0, midZ);
      const cosP = Math.cos(this.userPitchRad);
      const sinP = Math.sin(this.userPitchRad);
      this.desiredPos.set(
        this.desiredTarget.x + Math.sin(this.userAzimuth) * cosP * this.userDistance,
        this.desiredTarget.y + sinP * this.userDistance,
        this.desiredTarget.z + Math.cos(this.userAzimuth) * cosP * this.userDistance,
      );
      posLambda = 14;
      targetLambda = 14;
      this.orbitAzimuth = this.userAzimuth;
    } else if (input.phase === 'title') {
      this.storyboard = null;
      this.orbitAzimuth = wrapAngle(this.orbitAzimuth + 4.8 * DEG2RAD * dt);
      const dist = 9.6;
      const pitch = 6 * DEG2RAD;
      this.desiredTarget.set(0, 2.05, 0);
      this.desiredPos.set(
        Math.sin(this.orbitAzimuth) * Math.cos(pitch) * dist,
        2.05 + Math.sin(pitch) * dist,
        Math.cos(this.orbitAzimuth) * Math.cos(pitch) * dist,
      );
      desiredFov = 41;
      posLambda = 4.5;
      targetLambda = 5.5;
      this.introShot2CutApplied = false;
    } else if (input.phase === 'intro') {
      const introSec = clamp(input.introProgress, 0, 1) * 2.4;
      if (introSec < 1.05) {
        const t = clamp(introSec / 1.05, 0, 1);
        const avgY = (p1Pos.y + p2Pos.y) * 0.5;
        const lookY = avgY > 0.5 ? lerp(14.5, 2.1, t * t) : 2.1;
        this.desiredPos.set(0, 1.45, 13.2);
        this.desiredTarget.set(0, lookY, 0);
        desiredFov = lerp(48, 42, t);
        desiredLetterbox = 1.0;
        if (introSec < 0.06 && !this.introShot2CutApplied) {
          hardCutThisFrame = true;
        }
        posLambda = 16;
        targetLambda = 18;
      } else {
        // 平滑过渡到 L0 近身功夫横向侧拍轴线，零跳切无缝开打！
        const t = clamp((introSec - 1.05) / 1.35, 0, 1);
        const az = lerp(-0.14, 0.0, t);
        this.orbitAzimuth = az;
        this.stablePairAngle = Math.PI * 0.5;
        this.desiredPos.set(
          Math.sin(az) * lerp(9.8, 8.2, t),
          lerp(1.85, 2.05, t),
          Math.cos(az) * lerp(9.8, 8.2, t),
        );
        this.desiredTarget.set(0, 1.95, 0);
        desiredFov = lerp(41, 43.5, t);
        const remain = 2.4 - introSec;
        desiredLetterbox = remain <= 0.32 ? clamp(remain / 0.32, 0, 1) : 1.0;
        if (!this.introShot2CutApplied) {
          this.introShot2CutApplied = true;
          hardCutThisFrame = true;
        }
        posLambda = 7.5;
        targetLambda = 10.0;
      }
    } else if (input.phase === 'result' && input.winnerId) {
      const winner = input.winnerId === 'valkyrie' ? input.p1 : input.p2;
      const firstFrame = this.storyboard !== null;
      this.storyboard = null;
      if (firstFrame) this.orbitAzimuth = winner.yaw + 0.42;
      this.orbitAzimuth = wrapAngle(this.orbitAzimuth + 4.0 * DEG2RAD * dt);
      desiredFov = 40;
      const dist = this.fitDistance(2.15, 2.8, desiredFov, 1);
      const dx = Math.sin(this.orbitAzimuth);
      const dz = Math.cos(this.orbitAzimuth);
      // Winner on the left, space for the scorecard on the right.
      const lateral = dist * Math.tan(desiredFov * DEG2RAD / 2) * this.camera.aspect * 0.34;
      this.desiredTarget.set(winner.position.x + dz * lateral, getMechaVisualY(winner) + 1.95,
        winner.position.z - dx * lateral);
      this.desiredPos.copy(this.desiredTarget);
      this.desiredPos.x += dx * dist;
      this.desiredPos.z += dz * dist;
      this.desiredPos.y -= 0.35;
      hardCutThisFrame = firstFrame;
    } else if (this.storyboard) {
      const shot = this.storyboard;
      const event = shot.event;
      const hero = event.focusUnit === 'valkyrie' ? input.p1 : input.p2;
      const opponent = event.focusUnit === 'valkyrie' ? input.p2 : input.p1;
      const charging = event.type === 'ult_startup' && hero.action === 'ult_startup';
      const striking = event.type === 'ult_startup' && hero.action === 'ult_active';
      const duration = event.type === 'aerial_slam' ? 0.7 : event.duration;
      desiredLetterbox = event.type === 'ko' || event.type === 'ult_startup' ? 1 : 0.45;
      if (!charging && !striking && event.type !== 'ko') {
        desiredLetterbox *= clamp((duration - shot.elapsed) / 0.24, 0, 1);
      }
      desiredFov = event.type === 'ult_startup' && hero.id === 'ronin' ? 40 : charging ? 38 : 44;
      this.frameFight(shot, hero, opponent, desiredFov, desiredLetterbox, charging);
      // Track the live pair directly, including rushes and changes of elevation.
      hardCutThisFrame = true;
      if (!shot.impactShown && (event.type === 'ko' || striking && !hero.isSlashActive)) {
        shot.impactShown = true;
        this.pendingImpactFrame = {
          style: event.type === 'ko' ? 'crimson_flash' : hero.id === 'ronin' ? 'gold_black' : 'bw_invert',
          durationSec: 0.033,
        };
      }
      shot.elapsed += dt * input.playbackSpeed;
      if (event.type !== 'ko' && !charging && !striking && shot.elapsed >= duration) {
        this.storyboard = null;
        this.stablePairAngle = this.orbitAzimuth + Math.PI / 2;
      }
    } else if (this.mode === 'orbital') {
      this.orbitAzimuth = wrapAngle(this.orbitAzimuth + 10 * DEG2RAD * dt);
      const dist = clamp(input.arenaRadius * 1.12, 12, 19);
      const pitch = 28 * DEG2RAD;
      this.desiredTarget.set(midX * 0.4, 1.6, midZ * 0.4);
      this.desiredPos.set(
        this.desiredTarget.x + Math.sin(this.orbitAzimuth) * Math.cos(pitch) * dist,
        this.desiredTarget.y + Math.sin(pitch) * dist,
        this.desiredTarget.z + Math.cos(this.orbitAzimuth) * Math.cos(pitch) * dist,
      );
      posLambda = 5.0;
      targetLambda = 6.5;
    } else if (this.mode === 'follow_p1' || this.mode === 'follow_p2') {
      const self = this.mode === 'follow_p1' ? input.p1 : input.p2;
      const enemy = this.mode === 'follow_p1' ? input.p2 : input.p1;
      const toEnemyYaw = Math.atan2(
        enemy.position.x - self.position.x,
        enemy.position.z - self.position.z,
      );
      const camYaw = toEnemyYaw + Math.PI + 0.34;
      this.orbitAzimuth = dampAngle(this.orbitAzimuth, camYaw, 6.5, dt);
      const followDist = 6.2;
      const followHeight = 2.25;
      this.desiredTarget.set(
        self.position.x + Math.sin(toEnemyYaw) * 3.8,
        getMechaVisualY(self) + 2.0,
        self.position.z + Math.cos(toEnemyYaw) * 3.8,
      );
      this.desiredPos.set(
        self.position.x + Math.sin(this.orbitAzimuth) * followDist,
        getMechaVisualY(self) + followHeight,
        self.position.z + Math.cos(this.orbitAzimuth) * followDist,
      );
      desiredFov = self.isDashing ? 47 : 44;
      posLambda = 8.5;
      targetLambda = 11.0;
    } else {
      // 主镜 (75% 时间) — 近身横向功夫侧拍（Y = 1.75 ~ 2.45m / dist = 6.2 ~ 9.2m / 死守 180° 轴线）
      const l0Res = this.computeKungFuSideShotL0(input, dt, sepDist);
      desiredFov = l0Res.fovDeg;
      posLambda = l0Res.posLambda;
      targetLambda = l0Res.targetLambda;
    }

    // The platform has no solid perimeter wall. A radial clamp here would push
    // an outside camera into the actors during an outer-ring shot.
    if (!hardCutThisFrame && input.phase !== 'result') {
      this.applySafetyConstraints(this.desiredPos, input.arenaRadius);
    }

    const finalDesiredFov = clamp(desiredFov + this.fovPunchDeg, 30, 54);

    if (hardCutThisFrame) {
      this.currentPos.copy(this.desiredPos);
      this.currentTarget.copy(this.desiredTarget);
      this.currentFov = finalDesiredFov;
      this.currentRollRad = desiredRoll;
    } else {
      const posAlpha = 1 - Math.exp(-posLambda * dt);
      const tgtAlpha = 1 - Math.exp(-targetLambda * dt);
      this.currentPos.lerp(this.desiredPos, posAlpha);
      this.currentTarget.lerp(this.desiredTarget, tgtAlpha);
      this.currentRollRad = damp(this.currentRollRad, desiredRoll, 10.0, dt);
      this.currentFov = damp(this.currentFov, finalDesiredFov, 9.0, dt);
    }

    this.letterboxRatio = damp(this.letterboxRatio, clamp(desiredLetterbox, 0, 1), 14.0, dt);
    if (this.letterboxRatio < 0.004 && desiredLetterbox === 0) {
      this.letterboxRatio = 0;
    }

    if (Math.abs(this.camera.fov - this.currentFov) > 0.02) {
      this.camera.fov = this.currentFov;
      this.camera.updateProjectionMatrix();
    }

    this.computeShakeOffset(dt);
    this.camera.position.copy(this.currentPos).add(this.tmpShake);
    if (this.camera.position.y < CAMERA_CONFIG.minHeightY) {
      this.camera.position.y = CAMERA_CONFIG.minHeightY;
    }

    this.tmpUp.set(0, 1, 0);
    if (Math.abs(this.currentRollRad) > 0.0005) {
      this.tmpForward.subVectors(this.currentTarget, this.camera.position);
      if (this.tmpForward.lengthSq() > 1e-6) {
        this.tmpForward.normalize();
        this.tmpUp.applyAxisAngle(this.tmpForward, this.currentRollRad);
      }
    }
    this.camera.up.copy(this.tmpUp);
    this.camera.lookAt(this.currentTarget);
  }

  // ============================================================================
  // L0 主镜：参考片同款近身横向功夫侧拍（Y = 1.75 ~ 2.45m, dist = 6.2 ~ 9.2m）
  // ============================================================================

  private computeKungFuSideShotL0(
    input: DirectorCameraFrameInput,
    dt: number,
    sepDist: number,
  ): { fovDeg: number; posLambda: number; targetLambda: number } {
    const p1 = input.p1;
    const p2 = input.p2;

    // 焦点居中并略向进攻方偏置 6%，确保双机拳脚肌肉与火星在屏幕正中清晰可见
    let p1Weight = 0.5;
    if (input.lastAttacker === 'valkyrie') p1Weight = 0.54;
    else if (input.lastAttacker === 'ronin') p1Weight = 0.46;

    const p1Air = p1.airHeight ?? 0;
    const p2Air = p2.airHeight ?? 0;
    const maxAir = Math.max(p1Air, p2Air);

    const midX = p1.position.x * p1Weight + p2.position.x * (1 - p1Weight);
    const midY = (p1.position.y + p2.position.y) * 0.5 + 1.9 + maxAir * 0.42;
    const midZ = p1.position.z * p1Weight + p2.position.z * (1 - p1Weight);
    this.desiredTarget.set(midX, midY, midZ);

    // 死守 180° 轴线绝不越轴：仅做极克制的 ±8° 呼吸摆动
    this.gentleDriftPhase += dt * 0.19;
    const gentleOffsetRad = Math.sin(this.gentleDriftPhase) * 8.5 * DEG2RAD;
    const wideAzimuth = this.stablePairAngle - Math.PI * 0.5;
    const closeWeight = 1 - THREE.MathUtils.smoothstep(sepDist, 3.0, 6.0);
    let sideAzimuth = wideAzimuth;
    if (closeWeight > 0 && sepDist > 0.25) {
      // At punching range the circling fighters can turn faster than the wide-shot axis.
      // Choose the broadside nearest the current view so exchanging places preserves screen direction.
      sideAzimuth = Math.atan2(p2.position.x - p1.position.x, p2.position.z - p1.position.z) - Math.PI * 0.5;
      if (Math.cos(sideAzimuth - this.orbitAzimuth) < 0) sideAzimuth += Math.PI;
    }
    const idealAzimuth = wideAzimuth + wrapAngle(sideAzimuth - wideAzimuth) * closeWeight + gentleOffsetRad;
    this.orbitAzimuth = dampAngle(this.orbitAzimuth, idealAzimuth, lerp(2.6, 4.5, closeWeight), dt);

    // 核心距离 6.2 ~ 9.2m：贴身对拳时极近 (~6.4m)，轰飞犁地滑行时顺滑微拉远 (~8.8~9.2m)
    const sepT = clamp((sepDist - 2.6) / 8.2, 0, 1);
    const baseDist = lerp(6.2, 9.2, sepT);
    // Include the knocked-back fighter's width and the travel during the camera's position damping.
    const openingSpeed = sepDist > 0.01 ? Math.max(0, (
      (p2.position.x - p1.position.x) * (p2.velocity.x - p1.velocity.x) +
      (p2.position.z - p1.position.z) * (p2.velocity.z - p1.velocity.z)
    ) / sepDist) : 0;
    const halfWidth = (sepDist + Math.min(openingSpeed * 0.16, 2.5)) * 0.5 + 0.85;
    const camDist = Math.max(clamp(baseDist * (1 - this.breakZoomPunch * 0.1), 6.0, 9.4),
      this.fitDistance(0, halfWidth, 43.2, 0));

    // 高度 Y = 1.75 ~ 2.45m（平视略低英雄视角，凌空跃击时微微仰跟）
    const baseCamY = lerp(1.82, 2.38, sepT) + maxAir * 0.14;
    const camY = clamp(baseCamY, 1.75, 2.55);

    this.desiredPos.set(
      midX + Math.sin(this.orbitAzimuth) * camDist,
      camY,
      midZ + Math.cos(this.orbitAzimuth) * camDist,
    );

    // 紧致平滑 FOV 呼吸（42° ~ 47°）
    const eitherDashing = p1.isDashing || p2.isDashing;
    const eitherSkidding = p1.action === 'skid_knockback' || p2.action === 'skid_knockback';
    let fovDeg = 43.2;
    if (eitherDashing) fovDeg = 45.8;
    else if (eitherSkidding) fovDeg = 44.8;
    fovDeg -= this.breakZoomPunch * 1.8;

    return {
      fovDeg: clamp(fovDeg, 42.0, 46.5),
      posLambda: eitherDashing ? 8.2 : 6.4,
      targetLambda: 10.5,
    };
  }

  // ============================================================================
  // Fit the body envelope inside the unobscured frame. CSS uses the same
  // 2.35 aspect crop, capped at 16% per edge on narrow screens.
  private fitDistance(halfHeight: number, halfWidth: number, fov: number, bars: number): number {
    const aspect = this.camera.aspect;
    const barFraction = clamp((1 - aspect / 2.35) * 0.5, 0, 0.16);
    const clearHeight = 1 - 2 * barFraction * Math.max(this.letterboxRatio, bars);
    const tanHalf = Math.tan(fov * DEG2RAD * 0.5);
    return 1.2 + Math.max(halfHeight / (tanHalf * clearHeight * 0.70),
      halfWidth / (tanHalf * aspect * 0.70));
  }

  private frameFight(shot: ActiveStoryboard, hero: MechaRenderState, other: MechaRenderState,
    fov: number, bars: number, charging: boolean): void {
    const axes = computeBattleAxes(hero.position, other.position);
    // Ronin coils his right fist behind his hip. Hold its side through the hit
    // so the opponent's guard and Ronin's torso don't hide the loaded arm.
    const roninUltimate = shot.event.type === 'ult_startup' && hero.id === 'ronin';
    if (shot.side === 0) {
      const previousSide = axes.sideX * Math.sin(this.orbitAzimuth) + axes.sideZ * Math.cos(this.orbitAzimuth);
      // Both ultimates use the right fist. The previous caster's camera side
      // must not choose the next caster's blind side after their roles swap.
      shot.side = shot.event.type === 'ult_startup' ? 1 : previousSide < 0 ? -1 : 1;
    }
    const angle = (roninUltimate ? 125 : charging ? 62 : shot.event.type === 'ult_startup' ? 75 : 88) * DEG2RAD;
    const dx = axes.sideX * shot.side * Math.sin(angle) + axes.dirX * Math.cos(angle);
    const dz = axes.sideZ * shot.side * Math.sin(angle) + axes.dirZ * Math.cos(angle);
    const heroY = getMechaVisualY(hero);
    const otherY = getMechaVisualY(other);
    const weight = charging && !roninUltimate ? 0.58 : 0.5;
    const collapse = shot.event.type === 'ko';
    // Allow additional space for the extended legs as a clash releases.
    const bodyHalfHeight = collapse || shot.event.type === 'fist_clash' ? 2.65 : 2.25;
    const halfHeight = bodyHalfHeight + 0.5 * Math.abs(heroY - otherY);
    const reach = axes.dist * weight;
    const distance = this.fitDistance(halfHeight, 1.6 + reach, fov, bars) + reach * Math.abs(Math.cos(angle));
    this.desiredTarget.set(lerp(other.position.x, hero.position.x, weight),
      (collapse ? 1.65 : 2.25) + (otherY + heroY) * 0.5, lerp(other.position.z, hero.position.z, weight));
    this.desiredPos.copy(this.desiredTarget);
    this.desiredPos.x += dx * distance;
    this.desiredPos.z += dz * distance;
    this.desiredPos.y += roninUltimate ? distance * Math.tan(16 * DEG2RAD) : -0.38;
    this.orbitAzimuth = Math.atan2(dx, dz);
  }

  private applySafetyConstraints(pos: THREE.Vector3, arenaRadius: number): void {
    pos.y = Math.max(CAMERA_CONFIG.minHeightY, pos.y);
    if (pos.y >= ARENA_CONFIG.wallHeight + 1.2) return;
    const maxR = Math.max(5.5, arenaRadius + 2.2);
    const radius = Math.hypot(pos.x, pos.z);
    if (radius > maxR) {
      pos.x *= maxR / radius;
      pos.z *= maxR / radius;
    }
  }

  private computeShakeOffset(dt: number): void {
    if (this.shakeTimer <= 0 || this.shakeAmplitude <= 0.001) {
      this.tmpShake.set(0, 0, 0);
      this.shakeAmplitude = 0;
      return;
    }

    this.shakeTimer = Math.max(0, this.shakeTimer - dt);
    this.shakePhase += dt * 58;
    const decay = this.shakeTimer / Math.max(0.01, this.shakeDuration);
    const mag = this.shakeAmplitude * decay * decay;

    this.tmpShake.set(
      (Math.sin(this.shakePhase * 1.13) + Math.cos(this.shakePhase * 2.31)) * 0.5 * mag,
      (Math.cos(this.shakePhase * 1.67) + Math.sin(this.shakePhase * 2.89)) * 0.35 * mag,
      (Math.sin(this.shakePhase * 1.91) - Math.cos(this.shakePhase * 1.37)) * 0.5 * mag,
    );

    if (this.shakeTimer <= 0) {
      this.shakeAmplitude = 0;
    }
  }
}
