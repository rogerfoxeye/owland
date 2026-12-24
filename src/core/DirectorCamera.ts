/**
 * 自动观战按双机躯干包围盒构图，蓄力时单人取景，结算时转至胜方正面。
 * 保留 auto_cinematic 标识以兼容已有控制接口。环绕和跟随需要手动选择。
 */

import * as THREE from 'three';
import { getSkillDef } from '../config/skills';
import { MECHA_REGISTRY, getMechaDef } from '../config/mechas';
import { CAMERA_CONFIG, MATCH_CONFIG } from '../config/balance';
import type {
  CameraMode,
  DirectorCameraEvent,
  DirectorCameraEventType,
  DirectorCameraFrameInput,
  ImpactFrameStyle,
  MatchSlot,
  MechaId,
  MechaRenderState,
  ReadonlyVec3,
} from '../types/game';
import type { UltDirectorPresetId } from '../types/registry';

export type { DirectorCameraFrameInput } from '../types/game';

const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;

// ============================================================================
// 唯一统一黄金参数常量（全链路基于真实壁钟 unscaledDt）
// ============================================================================

const BASE_FOV_DEG = 41.0;
const L0_FOV_MIN_DEG = 39.5;
const L0_FOV_MAX_DEG = 42.0;
const EVENT_FOV_MIN_DEG = 37.0;
const EVENT_FOV_MAX_DEG = 43.0;
const ULT_PORTRAIT_FOV_MIN_DEG = 31.5;
const ULT_MAX_FOV_DEG = 56.0;
const ULT_MIN_HEIGHT_Y = 0.72;
const ULT_MAX_HEIGHT_Y = 3.80;
const L0_FOV_MAX_RATE_DEG = 10.0;
const EVENT_FOV_MAX_RATE_DEG = 12.0;
const ULT_FOV_MAX_RATE_DEG = 54.0;

const ARENA_FOV_DEG = 30;
const IMPACT_DISTANCE_SCALE = 1.06;
const L0_DIST_MIN = 13.5;
const L0_DIST_MAX = 16.5;
const L0_Y_MIN = 1.75;
const L0_Y_MAX = 2.05;
const CORNER_Y_MAX = 2.60;
const CORNER_MIN_DIST = 6.8;

const TARGET_DEADZONE_INNER = 0.55;
const TARGET_DEADZONE_OUTER = 0.90;
const TARGET_LAMBDA = 4.2;
const POS_LAMBDA_L0 = 3.2;
const MAX_LINEAR_SPEED_STEADY = 7.5;
const MAX_LINEAR_SPEED_BUFFER = 9.5;

const AXIS_FREEZE_DIST = 3.2;
const AXIS_FLIP_POLARITY_RAD = 105 * DEG2RAD;
const AXIS_DEADZONE_RAD = 24 * DEG2RAD;
const MAX_AXIS_SLEW_RAD_PER_SEC = 18 * DEG2RAD;
const MAX_EVENT_YAW_RAD_PER_SEC = 22 * DEG2RAD;
const MAX_FOLLOW_YAW_RAD_PER_SEC = 36 * DEG2RAD;
const MAX_L0_RAIL_SLIDE_RAD_PER_SEC = 16 * DEG2RAD;
const MAX_RAIL_SLIDE_RAD_PER_SEC = 22 * DEG2RAD;
const ORBITAL_SPEED_RAD_PER_SEC = 6.0 * DEG2RAD;
const FREE_RETURN_POS_LAMBDA = 3.2;

const RAIL_SOFT_RADIUS = 15.6;
const RAIL_TARGET_RADIUS = 17.32;
const RAIL_HARD_RADIUS = 17.5;
const HIGH_ALTITUDE_MIN_Y = 6.5;

const MIN_MASTER_HOLD_SEC = 3.2;
const GLOBAL_CUT_COOLDOWN_SEC = 7.0;
const MAX_MATCH_STORYBOARDS = 7;

const SHAKE_MIN_INTERVAL_SEC = 0.22;
const SHAKE_MIN_DURATION_SEC = 0.08;
const SHAKE_MAX_AMPLITUDE = 0.17;
const SHAKE_MAX_DURATION_SEC = 0.15;
const SHAKE_MAX_ANGLE_TAN = Math.tan(1.65 * DEG2RAD);
const SHAKE_NORM_FACTOR = 3.147;
const SHAKE_DECAY_EXP = 3.2;

// v5.6 鸣潮 / 原神级 3 拍分机体大招演出时轴（0.58 + 0.89 + 0.18 = 1.65s 蓄力 + 0.22 + 0.65 = 0.87s 释放）
const ULT_BEAT1_DUR = 0.58;
const ULT_BEAT2_DUR = 0.89;
const ULT_BEAT3_VAC_DUR = 0.18;
const ULT_FREEZE_TOTAL_DUR = ULT_BEAT1_DUR + ULT_BEAT2_DUR + ULT_BEAT3_VAC_DUR; // 1.65s
const ULT_STAGE_C_DUR = 0.22;
const ULT_STAGE_D_DUR = 0.65;
const ULT_POST_FREEZE_TOTAL_DUR = ULT_STAGE_C_DUR + ULT_STAGE_D_DUR; // 0.87s

/** 扩展大招镜头事件可选字段（不修改 src/types/game.ts 保持向后兼容） */
export type DirectorCameraEventInput = DirectorCameraEvent & {
  readonly heroYaw?: number;
  readonly heroMechaId?: string;
};

interface UltDirectorProfile {
  readonly beat1: {
    readonly yawStartDeg: number;
    readonly yawEndDeg: number;
    readonly distStart: number;
    readonly distEnd: number;
    readonly camYStart: number;
    readonly camYEnd: number;
    readonly targetYStart: number;
    readonly targetYEnd: number;
    readonly fovStart: number;
    readonly fovEnd: number;
    readonly rollStartDeg: number;
    readonly rollEndDeg: number;
  };
  readonly beat2: {
    readonly yawEndDeg: number;
    readonly distEnd: number;
    readonly camYEnd: number;
    readonly targetYEnd: number;
    readonly fovStart: number;
    readonly fovEnd: number;
    readonly rollEndDeg: number;
    /** 幻影双切瞬跳配置（相对 Beat 2 归一化时间 [0, 1]） */
    readonly snapCutAtT?: number;
    readonly snapCutYawDeg?: number;
    readonly snapCutRollDeg?: number;
    readonly snapCutDist?: number;
    readonly snapCutCamY?: number;
    readonly snapCutTargetY?: number;
    readonly snapCutFov?: number;
  };
  readonly beat3: {
    readonly distDelta: number;
    readonly fovDelta: number;
  };
  readonly release: {
    readonly yawOffsetDeg: number;
    readonly camY: number;
    readonly distMin: number;
    readonly distMax: number;
    readonly fovStart: number;
    readonly fovPeak: number;
    readonly impactRollDeg: number;
  };
}

const ULT_DIRECTOR_PROFILES: Readonly<Record<UltDirectorPresetId, UltDirectorProfile>> = {
  // 圣洁低机位仰拍锁面甲 -> 展翼左至右大弧线拉升全剪影 (+7° -> -4°)
  striker_wings: {
    beat1: {
      yawStartDeg: -24,
      yawEndDeg: -14,
      distStart: 4.55,
      distEnd: 4.32,
      camYStart: 1.48,
      camYEnd: 1.54,
      targetYStart: 2.82,
      targetYEnd: 2.88,
      fovStart: 38.0,
      fovEnd: 35.5,
      rollStartDeg: 7.0,
      rollEndDeg: 5.0,
    },
    beat2: {
      yawEndDeg: 54,
      distEnd: 6.75,
      camYEnd: 2.45,
      targetYEnd: 2.18,
      fovStart: 38.0,
      fovEnd: 45.0,
      rollEndDeg: -4.0,
    },
    beat3: { distDelta: -0.26, fovDelta: -1.4 },
    release: {
      yawOffsetDeg: 32,
      camY: 1.48,
      distMin: 8.2,
      distMax: 9.6,
      fovStart: 48.0,
      fovPeak: 54.0,
      impactRollDeg: -4.0,
    },
  },
  // 剃刀超低侧视角掠过出鞘刀锋 -> 逆向居合全弧扫镜 (-8° -> +3°)
  samurai_eclipse: {
    beat1: {
      yawStartDeg: 34,
      yawEndDeg: 20,
      distStart: 4.65,
      distEnd: 4.38,
      camYStart: 1.32,
      camYEnd: 1.36,
      targetYStart: 2.68,
      targetYEnd: 2.72,
      fovStart: 38.0,
      fovEnd: 35.5,
      rollStartDeg: -8.0,
      rollEndDeg: -5.5,
    },
    beat2: {
      yawEndDeg: -46,
      distEnd: 6.65,
      camYEnd: 1.62,
      targetYEnd: 2.04,
      fovStart: 38.5,
      fovEnd: 44.5,
      rollEndDeg: 3.0,
    },
    beat3: { distDelta: -0.24, fovDelta: -1.2 },
    release: {
      yawOffsetDeg: -34,
      camY: 1.36,
      distMin: 8.1,
      distMax: 9.6,
      fovStart: 48.0,
      fovPeak: 54.0,
      impactRollDeg: 3.8,
    },
  },
  // 极低虫眼仰视压迫感 (camY = 0.95m) -> 沉重慢推拉远接巨锤撼地 (+5° -> 0°)
  siege_bunker: {
    beat1: {
      yawStartDeg: -18,
      yawEndDeg: -10,
      distStart: 4.90,
      distEnd: 4.55,
      camYStart: 0.95,
      camYEnd: 0.98,
      targetYStart: 2.95,
      targetYEnd: 2.95,
      fovStart: 38.0,
      fovEnd: 35.5,
      rollStartDeg: 5.0,
      rollEndDeg: 3.5,
    },
    beat2: {
      yawEndDeg: 42,
      distEnd: 7.15,
      camYEnd: 1.48,
      targetYEnd: 2.20,
      fovStart: 39.0,
      fovEnd: 46.0,
      rollEndDeg: 0.0,
    },
    beat3: { distDelta: -0.32, fovDelta: -1.6 },
    release: {
      yawOffsetDeg: 28,
      camY: 1.24,
      distMin: 8.4,
      distMax: 9.8,
      fovStart: 48.0,
      fovPeak: 54.0,
      impactRollDeg: 3.5,
    },
  },
  // 凌厉双切荷兰角瞬跳 (+48° roll -10° -> mid-beat 硬切 -52° roll +9°) -> 零闪甩镜
  mirage_blitz: {
    beat1: {
      yawStartDeg: 48,
      yawEndDeg: 44,
      distStart: 4.45,
      distEnd: 4.30,
      camYStart: 1.38,
      camYEnd: 1.42,
      targetYStart: 2.65,
      targetYEnd: 2.68,
      fovStart: 38.0,
      fovEnd: 35.0,
      rollStartDeg: -10.0,
      rollEndDeg: -10.0,
    },
    beat2: {
      yawEndDeg: -52,
      distEnd: 6.55,
      camYEnd: 2.02,
      targetYEnd: 2.05,
      fovStart: 42.0,
      fovEnd: 45.5,
      rollEndDeg: 9.0,
      snapCutAtT: 0.36,
      snapCutYawDeg: -52,
      snapCutRollDeg: 9.0,
      snapCutDist: 6.05,
      snapCutCamY: 1.72,
      snapCutTargetY: 2.05,
      snapCutFov: 43.0,
    },
    beat3: { distDelta: -0.22, fovDelta: -1.4 },
    release: {
      yawOffsetDeg: -38,
      camY: 1.42,
      distMin: 8.0,
      distMax: 9.5,
      fovStart: 48.5,
      fovPeak: 54.0,
      impactRollDeg: -4.2,
    },
  },
  // 齐天立棍仰拍：贴地疾掠凤翅双翎与横棍 -> 高抛环绕祥云光环 (+6° -> -5°)
  wukong_pillar: {
    beat1: {
      yawStartDeg: -32,
      yawEndDeg: -16,
      distStart: 4.75,
      distEnd: 4.40,
      camYStart: 1.28,
      camYEnd: 1.44,
      targetYStart: 2.75,
      targetYEnd: 2.95,
      fovStart: 38.5,
      fovEnd: 35.5,
      rollStartDeg: 6.5,
      rollEndDeg: 4.0,
    },
    beat2: {
      yawEndDeg: 58,
      distEnd: 7.05,
      camYEnd: 2.65,
      targetYEnd: 2.25,
      fovStart: 39.0,
      fovEnd: 46.0,
      rollEndDeg: -5.0,
    },
    beat3: { distDelta: -0.28, fovDelta: -1.5 },
    release: {
      yawOffsetDeg: 34,
      camY: 1.56,
      distMin: 8.3,
      distMax: 9.8,
      fovStart: 48.0,
      fovPeak: 54.0,
      impactRollDeg: -4.2,
    },
  },
  // 霜穹骑枪纵深锁枪尖 -> 冰晶棱冠平推肃杀冲锋 (-4° -> +2°)
  glacier_joust: {
    beat1: {
      yawStartDeg: 26,
      yawEndDeg: 14,
      distStart: 4.85,
      distEnd: 4.45,
      camYStart: 1.55,
      camYEnd: 1.58,
      targetYStart: 2.86,
      targetYEnd: 2.88,
      fovStart: 37.5,
      fovEnd: 34.5,
      rollStartDeg: -4.5,
      rollEndDeg: -2.0,
    },
    beat2: {
      yawEndDeg: -48,
      distEnd: 6.95,
      camYEnd: 1.85,
      targetYEnd: 2.15,
      fovStart: 38.5,
      fovEnd: 45.0,
      rollEndDeg: 2.5,
    },
    beat3: { distDelta: -0.30, fovDelta: -1.6 },
    release: {
      yawOffsetDeg: -30,
      camY: 1.46,
      distMin: 8.4,
      distMax: 9.9,
      fovStart: 47.5,
      fovPeak: 53.5,
      impactRollDeg: 3.0,
    },
  },
  // 绯冥血月极倾荷兰角俯仰掠过死神长镰与四蛛翼 -> 硬切逆扫 (-9° -> +8°)
  reaper_moon: {
    beat1: {
      yawStartDeg: -44,
      yawEndDeg: -34,
      distStart: 4.65,
      distEnd: 4.35,
      camYStart: 1.35,
      camYEnd: 1.48,
      targetYStart: 2.72,
      targetYEnd: 2.80,
      fovStart: 38.5,
      fovEnd: 35.2,
      rollStartDeg: -9.0,
      rollEndDeg: -7.5,
    },
    beat2: {
      yawEndDeg: 50,
      distEnd: 6.85,
      camYEnd: 2.18,
      targetYEnd: 2.10,
      fovStart: 41.0,
      fovEnd: 46.0,
      rollEndDeg: 8.0,
      snapCutAtT: 0.40,
      snapCutYawDeg: 48,
      snapCutRollDeg: 8.0,
      snapCutDist: 6.25,
      snapCutCamY: 1.92,
      snapCutTargetY: 2.12,
      snapCutFov: 42.5,
    },
    beat3: { distDelta: -0.25, fovDelta: -1.4 },
    release: {
      yawOffsetDeg: 36,
      camY: 1.45,
      distMin: 8.2,
      distMax: 9.7,
      fovStart: 48.5,
      fovPeak: 54.0,
      impactRollDeg: -4.5,
    },
  },
  // 雷狱金刚超低震慑仰拍五面雷鼓大轮 -> 沉稳外拉俯冲雷锤 (+6° -> -2°)
  raijin_storm: {
    beat1: {
      yawStartDeg: 22,
      yawEndDeg: 10,
      distStart: 4.88,
      distEnd: 4.52,
      camYStart: 1.02,
      camYEnd: 1.08,
      targetYStart: 2.88,
      targetYEnd: 2.94,
      fovStart: 38.5,
      fovEnd: 35.5,
      rollStartDeg: 6.0,
      rollEndDeg: 3.5,
    },
    beat2: {
      yawEndDeg: -44,
      distEnd: 7.20,
      camYEnd: 1.65,
      targetYEnd: 2.22,
      fovStart: 39.5,
      fovEnd: 46.5,
      rollEndDeg: -2.0,
    },
    beat3: { distDelta: -0.30, fovDelta: -1.5 },
    release: {
      yawOffsetDeg: -28,
      camY: 1.32,
      distMin: 8.4,
      distMax: 9.8,
      fovStart: 48.0,
      fovPeak: 54.0,
      impactRollDeg: 3.8,
    },
  },
};

export function resolveUltDirectorProfile(mechaId: string): UltDirectorProfile {
  const preset = MECHA_REGISTRY[mechaId]?.cameraProfile?.ultDirectorPreset;
  if (preset && ULT_DIRECTOR_PROFILES[preset]) {
    return ULT_DIRECTOR_PROFILES[preset];
  }
  return ULT_DIRECTOR_PROFILES.striker_wings;
}

export interface ImpactFrameRequest {
  readonly style: ImpactFrameStyle;
  readonly durationSec: number;
  readonly accentHex?: number;
  readonly angleRad?: number;
}

export interface DirectorCameraTelemetry {
  readonly masterAxisAzimuthDeg: number;
  readonly axisSideSign: 1 | -1;
  readonly lastFrameYawSpeedDeg: number;
  readonly lastFramePitchSpeedDeg: number;
  readonly lastFrameLinearSpeed: number;
  readonly lastFrameFovRateDeg: number;
  readonly lastFrameShakeMag: number;
  readonly lastFrameShakeLocalZ: number;
  readonly lastFrameRollDeg: number;
  readonly isIntentionalCut: boolean;
  readonly activeStoryboardType: DirectorCameraEventType | null;
  readonly matchCutCount: number;
  readonly cameraRadiusXZ: number;
}

interface ActiveStoryboard {
  readonly event: DirectorCameraEventInput;
  elapsed: number;
  phaseTime: number;
  stage: 'main' | 'shot2' | 'exit';
  s1Entered: boolean;
  s2Entered: boolean;
  phantomSubCutDone: boolean;
  impactShown: boolean;
  heroFrontSign: 1 | -1;
  heroFrontAzimuth: number;
  heroMechaId: string;
  lockedAzimuth: number;
}

function easeOutExpo(t: number): number {
  return t >= 1 ? 1 : 1 - Math.pow(2, -10 * t);
}

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / Math.max(1e-6, edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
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

function moveAngleTowards(current: number, target: number, maxDeltaRad: number): number {
  const diff = wrapAngle(target - current);
  if (Math.abs(diff) <= maxDeltaRad) return wrapAngle(target);
  return wrapAngle(current + Math.sign(diff) * maxDeltaRad);
}

function getMechaVisualY(m: MechaRenderState): number {
  return m.position.y + (m.airHeight ?? 0);
}

/**
 * v5.0 席位解析：彻底解耦 MatchSlot ('p1'|'p2') 与 MechaId，原生支持对调战与同机镜像战。
 * 优先级：显式 slot -> 非镜像唯一 unitId 匹配 -> 可选空间坐标就近消歧 -> 默认 'p1'。
 */
function resolveMatchSlot(
  explicitSlot: MatchSlot | null | undefined,
  unitId: MechaId | null | undefined,
  input: DirectorCameraFrameInput,
  fallbackPos?: ReadonlyVec3,
): MatchSlot {
  if (explicitSlot === 'p1' || explicitSlot === 'p2') {
    return explicitSlot;
  }
  const p1Match = unitId !== undefined && unitId !== null && unitId === input.p1.id;
  const p2Match = unitId !== undefined && unitId !== null && unitId === input.p2.id;
  if (p1Match && !p2Match) return 'p1';
  if (p2Match && !p1Match) return 'p2';
  if (fallbackPos) {
    const d1 = Math.hypot(
      fallbackPos.x - input.p1.position.x,
      fallbackPos.z - input.p1.position.z,
    );
    const d2 = Math.hypot(
      fallbackPos.x - input.p2.position.x,
      fallbackPos.z - input.p2.position.z,
    );
    return d1 <= d2 ? 'p1' : 'p2';
  }
  return 'p1';
}

export class DirectorCamera {
  public readonly camera: THREE.PerspectiveCamera;

  private mode: CameraMode = CAMERA_CONFIG.defaultMode;
  private domElement: HTMLElement | null = null;

  // 当前平滑相机姿态（默认落死在 L0 巷战主轴 +Z 侧）
  private readonly currentPos = new THREE.Vector3(0, 1.88, 8.8);
  private readonly currentTarget = new THREE.Vector3(0, 1.88, 0);
  private readonly desiredPos = new THREE.Vector3(0, 1.88, 8.8);
  private readonly desiredTarget = new THREE.Vector3(0, 1.88, 0);
  private currentFov = BASE_FOV_DEG;
  private currentRollRad = 0;
  private targetRollRad = 0;

  // 2.35:1 电影黑边 & 冲击帧输出通道
  private letterboxRatio = 0;
  private pendingImpactFrame: ImpactFrameRequest | null = null;

  // 克制打击脉冲（无切镜）
  private fovPunchDeg = 0;
  private fovPunchCooldown = 0;
  private breakZoomPunch = 0;

  // 唯一全局 180° 主轴状态（严禁任何事件覆写越轴！）
  private masterAxisAzimuth = 0;
  private axisSideSign: 1 | -1 = 1;
  private activeViewAzimuth = 0;

  // 极坐标滑轨机位状态（以 currentTarget 为圆心，消除平移视差扭转，确保 ω_yaw 数学封顶！）
  private currentAzimuth = 0;
  private currentDist = 8.8;
  private currentCamY = 1.88;

  // L0 软死区轨道焦点与低通间距
  private trackFocusX = 0;
  private trackFocusY = 1.88;
  private trackFocusZ = 0;
  private smoothedSepDist = 5.5;
  private cornerReliefWeight = 0;

  // 0.40s 爆拳预兆平滑联动状态（按 MatchSlot 追踪，支持镜像战零串台）
  private telegraphBlend = 0;
  private telegraphFocusSlot: MatchSlot | null = null;
  private prevP1FistGlow = 0;
  private prevP2FistGlow = 0;

  // 节奏门控与切镜计数（严格基于 unscaledDt）
  private masterHoldElapsed = MIN_MASTER_HOLD_SEC;
  private globalCutCooldown = 0;
  private matchCutCount = 0;
  private nonPriorityCutCount = 0;
  private introInitialized = false;
  private resultEntered = false;
  private resultAzimuth = 0;

  // 活跃分镜
  private storyboard: ActiveStoryboard | null = null;

  // 鼠标临时接管状态（自由视角松手后低速缓归）
  private isDragging = false;
  private lastPointerX = 0;
  private lastPointerY = 0;
  private userOverrideTimer = 0;
  private freeReturnBlendTimer = 0;
  private userAzimuth = 0;
  private userPitchRad = 12 * DEG2RAD;
  private userDistance = 36;
  private portrait: MatchSlot | null = null;
  private readonly previousSide = new THREE.Vector3(0, 0, 1);
  private obstructedSeconds = 0;
  private reliefDirection = 1;
  private ultimateReturnSeconds = 0;
  private readonly side = new THREE.Vector3();
  private readonly focus = new THREE.Vector3();
  private framingActive = false;
  private resultOffset = 0;
  private victoryElapsed = 0;

  public get portraitSlot(): MatchSlot | null {
    return this.portrait;
  }
  private modeOrbitAzimuth = 0;

  // 归一化单峰单向顿震（Zero Z-axis）
  private shakeAmplitude = 0;
  private shakeElapsed = 0;
  private shakeDuration = 0;
  private shakeCooldown = 0;
  private reducedFlash = false;
  private readonly shakeDirWorld = new THREE.Vector3(0.75, -0.66, 0);

  // 遥测诊断缓存（供自动化防眩晕验收读取）
  private readonly prevFinalPos = new THREE.Vector3(0, 1.88, 8.8);
  private readonly prevFinalForward = new THREE.Vector3(0, 0, -1);
  private prevFinalFov = BASE_FOV_DEG;
  private lastYawSpeedDeg = 0;
  private lastPitchSpeedDeg = 0;
  private lastLinearSpeed = 0;
  private lastFovRateDeg = 0;
  private lastShakeMag = 0;
  private lastShakeLocalZ = 0;
  private lastIntentionalCut = false;

  // 复用临时向量（热循环零 GC）
  private readonly tmpVecA = new THREE.Vector3();
  private readonly tmpShake = new THREE.Vector3();
  private readonly tmpForward = new THREE.Vector3();
  private readonly tmpRight = new THREE.Vector3();
  private readonly tmpUp = new THREE.Vector3(0, 1, 0);
  private readonly tmpProj = new THREE.Vector3();
  private readonly tmpWorldUp = new THREE.Vector3(0, 1, 0);

  // 绑定的事件监听器引用
  private readonly onPointerDownBound: (e: PointerEvent) => void;
  private readonly onPointerMoveBound: (e: PointerEvent) => void;
  private readonly onPointerUpBound: () => void;
  private readonly onWheelBound: (e: WheelEvent) => void;

  constructor(aspect = 16 / 9) {
    this.camera = new THREE.PerspectiveCamera(BASE_FOV_DEG, aspect, 0.25, 620);
    this.camera.position.copy(this.currentPos);
    this.camera.up.set(0, 1, 0);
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
    this.obstructedSeconds = this.ultimateReturnSeconds = 0;
    this.mode = mode;
    if (this.framingActive) this.currentCamY = this.currentPos.y;
    this.framingActive = false;
    this.storyboard = null;
    this.portrait = null;
    this.userOverrideTimer = 0;
    this.isDragging = false;
    this.freeReturnBlendTimer = 0;
    if (mode === 'orbital' || mode === 'follow_p1' || mode === 'follow_p2') {
      this.modeOrbitAzimuth = this.activeViewAzimuth;
    }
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

  /** 只读遥测快照（供防眩晕回归脚本直接读取） */
  public getTelemetry(): DirectorCameraTelemetry {
    return {
      masterAxisAzimuthDeg: this.masterAxisAzimuth * RAD2DEG,
      axisSideSign: this.axisSideSign,
      lastFrameYawSpeedDeg: this.lastYawSpeedDeg,
      lastFramePitchSpeedDeg: this.lastPitchSpeedDeg,
      lastFrameLinearSpeed: this.lastLinearSpeed,
      lastFrameFovRateDeg: this.lastFovRateDeg,
      lastFrameShakeMag: this.lastShakeMag,
      lastFrameShakeLocalZ: this.lastShakeLocalZ,
      lastFrameRollDeg: this.currentRollRad * RAD2DEG,
      isIntentionalCut: this.lastIntentionalCut,
      activeStoryboardType: this.storyboard ? this.storyboard.event.type : null,
      matchCutCount: this.matchCutCount,
      cameraRadiusXZ: Math.hypot(this.camera.position.x, this.camera.position.z),
    };
  }

  /** 重击极微 FOV 脉冲（收敛至 <= 0.8° 且带冷却，彻底根除变焦眩晕） */
  public triggerHitFovPunch(amountDeg = 0.8): void {
    if (this.fovPunchCooldown > 0) return;
    const clamped = clamp(amountDeg * 0.22, 0, 0.8);
    if (clamped < 0.15) return;
    this.fovPunchDeg = Math.max(this.fovPunchDeg, clamped);
    this.fovPunchCooldown = 0.45;
  }

  public resize(width: number, height: number): void {
    this.camera.aspect = Math.max(width, 1) / Math.max(height, 1);
    this.camera.updateProjectionMatrix();
  }

  /**
   * 归一化单峰单向顿震入口（支持 v4.3 黄金裁决上限 0.17m / 0.15s，仍严格保持轻击/格挡/角力 0m）：
   * - 轻拳/格挡/角力高频火花 (<= 0.03m)：严格零震屏 (0m)
   * - 黄金裁决重击/破盾/弹反/必杀/KO：接收区间 [0.05m..0.17m] / [0.08s..0.15s]
   * - 全局最小间隔 0.22s，绝不叠加延寿；输出阶段经距离自适应护栏硬钳 Peak α_shake <= 1.65°
   */
  public setReducedFlash(enabled: boolean): void {
    this.reducedFlash = enabled;
    if (enabled) {
      this.shakeAmplitude = 0;
      this.shakeDuration = 0;
      this.shakeElapsed = 0;
      this.pendingImpactFrame = null;
    }
  }

  public addShake(amplitude: number, duration = 0.1, impactDir?: ReadonlyVec3): void {
    if (this.mode === 'auto_cinematic' || !Number.isFinite(amplitude) || amplitude <= 0.03) {
      return;
    }

    let mappedAmp: number;
    let mappedDur: number;
    if (amplitude <= 0.20) {
      // 直接采纳黄金裁决值（上限 0.17m / 0.15s 定向单峰顿震）
      mappedAmp = clamp(amplitude, 0.05, SHAKE_MAX_AMPLITUDE);
      mappedDur = clamp(
        Number.isFinite(duration) && duration > 0 ? duration : 0.1,
        SHAKE_MIN_DURATION_SEC,
        SHAKE_MAX_DURATION_SEC,
      );
    } else if (amplitude > 0.64) {
      // 兼容旧调用方：KO 终结
      mappedAmp = SHAKE_MAX_AMPLITUDE;
      mappedDur = SHAKE_MAX_DURATION_SEC;
    } else if (amplitude >= 0.54) {
      // 必杀轰中 / 碎核 / 破盾
      mappedAmp = amplitude >= 0.58 ? SHAKE_MAX_AMPLITUDE : 0.11;
      mappedDur = amplitude >= 0.58 ? SHAKE_MAX_DURATION_SEC : 0.11;
    } else if (amplitude > 0.35) {
      // 完美弹反 / 角力弹开 / 下砸砸地
      mappedAmp = 0.11;
      mappedDur = 0.10;
    } else {
      // 重拳 / 旋风踢 / 撞墙 / 开场落地
      mappedAmp = amplitude >= 0.31 ? 0.10 : 0.06;
      mappedDur = amplitude >= 0.31 ? 0.10 : 0.08;
    }

    const activeRemaining =
      this.shakeDuration > 0 && this.shakeElapsed < this.shakeDuration
        ? this.shakeAmplitude * this.evalShakeEnvelope(this.shakeElapsed / this.shakeDuration)
        : 0;

    if (this.shakeCooldown > 0) {
      // 0.22s 冷却内：仅高优先更强脉冲允许平滑抢占替换，绝不叠加
      if (mappedAmp <= Math.max(this.shakeAmplitude, activeRemaining) * 1.12) {
        return;
      }
    }

    this.shakeAmplitude = this.reducedFlash ? mappedAmp * 0.35 : mappedAmp;
    this.shakeDuration = Math.max(SHAKE_MIN_DURATION_SEC, mappedDur);
    this.shakeElapsed = 0;
    this.shakeCooldown = SHAKE_MIN_INTERVAL_SEC;

    if (impactDir) {
      const len = Math.hypot(impactDir.x, impactDir.y, impactDir.z);
      if (len > 1e-4) {
        this.shakeDirWorld.set(impactDir.x / len, impactDir.y / len, impactDir.z / len);
        return;
      }
    }
    // 默认采用贴合拳脚打击感的横斜向下单向矢量（随后在投影阶段严格剔除相机 Z 轴）
    const sign = Math.cos(this.activeViewAzimuth) >= 0 ? 1 : -1;
    this.shakeDirWorld.set(0.76 * sign, -0.65, 0.22 * sign).normalize();
  }

  public triggerEvent(event: DirectorCameraEventInput): void {
    if (this.mode === 'auto_cinematic' && event.type !== 'ult_startup') {
      if (event.type === 'ko') {
        this.storyboard = null;
        this.pendingImpactFrame = { style: 'crimson_flash', durationSec: 0.033 };
      }
      return;
    }
    // 1. 彻底禁用 aerial_slam 切镜与垂直俯拍（留在 L0 轨道平滑仰跟！）
    if (event.type === 'aerial_slam') {
      return;
    }

    // 2. 破盾与核心碎裂：零切镜、零黑边，仅柔和轨道微推 + 单次顿震（去重不叠震）
    if (event.type === 'armor_break' || event.type === 'core_shatter') {
      this.breakZoomPunch = Math.max(
        this.breakZoomPunch,
        event.type === 'core_shatter' ? 1.0 : 0.72,
      );
      return;
    }

    // 非自动模式下仅保留 KO 终结演出
    if (this.mode !== 'auto_cinematic' && event.priority < 4) {
      return;
    }

    // 3. 优先级与节奏门控（L3 爆拳与 L4 KO 豁免冷却与主镜停留保护）
    const isHighPriority = event.priority >= 3;
    if (this.storyboard) {
      if (event.priority < this.storyboard.event.priority) {
        return;
      }
      // 严禁同级次优事件互相打断重切
      if (!isHighPriority) {
        return;
      }
    }

    if (!isHighPriority) {
      if (
        this.masterHoldElapsed < MIN_MASTER_HOLD_SEC ||
        this.globalCutCooldown > 0 ||
        this.nonPriorityCutCount >= 4 ||
        this.matchCutCount >= MAX_MATCH_STORYBOARDS - 2
      ) {
        return;
      }
      this.nonPriorityCutCount += 1;
    }

    // 4. 仅 fist_clash 起手在 BattleEngine 未前置 addShake 时补一记黄金值单向顿震，绝不双重叠震
    if (event.type === 'fist_clash' && this.shakeCooldown <= 0) {
      this.addShake(0.1, 0.1);
    }

    this.matchCutCount += 1;
    this.masterHoldElapsed = 0;
    this.storyboard = {
      event,
      elapsed: 0,
      phaseTime: 0,
      stage: 'main',
      s1Entered: false,
      s2Entered: false,
      phantomSubCutDone: false,
      impactShown: false,
      heroFrontSign: 1,
      heroFrontAzimuth: this.masterAxisAzimuth,
      heroMechaId: event.heroMechaId ?? event.focusUnit,
      lockedAzimuth: this.masterAxisAzimuth,
    };
  }

  public reset(): void {
    this.framingActive = false;
    this.previousSide.set(0, 0, 1);
    this.obstructedSeconds = this.ultimateReturnSeconds = 0;
    this.resultOffset = 0;
    this.victoryElapsed = 0;
    this.portrait = null;
    this.storyboard = null;
    this.pendingImpactFrame = null;
    this.letterboxRatio = 0;
    this.fovPunchDeg = 0;
    this.fovPunchCooldown = 0;
    this.breakZoomPunch = 0;

    this.masterAxisAzimuth = 0;
    this.axisSideSign = 1;
    this.activeViewAzimuth = 0;
    this.currentAzimuth = 0;
    this.currentDist = 13.0;
    this.currentCamY = 1.55;
    this.modeOrbitAzimuth = 0;

    this.trackFocusX = 0;
    this.trackFocusY = 1.88;
    this.trackFocusZ = 0;
    this.smoothedSepDist = 10.4;
    this.cornerReliefWeight = 0;

    this.telegraphBlend = 0;
    this.telegraphFocusSlot = null;
    this.prevP1FistGlow = 0;
    this.prevP2FistGlow = 0;

    this.masterHoldElapsed = MIN_MASTER_HOLD_SEC;
    this.globalCutCooldown = 0;
    this.matchCutCount = 0;
    this.nonPriorityCutCount = 0;
    this.introInitialized = false;
    this.resultEntered = false;
    this.resultAzimuth = 0;

    this.userOverrideTimer = 0;
    this.freeReturnBlendTimer = 0;
    this.isDragging = false;

    this.shakeAmplitude = 0;
    this.shakeElapsed = 0;
    this.shakeDuration = 0;
    this.shakeCooldown = 0;

    this.currentFov = BASE_FOV_DEG;
    this.currentRollRad = 0;
    this.targetRollRad = 0;
    this.currentPos.set(0, 1.55, 13.0);
    this.currentTarget.set(0, 2.0, 0);
    this.desiredPos.copy(this.currentPos);
    this.desiredTarget.copy(this.currentTarget);

    this.prevFinalPos.copy(this.currentPos);
    this.prevFinalForward.subVectors(this.currentTarget, this.currentPos).normalize();
    this.prevFinalFov = BASE_FOV_DEG;
    this.lastYawSpeedDeg = 0;
    this.lastPitchSpeedDeg = 0;
    this.lastLinearSpeed = 0;
    this.lastFovRateDeg = 0;
    this.lastShakeMag = 0;
    this.lastShakeLocalZ = 0;
    this.lastIntentionalCut = false;

    this.camera.fov = BASE_FOV_DEG;
    this.camera.up.set(0, 1, 0);
    this.camera.position.copy(this.currentPos);
    this.camera.lookAt(this.currentTarget);
    this.camera.updateProjectionMatrix();
  }

  public dispose(): void {
    this.detachControls();
  }

  // ============================================================================
  // 鼠标自由旋镜临时接管 (松手 3.5s 后以 posLambda <= 3.5 缓归)
  // ============================================================================

  private syncUserAnglesFromCurrent(): void {
    this.tmpVecA.subVectors(this.currentPos, this.currentTarget);
    const dist = Math.max(5.5, this.tmpVecA.length());
    this.userDistance = clamp(dist, 28, 65);
    this.userAzimuth = Math.atan2(this.tmpVecA.x, this.tmpVecA.z);
    const horiz = Math.max(0.01, Math.hypot(this.tmpVecA.x, this.tmpVecA.z));
    this.userPitchRad = clamp(
      Math.atan2(this.tmpVecA.y, horiz),
      -2 * DEG2RAD,
      72 * DEG2RAD,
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

    this.userAzimuth = wrapAngle(this.userAzimuth - dx * 0.006);
    this.userPitchRad = clamp(
      this.userPitchRad + dy * 0.005,
      -2 * DEG2RAD,
      72 * DEG2RAD,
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
    this.userDistance = clamp(this.userDistance + e.deltaY * 0.014, 28, 65);
    this.userOverrideTimer = CAMERA_CONFIG.freeLookReturnDelaySec;
  }

  // ============================================================================
  // 主帧更新（全链路严格使用真实壁钟 unscaledDt，钳制 <= 0.05s 防切后台跳帧）
  // ============================================================================

  // 用机体尺寸构造世界空间躯干包围盒，避开刀光、喷焰等瞬态子节点。
  private frameAutomatic(input: DirectorCameraFrameInput, dt: number, portrait: MatchSlot | null): void {
    const { p1, p2, phase } = input;
    const a = getMechaDef(p1.id);
    const b = getMechaDef(p2.id);
    const h1 = a.stats.height;
    const h2 = b.stats.height;
    const y1 = getMechaVisualY(p1);
    const y2 = getMechaVisualY(p2);
    const dx = p2.position.x - p1.position.x;
    const dz = p2.position.z - p1.position.z;
    const gap = Math.hypot(dx, dz);
    if (gap > 1e-4) {
      this.side.set(-dz / gap, 0, dx / gap);
      if (this.side.dot(this.previousSide) < 0) this.side.negate();
      this.previousSide.copy(this.side);
    }
    const intro = phase === 'intro';
    const result = phase === 'result';
    // 保留蓄力、释放和击退回切的原有构图。
    const ultimate = portrait || p1.action === 'ult_active' || p2.action === 'ult_active';
    this.ultimateReturnSeconds = ultimate ? 0.8 : Math.max(0, this.ultimateReturnSeconds - dt);
    const steady = !intro && !result && !this.ultimateReturnSeconds && this.framingActive;
    const elapsed = input.introProgress * MATCH_CONFIG.dropInDuration;
    const entry = intro ? 1 - smoothstep(1.05, 1.70, elapsed) : 0;
    const aspect = Math.max(0.1, this.camera.aspect);
    const tan = Math.tan(this.camera.fov * DEG2RAD / 2);
    const pad = 1.35 * (a.assembly.bodyScale.width + b.assembly.bodyScale.width);
    const height = Math.max(h1, h2, 4);
    const distV = height / (2 * 0.48 * tan);
    const distH = (gap + pad) / (2 * 0.65 * tan * aspect);
    // 腾空时额外容纳两机的高度差。中心落在屏幕高度约 52%。
    const bottom = intro ? Math.min(y1, y2) : 0;
    const top = Math.max(y1 + h1, y2 + h2);
    const rising = (p1.action === 'aerial_slam' && p1.actionProgress < 0.32)
      || (p2.action === 'aerial_slam' && p2.actionProgress < 0.32);
    const apex = rising ? Math.max(
      p1.action === 'aerial_slam' ? getSkillDef(a.loadout.offense[1]).airApex : 0,
      p2.action === 'aerial_slam' ? getSkillDef(b.loadout.offense[1]).airApex : 0,
    ) : 0;
    const airSpan = Math.max(top - bottom, height + apex);
    const distAir = airSpan / (2 * 0.56 * tan);
    let distance = clamp(Math.max(distV, distH, distAir), 9, Math.max(36, 72 / aspect));
    const midY = (y1 + h1 / 2 + y2 + h2 / 2) / 2;
    const aim = this.desiredTarget.set(
      (p1.position.x + p2.position.x) / 2,
      Math.min(midY + 0.04 * distance * tan, bottom + distance * tan * 0.59),
      (p1.position.z + p2.position.z) / 2,
    );
    let yaw = Math.atan2(this.previousSide.x, this.previousSide.z);
    let elevation = 0.65;
    let offset = 0;
    let fov = BASE_FOV_DEG;
    let bars = 0;
    if (steady) {
      // 机甲短暂绕步、换边时保持机位。只有持续接近前后重叠才缓慢调角。
      const error = wrapAngle(yaw - this.currentAzimuth);
      const sideError = Math.atan2(Math.sin(2 * error), Math.cos(2 * error)) / 2;
      const threshold = 48 * DEG2RAD;
      this.obstructedSeconds = gap > 0.5 && Math.abs(sideError) > threshold
        ? this.obstructedSeconds + dt : 0;
      // 两机恰好排成一线时，细微位移会令最短转向反复变号。
      if (this.obstructedSeconds <= 0.35) this.reliefDirection = Math.sign(sideError);
      yaw = this.currentAzimuth;
      if (this.obstructedSeconds > 0.35) {
        yaw += this.reliefDirection * (Math.abs(sideError) - threshold);
      }
      // 小幅横移留给角色在画面内完成，避免背景跟着每一步往返。
      aim.x -= clamp(aim.x - this.focus.x, -0.75, 0.75);
      aim.z -= clamp(aim.z - this.focus.z, -0.75, 0.75);
    } else {
      this.obstructedSeconds = 0;
    }
    if (intro) {
      distance += 3 * entry;
      elevation -= 1.65 * entry;
      fov += 3 * entry;
      bars = entry;
    } else if (result) {
      const slot = resolveMatchSlot(input.winnerSlot, input.winnerId, input);
      const winner = input[slot];
      const winnerDef = slot === 'p1' ? a : b;
      const h = slot === 'p1' ? h1 : h2;
      // 避开右臂护甲，胜者与前方倒地的对手留在左侧战报之外。
      yaw = winner.yaw - 35 * DEG2RAD;
      const torso = (winnerDef.cameraProfile?.victoryTorsoRatio ?? 0.5) * h;
      aim.set(winner.position.x, getMechaVisualY(winner) + torso, winner.position.z);
      fov = 38;
      distance = Math.max(h / (1.14 * tan), 5.4 / (tan * aspect));
      elevation = CAMERA_CONFIG.minHeightY + 0.08 - torso;
      offset = -distance * tan * aspect * (aspect < 1 ? 0.46 : 0.32);
    } else if (portrait) {
      const hero = input[portrait];
      const heroDef = portrait === 'p1' ? a : b;
      const portraitCfg = heroDef.cameraProfile?.autoPortrait;
      const focusYOff = portraitCfg?.focusYOffset ?? 2.15;
      const yawOffDeg = portraitCfg?.yawOffsetDeg ?? 28;
      const portraitDist = portraitCfg?.distance ?? 10.2;
      // 蓄力尾段提前恢复双人构图，让突进的第一帧同时看见双方。
      const weight = 1 - smoothstep(0.69, 0.96, hero.actionProgress);
      this.tmpVecA.set(hero.position.x, getMechaVisualY(hero) + focusYOff, hero.position.z);
      aim.lerp(this.tmpVecA, weight);
      yaw += wrapAngle(hero.yaw + yawOffDeg * DEG2RAD - yaw) * weight;
      distance = lerp(distance, portraitDist * Math.max(1, 1.15 / aspect), weight);
      elevation = lerp(elevation, 0.15, weight);
      bars = 1;
    }

    if (!this.framingActive) {
      // 首个入场帧以空中的机甲为初始锚点，避免从地面追赶造成反向拉远。
      this.focus.copy(intro ? aim : this.currentTarget);
      this.tmpVecA.subVectors(this.currentPos, this.currentTarget);
      this.currentAzimuth = Math.atan2(this.tmpVecA.x, this.tmpVecA.z);
      this.currentDist = intro ? distance : Math.hypot(this.tmpVecA.x, this.tmpVecA.z);
      this.currentCamY = this.tmpVecA.y;
      this.resultOffset = 0;
      this.framingActive = true;
    }
    // 极坐标阻尼让结算绕过胜者，不会沿直线穿过胸甲。
    this.victoryElapsed = result ? this.victoryElapsed + dt : 0;
    const easeIn = result ? smoothstep(0, 0.6, this.victoryElapsed - dt / 2) : 1;
    const speed = result ? 2.65 * easeIn : portrait ? 13 : intro ? 14 : steady ? 3.5 : 10;
    const alpha = 1 - Math.exp(-speed * dt);
    const landing = !intro && !portrait && !result && this.focus.y > aim.y + 0.15;
    const focusY = damp(this.focus.y, aim.y, steady ? 5 : rising ? 22 : landing ? 18 : speed, dt);
    this.focus.lerp(aim, alpha);
    this.focus.y = focusY;
    const turn = wrapAngle(yaw - this.currentAzimuth);
    const yawRate = result ? 2.8 * easeIn : portrait ? 10 : steady ? 1.2 : 5.2;
    const turnLimit = (result ? 72 * easeIn : portrait ? 230 : steady ? 12 : 100) * DEG2RAD;
    this.currentAzimuth = wrapAngle(this.currentAzimuth + clamp(turn * (1 - Math.exp(-yawRate * dt)), -turnLimit * dt, turnLimit * dt));
    const sin = Math.sin(this.currentAzimuth);
    const cos = Math.cos(this.currentAzimuth);
    if (!result && !portrait) {
      // 冲刺后焦点与方位仍在追赶。按两机在当前相机轴上的深度补足近侧空间。
      for (const unit of [p1, p2]) {
        const x = unit.position.x - this.focus.x;
        const z = unit.position.z - this.focus.z;
        const depth = x * sin + z * cos;
        const width = Math.abs(x * cos - z * sin) + pad / 2;
        const extent = Math.max(top - this.focus.y, this.focus.y - bottom);
        distance = Math.max(distance, depth + Math.max(width / (0.84 * tan * aspect), extent / (0.61 * tan)));
      }
    }
    // 击退时仍及时拉远以免出框，回到近战时缓慢推近。
    const zoomRate = result ? 2.7 * easeIn : distance > this.currentDist ? 25 : steady ? 1.5 : speed;
    const nextDistance = damp(this.currentDist, distance, zoomRate, dt);
    // Cap the dolly velocity on narrow displays during a high-speed knockback.
    this.currentDist += clamp(nextDistance - this.currentDist, -28 * dt, 45 * dt);
    this.currentCamY = damp(this.currentCamY, elevation, speed, dt);
    this.resultOffset = damp(this.resultOffset, offset, speed, dt);
    this.currentPos.set(this.focus.x + sin * this.currentDist, Math.max(CAMERA_CONFIG.minHeightY, this.focus.y + this.currentCamY),
      this.focus.z + cos * this.currentDist);
    this.currentTarget.set(this.focus.x + cos * this.resultOffset, this.focus.y, this.focus.z - sin * this.resultOffset);
    this.activeViewAzimuth = this.currentAzimuth;
    this.currentFov = damp(this.currentFov, fov, speed, dt);
    this.letterboxRatio = damp(this.letterboxRatio, bars, 12, dt);
    this.camera.position.copy(this.currentPos);
    this.camera.up.set(0, 1, 0);
    this.camera.lookAt(this.currentTarget);
    this.camera.fov = this.currentFov;
    this.camera.updateProjectionMatrix();
    this.recordFrameTelemetry(dt, false);
  }

  // 用户拖拽时保留全场自由视角。
  private frameFreeLook(dt: number): void {
    const yaw = this.userAzimuth;
    const pitch = clamp(this.userPitchRad, 14 * DEG2RAD, 72 * DEG2RAD);
    const sin = Math.sin(pitch);
    const cos = Math.cos(pitch);
    const tan = Math.tan(ARENA_FOV_DEG * DEG2RAD / 2);
    // 机体活动圆盘外留出肩甲和武器。用透视投影的近侧边界约束画面下沿。
    const radius = 16.4;
    const aimY = 1.45;
    const horizontal = radius * Math.hypot(cos, 1 / (tan * this.camera.aspect * 0.88)) + 3 * sin;
    const vertical = radius * cos + (radius * sin + aimY * cos) / (tan * 0.82);
    const distance = Math.max(horizontal, vertical, this.userDistance);
    this.userDistance = distance;
    this.currentTarget.set(0, aimY, 0);
    this.currentPos.set(Math.sin(yaw) * distance * cos, aimY + distance * sin, Math.cos(yaw) * distance * cos);
    this.currentAzimuth = this.activeViewAzimuth = yaw;
    this.currentDist = distance * cos;
    this.currentCamY = this.currentPos.y;
    this.currentRollRad = this.targetRollRad = this.letterboxRatio = 0;
    this.currentFov = ARENA_FOV_DEG;
    this.camera.position.copy(this.currentPos);
    this.camera.up.set(0, 1, 0);
    this.camera.lookAt(this.currentTarget);
    if (this.camera.fov !== ARENA_FOV_DEG) {
      this.camera.fov = ARENA_FOV_DEG;
      this.camera.updateProjectionMatrix();
    }
    this.recordFrameTelemetry(dt, false);
  }

  public update(input: DirectorCameraFrameInput, unscaledDt: number): void {
    if (!Number.isFinite(unscaledDt)) return;
    const dt = Math.min(Math.max(unscaledDt, 0.0001), 0.05);
    const isPaused = input.playbackSpeed <= 0;

    // 自由视角倒计时与归还缓动窗
    const wasOverriding = this.isUserOverriding();
    if (!this.isDragging && this.userOverrideTimer > 0) {
      this.userOverrideTimer = Math.max(0, this.userOverrideTimer - dt);
      if (this.userOverrideTimer <= 0 && wasOverriding) {
        this.freeReturnBlendTimer = 1.6;
      }
    }
    if (this.freeReturnBlendTimer > 0) {
      this.freeReturnBlendTimer = Math.max(0, this.freeReturnBlendTimer - dt);
    }

    // 冷却与轻量视觉脉冲衰减（均基于 unscaledDt）
    if (!isPaused) {
      this.globalCutCooldown = Math.max(0, this.globalCutCooldown - dt);
      this.shakeCooldown = Math.max(0, this.shakeCooldown - dt);
      this.fovPunchCooldown = Math.max(0, this.fovPunchCooldown - dt);
      this.fovPunchDeg = this.fovPunchDeg > 0.005 ? damp(this.fovPunchDeg, 0, 8.0, dt) : 0;
      this.breakZoomPunch =
        this.breakZoomPunch > 0.005 ? damp(this.breakZoomPunch, 0, 3.8, dt) : 0;
    }

    const p1Pos = input.p1.position;
    const p2Pos = input.p2.position;
    const sepX = p2Pos.x - p1Pos.x;
    const sepZ = p2Pos.z - p1Pos.z;
    const sepDist = Math.hypot(sepX, sepZ);
    const midX = (p1Pos.x + p2Pos.x) * 0.5;
    const midZ = (p1Pos.z + p2Pos.z) * 0.5;

    // 持续更新唯一 180° 主轴与低通间距（仅在实战阶段且未暂停时）
    if (!isPaused && (input.phase === 'fighting' || input.phase === 'overdrive')) {
      this.smoothedSepDist = damp(this.smoothedSepDist, sepDist, 2.2, dt);
      this.updateMasterAxis(sepX, sepZ, sepDist, dt);
      this.updateTelegraphResponse(input, dt);
      if (!this.storyboard) {
        this.masterHoldElapsed += dt;
      }
    } else if (input.phase !== 'fighting' && input.phase !== 'overdrive') {
      this.telegraphBlend = damp(this.telegraphBlend, 0, 8.0, dt);
      this.telegraphFocusSlot = null;
    }

    const combat = input.phase === 'fighting' || input.phase === 'overdrive' || input.phase === 'ko_slowmo';
    if (this.mode === 'auto_cinematic' && !this.isUserOverriding() && input.phase !== 'title') {
      const event = this.storyboard?.event;
      const slot = event?.type === 'ult_startup'
        ? resolveMatchSlot(event.focusSlot, event.focusUnit, input, event.focusPos) : null;
      this.portrait = slot && input[slot].action === 'ult_startup' ? slot : null;
      if (!this.portrait) this.storyboard = null;
      if (!isPaused || !this.framingActive) this.frameAutomatic(input, dt, this.portrait);
      return;
    }
    if (this.framingActive) this.currentCamY = this.currentPos.y;
    this.framingActive = false;
    this.portrait = null;
    if (combat && this.isUserOverriding()) {
      this.storyboard = null;
      this.frameFreeLook(dt);
      return;
    }

    if (isPaused && !this.isUserOverriding() && !this.portrait) {
      // 暂停且无鼠标手动拖拽时：严格冻结机位与目标（零漂移！）
      this.computeDirectionalShake(0);
      this.camera.position.copy(this.currentPos).add(this.tmpShake);
      if (this.camera.position.y < CAMERA_CONFIG.minHeightY) {
        this.camera.position.y = CAMERA_CONFIG.minHeightY;
      }
      this.camera.up.set(0, 1, 0);
      this.camera.lookAt(this.currentTarget);
      this.recordFrameTelemetry(dt, false);
      return;
    }

    let desiredFov = BASE_FOV_DEG;
    let desiredRollRad = 0;
    let desiredLetterbox = 0;
    let posLambda = POS_LAMBDA_L0;
    let targetLambda = TARGET_LAMBDA;
    let maxLinearSpeed = MAX_LINEAR_SPEED_STEADY;
    let maxFovRateDeg = L0_FOV_MAX_RATE_DEG;
    let maxAzRateRad = MAX_RAIL_SLIDE_RAD_PER_SEC;
    let minFovOverride: number | null = null;
    let maxFovOverride: number | null = null;
    let minYOverride: number | null = null;
    let maxYOverride: number | null = null;
    let hardCutThisFrame = false;
    let allowHighAltitudeOutsideRail = false;
    let usePolarDolly = false;
    let useUltPortrait = false;
    let bypassCutJumpCap = false;
    let useUltFovRange = false;
    let freezeCameraInPlace = false;
    let directTargetFromL0 = false;
    let railBaseAzimuth = this.masterAxisAzimuth;
    let railDesiredDist = 9.0;
    let railDesiredY = 1.88;

    if (this.isUserOverriding()) {
      this.desiredTarget.set(midX, 1.95, midZ);
      const cosP = Math.cos(this.userPitchRad);
      const sinP = Math.sin(this.userPitchRad);
      const rawX = this.desiredTarget.x + Math.sin(this.userAzimuth) * cosP * this.userDistance;
      const rawY = Math.max(
        CAMERA_CONFIG.minHeightY,
        this.desiredTarget.y + sinP * this.userDistance,
      );
      const rawZ = this.desiredTarget.z + Math.cos(this.userAzimuth) * cosP * this.userDistance;
      this.desiredPos.set(rawX, rawY, rawZ);
      // 自由视角若在场外则保证高空安全高度 Y >= 6.5m，低机位则钳在 17.5m 内
      const rFree = Math.hypot(this.desiredPos.x, this.desiredPos.z);
      if (rFree > RAIL_HARD_RADIUS) {
        if (this.userPitchRad >= 22 * DEG2RAD || this.desiredPos.y >= 4.5) {
          this.desiredPos.y = Math.max(this.desiredPos.y, HIGH_ALTITUDE_MIN_Y);
          allowHighAltitudeOutsideRail = true;
        } else {
          this.desiredPos.x *= RAIL_HARD_RADIUS / rFree;
          this.desiredPos.z *= RAIL_HARD_RADIUS / rFree;
        }
      }
      this.activeViewAzimuth = this.userAzimuth;
      posLambda = 12.0;
      targetLambda = 12.0;
      maxLinearSpeed = 30.0;
      maxFovRateDeg = 12.0;
    } else if (input.phase === 'title') {
      this.storyboard = null;
      this.resultEntered = false;
      this.introInitialized = false;
      this.modeOrbitAzimuth = wrapAngle(this.modeOrbitAzimuth + 3.5 * DEG2RAD * dt);
      const dist = 9.8;
      this.desiredTarget.set(0, 1.95, 0);
      this.desiredPos.set(
        Math.sin(this.modeOrbitAzimuth) * dist,
        1.95,
        Math.cos(this.modeOrbitAzimuth) * dist,
      );
      this.activeViewAzimuth = this.modeOrbitAzimuth;
      desiredFov = 40.5;
      posLambda = 3.5;
      targetLambda = 4.2;
    } else if (input.phase === 'intro') {
      this.resultEntered = false;
      const introSec = clamp(input.introProgress, 0, 1) * 2.4;
      this.masterAxisAzimuth = 0;
      this.axisSideSign = 1;
      this.activeViewAzimuth = 0;
      this.trackFocusX = 0;
      this.trackFocusY = 1.88;
      this.trackFocusZ = 0;
      this.smoothedSepDist = Math.max(8.0, sepDist);

      if (introSec < 1.05) {
        const t = clamp(introSec / 1.05, 0, 1);
        const avgY = (p1Pos.y + p2Pos.y) * 0.5;
        const lookY = avgY > 0.5 ? lerp(13.5, 2.0, t * t) : 2.0;
        this.desiredPos.set(0, 1.55, 13.0);
        this.desiredTarget.set(0, lookY, 0);
        desiredFov = lerp(42.5, 41.0, t);
        desiredLetterbox = 1.0;
        if (!this.introInitialized) {
          this.introInitialized = true;
          hardCutThisFrame = true;
        }
        posLambda = 4.0;
        targetLambda = 8.0;
        maxLinearSpeed = 12.0;
      } else {
        // Intro Shot 1 -> Shot 2 全程平滑阻尼推轨，直接落死在 L0 masterAxisAzimuth = 0 上！
        const t = smoothstep(1.05, 2.4, introSec);
        this.desiredPos.set(0, lerp(1.65, 1.88, t), lerp(12.2, 8.8, t));
        this.desiredTarget.set(0, 1.88, 0);
        desiredFov = BASE_FOV_DEG;
        const remain = 2.4 - introSec;
        desiredLetterbox = remain <= 0.35 ? clamp(remain / 0.35, 0, 1) : 1.0;
        posLambda = 3.8;
        targetLambda = 5.0;
        maxLinearSpeed = 8.5;
      }
    } else if (input.phase === 'result' && (input.winnerSlot || input.winnerId)) {
      const winnerSlot = resolveMatchSlot(input.winnerSlot, input.winnerId, input);
      const winner = winnerSlot === 'p1' ? input.p1 : input.p2;
      const firstFrame = !this.resultEntered;
      this.resultEntered = true;
      this.storyboard = null;

      // 朝停机坪场内半侧取景，且严格约束 r <= 17.5m，极慢弧移 <= 3.0°/s
      const wx = winner.position.x;
      const wz = winner.position.z;
      const wy = getMechaVisualY(winner);
      if (firstFrame) {
        const toCenterAz = Math.hypot(wx, wz) > 1.5 ? Math.atan2(-wx, -wz) : this.masterAxisAzimuth;
        const sameSideCandidate =
          Math.abs(wrapAngle(toCenterAz - this.masterAxisAzimuth)) <= 95 * DEG2RAD
            ? toCenterAz
            : this.masterAxisAzimuth;
        this.resultAzimuth = sameSideCandidate;
      } else {
        this.resultAzimuth = wrapAngle(this.resultAzimuth + 2.8 * DEG2RAD * dt);
      }

      desiredFov = 40.0;
      const dist = clamp(this.fitDistance(2.15, 2.35, desiredFov, 0), 6.8, 8.4);
      const dx = Math.sin(this.resultAzimuth);
      const dz = Math.cos(this.resultAzimuth);
      // 胜者稳居画框左 1/3，右侧留白给战报浮层
      const lateral = dist * Math.tan(desiredFov * DEG2RAD * 0.5) * this.camera.aspect * 0.28;
      this.desiredTarget.set(wx + dz * lateral, wy + 1.88, wz - dx * lateral);

      usePolarDolly = true;
      railBaseAzimuth = this.resultAzimuth;
      railDesiredDist = dist;
      railDesiredY = 1.75;
      desiredLetterbox = 0;
      posLambda = 3.2;
      targetLambda = 4.0;
      maxLinearSpeed = MAX_LINEAR_SPEED_STEADY;
      maxAzRateRad = 12 * DEG2RAD;
      hardCutThisFrame = firstFrame;
    } else if (this.storyboard) {
      this.resultEntered = false;
      const shot = this.storyboard;
      const sbRes = this.stepStoryboard(shot, input, dt, isPaused);
      desiredFov = sbRes.fovDeg;
      desiredRollRad = sbRes.rollRad ?? 0;
      desiredLetterbox = sbRes.letterbox;
      posLambda = sbRes.posLambda;
      targetLambda = sbRes.targetLambda;
      maxLinearSpeed = sbRes.maxLinearSpeed;
      maxFovRateDeg = sbRes.maxFovRateDeg ?? EVENT_FOV_MAX_RATE_DEG;
      maxAzRateRad = sbRes.maxAzRateRad ?? MAX_EVENT_YAW_RAD_PER_SEC;
      minFovOverride = sbRes.minFovDeg ?? null;
      maxFovOverride = sbRes.maxFovDeg ?? null;
      minYOverride = sbRes.minYOverride ?? null;
      maxYOverride = sbRes.maxYOverride ?? null;
      hardCutThisFrame = sbRes.hardCut;
      useUltPortrait = sbRes.ultPortraitMode === true;
      bypassCutJumpCap = sbRes.bypassCutJumpCap === true;
      useUltFovRange = sbRes.useUltFovRange === true;
      freezeCameraInPlace = sbRes.freezeCameraInPlace === true;
      usePolarDolly = !freezeCameraInPlace;
      railBaseAzimuth = sbRes.azimuthRad;
      railDesiredDist = sbRes.dist;
      railDesiredY = sbRes.camY;

    } else if (this.mode === 'orbital') {
      // 绝对零晕动低速鸟瞰 (6°/s)，r > 17.5m 时保证高空 Y >= 6.5m
      this.modeOrbitAzimuth = wrapAngle(this.modeOrbitAzimuth + ORBITAL_SPEED_RAD_PER_SEC * dt);
      const dist = clamp(input.arenaRadius * 1.05, 13.5, 18.0);
      const pitch = 28 * DEG2RAD;
      this.desiredTarget.set(midX * 0.35, 1.6, midZ * 0.35);
      const y = Math.max(HIGH_ALTITUDE_MIN_Y, this.desiredTarget.y + Math.sin(pitch) * dist);
      this.desiredPos.set(
        this.desiredTarget.x + Math.sin(this.modeOrbitAzimuth) * Math.cos(pitch) * dist,
        y,
        this.desiredTarget.z + Math.cos(this.modeOrbitAzimuth) * Math.cos(pitch) * dist,
      );
      this.activeViewAzimuth = this.modeOrbitAzimuth;
      allowHighAltitudeOutsideRail = true;
      desiredFov = BASE_FOV_DEG;
      posLambda = 3.5;
      targetLambda = 4.2;
    } else if (this.mode === 'follow_p1' || this.mode === 'follow_p2') {
      // 单机跟拍：极坐标滑轨水平角速硬钳制 <= 38°/s（稳控 < 40°/s）、定焦 42°、同样走 r <= 17.5m 切线滑轨
      const self = this.mode === 'follow_p1' ? input.p1 : input.p2;
      const enemy = this.mode === 'follow_p1' ? input.p2 : input.p1;
      const toEnemyYaw = Math.atan2(
        enemy.position.x - self.position.x,
        enemy.position.z - self.position.z,
      );
      const desiredAz = wrapAngle(toEnemyYaw + Math.PI + 0.34);
      this.modeOrbitAzimuth = moveAngleTowards(
        this.modeOrbitAzimuth,
        desiredAz,
        36 * DEG2RAD * dt,
      );
      // 目标锚定在机身略前方（随平滑朝向而非瞬时敌向，杜绝穿插时 180° 甩头）
      const lookDirX = -Math.sin(this.modeOrbitAzimuth);
      const lookDirZ = -Math.cos(this.modeOrbitAzimuth);
      this.desiredTarget.set(
        self.position.x + lookDirX * 1.6,
        getMechaVisualY(self) + 1.9,
        self.position.z + lookDirZ * 1.6,
      );
      usePolarDolly = true;
      railBaseAzimuth = this.modeOrbitAzimuth;
      railDesiredDist = 7.6;
      railDesiredY = clamp(getMechaVisualY(self) + 2.05, L0_Y_MIN, CORNER_Y_MAX);
      desiredFov = 42.0;
      posLambda = 4.0;
      targetLambda = 5.0;
      maxLinearSpeed = MAX_LINEAR_SPEED_BUFFER;
      maxAzRateRad = MAX_FOLLOW_YAW_RAD_PER_SEC;
    } else {
      // L0 稳态《杀破狼》巷战主轴轨道
      this.resultEntered = false;
      const l0 = this.computeSplMainTrackL0(input, dt, isPaused);
      desiredFov = l0.fovDeg;
      posLambda = l0.posLambda;
      targetLambda = l0.targetLambda;
      maxLinearSpeed = l0.maxLinearSpeed;
      maxAzRateRad = MAX_L0_RAIL_SLIDE_RAD_PER_SEC;
      usePolarDolly = true;
      directTargetFromL0 = true;
      railBaseAzimuth = this.masterAxisAzimuth;
      railDesiredDist = l0.dist;
      railDesiredY = l0.camY;
    }

    // 自由视角松手归还期：压低归位速度避免 3.5s 到点猛甩
    if (this.freeReturnBlendTimer > 0 && !this.isUserOverriding() && !hardCutThisFrame) {
      posLambda = Math.min(posLambda, FREE_RETURN_POS_LAMBDA);
      targetLambda = Math.min(targetLambda, FREE_RETURN_POS_LAMBDA);
      maxLinearSpeed = Math.min(maxLinearSpeed, MAX_LINEAR_SPEED_STEADY);
      maxAzRateRad = Math.min(maxAzRateRad, MAX_AXIS_SLEW_RAD_PER_SEC);
      directTargetFromL0 = false;
    }

    // FOV 严格钳制与速率限幅（L0: [39.5°, 42.0°] <= 10°/s；事件/预兆: [37.0°, 43.0°] <= 12°/s）
    const isL0Steady =
      !this.storyboard &&
      this.mode === 'auto_cinematic' &&
      (input.phase === 'fighting' || input.phase === 'overdrive') &&
      this.telegraphBlend < 0.05 &&
      this.cornerReliefWeight < 0.05;

    if (freezeCameraInPlace) {
      // Stage B · 音画抽真空（0.20s）：机位、焦点与 FOV 严格静止 (0°/s, 0 m/s)
      this.desiredPos.copy(this.currentPos);
      this.desiredTarget.copy(this.currentTarget);
      this.trackFocusX = this.currentTarget.x;
      this.trackFocusY = this.currentTarget.y;
      this.trackFocusZ = this.currentTarget.z;
    } else if (usePolarDolly) {
      const prevTgtX = this.currentTarget.x;
      const prevTgtY = this.currentTarget.y;
      const prevTgtZ = this.currentTarget.z;
      const prevDistSnap = this.currentDist;

      // 1) 更新焦点 currentTarget（L0 已由 trackFocus 完成软死区与 TARGET_LAMBDA=4.2，直接采用零二次滞后！）
      if (hardCutThisFrame || directTargetFromL0 || useUltPortrait) {
        this.currentTarget.copy(this.desiredTarget);
      } else {
        const tgtAlpha = 1 - Math.exp(-targetLambda * dt);
        this.tmpVecA.subVectors(this.desiredTarget, this.currentTarget).multiplyScalar(tgtAlpha);
        const tgtLen = this.tmpVecA.length();
        const maxTgtStep = maxLinearSpeed * dt;
        if (tgtLen > maxTgtStep && tgtLen > 1e-6) {
          this.tmpVecA.multiplyScalar(maxTgtStep / tgtLen);
        }
        this.currentTarget.add(this.tmpVecA);
      }

      // 2) 圆交点切线滑轨约束（大招 3 拍走 TRUE-front 防穿模解算，其余走极坐标切线滑轨！）
      let railRes = useUltPortrait
        ? this.solveUltPortraitPose(
            this.currentTarget.x,
            this.currentTarget.z,
            railBaseAzimuth,
            railDesiredDist,
            railDesiredY,
            desiredFov,
            maxAzRateRad,
            dt,
            hardCutThisFrame,
            minYOverride ?? ULT_MIN_HEIGHT_Y,
            maxYOverride ?? ULT_MAX_HEIGHT_Y,
          )
        : this.solvePolarTangentRail(
            this.currentTarget.x,
            this.currentTarget.z,
            railBaseAzimuth,
            railDesiredDist,
            railDesiredY,
            desiredFov,
            posLambda,
            maxLinearSpeed,
            maxAzRateRad,
            dt,
            hardCutThisFrame,
            bypassCutJumpCap,
            minYOverride ?? CAMERA_CONFIG.minHeightY,
            useUltFovRange,
          );

      // 3) 若联合步长超缓冲上限 9.5 m/s：同比例回缩 (Δtarget, Δdist) 并保持 currentAzimuth 不变（零视差甩头！）
      if (!hardCutThisFrame && !useUltPortrait) {
        const rawStep = Math.hypot(
          railRes.x - this.prevFinalPos.x,
          railRes.y - this.prevFinalPos.y,
          railRes.z - this.prevFinalPos.z,
        );
        const hardCap = MAX_LINEAR_SPEED_BUFFER * dt;
        if (rawStep > hardCap && rawStep > 1e-6) {
          const s = clamp(hardCap / rawStep, 0.15, 1.0);
          this.currentTarget.set(
            lerp(prevTgtX, this.currentTarget.x, s),
            lerp(prevTgtY, this.currentTarget.y, s),
            lerp(prevTgtZ, this.currentTarget.z, s),
          );
          this.currentDist = lerp(prevDistSnap, this.currentDist, s);
          const ux = Math.sin(this.currentAzimuth);
          const uz = Math.cos(this.currentAzimuth);
          const dotTU = this.currentTarget.x * ux + this.currentTarget.z * uz;
          const rTSq =
            this.currentTarget.x * this.currentTarget.x +
            this.currentTarget.z * this.currentTarget.z;
          const disc = dotTU * dotTU + (RAIL_HARD_RADIUS * RAIL_HARD_RADIUS - rTSq);
          let effD = this.currentDist;
          if (disc >= 0) {
            const dMax = -dotTU + Math.sqrt(disc);
            if (effD > dMax) effD = Math.max(2.5, dMax);
          }
          let rx = this.currentTarget.x + ux * effD;
          let rz = this.currentTarget.z + uz * effD;
          const rr = Math.hypot(rx, rz);
          if (rr > RAIL_HARD_RADIUS) {
            rx *= RAIL_HARD_RADIUS / rr;
            rz *= RAIL_HARD_RADIUS / rr;
          }
          let finalStepY = lerp(this.prevFinalPos.y, railRes.y, s);
          const clampedHoriz = Math.max(2.5, Math.hypot(rx - this.currentTarget.x, rz - this.currentTarget.z));
          const prevPitch = Math.asin(clamp(this.prevFinalForward.y, -1, 1));
          const curPitch = Math.atan2(this.currentTarget.y - finalStepY, clampedHoriz);
          const maxPitchStep = 16.0 * DEG2RAD * dt;
          if (Math.abs(curPitch - prevPitch) > maxPitchStep) {
            const clampedPitch = prevPitch + Math.sign(curPitch - prevPitch) * maxPitchStep;
            finalStepY = clamp(
              this.currentTarget.y - Math.tan(clampedPitch) * clampedHoriz,
              minYOverride ?? CAMERA_CONFIG.minHeightY,
              CORNER_Y_MAX,
            );
          }
          railRes = {
            x: rx,
            y: finalStepY,
            z: rz,
            azimuthRad: this.currentAzimuth,
            fovDeg: railRes.fovDeg,
          };
        }
      }

      // 保持 trackFocus 与实际 currentTarget 同步，回归 L0 或限速回缩均零跳变！
      this.trackFocusX = this.currentTarget.x;
      this.trackFocusY = this.currentTarget.y;
      this.trackFocusZ = this.currentTarget.z;

      this.currentPos.set(railRes.x, railRes.y, railRes.z);
      this.desiredPos.copy(this.currentPos);
      desiredFov = railRes.fovDeg;
      this.activeViewAzimuth = railRes.azimuthRad;

      const minFov =
        minFovOverride !== null
          ? minFovOverride
          : isL0Steady
            ? L0_FOV_MIN_DEG
            : EVENT_FOV_MIN_DEG;
      const maxFov =
        maxFovOverride !== null
          ? maxFovOverride
          : isL0Steady
            ? L0_FOV_MAX_DEG
            : EVENT_FOV_MAX_DEG;
      const targetFov = clamp(
        desiredFov + (useUltPortrait ? 0 : this.fovPunchDeg),
        minFov,
        maxFov,
      );
      if (hardCutThisFrame || useUltPortrait) {
        this.currentFov = targetFov;
      } else {
        const fovDiff = targetFov - this.currentFov;
        const maxFovStep = maxFovRateDeg * dt;
        const dampedFovStep = fovDiff * (1 - Math.exp((useUltFovRange ? -14.0 : -6.0) * dt));
        this.currentFov += clamp(dampedFovStep, -maxFovStep, maxFovStep);
      }
    } else {
      if (!allowHighAltitudeOutsideRail) {
        this.desiredPos.y = Math.max(CAMERA_CONFIG.minHeightY, this.desiredPos.y);
        const r = Math.hypot(this.desiredPos.x, this.desiredPos.z);
        if (r > RAIL_HARD_RADIUS) {
          this.desiredPos.x *= RAIL_HARD_RADIUS / r;
          this.desiredPos.z *= RAIL_HARD_RADIUS / r;
        }
      }

      const minFov = isL0Steady ? L0_FOV_MIN_DEG : EVENT_FOV_MIN_DEG;
      const maxFov = isL0Steady ? L0_FOV_MAX_DEG : EVENT_FOV_MAX_DEG;
      const targetFov = clamp(desiredFov + this.fovPunchDeg, minFov, maxFov);

      if (hardCutThisFrame) {
        this.currentPos.copy(this.desiredPos);
        this.currentTarget.copy(this.desiredTarget);
        this.currentFov = targetFov;
      } else {
        const posAlpha = 1 - Math.exp(-posLambda * dt);
        const tgtAlpha = 1 - Math.exp(-targetLambda * dt);

        this.tmpVecA.subVectors(this.desiredPos, this.currentPos).multiplyScalar(posAlpha);
        const stepLen = this.tmpVecA.length();
        const maxStep = maxLinearSpeed * dt;
        if (stepLen > maxStep && stepLen > 1e-6) {
          this.tmpVecA.multiplyScalar(maxStep / stepLen);
        }
        this.currentPos.add(this.tmpVecA);
        this.currentTarget.lerp(this.desiredTarget, tgtAlpha);

        if (!allowHighAltitudeOutsideRail) {
          const currR = Math.hypot(this.currentPos.x, this.currentPos.z);
          if (currR > RAIL_HARD_RADIUS) {
            this.currentPos.x *= RAIL_HARD_RADIUS / currR;
            this.currentPos.z *= RAIL_HARD_RADIUS / currR;
          }
        }

        const fovDiff = targetFov - this.currentFov;
        const maxFovStep = maxFovRateDeg * dt;
        const dampedFovStep = fovDiff * (1 - Math.exp(-6.0 * dt));
        this.currentFov += clamp(dampedFovStep, -maxFovStep, maxFovStep);
      }

      // 同步极坐标缓存，确保从 Intro / Free / Orbital 切回 L0 零跳变
      const offX = this.currentPos.x - this.currentTarget.x;
      const offZ = this.currentPos.z - this.currentTarget.z;
      const horizDist = Math.hypot(offX, offZ);
      if (horizDist > 0.25) {
        this.currentAzimuth = Math.atan2(offX, offZ);
        this.currentDist = clamp(horizDist, 5.5, 20.0);
      }
      this.currentCamY = this.currentPos.y;
      this.trackFocusX = this.currentTarget.x;
      this.trackFocusY = this.currentTarget.y;
      this.trackFocusZ = this.currentTarget.z;
    }

    // 电影黑边平滑过渡（仅 L3 爆拳 / L4 KO / Intro 启停）
    this.letterboxRatio = damp(this.letterboxRatio, clamp(desiredLetterbox, 0, 1), 12.0, dt);
    if (this.letterboxRatio < 0.004 && desiredLetterbox === 0) {
      this.letterboxRatio = 0;
    }

    if (Math.abs(this.camera.fov - this.currentFov) > 0.015) {
      this.camera.fov = this.currentFov;
      this.camera.updateProjectionMatrix();
    }

    // 归一化单峰单向顿震（严格投影至相机 Right/Up 平面，Zero Z-axis！Stage B 抽真空期完全静止无震！）
    if (freezeCameraInPlace) {
      this.tmpShake.set(0, 0, 0);
      this.lastShakeMag = 0;
      this.lastShakeLocalZ = 0;
    } else {
      this.computeDirectionalShake(isPaused ? 0 : dt);
    }
    const safeMinFloorY = minYOverride ?? CAMERA_CONFIG.minHeightY;
    this.camera.position.copy(this.currentPos).add(this.tmpShake);
    if (this.camera.position.y < safeMinFloorY) {
      this.camera.position.y = safeMinFloorY;
    }
    if (!allowHighAltitudeOutsideRail) {
      const finalR = Math.hypot(this.camera.position.x, this.camera.position.z);
      if (finalR > RAIL_HARD_RADIUS) {
        const clampScale = (RAIL_HARD_RADIUS - 1e-4) / finalR;
        this.camera.position.x *= clampScale;
        this.camera.position.z *= clampScale;
      }
    }

    // 平滑 Dutch Tilt (roll)：大招演出期间倾斜构图，常规战斗严格衰减回 0° 水平！
    this.targetRollRad = desiredRollRad;
    if (hardCutThisFrame) {
      this.currentRollRad = this.targetRollRad;
    } else if (Math.abs(this.targetRollRad) < 1e-4 && Math.abs(this.currentRollRad) < 0.0008) {
      this.currentRollRad = 0;
    } else {
      const rollLambda = useUltPortrait ? 14.0 : 8.5;
      this.currentRollRad = damp(this.currentRollRad, this.targetRollRad, rollLambda, dt);
    }

    if (Math.abs(this.currentRollRad) > 1e-5) {
      this.tmpForward.subVectors(this.currentTarget, this.camera.position);
      if (this.tmpForward.lengthSq() > 1e-6) {
        this.tmpForward.normalize();
        this.tmpRight.crossVectors(this.tmpForward, this.tmpWorldUp);
        if (this.tmpRight.lengthSq() > 1e-6) {
          this.tmpRight.normalize();
          this.tmpUp.crossVectors(this.tmpRight, this.tmpForward).normalize();
          const c = Math.cos(this.currentRollRad);
          const s = Math.sin(this.currentRollRad);
          this.camera.up
            .copy(this.tmpUp)
            .multiplyScalar(c)
            .addScaledVector(this.tmpRight, s)
            .normalize();
        } else {
          this.camera.up.set(0, 1, 0);
        }
      } else {
        this.camera.up.set(0, 1, 0);
      }
    } else {
      this.camera.up.set(0, 1, 0);
    }
    this.camera.lookAt(this.currentTarget);

    // 刷新实时防眩晕遥测指标
    this.recordFrameTelemetry(dt, hardCutThisFrame);
  }

  // ============================================================================
  // 180° 轴线墙状态机（唯一 masterAxisAzimuth + 滞后极性锁 + ±24° 死区 + <= 18°/s）
  // ============================================================================

  private updateMasterAxis(sepX: number, sepZ: number, sepDist: number, dt: number): void {
    // 近身 < 3.2m：严格 0°/s 冻结（零除零、零洗衣机公转！）
    if (sepDist < AXIS_FREEZE_DIST) {
      return;
    }

    const pairAngle = Math.atan2(sepX, sepZ);
    let cand = wrapAngle(pairAngle - this.axisSideSign * Math.PI * 0.5);
    let diff = wrapAngle(cand - this.masterAxisAzimuth);

    // 仅当 |wrapAngle(cand - masterAzimuth)| > 105° 时翻转极性，保持相机稳守同侧 180° 半平面！
    if (Math.abs(diff) > AXIS_FLIP_POLARITY_RAD) {
      this.axisSideSign = this.axisSideSign === 1 ? -1 : 1;
      cand = wrapAngle(pairAngle - this.axisSideSign * Math.PI * 0.5);
      diff = wrapAngle(cand - this.masterAxisAzimuth);
    }

    // ±24° 死区内纹丝不动；超出死区后以 <= 18°/s 龟速慢修
    if (Math.abs(diff) <= AXIS_DEADZONE_RAD) {
      return;
    }
    const excess = Math.sign(diff) * (Math.abs(diff) - AXIS_DEADZONE_RAD);
    const dampedStep = excess * (1 - Math.exp(-1.8 * dt));
    const maxStep = MAX_AXIS_SLEW_RAD_PER_SEC * dt;
    this.masterAxisAzimuth = wrapAngle(
      this.masterAxisAzimuth + clamp(dampedStep, -maxStep, maxStep),
    );
  }

  // ============================================================================
  // 0.40s 爆拳预兆（ULT_TELEGRAPH）检测与平滑衔接
  // ============================================================================

  private updateTelegraphResponse(input: DirectorCameraFrameInput, dt: number): void {
    const p1Glow = input.p1.fistChargeGlow ?? 0;
    const p2Glow = input.p2.fistChargeGlow ?? 0;

    let rawTelegraph = 0;
    let focusSlot: MatchSlot | null = null;

    if (input.ultTelegraph !== undefined) {
      rawTelegraph = clamp(input.ultTelegraph, 0, 1);
      if (rawTelegraph > 0) {
        if (input.ultTelegraphSlot === 'p1' || input.ultTelegraphSlot === 'p2') {
          focusSlot = input.ultTelegraphSlot;
        } else if (
          input.ultTelegraphUnit &&
          input.p1.id !== input.p2.id &&
          (input.ultTelegraphUnit === input.p1.id || input.ultTelegraphUnit === input.p2.id)
        ) {
          focusSlot = input.ultTelegraphUnit === input.p1.id ? 'p1' : 'p2';
        } else {
          focusSlot = p1Glow >= p2Glow ? 'p1' : 'p2';
        }
      }
    } else if (!this.storyboard) {
      const p1Rising =
        (input.p1.action === 'idle' || input.p1.action === 'move') &&
        p1Glow >= 0.15 &&
        p1Glow >= this.prevP1FistGlow - 0.004;
      const p2Rising =
        (input.p2.action === 'idle' || input.p2.action === 'move') &&
        p2Glow >= 0.15 &&
        p2Glow >= this.prevP2FistGlow - 0.004;

      if (p1Rising) {
        rawTelegraph = clamp((p1Glow - 0.16) / 0.46, 0.05, 1);
        focusSlot = 'p1';
      } else if (p2Rising) {
        rawTelegraph = clamp((p2Glow - 0.16) / 0.46, 0.05, 1);
        focusSlot = 'p2';
      }
    }

    this.prevP1FistGlow = p1Glow;
    this.prevP2FistGlow = p2Glow;

    if (rawTelegraph > 0) {
      this.telegraphBlend = damp(this.telegraphBlend, rawTelegraph, 10.0, dt);
      this.telegraphFocusSlot = focusSlot;
    } else {
      // 预兆取消时约 0.25s 平滑缓退回稳态 L0
      this.telegraphBlend = damp(this.telegraphBlend, 0, 12.0, dt);
      if (this.telegraphBlend < 0.008) {
        this.telegraphBlend = 0;
        this.telegraphFocusSlot = null;
      }
    }
  }

  // ============================================================================
  // L0 稳态《杀破狼》巷战主轴轨道
  // ============================================================================

  private computeSplMainTrackL0(
    input: DirectorCameraFrameInput,
    dt: number,
    isPaused: boolean,
  ): {
    dist: number;
    camY: number;
    fovDeg: number;
    posLambda: number;
    targetLambda: number;
    maxLinearSpeed: number;
  } {
    const p1 = input.p1;
    const p2 = input.p2;

    // 焦点权重恒定 0.50（彻底清除 lastAttacker 乒乓；仅 0.40s 爆拳预兆期极轻偏向蓄能主角 0.58）
    let p1Weight = 0.5;
    if (this.telegraphBlend > 0.01 && this.telegraphFocusSlot) {
      const bias = 0.08 * this.telegraphBlend;
      p1Weight = this.telegraphFocusSlot === 'p1' ? 0.5 + bias : 0.5 - bias;
    }

    const rawMidX = p1.position.x * p1Weight + p2.position.x * (1 - p1Weight);
    const rawMidZ = p1.position.z * p1Weight + p2.position.z * (1 - p1Weight);

    // 水平目标软死区：0.55m 内完全静止，0.55m ~ 0.90m 做 smoothstep 连续过渡
    const liveSep = Math.hypot(p2.position.x - p1.position.x, p2.position.z - p1.position.z);
    const fastAction =
      p1.action === 'skid_knockback' ||
      p2.action === 'skid_knockback' ||
      p1.action === 'dash' ||
      p2.action === 'dash' ||
      p1.action === 'dash_attack' ||
      p2.action === 'dash_attack';
    const fastSeparation = fastAction || liveSep > 6.8 || this.smoothedSepDist > 7.2;

    if (!isPaused) {
      const dx = rawMidX - this.trackFocusX;
      const dz = rawMidZ - this.trackFocusZ;
      const offset = Math.hypot(dx, dz);
      if (offset > TARGET_DEADZONE_INNER) {
        const w = smoothstep(TARGET_DEADZONE_INNER, TARGET_DEADZONE_OUTER, offset);
        const effLambda =
          offset > 1.25 || fastSeparation ? TARGET_LAMBDA * 1.55 : TARGET_LAMBDA;
        const alpha = 1 - Math.exp(-effLambda * dt);
        const maxTrackSpeed = fastSeparation || offset > 1.4 ? 8.2 : 5.4;
        const step = Math.min(offset * w * alpha, maxTrackSpeed * dt);
        this.trackFocusX += (dx / offset) * step;
        this.trackFocusZ += (dz / offset) * step;
      }

      // 垂直稳态：过滤日常碎步，仅凌空 > 0.6m（飞踢 / 下砸）时极缓仰跟
      const maxAir = Math.max(p1.airHeight ?? 0, p2.airHeight ?? 0);
      const airLift = maxAir > 0.6 ? (maxAir - 0.6) * 0.20 : 0;
      const rawMidY = (p1.position.y + p2.position.y) * 0.5 + 1.88 + airLift;
      this.trackFocusY = damp(this.trackFocusY, rawMidY, 3.0, dt);
    }

    this.desiredTarget.set(this.trackFocusX, this.trackFocusY, this.trackFocusZ);

    // Use a wider baseline and reserve space for the next few frames of knockback.
    const aspectMinDist = this.camera.aspect < 1.5 ? 14.5 : L0_DIST_MIN;
    const sepT = clamp((this.smoothedSepDist - 2.0) / 7.2, 0, 1);
    let dist = lerp(aspectMinDist, L0_DIST_MAX, sepT);

    // 破盾/碎核温和微推 (-0.55m) + 0.40s 爆拳预兆锁轨微推 (-0.60m)
    dist -= Math.max(this.breakZoomPunch * 0.55, this.telegraphBlend * 0.60);

    // 保证双机完整落入安全画框 [0.06..0.94, 0.12..0.90]（取平滑值与瞬时 100% 的较大值防轰飞出框）
    const maxAir = Math.max(p1.airHeight ?? 0, p2.airHeight ?? 0);
    const frameSep = Math.max(this.smoothedSepDist, liveSep);
    const halfWidth = frameSep * 0.5 + (fastAction ? 3.3 : 2.0);
    const halfHeight = 2.35 + maxAir * 0.38;
    const fitDist = this.fitDistance(halfHeight, halfWidth, BASE_FOV_DEG, 0);
    dist = clamp(Math.max(dist, fitDist), L0_DIST_MIN, L0_DIST_MAX);

    // 机位高度稳控 Y = 1.75 ~ 2.05m（凌空下砸不切镜，仅随高跃轻微仰跟）
    const airCamLift = maxAir > 0.8 ? Math.min(0.45, (maxAir - 0.8) * 0.14) : 0;
    const camY = clamp(lerp(L0_Y_MIN, L0_Y_MAX, sepT) + airCamLift, L0_Y_MIN, CORNER_Y_MAX);

    // 主镜基准 FOV = 41.0°；远距轰飞微扩至 42.0° 保完整入框；破盾 -1.2°；0.40s 预兆 41.0° -> 39.2°
    const wideRelief = smoothstep(5.8, 9.2, liveSep) * 1.0;
    const fovPull = Math.max(this.breakZoomPunch * 1.2, this.telegraphBlend * 1.8);
    const fovDeg = clamp(
      BASE_FOV_DEG + wideRelief - fovPull,
      this.telegraphBlend > 0.05 ? 39.2 : L0_FOV_MIN_DEG,
      L0_FOV_MAX_DEG,
    );

    return {
      dist,
      camY,
      fovDeg,
      posLambda: fastSeparation ? 4.4 : POS_LAMBDA_L0,
      targetLambda: TARGET_LAMBDA,
      maxLinearSpeed: fastSeparation ? MAX_LINEAR_SPEED_BUFFER : MAX_LINEAR_SPEED_STEADY,
    };
  }

  // ============================================================================
  // 高光分镜播放器（零每帧 hardCut！仅 L3 Shot1/2 首帧 & L4 KO 首帧单次同侧切换）
  // ============================================================================

  private stepStoryboard(
    shot: ActiveStoryboard,
    input: DirectorCameraFrameInput,
    dt: number,
    isPaused: boolean,
  ): {
    azimuthRad: number;
    dist: number;
    camY: number;
    fovDeg: number;
    rollRad?: number;
    letterbox: number;
    posLambda: number;
    targetLambda: number;
    maxLinearSpeed: number;
    hardCut: boolean;
    minFovDeg?: number;
    maxFovDeg?: number;
    minYOverride?: number;
    maxYOverride?: number;
    maxFovRateDeg?: number;
    maxAzRateRad?: number;
    ultPortraitMode?: boolean;
    bypassCutJumpCap?: boolean;
    useUltFovRange?: boolean;
    freezeCameraInPlace?: boolean;
  } {
    const event = shot.event;
    const heroSlot = resolveMatchSlot(event.focusSlot, event.focusUnit, input, event.focusPos);
    const hero = heroSlot === 'p1' ? input.p1 : input.p2;
    const other = heroSlot === 'p1' ? input.p2 : input.p1;

    // 暂停时同步冻结所有分镜（含 KO）计时，避免暂停漏时
    const segDt = isPaused ? 0 : event.priority < 4 ? dt * input.playbackSpeed : dt;

    // 首帧锁死同侧 heroFrontSign 以及施法者真实正面朝向 heroFrontAzimuth (hero.yaw)
    if (!shot.s1Entered) {
      shot.lockedAzimuth = this.masterAxisAzimuth;
      const resolvedHeroYaw = Number.isFinite(event.heroYaw) ? (event.heroYaw as number) : hero.yaw;
      shot.heroFrontAzimuth = wrapAngle(resolvedHeroYaw);
      shot.heroMechaId = event.heroMechaId ?? event.focusUnit ?? hero.id;
      const fx = Math.sin(resolvedHeroYaw);
      const fz = Math.cos(resolvedHeroYaw);
      const plusAz = wrapAngle(shot.lockedAzimuth + 28 * DEG2RAD);
      const minusAz = wrapAngle(shot.lockedAzimuth - 28 * DEG2RAD);
      const dotPlus = Math.sin(plusAz) * fx + Math.cos(plusAz) * fz;
      const dotMinus = Math.sin(minusAz) * fx + Math.cos(minusAz) * fz;
      shot.heroFrontSign = dotPlus >= dotMinus ? 1 : -1;
    }

    const heroY = getMechaVisualY(hero);
    const otherY = getMechaVisualY(other);
    const pairDist = Math.hypot(
      other.position.x - hero.position.x,
      other.position.z - hero.position.z,
    );

    // ------------------------------------------------------------------
    // L1: 完美弹反（零硬切平滑推轨：0.15s 推入 + 0.72s 停留 + 0.40s 缓退 = 1.27s）
    // ------------------------------------------------------------------
    if (event.type === 'perfect_parry') {
      shot.s1Entered = true;
      shot.elapsed += segDt;
      const pushInEnd = 0.15;
      const holdEnd = 0.87;
      const totalDur = 1.27;

      let blend: number;
      if (shot.elapsed < pushInEnd) {
        blend = smoothstep(0, pushInEnd, shot.elapsed);
      } else if (shot.elapsed < holdEnd) {
        blend = 1.0;
      } else {
        blend = 1.0 - smoothstep(holdEnd, totalDur, shot.elapsed);
      }

      const heroWeight = lerp(0.50, 0.60, blend);
      this.desiredTarget.set(
        lerp(other.position.x, hero.position.x, heroWeight),
        1.85 + (heroY + otherY) * 0.12,
        lerp(other.position.z, hero.position.z, heroWeight),
      );
      const targetAz = wrapAngle(this.masterAxisAzimuth + shot.heroFrontSign * 16 * DEG2RAD * blend);
      shot.lockedAzimuth = moveAngleTowards(
        shot.lockedAzimuth,
        targetAz,
        MAX_EVENT_YAW_RAD_PER_SEC * dt,
      );

      const desiredDist = lerp(8.4, 6.8, blend);
      const fitDist = this.fitDistance(2.2, pairDist * 0.55 + 1.1, 39.0, 0);

      if (shot.elapsed >= totalDur) {
        this.finishStoryboard(false);
      }

      return {
        azimuthRad: shot.lockedAzimuth,
        dist: clamp(Math.max(desiredDist, fitDist), 6.6, 9.6) * IMPACT_DISTANCE_SCALE,
        camY: lerp(1.88, 1.72, blend),
        fovDeg: lerp(BASE_FOV_DEG, 38.8, blend),
        letterbox: 0, // 零黑边抽动
        posLambda: shot.elapsed < pushInEnd ? 5.5 : 3.4,
        targetLambda: 4.5,
        maxLinearSpeed: MAX_LINEAR_SPEED_BUFFER,
        hardCut: false,
      };
    }

    // ------------------------------------------------------------------
    // L2: 双拳角力（零硬切同侧低平视中景 Y=1.65m，彻底禁用垂直俯拍与持续抖屏！）
    // ------------------------------------------------------------------
    if (event.type === 'fist_clash') {
      shot.s1Entered = true;
      shot.elapsed += segDt;
      const totalDur = 1.25;
      const pushInEnd = 0.18;
      const exitStart = 0.98;

      let blend: number;
      if (shot.elapsed < pushInEnd) {
        blend = smoothstep(0, pushInEnd, shot.elapsed);
      } else if (shot.elapsed < exitStart) {
        blend = 1.0;
      } else {
        blend = 1.0 - smoothstep(exitStart, totalDur, shot.elapsed);
      }

      this.desiredTarget.set(
        (hero.position.x + other.position.x) * 0.5,
        1.82,
        (hero.position.z + other.position.z) * 0.5,
      );
      // 严守同侧正交主轴，角力期间 0°/s 静态三脚架稳如磐石
      shot.lockedAzimuth = moveAngleTowards(
        shot.lockedAzimuth,
        this.masterAxisAzimuth,
        MAX_EVENT_YAW_RAD_PER_SEC * dt,
      );
      const clashDist = lerp(8.4, 6.8, blend);
      const fitDist = this.fitDistance(2.35, pairDist * 0.55 + 1.15, 38.0, 0);

      if (shot.elapsed >= totalDur) {
        this.finishStoryboard(false);
      }

      return {
        azimuthRad: shot.lockedAzimuth,
        dist: clamp(Math.max(clashDist, fitDist), 6.6, 9.8) * IMPACT_DISTANCE_SCALE,
        camY: lerp(1.88, 1.65, blend),
        fovDeg: lerp(BASE_FOV_DEG, 37.8, blend),
        letterbox: 0,
        posLambda: shot.elapsed < pushInEnd ? 5.0 : 3.0,
        targetLambda: 4.2,
        maxLinearSpeed: MAX_LINEAR_SPEED_STEADY,
        hardCut: false,
      };
    }

    // ------------------------------------------------------------------
    // L3: v5.6 鸣潮 / 原神级 3 拍分机体大招演出（1.65s 蓄力 + 0.87s 释放）
    // - Beat 1 (0.00–0.58s): 真实正面 3/4 低机位半身锁面甲/徽冠/核心 (dist 4.3-4.9m, fov 38°->35°, roll ±5°..±10°)
    // - Beat 2 (0.58–1.47s): easeOutExpo 大弧线拉远展示全机甲+翼展/武器轮廓 (dist 5.8-7.2m, fov 38°->46°)
    // - Beat 3 (1.47–1.65s): 蓄势真空微推 -> Stage C/D 低机位广角动作切镜 (dist 8.0-9.8m, fov 48°->54° kickback)
    // ------------------------------------------------------------------
    if (event.type === 'ult_startup') {
      shot.elapsed += segDt;
      const profile = resolveUltDirectorProfile(shot.heroMechaId);

      // 是否已进入释放冲击阶段（同时无缝兼容当前 skills.ts 1.15s freezeSec 提前切入 ult_active）
      const enteredStrike =
        shot.s2Entered || hero.action === 'ult_active' || shot.elapsed >= ULT_FREEZE_TOTAL_DUR;

      if (!enteredStrike) {
        const b1 = profile.beat1;
        const b2 = profile.beat2;

        // Beat 1 (0.00 -> 0.58s)：真实正面低机位英雄半身像（面甲/羽冠/肩甲/核心完整入框！）
        if (shot.elapsed < ULT_BEAT1_DUR) {
          const firstFrame = !shot.s1Entered;
          shot.s1Entered = true;
          const t1 = smoothstep(0, ULT_BEAT1_DUR, shot.elapsed);
          const az = wrapAngle(shot.heroFrontAzimuth + lerp(b1.yawStartDeg, b1.yawEndDeg, t1) * DEG2RAD);
          const dist = lerp(b1.distStart, b1.distEnd, t1);
          const camY = clamp(heroY + lerp(b1.camYStart, b1.camYEnd, t1), ULT_MIN_HEIGHT_Y, ULT_MAX_HEIGHT_Y);
          const targetY = heroY + lerp(b1.targetYStart, b1.targetYEnd, t1);
          const fov = lerp(b1.fovStart, b1.fovEnd, t1);
          const rollRad = lerp(b1.rollStartDeg, b1.rollEndDeg, t1) * DEG2RAD;

          shot.lockedAzimuth = az;
          this.desiredTarget.set(hero.position.x, targetY, hero.position.z);

          return {
            azimuthRad: az,
            dist,
            camY,
            fovDeg: fov,
            rollRad,
            letterbox: 1.0,
            posLambda: 12.0,
            targetLambda: 14.0,
            maxLinearSpeed: 20.0,
            hardCut: firstFrame,
            minFovDeg: ULT_PORTRAIT_FOV_MIN_DEG,
            maxFovDeg: ULT_MAX_FOV_DEG,
            minYOverride: ULT_MIN_HEIGHT_Y,
            maxYOverride: ULT_MAX_HEIGHT_Y,
            maxAzRateRad: 180 * DEG2RAD,
            ultPortraitMode: true,
          };
        }

        // Beat 2 (0.58 -> 1.47s)：easeOutExpo 弧线横掠全轮廓揭晓（幻影支持双切荷兰角瞬跳！）
        if (shot.elapsed < ULT_BEAT1_DUR + ULT_BEAT2_DUR) {
          shot.s1Entered = true;
          const rawT2 = clamp((shot.elapsed - ULT_BEAT1_DUR) / ULT_BEAT2_DUR, 0, 1);
          const e2 = easeOutExpo(rawT2);

          let az: number;
          let dist: number;
          let camY: number;
          let targetY: number;
          let fov: number;
          let rollRad: number;
          let cutThisFrame = false;

          if (b2.snapCutAtT !== undefined && b2.snapCutYawDeg !== undefined) {
            if (rawT2 < b2.snapCutAtT) {
              // 幻影 Sub-cut 2a：无缝衔接 Beat 1 尾角 +44° / roll -10° 紧绷拉远
              const pA = easeOutExpo(rawT2 / Math.max(0.01, b2.snapCutAtT));
              az = wrapAngle(shot.heroFrontAzimuth + b1.yawEndDeg * DEG2RAD);
              dist = lerp(b1.distEnd, b2.snapCutDist ? b2.snapCutDist - 0.25 : 5.85, pA);
              camY = clamp(heroY + lerp(b1.camYEnd, 1.50, pA), ULT_MIN_HEIGHT_Y, ULT_MAX_HEIGHT_Y);
              targetY = heroY + lerp(b1.targetYEnd, b2.targetYEnd, pA);
              fov = lerp(b1.fovEnd, b2.fovStart, pA);
              rollRad = b1.rollEndDeg * DEG2RAD;
            } else {
              // 幻影 Sub-cut 2b：mid-beat 硬切 -52° / roll +9° 反打全轮廓！
              if (!shot.phantomSubCutDone) {
                shot.phantomSubCutDone = true;
                cutThisFrame = true;
              }
              const pB = easeOutExpo(
                (rawT2 - b2.snapCutAtT) / Math.max(0.01, 1 - b2.snapCutAtT),
              );
              const snapYaw = b2.snapCutYawDeg;
              az = wrapAngle(shot.heroFrontAzimuth + lerp(snapYaw, b2.yawEndDeg, pB) * DEG2RAD);
              dist = lerp(b2.snapCutDist ?? 6.05, b2.distEnd, pB);
              camY = clamp(
                heroY + lerp(b2.snapCutCamY ?? 1.72, b2.camYEnd, pB),
                ULT_MIN_HEIGHT_Y,
                ULT_MAX_HEIGHT_Y,
              );
              targetY = heroY + lerp(b2.snapCutTargetY ?? b2.targetYEnd, b2.targetYEnd, pB);
              fov = lerp(b2.snapCutFov ?? 43.0, b2.fovEnd, pB);
              rollRad = (b2.snapCutRollDeg ?? b2.rollEndDeg) * DEG2RAD;
            }
          } else {
            az = wrapAngle(
              shot.heroFrontAzimuth + lerp(b1.yawEndDeg, b2.yawEndDeg, e2) * DEG2RAD,
            );
            dist = lerp(b1.distEnd, b2.distEnd, e2);
            camY = clamp(
              heroY + lerp(b1.camYEnd, b2.camYEnd, e2),
              ULT_MIN_HEIGHT_Y,
              ULT_MAX_HEIGHT_Y,
            );
            targetY = heroY + lerp(b1.targetYEnd, b2.targetYEnd, e2);
            fov = lerp(b1.fovEnd, b2.fovEnd, e2);
            rollRad = lerp(b1.rollEndDeg, b2.rollEndDeg, e2) * DEG2RAD;
          }

          shot.lockedAzimuth = az;
          this.desiredTarget.set(hero.position.x, targetY, hero.position.z);

          return {
            azimuthRad: az,
            dist,
            camY,
            fovDeg: fov,
            rollRad,
            letterbox: 1.0,
            posLambda: 14.0,
            targetLambda: 14.0,
            maxLinearSpeed: 28.0,
            hardCut: cutThisFrame,
            minFovDeg: ULT_PORTRAIT_FOV_MIN_DEG,
            maxFovDeg: ULT_MAX_FOV_DEG,
            minYOverride: ULT_MIN_HEIGHT_Y,
            maxYOverride: ULT_MAX_HEIGHT_Y,
            maxAzRateRad: 260 * DEG2RAD,
            ultPortraitMode: true,
          };
        }

        // Beat 3 (1.47 -> 1.65s, 0.18s)：真空张力微推 -> 蓄势爆裂前最后一帧呼吸定格
        const vacT = smoothstep(
          ULT_BEAT1_DUR + ULT_BEAT2_DUR,
          ULT_FREEZE_TOTAL_DUR,
          shot.elapsed,
        );
        const az = wrapAngle(shot.heroFrontAzimuth + b2.yawEndDeg * DEG2RAD);
        const dist = b2.distEnd + profile.beat3.distDelta * vacT;
        const camY = clamp(heroY + b2.camYEnd, ULT_MIN_HEIGHT_Y, ULT_MAX_HEIGHT_Y);
        const targetY = heroY + b2.targetYEnd;
        const fov = b2.fovEnd + profile.beat3.fovDelta * vacT;
        const rollRad = b2.rollEndDeg * DEG2RAD;

        this.desiredTarget.set(hero.position.x, targetY, hero.position.z);
        return {
          azimuthRad: az,
          dist,
          camY,
          fovDeg: fov,
          rollRad,
          letterbox: 1.0,
          posLambda: 12.0,
          targetLambda: 12.0,
          maxLinearSpeed: 12.0,
          hardCut: false,
          minFovDeg: ULT_PORTRAIT_FOV_MIN_DEG,
          maxFovDeg: ULT_MAX_FOV_DEG,
          minYOverride: ULT_MIN_HEIGHT_Y,
          maxYOverride: ULT_MAX_HEIGHT_Y,
          maxAzRateRad: 90 * DEG2RAD,
          ultPortraitMode: true,
        };
      }

      // Stage C (0.22s 低机位广角动作切镜 + FOV 48°->54° 爆冲回弹) + Stage D (0.65s 轰飞跟拍平稳落回 41° / roll 0°)
      const s2FirstFrame = !shot.s2Entered;
      shot.s2Entered = true;
      shot.stage = 'shot2';
      shot.phaseTime += segDt;
      shot.impactShown = true;

      const rel = profile.release;
      const releaseAz = wrapAngle(shot.heroFrontAzimuth + rel.yawOffsetDeg * DEG2RAD);
      if (s2FirstFrame) {
        shot.lockedAzimuth = releaseAz;
      } else {
        shot.lockedAzimuth = moveAngleTowards(
          shot.lockedAzimuth,
          releaseAz,
          36 * DEG2RAD * dt,
        );
      }

      const inStageC = shot.phaseTime < ULT_STAGE_C_DUR;
      if (inStageC) {
        const cT = smoothstep(0, ULT_STAGE_C_DUR, shot.phaseTime);
        this.desiredTarget.set(
          hero.position.x * 0.42 + other.position.x * 0.58,
          1.90 + (heroY + otherY) * 0.12,
          hero.position.z * 0.42 + other.position.z * 0.58,
        );
        const cFit = this.fitDistance(2.4, pairDist * 0.55 + 1.35, rel.fovStart, 0.85);
        const cDist = clamp(Math.max(rel.distMin, cFit), rel.distMin, rel.distMax) * IMPACT_DISTANCE_SCALE;
        const cFov = lerp(rel.fovStart, rel.fovPeak, easeOutExpo(cT));
        const cRoll = lerp(rel.impactRollDeg, rel.impactRollDeg * 0.45, cT) * DEG2RAD;

        return {
          azimuthRad: shot.lockedAzimuth,
          dist: cDist,
          camY: clamp(rel.camY, ULT_MIN_HEIGHT_Y, CORNER_Y_MAX),
          fovDeg: cFov,
          rollRad: cRoll,
          letterbox: 1.0,
          posLambda: 6.5,
          targetLambda: 7.5,
          maxLinearSpeed: 18.0,
          hardCut: s2FirstFrame,
          minFovDeg: EVENT_FOV_MIN_DEG,
          maxFovDeg: ULT_MAX_FOV_DEG,
          minYOverride: ULT_MIN_HEIGHT_Y,
          maxFovRateDeg: ULT_FOV_MAX_RATE_DEG,
          maxAzRateRad: 48 * DEG2RAD,
          bypassCutJumpCap: s2FirstFrame,
          useUltFovRange: true,
        };
      }

      // Stage D · 余韵轰飞跟拍 + 平滑收归常规战斗视角（roll -> 0°, FOV 54° -> 41°）
      const dRaw = clamp((shot.phaseTime - ULT_STAGE_C_DUR) / ULT_STAGE_D_DUR, 0, 1);
      const dBlend = smoothstep(0, 1, dRaw);
      const otherWeight = lerp(0.58, 0.72, dBlend);
      this.desiredTarget.set(
        lerp(hero.position.x, other.position.x, otherWeight),
        lerp(1.90, 1.72, dBlend) + (heroY + otherY) * 0.10,
        lerp(hero.position.z, other.position.z, otherWeight),
      );
      const dFit = this.fitDistance(2.35, pairDist * 0.56 + 1.3, lerp(rel.fovPeak, BASE_FOV_DEG, dBlend), 0.5);
      const dDist = clamp(Math.max(rel.distMin + 0.3, dFit), rel.distMin, rel.distMax) * IMPACT_DISTANCE_SCALE;
      const dFov = lerp(rel.fovPeak, BASE_FOV_DEG, easeOutExpo(dRaw));
      const dRoll = lerp(rel.impactRollDeg * 0.45, 0, smoothstep(0, 0.75, dRaw)) * DEG2RAD;

      const remain = ULT_POST_FREEZE_TOTAL_DUR - shot.phaseTime;
      const lb = remain <= 0.28 ? clamp(remain / 0.28, 0, 1) : 1.0;

      if (shot.phaseTime >= ULT_POST_FREEZE_TOTAL_DUR) {
        this.finishStoryboard(true);
      }

      return {
        azimuthRad: shot.lockedAzimuth,
        dist: dDist,
        camY: lerp(rel.camY, 1.76, dBlend),
        fovDeg: dFov,
        rollRad: dRoll,
        letterbox: lb,
        posLambda: 4.5,
        targetLambda: 5.5,
        maxLinearSpeed: MAX_LINEAR_SPEED_BUFFER + 3.0,
        hardCut: false,
        minFovDeg: EVENT_FOV_MIN_DEG,
        maxFovDeg: ULT_MAX_FOV_DEG,
        minYOverride: ULT_MIN_HEIGHT_Y,
        maxFovRateDeg: ULT_FOV_MAX_RATE_DEG,
        maxAzRateRad: 36 * DEG2RAD,
        bypassCutJumpCap: true,
        useUltFovRange: true,
      };
    }

    // ------------------------------------------------------------------
    // L4: 终结 KO（同侧低平视见证镜头，首帧切入后 <= 12°/s 极缓弧滑，零 150° 狂转！）
    // ------------------------------------------------------------------
    const koFirstFrame = !shot.s1Entered;
    shot.s1Entered = true;
    shot.elapsed += segDt;

    if (koFirstFrame) {
      shot.lockedAzimuth = wrapAngle(this.masterAxisAzimuth + 12 * DEG2RAD * shot.heroFrontSign);
      if (!shot.impactShown) {
        shot.impactShown = true;
        this.pendingImpactFrame = {
          style: 'crimson_flash',
          durationSec: 0.033,
        };
      }
    } else if (!isPaused) {
      // 极缓单向弧移 <= 11°/s（总偏角约 20°，沉重有悲壮感，零眩晕）
      const arcSpeed = 10.5 * DEG2RAD;
      const targetKoAz = wrapAngle(this.masterAxisAzimuth + 32 * DEG2RAD * shot.heroFrontSign);
      shot.lockedAzimuth = moveAngleTowards(shot.lockedAzimuth, targetKoAz, arcSpeed * dt);
    }

    // 同时收进败者倒地与胜者收拳剪影，严守原 180° 轴线左右站位
    this.desiredTarget.set(
      hero.position.x * 0.62 + other.position.x * 0.38,
      lerp(1.78, 1.32, clamp(shot.elapsed / 1.55, 0, 1)),
      hero.position.z * 0.62 + other.position.z * 0.38,
    );
    const koFit = this.fitDistance(1.7, pairDist * 0.62 + 1.8, 39.5, 1.0);
    const koDist = Math.max(7.6, koFit);

    return {
      azimuthRad: shot.lockedAzimuth,
      dist: koDist,
      camY: lerp(1.68, 1.52, clamp(shot.elapsed / 1.55, 0, 1)),
      fovDeg: 39.5,
      letterbox: 1.0,
      posLambda: 3.2,
      targetLambda: 4.2,
      maxLinearSpeed: MAX_LINEAR_SPEED_STEADY,
      hardCut: koFirstFrame,
    };
  }

  private finishStoryboard(wasUltimate: boolean): void {
    this.storyboard = null;
    this.masterHoldElapsed = 0;
    this.globalCutCooldown = wasUltimate ? 5.0 : GLOBAL_CUT_COOLDOWN_SEC;
    // 注意：严禁在此覆写 masterAxisAzimuth！保证回归 L0 与原 180° 轴线无缝同侧衔接
  }

  // ============================================================================
  // 大招英雄正面 3/4 防穿模解算（圆 (0,0,17.32) ∩ 圆 (hero,dist)，优先最正对 heroYaw 交点！）
  // 100% 守住 r <= 17.5m、camY >= 0.72m，绝不径向硬夹紧穿模！
  // ============================================================================

  private solveUltPortraitPose(
    heroX: number,
    heroZ: number,
    baseAzimuth: number,
    desiredDist: number,
    desiredY: number,
    desiredFov: number,
    maxAzRateRad: number,
    dt: number,
    isHardCut: boolean,
    minY = ULT_MIN_HEIGHT_Y,
    maxY = ULT_MAX_HEIGHT_Y,
  ): { x: number; y: number; z: number; azimuthRad: number; fovDeg: number } {
    let targetAz = baseAzimuth;
    const idealX = heroX + Math.sin(baseAzimuth) * desiredDist;
    const idealZ = heroZ + Math.cos(baseAzimuth) * desiredDist;
    const idealR = Math.hypot(idealX, idealZ);

    if (idealR > RAIL_TARGET_RADIUS) {
      const rH = Math.hypot(heroX, heroZ);
      if (rH > 0.25) {
        const thetaH = Math.atan2(heroX, heroZ);
        const inwardAz = wrapAngle(thetaH + Math.PI);
        const cosVal =
          (RAIL_TARGET_RADIUS * RAIL_TARGET_RADIUS - rH * rH - desiredDist * desiredDist) /
          (2 * rH * desiredDist);

        if (cosVal >= -1.0 && cosVal <= 1.0) {
          const delta = Math.acos(clamp(cosVal, -1, 1));
          const azA = wrapAngle(thetaH + delta);
          const azB = wrapAngle(thetaH - delta);
          // 优先选取最贴近施法者真实正面朝向 baseAzimuth 的交点，平局取朝场内侧
          const scoreA = Math.cos(azA - baseAzimuth);
          const scoreB = Math.cos(azB - baseAzimuth);
          if (Math.abs(scoreA - scoreB) > 0.04) {
            targetAz = scoreA >= scoreB ? azA : azB;
          } else {
            const inA = Math.abs(wrapAngle(azA - inwardAz));
            const inB = Math.abs(wrapAngle(azB - inwardAz));
            targetAz = inA <= inB ? azA : azB;
          }
        } else {
          targetAz = inwardAz;
        }
      }
    }

    if (isHardCut) {
      this.currentAzimuth = targetAz;
      this.currentDist = desiredDist;
      this.currentCamY = desiredY;
      this.cornerReliefWeight = 0;
    } else {
      this.currentAzimuth = moveAngleTowards(
        this.currentAzimuth,
        targetAz,
        maxAzRateRad * dt,
      );
      this.currentDist = damp(this.currentDist, desiredDist, 16.0, dt);
      this.currentCamY = damp(this.currentCamY, desiredY, 12.0, dt);
      this.cornerReliefWeight = 0;
    }

    let camX = heroX + Math.sin(this.currentAzimuth) * this.currentDist;
    let camZ = heroZ + Math.cos(this.currentAzimuth) * this.currentDist;
    const camR = Math.hypot(camX, camZ);
    if (camR > RAIL_HARD_RADIUS) {
      const rH = Math.hypot(heroX, heroZ);
      if (rH > 0.25) {
        const thetaH = Math.atan2(heroX, heroZ);
        const cosVal =
          (RAIL_HARD_RADIUS * RAIL_HARD_RADIUS - rH * rH - this.currentDist * this.currentDist) /
          (2 * rH * this.currentDist);
        if (cosVal >= -1.0 && cosVal <= 1.0) {
          const delta = Math.acos(clamp(cosVal, -1, 1));
          const azA = wrapAngle(thetaH + delta);
          const azB = wrapAngle(thetaH - delta);
          const scoreA = Math.cos(azA - baseAzimuth);
          const scoreB = Math.cos(azB - baseAzimuth);
          this.currentAzimuth = scoreA >= scoreB ? azA : azB;
          camX = heroX + Math.sin(this.currentAzimuth) * this.currentDist;
          camZ = heroZ + Math.cos(this.currentAzimuth) * this.currentDist;
        }
      }
      const postR = Math.hypot(camX, camZ);
      if (postR > RAIL_HARD_RADIUS) {
        const sc = (RAIL_HARD_RADIUS - 1e-3) / postR;
        camX *= sc;
        camZ *= sc;
      }
    }

    return {
      x: camX,
      y: clamp(this.currentCamY, minY, maxY),
      z: camZ,
      azimuthRad: this.currentAzimuth,
      fovDeg: desiredFov,
    };
  }

  // ============================================================================
  // 极坐标圆交点切线滑轨约束（r <= 17.5m，ω_yaw 数学封顶，严禁径向硬推糊脸！）
  // ============================================================================

  private solvePolarTangentRail(
    anchorX: number,
    anchorZ: number,
    baseAzimuth: number,
    desiredDist: number,
    desiredY: number,
    desiredFov: number,
    posLambda: number,
    maxLinearSpeed: number,
    maxAzRateRad: number,
    dt: number,
    isHardCut: boolean,
    bypassCutJumpCap = false,
    minY = CAMERA_CONFIG.minHeightY,
    useUltFovRange = false,
  ): { x: number; y: number; z: number; azimuthRad: number; fovDeg: number } {
    const idealX = anchorX + Math.sin(baseAzimuth) * desiredDist;
    const idealZ = anchorZ + Math.cos(baseAzimuth) * desiredDist;
    const idealR = Math.hypot(idealX, idealZ);

    let targetAz = baseAzimuth;
    let needsCornerRelief = false;

    if (idealR > RAIL_SOFT_RADIUS) {
      const rT = Math.hypot(anchorX, anchorZ);
      if (rT > 0.25) {
        const thetaT = Math.atan2(anchorX, anchorZ);
        // 求圆 |P - T| = d 与场地圆 |P| = RAIL_TARGET_RADIUS (17.32m，给 0.14m 顿震预留余量) 的精确交点弧
        const cosVal =
          (RAIL_TARGET_RADIUS * RAIL_TARGET_RADIUS - rT * rT - desiredDist * desiredDist) /
          (2 * rT * desiredDist);

        if (cosVal < 1.0) {
          if (cosVal >= -1.0) {
            const delta = Math.acos(clamp(cosVal, -1, 1));
            const azA = wrapAngle(thetaT + delta);
            const azB = wrapAngle(thetaT - delta);

            // 优先选择同侧 (|wrapAngle(az - masterAxisAzimuth)| <= 92°) 且离当前角最近的交点
            const offA = Math.abs(wrapAngle(azA - this.currentAzimuth));
            const offB = Math.abs(wrapAngle(azB - this.currentAzimuth));
            const sameSideA = Math.abs(wrapAngle(azA - this.masterAxisAzimuth)) <= 92 * DEG2RAD;
            const sameSideB = Math.abs(wrapAngle(azB - this.masterAxisAzimuth)) <= 92 * DEG2RAD;

            let chosenAz: number;
            const MAX_CUT_JUMP_RAD = 82 * DEG2RAD;
            if (isHardCut && (offA > MAX_CUT_JUMP_RAD || offB > MAX_CUT_JUMP_RAD)) {
              chosenAz = offA <= offB ? azA : azB;
            } else if (sameSideA && !sameSideB) {
              chosenAz = azA;
            } else if (sameSideB && !sameSideA) {
              chosenAz = azB;
            } else {
              chosenAz = offA <= offB ? azA : azB;
            }

            // 在 [15.6m, 17.32m] 过渡带按 smoothstep 柔和介入切线偏转，避免边界突折
            const blend =
              idealR >= RAIL_TARGET_RADIUS
                ? 1.0
                : smoothstep(RAIL_SOFT_RADIUS, RAIL_TARGET_RADIUS, idealR);
            targetAz = wrapAngle(baseAzimuth + wrapAngle(chosenAz - baseAzimuth) * blend);
          } else {
            // 极端角点无交点时朝圆心方向平滑偏转并启用缓抬 Y + 宽 FOV 保护
            targetAz = wrapAngle(thetaT + Math.PI);
            needsCornerRelief = true;
          }
        }
      }
    }

    // 极坐标方位角限速推进（数学保证 ω_yaw <= maxAzRateRad，硬切亦封顶 <= 82° 防贴边越轴甩镜！）
    if (isHardCut) {
      if (this.storyboard && !bypassCutJumpCap) {
        const maxCutJump = 82 * DEG2RAD;
        const cutDelta = wrapAngle(targetAz - this.currentAzimuth);
        this.currentAzimuth = wrapAngle(
          this.currentAzimuth + clamp(cutDelta, -maxCutJump, maxCutJump),
        );
        // 沿钳制后射线重算最大安全距离，保 r <= RAIL_TARGET_RADIUS
        const uxCut = Math.sin(this.currentAzimuth);
        const uzCut = Math.cos(this.currentAzimuth);
        const dotCut = anchorX * uxCut + anchorZ * uzCut;
        const discCut =
          dotCut * dotCut + (RAIL_TARGET_RADIUS * RAIL_TARGET_RADIUS - (anchorX * anchorX + anchorZ * anchorZ));
        let cutDist = desiredDist;
        if (discCut >= 0) {
          const dMaxCut = -dotCut + Math.sqrt(discCut);
          if (cutDist > dMaxCut) {
            cutDist = Math.max(4.8, dMaxCut);
          }
        }
        this.currentDist = cutDist;
      } else {
        this.currentAzimuth = targetAz;
        this.currentDist = desiredDist;
      }
      this.currentCamY = desiredY;
    } else {
      const azDiff = wrapAngle(targetAz - this.currentAzimuth);
      const dampedAz = azDiff * (1 - Math.exp(-4.2 * dt));
      const maxAzStep = maxAzRateRad * dt;
      this.currentAzimuth = wrapAngle(
        this.currentAzimuth + clamp(dampedAz, -maxAzStep, maxAzStep),
      );

      // 沿当前射线预求场地圆交距 dMax，再对 currentDist 做限速平滑（避免硬折导致速度与俯仰角尖峰！）
      const uxPre = Math.sin(this.currentAzimuth);
      const uzPre = Math.cos(this.currentAzimuth);
      const dotPre = anchorX * uxPre + anchorZ * uzPre;
      const rTSqPre = anchorX * anchorX + anchorZ * anchorZ;
      const discPre = dotPre * dotPre + (RAIL_TARGET_RADIUS * RAIL_TARGET_RADIUS - rTSqPre);
      let goalDist = desiredDist;
      if (discPre >= 0) {
        const dMaxPre = -dotPre + Math.sqrt(discPre);
        if (goalDist > dMaxPre) {
          goalDist = Math.max(4.8, dMaxPre);
        }
      }

      const distDiff = goalDist - this.currentDist;
      const distStep = distDiff * (1 - Math.exp(-Math.max(posLambda, 4.5) * dt));
      const maxDistStep = Math.min(5.2, maxLinearSpeed * 0.6) * dt;
      this.currentDist += clamp(distStep, -maxDistStep, maxDistStep);

      const yDiff = desiredY - this.currentCamY;
      const yStep = yDiff * (1 - Math.exp(-posLambda * dt));
      const maxYStep = 1.4 * dt;
      this.currentCamY += clamp(yStep, -maxYStep, maxYStep);
    }

    // 最终射线硬守卫（仅极少数情况触发，严格保持在 RAIL_HARD_RADIUS = 17.5m 内）
    const ux = Math.sin(this.currentAzimuth);
    const uz = Math.cos(this.currentAzimuth);
    const dotTU = anchorX * ux + anchorZ * uz;
    const rTSq = anchorX * anchorX + anchorZ * anchorZ;
    const disc = dotTU * dotTU + (RAIL_HARD_RADIUS * RAIL_HARD_RADIUS - rTSq);

    let effectiveDist = this.currentDist;
    if (disc >= 0) {
      const dMax = -dotTU + Math.sqrt(disc);
      if (effectiveDist > dMax) {
        effectiveDist = Math.max(2.5, dMax);
        this.currentDist = effectiveDist;
      }
    }

    let camX = anchorX + ux * effectiveDist;
    let camZ = anchorZ + uz * effectiveDist;
    const camR = Math.hypot(camX, camZ);
    if (camR > RAIL_HARD_RADIUS) {
      camX *= RAIL_HARD_RADIUS / camR;
      camZ *= RAIL_HARD_RADIUS / camR;
    }

    const actualDist = Math.hypot(camX - anchorX, camZ - anchorZ);
    if (actualDist < CORNER_MIN_DIST || actualDist < desiredDist - 1.1) {
      needsCornerRelief = true;
    }

    this.cornerReliefWeight = damp(
      this.cornerReliefWeight,
      needsCornerRelief ? 1.0 : 0.0,
      3.5,
      dt,
    );

    let finalY = clamp(
      lerp(this.currentCamY, CORNER_Y_MAX, this.cornerReliefWeight),
      minY,
      CORNER_Y_MAX,
    );

    // 连续帧俯仰角速率护栏（<= 16°/s；保留极坐标射线，绝不对 camPos 独立笛卡尔截断引发视差甩头！）
    if (!isHardCut) {
      const prevPitch = Math.asin(clamp(this.prevFinalForward.y, -1, 1));
      const dy = this.currentTarget.y - finalY;
      const curPitch = Math.atan2(dy, Math.max(3.5, actualDist));
      const maxPitchStep = 16.0 * DEG2RAD * dt;
      const pitchDiff = curPitch - prevPitch;
      if (Math.abs(pitchDiff) > maxPitchStep) {
        const clampedPitch = prevPitch + Math.sign(pitchDiff) * maxPitchStep;
        finalY = clamp(
          this.currentTarget.y - Math.tan(clampedPitch) * Math.max(3.5, actualDist),
          minY,
          CORNER_Y_MAX,
        );
      }
    }

    const finalFov = useUltFovRange
      ? desiredFov
      : lerp(desiredFov, EVENT_FOV_MAX_DEG, this.cornerReliefWeight * 0.72);

    return {
      x: camX,
      y: finalY,
      z: camZ,
      azimuthRad: this.currentAzimuth,
      fovDeg: finalFov,
    };
  }

  /** 按当前画幅与 2.35:1 电影黑边比例计算双机完整入框所需最小安全距离 */
  private fitDistance(halfHeight: number, halfWidth: number, fov: number, bars: number): number {
    const aspect = Math.max(0.8, this.camera.aspect);
    const barFraction = clamp((1 - aspect / 2.35) * 0.5, 0, 0.14);
    const clearHeight = Math.max(0.68, 1 - 2 * barFraction * Math.max(this.letterboxRatio, bars));
    const tanHalf = Math.tan(fov * DEG2RAD * 0.5);
    return (
      1.1 +
      Math.max(
        halfHeight / (tanHalf * clearHeight * 0.72),
        halfWidth / (tanHalf * aspect * 0.72),
      )
    );
  }

  // ============================================================================
  // 归一化单峰单向顿震（g_norm(u) = 3.147 * sin(pi*u) * exp(-3.2*u)，严禁 Z 轴分量！）
  // ============================================================================

  private evalShakeEnvelope(u: number): number {
    const clampedU = clamp(u, 0, 1);
    return SHAKE_NORM_FACTOR * Math.sin(Math.PI * clampedU) * Math.exp(-SHAKE_DECAY_EXP * clampedU);
  }

  private computeDirectionalShake(dt: number): void {
    if (this.shakeDuration <= 0 || this.shakeAmplitude <= 0.001 || this.shakeElapsed >= this.shakeDuration) {
      this.tmpShake.set(0, 0, 0);
      this.shakeAmplitude = 0;
      this.shakeDuration = 0;
      this.lastShakeMag = 0;
      this.lastShakeLocalZ = 0;
      return;
    }

    this.shakeElapsed += dt;
    if (this.shakeElapsed >= this.shakeDuration) {
      this.tmpShake.set(0, 0, 0);
      this.shakeAmplitude = 0;
      this.shakeDuration = 0;
      this.lastShakeMag = 0;
      this.lastShakeLocalZ = 0;
      return;
    }

    const u = this.shakeElapsed / this.shakeDuration;
    const env = this.evalShakeEnvelope(u);
    const mag = this.shakeAmplitude * env;

    // 构造当前相机正交基，将冲击矢量投影至 Right / Up 平面，严格丢弃 Forward (Z) 分量！
    this.tmpForward.subVectors(this.currentTarget, this.currentPos);
    if (this.tmpForward.lengthSq() < 1e-6) {
      this.tmpForward.set(0, 0, -1);
    } else {
      this.tmpForward.normalize();
    }
    this.tmpRight.crossVectors(this.tmpForward, this.tmpWorldUp);
    if (this.tmpRight.lengthSq() < 1e-6) {
      this.tmpRight.set(1, 0, 0);
    } else {
      this.tmpRight.normalize();
    }
    this.tmpUp.crossVectors(this.tmpRight, this.tmpForward).normalize();

    const fwdDot = this.shakeDirWorld.dot(this.tmpForward);
    this.tmpProj.copy(this.shakeDirWorld).addScaledVector(this.tmpForward, -fwdDot);
    if (this.tmpProj.lengthSq() < 1e-4) {
      this.tmpProj.copy(this.tmpRight).multiplyScalar(0.72).addScaledVector(this.tmpUp, -0.69);
    }
    this.tmpProj.normalize();

    // 距离自适应角抖动硬护栏：确保任意距离下（含边角缩距与 Stage C）Peak α_shake <= 1.65° < 1.80°！
    const dCurr = Math.max(2.5, this.currentPos.distanceTo(this.currentTarget));
    const safeMag = Math.min(mag, dCurr * SHAKE_MAX_ANGLE_TAN);

    this.tmpShake.copy(this.tmpProj).multiplyScalar(safeMag);
    this.lastShakeMag = safeMag;
    this.lastShakeLocalZ = Math.abs(this.tmpShake.dot(this.tmpForward));
  }

  private recordFrameTelemetry(dt: number, hardCut: boolean): void {
    this.tmpForward.subVectors(this.currentTarget, this.currentPos);
    if (this.tmpForward.lengthSq() > 1e-6) {
      this.tmpForward.normalize();
    } else {
      this.tmpForward.set(0, 0, -1);
    }

    if (hardCut) {
      this.lastYawSpeedDeg = 0;
      this.lastPitchSpeedDeg = 0;
      this.lastLinearSpeed = 0;
      this.lastFovRateDeg = 0;
    } else {
      const prevYaw = Math.atan2(this.prevFinalForward.x, this.prevFinalForward.z);
      const currYaw = Math.atan2(this.tmpForward.x, this.tmpForward.z);
      const prevPitch = Math.asin(clamp(this.prevFinalForward.y, -1, 1));
      const currPitch = Math.asin(clamp(this.tmpForward.y, -1, 1));

      this.lastYawSpeedDeg = (Math.abs(wrapAngle(currYaw - prevYaw)) / dt) * RAD2DEG;
      this.lastPitchSpeedDeg = (Math.abs(currPitch - prevPitch) / dt) * RAD2DEG;
      this.lastLinearSpeed = this.currentPos.distanceTo(this.prevFinalPos) / dt;
      this.lastFovRateDeg = Math.abs(this.currentFov - this.prevFinalFov) / dt;
    }

    this.lastIntentionalCut = hardCut;
    this.prevFinalPos.copy(this.currentPos);
    this.prevFinalForward.copy(this.tmpForward);
    this.prevFinalFov = this.currentFov;
  }
}
