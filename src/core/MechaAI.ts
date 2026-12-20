/**
 * IRON CLASH // 赛博楼顶机甲对拳 — 95% 贴身功夫对拳全自动 Utility AI (`src/core/MechaAI.ts`)
 *
 * 彻底废除远程风筝与水晶抢点逻辑，将 100% 战术权重集中在楼顶停机坪贴身武术格斗：
 * - 紧凑格斗距离 (2.2 ~ 4.8m) 刺拳/勾拳/上勾拳连段、旋风飞踢、凌空下砸与硬派交叉格挡
 * - 双方同帧挥拳/贴身迎拳自然触发双拳角力 (fist_clash) 与闪身弹反反击 (parry_counter)
 * - 被轰飞犁地滑行结束后立刻低伏冲刺杀回近身对拳
 * - 必杀槽满时施放参考片同款单拳蓄能超音速爆裂直拳 (ult_startup -> ult_active)
 */

import { AI_CONFIG, COMBAT_RULES_CONFIG } from '../config/balance';
import type { AiTacticalState, MatchSlot } from '../types/game';
import {
  dist2D,
  normalize2D,
  type AIActionDispatcher,
  type AIWorldContext,
  type DefenseMode,
  type MechaRuntime,
  type ThreatInfo,
} from './BattleTypes';

export type KungFuSubAction =
  | 'NONE'
  | 'SPIN_KICK'
  | 'AERIAL_SLAM'
  | 'FIST_CLASH'
  | 'SKID_KNOCKBACK'
  | 'ULT_TELEGRAPH';

export interface KungFuUnitSnapshot {
  readonly subAction: KungFuSubAction;
  readonly subElapsed: number;
  readonly subDuration: number;
  readonly spinKickCd: number;
  readonly aerialSlamCd: number;
  readonly airHeight: number;
  readonly hitResolved: boolean;
  readonly threatId: number;
}

export interface KungFuWorldContext extends AIWorldContext {
  readonly arenaRadius: number;
  readonly fistClashReady: boolean;
  getUnitKungFu(slot: MatchSlot): KungFuUnitSnapshot;
}

export interface KungFuActionDispatcher extends AIActionDispatcher {
  startSpinKick(m: MechaRuntime, opp: MechaRuntime): boolean;
  startAerialSlam(m: MechaRuntime, opp: MechaRuntime): boolean;
  startFistClash(m: MechaRuntime, opp: MechaRuntime): boolean;
}

function isUnitBusyInKungFu(m: MechaRuntime, ctx: KungFuWorldContext): boolean {
  return ctx.getUnitKungFu(m.slot).subAction !== 'NONE';
}

/** 扫描针对 `m` 的近身功夫招式与爆拳大招威胁，估算预计命中时间 (TTI) */
export function scanActiveThreats(
  m: MechaRuntime,
  opp: MechaRuntime,
  ctx: KungFuWorldContext,
): ThreatInfo[] {
  const threats: ThreatInfo[] = [];
  const dist = dist2D(m.x, m.z, opp.x, opp.z);
  const oppKf = ctx.getUnitKungFu(opp.slot);

  // 1. 终极蓄力爆拳威胁
  if (
    (opp.action === 'ULTIMATE_FREEZE' || opp.action === 'ULTIMATE_ACTIVE') &&
    opp.actionMeta?.kind === 'ULTIMATE'
  ) {
    const ultHitAt = opp.skills.ultimate.hitAtSec;
    const tti =
      opp.action === 'ULTIMATE_FREEZE'
        ? opp.actionTimer + Math.max(0.18, ultHitAt * 0.72)
        : Math.max(0.04, ultHitAt - opp.actionMeta.activeElapsed);
    threats.push({
      category: 'ultimate',
      id: opp.actionMeta.threatId,
      tti,
      fromX: opp.x,
      fromZ: opp.z,
      priority: 4,
    });
  }

  // 2. 主动进攻技 2（凌空下砸 / 震地崩砸 / 跃空旋刃坠）
  if (oppKf.subAction === 'AERIAL_SLAM' && !oppKf.hitResolved) {
    const slamSkill = opp.skills.offense[1];
    const impactTime = slamSkill.hitAtSec;
    if (dist <= slamSkill.rangeMax + 0.6) {
      threats.push({
        category: 'heavyCannon',
        id: oppKf.threatId,
        tti: Math.max(0.02, impactTime - oppKf.subElapsed),
        fromX: opp.x,
        fromZ: opp.z,
        priority: 3,
      });
    }
  }

  // 3. 主动进攻技 1（旋风飞踢 / 铁山靠冲撞 / 回旋双剪脚）
  if (oppKf.subAction === 'SPIN_KICK' && !oppKf.hitResolved) {
    const spinSkill = opp.skills.offense[0];
    const impactTime = spinSkill.hitAtSec;
    if (dist <= spinSkill.rangeMax + 1.8) {
      threats.push({
        category: 'melee',
        id: oppKf.threatId,
        tti: Math.max(0.01, impactTime - oppKf.subElapsed),
        fromX: opp.x,
        fromZ: opp.z,
        priority: 2,
      });
    }
  }

  // 4. 贴身连拳 (melee1/2/3) 与突进重拳 (dash_attack)
  if (
    opp.action === 'MELEE' &&
    opp.actionMeta?.kind === 'MELEE' &&
    !opp.actionMeta.hitResolved
  ) {
    const step = opp.actionMeta.step;
    if (dist <= step.range + step.lungeDistance + 1.2) {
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
  if (
    opp.action === 'DASH_ATTACK' &&
    opp.actionMeta?.kind === 'DASH_ATTACK' &&
    !opp.actionMeta.hitResolved
  ) {
    const da = opp.actionMeta.da;
    if (dist <= da.range + da.lungeDistance + 1.2) {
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

  return threats;
}

function executeDefenseChoice(
  m: MechaRuntime,
  opp: MechaRuntime,
  mode: DefenseMode,
  threat: ThreatInfo,
  ctx: KungFuWorldContext,
  actions: KungFuActionDispatcher,
): boolean {
  m.aiState = 'REACTIVE_DEFENSE';
  if (mode === 'dodge') {
    const toThreat = normalize2D(threat.fromX - m.x, threat.fromZ - m.z);
    const sideSign = ctx.rng() < 0.5 ? 1 : -1;
    // 功夫侧滑步闪避：绕到对手侧面 2.5~4m 保持贴身距离，绝不逃远，并高概率接突进反拳！
    const dx = -toThreat.z * sideSign * 0.92 + toThreat.x * 0.24;
    const dz = toThreat.x * sideSign * 0.92 + toThreat.z * 0.24;
    const followUp = dist2D(m.x, m.z, opp.x, opp.z) <= 6.8 && ctx.rng() < 0.56;
    return actions.startDash(m, dx, dz, followUp);
  }
  return actions.startGuard(m, opp, mode === 'parry');
}

/**
 * 贴身功夫防御与双拳角力响应调度（60Hz 每帧调用）
 */
export function updateReactiveDefense(
  m: MechaRuntime,
  opp: MechaRuntime,
  ctx: KungFuWorldContext,
  actions: KungFuActionDispatcher,
): boolean {
  if (isUnitBusyInKungFu(m, ctx)) return false;
  const canActDefensively = m.action === 'IDLE';
  const threats = scanActiveThreats(m, opp, ctx);

    // 1. 已排入的掐点防御反应（读 m.def.aiProfile 提前量）
  if (m.pendingReaction) {
    const pr = m.pendingReaction;
    const activeMatch = threats.find((t) => t.id === pr.threatId);
    if (!activeMatch) {
      m.pendingReaction = null;
    } else if (ctx.matchClock >= pr.readyAt) {
      const leadTime =
        pr.mode === 'dodge'
          ? m.def.aiProfile.dodgeLeadTimeSec
          : m.def.aiProfile.parryLeadTimeSec;
      if (activeMatch.tti <= leadTime) {
        m.pendingReaction = null;
        if (canActDefensively) {
          executeDefenseChoice(m, opp, pr.mode, activeMatch, ctx, actions);
          return true;
        }
      }
    }
  }

  if (!canActDefensively || threats.length === 0) return false;

  threats.sort((a, b) => b.priority - a.priority || a.tti - b.tti);
  const threat = threats[0];

  // 单次威胁去重
  if (m.respondedThreatIds.has(threat.id)) return false;
  m.respondedThreatIds.add(threat.id);
  if (m.respondedThreatIds.size > 64) {
    const first = m.respondedThreatIds.values().next().value;
    if (first !== undefined) m.respondedThreatIds.delete(first);
  }

  // 2. 贴身挥拳迎击 -> 自然触发双拳死磕角力 (FIST CLASH, 单局约 2 次!)
  const dist = dist2D(m.x, m.z, opp.x, opp.z);
  if (
    threat.category === 'melee' &&
    ctx.fistClashReady &&
    dist <= 4.1 &&
    opp.action === 'MELEE' &&
    ctx.rng() < 0.44
  ) {
    if (actions.startFistClash(m, opp)) {
      return true;
    }
  }

  // 3. 功夫攻防交换概率门控（完全读取 m.def.aiProfile，零机甲名硬编码）
  const aiProf = m.def.aiProfile;
  let baseChance =
    threat.category === 'ultimate'
      ? aiProf.defenseBaseChance.ultimate
      : threat.category === 'heavyCannon'
      ? aiProf.defenseBaseChance.heavy
      : aiProf.defenseBaseChance.melee;
  const phase2Sense = m.phase2 ? 1.06 : 1.0;
  baseChance = Math.min(0.65, baseChance * m.seedDefense * phase2Sense);
  if (m.shieldRebootTimer > 0) {
    baseChance *= 0.85;
  }

  if (ctx.rng() > baseChance) return false;

  // 4. 三项防御权重：直接读取 m.def.aiProfile.defenseWeights
  let dodgeW = aiProf.defenseWeights.dodge;
  let parryW = threat.category === 'ultimate' ? 0 : aiProf.defenseWeights.parry;
  let guardW = aiProf.defenseWeights.guard;
  if (m.phase2 && parryW > 0) {
    parryW *= aiProf.phase2ParryWeightMult;
  }

  const canDodge =
    m.dashCd <= 0 && m.overheatTimer <= 0 && m.boost >= m.def.stats.dashBoostCost;
  const canParry =
    parryW > 0 &&
    m.parryInternalCd <= 0 &&
    m.boost >= COMBAT_RULES_CONFIG.perfectParry.minBoostToAttempt;
  const canGuard =
    m.boost >= COMBAT_RULES_CONFIG.activeGuard.minBoostToActivate &&
    !(COMBAT_RULES_CONFIG.activeGuard.disabledDuringShieldReboot && m.shieldBroken);

  if (!canDodge) dodgeW = 0;
  if (!canParry) {
    if (canGuard) guardW += parryW * 0.65;
    parryW = 0;
  }
  if (!canGuard) guardW = 0;

  const totalW = dodgeW + parryW + guardW;
  if (totalW <= 1e-4) return false;

  const roll = ctx.rng() * totalW;
  const mode: DefenseMode =
    roll < dodgeW ? 'dodge' : roll < dodgeW + parryW ? 'parry' : 'guard';

  const leadTime = mode === 'dodge' ? aiProf.dodgeLeadTimeSec : aiProf.parryLeadTimeSec;
  const reactionDelay = 0.095;
  const readyAt = ctx.matchClock + reactionDelay * 0.85;

  if (threat.tti <= leadTime + reactionDelay * 0.5) {
    if (threat.tti >= reactionDelay * 0.45) {
      executeDefenseChoice(m, opp, mode, threat, ctx, actions);
      return true;
    }
    return false;
  }

  m.pendingReaction = {
    threatId: threat.id,
    category: threat.category,
    mode,
    readyAt,
  };
  return false;
}

/**
 * 95% 贴身功夫对拳 Utility FSM（每 0.10s 评估一次）
 */
export function thinkAI(
  m: MechaRuntime,
  opp: MechaRuntime,
  ctx: KungFuWorldContext,
  actions: KungFuActionDispatcher,
): void {
  if (m.action !== 'IDLE' || isUnitBusyInKungFu(m, ctx)) return;

  const dist = dist2D(m.x, m.z, opp.x, opp.z);
  const toOpp = normalize2D(opp.x - m.x, opp.z - m.z);
  m.facingX = toOpp.x;
  m.facingZ = toOpp.z;

  const myKf = ctx.getUnitKungFu(m.slot);
  const oppKf = ctx.getUnitKungFu(opp.slot);
  const aiProf = m.def.aiProfile;
  const offense1 = m.skills.offense[0];
  const offense2 = m.skills.offense[1];
  const ultSkill = m.skills.ultimate;
  const oppVulnerable =
    opp.action === 'ARMOR_BREAK' || opp.action === 'PARRY_STAGGER';

  // 1. 终极必杀（消耗 100 能量，先进入 0.40s 预兆蓄势 -> 抵达 1.0 切入 1.15s 特写与爆发）
  const ultReady =
    m.ult >= ultSkill.energyCost &&
    m.ultAntiSyncLockTimer <= 0 &&
    oppKf.subAction !== 'FIST_CLASH' &&
    opp.action !== 'ULTIMATE_FREEZE' &&
    opp.invincibleTimer <= 0.15 &&
    dist <= ultSkill.rangeMax;

  if (ultReady) {
    const ultChance = oppVulnerable ? 0.92 : ctx.overdriveActive ? 0.82 : 0.68;
    if (ctx.rng() < ultChance) {
      m.aiState = 'BURST_EXECUTE';
      if (actions.startUltimate(m, opp)) return;
    }
  }

  // 2. 保持停机坪近身走位（严格读取 m.def.aiProfile.preferredRangeMin / Max）
  const distFromCenter = Math.hypot(m.x, m.z);
  const nearEdge = distFromCenter > ctx.arenaRadius - 2.6;
  const toCenter = nearEdge ? normalize2D(-m.x, -m.z) : { x: 0, z: 0 };

  if (dist > aiProf.preferredRangeMax) {
    // 被轰飞或拉开距离：立刻高速回切贴身！
    m.aiState = 'AGGRO_PRESSURE';
    const mx = toOpp.x * 0.90 + -toOpp.z * m.strafeSign * 0.34 + toCenter.x * 0.2;
    const mz = toOpp.z * 0.90 + toOpp.x * m.strafeSign * 0.34 + toCenter.z * 0.2;
    const norm = normalize2D(mx, mz);
    m.moveDirX = norm.x;
    m.moveDirZ = norm.z;

    // 停稳或远程追击时优先爆发低伏冲刺 (dash) 杀回近身！
    if (
      dist >= aiProf.preferredRangeMax + 0.6 &&
      m.dashCd <= 0 &&
      m.overheatTimer <= 0 &&
      m.boost >= m.def.stats.dashBoostCost &&
      ctx.rng() < aiProf.dashEngageChance
    ) {
      const followUp = dist <= 9.8 && ctx.rng() < aiProf.dashFollowUpChance;
      if (actions.startDash(m, toOpp.x, toOpp.z, followUp)) {
        actions.setAttackCadence(m, 0.72);
        return;
      }
    }

    // 中距突袭：主动进攻技 2（凌空下砸 / 震地崩砸 / 跃空旋刃坠）
    if (
      m.attackCadenceTimer <= 0 &&
      myKf.aerialSlamCd <= 0 &&
      dist >= Math.max(4.0, offense2.rangeMin) &&
      dist <= offense2.rangeMax + 1.4 &&
      ctx.rng() < 0.34
    ) {
      if (actions.startAerialSlam(m, opp)) return;
    }

    // 中近距突入：主动进攻技 1（旋风飞踢 / 铁山靠冲撞 / 回旋双剪脚）
    if (
      m.attackCadenceTimer <= 0 &&
      myKf.spinKickCd <= 0 &&
      dist <= offense1.rangeMax + 1.2 &&
      ctx.rng() < 0.42
    ) {
      if (actions.startSpinKick(m, opp)) return;
    }
    return;
  }

  // 紧凑格斗距离 (preferredRangeMin ~ preferredRangeMax)：拳击手游走步伐 + 贴身缠斗
  m.aiState = m.shieldRebootTimer > 0 && !ctx.overdriveActive ? 'ZONING_FOOTSIES' : 'AGGRO_PRESSURE';
  if (dist < aiProf.preferredRangeMin) {
    // 贴脸微撤半步留出出拳发力空间
    const mx = -toOpp.x * 0.45 + -toOpp.z * m.strafeSign * 0.88 + toCenter.x * 0.25;
    const mz = -toOpp.z * 0.45 + toOpp.x * m.strafeSign * 0.88 + toCenter.z * 0.25;
    const norm = normalize2D(mx, mz);
    m.moveDirX = norm.x;
    m.moveDirZ = norm.z;
  } else if (dist <= 3.5) {
    // 黄金贴身拳距：贴身环绕压迫
    const mx = toOpp.x * 0.28 + -toOpp.z * m.strafeSign * 0.94 + toCenter.x * 0.22;
    const mz = toOpp.z * 0.28 + toOpp.x * m.strafeSign * 0.94 + toCenter.z * 0.22;
    const norm = normalize2D(mx, mz);
    m.moveDirX = norm.x;
    m.moveDirZ = norm.z;
  } else {
    // 中近距：积极压进贴身拳距
    const mx = toOpp.x * 0.72 + -toOpp.z * m.strafeSign * 0.68 + toCenter.x * 0.18;
    const mz = toOpp.z * 0.72 + toOpp.x * m.strafeSign * 0.68 + toCenter.z * 0.18;
    const norm = normalize2D(mx, mz);
    m.moveDirX = norm.x;
    m.moveDirZ = norm.z;
  }

  const canInitiateAttack = m.attackCadenceTimer <= 0 || oppVulnerable;
  if (!canInitiateAttack) return;

  // 3. 贴身招式编排循环（读取双 OFFENSE 单调权重 + BASIC_COMBO）
  const roll = ctx.rng();
  const off2Thresh = offense2.aiWeight;
  const off1Thresh = Math.max(off2Thresh, offense1.aiWeight);

  // 3a. 主动进攻技 2（凌空下砸 / 震地崩砸 / 跃空旋刃坠）
  if (
    myKf.aerialSlamCd <= 0 &&
    dist >= Math.max(2.6, offense2.rangeMin) &&
    dist <= Math.min(6.4, offense2.rangeMax) &&
    !oppVulnerable &&
    roll < off2Thresh
  ) {
    if (actions.startAerialSlam(m, opp)) return;
  }

  // 3b. 主动进攻技 1（旋风飞踢 / 铁山靠冲撞 / 回旋双剪脚）
  if (
    myKf.spinKickCd <= 0 &&
    dist <= offense1.rangeMax + 0.2 &&
    roll < off1Thresh
  ) {
    if (actions.startSpinKick(m, opp)) return;
  }

  // 3c. 主力近身三段普攻 (BASIC_COMBO)
  if (m.meleeCd <= 0 && dist <= m.skills.basicCombo.rangeMax + 0.6) {
    if (actions.startMeleeStep(m, opp, 1)) return;
  }

  // 3d. 连拳冷却间隙：高速侧切滑步接冲刺派生拳（高机动机甲采用侧向疾步而非 180° 瞬移贴背，严守防眩晕）
  if (
    m.dashCd <= 0 &&
    m.overheatTimer <= 0 &&
    m.boost >= Math.max(42, m.def.stats.dashBoostCost + 8) &&
    ctx.rng() < 0.52
  ) {
    const sideSign = m.strafeSign;
    const dx = -toOpp.z * sideSign * 0.85 + toOpp.x * 0.45;
    const dz = toOpp.x * sideSign * 0.85 + toOpp.z * 0.45;
    if (actions.startDash(m, dx, dz, true)) {
      actions.setAttackCadence(m, 0.80);
      return;
    }
  }

  // 3e. 冷却中仍贴身：短促硬派架势微调防冷场
  if (
    ctx.timeSinceLastValidHit >= AI_CONFIG.antiStallTimeoutSec * 0.65 &&
    dist <= 5.4
  ) {
    m.meleeCd = 0;
    actions.startMeleeStep(m, opp, 1);
  }
}

/** 将 AI 战术态格式化为血条旁极简中文战术标签 */
export function getAiTacticalTag(m: MechaRuntime): string {
  if (m.action === 'KO') return '已击倒';
  if (m.action === 'ULTIMATE_FREEZE' || m.action === 'ULTIMATE_ACTIVE') {
    return '终极爆拳';
  }
  if (m.action === 'ARMOR_BREAK') return '破防硬直';

  const baseTag: Record<AiTacticalState, string> = {
    CONTEST_NODE: '正面角力',
    BURST_EXECUTE: '准备爆拳',
    REACTIVE_DEFENSE: '闪避反击',
    AGGRO_PRESSURE: '近身强攻',
    ZONING_FOOTSIES: '架势拉扯',
    SHIELD_RECOVERY: '防御架势',
  };
  const tag = baseTag[m.aiState];
  return m.phase2 ? `觉醒 · ${tag}` : tag;
}
