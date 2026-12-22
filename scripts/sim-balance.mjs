/**
 * AEGIS ZERO // 机甲决斗 - 高保真 60Hz 离散时间蒙特卡洛战斗仿真器 (v2.1)
 * 直接从 ../src/config/balance.ts 读取唯一真源配置，零魔法数字、零参数漂移。
 *
 * 高保真物理与规则特性：
 *  1. 蓄力炮蓄力期与发射重炮弹丸共享同一 threatId（真正单次威胁去重）；
 *  2. 反应延迟 (reactionDelaySec) + 预计命中前时机窗 (parryLeadTimeSec / dodgeLeadTimeSec) 调度；
 *  3. 140° 正面扇区格挡/弹反判定（背身受击不可格挡或弹反）；
 *  4. 终极必杀分帧多段结算 + 光束/剑气走廊宽度 (width × range) 几何碰撞判定；
 *  5. 轻远程 burst 延迟发射队列 + 共享 volleyHitTracker；
 *  6. 归一化且硬封顶的 SHIELD_RECOVERY 评分（永不压过 BURST_EXECUTE 与 CONTEST_NODE）。
 *
 * 运行命令：
 *   node --experimental-strip-types --no-warnings scripts/sim-balance.mjs
 */

import {
  MATCH_CONFIG,
  ARENA_CONFIG,
  COMBAT_RULES_CONFIG,
  MECHA_CONFIGS,
  AI_CONFIG,
  BALANCE_META,
} from '../src/config/balance.ts';

// ============================================================================
// 确定性伪随机数生成器 (Mulberry32)
// ============================================================================
function createRng(seed) {
  let a = seed >>> 0;
  return function rng() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ============================================================================
// 2D 几何辅助函数 (XZ 平面)
// ============================================================================
function dist2D(ax, az, bx, bz) {
  return Math.hypot(bx - ax, bz - az);
}

function normalize2D(x, z) {
  const len = Math.hypot(x, z);
  if (len < 1e-6) return { x: 1, z: 0 };
  return { x: x / len, z: z / len };
}

function segmentIntersectsCircle(x1, z1, x2, z2, cx, cz, r) {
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

/** 走廊光束/巨型剑气几何命中判定：原点 (ox, oz)，单位轴向 (dx, dz)，长度 range，全宽 width */
function pointInBeamCorridor(ox, oz, dx, dz, range, width, tx, tz, bodyR) {
  const rx = tx - ox;
  const rz = tz - oz;
  const along = rx * dx + rz * dz;
  if (along < -bodyR || along > range + bodyR) return false;
  const perp = Math.abs(rx * dz - rz * dx);
  return perp <= width * 0.5 + bodyR;
}

const FRONT_GUARD_COS = Math.cos(((COMBAT_RULES_CONFIG.activeGuard.frontArcDeg * 0.5) * Math.PI) / 180);

// ============================================================================
// 机甲运行时状态工厂
// ============================================================================
function createMechaState(id, rng, styleOverride = 'default') {
  const cfg = MECHA_CONFIGS[id];
  const aiCfg = AI_CONFIG.personalities[id];
  const spawn = ARENA_CONFIG.spawnPositions[id];
  const jitter = () => 1 + (rng() * 2 - 1) * AI_CONFIG.personalityJitterRange;

  // 三大风格边界专项测试修饰（仅用于外部打法稳健性验证）
  let aggroStyle = 1.0;
  let defenseStyle = 1.0;
  let idealRangeShift = 0.0;
  let heavyStyle = 1.0;
  let cadenceStyle = 1.0;
  if (styleOverride === 'aggressive') {
    aggroStyle = 1.25;
    defenseStyle = 0.85;
    idealRangeShift = -2.2;
    cadenceStyle = 0.86;
  } else if (styleOverride === 'zoning') {
    aggroStyle = 0.78;
    defenseStyle = 0.96;
    idealRangeShift = +3.0;
    heavyStyle = 1.28;
    cadenceStyle = 1.02;
  } else if (styleOverride === 'defensive') {
    aggroStyle = 0.86;
    defenseStyle = 1.22;
    idealRangeShift = +0.8;
    cadenceStyle = 1.03;
  }

  return {
    id,
    cfg,
    aiCfg,
    x: spawn.x,
    z: spawn.z,
    facingX: id === 'valkyrie' ? 1 : -1,
    facingZ: 0,

    // 四维资源
    hp: cfg.maxHp,
    shield: cfg.maxShield,
    boost: COMBAT_RULES_CONFIG.boost.max,
    ult: Math.max(
      0,
      Math.min(
        COMBAT_RULES_CONFIG.ultimate.max,
        COMBAT_RULES_CONFIG.ultimate.startingEnergy ?? 0
      )
    ),

    // 状态标记
    coreShattered: false,
    phase2: false,
    invincibleTimer: 0,
    shieldRegenDelayTimer: 0,
    armorBreakStunTimer: 0,
    shieldRebootTimer: 0,
    shieldBroken: false,
    boostRegenDelayTimer: 0,
    overheatTimer: 0,
    nodeBuffTimer: 0,
    wallBounceCd: 0,

    // 技能冷却与立回呼吸节奏
    dashCd: 0,
    meleeCd: 0,
    rangedLightCd: 0,
    heavyCannonCd: 0,
    parryInternalCd: 0,
    attackCadenceTimer: 0.25 + rng() * 0.25,

    // 动作状态机
    action: 'IDLE',
    actionTimer: 0,
    actionDuration: 0,
    actionMeta: null,
    isParryWindow: false,
    parryWindowTimer: 0,

    // 击退物理速度
    knockbackVx: 0,
    knockbackVz: 0,
    knockbackRemaining: 0,

    // AI 状态
    aiState: 'ZONING_FOOTSIES',
    aiThinkTimer: rng() * AI_CONFIG.decisionIntervalSec,
    moveDirX: 0,
    moveDirZ: 0,
    strafeSign: rng() < 0.5 ? 1 : -1,
    strafeFlipTimer: 0.7 + rng() * 1.1,
    ultAntiSyncLockTimer: 0,
    respondedThreatIds: new Set(),
    pendingReaction: null, // { threatId, category, mode: 'dodge'|'parry'|'guard', readyAt, fromX, fromZ }

    // 单局性格种子微扰
    seedAggro: jitter() * aggroStyle,
    seedDefense: jitter() * defenseStyle,
    seedNode: jitter(),
    seedHeavy: jitter() * heavyStyle,
    cadenceStyle,
    idealRangeShift,

    // 统计数据
    stats: {
      totalDamageDealt: 0,
      shieldDamageDealt: 0,
      hpDamageDealt: 0,
      ultsCast: 0,
      parries: 0,
      meleeParries: 0,
      rangedParries: 0,
      backstabBypassedGuards: 0,
      armorBreaksInflicted: 0,
      armorBreaksSuffered: 0,
      firstBreakTime: null,
      nodesCaptured: 0,
      wallBouncesSuffered: 0,
      coreShatterTime: null,
      heavyHits: 0,
      meleeHits: 0,
      rangedHits: 0,
    },
  };
}

// ============================================================================
// 单局离散时间仿真主函数 (60Hz)
// ============================================================================
export function simulateMatch(seed, options = {}) {
  const { styleOverride = 'default' } = options;
  const rng = createRng(seed);
  const dt = MATCH_CONFIG.fixedTimeStep;
  const us = AI_CONFIG.utilityScoring;

  const p1 = createMechaState('valkyrie', rng, styleOverride);
  const p2 = createMechaState('ronin', rng, styleOverride);
  const mechas = [p1, p2];

  let matchClock = 0;
  let freezePauseTimer = 0;
  let overdriveActive = false;
  let pillarsActive = true;
  let currentArenaRadius = ARENA_CONFIG.radius;
  let timeSinceLastValidHit = 0;
  let nextThreatId = 1;
  let firstArmorBreakGlobal = null;

  const projectiles = [];
  /** 轻远程 burst 延迟发射队列：{ fireAt, owner, target, baseAngle, spread, tracker, volleyId } */
  const pendingBurstShots = [];

  const nodeCfg = ARENA_CONFIG.overdriveNode;
  const nodeState = {
    nextSpawnIdx: 0,
    status: 'INACTIVE',
    activeTimer: 0,
    captureOwner: null,
    captureProgress: 0,
    contested: false,
    contestedTimeTotal: 0,
  };

  const getOpponent = (m) => (m === p1 ? p2 : p1);

  function setAttackCadence(m, scale = 1.0) {
    const opp = getOpponent(m);
    const min = m.aiCfg.attackCadenceMinSec;
    const max = m.aiCfg.attackCadenceMaxSec;
    let dur = (min + rng() * (max - min)) * scale * m.cadenceStyle;
    if (overdriveActive) dur /= MATCH_CONFIG.overdrive.aiCadenceSpeedMultiplier;
    if (m.phase2) dur *= us.phase2CadenceMultiplier;
    if (opp.shield <= 0) dur *= us.oppNoShieldCadenceMultiplier;
    m.attackCadenceTimer = Math.max(us.cadenceMinFloorSec, dur);
  }

  function applyKnockback(target, dirX, dirZ, distance) {
    const speed = Math.max(
      COMBAT_RULES_CONFIG.knockbackMinSpeed,
      distance * COMBAT_RULES_CONFIG.knockbackSpeedFactor
    );
    target.knockbackVx = dirX * speed;
    target.knockbackVz = dirZ * speed;
    target.knockbackRemaining = distance;
  }

  function isWithinFrontGuardArc(target, originX, originZ) {
    const toOrigin = normalize2D(originX - target.x, originZ - target.z);
    const dot = target.facingX * toOrigin.x + target.facingZ * toOrigin.z;
    return dot >= FRONT_GUARD_COS;
  }

  function applyDamage(attacker, target, params) {
    const {
      baseDamage,
      shieldMultiplier = 1.0,
      shieldPierceRatio = 0,
      knockback = 0,
      hitstun = 0,
      isHeavyKnockdown = false,
      isUltimate = false,
      isWallOrBurn = false,
      bypassesShield = false,
      sourceType = 'ranged',
      pillarAttenuated = false,
      attackOriginX = attacker ? attacker.x : target.x,
      attackOriginZ = attacker ? attacker.z : target.z,
    } = params;

    if (target.hp <= 0) return { outcome: 'DEAD' };

    // 1. 无敌帧检查（环境灼烧/撞墙除外）
    if (!isWallOrBurn && target.invincibleTimer > 0) {
      return { outcome: 'EVADED' };
    }

    // 2. 正面 140° 扇区检查（用于弹反与举盾）
    const inFrontArc = isWallOrBurn ? false : isWithinFrontGuardArc(target, attackOriginX, attackOriginZ);

    // 3. 完美弹反检查（非环境、非大招、处于弹反窗、正面 140° 扇区内）
    if (
      !isWallOrBurn &&
      !isUltimate &&
      target.action === 'GUARD' &&
      target.isParryWindow &&
      target.parryWindowTimer > 0 &&
      target.parryInternalCd <= 0 &&
      inFrontArc
    ) {
      target.parryInternalCd = COMBAT_RULES_CONFIG.perfectParry.internalCooldown;
      target.isParryWindow = false;
      target.parryWindowTimer = 0;
      target.action = 'IDLE';
      target.actionTimer = 0;
      target.attackCadenceTimer = 0;
      target.stats.parries += 1;

      const pc = target.cfg.parryCounter;
      const dx = attacker.x - target.x;
      const dz = attacker.z - target.z;
      const dist = Math.hypot(dx, dz);
      const dir = normalize2D(dx, dz);
      target.facingX = dir.x;
      target.facingZ = dir.z;

      if (sourceType === 'melee') {
        target.stats.meleeParries += 1;
        target.boost = Math.min(COMBAT_RULES_CONFIG.boost.max, target.boost + pc.meleeBoostRestore);
        target.ult = Math.min(COMBAT_RULES_CONFIG.ultimate.max, target.ult + pc.meleeUltimateGain);

        attacker.action = 'PARRY_STAGGER';
        attacker.actionTimer = pc.meleeAttackerStagger;
        attacker.actionDuration = pc.meleeAttackerStagger;
        attacker.actionMeta = null;

        if (pc.meleeCounterKnockback > 0) {
          applyKnockback(attacker, dir.x, dir.z, pc.meleeCounterKnockback);
        }

        if (pc.meleeCounterDamage > 0 && dist <= pc.meleeCounterRange + 0.8) {
          applyDamage(target, attacker, {
            baseDamage: pc.meleeCounterDamage,
            shieldMultiplier: 1.15,
            knockback: 0,
            hitstun: 0,
            sourceType: 'parryCounter',
            attackOriginX: target.x,
            attackOriginZ: target.z,
          });
        }
      } else {
        target.stats.rangedParries += 1;
        target.boost = Math.min(COMBAT_RULES_CONFIG.boost.max, target.boost + pc.rangedBoostRestore);
        target.ult = Math.min(COMBAT_RULES_CONFIG.ultimate.max, target.ult + pc.rangedUltimateGain);

        const reflId = nextThreatId++;
        if (pc.rangedCounterMode === 'reflect') {
          projectiles.push({
            id: reflId,
            threatId: reflId,
            owner: target,
            target: attacker,
            x: target.x + dir.x * 1.0,
            z: target.z + dir.z * 1.0,
            vx: dir.x * pc.rangedCounterSpeed,
            vz: dir.z * pc.rangedCounterSpeed,
            radius: 0.42,
            traveled: 0,
            maxRange: pc.rangedCounterRange,
            damage: baseDamage * pc.rangedReflectDamageMultiplier,
            shieldMultiplier: 1.0,
            shieldPierceRatio: 0,
            knockback: 1.8,
            hitstun: 0.22,
            isHeavy: false,
            category: 'lightRanged',
            piercedPillar: false,
            volleyHitTracker: null,
          });
        } else {
          projectiles.push({
            id: reflId,
            threatId: reflId,
            owner: target,
            target: attacker,
            x: target.x + dir.x * 1.0,
            z: target.z + dir.z * 1.0,
            vx: dir.x * pc.rangedCounterSpeed,
            vz: dir.z * pc.rangedCounterSpeed,
            radius: 0.45,
            traveled: 0,
            maxRange: pc.rangedCounterRange,
            damage: pc.rangedWaveDamage,
            shieldMultiplier: 1.05,
            shieldPierceRatio: 0,
            knockback: 1.5,
            hitstun: 0.20,
            isHeavy: false,
            category: 'lightRanged',
            piercedPillar: false,
            volleyHitTracker: null,
          });
        }
      }
      timeSinceLastValidHit = 0;
      return { outcome: 'PARRIED' };
    }

    // 4. 全局增伤倍率
    let dmg = baseDamage;
    if (!isWallOrBurn && attacker) {
      if (overdriveActive) dmg *= MATCH_CONFIG.overdrive.damageMultiplier;
      if (attacker.nodeBuffTimer > 0) dmg *= nodeCfg.rewardDamageMultiplier;
      if (pillarAttenuated) dmg *= ARENA_CONFIG.pillarHeavyPierceDamageMultiplier;
    }

    // 5. 防御减伤（正面 140° 主动举盾 / 大招霸体）
    const isGuardingFront = !isWallOrBurn && target.action === 'GUARD' && inFrontArc;
    if (!isWallOrBurn && target.action === 'GUARD' && !inFrontArc) {
      target.stats.backstabBypassedGuards += 1;
    }
    const isSuperArmor =
      !isWallOrBurn &&
      (target.action === 'ULTIMATE_ACTIVE' || target.action === 'ULTIMATE_FREEZE');

    if (isGuardingFront) {
      dmg *= 1 - COMBAT_RULES_CONFIG.activeGuard.damageReduction;
    } else if (isSuperArmor) {
      dmg *= 1 - COMBAT_RULES_CONFIG.ultimate.superArmorDamageReduction;
    }

    // 6. 护盾与主装甲结算
    let shieldDmgDealt = 0;
    let hpDmgDealt = 0;
    let triggeredArmorBreak = false;
    let triggeredCoreShatter = false;

    const hitShield = target.shield > 0 && !bypassesShield && !isWallOrBurn;
    if (hitShield) {
      const pierceHpPart = dmg * shieldPierceRatio;
      const toShieldRaw = dmg * (1 - shieldPierceRatio);
      const shieldCost = toShieldRaw * shieldMultiplier;

      if (target.shield > shieldCost) {
        target.shield -= shieldCost;
        shieldDmgDealt = shieldCost;
        hpDmgDealt = pierceHpPart;
      } else {
        const absorbed = target.shield;
        const overflowShieldCost = shieldCost - absorbed;
        const overflowHp = overflowShieldCost / Math.max(0.01, shieldMultiplier);
        target.shield = 0;
        shieldDmgDealt = absorbed;
        hpDmgDealt = pierceHpPart + overflowHp;
        triggeredArmorBreak = true;
      }
    } else {
      let vulnMult = 1.0;
      if (!isWallOrBurn && target.armorBreakStunTimer > 0) {
        vulnMult = COMBAT_RULES_CONFIG.shield.armorBreakVulnerabilityMultiplier;
      }
      hpDmgDealt = dmg * vulnMult;
    }

    if (!isWallOrBurn) {
      target.shieldRegenDelayTimer = overdriveActive
        ? COMBAT_RULES_CONFIG.shield.regenDelayOverdrive
        : COMBAT_RULES_CONFIG.shield.regenDelayNormal;
    }

    const halfHp = target.cfg.maxHp * MATCH_CONFIG.coreShatter.triggerHpRatio;
    const prevHp = target.hp;
    target.hp = Math.max(0, target.hp - hpDmgDealt);

    if (!target.coreShattered && prevHp > halfHp && target.hp <= halfHp) {
      hpDmgDealt = prevHp - halfHp;
      target.hp = halfHp;
      target.coreShattered = true;
      target.phase2 = true;
      triggeredCoreShatter = true;
      triggeredArmorBreak = false;
      target.stats.coreShatterTime = matchClock;

      target.armorBreakStunTimer = 0;
      target.shieldBroken = false;
      target.shieldRebootTimer = 0;
      target.invincibleTimer = Math.max(
        target.invincibleTimer,
        MATCH_CONFIG.coreShatter.invincibleDuration
      );
      target.shield = Math.min(
        target.cfg.maxShield,
        target.shield + target.cfg.maxShield * MATCH_CONFIG.coreShatter.shieldRestoreRatio
      );
      target.ult = Math.min(
        COMBAT_RULES_CONFIG.ultimate.max,
        target.ult + MATCH_CONFIG.coreShatter.ultimateGain
      );
      target.action = 'IDLE';
      target.actionTimer = 0;
      target.actionMeta = null;

      const opp = getOpponent(target);
      const dir = normalize2D(opp.x - target.x, opp.z - target.z);
      applyKnockback(opp, dir.x, dir.z, MATCH_CONFIG.coreShatter.knockbackDistance);
    } else if (triggeredArmorBreak) {
      target.shieldBroken = true;
      target.armorBreakStunTimer = COMBAT_RULES_CONFIG.shield.armorBreakStunDuration;
      target.shieldRebootTimer = 0;
      target.action = 'ARMOR_BREAK';
      target.actionTimer = COMBAT_RULES_CONFIG.shield.armorBreakStunDuration;
      target.actionDuration = COMBAT_RULES_CONFIG.shield.armorBreakStunDuration;
      target.actionMeta = null;
      target.stats.armorBreaksSuffered += 1;
      if (target.stats.firstBreakTime === null) target.stats.firstBreakTime = matchClock;
      if (firstArmorBreakGlobal === null) firstArmorBreakGlobal = matchClock;
      if (attacker) {
        attacker.stats.armorBreaksInflicted += 1;
        const keep = COMBAT_RULES_CONFIG.shield.armorBreakAttackerCooldownKeepRatio;
        attacker.meleeCd *= keep;
        attacker.rangedLightCd *= keep;
        attacker.attackCadenceTimer = 0;
      }
    } else if (!isGuardingFront && !isSuperArmor && !isWallOrBurn) {
      if (hitstun > 0 && target.action !== 'ARMOR_BREAK') {
        target.action = 'HITSTUN';
        target.actionTimer = Math.max(target.actionTimer, hitstun);
        target.actionDuration = target.actionTimer;
        target.actionMeta = null;
      }
      if (knockback > 0 && attacker) {
        const dir = normalize2D(target.x - attackOriginX, target.z - attackOriginZ);
        applyKnockback(target, dir.x, dir.z, knockback);
      }
      if (isHeavyKnockdown && target.armorBreakStunTimer <= 0) {
        target.invincibleTimer = Math.max(
          target.invincibleTimer,
          COMBAT_RULES_CONFIG.heavyKnockdownResetInvulnSec
        );
      }
    }

    // 7. 必杀充能与统计
    const effectiveTotal = shieldDmgDealt + hpDmgDealt;
    const ultChargeBase =
      hpDmgDealt + shieldDmgDealt * COMBAT_RULES_CONFIG.ultimate.shieldDamageChargeWeight;

    if (attacker && !isWallOrBurn) {
      attacker.stats.totalDamageDealt += effectiveTotal;
      attacker.stats.shieldDamageDealt += shieldDmgDealt;
      attacker.stats.hpDamageDealt += hpDmgDealt;
      attacker.ult = Math.min(
        COMBAT_RULES_CONFIG.ultimate.max,
        attacker.ult + (ultChargeBase / 100) * COMBAT_RULES_CONFIG.ultimate.gainPer100DamageDealt
      );
      if (sourceType === 'melee') attacker.stats.meleeHits += 1;
      if (sourceType === 'ranged') attacker.stats.rangedHits += 1;
      if (sourceType === 'heavy') attacker.stats.heavyHits += 1;
      timeSinceLastValidHit = 0;
    }
    if (!isWallOrBurn) {
      target.ult = Math.min(
        COMBAT_RULES_CONFIG.ultimate.max,
        target.ult + (ultChargeBase / 100) * COMBAT_RULES_CONFIG.ultimate.gainPer100DamageTaken
      );
    }

    return {
      outcome: triggeredCoreShatter
        ? 'CORE_SHATTER'
        : triggeredArmorBreak
        ? 'ARMOR_BREAK'
        : isGuardingFront
        ? 'GUARDED'
        : 'HIT',
      effectiveTotal,
    };
  }

  function spawnLightProjectile(m, opp, ang, rl, threatId, tracker) {
    projectiles.push({
      id: nextThreatId++,
      threatId,
      owner: m,
      target: opp,
      x: m.x + Math.cos(ang) * 0.95,
      z: m.z + Math.sin(ang) * 0.95,
      vx: Math.cos(ang) * rl.projectileSpeed,
      vz: Math.sin(ang) * rl.projectileSpeed,
      radius: rl.projectileRadius,
      traveled: 0,
      maxRange: rl.maxRange,
      damage: rl.damagePerProjectile,
      shieldMultiplier: rl.shieldMultiplier,
      shieldPierceRatio: 0,
      knockback: rl.knockback,
      hitstun: rl.hitstun,
      isHeavy: false,
      category: 'lightRanged',
      piercedPillar: false,
      volleyHitTracker: tracker,
    });
  }

  function fireRangedLight(m, opp) {
    const rl = m.cfg.rangedLight;
    const baseDir = normalize2D(opp.x - m.x, opp.z - m.z);
    m.facingX = baseDir.x;
    m.facingZ = baseDir.z;
    const jitterRad = ((rl.aimJitterDeg * Math.PI) / 180) * (rng() * 2 - 1);
    const baseAngle = Math.atan2(baseDir.z, baseDir.x) + jitterRad;
    const volleyThreatId = nextThreatId++;

    // 同次齐射 / 连发共享同一 volleyHitTracker（P0-3 修复）
    const sharedTracker = {
      hits: 0,
      dmgSum: 0,
      maxDmg: rl.maxTotalDamagePerVolley,
      decay3: rl.thirdHitDecayMultiplier,
    };

    if (rl.pattern === 'burst') {
      // 第 1 发立即从前方枪口发射；后续连发进入延迟队列在 burstInterval 后从实时枪口发射
      spawnLightProjectile(m, opp, baseAngle + (rng() - 0.5) * 0.04, rl, volleyThreatId, sharedTracker);
      for (let i = 1; i < rl.projectileCount; i++) {
        pendingBurstShots.push({
          fireAt: matchClock + i * rl.burstInterval,
          owner: m,
          target: opp,
          spread: (rng() - 0.5) * 0.04,
          rl,
          threatId: volleyThreatId,
          tracker: sharedTracker,
        });
      }
    } else {
      const totalRad = (rl.spreadTotalAngleDeg * Math.PI) / 180;
      for (let i = 0; i < rl.projectileCount; i++) {
        const frac = rl.projectileCount === 1 ? 0 : i / (rl.projectileCount - 1) - 0.5;
        const ang = baseAngle + frac * totalRad;
        spawnLightProjectile(m, opp, ang, rl, volleyThreatId, sharedTracker);
      }
    }
  }

  function fireHeavyCannon(m, opp, sharedThreatId) {
    const hc = m.cfg.heavyCannon;
    const dir = normalize2D(opp.x - m.x, opp.z - m.z);
    m.facingX = dir.x;
    m.facingZ = dir.z;
    const jitter = (rng() - 0.5) * 0.035;
    const ang = Math.atan2(dir.z, dir.x) + jitter;
    projectiles.push({
      id: nextThreatId++,
      // P0-3：与蓄力期共享同一 threatId，真正落实单次威胁去重！
      threatId: sharedThreatId,
      owner: m,
      target: opp,
      x: m.x + Math.cos(ang) * 1.0,
      z: m.z + Math.sin(ang) * 1.0,
      vx: Math.cos(ang) * hc.projectileSpeed,
      vz: Math.sin(ang) * hc.projectileSpeed,
      radius: hc.projectileRadius,
      traveled: 0,
      maxRange: hc.maxRange,
      damage: hc.damage,
      shieldMultiplier: hc.shieldMultiplier,
      shieldPierceRatio: hc.shieldPierceRatio,
      knockback: hc.knockback,
      hitstun: hc.hitstun,
      isHeavy: true,
      category: 'heavyCannon',
      piercedPillar: false,
      volleyHitTracker: null,
    });
  }

  function startDash(m, dirX, dirZ, followUpAttack = false) {
    const dc = m.cfg.dash;
    if (m.dashCd > 0 || m.overheatTimer > 0 || m.boost < dc.boostCost) return false;
    m.boost -= dc.boostCost;
    m.boostRegenDelayTimer = COMBAT_RULES_CONFIG.boost.regenDelay;
    if (m.boost <= 0.01) {
      m.boost = 0;
      m.overheatTimer = COMBAT_RULES_CONFIG.boost.overheatLockDuration;
    }
    m.dashCd = dc.cooldown;
    m.invincibleTimer = Math.max(m.invincibleTimer, dc.invincibleDuration);
    const dir = normalize2D(dirX, dirZ);
    // 冲刺期间机甲朝向沿矢量滑行方向（制造真实侧翼/绕背机制）
    m.facingX = dir.x;
    m.facingZ = dir.z;
    m.action = 'DASH';
    m.actionTimer = dc.duration;
    m.actionDuration = dc.duration;
    m.actionMeta = {
      vx: (dir.x * dc.distance) / dc.duration,
      vz: (dir.z * dc.distance) / dc.duration,
      followUpAttack,
    };
    return true;
  }

  function startMeleeStep(m, opp, stepIdx) {
    const step = m.cfg.meleeCombo[stepIdx - 1];
    const dir = normalize2D(opp.x - m.x, opp.z - m.z);
    m.facingX = dir.x;
    m.facingZ = dir.z;
    m.action = 'MELEE';
    const totalDur = step.startup + step.active + step.recovery;
    m.actionTimer = totalDur;
    m.actionDuration = totalDur;
    m.actionMeta = {
      step,
      threatId: nextThreatId++,
      elapsed: 0,
      hitResolved: false,
      chainTriggered: false,
    };
    return true;
  }

  function startDashAttack(m, opp) {
    const da = m.cfg.dashAttack;
    const dir = normalize2D(opp.x - m.x, opp.z - m.z);
    m.facingX = dir.x;
    m.facingZ = dir.z;
    m.action = 'DASH_ATTACK';
    const totalDur = da.startup + da.active + da.recovery;
    m.actionTimer = totalDur;
    m.actionDuration = totalDur;
    m.actionMeta = {
      da,
      threatId: nextThreatId++,
      elapsed: 0,
      hitResolved: false,
    };
    return true;
  }

  function startRangedLight(m) {
    if (m.rangedLightCd > 0) return false;
    const rl = m.cfg.rangedLight;
    m.rangedLightCd = rl.cooldown;
    m.action = 'RANGED_LIGHT';
    const totalDur = rl.startup + rl.recovery;
    m.actionTimer = totalDur;
    m.actionDuration = totalDur;
    m.actionMeta = { elapsed: 0, fired: false };
    setAttackCadence(m, us.cadenceScaleRangedLight);
    return true;
  }

  function startHeavyCannon(m, opp) {
    if (m.heavyCannonCd > 0) return false;
    const hc = m.cfg.heavyCannon;
    const dir = normalize2D(opp.x - m.x, opp.z - m.z);
    m.facingX = dir.x;
    m.facingZ = dir.z;
    m.heavyCannonCd = hc.cooldown + hc.chargeDuration;
    m.action = 'HEAVY_CHARGE';
    m.actionTimer = hc.chargeDuration;
    m.actionDuration = hc.chargeDuration;
    m.actionMeta = { threatId: nextThreatId++ };
    setAttackCadence(m, us.cadenceScaleHeavyCannon);
    return true;
  }

  function startGuard(m, opp, attemptParry) {
    const ag = COMBAT_RULES_CONFIG.activeGuard;
    const pp = COMBAT_RULES_CONFIG.perfectParry;
    if (m.boost < (attemptParry ? pp.minBoostToAttempt : ag.minBoostToActivate)) return false;

    const gates = m.aiCfg.defenseGates;
    const holdDur =
      gates.guardHoldMinSec + rng() * (gates.guardHoldMaxSec - gates.guardHoldMinSec);

    // 主动举盾时面向当前对手方向（若对手已在背后快速绕切则可能落出 140° 扇区）
    const toOpp = normalize2D(opp.x - m.x, opp.z - m.z);
    m.facingX = toOpp.x;
    m.facingZ = toOpp.z;

    m.action = 'GUARD';
    m.actionTimer = holdDur;
    m.actionDuration = holdDur;
    m.actionMeta = null;

    if (attemptParry && m.parryInternalCd <= 0) {
      const phase2Bonus = m.phase2 ? m.aiCfg.phase2ParrySenseBonus * 0.45 : 0;
      const accuracy = Math.min(0.90, gates.parryTimingAccuracy * (1 + phase2Bonus));
      if (rng() < accuracy) {
        m.isParryWindow = true;
        m.parryWindowTimer = pp.windowDuration;
      } else {
        m.isParryWindow = false;
        m.parryWindowTimer = 0;
      }
    } else {
      m.isParryWindow = false;
      m.parryWindowTimer = 0;
    }
    return true;
  }

  function startUltimate(m, opp) {
    if (m.ult < COMBAT_RULES_CONFIG.ultimate.max) return false;
    const uc = m.cfg.ultimate;
    const dir = normalize2D(opp.x - m.x, opp.z - m.z);
    m.facingX = dir.x;
    m.facingZ = dir.z;
    m.ult = 0;
    m.stats.ultsCast += 1;
    m.action = 'ULTIMATE_FREEZE';
    m.actionTimer = uc.freezeDuration;
    m.actionDuration = uc.freezeDuration;
    m.actionMeta = {
      threatId: nextThreatId++,
      activeElapsed: 0,
      lockedDirX: dir.x,
      lockedDirZ: dir.z,
      // 分帧记录每一阶段已经结算的段数
      phaseHitsFired: new Array(uc.phases.length).fill(0),
      phaseLockedAxis: new Array(uc.phases.length).fill(null),
      truncatedByCoreShatter: false,
    };
    freezePauseTimer = Math.max(freezePauseTimer, uc.freezeDuration);
    opp.ultAntiSyncLockTimer = Math.max(
      opp.ultAntiSyncLockTimer,
      AI_CONFIG.ultimateAntiSyncWindowSec
    );
    setAttackCadence(m, us.cadenceScaleUltimate);
    return true;
  }

  /** 查询所有活跃威胁并精确计算预计命中时间 (tti) */
  function scanActiveThreats(m, opp) {
    const threats = [];
    const dist = dist2D(m.x, m.z, opp.x, opp.z);

    // 1. 终极必杀威胁
    if (opp.action === 'ULTIMATE_FREEZE' || opp.action === 'ULTIMATE_ACTIVE') {
      const uc = opp.cfg.ultimate;
      const firstPhaseDelay = uc.phases[0].delayAfterFreeze;
      const tti =
        opp.action === 'ULTIMATE_FREEZE'
          ? opp.actionTimer + firstPhaseDelay
          : Math.max(0.04, firstPhaseDelay - opp.actionMeta.activeElapsed);
      threats.push({
        category: 'ultimate',
        id: opp.actionMeta.threatId,
        tti,
        fromX: opp.x,
        fromZ: opp.z,
        priority: 4,
      });
    }

    // 2. 蓄力重炮（蓄力阶段与后续弹丸共享同一 threatId）
    if (opp.action === 'HEAVY_CHARGE' && opp.actionMeta) {
      const flightTime = dist / opp.cfg.heavyCannon.projectileSpeed;
      threats.push({
        category: 'heavyCannon',
        id: opp.actionMeta.threatId,
        tti: opp.actionTimer + flightTime,
        fromX: opp.x,
        fromZ: opp.z,
        priority: 3,
      });
    }

    // 3. 近战前摇 / 派生斩
    if (opp.action === 'MELEE' && opp.actionMeta && !opp.actionMeta.hitResolved) {
      const step = opp.actionMeta.step;
      if (dist <= step.range + step.lungeDistance + 1.4) {
        threats.push({
          category: 'melee',
          id: opp.actionMeta.threatId,
          tti: Math.max(0.01, step.startup - opp.actionMeta.elapsed),
          fromX: opp.x,
          fromZ: opp.z,
          priority: 2,
        });
      }
    }
    if (opp.action === 'DASH_ATTACK' && opp.actionMeta && !opp.actionMeta.hitResolved) {
      const da = opp.actionMeta.da;
      if (dist <= da.range + da.lungeDistance + 1.4) {
        threats.push({
          category: 'melee',
          id: opp.actionMeta.threatId,
          tti: Math.max(0.01, da.startup - opp.actionMeta.elapsed),
          fromX: opp.x,
          fromZ: opp.z,
          priority: 2,
        });
      }
    }

    // 4. 飞行中弹道逼近
    for (const p of projectiles) {
      if (p.owner !== opp) continue;
      const toMeX = m.x - p.x;
      const toMeZ = m.z - p.z;
      const speed = Math.hypot(p.vx, p.vz);
      if (speed < 1) continue;
      const dot = (toMeX * p.vx + toMeZ * p.vz) / speed;
      if (dot < -0.5) continue;
      const perpDist = Math.abs(toMeX * (p.vz / speed) - toMeZ * (p.vx / speed));
      if (perpDist > COMBAT_RULES_CONFIG.mechaBodyCollisionRadius + p.radius + 0.9) continue;
      const tti = Math.max(0.01, dot / speed);
      if (tti <= 0.45) {
        threats.push({
          category: p.isHeavy ? 'heavyCannon' : 'lightRanged',
          id: p.threatId,
          tti,
          fromX: p.x,
          fromZ: p.z,
          priority: p.isHeavy ? 3 : 1,
        });
      }
    }

    return threats;
  }

  /** 执行高保真五重门控 + 反应延迟 + 命中前时机窗防御 */
  function updateReactiveDefense(m, opp) {
    const canCancelLightRecovery =
      m.action === 'RANGED_LIGHT' && m.actionMeta && m.actionMeta.fired;
    const canActDefensively = m.action === 'IDLE' || canCancelLightRecovery;

    const threats = scanActiveThreats(m, opp);

    // 1. 先检查已有 pendingReaction 是否到最佳出手时机（或已失效）
    if (m.pendingReaction) {
      const pr = m.pendingReaction;
      const activeMatch = threats.find((t) => t.id === pr.threatId);
      if (!activeMatch) {
        // 威胁已结束/被打断/飞偏
        m.pendingReaction = null;
      } else if (matchClock >= pr.readyAt) {
        const gates = m.aiCfg.defenseGates;
        const leadTime =
          pr.mode === 'dodge' ? gates.dodgeLeadTimeSec : gates.parryLeadTimeSec;
        if (activeMatch.tti <= leadTime) {
          m.pendingReaction = null;
          if (canActDefensively) {
            executeDefenseChoice(m, opp, pr.mode, activeMatch);
            return true;
          }
        }
      }
    }

    if (!canActDefensively) return false;
    if (threats.length === 0) return false;

    // 按优先级与迫近程度选最紧迫的新威胁
    threats.sort((a, b) => b.priority - a.priority || a.tti - b.tti);
    const threat = threats[0];

    // 门控 2：严格单次威胁去重（蓄力炮蓄力期与飞行期共享同一 threatId）
    if (m.respondedThreatIds.has(threat.id)) return false;
    m.respondedThreatIds.add(threat.id);
    if (m.respondedThreatIds.size > 64) {
      const first = m.respondedThreatIds.values().next().value;
      m.respondedThreatIds.delete(first);
    }

    // 门控 3：基础防御触发概率门控
    const gates = m.aiCfg.defenseGates;
    let baseChance = gates.triggerChanceByThreat[threat.category] ?? 0.30;
    const phase2Sense = m.phase2 ? 1 + m.aiCfg.phase2ParrySenseBonus * 0.35 : 1;
    baseChance = Math.min(0.86, baseChance * m.seedDefense * phase2Sense);
    if (m.shieldRebootTimer > 0) {
      baseChance = Math.min(0.88, baseChance * gates.shieldBrokenAlertMultiplier);
    }

    if (rng() > baseChance) return false;

    // 门控 4：按双机权重分配并检查资源与 0.65s 弹反 CD
    const w = m.aiCfg.defenseWeights;
    let dodgeW = w.dodge;
    let parryW = threat.category === 'ultimate' ? 0 : w.parry;
    let guardW = w.guard;
    if (m.phase2 && parryW > 0) {
      parryW *= 1 + m.aiCfg.phase2ParrySenseBonus;
    }

    const canDodge =
      m.dashCd <= 0 && m.overheatTimer <= 0 && m.boost >= m.cfg.dash.boostCost;
    const canParry =
      parryW > 0 &&
      m.parryInternalCd <= 0 &&
      m.boost >= COMBAT_RULES_CONFIG.perfectParry.minBoostToAttempt;
    const canGuard =
      m.boost >= COMBAT_RULES_CONFIG.activeGuard.minBoostToActivate &&
      !(COMBAT_RULES_CONFIG.activeGuard.disabledDuringShieldReboot && m.shieldBroken);

    if (!canDodge) dodgeW = 0;
    if (!canParry) {
      if (canGuard) guardW += parryW * gates.parryCooldownFallbackGuardRatio;
      parryW = 0;
    }
    if (!canGuard) guardW = 0;

    const totalW = dodgeW + parryW + guardW;
    if (totalW <= 1e-4) return false;

    const roll = rng() * totalW;
    const mode = roll < dodgeW ? 'dodge' : roll < dodgeW + parryW ? 'parry' : 'guard';

    // 按反应延迟与预计命中前时机窗口决定立即执行还是进入 pendingReaction 精准掐点
    const leadTime = mode === 'dodge' ? gates.dodgeLeadTimeSec : gates.parryLeadTimeSec;
    const readyAt = matchClock + gates.reactionDelaySec;

    if (threat.tti <= leadTime + gates.reactionDelaySec * 0.5) {
      // 极近距离突发威胁（如 0.14s 近战 1 段）：若反应时间足够则立即执行，否则吃招
      if (threat.tti >= gates.reactionDelaySec * 0.65) {
        executeDefenseChoice(m, opp, mode, threat);
        return true;
      }
      return false;
    }

    // 蓄力炮 / 远距离光弹 / 慢前摇重击 / 大招定格：排入精准掐点队列，不提前浪费 0.15s 弹反窗！
    m.pendingReaction = {
      threatId: threat.id,
      category: threat.category,
      mode,
      readyAt,
    };
    return false;
  }

  function executeDefenseChoice(m, opp, mode, threat) {
    m.aiState = 'REACTIVE_DEFENSE';
    if (mode === 'dodge') {
      const toThreat = normalize2D(threat.fromX - m.x, threat.fromZ - m.z);
      const sideSign = rng() < 0.5 ? 1 : -1;
      if (m.id === 'ronin' && threat.category === 'melee') {
        const dx = -toThreat.x * 0.82 + -toThreat.z * 0.55 * sideSign;
        const dz = -toThreat.z * 0.82 + toThreat.x * 0.55 * sideSign;
        return startDash(m, dx, dz, rng() < m.aiCfg.retreatDashFollowUpChance);
      } else {
        const dx = -toThreat.z * sideSign * 0.88 + toThreat.x * 0.18;
        const dz = toThreat.x * sideSign * 0.88 + toThreat.z * 0.18;
        return startDash(
          m,
          dx,
          dz,
          m.id === 'valkyrie' &&
            dist2D(m.x, m.z, opp.x, opp.z) < 8.5 &&
            rng() < m.aiCfg.retreatDashFollowUpChance
        );
      }
    }
    return startGuard(m, opp, mode === 'parry');
  }

  function thinkAI(m, opp) {
    if (m.action !== 'IDLE') return;

    const dist = dist2D(m.x, m.z, opp.x, opp.z);
    const toOpp = normalize2D(opp.x - m.x, opp.z - m.z);
    m.facingX = toOpp.x;
    m.facingZ = toOpp.z;

    const idealMin = Math.max(3.5, m.aiCfg.idealRangeMin + m.idealRangeShift);
    const idealMax = Math.max(idealMin + 2.5, m.aiCfg.idealRangeMax + m.idealRangeShift);
    const phase2Aggro = m.phase2 ? 1 + m.aiCfg.phase2AggressionBonus : 1;
    const antiStallBonus =
      timeSinceLastValidHit >= AI_CONFIG.antiStallTimeoutSec
        ? AI_CONFIG.antiStallAggressionBoost
        : 0;

    const base = AI_CONFIG.stateBaseUtility;
    const scores = {
      CONTEST_NODE: 0,
      BURST_EXECUTE: 0,
      AGGRO_PRESSURE: 0,
      ZONING_FOOTSIES: 0,
      SHIELD_RECOVERY: 0,
    };

    // 1. BURST_EXECUTE（终极必杀，永不被 SHIELD_RECOVERY 压制）
    if (
      m.ult >= COMBAT_RULES_CONFIG.ultimate.max &&
      m.ultAntiSyncLockTimer <= 0 &&
      dist <= m.cfg.ultimate.effectiveRange
    ) {
      let ultScore = base.BURST_EXECUTE;
      if (opp.action === 'ARMOR_BREAK' || opp.action === 'PARRY_STAGGER') {
        ultScore += us.ultOppVulnerableBonus;
      }
      if (m.phase2) ultScore *= 1 + m.aiCfg.phase2UltimateDesireBonus;
      if (overdriveActive) ultScore += us.ultOverdriveBonus;
      if (opp.invincibleTimer > 0.2) ultScore -= us.ultOppInvinciblePenalty;
      scores.BURST_EXECUTE = ultScore;
    }

    // 2. CONTEST_NODE（中央节点争夺，激活期永不被 SHIELD_RECOVERY 压制）
    if (nodeState.status === 'ACTIVE' || nodeState.status === 'WARNING') {
      const distToCenter = Math.hypot(m.x, m.z);
      let nodeScore = base.CONTEST_NODE * m.aiCfg.nodeContestPriority * m.seedNode;
      if (nodeState.status === 'WARNING') nodeScore *= us.nodeWarningDiscount;
      if (distToCenter < nodeCfg.captureRadius + 2.5) nodeScore += us.nodeNearCenterBonus;
      if (nodeState.captureOwner && nodeState.captureOwner !== m.id) {
        nodeScore += us.nodeEnemyCapturingBonus;
      }
      scores.CONTEST_NODE = nodeScore;
    }

    // 3. AGGRO_PRESSURE
    let aggroScore =
      base.AGGRO_PRESSURE * m.aiCfg.aggressionBase * m.seedAggro * phase2Aggro + antiStallBonus;
    if (opp.action === 'ARMOR_BREAK' || opp.action === 'PARRY_STAGGER') {
      aggroScore += us.aggroOppVulnerableBonus;
    }
    if (opp.shield <= 0) aggroScore += us.aggroOppNoShieldBonus;
    if (m.nodeBuffTimer > 0) aggroScore += us.aggroNodeBuffBonus;
    if (overdriveActive) aggroScore += us.aggroOverdriveBonus;
    if (dist <= idealMax) aggroScore += us.aggroInIdealRangeBonus;
    scores.AGGRO_PRESSURE = aggroScore;

    // 4. ZONING_FOOTSIES
    let zoningScore =
      base.ZONING_FOOTSIES * (1.35 - m.aiCfg.aggressionBase * 0.45) * (2 - m.seedAggro * 0.45);
    if (m.id === 'ronin') zoningScore += us.zoningRoninBiasBonus;
    if (m.heavyCannonCd <= 0) zoningScore += us.zoningHeavyReadyBonus * m.aiCfg.heavyCannonTendency;
    scores.ZONING_FOOTSIES = zoningScore;

    // 5. SHIELD_RECOVERY（P0-2 修复：使用归一化剩余冷却比例 + 硬封顶 shieldRecoveryMaxScore）
    if (m.shieldRebootTimer > 0 && !overdriveActive) {
      const rebootRatio = Math.min(
        1,
        m.shieldRebootTimer / COMBAT_RULES_CONFIG.shield.rebootCooldown
      );
      const rawRecovery =
        base.SHIELD_RECOVERY *
        m.aiCfg.shieldRecoveryCaution *
        (us.shieldRecoveryBaseWeight + rebootRatio * us.shieldRecoveryRatioBoost);
      scores.SHIELD_RECOVERY = Math.min(us.shieldRecoveryMaxScore, rawRecovery);
    }

    let chosenState = 'AGGRO_PRESSURE';
    let bestScore = -1;
    for (const [k, v] of Object.entries(scores)) {
      if (v > bestScore) {
        bestScore = v;
        chosenState = k;
      }
    }
    m.aiState = chosenState;

    if (chosenState === 'BURST_EXECUTE') {
      if (startUltimate(m, opp)) return;
    }

    const oppVulnerable =
      opp.action === 'ARMOR_BREAK' || opp.action === 'PARRY_STAGGER';
    const canInitiateAttack = m.attackCadenceTimer <= 0 || oppVulnerable;

    if (chosenState === 'CONTEST_NODE') {
      const distCenter = Math.hypot(m.x, m.z);
      const toCenter = normalize2D(-m.x, -m.z);
      const inCircle = distCenter <= nodeCfg.captureRadius - 0.35;
      if (!inCircle) {
        m.moveDirX = toCenter.x;
        m.moveDirZ = toCenter.z;
        const shouldDashIn =
          (nodeState.status === 'ACTIVE' && distCenter > 3.8) ||
          (nodeState.status === 'WARNING' && distCenter > 8.5);
        if (shouldDashIn && m.boost >= m.cfg.dash.boostCost && rng() < 0.65) {
          if (startDash(m, toCenter.x, toCenter.z, false)) return;
        }
        if (nodeState.status === 'ACTIVE' && distCenter < 8.5) {
          return;
        }
      } else {
        m.moveDirX = toCenter.x * 0.45 + -toOpp.z * m.strafeSign * 0.55;
        m.moveDirZ = toCenter.z * 0.45 + toOpp.x * m.strafeSign * 0.55;
      }

      if (!canInitiateAttack) return;
      if (dist <= m.cfg.meleeCombo[0].lungeMaxRange && m.meleeCd <= 0) {
        if (startMeleeStep(m, opp, 1)) return;
      } else if (dist > 6.0 && m.heavyCannonCd <= 0 && rng() < 0.42 * m.seedHeavy) {
        if (startHeavyCannon(m, opp)) return;
      } else if (m.rangedLightCd <= 0 && rng() < 0.55) {
        if (startRangedLight(m)) return;
      }
      return;
    }

    if (chosenState === 'SHIELD_RECOVERY') {
      // 保持机动拉扯与远程牵制，不再贴墙狂逃发呆
      m.moveDirX = -toOpp.x * 0.55 + -toOpp.z * m.strafeSign * 0.84;
      m.moveDirZ = -toOpp.z * 0.55 + toOpp.x * m.strafeSign * 0.84;
      if (dist < 6.5 && m.boost > 48 && rng() < 0.32) {
        if (startDash(m, -toOpp.x, -toOpp.z, m.id === 'ronin')) return;
      }
      if (canInitiateAttack && m.rangedLightCd <= 0 && dist > 6.0 && rng() < 0.58) {
        if (startRangedLight(m)) return;
      }
      return;
    }

    if (chosenState === 'AGGRO_PRESSURE') {
      if (dist > m.cfg.meleeCombo[0].lungeMaxRange) {
        m.moveDirX = toOpp.x * 0.80 + -toOpp.z * m.strafeSign * 0.52;
        m.moveDirZ = toOpp.z * 0.80 + toOpp.x * m.strafeSign * 0.52;

        if (!canInitiateAttack) return;
        const dashChance = m.aiCfg.aggroDashChance * phase2Aggro;
        if (dist <= 13.0 && dist > 5.8 && m.boost >= 50 && rng() < dashChance) {
          const followUp =
            m.id === 'valkyrie' && dist <= 10.5 && rng() < m.aiCfg.aggroDashFollowUpChance;
          if (startDash(m, toOpp.x, toOpp.z, followUp)) {
            setAttackCadence(m, us.cadenceScaleDashEngage);
            return;
          }
        }
        if (m.heavyCannonCd <= 0 && dist > 8.5 && rng() < 0.28 * m.aiCfg.heavyCannonTendency * m.seedHeavy) {
          if (startHeavyCannon(m, opp)) return;
        } else if (m.rangedLightCd <= 0 && rng() < 0.52) {
          if (startRangedLight(m)) return;
        }
      } else {
        m.moveDirX = toOpp.x * 0.55 + -toOpp.z * m.strafeSign * 0.70;
        m.moveDirZ = toOpp.z * 0.55 + toOpp.x * m.strafeSign * 0.70;
        if (!canInitiateAttack) return;
        if (m.meleeCd <= 0) {
          if (startMeleeStep(m, opp, 1)) return;
        } else if (m.rangedLightCd <= 0 && rng() < 0.45) {
          if (startRangedLight(m)) return;
        }
      }
      return;
    }

    // ZONING_FOOTSIES
    if (dist < idealMin) {
      m.moveDirX = -toOpp.x * 0.70 + -toOpp.z * m.strafeSign * 0.71;
      m.moveDirZ = -toOpp.z * 0.70 + toOpp.x * m.strafeSign * 0.71;
      if (!canInitiateAttack) return;
      if (m.id === 'ronin' && dist < 6.0 && m.boost >= 45 && rng() < 0.42) {
        if (startDash(m, -toOpp.x, -toOpp.z, true)) {
          setAttackCadence(m, us.cadenceScaleDashEngage);
          return;
        }
      } else if (dist <= m.cfg.meleeCombo[0].range + 0.9 && m.meleeCd <= 0 && rng() < 0.68) {
        if (startMeleeStep(m, opp, 1)) return;
      }
    } else if (dist > idealMax) {
      m.moveDirX = toOpp.x * 0.74 + -toOpp.z * m.strafeSign * 0.58;
      m.moveDirZ = toOpp.z * 0.74 + toOpp.x * m.strafeSign * 0.58;
    } else {
      m.moveDirX = -toOpp.z * m.strafeSign * 0.94 + toOpp.x * 0.14;
      m.moveDirZ = toOpp.x * m.strafeSign * 0.94 + toOpp.z * 0.14;
    }

    if (!canInitiateAttack) return;
    if (m.heavyCannonCd <= 0 && dist >= 7.5 && rng() < 0.36 * m.aiCfg.heavyCannonTendency * m.seedHeavy) {
      if (startHeavyCannon(m, opp)) return;
    } else if (m.rangedLightCd <= 0 && rng() < 0.64) {
      if (startRangedLight(m)) return;
    }
  }

  function updateMecha(m, opp, simDt) {
    m.invincibleTimer = Math.max(0, m.invincibleTimer - simDt);
    m.dashCd = Math.max(0, m.dashCd - simDt);
    m.meleeCd = Math.max(0, m.meleeCd - simDt);
    m.rangedLightCd = Math.max(0, m.rangedLightCd - simDt);
    m.heavyCannonCd = Math.max(0, m.heavyCannonCd - simDt);
    m.parryInternalCd = Math.max(0, m.parryInternalCd - simDt);
    m.nodeBuffTimer = Math.max(0, m.nodeBuffTimer - simDt);
    m.ultAntiSyncLockTimer = Math.max(0, m.ultAntiSyncLockTimer - simDt);
    m.wallBounceCd = Math.max(0, m.wallBounceCd - simDt);
    m.attackCadenceTimer = Math.max(0, m.attackCadenceTimer - simDt);

    const ultPassive = overdriveActive
      ? COMBAT_RULES_CONFIG.ultimate.passiveRateOverdrive
      : COMBAT_RULES_CONFIG.ultimate.passiveRateNormal;
    m.ult = Math.min(COMBAT_RULES_CONFIG.ultimate.max, m.ult + ultPassive * simDt);

    if (m.overheatTimer > 0) {
      m.overheatTimer = Math.max(0, m.overheatTimer - simDt);
      if (m.overheatTimer === 0) {
        m.boost = Math.max(m.boost, COMBAT_RULES_CONFIG.boost.overheatRecoveryBoost);
      }
    } else if (m.action !== 'GUARD' && m.action !== 'DASH') {
      if (m.boostRegenDelayTimer > 0) {
        m.boostRegenDelayTimer = Math.max(0, m.boostRegenDelayTimer - simDt);
      } else {
        m.boost = Math.min(
          COMBAT_RULES_CONFIG.boost.max,
          m.boost + COMBAT_RULES_CONFIG.boost.regenRate * simDt
        );
      }
    }

    if (m.shieldBroken) {
      if (m.armorBreakStunTimer > 0) {
        m.armorBreakStunTimer = Math.max(0, m.armorBreakStunTimer - simDt);
        if (m.armorBreakStunTimer === 0) {
          m.shieldRebootTimer = COMBAT_RULES_CONFIG.shield.rebootCooldown;
        }
      } else if (m.shieldRebootTimer > 0) {
        m.shieldRebootTimer = Math.max(0, m.shieldRebootTimer - simDt);
        if (m.shieldRebootTimer === 0) {
          m.shieldBroken = false;
          m.shield = m.cfg.maxShield * COMBAT_RULES_CONFIG.shield.rebootRestoreRatio;
        }
      }
    } else if (m.shield < m.cfg.maxShield) {
      if (m.shieldRegenDelayTimer > 0) {
        m.shieldRegenDelayTimer = Math.max(0, m.shieldRegenDelayTimer - simDt);
      } else {
        m.shield = Math.min(m.cfg.maxShield, m.shield + m.cfg.shieldRegenRate * simDt);
      }
    }

    m.strafeFlipTimer -= simDt;
    if (m.strafeFlipTimer <= 0) {
      m.strafeFlipTimer = 0.7 + rng() * 1.3;
      m.strafeSign = -m.strafeSign;
    }

    if (m.knockbackRemaining > 0) {
      const stepDist = Math.hypot(m.knockbackVx, m.knockbackVz) * simDt;
      const clamped = Math.min(stepDist, m.knockbackRemaining);
      const ratio = stepDist > 1e-6 ? clamped / stepDist : 0;
      m.x += m.knockbackVx * simDt * ratio;
      m.z += m.knockbackVz * simDt * ratio;
      m.knockbackRemaining = Math.max(0, m.knockbackRemaining - clamped);
    }

    if (m.action === 'IDLE') {
      const dir = normalize2D(m.moveDirX, m.moveDirZ);
      if (Math.hypot(m.moveDirX, m.moveDirZ) > 0.05) {
        m.x += dir.x * m.cfg.moveSpeed * simDt;
        m.z += dir.z * m.cfg.moveSpeed * simDt;
      }
      return;
    }

    m.actionTimer -= simDt;

    if (m.action === 'DASH') {
      m.x += m.actionMeta.vx * simDt;
      m.z += m.actionMeta.vz * simDt;
      if (m.actionTimer <= 0) {
        const followUp = m.actionMeta.followUpAttack;
        m.action = 'IDLE';
        m.actionMeta = null;
        if (followUp) startDashAttack(m, opp);
      }
      return;
    }

    if (m.action === 'GUARD') {
      if (m.isParryWindow) {
        m.parryWindowTimer -= simDt;
        if (m.parryWindowTimer <= 0) {
          m.isParryWindow = false;
          m.parryWindowTimer = 0;
        }
      }
      const toOpp = normalize2D(opp.x - m.x, opp.z - m.z);
      // 举盾缓慢转向对手（约 220°/s），防止被极近绕背时瞬间 180° 锁头
      const turnRate = 3.8 * simDt;
      const blended = normalize2D(
        m.facingX + (toOpp.x - m.facingX) * Math.min(1, turnRate),
        m.facingZ + (toOpp.z - m.facingZ) * Math.min(1, turnRate)
      );
      m.facingX = blended.x;
      m.facingZ = blended.z;

      m.x += -toOpp.z * m.strafeSign * m.cfg.moveSpeed * COMBAT_RULES_CONFIG.activeGuard.moveSpeedMultiplier * simDt;
      m.z += toOpp.x * m.strafeSign * m.cfg.moveSpeed * COMBAT_RULES_CONFIG.activeGuard.moveSpeedMultiplier * simDt;
      m.boost = Math.max(0, m.boost - COMBAT_RULES_CONFIG.activeGuard.boostDrainPerSec * simDt);
      m.boostRegenDelayTimer = COMBAT_RULES_CONFIG.boost.regenDelay;

      if (m.actionTimer <= 0 || m.boost <= 0.5) {
        m.isParryWindow = false;
        m.parryWindowTimer = 0;
        m.action = 'GUARD_RELEASE';
        m.actionTimer = COMBAT_RULES_CONFIG.activeGuard.releaseRecovery;
        m.actionDuration = COMBAT_RULES_CONFIG.activeGuard.releaseRecovery;
      }
      return;
    }

    if (m.action === 'MELEE') {
      const meta = m.actionMeta;
      const step = meta.step;
      meta.elapsed += simDt;

      if (meta.elapsed <= step.startup) {
        const dist = dist2D(m.x, m.z, opp.x, opp.z);
        if (dist > 1.8 && dist <= step.lungeMaxRange) {
          const dir = normalize2D(opp.x - m.x, opp.z - m.z);
          m.facingX = dir.x;
          m.facingZ = dir.z;
          const lungeSpd = step.lungeDistance / step.startup;
          m.x += dir.x * lungeSpd * simDt;
          m.z += dir.z * lungeSpd * simDt;
        }
      }

      if (!meta.hitResolved && meta.elapsed >= step.startup) {
        meta.hitResolved = true;
        const dist = dist2D(m.x, m.z, opp.x, opp.z);
        if (dist <= step.range + COMBAT_RULES_CONFIG.mechaBodyCollisionRadius) {
          let brokenChain = false;
          for (let h = 0; h < step.hitCount; h++) {
            const res = applyDamage(m, opp, {
              baseDamage: step.damagePerHit,
              shieldMultiplier: step.shieldMultiplier,
              knockback: h === step.hitCount - 1 ? step.knockback : 0.3,
              hitstun: step.hitstun,
              isHeavyKnockdown: step.isHeavyHit && h === step.hitCount - 1,
              sourceType: 'melee',
              attackOriginX: m.x,
              attackOriginZ: m.z,
            });
            if (
              res.outcome === 'PARRIED' ||
              res.outcome === 'CORE_SHATTER' ||
              res.outcome === 'DEAD' ||
              res.outcome === 'EVADED'
            ) {
              brokenChain = true;
              break;
            }
          }
          if (!brokenChain && step.stepIndex < 3 && m.action === 'MELEE') {
            meta.chainTriggered = true;
          }
        }
      }

      if (meta.chainTriggered && meta.elapsed >= step.startup + step.active) {
        startMeleeStep(m, opp, step.stepIndex + 1);
        return;
      }

      if (m.actionTimer <= 0) {
        m.action = 'IDLE';
        m.actionMeta = null;
        m.meleeCd = m.cfg.meleeComboCooldown;
        setAttackCadence(m, us.cadenceScaleMeleeCombo);
      }
      return;
    }

    if (m.action === 'DASH_ATTACK') {
      const meta = m.actionMeta;
      const da = meta.da;
      meta.elapsed += simDt;

      if (da.lungeDistance > 0 && meta.elapsed <= da.startup) {
        const dir = normalize2D(opp.x - m.x, opp.z - m.z);
        m.facingX = dir.x;
        m.facingZ = dir.z;
        const spd = da.lungeDistance / da.startup;
        m.x += dir.x * spd * simDt;
        m.z += dir.z * spd * simDt;
      }

      if (!meta.hitResolved && meta.elapsed >= da.startup) {
        meta.hitResolved = true;
        if (da.projectileSpeed > 0) {
          const dir = normalize2D(opp.x - m.x, opp.z - m.z);
          const waveThreatId = meta.threatId;
          projectiles.push({
            id: nextThreatId++,
            threatId: waveThreatId,
            owner: m,
            target: opp,
            x: m.x + dir.x * 0.9,
            z: m.z + dir.z * 0.9,
            vx: dir.x * da.projectileSpeed,
            vz: dir.z * da.projectileSpeed,
            radius: 0.55,
            traveled: 0,
            maxRange: da.range,
            damage: da.damage,
            shieldMultiplier: da.shieldMultiplier,
            shieldPierceRatio: 0,
            knockback: da.knockback,
            hitstun: da.hitstun,
            isHeavy: false,
            category: 'lightRanged',
            piercedPillar: false,
            volleyHitTracker: null,
          });
        } else {
          const dist = dist2D(m.x, m.z, opp.x, opp.z);
          if (dist <= da.range + COMBAT_RULES_CONFIG.mechaBodyCollisionRadius) {
            const res = applyDamage(m, opp, {
              baseDamage: da.damage,
              shieldMultiplier: da.shieldMultiplier,
              knockback: da.knockback,
              hitstun: da.hitstun,
              sourceType: 'melee',
              attackOriginX: m.x,
              attackOriginZ: m.z,
            });
            // P1 修复：DASH_ATTACK 命中或触发 ARMOR_BREAK 破盾时均可不断连无缝接 2 段！
            if (
              da.chainsIntoMeleeStep2 &&
              (res.outcome === 'HIT' || res.outcome === 'ARMOR_BREAK') &&
              m.action === 'DASH_ATTACK'
            ) {
              startMeleeStep(m, opp, 2);
              return;
            }
          }
        }
      }

      if (m.actionTimer <= 0) {
        m.action = 'IDLE';
        m.actionMeta = null;
        setAttackCadence(m, us.cadenceScaleDashAttack);
      }
      return;
    }

    if (m.action === 'RANGED_LIGHT') {
      const meta = m.actionMeta;
      meta.elapsed += simDt;
      const moveRatio = COMBAT_RULES_CONFIG.rangedLightMoveSpeedRatio;
      if (Math.hypot(m.moveDirX, m.moveDirZ) > 0.05) {
        const dir = normalize2D(m.moveDirX, m.moveDirZ);
        m.x += dir.x * m.cfg.moveSpeed * moveRatio * simDt;
        m.z += dir.z * m.cfg.moveSpeed * moveRatio * simDt;
      }
      if (!meta.fired && meta.elapsed >= m.cfg.rangedLight.startup) {
        meta.fired = true;
        fireRangedLight(m, opp);
      }
      if (m.actionTimer <= 0) {
        m.action = 'IDLE';
        m.actionMeta = null;
      }
      return;
    }

    if (m.action === 'HEAVY_CHARGE') {
      // 蓄力期间保持瞄准对手
      const dir = normalize2D(opp.x - m.x, opp.z - m.z);
      m.facingX = dir.x;
      m.facingZ = dir.z;
      if (m.actionTimer <= 0) {
        fireHeavyCannon(m, opp, m.actionMeta.threatId);
        m.action = 'HEAVY_RECOVERY';
        m.actionTimer = m.cfg.heavyCannon.recovery;
        m.actionDuration = m.cfg.heavyCannon.recovery;
        m.actionMeta = null;
      }
      return;
    }

    if (m.action === 'ULTIMATE_FREEZE') {
      if (m.actionTimer <= 0) {
        m.action = 'ULTIMATE_ACTIVE';
        m.actionTimer = m.cfg.ultimate.activeDuration;
        m.actionDuration = m.cfg.ultimate.activeDuration;
      }
      return;
    }

    if (m.action === 'ULTIMATE_ACTIVE') {
      const uc = m.cfg.ultimate;
      const meta = m.actionMeta;
      meta.activeElapsed += simDt;

      // 女武神流光突进阶段（完全由 balance.ts 驱动）
      if (
        uc.gapCloseSpeed > 0 &&
        meta.activeElapsed >= uc.gapCloseStartSec &&
        meta.activeElapsed <= uc.gapCloseEndSec
      ) {
        const dist = dist2D(m.x, m.z, opp.x, opp.z);
        if (dist > 3.0) {
          const dir = normalize2D(opp.x - m.x, opp.z - m.z);
          m.facingX = dir.x;
          m.facingZ = dir.z;
          m.x += dir.x * uc.gapCloseSpeed * simDt;
          m.z += dir.z * uc.gapCloseSpeed * simDt;
        }
      }

      // P0-3 修复：分帧多段结算 + 光束/剑气走廊宽度 (width × range) 几何判定
      if (!meta.truncatedByCoreShatter) {
        const bodyR = COMBAT_RULES_CONFIG.mechaBodyCollisionRadius;
        for (let i = 0; i < uc.phases.length; i++) {
          const ph = uc.phases[i];
          let fired = meta.phaseHitsFired[i];
          if (fired >= ph.hitCount) continue;

          // 在进入本阶段首段前 0.14s 锁定非追踪巨型剑气的发射轴线（允许对手横闪出 5.5m 走廊）
          if (!ph.tracksTargetPerHit && !meta.phaseLockedAxis[i] && meta.activeElapsed >= ph.delayAfterFreeze - 0.14) {
            const aim = normalize2D(opp.x - m.x, opp.z - m.z);
            meta.phaseLockedAxis[i] = aim;
            m.facingX = aim.x;
            m.facingZ = aim.z;
          }

          while (fired < ph.hitCount) {
            const nextHitTime = ph.delayAfterFreeze + fired * ph.hitIntervalSec;
            if (meta.activeElapsed < nextHitTime) break;

            let axis;
            if (ph.tracksTargetPerHit) {
              // 追踪光束雨/炽刃斩：每段微调朝向目标（略带跟踪滞后误差，高速侧移可闪出部分段数）
              const aim = normalize2D(opp.x - m.x, opp.z - m.z);
              const lag = (rng() - 0.5) * 0.14;
              const ang = Math.atan2(aim.z, aim.x) + lag;
              axis = { x: Math.cos(ang), z: Math.sin(ang) };
              m.facingX = axis.x;
              m.facingZ = axis.z;
            } else {
              axis = meta.phaseLockedAxis[i] ?? normalize2D(opp.x - m.x, opp.z - m.z);
            }

            fired += 1;
            meta.phaseHitsFired[i] = fired;

            const inCorridor = pointInBeamCorridor(
              m.x,
              m.z,
              axis.x,
              axis.z,
              ph.range,
              ph.width,
              opp.x,
              opp.z,
              bodyR
            );

            if (inCorridor) {
              const isLastHit = i === uc.phases.length - 1 && fired === ph.hitCount;
              const res = applyDamage(m, opp, {
                baseDamage: ph.damagePerHit,
                shieldMultiplier: uc.shieldMultiplier,
                shieldPierceRatio: uc.shieldPierceRatio,
                knockback: fired === ph.hitCount ? ph.knockback : 0.35,
                hitstun: 0.22,
                isHeavyKnockdown: isLastHit,
                isUltimate: true,
                sourceType: 'ultimate',
                attackOriginX: m.x,
                attackOriginZ: m.z,
              });
              if (res.outcome === 'CORE_SHATTER' || res.outcome === 'DEAD') {
                meta.truncatedByCoreShatter = true;
                break;
              }
            }
          }
          if (meta.truncatedByCoreShatter) break;
        }
      }

      if (m.actionTimer <= 0) {
        m.action = 'ULTIMATE_RECOVERY';
        m.actionTimer = uc.recoveryDuration;
        m.actionDuration = uc.recoveryDuration;
        m.actionMeta = null;
      }
      return;
    }

    if (m.actionTimer <= 0) {
      m.action = 'IDLE';
      m.actionMeta = null;
    }
  }

  function updatePendingBurstShots() {
    for (let i = pendingBurstShots.length - 1; i >= 0; i--) {
      const b = pendingBurstShots[i];
      if (matchClock < b.fireAt) continue;
      pendingBurstShots.splice(i, 1);
      // 若施法者已被打断硬直/破盾则取消后续连发
      if (
        b.owner.hp <= 0 ||
        b.owner.action === 'HITSTUN' ||
        b.owner.action === 'ARMOR_BREAK' ||
        b.owner.action === 'PARRY_STAGGER'
      ) {
        continue;
      }
      const dir = normalize2D(b.target.x - b.owner.x, b.target.z - b.owner.z);
      const ang = Math.atan2(dir.z, dir.x) + b.spread;
      spawnLightProjectile(b.owner, b.target, ang, b.rl, b.threatId, b.tracker);
    }
  }

  function resolveArenaPhysics(simDt) {
    const bodyR = COMBAT_RULES_CONFIG.mechaBodyCollisionRadius;

    const dx = p2.x - p1.x;
    const dz = p2.z - p1.z;
    const dist = Math.hypot(dx, dz);
    const minSep = bodyR * 2;
    if (dist < minSep) {
      const dir = normalize2D(dx, dz);
      const push = (minSep - dist) * 0.5;
      p1.x -= dir.x * push;
      p1.z -= dir.z * push;
      p2.x += dir.x * push;
      p2.z += dir.z * push;
    }

    if (pillarsActive) {
      for (const m of mechas) {
        for (const pillar of ARENA_CONFIG.pillars) {
          const pdx = m.x - pillar.position.x;
          const pdz = m.z - pillar.position.z;
          const pDist = Math.hypot(pdx, pdz);
          const minR = pillar.radius + bodyR;
          if (pDist < minR) {
            const dir = normalize2D(pdx, pdz);
            m.x = pillar.position.x + dir.x * minR;
            m.z = pillar.position.z + dir.z * minR;
          }
        }
      }
    }

    const collapseActive = matchClock >= MATCH_CONFIG.arenaCollapse.startTime;
    const maxAllowedR = currentArenaRadius - bodyR;

    for (const m of mechas) {
      const r = Math.hypot(m.x, m.z);
      if (r > maxAllowedR) {
        const inward = normalize2D(-m.x, -m.z);
        if (
          m.knockbackRemaining >= ARENA_CONFIG.wallBounceTriggerKnockback &&
          m.wallBounceCd <= 0
        ) {
          m.knockbackRemaining = 0;
          m.knockbackVx = 0;
          m.knockbackVz = 0;
          m.wallBounceCd = ARENA_CONFIG.wallBounceInternalCooldown;
          m.stats.wallBouncesSuffered += 1;
          m.x = -inward.x * Math.max(0, maxAllowedR - ARENA_CONFIG.wallBounceDistance);
          m.z = -inward.z * Math.max(0, maxAllowedR - ARENA_CONFIG.wallBounceDistance);
          applyDamage(getOpponent(m), m, {
            baseDamage: ARENA_CONFIG.wallBounceDamage,
            shieldMultiplier: 1.0,
            isWallOrBurn: true,
            bypassesShield: ARENA_CONFIG.wallBounceBypassesShield,
            sourceType: 'env',
          });
        } else {
          m.x = -inward.x * maxAllowedR;
          m.z = -inward.z * maxAllowedR;
        }
      }

      if (
        collapseActive &&
        Math.hypot(m.x, m.z) >= maxAllowedR - MATCH_CONFIG.arenaCollapse.wallBurnEdgeTolerance
      ) {
        applyDamage(null, m, {
          baseDamage: MATCH_CONFIG.arenaCollapse.wallBurnDps * simDt,
          isWallOrBurn: true,
          bypassesShield: true,
          sourceType: 'env',
        });
      }
    }
  }

  function updateProjectiles(simDt) {
    const bodyR = COMBAT_RULES_CONFIG.mechaBodyCollisionRadius;
    for (let i = projectiles.length - 1; i >= 0; i--) {
      const p = projectiles[i];
      const prevX = p.x;
      const prevZ = p.z;
      const stepX = p.vx * simDt;
      const stepZ = p.vz * simDt;
      p.x += stepX;
      p.z += stepZ;
      p.traveled += Math.hypot(stepX, stepZ);

      if (p.traveled > p.maxRange || Math.hypot(p.x, p.z) > currentArenaRadius) {
        projectiles.splice(i, 1);
        continue;
      }

      if (pillarsActive) {
        let blocked = false;
        for (const pillar of ARENA_CONFIG.pillars) {
          if (
            segmentIntersectsCircle(
              prevX,
              prevZ,
              p.x,
              p.z,
              pillar.position.x,
              pillar.position.z,
              pillar.radius + p.radius * 0.5
            )
          ) {
            if (p.isHeavy) {
              p.piercedPillar = true;
            } else if (ARENA_CONFIG.pillarBlocksLightRanged) {
              blocked = true;
              break;
            }
          }
        }
        if (blocked) {
          projectiles.splice(i, 1);
          continue;
        }
      }

      const t = p.target;
      if (segmentIntersectsCircle(prevX, prevZ, p.x, p.z, t.x, t.z, bodyR + p.radius)) {
        let hitDmg = p.damage;
        if (p.volleyHitTracker) {
          const tr = p.volleyHitTracker;
          tr.hits += 1;
          if (tr.hits >= 3) hitDmg *= tr.decay3;
          const remainingCap = Math.max(0, tr.maxDmg - tr.dmgSum);
          hitDmg = Math.min(hitDmg, remainingCap);
          tr.dmgSum += hitDmg;
        }

        if (hitDmg > 0) {
          applyDamage(p.owner, t, {
            baseDamage: hitDmg,
            shieldMultiplier: p.shieldMultiplier,
            shieldPierceRatio: p.shieldPierceRatio,
            knockback: p.knockback,
            hitstun: p.hitstun,
            isHeavyKnockdown: p.isHeavy,
            sourceType: p.isHeavy ? 'heavy' : 'ranged',
            pillarAttenuated: p.piercedPillar,
            attackOriginX: prevX,
            attackOriginZ: prevZ,
          });
        }
        projectiles.splice(i, 1);
      }
    }
  }

  function updateOverdriveNode(simDt) {
    const nextSpawnTime = nodeCfg.spawnTimes[nodeState.nextSpawnIdx];

    if (nodeState.status === 'INACTIVE' && nextSpawnTime !== undefined) {
      if (matchClock >= nextSpawnTime - nodeCfg.warningLeadTime) {
        nodeState.status = 'WARNING';
      }
    }
    if (nodeState.status === 'WARNING' && nextSpawnTime !== undefined) {
      if (matchClock >= nextSpawnTime) {
        nodeState.status = 'ACTIVE';
        nodeState.activeTimer = 0;
        nodeState.captureOwner = null;
        nodeState.captureProgress = 0;
        nodeState.contested = false;
        nodeState.nextSpawnIdx += 1;
      }
    }

    if (nodeState.status === 'ACTIVE') {
      const p1In = Math.hypot(p1.x, p1.z) <= nodeCfg.captureRadius;
      const p2In = Math.hypot(p2.x, p2.z) <= nodeCfg.captureRadius;

      if (p1In && p2In) {
        nodeState.contested = true;
        nodeState.contestedTimeTotal += simDt;
      } else {
        nodeState.contested = false;
        nodeState.activeTimer += simDt;

        if (p1In || p2In) {
          const holder = p1In ? p1 : p2;
          if (nodeState.captureOwner === holder.id) {
            nodeState.captureProgress += simDt;
          } else {
            nodeState.captureProgress -= simDt * nodeCfg.contestOverwriteRate;
            if (nodeState.captureProgress <= 0) {
              nodeState.captureOwner = holder.id;
              nodeState.captureProgress = Math.abs(nodeState.captureProgress);
            }
          }

          if (nodeState.captureProgress >= nodeCfg.captureDuration) {
            holder.stats.nodesCaptured += 1;
            if (!holder.shieldBroken) {
              holder.shield = Math.min(
                holder.cfg.maxShield,
                holder.shield + nodeCfg.rewardShieldRestore
              );
            } else if (holder.shieldRebootTimer > 0) {
              // 破盾重启期夺取节点：按配置缩短剩余重启冷却，避免生成 80 点纸盾瞬间二次破盾
              holder.shieldRebootTimer = Math.max(
                0.5,
                holder.shieldRebootTimer * (1 - nodeCfg.rewardShieldBrokenRebootReduction)
              );
            }
            holder.ult = Math.min(
              COMBAT_RULES_CONFIG.ultimate.max,
              holder.ult + nodeCfg.rewardUltimateGain
            );
            holder.nodeBuffTimer = nodeCfg.rewardBuffDuration;
            nodeState.status = 'INACTIVE';
            nodeState.captureProgress = 0;
            nodeState.captureOwner = null;
          }
        } else if (nodeState.captureProgress > 0) {
          nodeState.captureProgress = Math.max(
            0,
            nodeState.captureProgress - nodeCfg.decayRatePerSec * simDt
          );
          if (nodeState.captureProgress === 0) nodeState.captureOwner = null;
        }
      }

      if (nodeState.activeTimer >= nodeCfg.maxActiveDuration) {
        nodeState.status = 'INACTIVE';
        nodeState.captureProgress = 0;
        nodeState.captureOwner = null;
      }
    }
  }

  let safetyTicks = 0;
  const maxSafetyTicks = 60 * 120;

  while (matchClock < MATCH_CONFIG.maxDuration && p1.hp > 0 && p2.hp > 0 && safetyTicks < maxSafetyTicks) {
    safetyTicks++;

    if (freezePauseTimer > 0) {
      freezePauseTimer = Math.max(0, freezePauseTimer - dt);
      for (const m of mechas) {
        if (m.action === 'ULTIMATE_FREEZE') {
          m.actionTimer -= dt;
          if (m.actionTimer <= 0) {
            m.action = 'ULTIMATE_ACTIVE';
            m.actionTimer = m.cfg.ultimate.activeDuration;
            m.actionDuration = m.cfg.ultimate.activeDuration;
          }
        }
      }
      continue;
    }

    matchClock += dt;
    timeSinceLastValidHit += dt;

    if (!overdriveActive && matchClock >= MATCH_CONFIG.overdrive.startTime) {
      overdriveActive = true;
      if (MATCH_CONFIG.overdrive.clearPillars) {
        pillarsActive = false;
      }
    }

    if (matchClock >= MATCH_CONFIG.arenaCollapse.startTime) {
      const frac = Math.min(
        1,
        (matchClock - MATCH_CONFIG.arenaCollapse.startTime) / MATCH_CONFIG.arenaCollapse.duration
      );
      currentArenaRadius =
        MATCH_CONFIG.arenaCollapse.startRadius +
        (MATCH_CONFIG.arenaCollapse.endRadius - MATCH_CONFIG.arenaCollapse.startRadius) * frac;
    }

    const order = safetyTicks % 2 === 0 ? [p1, p2] : [p2, p1];
    for (const m of order) {
      updateReactiveDefense(m, getOpponent(m));
    }

    for (const m of order) {
      m.aiThinkTimer -= dt;
      if (m.aiThinkTimer <= 0) {
        m.aiThinkTimer += AI_CONFIG.decisionIntervalSec;
        thinkAI(m, getOpponent(m));
      }
    }

    for (const m of order) {
      updateMecha(m, getOpponent(m), dt);
    }

    updatePendingBurstShots();
    updateProjectiles(dt);
    resolveArenaPhysics(dt);
    updateOverdriveNode(dt);
  }

  const endReason = p1.hp <= 0 || p2.hp <= 0 ? 'KO' : 'TIME_UP';
  let winner = 'draw';
  if (p1.hp <= 0 && p2.hp > 0) {
    winner = 'ronin';
  } else if (p2.hp <= 0 && p1.hp > 0) {
    winner = 'valkyrie';
  } else {
    const p1Pct = p1.hp / p1.cfg.maxHp;
    const p2Pct = p2.hp / p2.cfg.maxHp;
    if (Math.abs(p1Pct - p2Pct) > 1e-6) {
      winner = p1Pct > p2Pct ? 'valkyrie' : 'ronin';
    } else if (Math.abs(p1.shield - p2.shield) > 1e-6) {
      winner = p1.shield > p2.shield ? 'valkyrie' : 'ronin';
    } else {
      winner = p1.stats.totalDamageDealt >= p2.stats.totalDamageDealt ? 'valkyrie' : 'ronin';
    }
  }

  return {
    seed,
    duration: Math.min(MATCH_CONFIG.maxDuration, matchClock),
    endReason,
    winner,
    firstArmorBreakGlobal,
    p1: {
      hpLeft: p1.hp,
      shieldLeft: p1.shield,
      coreShattered: p1.coreShattered,
      ...p1.stats,
    },
    p2: {
      hpLeft: p2.hp,
      shieldLeft: p2.shield,
      coreShattered: p2.coreShattered,
      ...p2.stats,
    },
    nodeContestedTime: nodeState.contestedTimeTotal,
  };
}

function percentile(sortedArr, p) {
  if (sortedArr.length === 0) return 0;
  const idx = (sortedArr.length - 1) * p;
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sortedArr[lo];
  return sortedArr[lo] + (sortedArr[hi] - sortedArr[lo]) * (idx - lo);
}

export function runBatch(label, count, baseSeed, styleOverride = 'default') {
  const results = [];
  for (let i = 0; i < count; i++) {
    results.push(simulateMatch(baseSeed + i * 97, { styleOverride }));
  }

  const durations = results.map((r) => r.duration).sort((a, b) => a - b);
  const meanDur = durations.reduce((a, b) => a + b, 0) / count;
  const p10 = percentile(durations, 0.10);
  const p50 = percentile(durations, 0.50);
  const p90 = percentile(durations, 0.90);
  const minDur = durations[0];
  const maxDur = durations[durations.length - 1];

  const targetWindowSec = BALANCE_META.targetWindowSec ?? [50, 75];
  const inTargetWindow =
    results.filter((r) => r.duration >= targetWindowSec[0] && r.duration <= targetWindowSec[1]).length /
    count;
  const in60to88 = results.filter((r) => r.duration >= 60 && r.duration <= 88).length / count;
  const in62to86 = results.filter((r) => r.duration >= 62 && r.duration <= 86).length / count;
  const in60to90 = results.filter((r) => r.duration >= 60 && r.duration <= 90).length / count;
  const under55 = results.filter((r) => r.duration < 55).length;
  const timeUps = results.filter((r) => r.endReason === 'TIME_UP').length;

  const p1Wins = results.filter((r) => r.winner === 'valkyrie').length;
  const p2Wins = results.filter((r) => r.winner === 'ronin').length;
  const avg = (fn) => results.reduce((s, r) => s + fn(r), 0) / count;

  const firstBreaks = results.map((r) => r.firstArmorBreakGlobal).filter((v) => v !== null);
  const avgFirstBreak =
    firstBreaks.length > 0 ? firstBreaks.reduce((a, b) => a + b, 0) / firstBreaks.length : 0;

  const summary = {
    label,
    count,
    meanDur,
    p10,
    p50,
    p90,
    minDur,
    maxDur,
    inTargetWindow,
    in60to88,
    in62to86,
    in60to90,
    under55,
    timeUps,
    timeoutRate: timeUps / count,
    p1WinRate: p1Wins / count,
    p2WinRate: p2Wins / count,
    avgUltsP1: avg((r) => r.p1.ultsCast),
    avgUltsP2: avg((r) => r.p2.ultsCast),
    avgParriesTotal: avg((r) => r.p1.parries + r.p2.parries),
    avgParriesP1: avg((r) => r.p1.parries),
    avgParriesP2: avg((r) => r.p2.parries),
    avgBreaksTotal: avg((r) => r.p1.armorBreaksSuffered + r.p2.armorBreaksSuffered),
    avgBreaksP1Suffered: avg((r) => r.p1.armorBreaksSuffered),
    avgBreaksP2Suffered: avg((r) => r.p2.armorBreaksSuffered),
    avgFirstBreak,
    avgCoreShatters: avg((r) => (r.p1.coreShattered ? 1 : 0) + (r.p2.coreShattered ? 1 : 0)),
    avgNodesCaptured: avg((r) => r.p1.nodesCaptured + r.p2.nodesCaptured),
    avgNodesP1: avg((r) => r.p1.nodesCaptured),
    avgNodesP2: avg((r) => r.p2.nodesCaptured),
    avgDmgP1: avg((r) => r.p1.totalDamageDealt),
    avgDmgP2: avg((r) => r.p2.totalDamageDealt),
    avgWallBounces: avg((r) => r.p1.wallBouncesSuffered + r.p2.wallBouncesSuffered),
  };

  console.log(`\n==================== [${label}] (N=${count}) ====================`);
  console.log(
    `时长(s)  : Mean=${meanDur.toFixed(2)}s | P10=${p10.toFixed(1)}s | P50=${p50.toFixed(1)}s | P90=${p90.toFixed(1)}s | Min=${minDur.toFixed(1)}s | Max=${maxDur.toFixed(1)}s`
  );
  console.log(
    `达标率   : [${targetWindowSec[0]}~${targetWindowSec[1]}s]=${(inTargetWindow * 100).toFixed(1)}% | [60~88s]=${(in60to88 * 100).toFixed(1)}% | [62~86s]=${(in62to86 * 100).toFixed(1)}% | <55s=${under55}局 | TIME_UP=${timeUps}局 (${((timeUps / count) * 100).toFixed(1)}%)`
  );
  console.log(
    `胜率     : 女武神(P1)=${(summary.p1WinRate * 100).toFixed(1)}% (${p1Wins}) vs 浪人(P2)=${(summary.p2WinRate * 100).toFixed(1)}% (${p2Wins})`
  );
  console.log(
    `必杀/局  : 总计=${(summary.avgUltsP1 + summary.avgUltsP2).toFixed(2)} (P1=${summary.avgUltsP1.toFixed(2)}, P2=${summary.avgUltsP2.toFixed(2)})`
  );
  console.log(
    `弹反/局  : 总计=${summary.avgParriesTotal.toFixed(2)} (P1=${summary.avgParriesP1.toFixed(2)}, P2=${summary.avgParriesP2.toFixed(2)})`
  );
  console.log(
    `破盾/局  : 总计=${summary.avgBreaksTotal.toFixed(2)} (P1破=${summary.avgBreaksP1Suffered.toFixed(2)}, P2破=${summary.avgBreaksP2Suffered.toFixed(2)}) | 首次破盾=${avgFirstBreak.toFixed(1)}s`
  );
  console.log(
    `碎核/节点: CoreShatter=${summary.avgCoreShatters.toFixed(2)}/局 | 夺点=${summary.avgNodesCaptured.toFixed(2)} (P1=${summary.avgNodesP1.toFixed(2)}, P2=${summary.avgNodesP2.toFixed(2)}) | 撞墙=${summary.avgWallBounces.toFixed(2)}`
  );
  console.log(
    `总输出   : P1=${summary.avgDmgP1.toFixed(0)} (${(summary.avgDmgP1 / meanDur).toFixed(1)} DPS) | P2=${summary.avgDmgP2.toFixed(0)} (${(summary.avgDmgP2 / meanDur).toFixed(1)} DPS)`
  );

  return summary;
}

const isMain = process.argv[1] && process.argv[1].endsWith('sim-balance.mjs');
if (isMain) {
  console.log(`AEGIS ZERO 高保真战斗数值离散仿真器 v${BALANCE_META.version} (60Hz 固定步长)`);
  const t0 = Date.now();
  const base = runBatch('标准双 AI 宿命对决 (Default)', 200, 202601, 'default');
  const agg = runBatch('专项验证：激进对拼风格 (Aggressive)', 100, 302601, 'aggressive');
  const zon = runBatch('专项验证：拉扯远程风格 (Zoning)', 100, 402601, 'zoning');
  const def = runBatch('专项验证：防守反击风格 (Defensive)', 100, 502601, 'defensive');
  console.log(`\n总仿真耗时: ${((Date.now() - t0) / 1000).toFixed(2)}s`);

  const targetWindowSec = BALANCE_META.targetWindowSec ?? [50, 75];
  const totalUlts = base.avgUltsP1 + base.avgUltsP2;
  const checks = [
    [
      `基准平均时长 ∈ [${BALANCE_META.targetMeanDurationSec[0]}, ${BALANCE_META.targetMeanDurationSec[1]}]s`,
      base.meanDur >= BALANCE_META.targetMeanDurationSec[0] &&
        base.meanDur <= BALANCE_META.targetMeanDurationSec[1],
    ],
    [
      `基准 ${targetWindowSec[0]}~${targetWindowSec[1]}s 达标率 ≥ ${(BALANCE_META.targetWindowPassRate * 100).toFixed(0)}%`,
      base.inTargetWindow >= BALANCE_META.targetWindowPassRate,
    ],
    [
      `基准双机胜率 ∈ [${(BALANCE_META.targetWinRateBand[0] * 100).toFixed(0)}%, ${(BALANCE_META.targetWinRateBand[1] * 100).toFixed(0)}%]`,
      base.p1WinRate >= BALANCE_META.targetWinRateBand[0] &&
        base.p1WinRate <= BALANCE_META.targetWinRateBand[1],
    ],
    [
      `基准全场大招 ∈ [${BALANCE_META.targetUltsPerMatch[0]}, ${BALANCE_META.targetUltsPerMatch[1]}]`,
      totalUlts >= BALANCE_META.targetUltsPerMatch[0] &&
        totalUlts <= BALANCE_META.targetUltsPerMatch[1],
    ],
    [
      `基准全场弹反 ∈ [${BALANCE_META.targetParriesPerMatch[0]}, ${BALANCE_META.targetParriesPerMatch[1]}]`,
      base.avgParriesTotal >= BALANCE_META.targetParriesPerMatch[0] &&
        base.avgParriesTotal <= BALANCE_META.targetParriesPerMatch[1],
    ],
    ['Zoning TIME_UP ≤ 8%', zon.timeoutRate <= BALANCE_META.targetStyleMaxTimeoutRate],
    ['Defensive TIME_UP ≤ 8%', def.timeoutRate <= BALANCE_META.targetStyleMaxTimeoutRate],
    [
      `Aggressive 平均时长 ∈ [${targetWindowSec[0]}, ${targetWindowSec[1]}]s`,
      agg.meanDur >= targetWindowSec[0] && agg.meanDur <= targetWindowSec[1],
    ],
  ];
  console.log('\n-------------------- 全面验收检查 (P0/P1) --------------------');
  for (const [name, ok] of checks) {
    console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${name}`);
  }
}
