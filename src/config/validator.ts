/**
 * AEGIS ZERO // 机甲决斗 v5.0 — 注册表强校验器与基线防漂移断言 (`src/config/validator.ts`)
 *
 * 零 Three.js 依赖，可在 `src/main.ts` 启动期与 Node.js / QA 回归脚本中直接调用。
 *
 * 覆盖校验项：
 * 1. 每台机甲严格 5 技能位 (`1 BASIC_COMBO + 1 DEFENSE + 2 OFFENSE + 1 ULTIMATE`) 且全部引用存在；
 * 2. 能量规则锁死：`DEFENSE.defenseSpec.perfectDefenseEnergyMultiplier === 2`、`guardEnergyGain >= 0`、`ULTIMATE.energyCost === 100`；
 * 3. 全数值有限性、合法区间与零除防护 (`hp/shield/moveSpeed/duration/cooldown/hitAt/skidPower`)；
 * 4. `multiHitTimes` 长度、严格递增、边界与伤害拆解校验；
 * 5. `aiWeight` 单调性与 `dodge + parry + guard === 1.0` 归一化；
 * 6. 防眩晕红线：`shakeAmplitude <= 0.17`、`shakeDurationSec <= 0.16`、`BASIC_COMBO` 段 1/2 与 `DEFENSE` 震幅 `=== 0`；
 * 7. 颜色 HEX (`0..0xffffff`)、CSS (`#RRGGBB` / `accentRgb`)、五大实体装甲零 `emissive`、合法枚举集合；
 * 8. `assertBaselineLocked()` 供 QA 断言 `valkyrie / ronin` 基线零漂移。
 */

import type {
  ChestStyle,
  ComboStepDef,
  ForearmStyle,
  HeadStyle,
  HitstopKey,
  MatchupConfig,
  MechaDef,
  MechaEmblemStyle,
  PosePrimitiveId,
  RegistryValidationIssue,
  RegistryValidationReport,
  RegistryValidationSeverity,
  SfxType,
  ShoulderStyle,
  SkillCategory,
  SkillDef,
  SolidArmorMaterialSpec,
  SpineStyle,
  UltChargeBackdropStyle,
  UltChargePoseId,
  UltDirectorPresetId,
  VfxPresetId,
} from '../types/registry.ts';
import {
  COMBAT_FEEL_CONFIG,
  COMBAT_RULES_CONFIG,
  KUNG_FU_DAMAGE_CONFIG,
  MATCH_CONFIG,
  MECHA_CONFIGS,
} from './balance.ts';
import {
  DEFAULT_MATCHUP,
  MECHA_ORDER,
  MECHA_REGISTRY,
} from './mechas.ts';
import { SKILL_ENERGY_RULES, SKILL_REGISTRY } from './skills.ts';

const ID_PATTERN = /^[a-z][a-z0-9_-]{1,31}$/;
const CSS_HEX_PATTERN = /^#[0-9a-fA-F]{6}$/;
const CSS_RGB_PATTERN = /^(\d{1,3}),\s*(\d{1,3}),\s*(\d{1,3})$/;

const MAX_SHAKE_AMPLITUDE = 0.17;
const MAX_SHAKE_DURATION_SEC = 0.16;

const VALID_SKILL_CATEGORIES = new Set<SkillCategory>([
  'BASIC_COMBO',
  'DEFENSE',
  'OFFENSE',
  'ULTIMATE',
]);

const VALID_HITSTOP_KEYS = new Set<HitstopKey>([
  'lightHit',
  'mediumHit',
  'heavyHit',
  'aerialSlam',
  'perfectParry',
  'armorBreak',
  'coreShatter',
  'ultimateStart',
  'ultimateImpact',
  'knockout',
]);

const VALID_POSE_IDS = new Set<PosePrimitiveId>([
  'idle_stance',
  'locomotion_run',
  'dash_burst',
  'combo_jab',
  'combo_hook',
  'combo_uppercut',
  'flying_knee',
  'low_lunge',
  'shoulder_ram',
  'spin_kick',
  'aerial_slam',
  'phase_strike',
  'fist_clash',
  'guard',
  'parry_counter',
  'skid_knockback',
  'ult_charge',
  'ult_dash',
  'shockwave_jab',
  'shockwave_straight',
  'hitstun',
  'armor_break',
  'core_shatter',
  'ko_collapse',
  'iaido_hilt_check',
  'katana_slash_h',
  'katana_cleave_v',
  'iaido_guard',
  'iaido_counter',
  'katana_whirl_slash',
  'katana_meteor_cleave',
  'iaido_moon_ult',
  'piston_hammer',
  'heavy_sweep',
  'twin_smash',
  'fortress_brace',
  'bunker_counter',
  'bunker_quake_slam',
  'pile_cataclysm_ult',
  'twin_cross_slash',
  'spin_blade_flurry',
  'mist_evade_guard',
  'mirage_counter',
  'twin_scissor_spin',
  'phase_dive_xcut',
  'zero_blitz_ult',
  'staff_poke',
  'staff_sweep',
  'staff_pillar_slam',
  'staff_vault_thrust',
  'staff_spin_guard',
  'staff_counter_vault',
  'staff_whirlwind',
  'staff_sky_pole',
  'staff_cataclysm_ult',
  'lance_jab',
  'lance_upward_sweep',
  'lance_drill_pierce',
  'lance_joust_charge',
  'lance_shield_brace',
  'lance_riposte',
  'lance_frost_nova',
  'lance_meteor_drop',
  'lance_glacial_ult',
  'scythe_hook_slash',
  'scythe_reverse_rise',
  'scythe_guillotine',
  'scythe_reap_dash',
  'scythe_veil_guard',
  'scythe_reap_counter',
  'scythe_death_spiral',
  'scythe_execution_drop',
  'scythe_eclipse_ult',
  'maul_left_hook',
  'maul_right_cross',
  'maul_double_clap',
  'maul_thunder_rush',
  'maul_drum_brace',
  'maul_volt_counter',
  'maul_cyclone_smash',
  'maul_thunder_drop',
  'maul_thunder_ult',
  'wukong_idle',
  'glacier_idle',
  'reaper_idle',
  'raijin_idle',
]);

const VALID_VFX_PRESETS = new Set<VfxPresetId>([
  'jab_sparks',
  'hook_sparks',
  'uppercut_launch',
  'dash_fist',
  'spin_kick_ring',
  'aerial_slam_crater',
  'shoulder_ram_burst',
  'phase_strike_slash',
  'guard_deflect',
  'parry_shockwave',
  'parry_blink',
  'fist_clash_burst',
  'ult_plasma_rift',
  'ult_solar_meteor',
  'ult_molten_quake',
  'ult_zero_blitz',
  'ult_generic_rift',
  'katana_glint_draw',
  'katana_arc_h',
  'katana_arc_diag',
  'katana_thrust_line',
  'blade_deflect_arc',
  'katana_whirl_ring',
  'katana_cleave_crater',
  'piston_cone_jab',
  'bunker_sweep_wall',
  'magma_spike_burst',
  'quake_spire_crater',
  'twin_x_sparks',
  'twin_helix_slash',
  'blink_cut_line',
  'mirage_scissor_rings',
  'phase_dive_xcrater',
  'staff_jade_poke',
  'staff_cloud_sweep',
  'staff_pillar_burst',
  'staff_vault_trail',
  'staff_wheel_deflect',
  'staff_whirl_vortex',
  'staff_sky_crater',
  'ult_heaven_pillar',
  'lance_frost_pierce',
  'lance_ice_arc',
  'lance_spiral_drill',
  'lance_joust_cone',
  'lance_frost_wall',
  'lance_nova_spires',
  'lance_meteor_glacier',
  'ult_absolute_zero',
  'scythe_rose_hook',
  'scythe_crescent_rise',
  'scythe_guillotine_rift',
  'scythe_mist_reap',
  'scythe_thorn_deflect',
  'scythe_spiral_moons',
  'scythe_moon_crater',
  'ult_crimson_eclipse',
  'maul_volt_hook',
  'maul_arc_cross',
  'maul_thunder_clap',
  'maul_ram_bolts',
  'maul_faraday_guard',
  'maul_cyclone_bolts',
  'maul_sky_thunder',
  'ult_nine_heavens',
]);

const VALID_SFX_PRESETS = new Set<SfxType>([
  'melee_swing',
  'melee_hit',
  'shoot_railgun',
  'laser_charge',
  'laser_fire',
  'dash_boost',
  'shield_block',
  'perfect_parry',
  'guard_break',
  'core_shatter',
  'node_spawn',
  'node_captured',
  'ult_startup',
  'wall_impact',
  'overdrive',
  'ko_explosion',
  'ui_click',
  'plasma_whip',
  'blade_slash',
  'blade_parry',
  'piston_slam',
  'magma_quake',
  'blink_zip',
  'staff_whoosh',
  'cryo_shatter',
  'scythe_reap',
  'thunder_maul',
]);

const VALID_HEAD_STYLES = new Set<HeadStyle>([
  'aero_helmet',
  'horned_samurai',
  'flat_siege',
  'sharp_ninja',
  'monkey_crown',
  'knight_visor',
  'reaper_hood',
  'oni_tesla',
]);

const VALID_SHOULDER_STYLES = new Set<ShoulderStyle>([
  'sleek_pauldrons',
  'layered_blade',
  'heavy_bulk',
  'wing_fin',
  'cloud_mantle',
  'joust_pauldron',
  'mantle_ribs',
  'tesla_coils',
]);

const VALID_CHEST_STYLES = new Set<ChestStyle>([
  'streamlined',
  'angular_core',
  'fortress_plate',
  'slim_vector',
  'jade_cuirass',
  'crusader_plate',
  'ribcage_corset',
  'vajra_core',
]);

const VALID_SPINE_STYLES = new Set<SpineStyle>([
  'titanium_violet',
  'gold_crest',
  'dual_exhaust',
  'thruster_fins',
  'nimbus_ring',
  'cryo_prisms',
  'arachnid_rig',
  'raijin_drums',
]);

const VALID_FOREARM_STYLES = new Set<ForearmStyle>([
  'gauntlet',
  'bracer_blade',
  'pile_bunker',
  'twin_edge',
  'ruyi_staff',
  'cryo_lance',
  'war_scythe',
  'dual_mauls',
]);

const VALID_ULT_CHARGE_POSES = new Set<UltChargePoseId>([
  'ult_charge',
  'valk_ult_charge',
  'ronin_ult_charge',
  'titan_ult_charge',
  'phantom_ult_charge',
  'wukong_ult_charge',
  'glacier_ult_charge',
  'reaper_ult_charge',
  'raijin_ult_charge',
]);

const VALID_ULT_BACKDROP_STYLES = new Set<UltChargeBackdropStyle>([
  'seraph_halo',
  'solar_eclipse',
  'magma_spires',
  'phantom_echoes',
  'jade_nimbus',
  'glacial_sigil',
  'blood_moon',
  'thunder_wheel',
  'generic_halo',
]);

const VALID_EMBLEM_STYLES = new Set<MechaEmblemStyle>([
  'seraph_wings',
  'crescent_blade',
  'hex_reactor',
  'twin_rift',
  'jade_crown',
  'frost_lance',
  'crimson_scythe',
  'thunder_drum',
  'hex_core',
]);

const VALID_ULT_DIRECTOR_PRESETS = new Set<UltDirectorPresetId>([
  'striker_wings',
  'samurai_eclipse',
  'siege_bunker',
  'mirage_blitz',
  'wukong_pillar',
  'glacier_joust',
  'reaper_moon',
  'raijin_storm',
]);

export class RegistryValidationError extends Error {
  public readonly report: RegistryValidationReport;

  constructor(report: RegistryValidationReport) {
    const lines = report.errors
      .slice(0, 12)
      .map((e) => `  - [${e.scope}:${e.targetId}] ${e.path}: ${e.message}`);
    const suffix =
      report.errors.length > 12 ? `\n  ... 其余 ${report.errors.length - 12} 项错误已省略` : '';
    super(
      `[RegistryValidationError] 注册表校验失败（共 ${report.errors.length} 项 FATAL 错误）：\n${lines.join('\n')}${suffix}`,
    );
    this.name = 'RegistryValidationError';
    this.report = report;
  }
}

function isFiniteNum(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

function isValidHexInt(v: unknown): boolean {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0x000000 && v <= 0xffffff;
}

function isValidCssRgb(v: string): boolean {
  const m = CSS_RGB_PATTERN.exec(v);
  if (!m) return false;
  const r = Number(m[1]);
  const g = Number(m[2]);
  const b = Number(m[3]);
  return r >= 0 && r <= 255 && g >= 0 && g <= 255 && b >= 0 && b <= 255;
}

export interface ValidateRegistriesOptions {
  /** 存在 FATAL 错误时是否直接抛出 RegistryValidationError（默认 true） */
  readonly throwOnError?: boolean;
  /** 可选自定义机甲顺序（默认使用 MECHA_ORDER） */
  readonly mechaOrder?: readonly string[];
  /** 可选自定义默认对阵（默认使用 DEFAULT_MATCHUP） */
  readonly defaultMatchup?: MatchupConfig;
}

/**
 * 校验技能注册表与机甲注册表的结构、数值、能量规则、防眩晕红线与枚举完整性。
 */
export function validateRegistries(
  mechas: Readonly<Record<string, MechaDef>> = MECHA_REGISTRY,
  skills: Readonly<Record<string, SkillDef>> = SKILL_REGISTRY,
  options: ValidateRegistriesOptions = {},
): RegistryValidationReport {
  const {
    throwOnError = true,
    mechaOrder = MECHA_ORDER,
    defaultMatchup = DEFAULT_MATCHUP,
  } = options;
  const errors: RegistryValidationIssue[] = [];
  const warnings: RegistryValidationIssue[] = [];

  const push = (
    scope: RegistryValidationIssue['scope'],
    targetId: string,
    path: string,
    message: string,
    severity: RegistryValidationSeverity = 'FATAL',
  ): void => {
    const issue: RegistryValidationIssue = { scope, targetId, path, severity, message };
    if (severity === 'FATAL') {
      errors.push(issue);
    } else {
      warnings.push(issue);
    }
  };

  const check = (
    cond: boolean,
    scope: RegistryValidationIssue['scope'],
    targetId: string,
    path: string,
    message: string,
    severity: RegistryValidationSeverity = 'FATAL',
  ): void => {
    if (!cond) push(scope, targetId, path, message, severity);
  };

  const validateMultiHit = (
    targetId: string,
    pathPrefix: string,
    times: readonly number[] | undefined,
    damages: readonly number[] | undefined,
    totalDuration: number,
    totalDamage: number,
  ): void => {
    if (times === undefined) return;
    check(
      Array.isArray(times) && times.length >= 1,
      'SKILL',
      targetId,
      `${pathPrefix}.multiHitTimes`,
      'multiHitTimes 若提供则必须为非空数组',
    );
    for (let i = 0; i < times.length; i += 1) {
      const t = times[i];
      check(
        isFiniteNum(t) && t > 0 && t <= totalDuration + 1e-6,
        'SKILL',
        targetId,
        `${pathPrefix}.multiHitTimes[${i}]`,
        `多段命中时刻 ${t} 超出有效范围 (0, ${totalDuration}]`,
      );
      if (i > 0) {
        check(
          t > times[i - 1],
          'SKILL',
          targetId,
          `${pathPrefix}.multiHitTimes[${i}]`,
          `multiHitTimes 必须严格递增 (${times[i - 1]} -> ${t})`,
        );
      }
    }
    if (damages !== undefined) {
      check(
        damages.length === times.length,
        'SKILL',
        targetId,
        `${pathPrefix}.multiHitDamages`,
        `multiHitDamages 长度 (${damages.length}) 必须等于 multiHitTimes 长度 (${times.length})`,
      );
      let sum = 0;
      for (let i = 0; i < damages.length; i += 1) {
        check(
          isFiniteNum(damages[i]) && damages[i] > 0,
          'SKILL',
          targetId,
          `${pathPrefix}.multiHitDamages[${i}]`,
          `多段单次伤害必须为正有限数`,
        );
        sum += damages[i];
      }
      check(
        Math.abs(sum - totalDamage) <= 1e-4,
        'SKILL',
        targetId,
        `${pathPrefix}.multiHitDamages`,
        `多段伤害之和 (${sum}) 必须等于总伤害 (${totalDamage})`,
      );
    }
  };

  // ==========================================================================
  // A. 技能注册表逐项校验
  // ==========================================================================
  const feelKeys = new Set(Object.keys(COMBAT_FEEL_CONFIG));

  for (const [key, s] of Object.entries(skills)) {
    check(
      typeof key === 'string' && ID_PATTERN.test(key),
      'SKILL',
      key,
      'id',
      `技能键名 "${key}" 不符合小写标识符规范`,
    );
    check(
      s.id === key,
      'SKILL',
      key,
      'id',
      `键名 "${key}" 与 skill.id "${s.id}" 不一致`,
    );
    check(
      typeof s.name === 'string' && s.name.trim().length > 0,
      'SKILL',
      key,
      'name',
      '技能名称不能为空',
    );
    check(
      VALID_SKILL_CATEGORIES.has(s.category),
      'SKILL',
      key,
      'category',
      `非法技能分类 "${String(s.category)}"，仅允许 BASIC_COMBO | DEFENSE | OFFENSE | ULTIMATE`,
    );
    check(
      VALID_POSE_IDS.has(s.poseId),
      'SKILL',
      key,
      'poseId',
      `非法动作原语 poseId "${String(s.poseId)}"`,
    );
    check(
      VALID_HITSTOP_KEYS.has(s.hitstopKey) && feelKeys.has(s.hitstopKey),
      'SKILL',
      key,
      'hitstopKey',
      `非法 hitstopKey "${String(s.hitstopKey)}"，不存在于 COMBAT_FEEL_CONFIG`,
    );
    check(
      VALID_VFX_PRESETS.has(s.vfxPreset),
      'SKILL',
      key,
      'vfxPreset',
      `非法 vfxPreset "${String(s.vfxPreset)}"`,
    );
    check(
      VALID_SFX_PRESETS.has(s.sfxPreset),
      'SKILL',
      key,
      'sfxPreset',
      `非法 sfxPreset "${String(s.sfxPreset)}"`,
    );

    // 时轴与零除防护
    check(
      isFiniteNum(s.duration) && s.duration > 0 && s.duration <= 5.0,
      'SKILL',
      key,
      'duration',
      `duration (${s.duration}) 必须位于 (0, 5.0]`,
    );
    check(
      isFiniteNum(s.windupSec) && s.windupSec >= 0 && s.windupSec <= s.hitAtSec + 1e-6,
      'SKILL',
      key,
      'windupSec',
      `windupSec (${s.windupSec}) 必须满足 0 <= windupSec <= hitAtSec (${s.hitAtSec})`,
    );
    check(
      isFiniteNum(s.hitAtSec) && s.hitAtSec >= 0 && s.hitAtSec <= s.duration + 1e-6,
      'SKILL',
      key,
      'hitAtSec',
      `hitAtSec (${s.hitAtSec}) 必须位于 [0, duration(${s.duration})]`,
    );
    check(
      isFiniteNum(s.cooldown) && s.cooldown >= 0,
      'SKILL',
      key,
      'cooldown',
      `cooldown (${s.cooldown}) 必须为非负有限数`,
    );
    if (s.cooldownMax !== undefined) {
      check(
        isFiniteNum(s.cooldownMax) && s.cooldownMax >= s.cooldown,
        'SKILL',
        key,
        'cooldownMax',
        `cooldownMax (${s.cooldownMax}) 必须 >= cooldown (${s.cooldown})`,
      );
    }

    // 距离、伤害、击退、犁地减速幂指数
    check(
      isFiniteNum(s.rangeMin) && isFiniteNum(s.rangeMax) && s.rangeMin >= 0 && s.rangeMin <= s.rangeMax,
      'SKILL',
      key,
      'range',
      `距离区间 [${s.rangeMin}, ${s.rangeMax}] 非法`,
    );
    check(
      isFiniteNum(s.damage) && s.damage >= 0 && s.damage <= 600,
      'SKILL',
      key,
      'damage',
      `damage (${s.damage}) 越界，必须位于 [0, 600]`,
    );
    check(
      isFiniteNum(s.shieldMultiplier) && s.shieldMultiplier > 0 && s.shieldMultiplier <= 4.0,
      'SKILL',
      key,
      'shieldMultiplier',
      `shieldMultiplier (${s.shieldMultiplier}) 必须位于 (0, 4.0]（防破盾溢出除零）`,
    );
    check(
      isFiniteNum(s.shieldPierceRatio) && s.shieldPierceRatio >= 0 && s.shieldPierceRatio <= 1.0,
      'SKILL',
      key,
      'shieldPierceRatio',
      `shieldPierceRatio (${s.shieldPierceRatio}) 必须位于 [0, 1]`,
    );
    check(
      isFiniteNum(s.knockback) && s.knockback >= 0 && s.knockback <= 25.0,
      'SKILL',
      key,
      'knockback',
      `knockback (${s.knockback}) 必须位于 [0, 25]`,
    );
    check(
      isFiniteNum(s.hitstunSec) && s.hitstunSec >= 0 && s.hitstunSec <= 1.5,
      'SKILL',
      key,
      'hitstunSec',
      `hitstunSec (${s.hitstunSec}) 必须位于 [0, 1.5]`,
    );
    if (s.triggerSkid) {
      check(
        isFiniteNum(s.skidDurationSec) && s.skidDurationSec >= 0.15 && s.skidDurationSec <= 1.5,
        'SKILL',
        key,
        'skidDurationSec',
        `触发犁地时 skidDurationSec (${s.skidDurationSec}) 必须位于 [0.15, 1.5]`,
      );
      check(
        isFiniteNum(s.skidPower) && s.skidPower >= 1.0 && s.skidPower <= 5.0,
        'SKILL',
        key,
        'skidPower',
        `触发犁地时 skidPower 减速幂指数 (${s.skidPower}) 必须位于 [1.0, 5.0]`,
      );
    } else {
      check(
        isFiniteNum(s.skidPower) && s.skidPower === 0,
        'SKILL',
        key,
        'skidPower',
        `未触发犁地时 skidPower 应为 0（当前 ${s.skidPower}）`,
      );
    }

    // 资源与 AI 权重
    check(
      isFiniteNum(s.staminaCost) && s.staminaCost >= 0 && s.staminaCost <= COMBAT_RULES_CONFIG.boost.max,
      'SKILL',
      key,
      'staminaCost',
      `staminaCost (${s.staminaCost}) 越界`,
    );
    check(
      isFiniteNum(s.energyCost) && s.energyCost >= 0 && s.energyCost <= SKILL_ENERGY_RULES.readonlyMax,
      'SKILL',
      key,
      'energyCost',
      `energyCost (${s.energyCost}) 越界`,
    );
    check(
      isFiniteNum(s.energyGainOnHit) && s.energyGainOnHit >= 0,
      'SKILL',
      key,
      'energyGainOnHit',
      `energyGainOnHit (${s.energyGainOnHit}) 不可为负`,
    );
    check(
      isFiniteNum(s.airApex) && s.airApex >= 0 && s.airApex <= 8.0,
      'SKILL',
      key,
      'airApex',
      `airApex (${s.airApex}) 必须位于 [0, 8.0]`,
    );
    check(
      isFiniteNum(s.craterRadius) && s.craterRadius >= 0 && s.craterRadius <= 8.0,
      'SKILL',
      key,
      'craterRadius',
      `craterRadius (${s.craterRadius}) 必须位于 [0, 8.0]`,
    );
    check(
      isFiniteNum(s.aiWeight) && s.aiWeight >= 0,
      'SKILL',
      key,
      'aiWeight',
      `aiWeight (${s.aiWeight}) 必须 >= 0`,
    );

    // 防眩晕红线：shakeAmplitude <= 0.17, shakeDurationSec <= 0.16
    check(
      isFiniteNum(s.shakeAmplitude) && s.shakeAmplitude >= 0 && s.shakeAmplitude <= MAX_SHAKE_AMPLITUDE,
      'SKILL',
      key,
      'shakeAmplitude',
      `shakeAmplitude (${s.shakeAmplitude}) 突破防眩晕上限 ${MAX_SHAKE_AMPLITUDE}`,
    );
    check(
      isFiniteNum(s.shakeDurationSec) && s.shakeDurationSec >= 0 && s.shakeDurationSec <= MAX_SHAKE_DURATION_SEC,
      'SKILL',
      key,
      'shakeDurationSec',
      `shakeDurationSec (${s.shakeDurationSec}) 突破防眩晕上限 ${MAX_SHAKE_DURATION_SEC}`,
    );
    if (s.hitstopOverrideSec !== undefined) {
      check(
        isFiniteNum(s.hitstopOverrideSec) && s.hitstopOverrideSec >= 0 && s.hitstopOverrideSec <= 0.30,
        'SKILL',
        key,
        'hitstopOverrideSec',
        `hitstopOverrideSec (${s.hitstopOverrideSec}) 必须位于 [0, 0.30]`,
      );
    }

    // 顶层 multiHitTimes 校验
    validateMultiHit(key, 'skill', s.multiHitTimes, s.multiHitDamages, s.duration, s.damage);

    // 分类专项校验
    if (s.category === 'BASIC_COMBO') {
      check(
        s.shakeAmplitude === 0 && s.shakeDurationSec === 0,
        'SKILL',
        key,
        'shakeAmplitude',
        'BASIC_COMBO 起手主配置震幅与时长必须严格为 0',
      );
      check(
        Array.isArray(s.comboSteps) && s.comboSteps.length === 3,
        'SKILL',
        key,
        'comboSteps',
        'BASIC_COMBO 必须包含完整的 3 段连招定义 (step 1/2/3)',
      );
      if (s.comboSteps && s.comboSteps.length === 3) {
        s.comboSteps.forEach((step: ComboStepDef, idx: number) => {
          const stepPath = `comboSteps[${idx}]`;
          check(
            step.stepIndex === idx + 1,
            'SKILL',
            key,
            `${stepPath}.stepIndex`,
            `stepIndex 必须为 ${idx + 1}`,
          );
          check(
            VALID_POSE_IDS.has(step.poseId),
            'SKILL',
            key,
            `${stepPath}.poseId`,
            `非法 poseId "${String(step.poseId)}"`,
          );
          check(
            VALID_HITSTOP_KEYS.has(step.hitstopKey) && feelKeys.has(step.hitstopKey),
            'SKILL',
            key,
            `${stepPath}.hitstopKey`,
            `非法 hitstopKey "${String(step.hitstopKey)}"`,
          );
          check(
            VALID_VFX_PRESETS.has(step.vfxPreset),
            'SKILL',
            key,
            `${stepPath}.vfxPreset`,
            `非法 vfxPreset "${String(step.vfxPreset)}"`,
          );
          check(
            VALID_SFX_PRESETS.has(step.sfxPreset),
            'SKILL',
            key,
            `${stepPath}.sfxPreset`,
            `非法 sfxPreset "${String(step.sfxPreset)}"`,
          );
          check(
            isFiniteNum(step.startup) && step.startup >= 0.04 &&
              isFiniteNum(step.active) && step.active >= 0.03 &&
              isFiniteNum(step.recovery) && step.recovery >= 0,
            'SKILL',
            key,
            `${stepPath}.timing`,
            '连招前后摇/有效帧非法（startup >= 0.04, active >= 0.03, recovery >= 0）',
          );
          const stepDur = step.startup + step.active + step.recovery;
          check(
            isFiniteNum(step.damage) && step.damage >= 0,
            'SKILL',
            key,
            `${stepPath}.damage`,
            '单段伤害不可为负',
          );
          check(
            isFiniteNum(step.shieldMultiplier) && step.shieldMultiplier > 0 && step.shieldMultiplier <= 4.0,
            'SKILL',
            key,
            `${stepPath}.shieldMultiplier`,
            '单段破盾倍率必须位于 (0, 4.0]',
          );
          check(
            isFiniteNum(step.energyGainOnHit) && step.energyGainOnHit >= 0,
            'SKILL',
            key,
            `${stepPath}.energyGainOnHit`,
            '普攻命中攒能不可为负',
          );
          // 段 1/2 严格零震屏红线
          if (step.stepIndex === 1 || step.stepIndex === 2) {
            check(
              step.shakeAmplitude === 0 && step.shakeDurationSec === 0,
              'SKILL',
              key,
              `${stepPath}.shakeAmplitude`,
              `BASIC_COMBO 段 ${step.stepIndex} 震屏必须严格为 0（防眩晕红线）`,
            );
          } else {
            check(
              isFiniteNum(step.shakeAmplitude) &&
                step.shakeAmplitude >= 0 &&
                step.shakeAmplitude <= MAX_SHAKE_AMPLITUDE &&
                isFiniteNum(step.shakeDurationSec) &&
                step.shakeDurationSec >= 0 &&
                step.shakeDurationSec <= MAX_SHAKE_DURATION_SEC,
              'SKILL',
              key,
              `${stepPath}.shakeAmplitude`,
              `段 3 震屏越界（上限 ${MAX_SHAKE_AMPLITUDE}m / ${MAX_SHAKE_DURATION_SEC}s）`,
            );
          }
          if (step.triggerSkid) {
            check(
              isFiniteNum(step.skidDurationSec) && step.skidDurationSec >= 0.15 &&
                isFiniteNum(step.skidPower) && step.skidPower >= 1.0 && step.skidPower <= 5.0,
              'SKILL',
              key,
              `${stepPath}.skidPower`,
              '触发犁地时 skidDurationSec 与 skidPower 减速幂指数必须合法',
            );
          }
          validateMultiHit(key, stepPath, step.multiHitTimes, step.multiHitDamages, stepDur, step.damage);
        });
      }
      if (s.dashAttack) {
        const da = s.dashAttack;
        check(
          VALID_POSE_IDS.has(da.poseId) &&
            VALID_HITSTOP_KEYS.has(da.hitstopKey) &&
            VALID_VFX_PRESETS.has(da.vfxPreset) &&
            VALID_SFX_PRESETS.has(da.sfxPreset),
          'SKILL',
          key,
          'dashAttack',
          'dashAttack 枚举引用非法',
        );
        check(
          da.shakeAmplitude === 0 && da.shakeDurationSec === 0,
          'SKILL',
          key,
          'dashAttack.shakeAmplitude',
          '冲刺派生拳属于中击层级，震幅必须严格为 0',
        );
        check(
          isFiniteNum(da.startup) && da.startup >= 0.04 && isFiniteNum(da.damage) && da.damage >= 0,
          'SKILL',
          key,
          'dashAttack',
          'dashAttack 前摇或伤害非法',
        );
      }
    }

    if (s.category === 'DEFENSE') {
      check(
        s.shakeAmplitude === 0 && s.shakeDurationSec === 0,
        'SKILL',
        key,
        'shakeAmplitude',
        'DEFENSE 常规防守震幅与时长必须严格为 0（防眩晕红线）',
      );
      check(
        s.defenseSpec !== undefined,
        'SKILL',
        key,
        'defenseSpec',
        'DEFENSE 技能必须提供 defenseSpec',
      );
      if (s.defenseSpec) {
        const ds = s.defenseSpec;
        check(
          ds.perfectDefenseEnergyMultiplier === SKILL_ENERGY_RULES.perfectDefenseEnergyMultiplier,
          'SKILL',
          key,
          'defenseSpec.perfectDefenseEnergyMultiplier',
          `完美防守能量收益倍率必须严格锁定为 ${SKILL_ENERGY_RULES.perfectDefenseEnergyMultiplier}（当前 ${ds.perfectDefenseEnergyMultiplier}）`,
        );
        check(
          isFiniteNum(ds.guardEnergyGain) && ds.guardEnergyGain >= 0,
          'SKILL',
          key,
          'defenseSpec.guardEnergyGain',
          `普通防守攒能 guardEnergyGain (${ds.guardEnergyGain}) 必须为非负有限数`,
        );
        check(
          isFiniteNum(ds.guardDamageReduction) && ds.guardDamageReduction >= 0 && ds.guardDamageReduction <= 0.95,
          'SKILL',
          key,
          'defenseSpec.guardDamageReduction',
          '主动举盾减伤必须位于 [0, 0.95]',
        );
        check(
          isFiniteNum(ds.perfectWindowSec) && ds.perfectWindowSec > 0 && ds.perfectWindowSec <= 0.40,
          'SKILL',
          key,
          'defenseSpec.perfectWindowSec',
          '完美防守窗口必须位于 (0, 0.40s]',
        );
        check(
          VALID_POSE_IDS.has(ds.counterPoseId),
          'SKILL',
          key,
          'defenseSpec.counterPoseId',
          `非法反击 poseId "${String(ds.counterPoseId)}"`,
        );
      }
    }

    if (s.category === 'ULTIMATE') {
      check(
        s.energyCost === SKILL_ENERGY_RULES.ultimateEnergyCost,
        'SKILL',
        key,
        'energyCost',
        `ULTIMATE 技能能量消耗必须严格为 ${SKILL_ENERGY_RULES.ultimateEnergyCost}（当前 ${s.energyCost}）`,
      );
      check(
        s.ultimateSpec !== undefined,
        'SKILL',
        key,
        'ultimateSpec',
        'ULTIMATE 技能必须提供 ultimateSpec',
      );
      if (s.ultimateSpec) {
        const us = s.ultimateSpec;
        check(
          us.moveName.trim().length > 0 && us.moveSubName.trim().length > 0,
          'SKILL',
          key,
          'ultimateSpec.moveName',
          '大招四字角标与英文副标不能为空',
        );
        check(
          isFiniteNum(us.freezeSec) && us.freezeSec >= 0.5 && us.freezeSec <= 2.0,
          'SKILL',
          key,
          'ultimateSpec.freezeSec',
          `大招定格时长 freezeSec (${us.freezeSec}) 必须位于 [0.5, 2.0]`,
        );
        check(
          isFiniteNum(us.rushSpeed) && us.rushSpeed > 0,
          'SKILL',
          key,
          'ultimateSpec.rushSpeed',
          '大招突进速度 rushSpeed 必须 > 0',
        );
        check(
          isFiniteNum(us.guardDamageReduction) && us.guardDamageReduction >= 0 && us.guardDamageReduction <= 0.95,
          'SKILL',
          key,
          'ultimateSpec.guardDamageReduction',
          '大招举盾减伤必须位于 [0, 0.95]',
        );
        check(
          isValidHexInt(us.impactAccentHex),
          'SKILL',
          key,
          'ultimateSpec.impactAccentHex',
          '大招冲击帧颜色必须为合法 24-bit HEX 整数',
        );
        if (us.blitzOrbitFlashes !== undefined) {
          check(
            Number.isInteger(us.blitzOrbitFlashes) && us.blitzOrbitFlashes >= 0 && us.blitzOrbitFlashes <= 8,
            'SKILL',
            key,
            'ultimateSpec.blitzOrbitFlashes',
            'blitzOrbitFlashes 必须为 [0, 8] 整数',
          );
        }
        if (us.spawnSlashRift !== undefined) {
          check(
            typeof us.spawnSlashRift === 'boolean',
            'SKILL',
            key,
            'ultimateSpec.spawnSlashRift',
            'spawnSlashRift 必须为布尔值',
          );
        }
      }
    }
  }

  // ==========================================================================
  // B. 机甲注册表逐项校验
  // ==========================================================================
  check(
    Boolean(mechas[defaultMatchup.p1]) && Boolean(mechas[defaultMatchup.p2]),
    'REGISTRY',
    'DEFAULT_MATCHUP',
    'defaultMatchup',
    `缺少默认对阵机甲 "${defaultMatchup.p1}" 或 "${defaultMatchup.p2}"`,
  );

  for (const orderedId of mechaOrder) {
    check(
      Boolean(mechas[orderedId]),
      'REGISTRY',
      orderedId,
      'MECHA_ORDER',
      `MECHA_ORDER 中的机甲 "${orderedId}" 未在 MECHA_REGISTRY 中注册`,
    );
  }

  const checkSolidArmor = (
    mechaId: string,
    slotName: string,
    mat: SolidArmorMaterialSpec,
  ): void => {
    const p = `palette.${slotName}`;
    check(isValidHexInt(mat.hex), 'MECHA', mechaId, `${p}.hex`, `颜色值非法`);
    check(
      isFiniteNum(mat.metalness) && mat.metalness >= 0 && mat.metalness <= 1,
      'MECHA',
      mechaId,
      `${p}.metalness`,
      'metalness 必须位于 [0, 1]',
    );
    check(
      isFiniteNum(mat.roughness) && mat.roughness >= 0 && mat.roughness <= 1,
      'MECHA',
      mechaId,
      `${p}.roughness`,
      'roughness 必须位于 [0, 1]',
    );
    const raw = mat as unknown as Record<string, unknown>;
    check(
      raw.emissive === undefined && raw.emissiveIntensity === undefined,
      'MECHA',
      mechaId,
      p,
      `实体装甲 "${slotName}" 严禁配置 emissive / emissiveIntensity（五大实体甲零自发光铁律）`,
    );
  };

  for (const [key, m] of Object.entries(mechas)) {
    check(
      typeof key === 'string' && ID_PATTERN.test(key),
      'MECHA',
      key,
      'id',
      `机甲键名 "${key}" 不符合小写标识符规范`,
    );
    if (!m || typeof m !== 'object') {
      push('MECHA', key, 'root', '机甲定义必须为对象');
      continue;
    }
    check(m.id === key, 'MECHA', key, 'id', `键名 "${key}" 与 mecha.id "${m.id}" 不一致`);
    check(
      typeof m.displayName === 'string' &&
        m.displayName.trim().length > 0 &&
        typeof m.codename === 'string' &&
        m.codename.trim().length > 0,
      'MECHA',
      key,
      'displayName',
      '机甲中文名与英文代号不能为空',
    );
    const missingSection =
      !m.loadout || !Array.isArray(m.loadout.offense)
        ? 'loadout'
        : !m.stats
        ? 'stats'
        : !m.aiProfile || !m.aiProfile.defenseWeights
        ? 'aiProfile'
        : !m.assembly || !m.assembly.bodyScale || !m.assembly.armorFinish
        ? 'assembly'
        : !m.palette ||
            !m.palette.primary ||
            !m.palette.frame ||
            !m.palette.accent ||
            !m.palette.silver ||
            !m.palette.visor ||
            !m.palette.coreGlow ||
            !m.palette.secondaryGlow ||
            !m.palette.fistGlow
        ? 'palette'
        : !m.themeCss
        ? 'themeCss'
        : null;
    if (missingSection) {
      push('MECHA', key, missingSection, `机甲 "${key}" 缺少必填配置段 ${missingSection}`);
      continue;
    }

    // 1. 严格 5 技能位校验：1 BASIC_COMBO + 1 DEFENSE + 2 OFFENSE + 1 ULTIMATE
    check(
      Array.isArray(m.skillIds) && m.skillIds.length === 5,
      'MECHA',
      key,
      'skillIds',
      `每台机甲必须严格装配 5 个技能位（当前 ${m.skillIds?.length ?? 0}）`,
    );
    const uniqueSkills = new Set(m.skillIds);
    check(
      uniqueSkills.size === m.skillIds.length,
      'MECHA',
      key,
      'skillIds',
      'skillIds 存在重复技能 ID',
    );

    const expectedFromLoadout = [
      m.loadout.basicCombo,
      m.loadout.defense,
      m.loadout.offense[0],
      m.loadout.offense[1],
      m.loadout.ultimate,
    ];
    check(
      expectedFromLoadout.every((id, i) => m.skillIds[i] === id),
      'MECHA',
      key,
      'loadout',
      'loadout 5 槽位顺序与 skillIds 不一致',
    );

    const catCounts: Record<SkillCategory, number> = {
      BASIC_COMBO: 0,
      DEFENSE: 0,
      OFFENSE: 0,
      ULTIMATE: 0,
    };
    const resolved: SkillDef[] = [];
    for (const sid of m.skillIds) {
      const s = skills[sid];
      check(
        Boolean(s),
        'MECHA',
        key,
        `skillIds.${sid}`,
        `引用了不存在的技能 ID "${sid}"`,
      );
      if (s) {
        catCounts[s.category] += 1;
        resolved.push(s);
      }
    }
    if (resolved.length === 5) {
      check(
        catCounts.BASIC_COMBO === 1 &&
          catCounts.DEFENSE === 1 &&
          catCounts.OFFENSE === 2 &&
          catCounts.ULTIMATE === 1,
        'MECHA',
        key,
        'skillIds',
        `技能槽位分布必须严格为 1 BASIC_COMBO + 1 DEFENSE + 2 OFFENSE + 1 ULTIMATE（当前：${JSON.stringify(catCounts)}）`,
      );
      const off0 = skills[m.loadout.offense[0]];
      const off1 = skills[m.loadout.offense[1]];
      if (off0 && off1) {
        check(
          off0.category === 'OFFENSE' && off1.category === 'OFFENSE',
          'MECHA',
          key,
          'loadout.offense',
          'loadout.offense 必须全部指向 category="OFFENSE" 技能',
        );
        // aiWeight 单调性校验（主进攻技权重 >= 副重击技权重 > 0）
        check(
          off0.aiWeight > 0 && off1.aiWeight > 0 && off0.aiWeight >= off1.aiWeight,
          'MECHA',
          key,
          'loadout.offense.aiWeight',
          `双 OFFENSE 技能 aiWeight 须保持单调非增且 > 0 (${off0.id}:${off0.aiWeight} >= ${off1.id}:${off1.aiWeight})`,
        );
      }
      const ultSkill = skills[m.loadout.ultimate];
      if (ultSkill && ultSkill.ultimateSpec) {
        check(
          ultSkill.ultimateSpec.moveName === m.ultMoveName,
          'MECHA',
          key,
          'ultMoveName',
          `机甲 ultMoveName ("${m.ultMoveName}") 与大招技能 moveName ("${ultSkill.ultimateSpec.moveName}") 不一致`,
        );
      }
    }

    // 2. 基础生存、机动与零除防护
    const st = m.stats;
    check(
      isFiniteNum(st.maxHp) && st.maxHp >= 400 && st.maxHp <= 2500,
      'MECHA',
      key,
      'stats.maxHp',
      `maxHp (${st.maxHp}) 必须位于 [400, 2500]`,
    );
    check(
      isFiniteNum(st.maxShield) && st.maxShield >= 0 && st.maxShield <= 1000,
      'MECHA',
      key,
      'stats.maxShield',
      `maxShield (${st.maxShield}) 必须位于 [0, 1000]`,
    );
    check(
      isFiniteNum(st.shieldRegenRate) && st.shieldRegenRate >= 0,
      'MECHA',
      key,
      'stats.shieldRegenRate',
      'shieldRegenRate 不可为负',
    );
    check(
      isFiniteNum(st.moveSpeed) && st.moveSpeed >= 3 && st.moveSpeed <= 25,
      'MECHA',
      key,
      'stats.moveSpeed',
      `moveSpeed (${st.moveSpeed}) 必须位于 [3, 25]`,
    );
    check(
      isFiniteNum(st.height) && st.height >= 2.0 && st.height <= 8.0,
      'MECHA',
      key,
      'stats.height',
      `height (${st.height}) 必须位于 [2.0, 8.0]`,
    );
    check(
      isFiniteNum(st.dashDistance) && st.dashDistance > 0 &&
        isFiniteNum(st.dashDuration) && st.dashDuration >= 0.08 && st.dashDuration <= 1.0 &&
        isFiniteNum(st.dashCooldown) && st.dashCooldown >= 0,
      'MECHA',
      key,
      'stats.dash',
      '冲刺距离/时长/冷却非法（防除零）',
    );
    check(
      isFiniteNum(st.dashInvincibleSec) &&
        st.dashInvincibleSec >= 0 &&
        st.dashInvincibleSec <= st.dashDuration + 0.15,
      'MECHA',
      key,
      'stats.dashInvincibleSec',
      `冲刺无敌时长 (${st.dashInvincibleSec}) 越界`,
    );
    check(
      isFiniteNum(st.dashBoostCost) &&
        st.dashBoostCost >= 0 &&
        st.dashBoostCost <= COMBAT_RULES_CONFIG.boost.max,
      'MECHA',
      key,
      'stats.dashBoostCost',
      '冲刺 Boost 消耗越界',
    );
    check(
      isFiniteNum(st.energyPassiveRateNormal) && st.energyPassiveRateNormal > 0 &&
        isFiniteNum(st.energyPassiveRateOverdrive) && st.energyPassiveRateOverdrive >= st.energyPassiveRateNormal,
      'MECHA',
      key,
      'stats.energyPassiveRate',
      '能量随时间持续回复速率必须为正且 Overdrive >= 常规',
    );
    check(
      isFiniteNum(st.critChance) && st.critChance >= 0 && st.critChance <= 0.75 &&
        isFiniteNum(st.critMultiplier) && st.critMultiplier >= 1.0 && st.critMultiplier <= 2.0,
      'MECHA',
      key,
      'stats.crit',
      '暴击参数越界',
    );

    // 3. AI 权重单调性与 defenseWeights === 1.0
    const ai = m.aiProfile;
    const dw = ai.defenseWeights;
    const dwSum = dw.dodge + dw.parry + dw.guard;
    check(
      isFiniteNum(dw.dodge) && dw.dodge >= 0 &&
        isFiniteNum(dw.parry) && dw.parry >= 0 &&
        isFiniteNum(dw.guard) && dw.guard >= 0 &&
        Math.abs(dwSum - 1.0) <= 1e-4,
      'MECHA',
      key,
      'aiProfile.defenseWeights',
      `dodge + parry + guard 必须严格归一为 1.0（当前 ${dwSum.toFixed(4)}）`,
    );
    check(
      isFiniteNum(ai.preferredRangeMin) &&
        isFiniteNum(ai.preferredRangeMax) &&
        ai.preferredRangeMin >= 0.5 &&
        ai.preferredRangeMin < ai.preferredRangeMax &&
        ai.preferredRangeMax <= 14.0,
      'MECHA',
      key,
      'aiProfile.preferredRange',
      `偏好交战距离区间 [${ai.preferredRangeMin}, ${ai.preferredRangeMax}] 非法`,
    );
    check(
      isFiniteNum(ai.attackCadenceMinSec) &&
        isFiniteNum(ai.attackCadenceMaxSec) &&
        ai.attackCadenceMinSec >= 0.10 &&
        ai.attackCadenceMinSec <= ai.attackCadenceMaxSec &&
        ai.attackCadenceMaxSec <= 3.0,
      'MECHA',
      key,
      'aiProfile.attackCadence',
      `攻击节奏区间 [${ai.attackCadenceMinSec}, ${ai.attackCadenceMaxSec}] 非法`,
    );
    check(
      isFiniteNum(ai.offensePrimaryWeight) &&
        isFiniteNum(ai.offenseSecondaryWeight) &&
        ai.offensePrimaryWeight >= ai.offenseSecondaryWeight &&
        ai.offenseSecondaryWeight > 0,
      'MECHA',
      key,
      'aiProfile.offenseWeights',
      'AI 进攻技能权重必须满足 offensePrimaryWeight >= offenseSecondaryWeight > 0',
    );

    // 4. 5 部件插槽样式 + 体型缩放 + PBR 五大实体甲零自发光 + CSS 主题
    const asm = m.assembly;
    check(VALID_HEAD_STYLES.has(asm.headStyle), 'MECHA', key, 'assembly.headStyle', `非法 headStyle "${String(asm.headStyle)}"`);
    check(VALID_SHOULDER_STYLES.has(asm.shoulderStyle), 'MECHA', key, 'assembly.shoulderStyle', `非法 shoulderStyle "${String(asm.shoulderStyle)}"`);
    check(VALID_CHEST_STYLES.has(asm.chestStyle), 'MECHA', key, 'assembly.chestStyle', `非法 chestStyle "${String(asm.chestStyle)}"`);
    check(VALID_SPINE_STYLES.has(asm.spineStyle), 'MECHA', key, 'assembly.spineStyle', `非法 spineStyle "${String(asm.spineStyle)}"`);
    check(VALID_FOREARM_STYLES.has(asm.forearmStyle), 'MECHA', key, 'assembly.forearmStyle', `非法 forearmStyle "${String(asm.forearmStyle)}"`);
    check(
      isFiniteNum(asm.bodyScale.width) && asm.bodyScale.width >= 0.80 && asm.bodyScale.width <= 1.50 &&
        isFiniteNum(asm.bodyScale.height) && asm.bodyScale.height >= 0.80 && asm.bodyScale.height <= 1.50 &&
        isFiniteNum(asm.bodyScale.depth) && asm.bodyScale.depth >= 0.80 && asm.bodyScale.depth <= 1.50,
      'MECHA',
      key,
      'assembly.bodyScale',
      'bodyScale 三轴必须位于 [0.80, 1.50]',
    );
    check(
      isValidHexInt(asm.armorFinish.fistRestHex),
      'MECHA',
      key,
      'assembly.armorFinish.fistRestHex',
      'fistRestHex 必须为合法 24-bit HEX 整数',
    );

    checkSolidArmor(key, 'primary', m.palette.primary);
    checkSolidArmor(key, 'frame', m.palette.frame);
    checkSolidArmor(key, 'accent', m.palette.accent);
    checkSolidArmor(key, 'silver', m.palette.silver);
    checkSolidArmor(key, 'visor', m.palette.visor);

    check(isValidHexInt(m.palette.coreGlow.hex), 'MECHA', key, 'palette.coreGlow.hex', '颜色值非法');
    check(isValidHexInt(m.palette.secondaryGlow.hex), 'MECHA', key, 'palette.secondaryGlow.hex', '颜色值非法');
    check(isValidHexInt(m.palette.fistGlow.restHex), 'MECHA', key, 'palette.fistGlow.restHex', '颜色值非法');
    check(isValidHexInt(m.palette.fistGlow.activeHex), 'MECHA', key, 'palette.fistGlow.activeHex', '颜色值非法');
    check(isValidHexInt(m.palette.fistGlow.peakHex), 'MECHA', key, 'palette.fistGlow.peakHex', '颜色值非法');
    check(isValidHexInt(m.palette.shieldHex), 'MECHA', key, 'palette.shieldHex', '颜色值非法');
    check(isValidHexInt(m.palette.bladeGlowHex), 'MECHA', key, 'palette.bladeGlowHex', '颜色值非法');
    check(isValidHexInt(m.palette.flameCoreHex), 'MECHA', key, 'palette.flameCoreHex', '颜色值非法');
    check(isValidHexInt(m.palette.flameEdgeHex), 'MECHA', key, 'palette.flameEdgeHex', '颜色值非法');
    check(isValidHexInt(m.ultImpactAccent), 'MECHA', key, 'ultImpactAccent', 'ultImpactAccent 颜色值非法');
    check(isFiniteNum(m.ultImpactAngle), 'MECHA', key, 'ultImpactAngle', 'ultImpactAngle 必须为有限数');

    // CSS 主题格式校验
    const css = m.themeCss;
    check(CSS_HEX_PATTERN.test(css.primary), 'MECHA', key, 'themeCss.primary', `非法 CSS 颜色 "${css.primary}"`);
    check(CSS_HEX_PATTERN.test(css.accent), 'MECHA', key, 'themeCss.accent', `非法 CSS 颜色 "${css.accent}"`);
    check(CSS_HEX_PATTERN.test(css.accentSoft), 'MECHA', key, 'themeCss.accentSoft', `非法 CSS 颜色 "${css.accentSoft}"`);
    check(CSS_HEX_PATTERN.test(css.glow), 'MECHA', key, 'themeCss.glow', `非法 CSS 颜色 "${css.glow}"`);
    check(CSS_HEX_PATTERN.test(css.deep), 'MECHA', key, 'themeCss.deep', `非法 CSS 颜色 "${css.deep}"`);
    check(isValidCssRgb(css.accentRgb), 'MECHA', key, 'themeCss.accentRgb', `非法 CSS RGB 三元组 "${css.accentRgb}"`);

    // 5. 可选配置化表现字段校验（UI/语音/相机/大招舞台与蓄力动作）
    if (m.shortName !== undefined) {
      check(m.shortName.trim().length > 0, 'MECHA', key, 'shortName', 'shortName 不能为空字符串');
    }
    if (m.emblemStyle !== undefined) {
      check(
        VALID_EMBLEM_STYLES.has(m.emblemStyle),
        'MECHA',
        key,
        'emblemStyle',
        `非法 emblemStyle "${String(m.emblemStyle)}"`,
      );
    }
    if (m.ultChargePoseId !== undefined) {
      check(
        VALID_ULT_CHARGE_POSES.has(m.ultChargePoseId),
        'MECHA',
        key,
        'ultChargePoseId',
        `非法 ultChargePoseId "${String(m.ultChargePoseId)}"`,
      );
    }
    if (m.ultChargeBackdropStyle !== undefined) {
      check(
        VALID_ULT_BACKDROP_STYLES.has(m.ultChargeBackdropStyle),
        'MECHA',
        key,
        'ultChargeBackdropStyle',
        `非法 ultChargeBackdropStyle "${String(m.ultChargeBackdropStyle)}"`,
      );
    }
    if (m.voiceProfile) {
      const vp = m.voiceProfile;
      if (vp.color !== undefined) {
        check(CSS_HEX_PATTERN.test(vp.color), 'MECHA', key, 'voiceProfile.color', `非法 CSS 颜色 "${vp.color}"`);
      }
      if (vp.commsHz !== undefined) {
        check(
          isFiniteNum(vp.commsHz) && vp.commsHz >= 60 && vp.commsHz <= 1200,
          'MECHA',
          key,
          'voiceProfile.commsHz',
          'voiceProfile.commsHz 必须位于 [60, 1200]',
        );
      }
    }
    if (m.cameraProfile) {
      const cp = m.cameraProfile;
      if (cp.victoryTorsoRatio !== undefined) {
        check(
          isFiniteNum(cp.victoryTorsoRatio) && cp.victoryTorsoRatio >= 0.25 && cp.victoryTorsoRatio <= 0.85,
          'MECHA',
          key,
          'cameraProfile.victoryTorsoRatio',
          'victoryTorsoRatio 必须位于 [0.25, 0.85]',
        );
      }
      if (cp.autoPortrait) {
        const ap = cp.autoPortrait;
        check(
          isFiniteNum(ap.focusYOffset) && ap.focusYOffset >= 0.5 && ap.focusYOffset <= 5.0 &&
            isFiniteNum(ap.yawOffsetDeg) && ap.yawOffsetDeg >= -90 && ap.yawOffsetDeg <= 90 &&
            isFiniteNum(ap.distance) && ap.distance >= 4.0 && ap.distance <= 24.0,
          'MECHA',
          key,
          'cameraProfile.autoPortrait',
          'autoPortrait 参数越界',
        );
      }
      if (cp.ultDirectorPreset !== undefined) {
        check(
          VALID_ULT_DIRECTOR_PRESETS.has(cp.ultDirectorPreset),
          'MECHA',
          key,
          'cameraProfile.ultDirectorPreset',
          `非法 ultDirectorPreset "${String(cp.ultDirectorPreset)}"`,
        );
      }
    }

    // 平衡漂移预警（非阻断 WARN，对齐 v7.4 ×0.92 等效耐久区间）
    const ehp = st.maxHp + 1.75 * st.maxShield;
    check(
      ehp >= 1050 && ehp <= 1700,
      'MECHA',
      key,
      'stats.ehp',
      `等效耐久 (${ehp.toFixed(0)}) 偏离建议区间 [1050, 1700]`,
      'WARN',
    );
  }

  const report: RegistryValidationReport = {
    ok: errors.length === 0,
    mechaCount: Object.keys(mechas).length,
    skillCount: Object.keys(skills).length,
    errors,
    warnings,
  };

  if (throwOnError && !report.ok) {
    throw new RegistryValidationError(report);
  }

  return report;
}

/**
 * QA 基线锁死断言：校验 `valkyrie` 与 `ronin` 全部核心生存、招式伤害、能量与 AI 节拍参数
 * 与 `src/config/balance.ts` v7.4 60s 大招节奏基线 100% 一致（全机 HP/Shield 等比 ×0.92、Overdrive 提前至 48s、
 * 必杀能量上调确保 60s 内仍稳定 2.0–2.5+ 次/机、单次大招伤害下调约 25% 维持 ~50/50 胜率），防止后续迭代发生隐性数值漂移。
 */
export function assertBaselineLocked(
  mechas: Readonly<Record<string, MechaDef>> = MECHA_REGISTRY,
  skills: Readonly<Record<string, SkillDef>> = SKILL_REGISTRY,
): void {
  const failures: string[] = [];
  const eq = (label: string, actual: unknown, expected: unknown): void => {
    if (actual !== expected) {
      failures.push(`${label}: 实际=${String(actual)} !== 锁死基线=${String(expected)}`);
    }
  };

  // v7.4 全局 60s 节奏与大招启动能量基线校验
  eq('MATCH_CONFIG.overdrive.startTime', MATCH_CONFIG.overdrive.startTime, 48.0);
  eq('MATCH_CONFIG.arenaCollapse.startTime', MATCH_CONFIG.arenaCollapse.startTime, 56.0);
  eq('COMBAT_RULES_CONFIG.ultimate.startingEnergy', COMBAT_RULES_CONFIG.ultimate.startingEnergy, 26);
  eq('COMBAT_RULES_CONFIG.ultimate.passiveRateNormal', COMBAT_RULES_CONFIG.ultimate.passiveRateNormal, 1.70);
  eq('COMBAT_RULES_CONFIG.ultimate.passiveRateOverdrive', COMBAT_RULES_CONFIG.ultimate.passiveRateOverdrive, 2.70);
  eq('COMBAT_RULES_CONFIG.ultimate.gainPer100DamageDealt', COMBAT_RULES_CONFIG.ultimate.gainPer100DamageDealt, 7.8);
  eq('COMBAT_RULES_CONFIG.ultimate.gainPer100DamageTaken', COMBAT_RULES_CONFIG.ultimate.gainPer100DamageTaken, 8.8);
  eq('COMBAT_RULES_CONFIG.ultimate.freezePauseDuration', COMBAT_RULES_CONFIG.ultimate.freezePauseDuration, 1.65);
  eq('MATCH_CONFIG.coreShatter.ultimateGain', MATCH_CONFIG.coreShatter.ultimateGain, 18);

  const pairs: readonly (readonly ['valkyrie' | 'ronin', string, string, string, string, string])[] = [
    ['valkyrie', 'valk_combo', 'valk_defense', 'valk_offense_spin', 'valk_offense_slam', 'valk_ult'],
    ['ronin', 'ronin_combo', 'ronin_defense', 'ronin_offense_spin', 'ronin_offense_slam', 'ronin_ult'],
  ];

  for (const [id, comboId, defId, spinId, slamId, ultId] of pairs) {
    const m = mechas[id];
    const baseCfg = MECHA_CONFIGS[id];
    const baseDmg = KUNG_FU_DAMAGE_CONFIG[id];
    if (!m) {
      failures.push(`缺少基线机甲 "${id}"`);
      continue;
    }

    eq(`${id}.maxHp`, m.stats.maxHp, baseCfg.maxHp);
    eq(`${id}.maxShield`, m.stats.maxShield, baseCfg.maxShield);
    eq(`${id}.shieldRegenRate`, m.stats.shieldRegenRate, baseCfg.shieldRegenRate);
    eq(`${id}.moveSpeed`, m.stats.moveSpeed, baseCfg.moveSpeed);
    eq(`${id}.coreShatterInvincibleSec`, m.stats.coreShatterInvincibleSec, 0.8);
    eq(`${id}.coreShatterUltimateGain`, m.stats.coreShatterUltimateGain, MATCH_CONFIG.coreShatter.ultimateGain);
    eq(`${id}.energyPassiveRateNormal`, m.stats.energyPassiveRateNormal, COMBAT_RULES_CONFIG.ultimate.passiveRateNormal);
    eq(`${id}.energyPassiveRateOverdrive`, m.stats.energyPassiveRateOverdrive, COMBAT_RULES_CONFIG.ultimate.passiveRateOverdrive);
    eq(`${id}.aiProfile.preferredRangeMin`, m.aiProfile.preferredRangeMin, 2.15);
    eq(`${id}.aiProfile.attackCadenceMinSec`, m.aiProfile.attackCadenceMinSec, 0.48);
    eq(`${id}.aiProfile.attackCadenceMaxSec`, m.aiProfile.attackCadenceMaxSec, 0.82);

    const combo = skills[comboId];
    const defense = skills[defId];
    const spin = skills[spinId];
    const slam = skills[slamId];
    const ult = skills[ultId];

    eq(`${id}.melee1`, combo?.comboSteps?.[0]?.damage, baseDmg.melee1);
    eq(`${id}.melee2`, combo?.comboSteps?.[1]?.damage, baseDmg.melee2);
    eq(`${id}.melee3`, combo?.comboSteps?.[2]?.damage, baseDmg.melee3);
    eq(`${id}.dashAttack`, combo?.dashAttack?.damage, baseDmg.dashAttack);
    eq(`${id}.parryCounter`, defense?.defenseSpec?.counterDamage, baseDmg.parryCounter);
    eq(`${id}.guardEnergyGain`, defense?.defenseSpec?.guardEnergyGain, 8);
    eq(`${id}.perfectDefenseEnergyMultiplier`, defense?.defenseSpec?.perfectDefenseEnergyMultiplier, 2);
    eq(`${id}.spinKick`, spin?.damage, baseDmg.spinKick);
    eq(`${id}.aerialSlam`, slam?.damage, baseDmg.aerialSlam);
    eq(`${id}.ultimate`, ult?.damage, baseDmg.ultimate);
    eq(`${id}.ultimate.shieldMultiplier`, ult?.shieldMultiplier, KUNG_FU_DAMAGE_CONFIG.ultimateShieldMultiplier);
    eq(`${id}.ultimate.shieldPierceRatio`, ult?.shieldPierceRatio, KUNG_FU_DAMAGE_CONFIG.ultimateShieldPierceRatio);
    eq(`${id}.ultimate.freezeSec`, ult?.ultimateSpec?.freezeSec, COMBAT_RULES_CONFIG.ultimate.freezePauseDuration);
  }

  if (failures.length > 0) {
    throw new Error(`[assertBaselineLocked] valkyrie/ronin 基线发生漂移：\n  - ${failures.join('\n  - ')}`);
  }
}
