/**
 * AEGIS ZERO // 机甲决斗 — 全局共享 TypeScript 接口契约
 *
 * 本文件作为 Core (`src/core/`), Art (`src/art/`), UI (`src/ui/`) 与 Config (`src/config/`)
 * 之间的唯一类型契约边界（Single Source of Truth）。
 *
 * 坐标系约定（与 Three.js 右手坐标系严格一致）：
 * - 竞技场地面为 XZ 平面 (Y = 0)，Y 轴向上。
 * - `yaw = 0` 表示面朝 +Z 方向，前向单位向量为 `(Math.sin(yaw), 0, Math.cos(yaw))`。
 * - P1 (`valkyrie`) 出生在 `(-11, 0, 0)`，P2 (`ronin`) 出生在 `(+11, 0, 0)`。
 */

import type * as THREE from 'three';
import type {
  ActionState,
  ImpactFrameOverride,
  ImpactFrameStyle,
  LegacyMechaId,
  MatchSlot,
  MatchupConfig,
  MechaId,
  MechaThemeCss,
  PoseModifier,
  PosePrimitiveId,
  SfxType,
  VfxPresetId,
} from './registry';

export type {
  ActionState,
  ImpactFrameOverride,
  ImpactFrameStyle,
  LegacyMechaId,
  MatchSlot,
  MatchupConfig,
  MechaId,
  MechaThemeCss,
  PoseModifier,
  PosePrimitiveId,
  SfxType,
  VfxPresetId,
};

// ============================================================================
// 1. 基础枚举与 ID (Core Enums & Identifiers)
// ============================================================================

/** 单局战斗主流程阶段 */
export type MatchPhase =
  | 'title'
  | 'intro'
  | 'fighting'
  | 'overdrive'
  | 'ko_slowmo'
  | 'result';

/** 观战镜头模式 */
export type CameraMode = 'auto_cinematic' | 'orbital' | 'follow_p1' | 'follow_p2';

/** 画质档位 */
export type QualityLevel = 'high' | 'standard';

/** 观战战斗倍速 */
export type PlaybackSpeed = 0.5 | 1.0 | 1.5;

/** 中央战况赛博横幅类型 */
export type BannerType =
  | 'overdrive'
  | 'armor_break'
  | 'core_shatter'
  | 'perfect_parry'
  | 'node_spawn'
  | 'node_captured'
  | 'ult'
  | 'ko'
  | 'timeout';

/** 六态 Utility AI 战术状态 */
export type AiTacticalState =
  | 'CONTEST_NODE'
  | 'BURST_EXECUTE'
  | 'REACTIVE_DEFENSE'
  | 'AGGRO_PRESSURE'
  | 'ZONING_FOOTSIES'
  | 'SHIELD_RECOVERY';

/** 中央超载能量节点状态 */
export type CentralNodeState =
  | 'inactive'
  | 'warning'
  | 'active'
  | 'contested'
  | 'captured';

/** 终局判定原因 */
export type MatchEndReason = 'ko' | 'timeout';

/** 全息屏障柱标识 */
export type HoloPillarId = 'north' | 'south';

/** 机甲骨骼挂点名称（用于刀光、弹道、光束与核心特效精准采样） */
export type MechaSocketName =
  | 'rightHand'
  | 'leftHand'
  | 'muzzle'
  | 'chest'
  | 'bladeTip'
  | 'bladeBase';

/** Web Audio 动态配乐情绪阶段（于 4/4 小节首拍无痕切换） */
export type BgmStage = 'normal' | 'intense' | 'overdrive' | 'ko';

/** 轻量只读三维向量（与 THREE.Vector3 结构兼容，避免热循环额外分配） */
export interface ReadonlyVec3 {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

// ============================================================================
// 2. 渲染与美术同步只读快照 (Read-Only Render & HUD Snapshots)
// ============================================================================

/** 单台机甲的每帧渲染与骨骼动画同步快照 */
export interface MechaRenderState {
  readonly id: MechaId;
  /** v5.0 对局席位（p1=左席, p2=右席；支持对调与镜像战） */
  readonly slot?: MatchSlot;
  /** 世界坐标（Y = 0 为舞台地面，支持入场降落与滞空动作） */
  readonly position: ReadonlyVec3;
  /** 世界速度向量 (m/s)，用于移动前倾/侧滚与尾焰朝向计算 */
  readonly velocity: ReadonlyVec3;
  /** 机甲朝向角 (rad)，yaw = 0 面朝 +Z */
  readonly yaw: number;
  /** 当前动作状态 */
  readonly action: ActionState;
  /** 当前动作归一化进度 [0, 1] */
  readonly actionProgress: number;
  /** 当前近战连击段数（0 = 非近战，1/2/3 = 对应三连斩段位） */
  readonly comboStep: 0 | 1 | 2 | 3;
  /** 推进器尾焰强度 [0, 1] */
  readonly boostIntensity: number;
  /** 是否处于高速冲刺 / 量子瞬步中 */
  readonly isDashing: boolean;
  /** 是否处于主动举盾（能量力场防御）中 */
  readonly isGuarding: boolean;
  /** 被动能量护盾剩余比例 [0, 1] */
  readonly shieldRatio: number;
  /** 护盾是否可用（> 0 且未破盾） */
  readonly shieldActive: boolean;
  /** 护盾受击波纹闪光强度 [0, 1] */
  readonly shieldHitFlash: number;
  /** 完美弹反金色爆闪强度 [0, 1] */
  readonly parryFlash: number;
  /** 主装甲受击闪白强度 [0, 1] */
  readonly hitFlash: number;
  /** 蓄力重炮蓄能进度 [0, 1] */
  readonly chargeRatio: number;
  /** 是否处于护盾击破 (ARMOR BREAK) 瘫痪/无盾期 */
  readonly isArmorBroken: boolean;
  /** 是否已触发 50% 核心碎裂进入 Phase II 觉醒流光态 */
  readonly isPhaseTwo: boolean;
  /** 是否处于中央节点夺取后的 6s 超频光环 (+20% 伤害金色电弧) */
  readonly isOverclocked: boolean;
  /** 是否处于 60s 全局 Overdrive 过载期 */
  readonly isOverdrive: boolean;
  /** 是否处于 KO 败北态 */
  readonly isKo: boolean;
  readonly isKnockdown?: boolean;
  /** 机身可见度 [0, 1]（浪人量子相位瞬步时短时半透明闪现） */
  readonly phaseShiftAlpha: number;
  /** 当前是否处于有效挥砍帧（驱动刀光 Ribbon 采样） */
  readonly isSlashActive: boolean;
  /** 锁定目标世界坐标（用于头部微跟踪、炮口瞄准线与射线方向） */
  readonly targetPos: ReadonlyVec3;
  /** 近战蓄力重拳能量发光强度 [0, 1]（仅点亮拳套与小臂能量纹，绝不染全身） */
  readonly fistChargeGlow?: number;
  /** 凌空跃击 / 旋风飞踢 / 空中下砸重拳离地高度 (m) */
  readonly airHeight?: number;
  /** v5.0 可选显式动作原语 ID 覆盖（未传时按 ActionState 默认映射） */
  readonly poseId?: PosePrimitiveId;
  /** v5.0 可选动作质感修饰器覆盖（tempoScale / amplitude / snapScale / pelvisYOffset / mirror） */
  readonly poseModifier?: PoseModifier;
  /** 0.40s 爆拳预兆进度 [0, 1]（供镜头与骨骼同步读取） */
  readonly ultTelegraph?: number;
}

/** 单根全息屏障柱渲染状态 */
export interface HoloPillarRenderState {
  readonly id: HoloPillarId;
  /** 柱心底面世界坐标：N=(0, 0, +7.5), S=(0, 0, -7.5) */
  readonly position: ReadonlyVec3;
  /** 柱体碰撞与视觉半径 (默认 1.3m) */
  readonly radius: number;
  /** 柱体高度 (默认 2.5m) */
  readonly height: number;
  /** 过载溶解进度 [0, 1]（0 = 完好，T=60s Overdrive 期间 0 -> 1 扫描溶解消散） */
  readonly pillarDissolve: number;
  /** 受击局部涟漪闪光强度 [0, 1] */
  readonly hitFlash: number;
  /** 最近一次受击点世界坐标 */
  readonly lastHitPos: ReadonlyVec3;
}

/** 中央超载能量节点渲染与 HUD 状态 */
export interface CentralNodeRenderState {
  readonly state: CentralNodeState;
  /** 节点是否处于预警/可争夺/争夺中状态 */
  readonly active: boolean;
  /** 节点中心坐标 (0, 0, 0) */
  readonly position: ReadonlyVec3;
  /** 占领圈半径 (默认 3.0m) */
  readonly radius: number;
  /** 刷新前 3.0s 金色光柱预警进度 [0, 1] */
  readonly warningProgress: number;
  /** 占领进度 [0, 1]（累计 1.8s 满） */
  readonly captureProgress: number;
  /** 当前正在推进占领的机体 ID（无人占领时为 null） */
  readonly capturingUnit: MechaId | null;
  /** v5.0 当前正在推进占领的席位（镜像战零歧义） */
  readonly capturingSlot?: MatchSlot | null;
  /** 双方同时在圈内时为 true（进度暂停并高亮 CONTESTED） */
  readonly contested: boolean;
  /** 上一次夺取方（用于夺取瞬间爆色与 HUD 提示） */
  readonly lastCapturedBy: MechaId | null;
  /** v5.0 上一次夺取席位 */
  readonly lastCapturedSlot?: MatchSlot | null;
  /** 距下一次节点刷新的剩余秒数（活跃或不再刷新时为 0） */
  readonly nextSpawnIn: number;
}

/** 竞技场每帧渲染同步快照 */
export interface ArenaRenderState {
  /** 当前有效等离子边界半径 (19.0m -> T=68s~80s 收缩至 9.5m) */
  readonly arenaRadius: number;
  /** 初始边界半径 (19.0m) */
  readonly initialRadius: number;
  /** 终局最小收缩半径 (9.5m) */
  readonly minRadius: number;
  /** 是否进入 T=68s 猩红缩圈阶段 */
  readonly isCollapsing: boolean;
  /** 是否进入 T=60s Overdrive 全局红警过载 */
  readonly isOverdrive: boolean;
  /** Overdrive 氛围过渡权重 [0, 1] */
  readonly overdriveIntensity: number;
  /** 终极必杀启动 0.45s 英雄定格压暗权重 [0, 1]（峰值背景压暗 50%） */
  readonly ultDimIntensity: number;
  /** 全局屏障柱同步溶解进度 [0, 1]（与两根柱体状态同步） */
  readonly pillarDissolve: number;
  /** 对称两根全息屏障柱状态 [north, south] */
  readonly pillars: readonly [HoloPillarRenderState, HoloPillarRenderState];
  /** 中央超载节点状态 */
  readonly centralNode: CentralNodeRenderState;
  /** Unit-01 当前世界坐标（用于地面位置感应光环） */
  readonly p1Pos: ReadonlyVec3;
  /** Unit-02 当前世界坐标（用于地面位置感应光环） */
  readonly p2Pos: ReadonlyVec3;
  /** 当前对局已进行时间 (s) */
  readonly matchTime: number;
}

/** 单台机甲 HUD 展示数据 */
export interface MechaHudState {
  readonly id: MechaId;
  /** v5.0 对局席位（p1=左席, p2=右席） */
  readonly slot?: MatchSlot;
  readonly unitLabel: string;
  readonly codename: string;
  /** v5.0 机甲中文显示名（由 MECHA_REGISTRY 填入，UI 零硬编码） */
  readonly displayName?: string;
  /** v5.0 机甲动态 CSS 主题变量组（驱动 --unit-* 零改 CSS 换肤） */
  readonly themeCss?: MechaThemeCss;
  /** v5.0 机甲专属大招四字角标与英文副标 */
  readonly ultMoveName?: string;
  readonly ultMoveSubName?: string;
  readonly hp: number;
  readonly maxHp: number;
  /** 延迟掉血白色残影条比例 [0, 1] */
  readonly hpDelayedRatio: number;
  readonly shield: number;
  readonly maxShield: number;
  readonly shieldBroken: boolean;
  /** 破盾后 12.8s 重启冷却进度 [0, 1] */
  readonly shieldRebootProgress: number;
  readonly boost: number;
  readonly maxBoost: number;
  readonly boostOverheated: boolean;
  /** 过载必杀槽 [0, 100] */
  readonly ultGauge: number;
  /** 必杀释放前预兆强度 [0, 1]（0 = 无，>0 表示 AI 已锁定即将出必杀的短促前摇闪烁） */
  readonly ultTelegraph?: number;
  /** 最近一次有效受击递增序号（用于前端可靠重触发血条震动与重创徽记） */
  readonly lastDamageSeq?: number;
  /** 最近一次受击扣血数值（正整数） */
  readonly lastDamageAmount?: number;
  /** 最近一次受击层级（驱动血条白块定格时长与震幅） */
  readonly lastDamageTier?: 'light' | 'heavy' | 'break' | 'ult';
  /** 最近一次受击紧凑角标后缀（如 '破防' / '重创!'） */
  readonly lastDamageTag?: string;
  /** 是否已触发 50% 核心碎裂进入 Phase II */
  readonly coreShattered: boolean;
  /** 是否拥有中央节点 6.0s 超频增伤光环 */
  readonly isOverclocked: boolean;
  readonly overclockRemaining: number;
  /** AI 当前实时战术状态 */
  readonly aiState: AiTacticalState;
  /** 显示在血条旁的极简 AI 战术标签 */
  readonly aiTag: string;
  /** 当前连击数 */
  readonly comboCount: number;
  readonly isGuarding: boolean;
  readonly isArmorBroken: boolean;
}

/** 中央偏上动态赛博战况横幅数据 */
export interface BannerEvent {
  /** 单调递增事件 ID，用于前端 CSS 动画可靠重触发 */
  readonly id: number;
  readonly type: BannerType;
  readonly title: string;
  readonly subtitle?: string;
  /** CSS 强调色（如 '#00F0FF', '#FF1E8E', '#FFB800', '#FF3344'） */
  readonly accentColor: string;
  readonly sourceId?: MechaId;
  /** v5.0 事件触发方席位（支持镜像战区分左右席位） */
  readonly sourceSlot?: MatchSlot;
  readonly duration: number;
  readonly remaining: number;
}

/** 供 UI 层消费的整局 HUD 只读快照 */
export interface MatchHudSnapshot {
  readonly phase: MatchPhase;
  /** 剩余倒计时 (90.0 -> 0.0) */
  readonly timeRemaining: number;
  /** 已消耗实战时长 (0.0 -> 90.0) */
  readonly elapsedTime: number;
  /** 倒计时是否暂停（大招 0.45s 定格停表或手动暂停） */
  readonly clockPaused: boolean;
  readonly isPaused: boolean;
  readonly isOverdrive: boolean;
  readonly isArenaCollapsing: boolean;
  readonly arenaRadius: number;
  readonly cameraMode: CameraMode;
  /** 观众是否正处于鼠标拖拽自由旋镜 / 3.5s 归还窗口 */
  readonly isUserCameraOverride: boolean;
  readonly playbackSpeed: PlaybackSpeed;
  readonly quality: QualityLevel;
  readonly reducedFlash?: boolean;
  readonly muted: boolean;
  readonly p1: MechaHudState;
  readonly p2: MechaHudState;
  readonly centralNode: CentralNodeRenderState;
  readonly activeBanner: BannerEvent | null;
  readonly result: MatchResult | null;
  /** 标题页 5s 无人值守自动开战倒计时（非标题页或已取消为 null） */
  readonly autoStartCountdown: number | null;
  /** 结算页 8s 自动续播下一局倒计时（非结算页或已暂停为 null） */
  readonly autoRematchCountdown: number | null;
  readonly matchNumber: number;
  readonly fps: number;
  /** 2.35:1 电影宽银幕黑边遮幅比例 [0, 1]（>0.5 时 HUD 自动平滑淡隐让位电影演出） */
  readonly letterboxRatio: number;
  /** v4.3 是否处于大招蓄力特写阶段（Stage A+B = 1.15s，命中瞬间立即切 false 让顶栏 0.08s 满亮） */
  readonly isUltCinematicCharge?: boolean;
  /** 当前大招施放者 ID（驱动下黑边四字招式角标与强调色） */
  readonly ultCasterId?: MechaId | null;
  /** v5.0 当前大招施放者席位（镜像战零碰撞） */
  readonly ultCasterSlot?: MatchSlot | null;
  /** 当前大招四字招式角标（如 '电浆裂空' / '煌金陨星' / '熔核崩山' / '断界零闪'） */
  readonly ultMoveName?: string | null;
  /** v5.0 当前左右席位出战机甲原型 ID（供选边控制条与主题同步） */
  readonly p1MechaId?: MechaId;
  readonly p2MechaId?: MechaId;
}

// ============================================================================
// 3. 美术模块对外契约接口 (`src/art/` 实现, `src/core/` 调用)
// ============================================================================

/** 单台机甲程序化骨骼与材质控制接口 */
export interface IMechaRig {
  readonly id: MechaId;
  readonly root: THREE.Group;
  /**
   * 同步机甲姿态与骨骼动画。
   * @param state 当前帧机甲渲染只读快照
   * @param scaledDt 经 Hitstop/TimeScale 缩放后的逻辑步长（驱动骨骼、尾焰、电弧等慢动作表现）
   * @param unscaledDt 未缩放真实帧步长（驱动不随慢动作冻结的材质平滑或微效）
   */
  updatePose(state: MechaRenderState, scaledDt: number, unscaledDt: number): void;
  /** 获取指定骨骼挂点的世界坐标并写入 `out` 返回（零分配） */
  getSocketWorldPos(socket: MechaSocketName, out: THREE.Vector3): THREE.Vector3;
  /** 触发该机甲独立材质的受击闪白（绝不串色另一台机甲） */
  triggerHitFlash(intensity?: number): void;
  /** 触发能量护盾球局部受击波纹或完美弹反炽金爆闪 */
  triggerShieldHit(worldDir: THREE.Vector3, isParry?: boolean): void;
  /** 切换 Overdrive 过载发光增强态 */
  setOverdrive(active: boolean): void;
  /** 开新局前重置骨骼、闪光与状态 */
  reset(): void;
  /** 释放几何体、材质与纹理资源 */
  dispose(): void;
}

/** 竞技场双层舞台、深空奇观、屏障柱与中央节点视觉接口 */
export interface IArenaVisual {
  readonly group: THREE.Group;
  /** 每帧同步竞技场 Shader、缩圈等离子墙、屏障柱溶解、中央节点与相机相对背光 */
  update(state: ArenaRenderState, dt: number, camera: THREE.Camera): void;
  /** 在竞技场六边形全息地板上触发一圈动态冲击波涟漪 */
  triggerFloorImpact(x: number, z: number, colorHex: number, strength?: number): void;
  /** 触发指定全息屏障柱的受击涟漪闪光 */
  triggerPillarHit(pillarId: HoloPillarId, worldPos: ReadonlyVec3, colorHex: number): void;
  /** 开新局前重置地板冲击波与屏障柱视觉 */
  reset(): void;
  /** 释放舞台与背景资源 */
  dispose(): void;
}

/** 统一专精 VFX 对象池管理器接口（热循环零 GC 分配） */
export interface IVfxManager {
  /** 更新指定机甲的刀光新月拖尾 Ribbon 采样 */
  updateSlashTrail(
    unitId: MechaId,
    bladeBase: THREE.Vector3,
    bladeTip: THREE.Vector3,
    active: boolean,
    colorHex?: number,
  ): void;
  /** 清空指定机甲当前刀光拖尾 */
  clearSlashTrail(unitId: MechaId): void;

  /** 生成一枚等离子弹丸视觉实例（与逻辑侧弹丸 ID 绑定） */
  spawnProjectile(
    id: number,
    pos: ReadonlyVec3,
    vel: ReadonlyVec3,
    colorHex: number,
    radius?: number,
    length?: number,
  ): void;
  /** 更新指定逻辑 ID 弹丸的实时位置与朝向速度 */
  updateProjectile(id: number, pos: ReadonlyVec3, vel: ReadonlyVec3): void;
  /** 销毁指定逻辑 ID 弹丸视觉，可选触发命中爆散火花 */
  removeProjectile(id: number, explode?: boolean, impactNormal?: ReadonlyVec3): void;

  /** 发射一条双层电离激光 / 电磁轨道炮 / 脉冲长枪光束（含首尾能量球核） */
  spawnBeam(
    origin: ReadonlyVec3,
    end: ReadonlyVec3,
    colorHex: number,
    radius?: number,
    duration?: number,
  ): void;

  /** 更新蓄力光圈与红色/品红激光瞄准预警线 */
  updateChargeEffect(
    unitId: MechaId,
    muzzlePos: ReadonlyVec3,
    targetPos: ReadonlyVec3,
    chargeRatio: number,
    colorHex: number,
    showWarningLine?: boolean,
  ): void;
  /** 清除指定机甲的蓄力光圈与预警线 */
  clearChargeEffect(unitId: MechaId): void;

  /** 生成月牙剑气 / 巨型次元断空剑气飞行能量波 */
  spawnEnergyWave(
    origin: ReadonlyVec3,
    direction: ReadonlyVec3,
    colorHex: number,
    width?: number,
    length?: number,
    speed?: number,
    duration?: number,
  ): void;

  /** 生成方向性拉伸金属火星丝粒子 */
  spawnHitSparks(
    pos: ReadonlyVec3,
    normal: ReadonlyVec3,
    colorHex: number,
    count?: number,
    intensity?: number,
  ): void;

  /** 生成护盾击破 / 屏障柱消散的六边形自旋晶体碎片 */
  spawnShieldBreak(pos: ReadonlyVec3, colorHex: number, count?: number): void;

  /** 生成多阶段爆炸火球并触发动态特效点光源池照亮舞台与装甲 */
  spawnExplosion(
    pos: ReadonlyVec3,
    colorHex: number,
    scale?: number,
    lightIntensity?: number,
  ): void;

  /** 生成地面或空间扩散冲击波圆环 */
  spawnShockwave(
    pos: ReadonlyVec3,
    colorHex: number,
    maxRadius?: number,
    duration?: number,
    tiltNormal?: ReadonlyVec3,
  ): void;
  /** 生成 NormalBlending 暗黑物理浓烟（爆炸/落地/破盾重量感） */
  spawnSmokeBurst?(pos: ReadonlyVec3, count?: number, scale?: number): void;
  /** 生成带重力、地面弹跳与金属反光的 PBR 实体金属碎甲残骸 */
  spawnMetalDebris?(
    pos: ReadonlyVec3,
    normal: ReadonlyVec3,
    count?: number,
    colorHex?: number,
  ): void;
  /** 生成炮口/重击方向性瞬态空气激波环 */
  spawnMuzzleShockRing?(
    pos: ReadonlyVec3,
    direction: ReadonlyVec3,
    colorHex: number,
    scale?: number,
  ): void;
  /** 生成 Phase II / 破盾关节高压泄压蒸汽 */
  spawnSteamVent?(pos: ReadonlyVec3, direction?: ReadonlyVec3): void;

  /** 生成一帧高速冲刺 / 量子瞬步全息残影 */
  spawnAfterimage(
    unitId: MechaId,
    position: ReadonlyVec3,
    yaw: number,
    colorHex: number,
    isDashing?: boolean,
  ): void;

  /** 触发完美弹反炽金冲击波与瞬态高光爆发 */
  spawnParryBurst(pos: ReadonlyVec3, colorHex?: number): void;

  /** 触发 50% 核心碎裂震波与觉醒能量爆发 */
  spawnCoreShatter(pos: ReadonlyVec3, colorHex: number): void;

  /** 触发终极必杀能量全屏/机身爆气特效 */
  spawnUltBurst(unitId: MechaId, pos: ReadonlyVec3, colorHex: number): void;
  /** v4.3 生成雷电将军级黑芯紫/金空间撕裂斜斩裂隙（NormalBlending 绝不糊白） */
  spawnUltSlashRift?(
    origin: ReadonlyVec3,
    target: ReadonlyVec3,
    colorHex: number,
    scale?: number,
  ): void;
  /** v4.3 生成整局留存的停机坪永久焦坑/辐射裂纹/犁地熔融拖痕（reset 清零） */
  spawnFloorScorch?(
    pos: ReadonlyVec3,
    kind: 'crater' | 'skid',
    colorHex: number,
    radius?: number,
    yaw?: number,
  ): void;
  /** v5.5 根据技能 vfxPreset 结构化分派差异化 3D 几何特效（禁止仅改色复用） */
  spawnSkillVfx?(
    preset: VfxPresetId,
    origin: ReadonlyVec3,
    direction: ReadonlyVec3,
    targetPos: ReadonlyVec3,
    colorHex: number,
    scale?: number,
    casterId?: MechaId,
  ): void;

  /** 使用逻辑缩放步长更新全部活跃 VFX（慢动作下火星与刀光同步凝滞） */
  update(scaledDt: number): void;
  /** 局间重置清空所有活跃特效实例（零内存泄漏） */
  reset(): void;
  /** 释放全部 InstancedMesh、几何体与 Shader 材质 */
  dispose(): void;
}

/** 纯 Web Audio API 程序化科幻音效与动态配乐接口 */
export interface IAudioEngine {
  /** 在用户首次交互时解锁 AudioContext */
  unlock(): void;
  /** 返回底层 AudioContext 是否已真正进入 running 态 */
  isRunning?(): boolean;
  setMuted(muted: boolean): void;
  isMuted(): boolean;
  startBgm(): void;
  stopBgm(): void;
  /** 快捷切换 Overdrive 过载配乐/滤波态 */
  setOverdrive(active: boolean): void;
  /** 设置目标 BGM 情绪阶段（调度器将在下一 4/4 小节首拍无痕变速升调） */
  setBgmStage(stage: BgmStage): void;
  /** 播放程序化战斗音效（内部带同类节流与 14 并发声部软限幅保护） */
  playSfx(name: SfxType, intensity?: number): void;
  /** v4.3 大招爆发前瞬时抽空静默（Audio Vacuum，结束自动弹回当前 BGM 阶段频点） */
  triggerAudioVacuum?(durationSec?: number, depth?: number): void;
  /** v5.0 正式纳入大招满能就绪轻提示音 */
  playUltReadyChime?(): void;
  /** v5.0 正式纳入 0.40s 爆拳预兆蓄能音效（按席位或机体 ID 隔离，支持镜像战） */
  startUltTelegraphCharge?(slot: MatchSlot | string, durationSec?: number): void;
  /** v5.0 停止指定席位（省略时停止全部）预兆蓄能音效 */
  stopUltTelegraphCharge?(slot?: MatchSlot | string): void;
  /** 可选：触发中文球场宿敌/热血解说战斗语音（内置防吵冷却与优先级） */
  speakBattleEvent?(
    event:
      | 'match_start'
      | 'big_hit'
      | 'combo'
      | 'parry'
      | 'guard_crush'
      | 'fist_clash'
      | 'ult'
      | 'ko',
    options?: {
      readonly actor?: MatchSlot;
      readonly mechaId?: MechaId;
      readonly speakerMechaId?: MechaId;
      readonly p1Won?: boolean;
      readonly comboCount?: number;
    },
  ): void;
  dispose(): void;
}

/** Three.js HDR 后处理渲染管线接口 (Render -> Bloom -> Output -> VignetteChromatic + ImpactFrame) */
export interface IRenderPipeline {
  readonly renderer: THREE.WebGLRenderer;
  readonly domElement: HTMLCanvasElement;
  setQuality(quality: QualityLevel): void;
  getQuality(): QualityLevel;
  /** 护眼柔和特效模式：抑制冲击帧闪屏、强色散脉冲与大招剧烈明暗跳变 */
  setReducedFlash?(enabled: boolean): void;
  isReducedFlash?(): boolean;
  setOverdrive(active: boolean): void;
  /** v4.3 设置大招舞台压暗去饱和强度 [0, 1] 与主题强调色（豁免高饱和电弧） */
  setUltDim?(intensity: number, accentHex?: number): void;
  /** 触发重击 / 完美弹反 / KO 瞬间的径向色散脉冲 [0, 1] */
  triggerChromaticPulse(intensity: number): void;
  /** 触发 2~3 帧（33~68ms）电影原画级冲击帧（v5.0 新增可选第 3 参通用色/斜角覆盖） */
  triggerImpactFrame?(
    style: ImpactFrameStyle,
    durationSec?: number,
    override?: ImpactFrameOverride,
  ): void;
  resize(width: number, height: number): void;
  render(dt: number): void;
  dispose(): void;
}

/** `src/art/index.ts` 统一装配出的完整美术运行上下文 */
export interface IArtContext {
  readonly scene: THREE.Scene;
  readonly pipeline: IRenderPipeline;
  readonly arena: IArenaVisual;
  readonly rigs: Record<MechaId, IMechaRig>;
  readonly vfx: IVfxManager;
  readonly audio: IAudioEngine;
  /** 每帧同步环境光照与相机相对轮廓背光 */
  updateEnvironment(camera: THREE.Camera, arenaState: ArenaRenderState, dt: number): void;
  /** v5.0 可选局间热切换双机对阵并重建双 Rig */
  setMatchup?(matchup: MatchupConfig): void;
  /** 局间重置全部视觉特效、舞台状态与机甲姿态 */
  reset(): void;
  /** 销毁全部 GPU/Audio 资源 */
  dispose(): void;
}

/** `src/art/index.ts` 工厂函数签名（v5.0 新增可选第 4 参 matchup） */
export type CreateArtContextFn = (
  container: HTMLElement,
  camera: THREE.PerspectiveCamera,
  initialQuality?: QualityLevel,
  matchup?: MatchupConfig,
) => IArtContext;

// ============================================================================
// 4. 统计、结算与电影导演镜头事件 (Stats, Results & Director Camera)
// ============================================================================

/** 单台机甲单局战绩统计 */
export interface MechaMatchStats {
  readonly id: MechaId;
  /** v5.0 对局席位（支持镜像战独立区分 1/2 号席战绩） */
  readonly slot?: MatchSlot;
  /** 总有效输出伤害（主装甲 + 护盾） */
  readonly damageDealt: number;
  /** 总承受伤害 */
  readonly damageTaken: number;
  /** 对敌护盾造成的伤害 */
  readonly shieldDamageDealt: number;
  /** 击破敌方护盾次数 */
  readonly armorBreaksInflicted: number;
  /** 自身护盾被击破次数 */
  readonly armorBreaksSuffered: number;
  /** 完美弹反成功次数 */
  readonly perfectParries: number;
  /** 最高单次连击数 */
  readonly maxCombo: number;
  /** 夺取中央超载节点次数 */
  readonly nodesCaptured: number;
  /** 释放终极必杀次数 */
  readonly ultsUsed: number;
  /** 是否触发过 50% 核心碎裂 */
  readonly coreShattered: boolean;
  /** 终局剩余主装甲 HP */
  readonly finalHp: number;
  /** 终局剩余主装甲比例 [0, 1] */
  readonly finalHpRatio: number;
  /** 终局剩余护盾值 */
  readonly finalShield: number;
}

/** 单局结算数据（供结算浮层展示与多局验收统计） */
export interface MatchResult {
  readonly winner: MechaId;
  readonly loser: MechaId;
  /** v5.0 胜负席位（支持对调与镜像战） */
  readonly winnerSlot?: MatchSlot;
  readonly loserSlot?: MatchSlot;
  readonly reason: MatchEndReason;
  /** 本局实际战斗时长 (秒，不含开场 Drop-in 与大招定格停表) */
  readonly duration: number;
  /** 本局 AI 性格微扰随机种子 */
  readonly seed: number;
  /** 兼容旧调用方的按机甲 ID 索引战绩 */
  readonly stats: Record<MechaId, MechaMatchStats>;
  /** v5.0 主索引：按席位存储战绩，镜像战零键碰撞 */
  readonly slotStats?: Readonly<Record<MatchSlot, MechaMatchStats>>;
}

/** 高优先级电影导演镜头演出事件类型 (L1 ~ L4) */
export type DirectorCameraEventType =
  | 'perfect_parry'
  | 'armor_break'
  | 'core_shatter'
  | 'ult_startup'
  | 'ko'
  | 'fist_clash'
  | 'aerial_slam';

/**
 * 360° 智能导演镜事件（优先级：L4 KO > L3 必杀 > L2 破盾/碎核 > L1 弹反 > L0 常规）
 */
export interface DirectorCameraEvent {
  readonly type: DirectorCameraEventType;
  /** 镜头优先级等级（数值越大优先级越高） */
  readonly priority: 1 | 2 | 3 | 4;
  /** 镜头核心焦点机体（如受击方、弹反方、放大招方或胜者） */
  readonly focusUnit: MechaId;
  /** 构图辅助机体 */
  readonly otherUnit: MechaId;
  /** v5.0 焦点席位与辅机席位（彻底消除对调/镜像战锁错镜头） */
  readonly focusSlot?: MatchSlot;
  readonly otherSlot?: MatchSlot;
  /** v5.0 可选大招冲击帧强调色与斜斩倾角覆盖 */
  readonly impactAccentHex?: number;
  readonly impactAngleRad?: number;
  /** 事件触发瞬间焦点世界坐标 */
  readonly focusPos: ReadonlyVec3;
  /** 碰撞/爆点世界坐标（可选） */
  readonly impactPos?: ReadonlyVec3;
  /** 电影特写演出持续时间 (秒) */
  readonly duration: number;
  /** 触发瞬间的相机震屏强度 (m) */
  readonly shakeIntensity: number;
}

/** 360° 电影导演镜头每帧输入契约（v5.0 上提至全局类型，支持 MatchSlot 席位追踪） */
export interface DirectorCameraFrameInput {
  readonly phase: MatchPhase;
  readonly introProgress: number;
  readonly p1: MechaRenderState;
  readonly p2: MechaRenderState;
  readonly arenaRadius: number;
  readonly winnerId: MechaId | null;
  readonly winnerSlot?: MatchSlot | null;
  readonly lastAttacker: MechaId | null;
  readonly lastAttackerSlot?: MatchSlot | null;
  readonly playbackSpeed: number;
  /** 可选：0.40s 爆拳预兆进度 [0, 1] */
  readonly ultTelegraph?: number;
  readonly ultTelegraphUnit?: MechaId | null;
  readonly ultTelegraphSlot?: MatchSlot | null;
}

/** 观战控制台 UI -> 游戏引擎指令回调契约 */
export interface SpectatorControls {
  startDuel(): void;
  restartDuel(): void;
  togglePause(): void;
  setCameraMode(mode: CameraMode): void;
  setPlaybackSpeed(speed: PlaybackSpeed): void;
  setQuality(quality: QualityLevel): void;
  setReducedFlash?(enabled: boolean): void;
  toggleMute(): void;
  cancelAutoCountdown(): void;
  /** v5.0 可选局间换机对阵切换回调 */
  setMatchup?(matchup: MatchupConfig): void;
}
