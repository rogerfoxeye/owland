/**
 * 核心战斗引擎与 AI 共享的内部运行时数据结构与 2D 几何辅助函数
 */

import type {
  MechaAIPersonalityConfig,
  MechaConfig,
  RangedLightConfig,
  ThreatCategory,
} from '../config/balance';
import type {
  AiTacticalState,
  CentralNodeState,
  HoloPillarId,
  MatchSlot,
  MechaId,
} from '../types/game';
import type {
  ComboStepDef,
  DashAttackStepDef,
  MechaDef,
  SkillDef,
} from '../types/registry';

/** 解析后的单机固定 5 槽位技能集合（1 BASIC_COMBO + 1 DEFENSE + 2 OFFENSE + 1 ULTIMATE） */
export interface ResolvedMechaSkills {
  readonly basicCombo: SkillDef;
  readonly defense: SkillDef;
  readonly offense: readonly [SkillDef, SkillDef];
  readonly ultimate: SkillDef;
}

export type RngFn = () => number;

/** 确定性伪随机数生成器 (Mulberry32) */
export function createMulberry32(seed: number): RngFn {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface Vec2 {
  x: number;
  z: number;
}

export function dist2D(ax: number, az: number, bx: number, bz: number): number {
  return Math.hypot(bx - ax, bz - az);
}

export function normalize2D(x: number, z: number): Vec2 {
  const len = Math.hypot(x, z);
  if (len < 1e-6) return { x: 1, z: 0 };
  return { x: x / len, z: z / len };
}

export function segmentIntersectsCircle(
  x1: number,
  z1: number,
  x2: number,
  z2: number,
  cx: number,
  cz: number,
  r: number,
): boolean {
  const dx = x2 - x1;
  const dz = z2 - z1;
  const lenSq = dx * dx + dz * dz;
  if (lenSq < 1e-8) return Math.hypot(x1 - cx, z1 - cz) <= r;
  let t = ((cx - x1) * dx + (cz - z1) * dz) / lenSq;
  t = Math.max(0, Math.min(1, t));
  const px = x1 + t * dx;
  const pz = z1 + t * dz;
  return Math.hypot(px - cx, pz - cz) <= r;
}

/** 光束 / 巨型剑气走廊几何命中判定：原点 (ox, oz)，单位轴向 (dx, dz)，长度 range，全宽 width */
export function pointInBeamCorridor(
  ox: number,
  oz: number,
  dx: number,
  dz: number,
  range: number,
  width: number,
  tx: number,
  tz: number,
  bodyR: number,
): boolean {
  const rx = tx - ox;
  const rz = tz - oz;
  const along = rx * dx + rz * dz;
  if (along < -bodyR || along > range + bodyR) return false;
  const perp = Math.abs(rx * dz - rz * dx);
  return perp <= width * 0.5 + bodyR;
}

export type InternalActionKind =
  | 'IDLE'
  | 'DASH'
  | 'MELEE'
  | 'DASH_ATTACK'
  | 'RANGED_LIGHT'
  | 'HEAVY_CHARGE'
  | 'HEAVY_RECOVERY'
  | 'GUARD'
  | 'GUARD_RELEASE'
  | 'PARRY_COUNTER'
  | 'PARRY_STAGGER'
  | 'HITSTUN'
  | 'ARMOR_BREAK'
  | 'CORE_SHATTER'
  | 'ULTIMATE_FREEZE'
  | 'ULTIMATE_ACTIVE'
  | 'ULTIMATE_RECOVERY'
  | 'KO';

export interface DashActionMeta {
  readonly kind: 'DASH';
  readonly vx: number;
  readonly vz: number;
  readonly followUpAttack: boolean;
  afterimageCountEmitted: number;
}

export interface MeleeActionMeta {
  readonly kind: 'MELEE';
  readonly step: ComboStepDef;
  readonly threatId: number;
  elapsed: number;
  hitResolved: boolean;
  multiHitCursor: number;
  chainTriggered: boolean;
  swingSfxPlayed: boolean;
}

export interface DashAttackActionMeta {
  readonly kind: 'DASH_ATTACK';
  readonly da: DashAttackStepDef;
  readonly threatId: number;
  elapsed: number;
  hitResolved: boolean;
  swingSfxPlayed: boolean;
}

export interface RangedLightActionMeta {
  readonly kind: 'RANGED_LIGHT';
  elapsed: number;
  fired: boolean;
}

export interface HeavyChargeActionMeta {
  readonly kind: 'HEAVY_CHARGE';
  readonly threatId: number;
  elapsed: number;
}

export interface UltimateActionMeta {
  readonly kind: 'ULTIMATE';
  readonly threatId: number;
  activeElapsed: number;
  lockedDirX: number;
  lockedDirZ: number;
  phaseHitsFired: number[];
  phaseLockedAxis: (Vec2 | null)[];
  truncatedByCoreShatter: boolean;
  afterimageTimer: number;
}

export type ActionMeta =
  | DashActionMeta
  | MeleeActionMeta
  | DashAttackActionMeta
  | RangedLightActionMeta
  | HeavyChargeActionMeta
  | UltimateActionMeta
  | null;

export interface VolleyHitTracker {
  hits: number;
  dmgSum: number;
  readonly maxDmg: number;
  readonly decay3: number;
}

export interface ProjectileRuntime {
  readonly id: number;
  readonly threatId: number;
  readonly owner: MechaRuntime;
  readonly target: MechaRuntime;
  x: number;
  y: number;
  z: number;
  vx: number;
  vz: number;
  readonly radius: number;
  traveled: number;
  readonly maxRange: number;
  readonly damage: number;
  readonly shieldMultiplier: number;
  readonly shieldPierceRatio: number;
  readonly knockback: number;
  readonly hitstun: number;
  readonly isHeavy: boolean;
  readonly isWave: boolean;
  readonly colorHex: number;
  readonly category: ThreatCategory;
  piercedPillar: boolean;
  readonly volleyHitTracker: VolleyHitTracker | null;
}

export interface PendingBurstShot {
  readonly fireAt: number;
  readonly owner: MechaRuntime;
  readonly target: MechaRuntime;
  readonly spread: number;
  readonly rl: RangedLightConfig;
  readonly threatId: number;
  readonly tracker: VolleyHitTracker;
}

export interface ThreatInfo {
  readonly category: ThreatCategory;
  readonly id: number;
  readonly tti: number;
  readonly fromX: number;
  readonly fromZ: number;
  readonly priority: number;
}

export type DefenseMode = 'dodge' | 'parry' | 'guard';

export interface PendingReaction {
  readonly threatId: number;
  readonly category: ThreatCategory;
  readonly mode: DefenseMode;
  readonly readyAt: number;
}

export interface NodeRuntimeState {
  nextSpawnIdx: number;
  state: CentralNodeState;
  warningTimer: number;
  activeTimer: number;
  captureOwner: MechaId | null;
  captureProgress: number;
  contested: boolean;
  lastCapturedBy: MechaId | null;
  capturedFlashTimer: number;
}

export interface PillarRuntimeState {
  readonly id: HoloPillarId;
  readonly x: number;
  readonly z: number;
  readonly radius: number;
  readonly height: number;
  dissolve: number;
  hitFlash: number;
  lastHitX: number;
  lastHitY: number;
  lastHitZ: number;
}

export interface MechaRuntimeStats {
  damageDealt: number;
  damageTaken: number;
  shieldDamageDealt: number;
  armorBreaksInflicted: number;
  armorBreaksSuffered: number;
  perfectParries: number;
  maxCombo: number;
  nodesCaptured: number;
  ultsUsed: number;
}

export interface MechaRuntime {
  /** v5.0 对局席位（p1=左席, p2=右席；全局唯一运行时键，支持对调与镜像战） */
  readonly slot: MatchSlot;
  /** 机甲配置原型 ID（如 'valkyrie' | 'ronin' | 'titan' | 'phantom'） */
  readonly id: MechaId;
  /** v5.0 机甲完整静态定义（来自 MECHA_REGISTRY） */
  readonly def: MechaDef;
  /** v5.0 固定 5 槽位技能解析集合（来自 SKILL_REGISTRY） */
  readonly skills: ResolvedMechaSkills;
  /** 兼容视图（基于 def.stats 映射，供旧接口读取） */
  readonly cfg: MechaConfig;
  readonly aiCfg: MechaAIPersonalityConfig;

  // 空间与运动
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  facingX: number;
  facingZ: number;
  yaw: number;

  // 四维核心资源
  hp: number;
  hpDelayedRatio: number;
  shield: number;
  boost: number;
  ult: number;

  // 状态计时与标志
  coreShattered: boolean;
  phase2: boolean;
  invincibleTimer: number;
  shieldRegenDelayTimer: number;
  armorBreakStunTimer: number;
  shieldRebootTimer: number;
  shieldBroken: boolean;
  boostRegenDelayTimer: number;
  overheatTimer: number;
  nodeBuffTimer: number;
  wallBounceCd: number;

  // 视觉反馈过渡量
  hitFlash: number;
  shieldHitFlash: number;
  parryFlash: number;
  boostIntensity: number;
  phaseShiftAlpha: number;
  comboCount: number;
  comboResetTimer: number;

  // 技能冷却与呼吸节奏
  dashCd: number;
  meleeCd: number;
  rangedLightCd: number;
  heavyCannonCd: number;
  parryInternalCd: number;
  attackCadenceTimer: number;

  // 动作状态机
  action: InternalActionKind;
  actionTimer: number;
  actionDuration: number;
  actionMeta: ActionMeta;
  isParryWindow: boolean;
  parryWindowTimer: number;

  // 击退物理
  knockbackVx: number;
  knockbackVz: number;
  knockbackRemaining: number;

  // AI 战术状态与种子微扰
  aiState: AiTacticalState;
  aiThinkTimer: number;
  moveDirX: number;
  moveDirZ: number;
  strafeSign: number;
  strafeFlipTimer: number;
  ultAntiSyncLockTimer: number;
  readonly respondedThreatIds: Set<number>;
  pendingReaction: PendingReaction | null;

  readonly seedAggro: number;
  readonly seedDefense: number;
  readonly seedNode: number;
  readonly seedHeavy: number;

  // 战绩统计
  readonly stats: MechaRuntimeStats;
}

export interface AIWorldContext {
  readonly matchClock: number;
  readonly overdriveActive: boolean;
  readonly pillarsActive: boolean;
  readonly timeSinceLastValidHit: number;
  readonly projectiles: readonly ProjectileRuntime[];
  readonly nodeState: Readonly<NodeRuntimeState>;
  readonly rng: RngFn;
}

export interface AIActionDispatcher {
  startDash(m: MechaRuntime, dirX: number, dirZ: number, followUpAttack?: boolean): boolean;
  startMeleeStep(m: MechaRuntime, opp: MechaRuntime, stepIdx: 1 | 2 | 3): boolean;
  startRangedLight(m: MechaRuntime): boolean;
  startHeavyCannon(m: MechaRuntime, opp: MechaRuntime): boolean;
  startGuard(m: MechaRuntime, opp: MechaRuntime, attemptParry: boolean): boolean;
  startUltimate(m: MechaRuntime, opp: MechaRuntime): boolean;
  setAttackCadence(m: MechaRuntime, scale?: number): void;
}
