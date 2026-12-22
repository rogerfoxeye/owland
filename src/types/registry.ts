/**
 * AEGIS ZERO // 机甲决斗 v5.0 — 纯数据注册表与模块化契约 (`src/types/registry.ts`)
 *
 * 严格单向 DAG 根层：零 Three.js 依赖、零项目内外部导入，可被 Browser / Node.js / QA 校验脚本直接引用。
 *
 * 核心设计原则：
 * 1. 身份彻底解耦：`MatchSlot ('p1' | 'p2')` 标识对局席位，`MechaId (string)` 标识机甲配置原型。
 * 2. 4 大技能分类 × 固定 5 槽位：`1 BASIC_COMBO + 1 DEFENSE + 2 OFFENSE + 1 ULTIMATE`。
 * 3. 能量条规则：普攻/进攻命中攒能、防守成功攒能、完美防守严格翻倍 (`perfectDefenseEnergyMultiplier = 2`)、
 *    随时间持续回复、消耗 100 能量释放大招。
 * 4. 实体装甲编译期零自发光铁律：`SolidArmorMaterialSpec` 显式禁止 `emissive` / `emissiveIntensity`。
 */

// ============================================================================
// 1. 身份、席位与共享基础枚举
// ============================================================================

/** 机甲原型配置 ID（指向 MECHA_REGISTRY 键，开放扩展支持任意新机体） */
export type MechaId = string;

/** 历史双机固定 ID 字面量（仅用于基线锁死断言与兼容桥接） */
export type LegacyMechaId = 'valkyrie' | 'ronin';

/** 战场对局席位：p1 = 左侧 1 号席，p2 = 右侧 2 号席（支持任意对调与镜像战） */
export type MatchSlot = 'p1' | 'p2';

/** 单局双机对阵配置 */
export interface MatchupConfig {
  readonly p1: MechaId;
  readonly p2: MechaId;
}

/** 机甲动作状态机枚举（供逻辑状态机与骨骼动画严格对齐） */
export type ActionState =
  | 'idle'
  | 'move'
  | 'dash'
  | 'melee1'
  | 'melee2'
  | 'melee3'
  | 'dash_attack'
  | 'ranged_light'
  | 'charge_start'
  | 'ranged_heavy'
  | 'guard'
  | 'parry_counter'
  | 'ult_startup'
  | 'ult_active'
  | 'ult_recovery'
  | 'hitstun'
  | 'armor_break'
  | 'core_shatter'
  | 'ko'
  | 'fist_clash'
  | 'spin_kick'
  | 'aerial_slam'
  | 'skid_knockback';

/** Web Audio 程序化科幻音效事件名 */
export type SfxType =
  | 'melee_swing'
  | 'melee_hit'
  | 'shoot_railgun'
  | 'laser_charge'
  | 'laser_fire'
  | 'dash_boost'
  | 'shield_block'
  | 'perfect_parry'
  | 'guard_break'
  | 'core_shatter'
  | 'node_spawn'
  | 'node_captured'
  | 'ult_startup'
  | 'wall_impact'
  | 'overdrive'
  | 'ko_explosion'
  | 'ui_click'
  | 'plasma_whip'
  | 'blade_slash'
  | 'blade_parry'
  | 'piston_slam'
  | 'magma_quake'
  | 'blink_zip'
  | 'staff_whoosh'
  | 'cryo_shatter'
  | 'scythe_reap'
  | 'thunder_maul';

/** 剧场版 2~4 帧电影冲击帧风格（v5.0 新增 custom_accent 零改 Shader 通用主题色分支） */
export type ImpactFrameStyle =
  | 'none'
  | 'bw_invert'
  | 'violet_black'
  | 'gold_black'
  | 'crimson_flash'
  | 'custom_accent';

/** 通用数据驱动冲击帧覆盖参数（供 RenderPipeline.triggerImpactFrame 可选第 3 参使用） */
export interface ImpactFrameOverride {
  /** 主题强调色 24-bit HEX（如 0xff3b30 / 0x00e5ff） */
  readonly accentHex: number;
  /** 一文字斜斩倾角（弧度，默认 -0.38 rad ≈ -22°） */
  readonly angleRad?: number;
}

// ============================================================================
// 2. 4 大技能分类与 5 槽位技能注册契约 (`SKILL_REGISTRY`)
// ============================================================================

/** 用户拍板最终 4 大技能分类（每机严格 1 BASIC_COMBO + 1 DEFENSE + 2 OFFENSE + 1 ULTIMATE） */
export type SkillCategory = 'BASIC_COMBO' | 'DEFENSE' | 'OFFENSE' | 'ULTIMATE';

/** 关联 COMBAT_FEEL_CONFIG 的顿帧/慢放/顿震键（严格受控与 balance.ts 同步） */
export type HitstopKey =
  | 'lightHit'
  | 'mediumHit'
  | 'heavyHit'
  | 'aerialSlam'
  | 'perfectParry'
  | 'armorBreak'
  | 'coreShatter'
  | 'ultimateStart'
  | 'ultimateImpact'
  | 'knockout';

/** 泛化可复用武术动作原语 ID（覆盖全部既有 22 个 ActionState + v5.0 新机专属招式） */
export type PosePrimitiveId =
  | 'idle_stance'
  | 'locomotion_run'
  | 'dash_burst'
  | 'combo_jab'
  | 'combo_hook'
  | 'combo_uppercut'
  | 'flying_knee'
  | 'low_lunge'
  | 'shoulder_ram'
  | 'spin_kick'
  | 'aerial_slam'
  | 'phase_strike'
  | 'fist_clash'
  | 'guard'
  | 'parry_counter'
  | 'skid_knockback'
  | 'ult_charge'
  | 'ult_dash'
  | 'shockwave_jab'
  | 'shockwave_straight'
  | 'hitstun'
  | 'armor_break'
  | 'core_shatter'
  | 'ko_collapse'
  | 'iaido_hilt_check'
  | 'katana_slash_h'
  | 'katana_cleave_v'
  | 'iaido_guard'
  | 'iaido_counter'
  | 'katana_whirl_slash'
  | 'katana_meteor_cleave'
  | 'iaido_moon_ult'
  | 'piston_hammer'
  | 'heavy_sweep'
  | 'twin_smash'
  | 'fortress_brace'
  | 'bunker_counter'
  | 'bunker_quake_slam'
  | 'pile_cataclysm_ult'
  | 'twin_cross_slash'
  | 'spin_blade_flurry'
  | 'mist_evade_guard'
  | 'mirage_counter'
  | 'twin_scissor_spin'
  | 'phase_dive_xcut'
  | 'zero_blitz_ult'
  // 5号机 翠玉行者 (Wukong)
  | 'staff_poke'
  | 'staff_sweep'
  | 'staff_pillar_slam'
  | 'staff_vault_thrust'
  | 'staff_spin_guard'
  | 'staff_counter_vault'
  | 'staff_whirlwind'
  | 'staff_sky_pole'
  | 'staff_cataclysm_ult'
  // 6号机 霜穹枪骑 (Glacier)
  | 'lance_jab'
  | 'lance_upward_sweep'
  | 'lance_drill_pierce'
  | 'lance_joust_charge'
  | 'lance_shield_brace'
  | 'lance_riposte'
  | 'lance_frost_nova'
  | 'lance_meteor_drop'
  | 'lance_glacial_ult'
  // 7号机 绯冥魔镰 (Reaper)
  | 'scythe_hook_slash'
  | 'scythe_reverse_rise'
  | 'scythe_guillotine'
  | 'scythe_reap_dash'
  | 'scythe_veil_guard'
  | 'scythe_reap_counter'
  | 'scythe_death_spiral'
  | 'scythe_execution_drop'
  | 'scythe_eclipse_ult'
  // 8号机 雷狱金刚 (Raijin)
  | 'maul_left_hook'
  | 'maul_right_cross'
  | 'maul_double_clap'
  | 'maul_thunder_rush'
  | 'maul_drum_brace'
  | 'maul_volt_counter'
  | 'maul_cyclone_smash'
  | 'maul_thunder_drop'
  | 'maul_thunder_ult'
  | 'wukong_idle'
  | 'glacier_idle'
  | 'reaper_idle'
  | 'raijin_idle';

/** 大招蓄力英雄姿势预设 ID（可由任意机甲在配置中自由选用） */
export type UltChargePoseId =
  | 'ult_charge'
  | 'valk_ult_charge'
  | 'ronin_ult_charge'
  | 'titan_ult_charge'
  | 'phantom_ult_charge'
  | 'wukong_ult_charge'
  | 'glacier_ult_charge'
  | 'reaper_ult_charge'
  | 'raijin_ult_charge';

/** 大招定格阶段背景舞台图腾预设 ID（颜色自适应机甲主题色） */
export type UltChargeBackdropStyle =
  | 'seraph_halo'
  | 'solar_eclipse'
  | 'magma_spires'
  | 'phantom_echoes'
  | 'jade_nimbus'
  | 'glacial_sigil'
  | 'blood_moon'
  | 'thunder_wheel'
  | 'generic_halo';

/** 机甲徽记样式预设 ID（同步驱动机库图标与大招特写徽章） */
export type MechaEmblemStyle =
  | 'seraph_wings'
  | 'crescent_blade'
  | 'hex_reactor'
  | 'twin_rift'
  | 'jade_crown'
  | 'frost_lance'
  | 'crimson_scythe'
  | 'thunder_drum'
  | 'hex_core';

/** 经典导演镜头大招 3 拍分镜预设风格 */
export type UltDirectorPresetId =
  | 'striker_wings'
  | 'samurai_eclipse'
  | 'siege_bunker'
  | 'mirage_blitz'
  | 'wukong_pillar'
  | 'glacier_joust'
  | 'reaper_moon'
  | 'raijin_storm';

/** 机甲语音与战报字幕配置 */
export interface MechaVoiceProfile {
  /** 字幕说话人标签（默认回退 displayName） */
  readonly label?: string;
  /** 字幕标签与边框颜色 (#RRGGBB，默认回退 themeCss.accent) */
  readonly color?: string;
  /** 通讯合成音调基准频率 Hz（默认 260） */
  readonly commsHz?: number;
  /** 神经语音 manifest 前缀键（默认回退 mecha.id，缺失时再回退 default） */
  readonly voiceKey?: string;
}

/** 机甲自动观战与大招镜头配置 */
export interface MechaCameraProfile {
  /** 胜利结算注视躯干高度比例（默认 0.50，重甲可抬升如 0.58） */
  readonly victoryTorsoRatio?: number;
  /** 自动观战大招蓄力单人特写取景参数 */
  readonly autoPortrait?: {
    readonly focusYOffset: number;
    readonly yawOffsetDeg: number;
    readonly distance: number;
  };
  /** 经典/手动导演镜头大招 3 拍分镜预设风格 */
  readonly ultDirectorPreset?: UltDirectorPresetId;
}

/** 单动作原语可调参数修饰器（零代码微调节奏、幅度、阻尼、重心与左右镜像） */
export interface PoseModifier {
  /** 动作进度的非线性节奏重映射（<1 沉重蓄力偏长，>1 迅捷爆发提前），默认 1.0 */
  readonly tempoScale?: number;
  /** 关节角位移倍率，默认 1.0 */
  readonly amplitude?: number;
  /** 骨骼追踪阻尼倍率，默认 1.0 */
  readonly snapScale?: number;
  /** 骨盆重心高度偏移 (m)，默认 0.0 */
  readonly pelvisYOffset?: number;
  /** 水平左右镜像翻转，默认 false */
  readonly mirror?: boolean;
}

/** 机甲级动作配置（支持 ActionState 默认映射 + 技能显式 poseId 覆盖） */
export interface MechaAnimProfile {
  /** 呼吸与步法初始相位（替代旧 valkyrie=0 / ronin=1.85） */
  readonly idlePhaseOffset: number;
  /** 整机默认动作质感修饰 */
  readonly baseModifier: PoseModifier;
  /** ActionState -> PosePrimitiveId 的可覆盖映射表 */
  readonly actionOverrides?: Partial<
    Record<
      ActionState,
      {
        readonly poseId: PosePrimitiveId;
        readonly modifier?: PoseModifier;
      }
    >
  >;
}

/** 技能 VFX 预设 ID（零硬编码机甲名，颜色完全取自机甲配置） */
export type VfxPresetId =
  | 'jab_sparks'
  | 'hook_sparks'
  | 'uppercut_launch'
  | 'dash_fist'
  | 'spin_kick_ring'
  | 'aerial_slam_crater'
  | 'shoulder_ram_burst'
  | 'phase_strike_slash'
  | 'guard_deflect'
  | 'parry_shockwave'
  | 'parry_blink'
  | 'fist_clash_burst'
  | 'ult_plasma_rift'
  | 'ult_solar_meteor'
  | 'ult_molten_quake'
  | 'ult_zero_blitz'
  | 'ult_generic_rift'
  | 'katana_glint_draw'
  | 'katana_arc_h'
  | 'katana_arc_diag'
  | 'katana_thrust_line'
  | 'blade_deflect_arc'
  | 'katana_whirl_ring'
  | 'katana_cleave_crater'
  | 'piston_cone_jab'
  | 'bunker_sweep_wall'
  | 'magma_spike_burst'
  | 'quake_spire_crater'
  | 'twin_x_sparks'
  | 'twin_helix_slash'
  | 'blink_cut_line'
  | 'mirage_scissor_rings'
  | 'phase_dive_xcrater'
  // Wukong (8)
  | 'staff_jade_poke'
  | 'staff_cloud_sweep'
  | 'staff_pillar_burst'
  | 'staff_vault_trail'
  | 'staff_wheel_deflect'
  | 'staff_whirl_vortex'
  | 'staff_sky_crater'
  | 'ult_heaven_pillar'
  // Glacier (8)
  | 'lance_frost_pierce'
  | 'lance_ice_arc'
  | 'lance_spiral_drill'
  | 'lance_joust_cone'
  | 'lance_frost_wall'
  | 'lance_nova_spires'
  | 'lance_meteor_glacier'
  | 'ult_absolute_zero'
  // Reaper (8)
  | 'scythe_rose_hook'
  | 'scythe_crescent_rise'
  | 'scythe_guillotine_rift'
  | 'scythe_mist_reap'
  | 'scythe_thorn_deflect'
  | 'scythe_spiral_moons'
  | 'scythe_moon_crater'
  | 'ult_crimson_eclipse'
  // Raijin (8)
  | 'maul_volt_hook'
  | 'maul_arc_cross'
  | 'maul_thunder_clap'
  | 'maul_ram_bolts'
  | 'maul_faraday_guard'
  | 'maul_cyclone_bolts'
  | 'maul_sky_thunder'
  | 'ult_nine_heavens';

/** 三段普攻单段配置（挂于 BASIC_COMBO 技能下） */
export interface ComboStepDef {
  readonly stepIndex: 1 | 2 | 3;
  readonly name: string;
  readonly poseId: PosePrimitiveId;
  readonly poseModifier?: PoseModifier;
  readonly damage: number;
  /** 多段命中时刻表（相对于该段起手，单位 s，可选；如幻影 2 段快拳） */
  readonly multiHitTimes?: readonly number[];
  /** 多段每次命中伤害拆解（长度须等于 multiHitTimes，之和等于 damage） */
  readonly multiHitDamages?: readonly number[];
  readonly shieldMultiplier: number;
  readonly shieldPierceRatio: number;
  readonly startup: number;
  readonly active: number;
  readonly recovery: number;
  readonly range: number;
  readonly lungeMaxRange: number;
  readonly lungeDistance: number;
  readonly knockback: number;
  readonly hitstunSec: number;
  readonly isHeavyHit: boolean;
  readonly triggerSkid: boolean;
  readonly skidDurationSec: number;
  /** 犁地减速幂指数（如 2.8 / 3.0；不触发犁地时为 0） */
  readonly skidPower: number;
  readonly hitstopKey: HitstopKey;
  readonly hitstopOverrideSec?: number;
  /** 段 1/2 严格锁定 0；段 3 <= 0.17 */
  readonly shakeAmplitude: number;
  readonly shakeDurationSec: number;
  /** 命中该段获得的能量值（0~100 标度） */
  readonly energyGainOnHit: number;
  readonly allowCrit: boolean;
  readonly chainProb: number;
  readonly offenseSpinBranchProb?: number;
  readonly vfxPreset: VfxPresetId;
  readonly sfxPreset: SfxType;
}

/** 冲刺派生突进拳配置（附属于 BASIC_COMBO 槽位，冲刺贴身后触发） */
export interface DashAttackStepDef {
  readonly name: string;
  readonly poseId: PosePrimitiveId;
  readonly poseModifier?: PoseModifier;
  readonly damage: number;
  readonly shieldMultiplier: number;
  readonly startup: number;
  readonly active: number;
  readonly recovery: number;
  readonly range: number;
  readonly lungeDistance: number;
  readonly knockback: number;
  readonly hitstunSec: number;
  readonly hitstopKey: HitstopKey;
  readonly hitstopOverrideSec?: number;
  readonly shakeAmplitude: number;
  readonly shakeDurationSec: number;
  readonly energyGainOnHit: number;
  readonly allowCrit: boolean;
  readonly chainsIntoStep2: boolean;
  readonly vfxPreset: VfxPresetId;
  readonly sfxPreset: SfxType;
}

/** 防守槽位配置（挂于 DEFENSE 技能下：普通防守攒能 + 完美防守严格 2× 能量翻倍 + 反击） */
export interface DefenseSkillSpec {
  /** 主动举盾常规减伤比例 (如 0.65) */
  readonly guardDamageReduction: number;
  /** 正面有效格挡与弹反扇角 (度，如 140) */
  readonly frontArcDeg: number;
  /** 普通举盾格挡成功时获得的能量（非负） */
  readonly guardEnergyGain: number;
  /** 完美防守（弹反）判定窗口 (s，如 0.15) */
  readonly perfectWindowSec: number;
  /** 完美防守能量收益倍率（核心规则严格锁定 === 2） */
  readonly perfectDefenseEnergyMultiplier: number;
  /** 完美防守防刷内置冷却 (s) */
  readonly perfectInternalCooldownSec: number;
  /** 完美防守立即回复的 Boost 推进值 */
  readonly perfectBoostRestore: number;
  /** 完美防守震停攻击方硬直时长 (s) */
  readonly perfectStaggerSec: number;
  /** 完美防守反击伤害 */
  readonly counterDamage: number;
  /** 完美防守反击破盾倍率 */
  readonly counterShieldMultiplier: number;
  /** 完美防守反击有效射程 (m) */
  readonly counterRange: number;
  readonly counterPoseId: PosePrimitiveId;
  readonly counterAllowCrit: boolean;
}

/** 终极必杀槽位配置（挂于 ULTIMATE 技能下） */
export interface UltimateSkillSpec {
  /** 下黑边四字必杀角标（如 '电浆裂空' / '煌金陨星' / '熔核崩山' / '断界零闪'） */
  readonly moveName: string;
  /** 英文副标 */
  readonly moveSubName: string;
  /** 横幅中文大标题 */
  readonly cnTitle: string;
  /** 0.40s 爆拳预兆蓄势时长 (s) */
  readonly telegraphSec: number;
  /** 1.15s Stage A+B 特写定格总时长 (s) */
  readonly freezeSec: number;
  /** 释放突进与爆裂活跃总时长 (s) */
  readonly activeSec: number;
  /** 超音速突进速度 (m/s) */
  readonly rushSpeed: number;
  /** 大招对主动举盾的减伤比例（低减伤强穿透，如 0.35 / 0.25 / 0.30） */
  readonly guardDamageReduction: number;
  /** 68ms 裂屏冲击帧主题强调色 (24-bit HEX) */
  readonly impactAccentHex: number;
  /** 裂屏一文字斜斩倾角 (rad) */
  readonly impactAngleRad: number;
  /** 可选旧枚举直通（valkyrie='violet_black', ronin='gold_black'；新机走 'custom_accent'） */
  readonly legacyImpactStyle?: ImpactFrameStyle;
  /** 突进期间环绕目标瞬闪残影与切线次数（0 表示常规直线残影；断界零闪为 5） */
  readonly blitzOrbitFlashes?: number;
  /** 命中当帧是否触发空间斜斩裂隙 VFX（默认 true；地裂砸击类可设 false） */
  readonly spawnSlashRift?: boolean;
}

/** 统一技能注册条目（SKILL_REGISTRY 值类型） */
export interface SkillDef {
  readonly id: string;
  readonly name: string;
  readonly category: SkillCategory;
  readonly poseId: PosePrimitiveId;
  readonly poseModifier?: PoseModifier;
  /** 动作总时长 (s)，必须 > 0 */
  readonly duration: number;
  /** 前摇时长 (s)，满足 0 <= windupSec <= hitAtSec */
  readonly windupSec: number;
  /** 主判定时刻 (s)，满足 windupSec <= hitAtSec <= duration */
  readonly hitAtSec: number;
  /** 多段命中时刻表 (s，可选，严格递增且位于 (0, duration]) */
  readonly multiHitTimes?: readonly number[];
  /** 多段伤害分配（可选，长度须等于 multiHitTimes，之和等于 damage） */
  readonly multiHitDamages?: readonly number[];
  /** 有效释放/判定距离窗 (m) */
  readonly rangeMin: number;
  readonly rangeMax: number;
  /** 主基础伤害（DEFENSE 为 0 或反击基准以 defenseSpec.counterDamage 为准） */
  readonly damage: number;
  /** 对护盾倍率 (> 0) */
  readonly shieldMultiplier: number;
  /** 护盾穿透直伤比例 [0, 1] */
  readonly shieldPierceRatio: number;
  /** 击退距离 (m) */
  readonly knockback: number;
  /** 受击硬直时长 (s) */
  readonly hitstunSec: number;
  /** 是否触发双脚犁地火星滑行 */
  readonly triggerSkid: boolean;
  /** 犁地滑行持续时长 (s) */
  readonly skidDurationSec: number;
  /** 犁地减速曲线幂指数（如 2.8 / 3.0；不触发犁地时为 0） */
  readonly skidPower: number;
  /** 关联 COMBAT_FEEL_CONFIG 的顿帧/慢放/顿震配置键 */
  readonly hitstopKey: HitstopKey;
  /** 可选单招精确顿帧覆写 (s) */
  readonly hitstopOverrideSec?: number;
  readonly slowMoScaleOverride?: number;
  readonly slowMoDurationOverrideSec?: number;
  /** 定向顿震振幅 (m，严格 <= 0.17；BASIC_COMBO 段1/2 与 DEFENSE 恒为 0) */
  readonly shakeAmplitude: number;
  /** 定向顿震时长 (s，严格 <= 0.16；BASIC_COMBO 段1/2 与 DEFENSE 恒为 0) */
  readonly shakeDurationSec: number;
  /** 冷却下限 (s) */
  readonly cooldown: number;
  /** 可选冷却上限 (s，用于带随机呼吸波动的招式如 5.4~6.8s) */
  readonly cooldownMax?: number;
  /** Boost 推进消耗 */
  readonly staminaCost: number;
  /** 必杀能量消耗（常规 0，ULTIMATE 严格 100） */
  readonly energyCost: number;
  /** 命中攒能（BASIC_COMBO / OFFENSE 命中推进必杀槽） */
  readonly energyGainOnHit: number;
  /** 突进速度 (m/s) */
  readonly dashSpeed: number;
  /** 吸附/前冲位移 (m) */
  readonly lungeDistance: number;
  /** 凌空峰值高度 (m，0 为地面招式) */
  readonly airApex: number;
  /** 停机坪永久焦坑半径 (m，0 表示不留焦坑) */
  readonly craterRadius: number;
  /** 是否允许触发机甲暴击被动（如 phantom_ult 严格 false） */
  readonly allowCrit: boolean;
  /** 动作期间是否附带霸体 */
  readonly superArmor?: boolean;
  readonly vfxPreset: VfxPresetId;
  readonly sfxPreset: SfxType;
  /** AI 选招权重（非负，同机双 OFFENSE 满足单调约束） */
  readonly aiWeight: number;
  /** 仅 BASIC_COMBO 必填：三段普攻详情 + 冲刺派生拳 */
  readonly comboSteps?: readonly [ComboStepDef, ComboStepDef, ComboStepDef];
  readonly dashAttack?: DashAttackStepDef;
  /** 仅 DEFENSE 必填：格挡攒能 + 完美防守 2× 翻倍 + 反击规格 */
  readonly defenseSpec?: DefenseSkillSpec;
  /** 仅 ULTIMATE 必填：四段电影大招时轴、角标与冲击帧规格 */
  readonly ultimateSpec?: UltimateSkillSpec;
}

// ============================================================================
// 3. 模块化部件插槽、零自发光 PBR 色板与机甲注册契约 (`MECHA_REGISTRY`)
// ============================================================================

export type MechaArchetype = 'striker' | 'counter' | 'juggernaut' | 'skirmisher';

export type HeadStyle =
  | 'aero_helmet'
  | 'horned_samurai'
  | 'flat_siege'
  | 'sharp_ninja'
  | 'monkey_crown'
  | 'knight_visor'
  | 'reaper_hood'
  | 'oni_tesla';
export type ShoulderStyle =
  | 'sleek_pauldrons'
  | 'layered_blade'
  | 'heavy_bulk'
  | 'wing_fin'
  | 'cloud_mantle'
  | 'joust_pauldron'
  | 'mantle_ribs'
  | 'tesla_coils';
export type ChestStyle =
  | 'streamlined'
  | 'angular_core'
  | 'fortress_plate'
  | 'slim_vector'
  | 'jade_cuirass'
  | 'crusader_plate'
  | 'ribcage_corset'
  | 'vajra_core';
export type SpineStyle =
  | 'titanium_violet'
  | 'gold_crest'
  | 'dual_exhaust'
  | 'thruster_fins'
  | 'nimbus_ring'
  | 'cryo_prisms'
  | 'arachnid_rig'
  | 'raijin_drums';
export type ForearmStyle =
  | 'gauntlet'
  | 'bracer_blade'
  | 'pile_bunker'
  | 'twin_edge'
  | 'ruyi_staff'
  | 'cryo_lance'
  | 'war_scythe'
  | 'dual_mauls';

/** 非等比烘焙体型比例（由 mechaFactory 在建网阶段烘焙，杜绝关节剪切畸变） */
export interface BodyScale {
  readonly width: number;
  readonly height: number;
  readonly depth: number;
}

/**
 * 实体装甲物理材质配置（编译期类型级禁止任何 emissive 配置，硬锁五大实体甲零自发光铁律！）
 */
export interface SolidArmorMaterialSpec {
  readonly hex: number;
  readonly metalness: number;
  readonly roughness: number;
  readonly envMapIntensity: number;
  readonly bumpScale?: number;
  readonly clearcoat?: number;
  readonly clearcoatRoughness?: number;
  readonly useDetailMap?: boolean;
  readonly emissive?: never;
  readonly emissiveIntensity?: never;
}

/** 完整单机 PBR 材质色板 Schema（五大实体甲严格零自发光 + 局部拳锋/极细光缝受控发光） */
export interface MechaPaletteSpec {
  readonly primary: SolidArmorMaterialSpec;
  readonly frame: SolidArmorMaterialSpec;
  readonly accent: SolidArmorMaterialSpec;
  readonly silver: SolidArmorMaterialSpec;
  readonly visor: SolidArmorMaterialSpec;
  readonly coreGlow: {
    readonly hex: number;
    readonly baseIntensity: number;
  };
  readonly secondaryGlow: {
    readonly hex: number;
    readonly baseIntensity: number;
  };
  readonly fistGlow: {
    readonly restHex: number;
    readonly activeHex: number;
    readonly peakHex: number;
    readonly maxIntensity: number;
  };
  readonly shieldHex: number;
  readonly bladeGlowHex: number;
  readonly flameCoreHex: number;
  readonly flameEdgeHex: number;
}

/** 细节饰条材质槽路由（彻底消灭散落于骨架构建的 isRonin 三元表达式） */
export interface TrimMaterialRouting {
  readonly pelvisSideSlot: 'primary' | 'accent';
  readonly beltBuckleSlot: 'primary' | 'accent';
  readonly trimLineSlot: 'accent' | 'coreEmissive';
  readonly jointRingSlot: 'accent' | 'silver';
}

/** 主/内构/边饰与拳锋静息材质速查摘要（与 palette 同源对齐，便于轻量材质工厂消费） */
export interface MechaArmorFinishSpec {
  readonly metalness: number;
  readonly roughness: number;
  readonly clearcoat: number;
  readonly clearcoatRoughness: number;
  readonly envMapIntensity: number;
  readonly bumpScale: number;
  readonly useDetailMap: boolean;
  readonly frameMetalness: number;
  readonly accentFinish: {
    readonly metalness: number;
    readonly roughness: number;
    readonly clearcoat: number;
    readonly clearcoatRoughness: number;
    readonly envMapIntensity: number;
  };
  readonly fistRestHex: number;
}

/** 单台机甲 5 插槽程序化拼装规格 */
export interface MechaAssemblySpec {
  readonly headStyle: HeadStyle;
  readonly shoulderStyle: ShoulderStyle;
  readonly chestStyle: ChestStyle;
  readonly spineStyle: SpineStyle;
  readonly forearmStyle: ForearmStyle;
  readonly bodyScale: BodyScale;
  readonly trimRouting: TrimMaterialRouting;
  readonly armorFinish: MechaArmorFinishSpec;
}

/** 单机动态 CSS 主题变量组（由 HudOverlay 按席位动态注入 --unit-*） */
export interface MechaThemeCss {
  /** --unit-primary：主装甲底色 (#RRGGBB) */
  readonly primary: string;
  /** --unit-accent：高饱和能量主色 (#RRGGBB) */
  readonly accent: string;
  /** --unit-accent-soft：浅辉光辅色 (#RRGGBB) */
  readonly accentSoft: string;
  /** --unit-accent-rgb：逗号分隔 RGB ("180, 76, 255") */
  readonly accentRgb: string;
  /** --unit-glow：血条/连击/边框霓虹色 (#RRGGBB) */
  readonly glow: string;
  /** --unit-deep：深色渐变尾色 (#RRGGBB) */
  readonly deep: string;
}

/** 单机基础生存、机动、碎核与暴击被动属性 */
export interface MechaStatsDef {
  readonly height: number;
  readonly maxHp: number;
  readonly maxShield: number;
  readonly shieldRegenRate: number;
  readonly moveSpeed: number;
  readonly dashDistance: number;
  readonly dashDuration: number;
  readonly dashInvincibleSec: number;
  readonly dashCooldown: number;
  readonly dashBoostCost: number;
  readonly phaseStealth: boolean;
  readonly meleeComboCooldown: number;
  /** 50% 碎核触发时的无敌时长 (s) 与必杀回能（valkyrie/ronin 严格锁死 0.8 / 12） */
  readonly coreShatterInvincibleSec: number;
  readonly coreShatterUltimateGain: number;
  /** 随时间被动能量回复速率 (%/s，常规期与 Overdrive 期) */
  readonly energyPassiveRateNormal: number;
  readonly energyPassiveRateOverdrive: number;
  /** 暴击被动配置（phantom 22% × 1.26；常规机甲 chance = 0, multiplier = 1.0） */
  readonly critChance: number;
  readonly critMultiplier: number;
}

/** 单机 Utility AI 人格与防反权重配置 */
export interface MechaAiProfile {
  readonly preferredRangeMin: number;
  readonly preferredRangeMax: number;
  readonly attackCadenceMinSec: number;
  readonly attackCadenceMaxSec: number;
  readonly aggroWeight: number;
  readonly dashEngageChance: number;
  readonly dashFollowUpChance: number;
  readonly offensePrimaryWeight: number;
  readonly offenseSecondaryWeight: number;
  readonly defenseBaseChance: {
    readonly melee: number;
    readonly heavy: number;
    readonly ultimate: number;
  };
  /** 三项防御权重和严格 === 1.0 */
  readonly defenseWeights: {
    readonly dodge: number;
    readonly parry: number;
    readonly guard: number;
  };
  readonly parryTimingAccuracy: number;
  readonly parryTimingAccuracyPhase2: number;
  readonly dodgeLeadTimeSec: number;
  readonly parryLeadTimeSec: number;
  readonly phase2ParryWeightMult: number;
}

/** 每台机甲严格固定的 5 技能位绑定（1 BASIC_COMBO + 1 DEFENSE + 2 OFFENSE + 1 ULTIMATE） */
export interface MechaSkillLoadout {
  readonly basicCombo: string;
  readonly defense: string;
  readonly offense: readonly [string, string];
  readonly ultimate: string;
}

/** 机甲完整注册定义（MECHA_REGISTRY 值类型） */
export interface MechaDef {
  readonly id: MechaId;
  readonly slotIndex: number;
  readonly displayName: string;
  /** 紧凑 HUD / 机库列表 2~3 字简称（默认截取 displayName 尾字） */
  readonly shortName?: string;
  readonly codename: string;
  readonly roleSummary: string;
  readonly archetype: MechaArchetype;
  /** 机库与大招特写徽记样式预设（默认 'hex_core'） */
  readonly emblemStyle?: MechaEmblemStyle;
  /** 胜利语音字幕与音调配置 */
  readonly voiceProfile?: MechaVoiceProfile;
  /** 自动观战与大招镜头构图配置 */
  readonly cameraProfile?: MechaCameraProfile;
  /** 大招蓄力英雄姿势预设（默认 'ult_charge'） */
  readonly ultChargePoseId?: UltChargePoseId;
  /** 大招定格阶段背景舞台图腾预设（默认 'generic_halo'） */
  readonly ultChargeBackdropStyle?: UltChargeBackdropStyle;
  readonly stats: MechaStatsDef;
  readonly aiProfile: MechaAiProfile;
  readonly assembly: MechaAssemblySpec;
  readonly palette: MechaPaletteSpec;
  readonly themeCss: MechaThemeCss;
  readonly animProfile: MechaAnimProfile;
  /** 整机默认动作修饰器（供渲染快照与 mechaFactory 快速读取） */
  readonly poseModifier: PoseModifier;
  /** 固定 5 槽位结构化引用 */
  readonly loadout: MechaSkillLoadout;
  /** 扁平 5 技能 ID 列表（顺序：basicCombo, defense, offense[0], offense[1], ultimate） */
  readonly skillIds: readonly [string, string, string, string, string];
  /** 大招四字角标、副标与 68ms 通用冲击帧参数 */
  readonly ultMoveName: string;
  readonly ultMoveSubName: string;
  readonly ultCnTitle: string;
  readonly ultImpactAccent: number;
  readonly ultImpactAngle: number;
  readonly ultImpactLegacyStyle?: ImpactFrameStyle;
}

// ============================================================================
// 4. 注册表强校验器输出契约 (`validator.ts`)
// ============================================================================

export type RegistryValidationSeverity = 'FATAL' | 'WARN';

export interface RegistryValidationIssue {
  readonly scope: 'SKILL' | 'MECHA' | 'REGISTRY';
  readonly targetId: string;
  readonly path: string;
  readonly severity: RegistryValidationSeverity;
  readonly message: string;
}

export interface RegistryValidationReport {
  readonly ok: boolean;
  readonly mechaCount: number;
  readonly skillCount: number;
  readonly errors: readonly RegistryValidationIssue[];
  readonly warnings: readonly RegistryValidationIssue[];
}
