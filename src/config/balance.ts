/**
 * AEGIS ZERO // 机甲决斗 - 核心战斗数值与系统配置（唯一真源 Single Source of Truth）
 * 严格对齐 docs/GDD.md (v2.0)、src/types/game.ts 类型契约与 docs/BALANCE.md 仿真验证结果。
 * 零外部运行时依赖，可被游戏引擎、AI 决策、导演镜头及 Node.js 数值仿真脚本直接引用。
 */

// ============================================================================
// 基础类型定义（与 src/types/game.ts 字面量联合 100% 严格等价对齐）
// ============================================================================

export type MechaId = string;
export type LegacyMechaId = 'valkyrie' | 'ronin';
export type MatchSlot = 'p1' | 'p2';

export type AiTacticalState =
  | 'CONTEST_NODE'
  | 'BURST_EXECUTE'
  | 'REACTIVE_DEFENSE'
  | 'AGGRO_PRESSURE'
  | 'ZONING_FOOTSIES'
  | 'SHIELD_RECOVERY';

/** 兼容别名 */
export type AIStateId = AiTacticalState;

export type CameraMode = 'auto_cinematic' | 'orbital' | 'follow_p1' | 'follow_p2';

/** 兼容别名 */
export type CameraModeId = CameraMode;

export type PlaybackSpeed = 0.5 | 1.0 | 1.5;

export type HoloPillarId = 'north' | 'south';

export type ThreatCategory = 'lightRanged' | 'melee' | 'heavyCannon' | 'ultimate';

export type TieBreakerMetric = 'hullHpPercent' | 'shieldHp' | 'totalDamageDealt';

export interface Vec3Tuple {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

// ============================================================================
// 1. 赛制与全局节奏配置 (MATCH_CONFIG)
// ============================================================================

export interface CoreShatterConfig {
  /** 触发阈值（主装甲 HP 占比） */
  readonly triggerHpRatio: number;
  /** 强制截断溢出伤害并清除 ARMOR BREAK */
  readonly clampOverflowDamage: boolean;
  readonly clearArmorBreak: boolean;
  /** 震退敌机距离 (m) */
  readonly knockbackDistance: number;
  /** 碎核瞬间无敌时长 (s) */
  readonly invincibleDuration: number;
  /** 立即回复最大护盾比例 */
  readonly shieldRestoreRatio: number;
  /** 立即获得必杀槽 (%) */
  readonly ultimateGain: number;
}

export interface OverdriveProtocolConfig {
  /** 触发时刻 (s) */
  readonly startTime: number;
  /** 全伤害倍率 */
  readonly damageMultiplier: number;
  /** 必杀基础被动充能速率 (%/s)，对齐 COMBAT_RULES_CONFIG.ultimate.passiveRateOverdrive */
  readonly ultimatePassiveRate: number;
  /** 护盾自然回复延迟延长 (s) */
  readonly shieldRegenDelay: number;
  /** Overdrive 期攻击节奏提速倍率（控制在 1.35~1.55 区间，平滑收尾无割裂感） */
  readonly aiCadenceSpeedMultiplier: number;
  /** 是否清除场内 2 根全息屏障柱 */
  readonly clearPillars: boolean;
}

export interface ArenaCollapseConfig {
  /** 缩圈开始时刻 (s) */
  readonly startTime: number;
  /** 缩圈持续时长 (s)，T=80s 锁定终局圈 */
  readonly duration: number;
  /** 初始半径 (m) */
  readonly startRadius: number;
  /** 终局锁定半径 (m) */
  readonly endRadius: number;
  /** 触碰猩红缩圈边界的持续灼烧伤害 (HP/s) */
  readonly wallBurnDps: number;
  /** 触发缩圈灼烧的距墙边缘容差 (m) */
  readonly wallBurnEdgeTolerance: number;
}

export interface MatchConfig {
  /** 固定逻辑步长 (60Hz) */
  readonly fixedTimeStep: number;
  /** 开场高空降落演出时长 (s)，不计入 90s 战斗时钟 */
  readonly dropInDuration: number;
  /** 单局最大战斗时长 (s) */
  readonly maxDuration: number;
  /** 无操作自动开打延迟 (s) */
  readonly autoStartIdleTimeout: number;
  /** 结算后自动重开倒计时 (s) */
  readonly rematchAutoCountdown: number;
  /** 观战倍速档位（与 PlaybackSpeed 强类型严格对齐） */
  readonly speedPresets: readonly PlaybackSpeed[];
  /** 50% 主装甲核心碎裂保护配置 */
  readonly coreShatter: CoreShatterConfig;
  /** T=48s 终局过载协议（v7.4 压缩 60s 节奏） */
  readonly overdrive: OverdriveProtocolConfig;
  /** T=56s 边界缩圈 */
  readonly arenaCollapse: ArenaCollapseConfig;
  /** 90s 耗尽判胜优先级 */
  readonly tieBreakerOrder: readonly TieBreakerMetric[];
}

export const MATCH_CONFIG: MatchConfig = {
  fixedTimeStep: 1 / 60,
  dropInDuration: 2.4,
  maxDuration: 90.0,
  autoStartIdleTimeout: 5.0,
  rematchAutoCountdown: 8.0,
  speedPresets: [0.5, 1.0, 1.5],
  coreShatter: {
    triggerHpRatio: 0.5,
    clampOverflowDamage: true,
    clearArmorBreak: true,
    knockbackDistance: 7.0,
    invincibleDuration: 0.8,
    shieldRestoreRatio: 0.75,
    ultimateGain: 18,
  },
  overdrive: {
    startTime: 48.0,
    damageMultiplier: 1.35,
    ultimatePassiveRate: 2.70,
    shieldRegenDelay: 5.5,
    aiCadenceSpeedMultiplier: 1.42,
    clearPillars: true,
  },
  arenaCollapse: {
    startTime: 56.0,
    duration: 12.0,
    startRadius: 19.0,
    endRadius: 9.5,
    wallBurnDps: 25,
    wallBurnEdgeTolerance: 0.15,
  },
  tieBreakerOrder: ['hullHpPercent', 'shieldHp', 'totalDamageDealt'],
};

// ============================================================================
// 2. 竞技场与中央超载节点配置 (ARENA_CONFIG)
// ============================================================================

export interface PillarConfig {
  readonly id: HoloPillarId;
  readonly position: Vec3Tuple;
  readonly radius: number;
  readonly height: number;
}

export interface OverdriveNodeConfig {
  readonly position: Vec3Tuple;
  /** 占领圈半径 (m) */
  readonly captureRadius: number;
  /** 节点激活时刻表 (s) */
  readonly spawnTimes: readonly number[];
  /** 提前预警时长 (s) */
  readonly warningLeadTime: number;
  /** 单次激活最大存续时长 (s)，超时无人夺取则休眠 */
  readonly maxActiveDuration: number;
  /** 单方纯占圈所需累计时长 (s) */
  readonly captureDuration: number;
  /** 双方同时在圈内时是否暂停进度并触发 CONTESTED */
  readonly pauseWhenContested: boolean;
  /** 对手接管占领圈时清空原占领进度的速率倍率 (s/s) */
  readonly contestOverwriteRate: number;
  /** 圈内无人时占领进度回退速率 (s/s) */
  readonly decayRatePerSec: number;
  /** 夺取立即回复护盾值（护盾未破时生效） */
  readonly rewardShieldRestore: number;
  /** 破盾重启冷却期间夺取节点时，缩短剩余重启冷却的比例（防 80 点纸盾二次秒破） */
  readonly rewardShieldBrokenRebootReduction: number;
  /** 夺取立即获得必杀槽 (%) */
  readonly rewardUltimateGain: number;
  /** 夺取后超频增伤倍率 */
  readonly rewardDamageMultiplier: number;
  /** 超频增伤持续时长 (s) */
  readonly rewardBuffDuration: number;
}

export interface ArenaConfig {
  /** 圆形轨道决斗台半径 (m)，直径 38m */
  readonly radius: number;
  /** 外圈等离子墙高度 (m) */
  readonly wallHeight: number;
  /** 击飞撞击外墙额外伤害 */
  readonly wallBounceDamage: number;
  /** 撞墙额外伤害是否直接穿透护盾作用于主装甲（true = 环境直伤，避免墙弹重复刷破盾） */
  readonly wallBounceBypassesShield: boolean;
  /** 撞墙后向场内回弹距离 (m) */
  readonly wallBounceDistance: number;
  /** 触发撞墙伤害所需的最小击退剩余距离阈值 (m) */
  readonly wallBounceTriggerKnockback: number;
  /** 撞墙伤害内置冷却 (s)，防止连续贴墙反复弹伤 */
  readonly wallBounceInternalCooldown: number;
  /** 双机甲初始出生点 */
  readonly spawnPositions: Readonly<Record<MechaId, Vec3Tuple>>;
  /** 2 根对称全息屏障柱（ID 严格对齐 HoloPillarId: 'north' | 'south'） */
  readonly pillars: readonly [PillarConfig, PillarConfig];
  /** 蓄力重炮穿透屏障柱后的伤害保留倍率（衰减 40% -> 保留 60%） */
  readonly pillarHeavyPierceDamageMultiplier: number;
  /** 常规轻远程是否被屏障柱完全阻挡 */
  readonly pillarBlocksLightRanged: boolean;
  /** 终极必杀是否无视屏障柱 */
  readonly pillarUltimateIgnores: boolean;
  /** 中央超载能量节点 */
  readonly overdriveNode: OverdriveNodeConfig;
}

export const SPAWN_POSITIONS_BY_SLOT: Readonly<Record<MatchSlot, Vec3Tuple>> = {
  p1: { x: -11.0, y: 0, z: 0 },
  p2: { x: 11.0, y: 0, z: 0 },
};

export const ARENA_CONFIG: ArenaConfig = {
  radius: 19.0,
  wallHeight: 3.5,
  wallBounceDamage: 35,
  wallBounceBypassesShield: true,
  wallBounceDistance: 3.2,
  wallBounceTriggerKnockback: 2.2,
  wallBounceInternalCooldown: 4.0,
  spawnPositions: {
    valkyrie: { x: -11.0, y: 0, z: 0 },
    ronin: { x: 11.0, y: 0, z: 0 },
  },
  pillars: [
    { id: 'north', position: { x: 0, y: 0, z: 7.5 }, radius: 1.3, height: 2.5 },
    { id: 'south', position: { x: 0, y: 0, z: -7.5 }, radius: 1.3, height: 2.5 },
  ],
  pillarHeavyPierceDamageMultiplier: 0.6,
  pillarBlocksLightRanged: true,
  pillarUltimateIgnores: true,
  overdriveNode: {
    position: { x: 0, y: 0, z: 0 },
    captureRadius: 3.0,
    spawnTimes: [15, 35, 55, 68, 80],
    warningLeadTime: 3.0,
    maxActiveDuration: 11.0,
    captureDuration: 1.8,
    pauseWhenContested: true,
    contestOverwriteRate: 1.4,
    decayRatePerSec: 0.35,
    rewardShieldRestore: 80,
    rewardShieldBrokenRebootReduction: 0.4,
    rewardUltimateGain: 16,
    rewardDamageMultiplier: 1.2,
    rewardBuffDuration: 6.0,
  },
};

// ============================================================================
// 3. 四维资源与核心战斗规则配置 (COMBAT_RULES_CONFIG)
// ============================================================================

export interface ShieldRulesConfig {
  /** 常规期未受击自然回盾延迟 (s) */
  readonly regenDelayNormal: number;
  /** Overdrive 期未受击自然回盾延迟 (s) */
  readonly regenDelayOverdrive: number;
  /** 护盾击破 (ARMOR BREAK) 瘫痪硬直时长 (s) */
  readonly armorBreakStunDuration: number;
  /** 仅在 ARMOR BREAK 瘫痪期内的主装甲易伤倍率 */
  readonly armorBreakVulnerabilityMultiplier: number;
  /** 成功击破敌方护盾瞬间，攻击方剩余普攻/近战冷却的保留比例（确保能衔接 1.15s 破盾处决窗） */
  readonly armorBreakAttackerCooldownKeepRatio: number;
  /** 瘫痪结束后无盾重启冷却时长 (s)，稳控在 10~13s 区间 */
  readonly rebootCooldown: number;
  /** 重启冷却完成时立即回复的护盾比例 */
  readonly rebootRestoreRatio: number;
  /** 蓄力重炮与终极必杀对护盾的穿透直伤比例 */
  readonly heavyAndUltPierceRatio: number;
}

export interface ActiveGuardRulesConfig {
  /** 主动举盾对护盾伤害与主装甲伤害的双重减伤比例 */
  readonly damageReduction: number;
  /** 举盾期间移动速度倍率 */
  readonly moveSpeedMultiplier: number;
  /** 举盾持续消耗 Boost 速率 (Boost/s) */
  readonly boostDrainPerSec: number;
  /** 展开主动举盾所需的最低 Boost 门槛 */
  readonly minBoostToActivate: number;
  /** 收盾后摇 (s) */
  readonly releaseRecovery: number;
  /** 正面有效格挡与弹反扇角 (度)，背身受击不可格挡/弹反 */
  readonly frontArcDeg: number;
  /** 主动举盾是否免疫常规受击硬直与击退 */
  readonly immuneToHitstunAndKnockback: boolean;
  /** 护盾击破重启冷却期间（无盾暴露期）是否禁用持续主动举盾（仍允许闪避与瞬间弹反） */
  readonly disabledDuringShieldReboot: boolean;
}

export interface PerfectParryRulesConfig {
  /** 命中前触发完美弹反的时间窗 (s)，60fps 下为 9 帧 */
  readonly windowDuration: number;
  /** 完美弹反内置冷却 (s)，防止 AI 高频连刷 */
  readonly internalCooldown: number;
  /** 触发弹反所需的最低 Boost 门槛 */
  readonly minBoostToAttempt: number;
  /** 终极必杀不可被完美弹反 */
  readonly ultimateUnparryable: boolean;
}

export interface BoostRulesConfig {
  /** 推进槽上限 */
  readonly max: number;
  /** 单次冲刺/相位步消耗 */
  readonly dashCost: number;
  /** 停耗后开始回复的延迟 (s) */
  readonly regenDelay: number;
  /** 自然回复速率 (Boost/s) */
  readonly regenRate: number;
  /** 耗空后过热惩罚无法冲刺时长 (s) */
  readonly overheatLockDuration: number;
  /** 过热锁定结束瞬间恢复的基础保底 Boost */
  readonly overheatRecoveryBoost: number;
}

export interface UltimateRulesConfig {
  /** 必杀槽上限 (%) */
  readonly max: number;
  /** 开局初始必杀槽 (%)，v7.3 缩短首波大招启动等待至 ~18–22s */
  readonly startingEnergy: number;
  /** 常规期被动充能速率 (%/s) */
  readonly passiveRateNormal: number;
  /** Overdrive 期被动充能速率 (%/s) */
  readonly passiveRateOverdrive: number;
  /** 每造成 100 点主装甲等效伤害获得的必杀槽 (%) */
  readonly gainPer100DamageDealt: number;
  /** 每承受 100 点主装甲等效伤害获得的必杀槽 (%) */
  readonly gainPer100DamageTaken: number;
  /** 护盾吸收伤害转必杀充能的折算权重（0.20 避免纯刷盾溢出，配合 v7.3 充能将每机大招稳控在 2–3 次） */
  readonly shieldDamageChargeWeight: number;
  /** 必杀施放期间霸体减伤比例（双机对轰互不打断） */
  readonly superArmorDamageReduction: number;
  /** 必杀启动低角英雄定格停表时长 (s)，不消耗 90s 战斗时钟 */
  readonly freezePauseDuration: number;
}

export interface CombatRulesConfig {
  readonly shield: ShieldRulesConfig;
  readonly activeGuard: ActiveGuardRulesConfig;
  readonly perfectParry: PerfectParryRulesConfig;
  readonly boost: BoostRulesConfig;
  readonly ultimate: UltimateRulesConfig;
  /** 重击/终结击飞后的受身保护无敌时长 (s)，防止无限贴墙连死 */
  readonly heavyKnockdownResetInvulnSec: number;
  /** 轻远程滑步射击时的移动速度保留比例 */
  readonly rangedLightMoveSpeedRatio: number;
  /** 击退速度换算倍率（speed = max(minSpeed, distance * speedFactor)） */
  readonly knockbackSpeedFactor: number;
  readonly knockbackMinSpeed: number;
  /** 双机碰撞半径 (m) */
  readonly mechaBodyCollisionRadius: number;
}

export const COMBAT_RULES_CONFIG: CombatRulesConfig = {
  shield: {
    regenDelayNormal: 4.0,
    regenDelayOverdrive: 5.5,
    armorBreakStunDuration: 1.15,
    armorBreakVulnerabilityMultiplier: 1.2,
    armorBreakAttackerCooldownKeepRatio: 0.30,
    rebootCooldown: 12.8,
    rebootRestoreRatio: 0.6,
    heavyAndUltPierceRatio: 0.25,
  },
  activeGuard: {
    damageReduction: 0.65,
    moveSpeedMultiplier: 0.35,
    boostDrainPerSec: 20,
    minBoostToActivate: 12,
    releaseRecovery: 0.12,
    frontArcDeg: 140,
    immuneToHitstunAndKnockback: true,
    disabledDuringShieldReboot: true,
  },
  perfectParry: {
    windowDuration: 0.15,
    internalCooldown: 1.6,
    minBoostToAttempt: 10,
    ultimateUnparryable: true,
  },
  boost: {
    max: 100,
    dashCost: 32,
    regenDelay: 0.55,
    regenRate: 42,
    overheatLockDuration: 1.2,
    overheatRecoveryBoost: 35,
  },
  ultimate: {
    max: 100,
    startingEnergy: 26,
    passiveRateNormal: 1.70,
    passiveRateOverdrive: 2.70,
    gainPer100DamageDealt: 7.8,
    gainPer100DamageTaken: 8.8,
    shieldDamageChargeWeight: 0.2,
    superArmorDamageReduction: 0.6,
    freezePauseDuration: 1.65,
  },
  heavyKnockdownResetInvulnSec: 0.48,
  rangedLightMoveSpeedRatio: 0.72,
  knockbackSpeedFactor: 4.5,
  knockbackMinSpeed: 12.0,
  mechaBodyCollisionRadius: 0.9,
};

// ============================================================================
// 4. 宿命双机甲差异化招式与属性配置 (MECHA_CONFIGS)
// ============================================================================

export interface MechaVisualPalette {
  /** CSS 字符串色值（供 HUD / 赛博横幅使用） */
  readonly primaryHex: string;
  readonly secondaryHex: string;
  readonly accentHex: string;
  readonly coreGlowHex: string;
  readonly thrusterGlowHex: string;
  /** 数值型十六进制色值（供 Three.js Material / IVfxManager 直接传参） */
  readonly primaryColor: number;
  readonly secondaryColor: number;
  readonly accentColor: number;
  readonly coreGlowColor: number;
  readonly thrusterGlowColor: number;
}

export interface DashConfig {
  readonly name: string;
  /** 冲刺位移距离 (m) */
  readonly distance: number;
  /** 冲刺动作总时长 (s) */
  readonly duration: number;
  /** 冲刺期间无敌帧时长 (s) */
  readonly invincibleDuration: number;
  /** 冷却时间 (s) */
  readonly cooldown: number;
  /** Boost 消耗 */
  readonly boostCost: number;
  /** 是否附带短距相位隐身特效 */
  readonly phaseStealth: boolean;
}

export interface MeleeStepConfig {
  readonly stepIndex: 1 | 2 | 3;
  readonly name: string;
  /** 单段命中次数（如女武神 2 段回旋双刃为 2 连击 22×2） */
  readonly hitCount: number;
  /** 每次命中基础伤害 */
  readonly damagePerHit: number;
  /** 本段总基础伤害（hitCount * damagePerHit） */
  readonly totalDamage: number;
  /** 对被动护盾的破盾倍率 */
  readonly shieldMultiplier: number;
  /** 前摇 (s) */
  readonly startup: number;
  /** 有效判定时长 (s) */
  readonly active: number;
  /** 后摇 (s) */
  readonly recovery: number;
  /** 攻击判定射程 (m)（含刀身或剑气延伸距离，独立于吸附位移上限） */
  readonly range: number;
  /** 吸附突进触发范围 (m) */
  readonly lungeMaxRange: number;
  /** 吸附突进位移上限 (m) */
  readonly lungeDistance: number;
  /** 攻击扇区角度 (度) */
  readonly arcDeg: number;
  /** 命中击退距离 (m) */
  readonly knockback: number;
  /** 命中受击硬直 (s) */
  readonly hitstun: number;
  /** 是否重击级别（决定顿帧、震屏与受身重置） */
  readonly isHeavyHit: boolean;
}

export interface DashAttackConfig {
  readonly name: string;
  readonly damage: number;
  readonly shieldMultiplier: number;
  readonly startup: number;
  readonly active: number;
  readonly recovery: number;
  /** 突进位移距离 (m)，浪人回马斩为 0（发射剑气波） */
  readonly lungeDistance: number;
  /** 攻击有效射程 (m) */
  readonly range: number;
  /** 是否作为远程剑气波发出（0 表示近战判定） */
  readonly projectileSpeed: number;
  readonly knockback: number;
  readonly hitstun: number;
  /** 命中或触发破盾后是否可无缝衔接近战 2 段 */
  readonly chainsIntoMeleeStep2: boolean;
}

export interface RangedLightConfig {
  readonly name: string;
  /** 单次发射弹丸数（女武神 2 连发，浪人 3 枚扇形散射） */
  readonly projectileCount: number;
  /** 发射模式：连发 vs 扇形齐射 */
  readonly pattern: 'burst' | 'spread';
  /** 连发间隔 (s)（pattern='burst' 时由延迟发射队列精准执行） */
  readonly burstInterval: number;
  /** 扇形总展开角度 (度)（pattern='spread' 有效） */
  readonly spreadTotalAngleDeg: number;
  /** 瞄准自然散布半角 (度)，模拟高速机动射击误差 */
  readonly aimJitterDeg: number;
  /** 单枚弹丸基础伤害 */
  readonly damagePerProjectile: number;
  /** 单次齐射对同一目标的第 3 枚起伤害衰减倍率（女武神 1.0，浪人 0.5） */
  readonly thirdHitDecayMultiplier: number;
  /** 单次齐射对同一目标伤害上限 */
  readonly maxTotalDamagePerVolley: number;
  /** 对护盾倍率 */
  readonly shieldMultiplier: number;
  /** 弹速 (m/s) */
  readonly projectileSpeed: number;
  /** 弹丸碰撞半径 (m) */
  readonly projectileRadius: number;
  /** 最大射程 (m) */
  readonly maxRange: number;
  readonly startup: number;
  readonly recovery: number;
  readonly cooldown: number;
  readonly knockback: number;
  readonly hitstun: number;
}

export interface HeavyCannonConfig {
  readonly name: string;
  readonly damage: number;
  readonly shieldMultiplier: number;
  readonly shieldPierceRatio: number;
  /** 蓄力预警时长 (s) */
  readonly chargeDuration: number;
  readonly recovery: number;
  readonly cooldown: number;
  /** 弹速 (m/s) */
  readonly projectileSpeed: number;
  readonly projectileRadius: number;
  readonly maxRange: number;
  readonly knockback: number;
  readonly hitstun: number;
}

export interface ParryCounterConfig {
  readonly name: string;
  /** 弹反近战：对攻击者造成的反击伤害 */
  readonly meleeCounterDamage: number;
  /** 弹反近战：反击射程 (m) */
  readonly meleeCounterRange: number;
  /** 弹反近战：击退敌机距离 (m) */
  readonly meleeCounterKnockback: number;
  /** 弹反近战：使敌方陷入的硬直时长 (s) */
  readonly meleeAttackerStagger: number;
  /** 弹反近战：自身回复 Boost */
  readonly meleeBoostRestore: number;
  /** 弹反近战：自身获得必杀槽 (%) */
  readonly meleeUltimateGain: number;
  /** 弹反远程模式：reflect=原弹反射(女武神)，wave=反击月牙气刃(浪人) */
  readonly rangedCounterMode: 'reflect' | 'wave';
  /** reflect 模式下的反射伤害倍率 */
  readonly rangedReflectDamageMultiplier: number;
  /** wave 模式下的气刃固定伤害 */
  readonly rangedWaveDamage: number;
  /** 远程反击弹速 (m/s) */
  readonly rangedCounterSpeed: number;
  /** 远程反击射程 (m) */
  readonly rangedCounterRange: number;
  /** 弹反远程：自身回复 Boost */
  readonly rangedBoostRestore: number;
  /** 弹反远程：自身获得必杀槽 (%) */
  readonly rangedUltimateGain: number;
}

export interface UltimatePhaseConfig {
  readonly name: string;
  /** 相对实战演出开始（定格结束后）的首段触发时间 (s) */
  readonly delayAfterFreeze: number;
  /** 本阶段多段伤害的逐帧间隔 (s)，确保分帧依次结算而非单帧瞬结 */
  readonly hitIntervalSec: number;
  readonly hitCount: number;
  readonly damagePerHit: number;
  readonly range: number;
  /** 光束/斩击走廊宽度 (m)，用于点到线段真实几何判定 */
  readonly width: number;
  /** 是否每段小幅微调追踪目标朝向（光束雨 true，直线巨型剑气 false） */
  readonly tracksTargetPerHit: boolean;
  readonly knockback: number;
  /** 可被闪避无敌帧规避单段 */
  readonly evadableByIFrames: boolean;
}

export interface UltimateConfig {
  readonly name: string;
  readonly codeName: string;
  /** 总伤害校验和 */
  readonly totalDamage: number;
  readonly shieldMultiplier: number;
  readonly shieldPierceRatio: number;
  /** 低角定格停表时长 (s) */
  readonly freezeDuration: number;
  /** 实战演出总时长 (s) */
  readonly activeDuration: number;
  /** 收招后摇 (s) */
  readonly recoveryDuration: number;
  /** 最大有效施放参考距离 (m) */
  readonly effectiveRange: number;
  /** 女武神第 2 阶段流光突进的时间窗与突进速度（0 表示原地释放） */
  readonly gapCloseStartSec: number;
  readonly gapCloseEndSec: number;
  readonly gapCloseSpeed: number;
  readonly phases: readonly UltimatePhaseConfig[];
}

export interface MechaConfig {
  readonly id: MechaId;
  readonly displayName: string;
  readonly codeName: string;
  readonly roleSummary: string;
  readonly height: number;
  readonly maxHp: number;
  readonly maxShield: number;
  readonly shieldRegenRate: number;
  readonly moveSpeed: number;
  readonly palette: MechaVisualPalette;
  readonly dash: DashConfig;
  readonly meleeCombo: readonly [MeleeStepConfig, MeleeStepConfig, MeleeStepConfig];
  readonly meleeComboCooldown: number;
  readonly dashAttack: DashAttackConfig;
  readonly rangedLight: RangedLightConfig;
  readonly heavyCannon: HeavyCannonConfig;
  readonly parryCounter: ParryCounterConfig;
  readonly ultimate: UltimateConfig;
}

export const MECHA_CONFIGS: Readonly<Record<MechaId, MechaConfig>> = {
  valkyrie: {
    id: 'valkyrie',
    displayName: '绯红女武神',
    codeName: 'CRIMSON VALKYRIE',
    roleSummary: '激进强袭 · 高伤近战破盾 · 轨道炮狙击',
    height: 4.2,
    maxHp: 920,
    maxShield: 290,
    shieldRegenRate: 39,
    moveSpeed: 10.6,
    palette: {
      primaryHex: '#E62E4D',
      secondaryHex: '#232B3A',
      accentHex: '#E8EEF5',
      coreGlowHex: '#00F0FF',
      thrusterGlowHex: '#FF6A00',
      primaryColor: 0xe62e4d,
      secondaryColor: 0x232b3a,
      accentColor: 0xe8eef5,
      coreGlowColor: 0x00f0ff,
      thrusterGlowColor: 0xff6a00,
    },
    dash: {
      name: '双翼矢量滑行',
      distance: 6.2,
      duration: 0.24,
      invincibleDuration: 0.18,
      cooldown: 0.42,
      boostCost: 32,
      phaseStealth: false,
    },
    meleeCombo: [
      {
        stepIndex: 1,
        name: '疾风斜劈',
        hitCount: 1,
        damagePerHit: 33,
        totalDamage: 33,
        shieldMultiplier: 0.90,
        startup: 0.14,
        active: 0.08,
        recovery: 0.24,
        range: 4.1,
        lungeMaxRange: 6.3,
        lungeDistance: 2.5,
        arcDeg: 110,
        knockback: 1.2,
        hitstun: 0.24,
        isHeavyHit: false,
      },
      {
        stepIndex: 2,
        name: '回旋双刃',
        hitCount: 2,
        damagePerHit: 22,
        totalDamage: 44,
        shieldMultiplier: 0.95,
        startup: 0.15,
        active: 0.12,
        recovery: 0.26,
        range: 4.3,
        lungeMaxRange: 5.4,
        lungeDistance: 1.7,
        arcDeg: 130,
        knockback: 1.5,
        hitstun: 0.28,
        isHeavyHit: false,
      },
      {
        stepIndex: 3,
        name: '裂空下劈',
        hitCount: 1,
        damagePerHit: 68,
        totalDamage: 68,
        shieldMultiplier: 1.06,
        startup: 0.22,
        active: 0.10,
        recovery: 0.42,
        range: 4.8,
        lungeMaxRange: 5.5,
        lungeDistance: 1.8,
        arcDeg: 120,
        knockback: 5.0,
        hitstun: 0.42,
        isHeavyHit: true,
      },
    ],
    meleeComboCooldown: 1.65,
    dashAttack: {
      name: '矢量突刺斩',
      damage: 42,
      shieldMultiplier: 0.94,
      startup: 0.12,
      active: 0.08,
      recovery: 0.26,
      lungeDistance: 5.3,
      range: 4.4,
      projectileSpeed: 0,
      knockback: 1.8,
      hitstun: 0.26,
      chainsIntoMeleeStep2: true,
    },
    rangedLight: {
      name: '双联脉冲光枪',
      projectileCount: 2,
      pattern: 'burst',
      burstInterval: 0.09,
      spreadTotalAngleDeg: 0,
      aimJitterDeg: 5.5,
      damagePerProjectile: 11,
      thirdHitDecayMultiplier: 1.0,
      maxTotalDamagePerVolley: 22,
      shieldMultiplier: 0.72,
      projectileSpeed: 40,
      projectileRadius: 0.30,
      maxRange: 27,
      startup: 0.10,
      recovery: 0.22,
      cooldown: 1.62,
      knockback: 0.4,
      hitstun: 0.08,
    },
    heavyCannon: {
      name: '穿甲电磁轨道炮',
      damage: 90,
      shieldMultiplier: 0.94,
      shieldPierceRatio: 0.25,
      chargeDuration: 0.75,
      recovery: 0.42,
      cooldown: 5.5,
      projectileSpeed: 68,
      projectileRadius: 0.50,
      maxRange: 38,
      knockback: 3.5,
      hitstun: 0.36,
    },
    parryCounter: {
      name: '棱镜动能弹反',
      meleeCounterDamage: 0,
      meleeCounterRange: 5.0,
      meleeCounterKnockback: 2.0,
      meleeAttackerStagger: 0.85,
      meleeBoostRestore: 35,
      meleeUltimateGain: 12,
      rangedCounterMode: 'reflect',
      rangedReflectDamageMultiplier: 1.10,
      rangedWaveDamage: 0,
      rangedCounterSpeed: 50,
      rangedCounterRange: 26,
      rangedBoostRestore: 35,
      rangedUltimateGain: 12,
    },
    ultimate: {
      name: '炽天审判',
      codeName: 'SERAPHIM OVERDRIVE',
      totalDamage: 185,
      shieldMultiplier: 1.80,
      shieldPierceRatio: 0.55,
      freezeDuration: 1.65,
      activeDuration: 1.45,
      recoveryDuration: 0.38,
      effectiveRange: 18.0,
      gapCloseStartSec: 0.52,
      gapCloseEndSec: 0.72,
      gapCloseSpeed: 38.0,
      phases: [
        {
          name: '双翼扇形锁定光束齐射',
          delayAfterFreeze: 0.16,
          hitIntervalSec: 0.055,
          hitCount: 6,
          damagePerHit: 9,
          range: 24.0,
          width: 4.4,
          tracksTargetPerHit: true,
          knockback: 0.6,
          evadableByIFrames: true,
        },
        {
          name: '赤色流光四连交叉炽刃',
          delayAfterFreeze: 0.74,
          hitIntervalSec: 0.085,
          hitCount: 4,
          damagePerHit: 13,
          range: 15.0,
          width: 4.2,
          tracksTargetPerHit: true,
          knockback: 1.0,
          evadableByIFrames: true,
        },
        {
          name: '炽天终结爆裂',
          delayAfterFreeze: 1.24,
          hitIntervalSec: 0,
          hitCount: 1,
          damagePerHit: 45,
          range: 13.0,
          width: 5.5,
          tracksTargetPerHit: true,
          knockback: 7.5,
          evadableByIFrames: true,
        },
      ],
    },
  },

  ronin: {
    id: 'ronin',
    displayName: '黑曜浪人',
    codeName: 'OBSIDIAN RONIN',
    roleSummary: '中远控场 · 广弧居合反击 · 弹幕牵制',
    height: 4.2,
    maxHp: 885,
    maxShield: 295,
    shieldRegenRate: 42,
    moveSpeed: 9.8,
    palette: {
      primaryHex: '#22293B',
      secondaryHex: '#2B4CFF',
      accentHex: '#8FA2C4',
      coreGlowHex: '#FF1E8E',
      thrusterGlowHex: '#A855F7',
      primaryColor: 0x22293b,
      secondaryColor: 0x2b4cff,
      accentColor: 0x8fa2c4,
      coreGlowColor: 0xff1e8e,
      thrusterGlowColor: 0xa855f7,
    },
    dash: {
      name: '量子相位瞬步',
      distance: 5.8,
      duration: 0.22,
      invincibleDuration: 0.22,
      cooldown: 0.45,
      boostCost: 32,
      phaseStealth: true,
    },
    meleeCombo: [
      {
        stepIndex: 1,
        name: '广弧横扫',
        hitCount: 1,
        damagePerHit: 18,
        totalDamage: 18,
        shieldMultiplier: 0.84,
        startup: 0.14,
        active: 0.09,
        recovery: 0.24,
        range: 4.6,
        lungeMaxRange: 5.8,
        lungeDistance: 1.6,
        arcDeg: 150,
        knockback: 1.8,
        hitstun: 0.26,
        isHeavyHit: false,
      },
      {
        stepIndex: 2,
        /** 中距月牙剑气延伸至 7.6m，攻击判定独立于 lungeMaxRange(5.8m) 吸附位移，不受近战吸附距离截断 */
        name: '逆袈裟月牙',
        hitCount: 1,
        damagePerHit: 25,
        totalDamage: 25,
        shieldMultiplier: 0.88,
        startup: 0.16,
        active: 0.10,
        recovery: 0.26,
        range: 7.6,
        lungeMaxRange: 5.8,
        lungeDistance: 1.3,
        arcDeg: 140,
        knockback: 2.5,
        hitstun: 0.30,
        isHeavyHit: false,
      },
      {
        stepIndex: 3,
        name: '拔刀一闪',
        hitCount: 1,
        damagePerHit: 40,
        totalDamage: 40,
        shieldMultiplier: 0.98,
        startup: 0.21,
        active: 0.10,
        recovery: 0.42,
        range: 5.5,
        lungeMaxRange: 5.8,
        lungeDistance: 1.8,
        arcDeg: 145,
        knockback: 7.5,
        hitstun: 0.44,
        isHeavyHit: true,
      },
    ],
    meleeComboCooldown: 1.85,
    dashAttack: {
      name: '相位回马斩',
      damage: 29,
      shieldMultiplier: 0.86,
      startup: 0.12,
      active: 0.08,
      recovery: 0.24,
      lungeDistance: 0,
      range: 8.5,
      projectileSpeed: 42,
      knockback: 3.2,
      hitstun: 0.24,
      chainsIntoMeleeStep2: false,
    },
    rangedLight: {
      name: '三连等离子散射',
      projectileCount: 3,
      pattern: 'spread',
      burstInterval: 0,
      spreadTotalAngleDeg: 16,
      aimJitterDeg: 2.4,
      damagePerProjectile: 15,
      thirdHitDecayMultiplier: 0.5,
      maxTotalDamagePerVolley: 38,
      shieldMultiplier: 0.72,
      projectileSpeed: 41,
      projectileRadius: 0.36,
      maxRange: 28,
      startup: 0.11,
      recovery: 0.22,
      cooldown: 1.44,
      knockback: 0.6,
      hitstun: 0.09,
    },
    heavyCannon: {
      name: '脉冲长枪',
      damage: 98,
      shieldMultiplier: 0.90,
      shieldPierceRatio: 0.25,
      chargeDuration: 0.75,
      recovery: 0.40,
      cooldown: 4.9,
      projectileSpeed: 63,
      projectileRadius: 0.64,
      maxRange: 38,
      knockback: 5.5,
      hitstun: 0.40,
    },
    parryCounter: {
      name: '逆相居合反击',
      meleeCounterDamage: 42,
      meleeCounterRange: 5.8,
      meleeCounterKnockback: 5.0,
      meleeAttackerStagger: 0.60,
      meleeBoostRestore: 28,
      meleeUltimateGain: 14,
      rangedCounterMode: 'wave',
      rangedReflectDamageMultiplier: 0,
      rangedWaveDamage: 32,
      rangedCounterSpeed: 46,
      rangedCounterRange: 13.0,
      rangedBoostRestore: 22,
      rangedUltimateGain: 11,
    },
    ultimate: {
      name: '次元绝斩',
      codeName: 'QUANTUM ECLIPSE',
      totalDamage: 180,
      shieldMultiplier: 1.80,
      shieldPierceRatio: 0.55,
      freezeDuration: 1.65,
      activeDuration: 1.50,
      recoveryDuration: 0.38,
      effectiveRange: 24.0,
      gapCloseStartSec: 0,
      gapCloseEndSec: 0,
      gapCloseSpeed: 0,
      phases: [
        {
          name: '量子星环追踪光束雨',
          delayAfterFreeze: 0.18,
          hitIntervalSec: 0.075,
          hitCount: 8,
          damagePerHit: 7,
          range: 26.0,
          width: 4.5,
          tracksTargetPerHit: true,
          knockback: 0.6,
          evadableByIFrames: true,
        },
        {
          name: '次元断空巨型剑气',
          delayAfterFreeze: 1.05,
          hitIntervalSec: 0,
          hitCount: 1,
          damagePerHit: 91,
          range: 24.0,
          width: 5.5,
          tracksTargetPerHit: false,
          knockback: 8.5,
          evadableByIFrames: true,
        },
      ],
    },
  },
};

// ============================================================================
// 5. 打击感与演出量化配置 (COMBAT_FEEL_CONFIG, 60 FPS 基准)
// ============================================================================

export interface HitFeedbackSpec {
  /** 顿帧时长 (s) */
  readonly hitstopSec: number;
  /** 顿帧帧数 (60fps) */
  readonly hitstopFrames: number;
  /** 随后的全局时间缩放倍率 (1.0 表示无慢放) */
  readonly slowMoScale: number;
  /** 全局慢放持续时长 (s) */
  readonly slowMoDurationSec: number;
  /** 相机震屏幅度 (m) */
  readonly shakeAmplitude: number;
  /** 相机震屏持续时长 (s) */
  readonly shakeDurationSec: number;
}

export interface KungFuMechaDamageProfile {
  readonly melee1: number;
  readonly melee2: number;
  readonly melee3: number;
  readonly dashAttack: number;
  readonly spinKick: number;
  readonly aerialSlam: number;
  readonly parryCounter: number;
  readonly ultimate: number;
}

export type KungFuDamageConfig = {
  readonly valkyrie: KungFuMechaDamageProfile;
  readonly ronin: KungFuMechaDamageProfile;
  readonly ultimateShieldMultiplier: number;
  readonly ultimateShieldPierceRatio: number;
  /** 终极必杀穿透主动举盾（仅减伤 35%，不可白嫖 65% 常规减伤） */
  readonly ultimateGuardDamageReduction: number;
} & Readonly<Record<string, KungFuMechaDamageProfile>>;

/** v4.3 近身功夫 1:1 伤害守恒对冲表（v7.3 大招频率提升至 2–3 次/局后，大招单次伤害下调约 25% 维持 ~65–80s 对局节奏） */
export const KUNG_FU_DAMAGE_CONFIG: KungFuDamageConfig = {
  valkyrie: {
    melee1: 13,
    melee2: 17,
    melee3: 34,
    dashAttack: 19,
    spinKick: 30,
    aerialSlam: 43,
    parryCounter: 32,
    ultimate: 185,
  },
  ronin: {
    melee1: 11,
    melee2: 15,
    melee3: 32,
    dashAttack: 17,
    spinKick: 28,
    aerialSlam: 40,
    parryCounter: 30,
    ultimate: 180,
  },
  ultimateShieldMultiplier: 1.80,
  ultimateShieldPierceRatio: 0.55,
  ultimateGuardDamageReduction: 0.35,
} as unknown as KungFuDamageConfig;

export interface CombatFeelConfig {
  readonly referenceFps: number;
  /** 受击模型发光闪白时长 (s) */
  readonly hitFlashDurationSec: number;
  /** 冲刺/相位步残影数量 */
  readonly dashAfterimageCount: number;
  /** 残影消散时长 (s) */
  readonly dashAfterimageFadeSec: number;
  readonly lightHit: HitFeedbackSpec;
  readonly mediumHit: HitFeedbackSpec;
  readonly heavyHit: HitFeedbackSpec;
  readonly aerialSlam: HitFeedbackSpec;
  readonly perfectParry: HitFeedbackSpec;
  readonly armorBreak: HitFeedbackSpec;
  readonly coreShatter: HitFeedbackSpec;
  readonly ultimateStart: HitFeedbackSpec;
  readonly ultimateImpact: HitFeedbackSpec;
  readonly knockout: HitFeedbackSpec;
}

export const COMBAT_FEEL_CONFIG: CombatFeelConfig = {
  referenceFps: 60,
  hitFlashDurationSec: 0.06,
  dashAfterimageCount: 3,
  dashAfterimageFadeSec: 0.24,
  lightHit: {
    hitstopSec: 0.020,
    hitstopFrames: 1,
    slowMoScale: 1.0,
    slowMoDurationSec: 0,
    shakeAmplitude: 0,
    shakeDurationSec: 0,
  },
  mediumHit: {
    hitstopSec: 0.033,
    hitstopFrames: 2,
    slowMoScale: 1.0,
    slowMoDurationSec: 0,
    shakeAmplitude: 0,
    shakeDurationSec: 0,
  },
  heavyHit: {
    hitstopSec: 0.075,
    hitstopFrames: 5,
    slowMoScale: 1.0,
    slowMoDurationSec: 0,
    shakeAmplitude: 0.08,
    shakeDurationSec: 0.09,
  },
  aerialSlam: {
    hitstopSec: 0.085,
    hitstopFrames: 5,
    slowMoScale: 0.65,
    slowMoDurationSec: 0.14,
    shakeAmplitude: 0.11,
    shakeDurationSec: 0.10,
  },
  perfectParry: {
    hitstopSec: 0.120,
    hitstopFrames: 7,
    slowMoScale: 0.25,
    slowMoDurationSec: 0.35,
    shakeAmplitude: 0.12,
    shakeDurationSec: 0.11,
  },
  armorBreak: {
    hitstopSec: 0.130,
    hitstopFrames: 8,
    slowMoScale: 0.30,
    slowMoDurationSec: 0.28,
    shakeAmplitude: 0.12,
    shakeDurationSec: 0.11,
  },
  coreShatter: {
    hitstopSec: 0.130,
    hitstopFrames: 8,
    slowMoScale: 0.30,
    slowMoDurationSec: 0.28,
    shakeAmplitude: 0.12,
    shakeDurationSec: 0.11,
  },
  ultimateStart: {
    hitstopSec: 0,
    hitstopFrames: 0,
    slowMoScale: 0.08,
    slowMoDurationSec: 1.65,
    shakeAmplitude: 0.16,
    shakeDurationSec: 0.14,
  },
  ultimateImpact: {
    hitstopSec: 0.160,
    hitstopFrames: 10,
    slowMoScale: 0.25,
    slowMoDurationSec: 0.24,
    shakeAmplitude: 0.16,
    shakeDurationSec: 0.14,
  },
  knockout: {
    hitstopSec: 0.200,
    hitstopFrames: 12,
    slowMoScale: 0.15,
    slowMoDurationSec: 2.20,
    shakeAmplitude: 0.17,
    shakeDurationSec: 0.15,
  },
};

// ============================================================================
// 6. 观赏性驱动全自动 AI 配置 (AI_CONFIG，零魔法数字全量外置)
// ============================================================================

export interface DefenseWeights {
  readonly dodge: number;
  readonly parry: number;
  readonly guard: number;
}

export interface DefenseTriggerGates {
  /** 面对不同威胁时的基础防御响应概率门控（非 100%，且叠加动作锁/Boost/弹反 CD/140°正面扇区） */
  readonly triggerChanceByThreat: Readonly<Record<ThreatCategory, number>>;
  /** 尝试弹反时精准压入 0.15s 完美窗口的成功率（失手则退化为普通举盾） */
  readonly parryTimingAccuracy: number;
  /** AI 感知到威胁后的最低反应延迟 (s) */
  readonly reactionDelaySec: number;
  /** 举盾/弹反在预计命中前提前出手的最佳窗口 (s)，确保覆盖 0.15s 弹反窗而不提前浪费 */
  readonly parryLeadTimeSec: number;
  /** 闪避冲刺在预计命中前提前出手的最佳窗口 (s) */
  readonly dodgeLeadTimeSec: number;
  /** 举盾单次维持时长范围 (s) */
  readonly guardHoldMinSec: number;
  readonly guardHoldMaxSec: number;
  /** 弹反处于 0.65s 内置 CD 时权重向普通举盾降级的比例 */
  readonly parryCooldownFallbackGuardRatio: number;
  /** 破盾无盾冷却期基础防御姿态倍率（护盾宕机时微降，放大破盾压血惩罚窗） */
  readonly shieldBrokenAlertMultiplier: number;
}

export interface AIUtilityScoringConfig {
  /** 终极必杀状态加权项 */
  readonly ultOppVulnerableBonus: number;
  readonly ultOverdriveBonus: number;
  readonly ultOppInvinciblePenalty: number;
  /** 节点争夺状态加权项 */
  readonly nodeWarningDiscount: number;
  readonly nodeNearCenterBonus: number;
  readonly nodeEnemyCapturingBonus: number;
  /** 强袭压制状态加权项 */
  readonly aggroOppVulnerableBonus: number;
  readonly aggroOppNoShieldBonus: number;
  readonly aggroNodeBuffBonus: number;
  readonly aggroOverdriveBonus: number;
  readonly aggroInIdealRangeBonus: number;
  /** 立回控场状态加权项 */
  readonly zoningRoninBiasBonus: number;
  readonly zoningHeavyReadyBonus: number;
  /** 无盾回复状态：严格归一化并设硬上限，保证永远低于 BURST_EXECUTE 与 CONTEST_NODE */
  readonly shieldRecoveryBaseWeight: number;
  readonly shieldRecoveryRatioBoost: number;
  readonly shieldRecoveryMaxScore: number;
  /** Phase II 觉醒期立回节奏缩短倍率 */
  readonly phase2CadenceMultiplier: number;
  /** 对手处于无盾暴露期时追击节奏缩短倍率（放大破盾后的实质压血收益） */
  readonly oppNoShieldCadenceMultiplier: number;
  /** 不同动作后的立回呼吸节奏缩放系数 */
  readonly cadenceScaleRangedLight: number;
  readonly cadenceScaleHeavyCannon: number;
  readonly cadenceScaleMeleeCombo: number;
  readonly cadenceScaleDashAttack: number;
  readonly cadenceScaleDashEngage: number;
  readonly cadenceScaleUltimate: number;
  readonly cadenceMinFloorSec: number;
}

export interface MechaAIPersonalityConfig {
  readonly idealRangeMin: number;
  readonly idealRangeMax: number;
  /** 两次主动进攻意图间的常规立回喘息间隔 (s)，稳控在 0.45~0.85s 区间 */
  readonly attackCadenceMinSec: number;
  readonly attackCadenceMaxSec: number;
  /** 近战接敌倾向权重 (0~1) */
  readonly aggressionBase: number;
  /** 蓄力重炮使用频率倾向 (0~1) */
  readonly heavyCannonTendency: number;
  /** 中央节点争夺权重系数 */
  readonly nodeContestPriority: number;
  /** 无盾期保守拉扯意愿 (0~1) */
  readonly shieldRecoveryCaution: number;
  /** 突进接敌/撤退派生冲刺概率 */
  readonly aggroDashChance: number;
  readonly aggroDashFollowUpChance: number;
  readonly retreatDashFollowUpChance: number;
  /** 防御响应三项权重：闪避 / 完美弹反 / 主动举盾（和为 1.0） */
  readonly defenseWeights: DefenseWeights;
  /** 防御触发概率门控 */
  readonly defenseGates: DefenseTriggerGates;
  /** Phase II (50% Core Shatter) 觉醒加成 */
  readonly phase2AggressionBonus: number;
  readonly phase2ParrySenseBonus: number;
  readonly phase2UltimateDesireBonus: number;
}

export interface AIConfig {
  /** Utility FSM 决策评估周期 (s) */
  readonly decisionIntervalSec: number;
  /** 单局性格微扰种子波动幅度 (±10%) */
  readonly personalityJitterRange: number;
  /** 防冷场僵持判定时长 (s) */
  readonly antiStallTimeoutSec: number;
  /** 触发防冷场时注入的临时进攻权重 */
  readonly antiStallAggressionBoost: number;
  /** 禁同帧空大：敌方开大后我方延后开大的观演窗口 (s) */
  readonly ultimateAntiSyncWindowSec: number;
  /** 各战术状态基础分权重 */
  readonly stateBaseUtility: Readonly<Record<AiTacticalState, number>>;
  /** 全量显式 Utility 评分与节奏系数 */
  readonly utilityScoring: AIUtilityScoringConfig;
  /** 双机差异化人格配置 */
  readonly personalities: Readonly<Record<MechaId, MechaAIPersonalityConfig>>;
}

export const AI_CONFIG: AIConfig = {
  decisionIntervalSec: 0.10,
  personalityJitterRange: 0.10,
  antiStallTimeoutSec: 4.0,
  antiStallAggressionBoost: 40,
  ultimateAntiSyncWindowSec: 0.60,
  stateBaseUtility: {
    CONTEST_NODE: 96,
    BURST_EXECUTE: 150,
    REACTIVE_DEFENSE: 120,
    AGGRO_PRESSURE: 64,
    ZONING_FOOTSIES: 60,
    SHIELD_RECOVERY: 58,
  },
  utilityScoring: {
    ultOppVulnerableBonus: 32,
    ultOverdriveBonus: 18,
    ultOppInvinciblePenalty: 65,
    nodeWarningDiscount: 0.92,
    nodeNearCenterBonus: 16,
    nodeEnemyCapturingBonus: 26,
    aggroOppVulnerableBonus: 44,
    aggroOppNoShieldBonus: 16,
    aggroNodeBuffBonus: 15,
    aggroOverdriveBonus: 18,
    aggroInIdealRangeBonus: 8,
    zoningRoninBiasBonus: 15,
    zoningHeavyReadyBonus: 14,
    shieldRecoveryBaseWeight: 0.72,
    shieldRecoveryRatioBoost: 0.45,
    shieldRecoveryMaxScore: 76,
    phase2CadenceMultiplier: 0.88,
    oppNoShieldCadenceMultiplier: 0.54,
    cadenceScaleRangedLight: 0.75,
    cadenceScaleHeavyCannon: 1.15,
    cadenceScaleMeleeCombo: 1.10,
    cadenceScaleDashAttack: 0.90,
    cadenceScaleDashEngage: 0.82,
    cadenceScaleUltimate: 1.15,
    cadenceMinFloorSec: 0.18,
  },
  personalities: {
    valkyrie: {
      idealRangeMin: 4.5,
      idealRangeMax: 9.0,
      attackCadenceMinSec: 0.48,
      attackCadenceMaxSec: 0.82,
      aggressionBase: 0.74,
      heavyCannonTendency: 0.40,
      nodeContestPriority: 1.08,
      shieldRecoveryCaution: 0.52,
      aggroDashChance: 0.34,
      aggroDashFollowUpChance: 0.62,
      retreatDashFollowUpChance: 0.45,
      defenseWeights: {
        dodge: 0.66,
        parry: 0.12,
        guard: 0.22,
      },
      defenseGates: {
        triggerChanceByThreat: {
          lightRanged: 0.30,
          melee: 0.44,
          heavyCannon: 0.66,
          ultimate: 0.70,
        },
        parryTimingAccuracy: 0.34,
        reactionDelaySec: 0.10,
        parryLeadTimeSec: 0.10,
        dodgeLeadTimeSec: 0.13,
        guardHoldMinSec: 0.26,
        guardHoldMaxSec: 0.46,
        parryCooldownFallbackGuardRatio: 0.55,
        shieldBrokenAlertMultiplier: 0.85,
      },
      phase2AggressionBonus: 0.25,
      phase2ParrySenseBonus: 0.08,
      phase2UltimateDesireBonus: 0.18,
    },
    ronin: {
      idealRangeMin: 10.5,
      idealRangeMax: 15.0,
      attackCadenceMinSec: 0.48,
      attackCadenceMaxSec: 0.82,
      aggressionBase: 0.50,
      heavyCannonTendency: 0.62,
      nodeContestPriority: 1.24,
      shieldRecoveryCaution: 0.58,
      aggroDashChance: 0.18,
      aggroDashFollowUpChance: 0.30,
      retreatDashFollowUpChance: 0.74,
      defenseWeights: {
        dodge: 0.50,
        parry: 0.20,
        guard: 0.30,
      },
      defenseGates: {
        triggerChanceByThreat: {
          lightRanged: 0.33,
          melee: 0.50,
          heavyCannon: 0.70,
          ultimate: 0.74,
        },
        parryTimingAccuracy: 0.38,
        reactionDelaySec: 0.09,
        parryLeadTimeSec: 0.10,
        dodgeLeadTimeSec: 0.14,
        guardHoldMinSec: 0.28,
        guardHoldMaxSec: 0.48,
        parryCooldownFallbackGuardRatio: 0.55,
        shieldBrokenAlertMultiplier: 0.85,
      },
      phase2AggressionBonus: 0.12,
      phase2ParrySenseBonus: 0.25,
      phase2UltimateDesireBonus: 0.25,
    },
  },
};

// ============================================================================
// 7. 360° 电影级智能运镜配置 (CAMERA_CONFIG)
// ============================================================================

export interface CameraConfig {
  readonly defaultMode: CameraMode;
  /** 鼠标自由拖拽接管松开后自动归还导演镜头的延迟 (s) */
  readonly freeLookReturnDelaySec: number;
  /** 所有镜头机位最低安全高度 (m) */
  readonly minHeightY: number;
  /** 相对外圈等离子墙的防穿模安全内缩余量 (m) */
  readonly wallPaddingMargin: number;
  /** 默认视野角 (度) */
  readonly baseFovDeg: number;
  /** L0 常规双机构图配置 */
  readonly baseCombat: {
    /** 加权中点向进攻方偏移比例 */
    readonly attackerMidpointBias: number;
    /** 常规公转角速度范围 (度/s) */
    readonly orbitSpeedMinDeg: number;
    readonly orbitSpeedMaxDeg: number;
    /** 防止双机重叠的最小视线夹角 (度) */
    readonly antiOverlapMinAngleDeg: number;
    /** 贴身交战距离阈值 (m) 与推拉参数 */
    readonly closeRangeThreshold: number;
    readonly closeCameraDistMin: number;
    readonly closeCameraDistMax: number;
    readonly closePitchMinDeg: number;
    readonly closePitchMaxDeg: number;
    /** 中远对轰距离阈值 (m) 与推拉参数 */
    readonly farRangeThreshold: number;
    readonly farCameraDistMin: number;
    readonly farCameraDistMax: number;
    readonly farPitchMinDeg: number;
    readonly farPitchMaxDeg: number;
    /** SmoothDamp 平滑时间 (s) */
    readonly smoothDampTime: number;
  };
  /** L1 完美弹反特写 */
  readonly parryZoom: {
    readonly zoomInRatio: number;
    readonly dutchRollDeg: number;
    readonly durationSec: number;
  };
  /** L2 破盾 / 核心碎裂特写 */
  readonly breakZoom: {
    readonly targetDistance: number;
    readonly lowAnglePitchDeg: number;
    readonly durationSec: number;
  };
  /** L3 终极必杀英雄仰拍 */
  readonly ultimateShot: {
    readonly heroDistance: number;
    readonly heroPitchDeg: number;
    readonly freezeHoldSec: number;
    readonly pullbackDistance: number;
  };
  /** L4 终结 KO 环绕特写 */
  readonly knockoutOrbit: {
    readonly durationSec: number;
    readonly totalSweepDeg: number;
    readonly orbitDistance: number;
    readonly orbitPitchDeg: number;
  };
}

export const CAMERA_CONFIG: CameraConfig = {
  defaultMode: 'auto_cinematic',
  freeLookReturnDelaySec: 3.5,
  minHeightY: 1.15,
  wallPaddingMargin: 1.2,
  baseFovDeg: 44,
  baseCombat: {
    attackerMidpointBias: 0.18,
    orbitSpeedMinDeg: 5.0,
    orbitSpeedMaxDeg: 9.0,
    antiOverlapMinAngleDeg: 22.0,
    closeRangeThreshold: 7.5,
    closeCameraDistMin: 6.8,
    closeCameraDistMax: 9.2,
    closePitchMinDeg: -3.0,
    closePitchMaxDeg: 7.0,
    farRangeThreshold: 18.0,
    farCameraDistMin: 12.5,
    farCameraDistMax: 16.5,
    farPitchMinDeg: 6.0,
    farPitchMaxDeg: 13.0,
    smoothDampTime: 0.22,
  },
  parryZoom: {
    zoomInRatio: 0.22,
    dutchRollDeg: 0,
    durationSec: 0.65,
  },
  breakZoom: {
    targetDistance: 7.4,
    lowAnglePitchDeg: 4.0,
    durationSec: 0.60,
  },
  ultimateShot: {
    heroDistance: 4.4,
    heroPitchDeg: -4.0,
    freezeHoldSec: 1.65,
    pullbackDistance: 13.5,
  },
  knockoutOrbit: {
    durationSec: 2.40,
    totalSweepDeg: 30,
    orbitDistance: 7.6,
    orbitPitchDeg: 4.0,
  },
};

// ============================================================================
// 8. 数值基线元信息（供自动化校验读取）
// ============================================================================

export const BALANCE_META = {
  version: '7.4.0',
  gddVersion: '2.0',
  targetMeanDurationSec: [58, 62] as const,
  targetWindowSec: [50, 75] as const,
  targetWindowPassRate: 0.90,
  targetWinRateBand: [0.45, 0.55] as const,
  targetUltsPerMecha: [2.0, 2.8] as const,
  targetUltsPerMatch: [4.0, 5.6] as const,
  targetParriesPerMatch: [1.2, 1.8] as const,
  targetBreaksPerMatch: [2.0, 5.0] as const,
  targetStyleMaxTimeoutRate: 0.08,
} as const;
