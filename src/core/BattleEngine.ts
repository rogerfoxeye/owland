/**
 * IRON CLASH // 赛博楼顶机甲对拳 — 60Hz 近身功夫格斗与物理引擎 (`src/core/BattleEngine.ts`)
 *
 * - 95% 纯粹贴身机甲功夫对拳：开放圆形停机坪 (有效半径 15.5m)，关闭屏障柱碰撞与中央水晶球抢点
 * - 完整武术招式循环：三连拳 (刺拳/重勾拳/爆裂上勾拳) · 旋风回旋飞踢 (spin_kick) · 凌空高跃下砸重拳 (aerial_slam)
 *   · 双拳死磕角力 (fist_clash) · 重击轰飞双脚犁地火星滑行 (skid_knockback) · 闪身弹反反击 (parry_counter)
 *   · 参考片 00:17 同款单拳蓄能超音速爆裂直拳 (ult_startup -> ult_active)
 * - 消费 `src/config/balance.ts` 血量/护盾/时长/Overdrive 基础配置，稳控 68~82s KO 决胜与 ~50/50 双机均衡胜率
 */

import * as THREE from 'three';
import { alignParryContact } from '../art/mechaFactory';
import {
  AI_CONFIG,
  ARENA_CONFIG,
  CAMERA_CONFIG,
  COMBAT_FEEL_CONFIG,
  COMBAT_RULES_CONFIG,
  MATCH_CONFIG,
  MECHA_CONFIGS,
  SPAWN_POSITIONS_BY_SLOT,
  type HitFeedbackSpec,
  type MechaAIPersonalityConfig,
  type MechaConfig,
} from '../config/balance';
import {
  DEFAULT_MATCHUP,
  MECHA_ORDER,
  getMechaDef,
  resolveMechaSkills,
} from '../config/mechas';
import { validateRegistries } from '../config/validator';
import type {
  ActionState,
  ArenaRenderState,
  BannerEvent,
  BannerType,
  BgmStage,
  CameraMode,
  CentralNodeRenderState,
  DirectorCameraFrameInput,
  HoloPillarRenderState,
  IArtContext,
  IMechaRig,
  MatchEndReason,
  MatchHudSnapshot,
  MatchPhase,
  MatchResult,
  MatchSlot,
  MatchupConfig,
  MechaHudState,
  MechaId,
  MechaMatchStats,
  MechaRenderState,
  PlaybackSpeed,
  PoseModifier,
  PosePrimitiveId,
  QualityLevel,
  ReadonlyVec3,
  SpectatorControls,
} from '../types/game';
import type { HitstopKey, VfxPresetId } from '../types/registry';
import {
  createMulberry32,
  dist2D,
  normalize2D,
  type MechaRuntime,
  type NodeRuntimeState,
  type PillarRuntimeState,
  type ProjectileRuntime,
  type RngFn,
} from './BattleTypes';
import { DirectorCamera } from './DirectorCamera';
import {
  getAiTacticalTag,
  thinkAI,
  updateReactiveDefense,
  type KungFuActionDispatcher,
  type KungFuSubAction,
  type KungFuUnitSnapshot,
  type KungFuWorldContext,
} from './MechaAI';

const FRONT_GUARD_COS = Math.cos(
  ((COMBAT_RULES_CONFIG.activeGuard.frontArcDeg * 0.5) * Math.PI) / 180,
);
const MAX_FRAME_DT = 0.05;
const MAX_SUBSTEPS_PER_FRAME = 5;

/** 开放赛博楼顶圆形停机坪战斗有效半径 (m) */
const HELIPAD_RADIUS = 15.5;
const HELIPAD_SPAWN_X = 5.2;

const SPARK_ORANGE_GOLD = 0xff9e2a;
const SPARK_HOT_GOLD = 0xffb844;
const AIR_SHOCK_WHITE = 0xeef5ff;

/** 爆拳必杀释放前预兆持续时长 (s) 与取消/接力冷却 */
export const ULT_RECOVERY_SEC = 0.40;
const ULT_TELEGRAPH_DURATION = 0.40;
const ULT_TELEGRAPH_BREAK_RETRY_CD = 0.85;

/** v7.3 必杀定格背景主视觉扩展契约（零修改 src/types/game.ts 保持向后兼容） */
interface UltBackdropVfxExt {
  spawnUltChargeBackdrop?(
    pos: ReadonlyVec3,
    yaw: number,
    mechaId: MechaId,
    accentHex: number,
    durationSec?: number,
  ): void;
  update(scaledDt: number, backdropDt?: number): void;
}
const ULT_TELEGRAPH_RELAY_CD = 0.60;

/** 残影防糊脸最小间距 (m) 与最小触发间隔 (s) */
const AFTERIMAGE_MIN_SPACING = 1.45;
const AFTERIMAGE_MIN_INTERVAL = 0.055;

/** 普通举盾攒能内置节流 (s)，防止多段连击刷满必杀槽 */
const GUARD_ENERGY_COOLDOWN_SEC = 3.2;

function lerpAngleShortest(a: number, b: number, t: number): number {
  let diff = (b - a) % (Math.PI * 2);
  if (diff > Math.PI) diff -= Math.PI * 2;
  if (diff < -Math.PI) diff += Math.PI * 2;
  return a + diff * t;
}

interface KungFuExt {
  subAction: KungFuSubAction;
  subTimer: number;
  subDuration: number;
  subElapsed: number;
  airHeight: number;
  fistChargeGlow: number;
  spinKickCd: number;
  aerialSlamCd: number;
  hitResolved: boolean;
  multiHitCursor: number;
  swingSfxPlayed: boolean;
  threatId: number;
  // 普通举盾攒能节流与单次架势标记
  guardEnergyCd: number;
  guardEnergyGrantedThisStance: boolean;
  // 凌空下砸轨迹起点与锁定落点
  startX: number;
  startZ: number;
  targetX: number;
  targetZ: number;
  // 双脚犁地火星滑行物理
  skidDirX: number;
  skidDirZ: number;
  skidTotalDist: number;
  skidPrevFrac: number;
  skidSparkTimer: number;
  skidScorchTimer: number;
  skidPower: number;
  skidAutoDashAfter: boolean;
  skidKnockdown: boolean;
  // v4.3 Hold-Then-Snap 白块滞留 & 重创徽记字段
  hpDelayHoldTimer: number;
  lastDamageSeq: number;
  lastDamageAmount: number;
  lastDamageTier: 'light' | 'heavy' | 'break' | 'ult';
  lastDamageTag: string | undefined;
  // 双拳角力连续火花
  clashSparkTimer: number;
  clashResolved: boolean;
  // 爆拳预兆 & 就绪提示音
  ultTelegraphElapsed: number;
  ultReadySoundPlayed: boolean;
  // 终极蓄力爆拳状态
  ultHitLanded: boolean;
  ultSonicCount: number;
  ultBlitzFlashes: number;
  ultChargeSparkTimer: number;
  // 残影间距防糊脸追踪
  lastAfterimageX: number;
  lastAfterimageZ: number;
  lastAfterimageTime: number;
  // 渲染帧插值上一步物理快照 (alpha = simAccumulator / fixedDt)
  prevX: number;
  prevY: number;
  prevZ: number;
  prevYaw: number;
  prevAirHeight: number;
}

interface DamageParams {
  readonly baseDamage: number;
  readonly shieldMultiplier?: number;
  readonly shieldPierceRatio?: number;
  readonly knockback?: number;
  readonly hitstun?: number;
  readonly isHeavyKnockdown?: boolean;
  readonly triggerSkid?: boolean;
  readonly skidDuration?: number;
  readonly skidPower?: number;
  readonly isUltimate?: boolean;
  readonly isWallOrBurn?: boolean;
  readonly bypassesShield?: boolean;
  readonly sourceType?: 'melee' | 'ranged' | 'heavy' | 'ultimate' | 'parryCounter' | 'env';
  readonly attackOriginX?: number;
  readonly attackOriginZ?: number;
  readonly impactY?: number;
  readonly hitstopFrames?: number;
  readonly hitstopSec?: number;
  readonly hitstopKey?: HitstopKey;
  readonly slowMoScale?: number;
  readonly slowMoDurationSec?: number;
  readonly shakeAmplitudeOverride?: number;
  readonly shakeDurationOverrideSec?: number;
  readonly allowCrit?: boolean;
  readonly guardDamageReductionOverride?: number;
  readonly energyGainOverride?: number;
  readonly suppressShake?: boolean;
}

type DamageOutcome = 'DEAD' | 'EVADED' | 'PARRIED' | 'CORE_SHATTER' | 'ARMOR_BREAK' | 'GUARDED' | 'HIT';

/** v6.0 在线养成全属性战斗倍率（离线未传入时恒为 1.0，零行为漂移） */
export interface OnlineCombatModifiers {
  readonly hpMult?: number;
  readonly shieldMult?: number;
  readonly damageMult?: number;
  readonly skillMult?: number;
  readonly moveSpeedMult?: number;
  readonly energyRegenBonus?: number;
  readonly critBonus?: number;
}

/** v6.0 在线对局上下文（可选；离线直进模式为 null） */
export interface OnlineCombatContext {
  readonly p1Modifiers?: OnlineCombatModifiers | null;
  readonly p2Modifiers?: OnlineCombatModifiers | null;
  readonly seed?: number;
  readonly isRoomDuel?: boolean;
  readonly onMatchEnd?: (result: MatchResult) => void;
}

export class BattleEngine implements SpectatorControls {
  private readonly art: IArtContext;
  private readonly directorCam: DirectorCamera;

  private phase: MatchPhase = 'title';
  private matchNumber = 0;
  private currentSeed = 1;
  private rng: RngFn = createMulberry32(1);

  // 全局控制状态
  private isPaused = false;
  private playbackSpeed: PlaybackSpeed = 1.0;

  // 时钟与电影演出时间缩放
  private simAccumulator = 0;
  private matchClock = 0;
  private introElapsed = 0;
  private introLanded = false;
  private ultFreezeTimer = 0;
  private ultDimIntensity = 0;
  private isUltCinematicCharge = false;
  private ultCasterSlot: MatchSlot | null = null;
  private ultCasterId: MechaId | null = null;
  private ultMoveName: string | null = null;
  private ultVacuumTriggered = false;
  private hitstopTimer = 0;
  private slowMoTimer = 0;
  private slowMoScale = 1.0;
  private koSlowMoElapsed = 0;
  private koExplosionStage = 0;
  private koWinnerSettled = false;
  private koWinnerSlot: MatchSlot | null = null;
  private koLoserSlot: MatchSlot | null = null;
  private readonly phase2SteamTimers: Record<MatchSlot, number> = {
    p1: 0.65,
    p2: 0.75,
  };

  // 自动开战 / 自动续播倒计时
  private autoStartCountdown: number | null = MATCH_CONFIG.autoStartIdleTimeout;
  private autoRematchCountdown: number | null = null;
  private pendingRoomCheers: Array<{ slot: MatchSlot; energyGain?: number; healPct?: number }> = [];

  // 当前双机对阵配置（支持任意两机、对调与镜像战）
  private matchup: MatchupConfig = { ...DEFAULT_MATCHUP };

  // 楼顶停机坪运行态（开放无柱无水晶）
  private overdriveActive = false;
  private overdriveIntensity = 0;
  private currentArenaRadius = HELIPAD_RADIUS;
  private timeSinceLastValidHit = 0;
  private nextThreatId = 1;
  private lastAttackerSlot: MatchSlot | null = null;
  private lastAttacker: MechaId | null = null;
  private currentBgmStage: BgmStage = 'normal';
  private wallBurnSparkTimer = 0;
  // The physics callback discards the attack metadata before either rig draws its reaction.
  private parryContact: {
    defenderSlot: MatchSlot;
    guardHand: 'leftHand';
    incomingHand: 'leftHand' | 'rightHand' | null;
    emitted: boolean;
    releaseElapsed: number;
  } | null = null;
  private simStepParity = 0;

  // 功夫高潮节拍冷却（控制双拳角力 ~2 次/局）
  private fistClashCooldown = 11.0;
  private fistClashCount = 0;

  // 实体与功夫扩展态（全部按 MatchSlot='p1'|'p2' 索引，镜像战零碰撞）
  private p1!: MechaRuntime;
  private p2!: MechaRuntime;
  private readonly kungFu: Record<MatchSlot, KungFuExt> = {
    p1: this.createInitialKungFuExt(),
    p2: this.createInitialKungFuExt(),
  };
  private pillars: [PillarRuntimeState, PillarRuntimeState] = this.createDissolvedPillars();
  private nodeState: NodeRuntimeState = this.createDisabledNodeState();
  private readonly emptyProjectiles: readonly ProjectileRuntime[] = [];

  // 横幅与结算
  private bannerIdSeq = 1;
  private activeBanner: BannerEvent | null = null;
  private matchResult: MatchResult | null = null;

  // v6.0 可选在线全属性养成上下文（离线模式恒为 null，保证零回归）
  private onlineCombatCtx: OnlineCombatContext | null = null;
  private matchEndCallbackFired = false;

  // FPS 平滑采样
  private fpsSmoothed = 60;

  // 复用临时向量（热循环零 GC）
  private readonly tmpBladeBase = new THREE.Vector3();
  private readonly tmpBladeTip = new THREE.Vector3();
  private readonly tmpRightHand = new THREE.Vector3();
  private readonly tmpChest = new THREE.Vector3();
  private readonly tmpTargetPos = new THREE.Vector3();
  private readonly tmpDir = new THREE.Vector3();
  private readonly tmpShakeDir = new THREE.Vector3();
  private readonly tmpPosA = new THREE.Vector3();
  private readonly tmpPosB = new THREE.Vector3();

  // AI 动作派发适配器
  private readonly aiDispatcher: KungFuActionDispatcher;

  constructor(
    art: IArtContext,
    directorCam: DirectorCamera,
    matchup: MatchupConfig = DEFAULT_MATCHUP,
  ) {
    validateRegistries();
    getMechaDef(matchup.p1);
    getMechaDef(matchup.p2);
    this.art = art;
    this.directorCam = directorCam;
    this.matchup = { p1: matchup.p1, p2: matchup.p2 };

    this.aiDispatcher = {
      startDash: (m, dx, dz, followUp = false) => this.startDash(m, dx, dz, followUp),
      startMeleeStep: (m, opp, step) => this.startMeleeStep(m, opp, step),
      startRangedLight: () => false,
      startHeavyCannon: () => false,
      startGuard: (m, opp, attemptParry) => this.startGuard(m, opp, attemptParry),
      startUltimate: (m, opp) => this.startUltimate(m, opp),
      setAttackCadence: (m, scale = 1.0) => this.setAttackCadence(m, scale),
      startSpinKick: (m, opp) => this.startSpinKick(m, opp),
      startAerialSlam: (m, opp) => this.startAerialSlam(m, opp),
      startFistClash: (m, opp) => this.startFistClash(m, opp),
    };

    this.setupShowcaseTitleState();
  }

  // ============================================================================
  // 公共控制接口 (SpectatorControls)
  // ============================================================================

  public setMatchup(matchup: MatchupConfig): void {
    validateRegistries();
    getMechaDef(matchup.p1);
    getMechaDef(matchup.p2);
    this.art.audio.unlock();
    this.art.audio.playSfx('ui_click', 0.7);
    this.matchup = { p1: matchup.p1, p2: matchup.p2 };
    this.art.setMatchup?.(this.matchup);
    this.beginNewMatch();
  }

  public getMatchup(): MatchupConfig {
    return this.matchup;
  }

  /** v6.0 设置可选在线对局全属性加成与完局回调（传 null 恢复离线 1.0x 纯净模式） */
  public setOnlineCombatContext(ctx: OnlineCombatContext | null): void {
    this.onlineCombatCtx = ctx;
    if (!ctx?.isRoomDuel) {
      this.pendingRoomCheers = [];
    }
    if (ctx?.isRoomDuel) {
      this.playbackSpeed = 1.0;
      this.isPaused = false;
      this.autoStartCountdown = null;
      this.autoRematchCountdown = null;
    }
  }

  /** v6.1 观战加油应援增益（仅在战斗进行中且目标存活时生效，开场空降期自动排队待开战瞬间释放） */
  public applyCheerBoost(
    slot: MatchSlot,
    opts?: { energyGain?: number; healPct?: number },
  ): boolean {
    if (this.phase === 'intro') {
      this.pendingRoomCheers.push({ slot, energyGain: opts?.energyGain, healPct: opts?.healPct });
      return true;
    }
    if ((this.phase !== 'fighting' && this.phase !== 'overdrive') || !this.p1 || !this.p2) {
      return false;
    }
    const m = this.getMechaBySlot(slot);
    if (!m || m.hp <= 0) {
      return false;
    }
    const energyGain =
      opts?.energyGain !== undefined && Number.isFinite(opts.energyGain)
        ? Math.max(0, opts.energyGain)
        : 8;
    const healPct =
      opts?.healPct !== undefined && Number.isFinite(opts.healPct)
        ? Math.max(0, opts.healPct)
        : 0.015;

    const maxUlt = Math.max(COMBAT_RULES_CONFIG.ultimate.max, m.skills.ultimate.energyCost);
    m.ult = Math.min(maxUlt, m.ult + energyGain);
    this.checkUltReadyChime(m);

    const healAmt = Math.round(m.cfg.maxHp * healPct);
    m.hp = Math.min(m.cfg.maxHp, m.hp + healAmt);
    m.hpDelayedRatio = Math.max(m.hpDelayedRatio, m.hp / Math.max(1, m.cfg.maxHp));

    // 金色应援光环 + 机体主色地面波纹 + 跃升星火反馈
    const accentHex = this.getAccentHex(m);
    const cheerGoldHex = 0xfbbf24;
    const airY = this.kungFu[slot]?.airHeight ?? 0;
    this.tmpPosA.set(m.x, 0.22, m.z);
    this.art.vfx.spawnShockwave(this.tmpPosA, cheerGoldHex, 5.4, 0.46);
    this.art.arena.triggerFloorImpact(m.x, m.z, accentHex, 0.9);
    this.tmpPosB.set(m.x, 1.9 + airY, m.z);
    this.tmpDir.set(0, 1, 0);
    this.art.vfx.spawnHitSparks(this.tmpPosB, this.tmpDir, cheerGoldHex, 18, 0.95);
    this.art.audio.playSfx('node_captured', 0.65);
    return true;
  }

  /** v6.0 在线机库 3D 预览：实时在雨夜楼顶展示选定机甲，禁止自动倒计时开战 */
  public enterHangarPreview(mechaId: MechaId, opponentId?: MechaId): void {
    validateRegistries();
    getMechaDef(mechaId);
    const nextP2 =
      opponentId && opponentId !== mechaId
        ? opponentId
        : this.matchup.p2 !== mechaId
        ? this.matchup.p2
        : MECHA_ORDER.find((id) => id !== mechaId) ?? MECHA_ORDER[1] ?? mechaId;
    getMechaDef(nextP2);
    this.matchup = { p1: mechaId, p2: nextP2 };
    this.art.setMatchup?.(this.matchup);
    this.setupShowcaseTitleState();
    this.autoStartCountdown = null;
    this.autoRematchCountdown = null;
  }

  private getOnlineSlotModifiers(slot: MatchSlot): OnlineCombatModifiers | null {
    if (!this.onlineCombatCtx) return null;
    return slot === 'p1'
      ? (this.onlineCombatCtx.p1Modifiers ?? null)
      : (this.onlineCombatCtx.p2Modifiers ?? null);
  }

  public startDuel(): void {
    if (this.onlineCombatCtx?.isRoomDuel) return;
    this.art.audio.unlock();
    this.art.audio.playSfx('ui_click', 0.8);
    this.beginNewMatch();
  }

  public restartDuel(): void {
    if (this.onlineCombatCtx?.isRoomDuel) return;
    this.art.audio.unlock();
    this.art.audio.playSfx('ui_click', 0.8);
    this.beginNewMatch();
  }

  public togglePause(): void {
    if (this.onlineCombatCtx?.isRoomDuel) return;
    if (this.phase === 'title' || this.phase === 'result') return;
    this.art.audio.unlock();
    this.isPaused = !this.isPaused;
    this.art.audio.playSfx('ui_click', 0.6);
  }

  public setCameraMode(mode: CameraMode): void {
    this.art.audio.unlock();
    this.directorCam.setMode(mode);
    this.art.audio.playSfx('ui_click', 0.55);
  }

  public setPlaybackSpeed(speed: PlaybackSpeed): void {
    if (this.onlineCombatCtx?.isRoomDuel) {
      this.playbackSpeed = 1.0;
      return;
    }
    this.art.audio.unlock();
    this.playbackSpeed = speed;
    this.art.audio.playSfx('ui_click', 0.55);
  }

  public setQuality(quality: QualityLevel): void {
    this.art.audio.unlock();
    this.art.pipeline.setQuality(quality);
    this.art.audio.playSfx('ui_click', 0.55);
  }

  public setReducedFlash(enabled: boolean): void {
    this.art.pipeline.setReducedFlash?.(enabled);
    this.directorCam.setReducedFlash(enabled);
  }

  public isReducedFlash(): boolean {
    return this.art.pipeline.isReducedFlash?.() ?? false;
  }

  public toggleMute(): void {
    this.art.audio.unlock();
    const nextMuted = !this.art.audio.isMuted();
    this.art.audio.setMuted(nextMuted);
    if (!nextMuted) {
      this.art.audio.playSfx('ui_click', 0.6);
    }
  }

  public cancelAutoCountdown(): void {
    if (this.phase === 'title') {
      this.autoStartCountdown = null;
    } else if (this.phase === 'result') {
      this.autoRematchCountdown = null;
    }
  }

  public getPlaybackSpeed(): PlaybackSpeed {
    return this.playbackSpeed;
  }

  public getPhase(): MatchPhase {
    return this.phase;
  }

  // ============================================================================
  // 初始化与重置（开放停机坪无柱无水晶）
  // ============================================================================

  private createInitialKungFuExt(): KungFuExt {
    return {
      subAction: 'NONE',
      subTimer: 0,
      subDuration: 0,
      subElapsed: 0,
      airHeight: 0,
      fistChargeGlow: 0,
      spinKickCd: 1.8,
      aerialSlamCd: 5.5,
      hitResolved: false,
      multiHitCursor: 0,
      swingSfxPlayed: false,
      threatId: 0,
      guardEnergyCd: 0,
      guardEnergyGrantedThisStance: false,
      startX: 0,
      startZ: 0,
      targetX: 0,
      targetZ: 0,
      skidDirX: 1,
      skidDirZ: 0,
      skidTotalDist: 0,
      skidPrevFrac: 0,
      skidSparkTimer: 0,
      skidScorchTimer: 0,
      skidPower: 2.8,
      skidAutoDashAfter: false,
      skidKnockdown: false,
      hpDelayHoldTimer: 0,
      lastDamageSeq: 0,
      lastDamageAmount: 0,
      lastDamageTier: 'light',
      lastDamageTag: undefined,
      clashSparkTimer: 0,
      clashResolved: false,
      ultTelegraphElapsed: 0,
      ultReadySoundPlayed: false,
      ultHitLanded: false,
      ultSonicCount: 0,
      ultBlitzFlashes: 0,
      ultChargeSparkTimer: 0,
      lastAfterimageX: 9999,
      lastAfterimageZ: 9999,
      lastAfterimageTime: -99,
      prevX: 0,
      prevY: 0,
      prevZ: 0,
      prevYaw: 0,
      prevAirHeight: 0,
    };
  }

  private getMechaBySlot(slot: MatchSlot): MechaRuntime {
    return slot === 'p1' ? this.p1 : this.p2;
  }

  private getOtherSlot(slot: MatchSlot): MatchSlot {
    return slot === 'p1' ? 'p2' : 'p1';
  }

  private getRig(slot: MatchSlot): IMechaRig {
    const legacyKey = slot === 'p1' ? 'valkyrie' : 'ronin';
    const unit = slot === 'p1' ? this.p1 : this.p2;
    return this.art.rigs[slot] ?? this.art.rigs[unit.id] ?? this.art.rigs[legacyKey];
  }

  /** 兼容 Phase 1 Track C 接入前后的 VFX / Audio 通道键（Track C 落地后自动切换为 'p1'|'p2'） */
  private getSlotChannel(slot: MatchSlot): MatchSlot | string {
    return this.art.rigs.p1 ? slot : slot === 'p1' ? 'valkyrie' : 'ronin';
  }

  private getAccentHex(m: MechaRuntime): number {
    return m.def.palette.fistGlow.activeHex;
  }

  private emitSkillStrikeVfx(
    preset: VfxPresetId,
    attacker: MechaRuntime,
    target: MechaRuntime,
    originY: number,
    scale = 1.0,
    offsetForward = 1.1,
    verticalTilt = 0.08,
  ): void {
    if (!this.art.vfx.spawnSkillVfx) return;
    const targetKf = this.kungFu[target.slot];
    const dir = normalize2D(target.x - attacker.x, target.z - attacker.z);
    this.tmpPosA.set(
      attacker.x + attacker.facingX * offsetForward,
      originY,
      attacker.z + attacker.facingZ * offsetForward,
    );
    this.tmpDir.set(dir.x, verticalTilt, dir.z).normalize();
    this.tmpTargetPos.set(target.x, originY + targetKf.airHeight * 0.5, target.z);
    this.art.vfx.spawnSkillVfx(
      preset,
      this.tmpPosA,
      this.tmpDir,
      this.tmpTargetPos,
      this.getAccentHex(attacker),
      scale,
      attacker.id,
    );
  }

  private snapshotRenderPrevPose(m: MechaRuntime): void {
    const kf = this.kungFu[m.slot];
    kf.prevX = m.x;
    kf.prevY = m.y;
    kf.prevZ = m.z;
    kf.prevYaw = m.yaw;
    kf.prevAirHeight = kf.airHeight;
  }

  private snapshotBothRenderPrevPoses(): void {
    this.snapshotRenderPrevPose(this.p1);
    this.snapshotRenderPrevPose(this.p2);
  }

  /** 按间距 (>= 1.45m) 与间隔 (>= 0.055s) 克制生成残影，杜绝低速或原地叠影糊脸 */
  private trySpawnAfterimage(m: MechaRuntime, colorHex: number): boolean {
    const kf = this.kungFu[m.slot];
    if (this.matchClock - kf.lastAfterimageTime < AFTERIMAGE_MIN_INTERVAL) return false;
    if (dist2D(m.x, m.z, kf.lastAfterimageX, kf.lastAfterimageZ) < AFTERIMAGE_MIN_SPACING) {
      return false;
    }
    kf.lastAfterimageX = m.x;
    kf.lastAfterimageZ = m.z;
    kf.lastAfterimageTime = this.matchClock;
    this.tmpPosA.set(m.x, m.y, m.z);
    this.art.vfx.spawnAfterimage(this.getSlotChannel(m.slot), this.tmpPosA, m.yaw, colorHex, true);
    return true;
  }

  /** 安全取消 0.40s 爆拳预兆（保留 100% 爆拳能量、清理右拳电弧与蓄气音、按需挂重试/接力冷却） */
  private cancelUltTelegraph(m: MechaRuntime, retryCooldownSec = 0): void {
    const kf = this.kungFu[m.slot];
    const wasTelegraphing = kf.subAction === 'ULT_TELEGRAPH' || kf.ultTelegraphElapsed > 0;
    if (kf.subAction === 'ULT_TELEGRAPH') {
      kf.subAction = 'NONE';
      kf.subTimer = 0;
      kf.subDuration = 0;
      kf.subElapsed = 0;
    }
    kf.ultTelegraphElapsed = 0;
    if (wasTelegraphing) {
      kf.fistChargeGlow = 0;
      const ch = this.getSlotChannel(m.slot);
      this.art.vfx.clearChargeEffect(ch);
      this.art.audio.stopUltTelegraphCharge?.(ch);
      if (retryCooldownSec > 0) {
        m.ultAntiSyncLockTimer = Math.max(m.ultAntiSyncLockTimer, retryCooldownSec);
      }
    }
  }

  /** 爆拳能量刚满 100% 时仅播放 1 次极轻就绪提示音 (0.12s / -14dB) */
  private checkUltReadyChime(m: MechaRuntime): void {
    const kf = this.kungFu[m.slot];
    if (m.ult >= m.skills.ultimate.energyCost) {
      if (!kf.ultReadySoundPlayed) {
        kf.ultReadySoundPlayed = true;
        this.art.audio.playUltReadyChime?.();
      }
    } else if (kf.ultReadySoundPlayed) {
      kf.ultReadySoundPlayed = false;
    }
  }

  private createDissolvedPillars(): [PillarRuntimeState, PillarRuntimeState] {
    const [pN, pS] = ARENA_CONFIG.pillars;
    return [
      {
        id: pN.id,
        x: pN.position.x,
        z: pN.position.z,
        radius: pN.radius,
        height: pN.height,
        dissolve: 1.0,
        hitFlash: 0,
        lastHitX: pN.position.x,
        lastHitY: 1.2,
        lastHitZ: pN.position.z,
      },
      {
        id: pS.id,
        x: pS.position.x,
        z: pS.position.z,
        radius: pS.radius,
        height: pS.height,
        dissolve: 1.0,
        hitFlash: 0,
        lastHitX: pS.position.x,
        lastHitY: 1.2,
        lastHitZ: pS.position.z,
      },
    ];
  }

  private createDisabledNodeState(): NodeRuntimeState {
    return {
      nextSpawnIdx: ARENA_CONFIG.overdriveNode.spawnTimes.length,
      state: 'inactive',
      warningTimer: 0,
      activeTimer: 0,
      captureOwner: null,
      captureProgress: 0,
      contested: false,
      lastCapturedBy: null,
      capturedFlashTimer: 0,
    };
  }

  private createMechaRuntime(slot: MatchSlot, id: MechaId): MechaRuntime {
    const def = getMechaDef(id);
    const skills = resolveMechaSkills(def);
    const baseCfg = MECHA_CONFIGS[id] ?? MECHA_CONFIGS.valkyrie;
    const baseAiCfg = AI_CONFIG.personalities[id] ?? AI_CONFIG.personalities.valkyrie;
    const onlineMod = this.getOnlineSlotModifiers(slot);
    const hpMult =
      onlineMod?.hpMult && Number.isFinite(onlineMod.hpMult) && onlineMod.hpMult > 0
        ? onlineMod.hpMult
        : 1;
    const shieldMult =
      onlineMod?.shieldMult && Number.isFinite(onlineMod.shieldMult) && onlineMod.shieldMult > 0
        ? onlineMod.shieldMult
        : 1;
    const moveSpeedMult =
      onlineMod?.moveSpeedMult &&
      Number.isFinite(onlineMod.moveSpeedMult) &&
      onlineMod.moveSpeedMult > 0
        ? onlineMod.moveSpeedMult
        : 1;
    const scaledMaxHp = hpMult === 1 ? def.stats.maxHp : Math.round(def.stats.maxHp * hpMult);
    const scaledMaxShield =
      shieldMult === 1 ? def.stats.maxShield : Math.round(def.stats.maxShield * shieldMult);
    const scaledShieldRegen =
      shieldMult === 1 ? def.stats.shieldRegenRate : def.stats.shieldRegenRate * shieldMult;
    const scaledMoveSpeed =
      moveSpeedMult === 1 ? def.stats.moveSpeed : def.stats.moveSpeed * moveSpeedMult;

    const cfg: MechaConfig = {
      ...baseCfg,
      id: def.id,
      displayName: def.displayName,
      codeName: def.codename,
      roleSummary: def.roleSummary,
      height: def.stats.height,
      maxHp: scaledMaxHp,
      maxShield: scaledMaxShield,
      shieldRegenRate: scaledShieldRegen,
      moveSpeed: scaledMoveSpeed,
      meleeComboCooldown: def.stats.meleeComboCooldown,
      dash: {
        ...baseCfg.dash,
        distance: def.stats.dashDistance,
        duration: def.stats.dashDuration,
        invincibleDuration: def.stats.dashInvincibleSec,
        cooldown: def.stats.dashCooldown,
        boostCost: def.stats.dashBoostCost,
        phaseStealth: def.stats.phaseStealth,
      },
    };
    const aiCfg: MechaAIPersonalityConfig = {
      ...baseAiCfg,
      attackCadenceMinSec: def.aiProfile.attackCadenceMinSec,
      attackCadenceMaxSec: def.aiProfile.attackCadenceMaxSec,
      aggressionBase: def.aiProfile.aggroWeight,
      defenseWeights: def.aiProfile.defenseWeights,
      defenseGates: {
        ...baseAiCfg.defenseGates,
        parryTimingAccuracy: def.aiProfile.parryTimingAccuracy,
        parryLeadTimeSec: def.aiProfile.parryLeadTimeSec,
        dodgeLeadTimeSec: def.aiProfile.dodgeLeadTimeSec,
      },
    };

    const spawnSign = Math.sign(SPAWN_POSITIONS_BY_SLOT[slot].x) || (slot === 'p1' ? -1 : 1);
    const jitter = () => 1 + (this.rng() * 2 - 1) * AI_CONFIG.personalityJitterRange;

    const facingX = -spawnSign;
    const facingZ = 0;

    return {
      slot,
      id,
      def,
      skills,
      cfg,
      aiCfg,
      x: spawnSign * HELIPAD_SPAWN_X,
      y: 0,
      z: 0,
      vx: 0,
      vy: 0,
      vz: 0,
      facingX,
      facingZ,
      yaw: Math.atan2(facingX, facingZ),

      hp: scaledMaxHp,
      hpDelayedRatio: 1,
      shield: scaledMaxShield,
      boost: COMBAT_RULES_CONFIG.boost.max,
      ult: Math.max(
        0,
        Math.min(
          COMBAT_RULES_CONFIG.ultimate.max,
          COMBAT_RULES_CONFIG.ultimate.startingEnergy,
        ),
      ),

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

      hitFlash: 0,
      shieldHitFlash: 0,
      parryFlash: 0,
      boostIntensity: 0.2,
      phaseShiftAlpha: 1,
      comboCount: 0,
      comboResetTimer: 0,

      dashCd: 0,
      meleeCd: 0,
      rangedLightCd: 999,
      heavyCannonCd: 999,
      parryInternalCd: 0,
      attackCadenceTimer: 0.22 + this.rng() * 0.22,

      action: 'IDLE',
      actionTimer: 0,
      actionDuration: 0,
      actionMeta: null,
      isParryWindow: false,
      parryWindowTimer: 0,

      knockbackVx: 0,
      knockbackVz: 0,
      knockbackRemaining: 0,

      aiState: 'AGGRO_PRESSURE',
      aiThinkTimer: this.rng() * AI_CONFIG.decisionIntervalSec,
      moveDirX: 0,
      moveDirZ: 0,
      strafeSign: this.rng() < 0.5 ? 1 : -1,
      strafeFlipTimer: 0.65 + this.rng() * 1.0,
      ultAntiSyncLockTimer: 0,
      respondedThreatIds: new Set<number>(),
      pendingReaction: null,

      seedAggro: jitter(),
      seedDefense: jitter(),
      seedNode: jitter(),
      seedHeavy: jitter(),

      stats: {
        damageDealt: 0,
        damageTaken: 0,
        shieldDamageDealt: 0,
        armorBreaksInflicted: 0,
        armorBreaksSuffered: 0,
        perfectParries: 0,
        maxCombo: 0,
        nodesCaptured: 0,
        ultsUsed: 0,
      },
    };
  }

  private clearActiveVisuals(): void {
    this.parryContact = null;
    const ch1 = this.getSlotChannel('p1');
    const ch2 = this.getSlotChannel('p2');
    this.art.vfx.clearSlashTrail(ch1);
    this.art.vfx.clearSlashTrail(ch2);
    this.art.vfx.clearChargeEffect(ch1);
    this.art.vfx.clearChargeEffect(ch2);
    this.art.audio.stopUltTelegraphCharge?.();
  }

  private setupShowcaseTitleState(): void {
    this.clearActiveVisuals();
    this.art.reset();
    this.directorCam.reset();
    this.currentSeed = ((Date.now() ^ Math.floor(Math.random() * 0x7fffffff)) >>> 0) || 1;
    this.rng = createMulberry32(this.currentSeed);
    this.p1 = this.createMechaRuntime('p1', this.matchup.p1);
    this.p2 = this.createMechaRuntime('p2', this.matchup.p2);
    this.kungFu.p1 = this.createInitialKungFuExt();
    this.kungFu.p2 = this.createInitialKungFuExt();
    this.snapshotBothRenderPrevPoses();
    this.pillars = this.createDissolvedPillars();
    this.nodeState = this.createDisabledNodeState();
    this.phase = 'title';
    this.matchClock = 0;
    this.overdriveActive = false;
    this.overdriveIntensity = 0;
    this.ultDimIntensity = 0;
    this.isUltCinematicCharge = false;
    this.ultCasterSlot = null;
    this.ultCasterId = null;
    this.ultMoveName = null;
    this.ultVacuumTriggered = false;
    this.art.pipeline.setUltDim?.(0);
    this.currentArenaRadius = HELIPAD_RADIUS;
    this.activeBanner = null;
    this.matchResult = null;
    this.autoStartCountdown = this.onlineCombatCtx?.isRoomDuel
      ? null
      : MATCH_CONFIG.autoStartIdleTimeout;
    this.autoRematchCountdown = null;
  }

  public beginNewMatch(fixedSeed?: number): void {
    this.clearActiveVisuals();
    this.art.reset();
    this.directorCam.reset();
    this.matchEndCallbackFired = false;
    this.pendingRoomCheers = [];

    this.matchNumber += 1;
    const resolvedSeed = fixedSeed !== undefined ? fixedSeed : this.onlineCombatCtx?.seed;
    this.currentSeed =
      resolvedSeed !== undefined
        ? (resolvedSeed >>> 0) || 1
        : ((Date.now() + this.matchNumber * 2654435761) ^
            Math.floor(Math.random() * 0xffffffff)) >>>
            0 || 1337;
    this.rng = createMulberry32(this.currentSeed);

    this.p1 = this.createMechaRuntime('p1', this.matchup.p1);
    this.p2 = this.createMechaRuntime('p2', this.matchup.p2);
    this.kungFu.p1 = this.createInitialKungFuExt();
    this.kungFu.p2 = this.createInitialKungFuExt();
    this.kungFu.p1.spinKickCd = 2.0 + this.rng() * 1.4;
    this.kungFu.p2.spinKickCd = 2.2 + this.rng() * 1.4;
    this.kungFu.p1.aerialSlamCd = 6.0 + this.rng() * 2.5;
    this.kungFu.p2.aerialSlamCd = 7.5 + this.rng() * 2.5;

    // 楼顶停机坪空降起点
    this.p1.y = 16.0;
    this.p2.y = 16.0;
    this.p1.boostIntensity = 0.9;
    this.p2.boostIntensity = 0.9;
    this.snapshotBothRenderPrevPoses();

    this.pillars = this.createDissolvedPillars();
    this.nodeState = this.createDisabledNodeState();

    this.phase = 'intro';
    this.isPaused = false;
    if (this.onlineCombatCtx?.isRoomDuel) {
      this.playbackSpeed = 1.0;
    }
    this.simAccumulator = 0;
    this.matchClock = 0;
    this.introElapsed = 0;
    this.introLanded = false;
    this.ultFreezeTimer = 0;
    this.ultDimIntensity = 0;
    this.isUltCinematicCharge = false;
    this.ultCasterSlot = null;
    this.ultCasterId = null;
    this.ultMoveName = null;
    this.ultVacuumTriggered = false;
    this.art.pipeline.setUltDim?.(0);
    this.hitstopTimer = 0;
    this.slowMoTimer = 0;
    this.slowMoScale = 1.0;
    this.koSlowMoElapsed = 0;
    this.koExplosionStage = 0;
    this.koWinnerSettled = false;
    this.koWinnerSlot = null;
    this.koLoserSlot = null;
    this.phase2SteamTimers.p1 = 0.65;
    this.phase2SteamTimers.p2 = 0.75;
    this.autoStartCountdown = null;
    this.autoRematchCountdown = null;

    this.overdriveActive = false;
    this.overdriveIntensity = 0;
    this.currentArenaRadius = HELIPAD_RADIUS;
    this.timeSinceLastValidHit = 0;
    this.nextThreatId = 1;
    this.lastAttackerSlot = null;
    this.lastAttacker = null;
    this.activeBanner = null;
    this.matchResult = null;
    this.currentBgmStage = 'normal';
    this.wallBurnSparkTimer = 0;
    this.simStepParity = 0;

    this.fistClashCooldown = 14.0 + this.rng() * 5.0;
    this.fistClashCount = 0;

    this.art.audio.stopBgm();
    this.art.audio.setOverdrive(false);
    this.art.audio.setBgmStage('normal');
    this.art.audio.startBgm();
    this.art.audio.playSfx('dash_boost', 0.85);
  }

  // ============================================================================
  // 主循环入口 (每浏览器渲染帧调用)
  // ============================================================================

  public update(rawDt: number): void {
    if (!Number.isFinite(rawDt)) return;
    const unscaledDt = Math.min(Math.max(rawDt, 0.0001), MAX_FRAME_DT);

    const instFps = 1 / unscaledDt;
    this.fpsSmoothed = this.fpsSmoothed * 0.92 + Math.min(instFps, 240) * 0.08;

    if (this.activeBanner && !this.isPaused) {
      const rem = this.activeBanner.remaining - unscaledDt;
      if (rem <= 0) {
        this.activeBanner = null;
      } else {
        this.activeBanner = { ...this.activeBanner, remaining: rem };
      }
    }

    if (this.phase === 'title') {
      if (!this.onlineCombatCtx?.isRoomDuel && this.autoStartCountdown !== null) {
        this.autoStartCountdown = Math.max(0, this.autoStartCountdown - unscaledDt);
        if (this.autoStartCountdown <= 0) {
          this.beginNewMatch();
        }
      }
    }

    if (this.phase === 'result') {
      if (!this.onlineCombatCtx?.isRoomDuel && this.autoRematchCountdown !== null) {
        this.autoRematchCountdown = Math.max(0, this.autoRematchCountdown - unscaledDt);
        if (this.autoRematchCountdown <= 0) {
          this.beginNewMatch();
        }
      }
    }

    let scaledDt = 0;
    if (!this.isPaused) {
      if (this.phase === 'intro') {
        this.updateIntro(unscaledDt * this.playbackSpeed);
        scaledDt = unscaledDt * this.playbackSpeed;
      } else if (this.phase === 'fighting' || this.phase === 'overdrive') {
        const speedDt = unscaledDt * this.playbackSpeed;
        if (this.hitstopTimer > 0) {
          this.hitstopTimer = Math.max(0, this.hitstopTimer - speedDt);
          scaledDt = 0;
        } else {
          if (this.slowMoTimer > 0) {
            this.slowMoTimer = Math.max(0, this.slowMoTimer - speedDt);
            if (this.slowMoTimer <= 0) {
              this.slowMoScale = 1.0;
            }
          }

          if (this.ultFreezeTimer > 0) {
            const freezeStep = speedDt;
            this.ultFreezeTimer = Math.max(0, this.ultFreezeTimer - freezeStep);
            if (!this.ultVacuumTriggered && this.ultFreezeTimer <= 0.22) {
              this.ultVacuumTriggered = true;
              this.art.audio.triggerAudioVacuum?.(0.22, 0.85);
            }
            this.advanceUltFreezeTimers(freezeStep);
            const freezeVisualScale =
              this.ultFreezeTimer <= 0.20
                ? 0.02
                : COMBAT_FEEL_CONFIG.ultimateStart.slowMoScale;
            scaledDt = unscaledDt * freezeVisualScale * this.playbackSpeed;
          } else {
            const effectiveScale = this.slowMoTimer > 0 ? this.slowMoScale : 1.0;
            scaledDt = unscaledDt * effectiveScale * this.playbackSpeed;

            const fixedDt = MATCH_CONFIG.fixedTimeStep;
            this.simAccumulator = Math.min(
              this.simAccumulator + scaledDt,
              fixedDt * MAX_SUBSTEPS_PER_FRAME,
            );
            let steps = 0;
            while (
              this.simAccumulator >= fixedDt &&
              steps < MAX_SUBSTEPS_PER_FRAME &&
              (this.phase === 'fighting' || this.phase === 'overdrive')
            ) {
              this.simAccumulator -= fixedDt;
              this.snapshotBothRenderPrevPoses();
              this.stepSimulation(fixedDt);
              steps += 1;
              if (this.hitstopTimer > 0 || this.ultFreezeTimer > 0) {
                this.snapshotBothRenderPrevPoses();
                break;
              }
            }
          }
        }
      } else if (this.phase === 'ko_slowmo') {
        const inHitstop = this.hitstopTimer > 0;
        if (inHitstop) {
          this.hitstopTimer = Math.max(0, this.hitstopTimer - unscaledDt);
          scaledDt = 0;
        } else {
          const koScale =
            this.koSlowMoElapsed < 1.55
              ? 0.16
              : 0.45 + Math.min(1, (this.koSlowMoElapsed - 1.55) / 0.85) * 0.55;
          scaledDt = unscaledDt * koScale;
        }
        this.updateKoSlowMo(unscaledDt, inHitstop);
        this.snapshotBothRenderPrevPoses();
      } else {
        scaledDt = unscaledDt;
      }

      this.updateVisualSmoothers(unscaledDt);
    }

    // 60Hz 固定步长 -> 高刷屏平滑渲染插值 (alpha = accumulator / fixedDt，顿帧/大招定格/非固定步阶段恒为 1.0)
    const renderAlpha =
      (this.phase === 'fighting' || this.phase === 'overdrive') &&
      this.hitstopTimer <= 0 &&
      this.ultFreezeTimer <= 0
        ? Math.min(1, Math.max(0, this.simAccumulator / MATCH_CONFIG.fixedTimeStep))
        : 1.0;

    const p1State = this.buildMechaRenderState(this.p1, this.p2, renderAlpha);
    const p2State = this.buildMechaRenderState(this.p2, this.p1, renderAlpha);
    const arenaState = this.buildArenaRenderState(renderAlpha);

    const p1Kf = this.kungFu.p1;
    const p2Kf = this.kungFu.p2;
    const p1UltTele =
      p1Kf.subAction === 'ULT_TELEGRAPH'
        ? Math.min(1, Math.max(0, p1Kf.ultTelegraphElapsed / ULT_TELEGRAPH_DURATION))
        : 0;
    const p2UltTele =
      p2Kf.subAction === 'ULT_TELEGRAPH'
        ? Math.min(1, Math.max(0, p2Kf.ultTelegraphElapsed / ULT_TELEGRAPH_DURATION))
        : 0;
    const ultTelegraph = Math.max(p1UltTele, p2UltTele);
    const ultTelegraphSlot: MatchSlot | null =
      ultTelegraph > 0 ? (p1UltTele >= p2UltTele ? 'p1' : 'p2') : null;
    const ultTelegraphUnit =
      ultTelegraphSlot !== null ? this.getMechaBySlot(ultTelegraphSlot).id : null;
    const winnerSlot = this.matchResult?.winnerSlot ?? this.koWinnerSlot;
    const winnerId =
      this.matchResult?.winner ?? (winnerSlot ? this.getMechaBySlot(winnerSlot).id : null);

    const camInput: DirectorCameraFrameInput = {
      phase: this.phase,
      introProgress: Math.min(1, this.introElapsed / MATCH_CONFIG.dropInDuration),
      p1: p1State,
      p2: p2State,
      arenaRadius: this.currentArenaRadius,
      winnerId,
      winnerSlot,
      lastAttacker: this.lastAttacker,
      lastAttackerSlot: this.lastAttackerSlot,
      playbackSpeed: this.isPaused ? 0 : this.playbackSpeed,
      ultTelegraph,
      ultTelegraphUnit,
      ultTelegraphSlot,
    };
    this.directorCam.update(camInput, unscaledDt);

    const impactReq = this.directorCam.consumeImpactFrame();
    if (impactReq) {
      this.art.pipeline.triggerImpactFrame?.(impactReq.style, impactReq.durationSec);
    }

    // 1. 驱动双机骨骼、拳锋能量发光与离地腾空高度（严格按席位 p1 / p2 索引）
    // The KO choreography advances in presentation time for both fighters.
    const rigDt = this.phase === 'ko_slowmo' && scaledDt > 0 ? unscaledDt : scaledDt;
    this.getRig('p1').updatePose(p1State, rigDt, this.isPaused ? 0 : unscaledDt);
    this.getRig('p2').updatePose(p2State, rigDt, this.isPaused ? 0 : unscaledDt);
    this.updateParryContact(scaledDt > 0 ? unscaledDt * this.playbackSpeed : 0);

    // 2. 更新拳风轨迹与单拳蓄能电弧 VFX
    if (!this.isPaused) {
      this.syncFistAndChargeVfx(this.p1, p1State, this.p2);
      this.syncFistAndChargeVfx(this.p2, p2State, this.p1);
      const backdropDt =
        this.ultFreezeTimer > 0 && this.hitstopTimer <= 0
          ? unscaledDt * this.playbackSpeed
          : scaledDt;
      (this.art.vfx as UltBackdropVfxExt).update(scaledDt, backdropDt);
    }

    // 3. 更新停机坪舞台与电影背光
    const envDt = this.isPaused ? 0 : scaledDt;
    this.art.arena.update(arenaState, envDt, this.directorCam.camera);
    this.art.updateEnvironment(this.directorCam.camera, arenaState, envDt);

    // 4. HDR 后处理渲染
    // 蓄力特写独立取景，避免对手的身体和武器遮住施法者。只影响本次绘制。
    const portrait = this.directorCam.portraitSlot;
    const foreground = portrait ? this.getRig(portrait === 'p1' ? 'p2' : 'p1').root : null;
    const visible = foreground?.visible;
    if (foreground) foreground.visible = false;
    try {
      this.art.pipeline.render(this.isPaused ? 0 : unscaledDt);
    } finally {
      if (foreground) foreground.visible = visible ?? true;
    }
  }

  private updateIntro(dt: number): void {
    this.introElapsed += dt;
    const landTime = 1.05;

    if (this.introElapsed < landTime) {
      const t = this.introElapsed / landTime;
      const y = 16.0 * (1 - t * t);
      this.p1.y = y;
      this.p2.y = y;
      this.p1.vy = -28 * t;
      this.p2.vy = -28 * t;
      this.p1.boostIntensity = 0.9;
      this.p2.boostIntensity = 0.9;
    } else {
      this.p1.y = 0;
      this.p2.y = 0;
      this.p1.vy = 0;
      this.p2.vy = 0;
      this.p1.boostIntensity = 0.25;
      this.p2.boostIntensity = 0.25;

      if (!this.introLanded) {
        this.introLanded = true;
        this.art.audio.playSfx('wall_impact', 0.92);
        this.tmpShakeDir.set(0, -1, 0);
        this.triggerCameraShake(0.10, 0.10, this.tmpShakeDir);
        for (const m of [this.p1, this.p2]) {
          this.tmpPosA.set(m.x, 0.14, m.z);
          this.tmpDir.set(0, 1, 0);
          this.art.vfx.spawnShockwave(this.tmpPosA, AIR_SHOCK_WHITE, 5.6, 0.42);
          this.art.vfx.spawnHitSparks(this.tmpPosA, this.tmpDir, SPARK_ORANGE_GOLD, 22, 1.0);
          this.art.vfx.spawnSmokeBurst?.(this.tmpPosA, 9, 1.35);
          this.art.arena.triggerFloorImpact(m.x, m.z, m.def.palette.fistGlow.activeHex, 1.0);
        }
      }
    }

    if (this.introElapsed >= MATCH_CONFIG.dropInDuration) {
      this.phase = 'fighting';
      this.snapshotBothRenderPrevPoses();
      if (this.pendingRoomCheers.length > 0) {
        const queued = this.pendingRoomCheers;
        this.pendingRoomCheers = [];
        for (const ch of queued) {
          this.applyCheerBoost(ch.slot, { energyGain: ch.energyGain, healPct: ch.healPct });
        }
      }
    }
  }

  private updateKoSlowMo(unscaledDt: number, inHitstop: boolean): void {
    this.koSlowMoElapsed += unscaledDt;
    const loserSlot: MatchSlot = this.koLoserSlot ?? 'p2';
    const winnerSlot: MatchSlot = this.koWinnerSlot ?? 'p1';
    const loser = this.getMechaBySlot(loserSlot);
    const winner = this.getMechaBySlot(winnerSlot);
    const loserKf = this.kungFu[loserSlot];

    if (!inHitstop) {
      // Advance the finishing pose without running AI or resolving a second hit.
      const winKf = this.kungFu[winnerSlot];
      winKf.airHeight = Math.max(0, winKf.airHeight - unscaledDt * 5);
      winKf.fistChargeGlow = Math.max(0, winKf.fistChargeGlow - unscaledDt * 1.6);
      if (winKf.subAction !== 'NONE') {
        winKf.subElapsed += unscaledDt;
        winKf.subTimer = Math.max(0, winKf.subTimer - unscaledDt);
        if (winKf.subTimer === 0) winKf.subAction = 'NONE';
      } else if (winner.action !== 'IDLE') {
        winner.actionTimer = Math.max(0, winner.actionTimer - unscaledDt);
        if (winner.actionTimer === 0) {
          if (winner.action === 'ULTIMATE_ACTIVE') {
            winner.action = 'ULTIMATE_RECOVERY';
            winner.actionDuration = winner.actionTimer = ULT_RECOVERY_SEC;
          } else {
            winner.action = 'IDLE';
            winner.actionDuration = 0;
          }
          winner.actionMeta = null;
        }
      }
      loser.actionTimer = Math.max(0, loser.actionTimer - unscaledDt);
      // 败者在慢放前段顺势被轰飞滑倒在湿润停机坪上
      if (loser.knockbackRemaining > 0) {
        const koMoveDt = unscaledDt * 0.28;
        const stepDist = Math.hypot(loser.knockbackVx, loser.knockbackVz) * koMoveDt;
        const clamped = Math.min(stepDist, loser.knockbackRemaining);
        const ratio = stepDist > 1e-6 ? clamped / stepDist : 0;
        loser.x += loser.knockbackVx * koMoveDt * ratio;
        loser.z += loser.knockbackVz * koMoveDt * ratio;
        loser.knockbackRemaining = Math.max(0, loser.knockbackRemaining - clamped);
        const r = Math.hypot(loser.x, loser.z);
        const maxR = this.currentArenaRadius - 1.1;
        if (r > maxR) {
          loser.x = (loser.x / r) * maxR;
          loser.z = (loser.z / r) * maxR;
          loser.knockbackRemaining = 0;
        }
      }
      loserKf.airHeight = Math.max(0, loserKf.airHeight - unscaledDt * 4.0);
    }

    if (this.koExplosionStage === 1 && this.koSlowMoElapsed >= 0.48) {
      this.koExplosionStage = 2;
      this.spawnKoImpactBurst(loser, false);
    } else if (this.koExplosionStage === 2 && this.koSlowMoElapsed >= 0.98) {
      this.koExplosionStage = 3;
      this.spawnKoImpactBurst(loser, false);
    }

    if (!this.koWinnerSettled && this.koSlowMoElapsed >= 2.05) {
      this.koWinnerSettled = true;
      const winKf = this.kungFu[winnerSlot];
      winKf.subAction = 'NONE';
      winKf.airHeight = 0;
      winKf.fistChargeGlow = 0;
      winner.action = 'IDLE';
      winner.actionTimer = 0;
      winner.actionDuration = 0;
      winner.actionMeta = null;
      winner.vx = 0;
      winner.vz = 0;
      winner.boostIntensity = 0.14;
      winner.phaseShiftAlpha = 1;
      winner.hitFlash = 0;
    }

    const totalKoDur = CAMERA_CONFIG.knockoutOrbit.durationSec;
    if (this.koSlowMoElapsed >= totalKoDur) {
      if (this.koWinnerSlot) {
        this.finalizeMatch(this.koWinnerSlot, 'ko');
      }
    }
  }

  private spawnKoImpactBurst(loser: MechaRuntime, impact: boolean): void {
    const ox = (this.rng() - 0.5) * 0.9;
    const oz = (this.rng() - 0.5) * 0.9;
    this.tmpPosA.set(loser.x + ox, 1.3 + this.rng() * 0.9, loser.z + oz);
    this.tmpDir.set((this.rng() - 0.5) * 0.6, 1.0, (this.rng() - 0.5) * 0.6).normalize();
    if (!impact) this.tmpPosA.y = 0.18;
    this.art.vfx.spawnSmokeBurst?.(this.tmpPosA, impact ? 4 : 3, impact ? 0.65 : 0.42);
    this.art.vfx.spawnMetalDebris?.(this.tmpPosA, this.tmpDir, impact ? 5 : 2, 0x2b313d);
    if (impact) {
      this.art.vfx.spawnHitSparks(this.tmpPosA, this.tmpDir, SPARK_ORANGE_GOLD, 8, 0.68);
      this.art.vfx.spawnShockwave(this.tmpPosA, AIR_SHOCK_WHITE, 2.4, 0.22);
      this.art.arena.triggerFloorImpact(loser.x, loser.z, SPARK_ORANGE_GOLD, 0.5);
      this.tmpPosB.set(loser.x, 0.05, loser.z);
      this.art.vfx.spawnFloorScorch?.(this.tmpPosB, 'crater', SPARK_ORANGE_GOLD, 4.2, loser.yaw);
    }
    this.art.audio.playSfx('ko_explosion', 0.9);
  }

  private advanceUltFreezeTimers(dt: number): void {
    for (const m of [this.p1, this.p2]) {
      if (m.action === 'ULTIMATE_FREEZE') {
        const kf = this.kungFu[m.slot];
        m.actionTimer -= dt;
        const progress =
          1 - Math.max(0, m.actionTimer) / Math.max(0.01, m.actionDuration);
        kf.fistChargeGlow = Math.min(1, progress * 1.15);

        // 单拳蓄力爆发专属主题电弧火星（紧锁 rightHand 拳套）
        kf.ultChargeSparkTimer -= dt;
        if (kf.ultChargeSparkTimer <= 0) {
          kf.ultChargeSparkTimer = 0.08;
          const hand = this.getRig(m.slot).getSocketWorldPos('rightHand', this.tmpRightHand);
          this.tmpDir.set((this.rng() - 0.5) * 1.4, 0.5, (this.rng() - 0.5) * 1.4).normalize();
          this.art.vfx.spawnHitSparks(
            hand,
            this.tmpDir,
            m.def.palette.fistGlow.activeHex,
            3,
            0.55,
          );
        }

        if (m.actionTimer <= 0) {
          const activeSec = m.skills.ultimate.ultimateSpec?.activeSec ?? m.skills.ultimate.duration;
          m.action = 'ULTIMATE_ACTIVE';
          m.actionTimer = activeSec;
          m.actionDuration = activeSec;
          kf.fistChargeGlow = 1.0;
          kf.ultHitLanded = false;
          kf.ultSonicCount = 0;
          kf.ultBlitzFlashes = 0;
          this.art.audio.playSfx('dash_boost', 1.0);
        }
      }
    }
  }

  private updateVisualSmoothers(unscaledDt: number): void {
    const targetOd = this.overdriveActive ? 1 : 0;
    this.overdriveIntensity +=
      (targetOd - this.overdriveIntensity) * (1 - Math.exp(-3.2 * unscaledDt));

    const targetUltDim = this.isUltCinematicCharge ? 0.95 : 0;
    const dimLambda = targetUltDim > this.ultDimIntensity ? 10.0 : 5.5;
    this.ultDimIntensity +=
      (targetUltDim - this.ultDimIntensity) * (1 - Math.exp(-dimLambda * unscaledDt));
    if (this.ultDimIntensity < 0.002 && targetUltDim === 0) {
      this.ultDimIntensity = 0;
    }
    const dimAccent = this.ultCasterSlot
      ? this.getMechaBySlot(this.ultCasterSlot).def.palette.fistGlow.activeHex
      : undefined;
    this.art.pipeline.setUltDim?.(this.ultDimIntensity, dimAccent);

    if (this.phase === 'fighting' || this.phase === 'overdrive') {
      for (const m of [this.p1, this.p2]) {
        if (!m.phase2 || m.hp <= 0) continue;
        this.phase2SteamTimers[m.slot] -= unscaledDt;
        if (this.phase2SteamTimers[m.slot] <= 0) {
          this.phase2SteamTimers[m.slot] = 0.52 + this.rng() * 0.35;
          const chest = this.getRig(m.slot).getSocketWorldPos('chest', this.tmpChest);
          const sideSign = this.rng() < 0.5 ? 1 : -1;
          const backX = -Math.sin(m.yaw);
          const backZ = -Math.cos(m.yaw);
          const rightX = Math.cos(m.yaw) * sideSign;
          const rightZ = -Math.sin(m.yaw) * sideSign;
          this.tmpPosA.set(
            chest.x + backX * 0.45 + rightX * 0.4,
            chest.y + 0.3,
            chest.z + backZ * 0.45 + rightZ * 0.4,
          );
          this.tmpDir
            .set(backX * 0.7 + rightX * 0.5, 0.65, backZ * 0.7 + rightZ * 0.5)
            .normalize();
          this.art.vfx.spawnSteamVent?.(this.tmpPosA, this.tmpDir);
        }
      }
    }

    for (const m of [this.p1, this.p2]) {
      const kf = this.kungFu[m.slot];
      const hpRatio = m.hp / m.cfg.maxHp;
      if (m.hpDelayedRatio > hpRatio) {
        if (kf.hpDelayHoldTimer > 0) {
          kf.hpDelayHoldTimer = Math.max(0, kf.hpDelayHoldTimer - unscaledDt);
        } else {
          m.hpDelayedRatio = Math.max(hpRatio, m.hpDelayedRatio - unscaledDt * 0.55);
        }
      } else {
        m.hpDelayedRatio = hpRatio;
        kf.hpDelayHoldTimer = 0;
      }

      if (m.hitFlash > 0) {
        m.hitFlash = Math.max(
          0,
          m.hitFlash - unscaledDt / Math.max(0.02, COMBAT_FEEL_CONFIG.hitFlashDurationSec),
        );
      }
      if (m.shieldHitFlash > 0) {
        m.shieldHitFlash = Math.max(0, m.shieldHitFlash - unscaledDt * 4.2);
      }
      if (m.parryFlash > 0) {
        m.parryFlash = Math.max(0, m.parryFlash - unscaledDt * 2.6);
      }
      if (m.comboResetTimer > 0) {
        m.comboResetTimer = Math.max(0, m.comboResetTimer - unscaledDt);
        if (m.comboResetTimer <= 0) {
          m.comboCount = 0;
        }
      }
    }
  }

  private syncFistAndChargeVfx(
    m: MechaRuntime,
    state: MechaRenderState,
    opp: MechaRuntime,
  ): void {
    const rig = this.getRig(m.slot);
    const ch = this.getSlotChannel(m.slot);
    const fistColorHex = m.def.palette.fistGlow.activeHex;
    const kf = this.kungFu[m.slot];

    // 仅重拳/旋风踢/弹反/爆拳大招开启短促凌厉拳风轨迹，常规刺拳零杂乱丝带
    rig.getSocketWorldPos('bladeBase', this.tmpBladeBase);
    rig.getSocketWorldPos('bladeTip', this.tmpBladeTip);
    this.art.vfx.updateSlashTrail(
      ch,
      this.tmpBladeBase,
      this.tmpBladeTip,
      state.isSlashActive,
      fistColorHex,
    );

    // 阶段 3：0.40s 爆拳预兆期在右拳亮起紧致电弧 (半径 <= 0.45m 不糊机身)
    // 以及 1.65s 必杀特写与超音速突进段的单拳蓄能电弧（严禁画红狙击线 showWarningLine = false！）
    const isTelegraphing = kf.subAction === 'ULT_TELEGRAPH';
    const showUltCharge =
      (m.action === 'ULTIMATE_FREEZE' ||
        (m.action === 'ULTIMATE_ACTIVE' && !kf.ultHitLanded)) &&
      kf.fistChargeGlow > 0.08;

    if (isTelegraphing) {
      const tele = Math.min(1, Math.max(0, kf.ultTelegraphElapsed / ULT_TELEGRAPH_DURATION));
      const compactRatio = 0.14 + tele * 0.38;
      rig.getSocketWorldPos('rightHand', this.tmpRightHand);
      this.tmpTargetPos.set(opp.x, 2.0, opp.z);
      this.art.vfx.updateChargeEffect(
        ch,
        this.tmpRightHand,
        this.tmpTargetPos,
        compactRatio,
        fistColorHex,
        false,
      );
    } else if (showUltCharge) {
      rig.getSocketWorldPos('rightHand', this.tmpRightHand);
      this.tmpTargetPos.set(opp.x, 2.0, opp.z);
      this.art.vfx.updateChargeEffect(
        ch,
        this.tmpRightHand,
        this.tmpTargetPos,
        Math.min(1, kf.fistChargeGlow),
        fistColorHex,
        false,
      );
    } else {
      this.art.vfx.clearChargeEffect(ch);
    }
  }

  // ============================================================================
  // 60Hz 核心功夫战斗仿真步进
  // ============================================================================

  private stepSimulation(simDt: number): void {
    if (this.ultFreezeTimer <= 0) {
      this.matchClock += simDt;
      this.timeSinceLastValidHit += simDt;
      this.fistClashCooldown = Math.max(0, this.fistClashCooldown - simDt);
    }

    // T=60s Overdrive 协议激活（无屏障柱溶解提示，纯粹格斗狂暴增伤）
    if (!this.overdriveActive && this.matchClock >= MATCH_CONFIG.overdrive.startTime) {
      this.activateOverdriveProtocol();
    }

    // T=68s 停机坪高压边界收缩 (15.5m -> 9.5m)
    const ac = MATCH_CONFIG.arenaCollapse;
    if (this.matchClock >= ac.startTime) {
      const t = Math.min(1, (this.matchClock - ac.startTime) / ac.duration);
      this.currentArenaRadius = HELIPAD_RADIUS + (ac.endRadius - HELIPAD_RADIUS) * t;
    }

    this.updateDynamicBgmStage();

    // 双方同帧挥拳自然触发 FIST CLASH（补充主动对拼检测）
    this.checkSimultaneousFistClash();

    // AI 感知防御（每帧）与功夫 Utility FSM（0.10s 周期，奇偶交替防先手偏置）
    const aiCtx = this.buildAiWorldContext();
    const first = this.simStepParity === 0 ? this.p1 : this.p2;
    const second = this.simStepParity === 0 ? this.p2 : this.p1;
    this.simStepParity = 1 - this.simStepParity;

    for (const m of [first, second]) {
      const opp = this.getOpponent(m);
      updateReactiveDefense(m, opp, aiCtx, this.aiDispatcher);
      m.aiThinkTimer -= simDt;
      if (m.aiThinkTimer <= 0) {
        m.aiThinkTimer = AI_CONFIG.decisionIntervalSec;
        thinkAI(m, opp, aiCtx, this.aiDispatcher);
      }
    }

    this.updateMecha(first, second, simDt);
    this.updateMecha(second, first, simDt);

    // 停机坪双机碰撞推挤与边缘护栏撞击（零屏障柱碰撞！）
    this.resolveHelipadPhysics(simDt);

    // 爆拳刚满 100% 瞬间仅播放 1 次极轻就绪提示音 (0.12s / -14dB)
    this.checkUltReadyChime(this.p1);
    this.checkUltReadyChime(this.p2);

    // KO 与 90s 超时判定（按 MatchSlot 决胜，镜像战零碰撞）
    if (this.p1.hp <= 0 || this.p2.hp <= 0) {
      const winnerSlot: MatchSlot =
        this.p1.hp > this.p2.hp
          ? 'p1'
          : this.p2.hp > this.p1.hp
          ? 'p2'
          : this.p1.stats.damageDealt >= this.p2.stats.damageDealt
          ? 'p1'
          : 'p2';
      this.triggerKnockout(winnerSlot);
      return;
    }

    if (this.matchClock >= MATCH_CONFIG.maxDuration) {
      this.matchClock = MATCH_CONFIG.maxDuration;
      this.resolveTimeoutWinner();
    }
  }

  private checkSimultaneousFistClash(): void {
    if (this.fistClashCooldown > 0 || this.fistClashCount >= 3) return;
    const kf1 = this.kungFu.p1;
    const kf2 = this.kungFu.p2;
    if (kf1.subAction !== 'NONE' || kf2.subAction !== 'NONE') return;

    const p1Punching = this.p1.action === 'MELEE' || this.p1.action === 'DASH_ATTACK';
    const p2Punching = this.p2.action === 'MELEE' || this.p2.action === 'DASH_ATTACK';
    if (!p1Punching || !p2Punching) return;

    const dist = dist2D(this.p1.x, this.p1.z, this.p2.x, this.p2.z);
    if (dist <= 3.85) {
      this.startFistClash(this.p1, this.p2);
    }
  }

  private buildAiWorldContext(): KungFuWorldContext {
    return {
      matchClock: this.matchClock,
      overdriveActive: this.overdriveActive,
      pillarsActive: false,
      timeSinceLastValidHit: this.timeSinceLastValidHit,
      projectiles: this.emptyProjectiles,
      nodeState: this.nodeState,
      rng: this.rng,
      arenaRadius: this.currentArenaRadius,
      fistClashReady: this.fistClashCooldown <= 0 && this.fistClashCount < 3,
      getUnitKungFu: (slot: MatchSlot): KungFuUnitSnapshot => {
        const kf = this.kungFu[slot];
        return {
          subAction: kf.subAction,
          subElapsed: kf.subElapsed,
          subDuration: kf.subDuration,
          spinKickCd: kf.spinKickCd,
          aerialSlamCd: kf.aerialSlamCd,
          airHeight: kf.airHeight,
          hitResolved: kf.hitResolved,
          threatId: kf.threatId,
        };
      },
    };
  }

  private getOpponent(m: MechaRuntime): MechaRuntime {
    return m === this.p1 ? this.p2 : this.p1;
  }

  private activateOverdriveProtocol(): void {
    this.overdriveActive = true;
    this.phase = 'overdrive';
    this.getRig('p1').setOverdrive(true);
    this.getRig('p2').setOverdrive(true);
    this.art.audio.setOverdrive(true);
    this.art.audio.setBgmStage('overdrive');
    this.currentBgmStage = 'overdrive';
    this.art.audio.playSfx('overdrive', 1.0);
    this.tmpShakeDir.set(0, 1, 0);
    this.triggerCameraShake(0.10, 0.10, this.tmpShakeDir);
    this.pushBanner(
      'overdrive',
      '过载协议启动',
      `终局死斗 · 全部伤害 ×${MATCH_CONFIG.overdrive.damageMultiplier.toFixed(2)}`,
      '#FF3B4E',
      2.2,
    );
  }

  private updateDynamicBgmStage(): void {
    if (this.overdriveActive) {
      if (this.currentBgmStage !== 'overdrive') {
        this.currentBgmStage = 'overdrive';
        this.art.audio.setBgmStage('overdrive');
      }
      return;
    }
    const minRatio = Math.min(this.p1.hp / this.p1.cfg.maxHp, this.p2.hp / this.p2.cfg.maxHp);
    let desired: BgmStage = 'normal';
    if (minRatio < 0.3) {
      desired = 'overdrive';
    } else if (minRatio <= 0.5 || this.p1.coreShattered || this.p2.coreShattered) {
      desired = 'intense';
    }
    if (desired !== this.currentBgmStage) {
      this.currentBgmStage = desired;
      this.art.audio.setBgmStage(desired);
    }
  }

  // ============================================================================
  // 打击感、顿帧卡肉与横幅辅助
  // ============================================================================

  private triggerCameraShake(
    amplitude: number,
    durationSec: number,
    dir?: ReadonlyVec3,
  ): void {
    if (amplitude <= 0 || durationSec <= 0) return;
    const cam = this.directorCam as DirectorCamera & {
      addShake(amplitude: number, duration?: number, dir?: ReadonlyVec3): void;
    };
    if (dir) {
      cam.addShake(amplitude, durationSec, dir);
    } else {
      cam.addShake(amplitude, durationSec);
    }
  }

  private applyHitFeedback(
    spec: HitFeedbackSpec,
    dir?: ReadonlyVec3,
    skipShake = false,
  ): void {
    if (spec.hitstopSec > 0) {
      this.hitstopTimer = Math.max(this.hitstopTimer, spec.hitstopSec);
    }
    if (spec.slowMoDurationSec > 0 && spec.slowMoScale < 1.0) {
      if (this.slowMoTimer <= 0 || spec.slowMoScale <= this.slowMoScale) {
        this.slowMoScale = spec.slowMoScale;
      }
      this.slowMoTimer = Math.max(this.slowMoTimer, spec.slowMoDurationSec);
    }
    if (!skipShake && spec.shakeAmplitude > 0 && spec.shakeDurationSec > 0) {
      this.triggerCameraShake(spec.shakeAmplitude, spec.shakeDurationSec, dir);
    }
  }

  private resolveHitFeedbackSpec(
    key: HitstopKey,
    hitstopOverrideSec?: number,
    slowMoScaleOverride?: number,
    slowMoDurationOverrideSec?: number,
    shakeAmplitudeOverride?: number,
    shakeDurationOverrideSec?: number,
  ): HitFeedbackSpec {
    const base = COMBAT_FEEL_CONFIG[key];
    const hitstopSec = hitstopOverrideSec ?? base.hitstopSec;
    return {
      hitstopSec,
      hitstopFrames: Math.round(hitstopSec * 60),
      slowMoScale: slowMoScaleOverride ?? base.slowMoScale,
      slowMoDurationSec: slowMoDurationOverrideSec ?? base.slowMoDurationSec,
      shakeAmplitude: shakeAmplitudeOverride ?? base.shakeAmplitude,
      shakeDurationSec: shakeDurationOverrideSec ?? base.shakeDurationSec,
    };
  }

  private pushBanner(
    type: BannerType,
    title: string,
    subtitle: string | undefined,
    accentColor: string,
    duration = 1.55,
    sourceId?: MechaId,
    sourceSlot?: MatchSlot,
  ): void {
    this.activeBanner = {
      id: this.bannerIdSeq++,
      type,
      title,
      subtitle,
      accentColor,
      sourceId,
      sourceSlot,
      duration,
      remaining: duration,
    };
  }

  private setAttackCadence(m: MechaRuntime, scale = 1.0): void {
    const opp = this.getOpponent(m);
    const minC = m.def.aiProfile.attackCadenceMinSec;
    const span = Math.max(0.05, m.def.aiProfile.attackCadenceMaxSec - minC);
    let dur = (minC + this.rng() * span) * scale;
    if (this.overdriveActive) dur /= MATCH_CONFIG.overdrive.aiCadenceSpeedMultiplier;
    if (m.phase2) dur *= 0.92;
    if (opp.shield <= 0) dur *= 0.88;
    m.attackCadenceTimer = Math.max(0.20, dur);
  }

  private applyKnockback(target: MechaRuntime, dirX: number, dirZ: number, distance: number): void {
    const speed = Math.max(
      COMBAT_RULES_CONFIG.knockbackMinSpeed,
      distance * COMBAT_RULES_CONFIG.knockbackSpeedFactor,
    );
    target.knockbackVx = dirX * speed;
    target.knockbackVz = dirZ * speed;
    target.knockbackRemaining = distance;
  }

  private recordDamageHudFeedback(
    target: MechaRuntime,
    hpDmgDealt: number,
    shieldDmgDealt: number,
    tier: 'light' | 'heavy' | 'break' | 'ult',
    tag?: string,
  ): void {
    const kf = this.kungFu[target.slot];
    const holdSec =
      tier === 'ult' ? 0.42 : tier === 'heavy' || tier === 'break' ? 0.30 : 0.16;
    if (hpDmgDealt > 0) {
      kf.hpDelayHoldTimer = Math.max(kf.hpDelayHoldTimer, holdSec);
    }
    if (hpDmgDealt >= 1 || tier === 'break' || tier === 'ult') {
      kf.lastDamageSeq += 1;
      kf.lastDamageAmount = Math.max(
        1,
        Math.round(hpDmgDealt >= 1 ? hpDmgDealt : shieldDmgDealt),
      );
      kf.lastDamageTier = tier;
      kf.lastDamageTag = tag;
    }
  }

  private startSkidKnockback(
    target: MechaRuntime,
    dirX: number,
    dirZ: number,
    distance: number,
    duration = 0.65,
    autoDashBack = true,
    skidPower = 2.8,
    fall: 'heavy' | 'ultimate' | null = null,
  ): void {
    const kf = this.kungFu[target.slot];
    if (kf.subAction === 'ULT_TELEGRAPH') {
      this.cancelUltTelegraph(target, ULT_TELEGRAPH_BREAK_RETRY_CD);
    }
    const dir = normalize2D(dirX, dirZ);
    target.action = 'IDLE';
    target.actionTimer = 0;
    target.actionDuration = 0;
    target.actionMeta = null;
    target.isParryWindow = false;
    target.parryWindowTimer = 0;
    target.knockbackRemaining = 0;
    target.knockbackVx = 0;
    target.knockbackVz = 0;

    // 面对着击退来源双脚死撑犁地后滑（参考片 00:10 同款！）
    target.facingX = -dir.x;
    target.facingZ = -dir.z;

    kf.subAction = 'SKID_KNOCKBACK';
    kf.skidKnockdown = fall !== null;
    if (fall) {
      // 大招落地更重。撑起上身前免受追打，避免躺地时被轻击直接拉回站姿。
      duration = Math.max(duration, fall === 'ultimate' ? 1.45 : 1.1);
      target.invincibleTimer = Math.max(target.invincibleTimer, duration * 0.71);
    }
    kf.subDuration = duration;
    kf.subTimer = duration;
    kf.subElapsed = 0;
    kf.airHeight = 0;
    kf.fistChargeGlow = 0;
    kf.skidDirX = dir.x;
    kf.skidDirZ = dir.z;
    kf.skidTotalDist = distance;
    kf.skidPrevFrac = 0;
    kf.skidSparkTimer = 0;
    kf.skidScorchTimer = 0;
    kf.skidPower = skidPower;
    kf.skidAutoDashAfter = autoDashBack && !fall;

    // 起始落地滑行扬尘与火星
    this.tmpPosA.set(target.x, 0.14, target.z);
    this.tmpDir.set(-dir.x, 0.35, -dir.z).normalize();
    this.art.vfx.spawnHitSparks(this.tmpPosA, this.tmpDir, SPARK_ORANGE_GOLD, 16, 1.0);
    this.art.vfx.spawnSmokeBurst?.(this.tmpPosA, 5, 0.9);
  }

  private isWithinFrontGuardArc(target: MechaRuntime, originX: number, originZ: number): boolean {
    const toOrigin = normalize2D(originX - target.x, originZ - target.z);
    const dot = target.facingX * toOrigin.x + target.facingZ * toOrigin.z;
    return dot >= FRONT_GUARD_COS;
  }

  // ============================================================================
  // 核心伤害、闪身弹反、破盾、核心碎裂与犁地轰飞结算
  // ============================================================================

  private applyDamage(
    attacker: MechaRuntime | null,
    target: MechaRuntime,
    params: DamageParams,
  ): { outcome: DamageOutcome; effectiveTotal: number } {
    const {
      baseDamage,
      shieldMultiplier = 1.0,
      shieldPierceRatio = 0,
      knockback = 0,
      hitstun = 0,
      isHeavyKnockdown = false,
      triggerSkid = false,
      skidDuration = 0.65,
      skidPower = 2.8,
      isUltimate = false,
      isWallOrBurn = false,
      bypassesShield = false,
      sourceType = 'melee',
      attackOriginX = attacker ? attacker.x : target.x,
      attackOriginZ = attacker ? attacker.z : target.z,
      impactY = 2.05,
      hitstopFrames,
      hitstopSec,
      hitstopKey,
      slowMoScale,
      slowMoDurationSec,
      shakeAmplitudeOverride,
      shakeDurationOverrideSec,
      allowCrit = false,
      guardDamageReductionOverride,
      suppressShake = false,
    } = params;

    if (target.hp <= 0) return { outcome: 'DEAD', effectiveTotal: 0 };

    if (!isWallOrBurn && target.invincibleTimer > 0) {
      return { outcome: 'EVADED', effectiveTotal: 0 };
    }

    const inFrontArc = isWallOrBurn
      ? false
      : this.isWithinFrontGuardArc(target, attackOriginX, attackOriginZ);

    // 1. 闪身弹反反击检查（非必杀、0.15s 完美窗、内置冷却控制 1.5~2.0 次/局）
    if (
      !isWallOrBurn &&
      !isUltimate &&
      target.action === 'GUARD' &&
      target.isParryWindow &&
      target.parryWindowTimer > 0 &&
      target.parryInternalCd <= 0 &&
      inFrontArc &&
      attacker
    ) {
      return {
        outcome: this.resolvePerfectParry(attacker, target),
        effectiveTotal: 0,
      };
    }

    // 2. 全局增伤倍率 (T=60s Overdrive ×1.35) + 在线养成全属性增伤/暴击（离线恒为 1.0，零行为漂移；大招严格禁止暴击！）
    let dmg = baseDamage;
    const attackerOnlineMod =
      !isWallOrBurn && attacker ? this.getOnlineSlotModifiers(attacker.slot) : null;
    if (attackerOnlineMod) {
      const isSkillHit =
        isUltimate ||
        sourceType === 'heavy' ||
        sourceType === 'ultimate' ||
        sourceType === 'parryCounter';
      const rawMult = isSkillHit
        ? attackerOnlineMod.skillMult ?? attackerOnlineMod.damageMult ?? 1
        : attackerOnlineMod.damageMult ?? 1;
      if (Number.isFinite(rawMult) && rawMult > 0 && rawMult !== 1) {
        dmg *= rawMult;
      }
    }
    if (!isWallOrBurn && attacker && this.overdriveActive) {
      dmg *= MATCH_CONFIG.overdrive.damageMultiplier;
    }
    const onlineCritBonus =
      attackerOnlineMod?.critBonus &&
      Number.isFinite(attackerOnlineMod.critBonus) &&
      attackerOnlineMod.critBonus > 0
        ? attackerOnlineMod.critBonus
        : 0;
    const effectiveCritChance = attacker ? attacker.def.stats.critChance + onlineCritBonus : 0;
    if (
      !isWallOrBurn &&
      !isUltimate &&
      (allowCrit || onlineCritBonus > 0) &&
      attacker &&
      effectiveCritChance > 0 &&
      this.rng() < effectiveCritChance
    ) {
      const critMult =
        attacker.def.stats.critMultiplier > 1 ? attacker.def.stats.critMultiplier : 1.35;
      dmg *= critMult;
    }

    // 3. 硬派交叉格挡 / 爆拳大招霸体 / 招式轻霸体（如泰坦铁山靠冲撞）减伤
    const targetKfPre = this.kungFu[target.slot];
    const isGuardingFront = !isWallOrBurn && target.action === 'GUARD' && inFrontArc;
    const isSuperArmor =
      !isWallOrBurn &&
      (target.action === 'ULTIMATE_ACTIVE' || target.action === 'ULTIMATE_FREEZE');
    const isSkillSuperArmor =
      !isWallOrBurn &&
      !isUltimate &&
      targetKfPre.subAction === 'SPIN_KICK' &&
      Boolean(target.skills.offense[0].superArmor);

    if (isGuardingFront) {
      const defSpec = target.skills.defense.defenseSpec;
      const normalGuardRed =
        defSpec?.guardDamageReduction ?? COMBAT_RULES_CONFIG.activeGuard.damageReduction;
      const ultGuardRed =
        guardDamageReductionOverride ??
        attacker?.skills.ultimate.ultimateSpec?.guardDamageReduction ??
        0.35;
      const guardReduction = isUltimate ? ultGuardRed : normalGuardRed;
      dmg *= 1 - guardReduction;
    } else if (isSuperArmor) {
      dmg *= 1 - COMBAT_RULES_CONFIG.ultimate.superArmorDamageReduction;
    } else if (isSkillSuperArmor) {
      dmg *= 0.70;
    }

    // 4. 护盾与主装甲结算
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
      target.shieldRegenDelayTimer = this.overdriveActive
        ? COMBAT_RULES_CONFIG.shield.regenDelayOverdrive
        : COMBAT_RULES_CONFIG.shield.regenDelayNormal;
    }

    // 5. 50% CORE SHATTER 觉醒截断保护
    const halfHp = target.cfg.maxHp * MATCH_CONFIG.coreShatter.triggerHpRatio;
    const prevHp = target.hp;
    target.hp = Math.max(0, target.hp - hpDmgDealt);

    const hitNormal = normalize2D(target.x - attackOriginX, target.z - attackOriginZ);
    const targetKf = this.kungFu[target.slot];
    const hitY = impactY + targetKf.airHeight * 0.5;
    this.tmpPosA.set(target.x - hitNormal.x * 0.65, hitY, target.z - hitNormal.z * 0.65);
    this.tmpDir.set(-hitNormal.x, 0.25, -hitNormal.z).normalize();

    if (!target.coreShattered && target.hp <= halfHp) {
      hpDmgDealt = Math.max(0, prevHp - halfHp);
      target.hp = halfHp;
      target.coreShattered = true;
      target.phase2 = true;
      triggeredCoreShatter = true;
      triggeredArmorBreak = false;

      target.armorBreakStunTimer = 0;
      target.shieldBroken = false;
      target.shieldRebootTimer = 0;
      target.invincibleTimer = Math.max(
        target.invincibleTimer,
        target.def.stats.coreShatterInvincibleSec,
      );
      target.shield = Math.min(
        target.cfg.maxShield,
        target.shield + target.cfg.maxShield * MATCH_CONFIG.coreShatter.shieldRestoreRatio,
      );
      target.ult = Math.min(
        COMBAT_RULES_CONFIG.ultimate.max,
        target.ult + target.def.stats.coreShatterUltimateGain,
      );
      // 碎核触发立即安全取消 0.40s 爆拳预兆（保留 100% 能量 + 0.85s AI 重试冷却）
      this.cancelUltTelegraph(target, ULT_TELEGRAPH_BREAK_RETRY_CD);
      const opp = this.getOpponent(target);
      const pushDir = normalize2D(opp.x - target.x, opp.z - target.z);
      if (isUltimate && attacker) {
        // v4.3 防吞：大招打过 50% 碎核线时仍让受击方吃满大招轰飞犁地，绝不打断/反推施法者！
        this.startSkidKnockback(
          target,
          -pushDir.x,
          -pushDir.z,
          Math.max(11.5, knockback),
          skidDuration,
          true,
          skidPower,
          'ultimate',
        );
      } else {
        targetKf.subAction = 'NONE';
        targetKf.airHeight = 0;
        target.action = 'CORE_SHATTER';
        target.actionTimer = 0.22;
        target.actionDuration = 0.22;
        target.actionMeta = null;
        this.startSkidKnockback(opp, pushDir.x, pushDir.z, 7.5, 0.50, true, 2.8);
      }

      const burstColor = target.def.palette.fistGlow.activeHex;
      this.tmpPosB.set(target.x, 2.1, target.z);
      this.tmpDir.set(0, 1, 0);
      this.art.vfx.spawnCoreShatter(this.tmpPosB, burstColor);
      this.tmpPosA.set(target.x, 0.2, target.z);
      this.art.vfx.spawnSmokeBurst?.(this.tmpPosA, 8, 1.25);
      this.art.vfx.spawnFloorScorch?.(this.tmpPosA, 'crater', burstColor, 3.4, target.yaw);
      this.art.vfx.spawnMetalDebris?.(this.tmpPosB, this.tmpDir, 14, 0x2c3340);
      this.art.vfx.spawnShockwave(this.tmpPosB, AIR_SHOCK_WHITE, 10.5, 0.55);
      this.art.arena.triggerFloorImpact(target.x, target.z, burstColor, 1.3);
      this.art.audio.playSfx('core_shatter', 1.0);
      this.tmpShakeDir.set(pushDir.x, 0.2, pushDir.z).normalize();
      this.applyHitFeedback(COMBAT_FEEL_CONFIG.coreShatter, this.tmpShakeDir, suppressShake);
      if (isUltimate) {
        const ultFeel = this.resolveHitFeedbackSpec(
          hitstopKey ?? 'ultimateImpact',
          hitstopSec,
          slowMoScale,
          slowMoDurationSec,
          shakeAmplitudeOverride,
          shakeDurationOverrideSec,
        );
        this.applyHitFeedback(ultFeel, this.tmpShakeDir, true);
      }
      this.directorCam.triggerEvent({
        type: 'core_shatter',
        priority: 2,
        focusUnit: target.id,
        otherUnit: opp.id,
        focusSlot: target.slot,
        otherSlot: opp.slot,
        focusPos: { x: target.x, y: 2.1, z: target.z },
        duration: CAMERA_CONFIG.breakZoom.durationSec,
        shakeIntensity: 0,
      });
      this.pushBanner(
        'core_shatter',
        '二阶段觉醒',
        `${target.def.displayName} 突破极限`,
        target.def.themeCss.accentSoft,
        1.75,
        target.id,
        target.slot,
      );
    } else if (triggeredArmorBreak) {
      target.shieldBroken = true;
      target.stats.armorBreaksSuffered += 1;
      if (attacker) {
        attacker.stats.armorBreaksInflicted += 1;
        attacker.meleeCd *= COMBAT_RULES_CONFIG.shield.armorBreakAttackerCooldownKeepRatio;
        attacker.attackCadenceTimer = 0;
      }

      if (!isSuperArmor) {
        // 破盾触发立即安全取消 0.40s 爆拳预兆（保留 100% 能量 + 0.85s AI 重试冷却）
        this.cancelUltTelegraph(target, ULT_TELEGRAPH_BREAK_RETRY_CD);
        target.armorBreakStunTimer = COMBAT_RULES_CONFIG.shield.armorBreakStunDuration;
        target.shieldRebootTimer = 0;
        if (isUltimate && attacker && target.hp > 0) {
          // P0 防吞演出：终极必杀打穿护盾时，仍必须完整执行大招轰飞犁地，不被原地破盾状态覆盖！
          this.startSkidKnockback(
            target,
            hitNormal.x,
            hitNormal.z,
            Math.max(11.5, knockback),
            skidDuration,
            true,
            skidPower,
            'ultimate',
          );
        } else {
          targetKf.subAction = 'NONE';
          targetKf.airHeight = 0;
          target.action = 'ARMOR_BREAK';
          target.actionTimer = COMBAT_RULES_CONFIG.shield.armorBreakStunDuration;
          target.actionDuration = COMBAT_RULES_CONFIG.shield.armorBreakStunDuration;
          target.actionMeta = null;
        }
      } else {
        target.armorBreakStunTimer = 0;
        target.shieldRebootTimer = COMBAT_RULES_CONFIG.shield.rebootCooldown;
      }

      const shieldColor = target.def.palette.fistGlow.activeHex;
      this.tmpPosB.set(target.x, 2.05, target.z);
      this.tmpDir.set(hitNormal.x, 0.45, hitNormal.z).normalize();
      this.art.vfx.spawnShieldBreak(this.tmpPosB, shieldColor, 34);
      this.tmpPosA.set(target.x, 0.2, target.z);
      this.art.vfx.spawnSmokeBurst?.(this.tmpPosA, 7, 1.15);
      this.art.vfx.spawnFloorScorch?.(this.tmpPosA, 'crater', shieldColor, 2.8, target.yaw);
      this.art.vfx.spawnHitSparks(this.tmpPosB, this.tmpDir, SPARK_ORANGE_GOLD, 32, 1.3);
      this.art.vfx.spawnShockwave(this.tmpPosB, AIR_SHOCK_WHITE, 8.5, 0.48);
      this.art.arena.triggerFloorImpact(target.x, target.z, shieldColor, 1.15);
      this.art.audio.playSfx('guard_break', 1.0);
      this.tmpShakeDir.set(hitNormal.x, 0.15, hitNormal.z).normalize();
      // P0 防吞演出：大招触发破盾时，必须按大招规格执行硬顿帧 + 微慢放！
      const breakFeel = isUltimate
        ? this.resolveHitFeedbackSpec(
            hitstopKey ?? 'ultimateImpact',
            hitstopSec,
            slowMoScale,
            slowMoDurationSec,
            shakeAmplitudeOverride,
            shakeDurationOverrideSec,
          )
        : COMBAT_FEEL_CONFIG.armorBreak;
      this.applyHitFeedback(breakFeel, this.tmpShakeDir, suppressShake || target.hp <= 0);
      if (!isSuperArmor) {
        const oppBreak = this.getOpponent(target);
        this.directorCam.triggerEvent({
          type: 'armor_break',
          priority: 2,
          focusUnit: target.id,
          otherUnit: oppBreak.id,
          focusSlot: target.slot,
          otherSlot: oppBreak.slot,
          focusPos: { x: target.x, y: 2.05, z: target.z },
          duration: CAMERA_CONFIG.breakZoom.durationSec,
          shakeIntensity: 0,
        });
      }
      this.pushBanner(
        'armor_break',
        '破防！',
        `${target.def.displayName} 防御击碎`,
        '#E2E8F0',
        1.55,
        attacker?.id,
        attacker?.slot,
      );
    } else if (
      (!isGuardingFront || isUltimate) &&
      !isSuperArmor &&
      !isSkillSuperArmor &&
      !isWallOrBurn &&
      (targetKf.subAction !== 'ULT_TELEGRAPH' || isUltimate)
    ) {
      // 普通轻/中击不打断 0.40s 爆拳预兆（轻霸体免常规硬直与击退，正常扣盾/扣血）；大招强制贯通轰飞
      // 重击轰飞进入双脚犁地火星滑行 (skid_knockback)！
      if ((triggerSkid || knockback >= 6.5) && attacker && target.hp > 0) {
        this.startSkidKnockback(
          target,
          hitNormal.x,
          hitNormal.z,
          Math.max(7.2, knockback),
          skidDuration,
          true,
          skidPower,
          isUltimate ? 'ultimate' : isHeavyKnockdown ? 'heavy' : null,
        );
        if (isHeavyKnockdown && target.armorBreakStunTimer <= 0) {
          target.invincibleTimer = Math.max(
            target.invincibleTimer,
            COMBAT_RULES_CONFIG.heavyKnockdownResetInvulnSec,
          );
        }
      } else {
        if (hitstun > 0 && target.action !== 'ARMOR_BREAK') {
          targetKf.subAction = 'NONE';
          targetKf.airHeight = 0;
          target.action = 'HITSTUN';
          target.actionTimer = Math.max(target.actionTimer, hitstun);
          target.actionDuration = target.actionTimer;
          target.actionMeta = null;
        }
        if (knockback > 0 && attacker) {
          this.applyKnockback(target, hitNormal.x, hitNormal.z, knockback);
        }
        if (isHeavyKnockdown && target.armorBreakStunTimer <= 0) {
          target.invincibleTimer = Math.max(
            target.invincibleTimer,
            COMBAT_RULES_CONFIG.heavyKnockdownResetInvulnSec,
          );
        }
      }
    }

    // 6. 铁拳打击视听反馈：“啪-啪-砰!!”顿帧/微慢放反差 + 拳锋橘金火星雨 + 闷重铁拳音效
    if (!isWallOrBurn && !triggeredCoreShatter && !triggeredArmorBreak) {
      const isHeavy = isHeavyKnockdown || triggerSkid || isUltimate;
      const targetRig = this.getRig(target.slot);
      if (isGuardingFront && !isUltimate) {
        const defSkill = target.skills.defense;
        target.shieldHitFlash = isHeavy ? 0.42 : 0.30;
        targetRig.triggerShieldHit(this.tmpDir, false);
        this.tmpPosB.set(
          this.tmpPosA.x,
          Math.min(this.tmpPosA.y, 1.55 + targetKf.airHeight * 0.5),
          this.tmpPosA.z,
        );
        if (this.art.vfx.spawnSkillVfx) {
          this.art.vfx.spawnHitSparks(this.tmpPosB, this.tmpDir, SPARK_HOT_GOLD, 6, 0.48);
          this.tmpTargetPos.set(
            attacker ? attacker.x : target.x - hitNormal.x * 2.2,
            this.tmpPosB.y,
            attacker ? attacker.z : target.z - hitNormal.z * 2.2,
          );
          this.art.vfx.spawnSkillVfx(
            defSkill.vfxPreset,
            this.tmpPosB,
            this.tmpDir,
            this.tmpTargetPos,
            this.getAccentHex(target),
            0.86,
            target.id,
          );
        } else {
          this.art.vfx.spawnHitSparks(this.tmpPosA, this.tmpDir, SPARK_HOT_GOLD, 18, 0.9);
        }
        this.art.audio.playSfx('shield_block', isHeavy ? 1.0 : 0.78);
        if (defSkill.sfxPreset !== 'shield_block') {
          this.art.audio.playSfx(defSkill.sfxPreset, isHeavy ? 0.92 : 0.72);
        }
        this.hitstopTimer = Math.max(
          this.hitstopTimer,
          isHeavy ? 0.050 : COMBAT_FEEL_CONFIG.lightHit.hitstopSec,
        );
      } else {
        if (hitShield || isGuardingFront) {
          target.shieldHitFlash = 0.78;
          targetRig.triggerShieldHit(this.tmpDir, false);
        }
        if (!hitShield || isUltimate) {
          target.hitFlash = isUltimate ? 0.82 : 0.55;
          targetRig.triggerHitFlash(isUltimate ? 0.82 : 0.58);
          if (sourceType !== 'parryCounter' && !isUltimate) {
            this.art.vfx.spawnMetalDebris?.(this.tmpPosA, this.tmpDir, isHeavy ? 12 : 5, 0x363d4a);
          }
        }

        // 拳锋橘金火星雨（大招命中火花已由 ULTIMATE_ACTIVE 48 粒高规爆裂发射）
        if (sourceType !== 'parryCounter' && !isUltimate) {
          this.art.vfx.spawnHitSparks(
            this.tmpPosA,
            this.tmpDir,
            isHeavy ? SPARK_ORANGE_GOLD : SPARK_HOT_GOLD,
            isHeavy ? 38 : 22,
            isHeavy ? 1.4 : 1.0,
          );
        }

        const resolvedFeel = this.resolveHitFeedbackSpec(
          hitstopKey ?? (isUltimate ? 'ultimateImpact' : isHeavy ? 'heavyHit' : 'lightHit'),
          hitstopSec ?? (hitstopFrames !== undefined ? hitstopFrames / 60 : undefined),
          slowMoScale,
          slowMoDurationSec,
          shakeAmplitudeOverride,
          shakeDurationOverrideSec,
        );

        if (isUltimate) {
          this.tmpShakeDir.set(hitNormal.x, 0.15, hitNormal.z).normalize();
          this.applyHitFeedback(resolvedFeel, this.tmpShakeDir, suppressShake || target.hp <= 0);
        } else if (isHeavy) {
          this.art.vfx.spawnMuzzleShockRing?.(this.tmpPosA, this.tmpDir, AIR_SHOCK_WHITE, 1.55);
          this.tmpPosB.set(target.x, 0.16, target.z);
          this.art.vfx.spawnSmokeBurst?.(this.tmpPosB, 5, 0.95);
          this.art.vfx.spawnShockwave(this.tmpPosA, AIR_SHOCK_WHITE, 5.8, 0.36);
          this.art.arena.triggerFloorImpact(target.x, target.z, SPARK_ORANGE_GOLD, 0.95);
          this.art.audio.playSfx('melee_hit', 1.0);
          this.tmpShakeDir.set(hitNormal.x, 0.1, hitNormal.z).normalize();
          this.applyHitFeedback(resolvedFeel, this.tmpShakeDir, suppressShake || target.hp <= 0);
        } else {
          if (sourceType !== 'parryCounter') {
            this.art.vfx.spawnMuzzleShockRing?.(this.tmpPosA, this.tmpDir, AIR_SHOCK_WHITE, 0.95);
          }
          this.art.audio.playSfx('melee_hit', 0.78);
          this.applyHitFeedback(resolvedFeel, undefined, true);
        }
      }
    }

    // 6.5 v4.3 Hold-Then-Snap 白块血条滞留与重创徽记字段更新（过滤缩圈低额持续灼烧 tick）
    if (!(isWallOrBurn && baseDamage < 5)) {
      const isHeavyForHud =
        isHeavyKnockdown ||
        triggerSkid ||
        sourceType === 'heavy' ||
        sourceType === 'parryCounter' ||
        hpDmgDealt >= 26;
      const dmgTier: 'light' | 'heavy' | 'break' | 'ult' = isUltimate
        ? 'ult'
        : triggeredCoreShatter || triggeredArmorBreak
        ? 'break'
        : isHeavyForHud
        ? 'heavy'
        : 'light';
      const dmgTag = triggeredCoreShatter
        ? '碎核'
        : triggeredArmorBreak
        ? '破防'
        : isUltimate || hpDmgDealt >= 120
        ? '重创!'
        : undefined;
      this.recordDamageHudFeedback(target, hpDmgDealt, shieldDmgDealt, dmgTier, dmgTag);
    }

    // 7. 必杀充能与战绩统计
    const effectiveTotal = shieldDmgDealt + hpDmgDealt;
    const ultChargeBase =
      hpDmgDealt + shieldDmgDealt * COMBAT_RULES_CONFIG.ultimate.shieldDamageChargeWeight;

    if (attacker && !isWallOrBurn) {
      attacker.stats.damageDealt += effectiveTotal;
      attacker.stats.shieldDamageDealt += shieldDmgDealt;
      target.stats.damageTaken += effectiveTotal;
      const attackerEnergyMod = this.getOnlineSlotModifiers(attacker.slot);
      const attackerEnergyMult =
        attackerEnergyMod?.energyRegenBonus &&
        Number.isFinite(attackerEnergyMod.energyRegenBonus) &&
        attackerEnergyMod.energyRegenBonus > 0
          ? 1 + attackerEnergyMod.energyRegenBonus
          : 1;
      const activeUltGain =
        (ultChargeBase / 100) *
        COMBAT_RULES_CONFIG.ultimate.gainPer100DamageDealt *
        attackerEnergyMult;
      attacker.ult = Math.min(COMBAT_RULES_CONFIG.ultimate.max, attacker.ult + activeUltGain);
      this.lastAttackerSlot = attacker.slot;
      this.lastAttacker = attacker.id;
      this.timeSinceLastValidHit = 0;

      if (!isGuardingFront) {
        attacker.comboCount += 1;
        attacker.comboResetTimer = 2.1;
        if (attacker.comboCount > attacker.stats.maxCombo) {
          attacker.stats.maxCombo = attacker.comboCount;
        }
      }
    } else if (isWallOrBurn) {
      target.stats.damageTaken += effectiveTotal;
    }

    if (!isWallOrBurn) {
      if (isGuardingFront && !isUltimate) {
        // DEFENSE 规则：普通防守成功攒 guardEnergyGain（完美防守严格 2× 翻倍；内置节流防连击刷爆大招）
        const defSpec = target.skills.defense.defenseSpec;
        if (
          defSpec &&
          !targetKf.guardEnergyGrantedThisStance &&
          targetKf.guardEnergyCd <= 0
        ) {
          targetKf.guardEnergyGrantedThisStance = true;
          targetKf.guardEnergyCd = GUARD_ENERGY_COOLDOWN_SEC;
          target.ult = Math.min(
            COMBAT_RULES_CONFIG.ultimate.max,
            target.ult + defSpec.guardEnergyGain,
          );
        }
      } else {
        target.ult = Math.min(
          COMBAT_RULES_CONFIG.ultimate.max,
          target.ult +
            (ultChargeBase / 100) * COMBAT_RULES_CONFIG.ultimate.gainPer100DamageTaken,
        );
      }
    }

    const outcome: DamageOutcome = triggeredCoreShatter
      ? 'CORE_SHATTER'
      : triggeredArmorBreak
      ? 'ARMOR_BREAK'
      : isGuardingFront
      ? 'GUARDED'
      : 'HIT';

    return { outcome, effectiveTotal };
  }

  /** 硬派闪身弹反反击拳（严格读取 DEFENSE.defenseSpec，完美防守能量收益严格 2× 翻倍！） */
  private resolvePerfectParry(
    attacker: MechaRuntime,
    defender: MechaRuntime,
  ): DamageOutcome {
    const defSpec = defender.skills.defense.defenseSpec;
    defender.parryInternalCd = defSpec?.perfectInternalCooldownSec ?? 8.2;
    defender.isParryWindow = false;
    defender.parryWindowTimer = 0;
    defender.parryFlash = 1.0;
    defender.attackCadenceTimer = 0;
    defender.stats.perfectParries += 1;

    const dx = attacker.x - defender.x;
    const dz = attacker.z - defender.z;
    const dist = Math.hypot(dx, dz);
    const dir = normalize2D(dx, dz);
    defender.facingX = dir.x;
    defender.facingZ = dir.z;
    defender.yaw = Math.atan2(dir.x, dir.z);

    this.tmpDir.set(dir.x, 0.2, dir.z).normalize();
    const attack = attacker.actionMeta;
    this.parryContact = {
      defenderSlot: defender.slot,
      guardHand: 'leftHand',
      incomingHand: attack?.kind === 'MELEE'
        ? (attack.step.stepIndex === 1 ? 'leftHand' : 'rightHand')
        : (attack?.kind === 'DASH_ATTACK' ? 'rightHand' : null),
      emitted: false,
      releaseElapsed: 0,
    };
    this.getRig(defender.slot).triggerShieldHit(this.tmpDir, true);
    this.art.pipeline.triggerChromaticPulse(0.40);
    this.art.audio.playSfx('perfect_parry', 1.0);
    const defSkill = defender.skills.defense;
    if (defSkill.sfxPreset !== 'perfect_parry') {
      this.art.audio.playSfx(defSkill.sfxPreset, 0.95);
    }

    // 锁死反击主角特写慢放 (0.120s 硬顿帧 + 0.25x / 0.35s 慢放 + 0.12/0.11 单向顿震)
    const parryDir = normalize2D(attacker.x - defender.x, attacker.z - defender.z);
    this.tmpShakeDir.set(parryDir.x, 0.15, parryDir.z).normalize();
    this.applyHitFeedback(COMBAT_FEEL_CONFIG.perfectParry, this.tmpShakeDir);
    this.directorCam.triggerEvent({
      type: 'perfect_parry',
      priority: 1,
      focusUnit: defender.id,
      otherUnit: attacker.id,
      focusSlot: defender.slot,
      otherSlot: attacker.slot,
      focusPos: { x: defender.x, y: 2.1, z: defender.z },
      duration: 0.75,
      shakeIntensity: 0,
    });
    this.pushBanner(
      'perfect_parry',
      '闪身反击！',
      `${defender.def.displayName} 完美弹反`,
      '#FFD24C',
      1.4,
      defender.id,
      defender.slot,
    );

    const boostRestore = defSpec?.perfectBoostRestore ?? 35;
    // 核心规则：完美防守能量收益严格 = 普通防守 × perfectDefenseEnergyMultiplier (2×)！
    const perfectEnergyGain = defSpec
      ? defSpec.guardEnergyGain * defSpec.perfectDefenseEnergyMultiplier
      : 12;
    defender.boost = Math.min(COMBAT_RULES_CONFIG.boost.max, defender.boost + boostRestore);
    defender.ult = Math.min(COMBAT_RULES_CONFIG.ultimate.max, defender.ult + perfectEnergyGain);

    const defKf = this.kungFu[defender.slot];
    defKf.subAction = 'NONE';
    defKf.airHeight = 0;
    defKf.fistChargeGlow = 0.65;
    defender.action = 'PARRY_COUNTER';
    defender.actionTimer = 0.28;
    defender.actionDuration = 0.28;
    defender.actionMeta = null;
    defender.invincibleTimer = Math.max(defender.invincibleTimer, 0.32);

    const attKf = this.kungFu[attacker.slot];
    attKf.subAction = 'NONE';
    attKf.airHeight = 0;
    const staggerSec = defSpec?.perfectStaggerSec ?? 0.68;
    attacker.action = 'PARRY_STAGGER';
    attacker.actionTimer = staggerSec;
    attacker.actionDuration = staggerSec;
    attacker.actionMeta = null;

    this.applyKnockback(attacker, dir.x, dir.z, 3.6);

    // 贴身致命反击直拳伤害（读取 defenseSpec，沿用弹反单次顿震防叠加）
    const counterRange = defSpec?.counterRange ?? 5.4;
    if (dist <= counterRange) {
      const counterDmg = defSpec?.counterDamage ?? 32;
      this.applyDamage(defender, attacker, {
        baseDamage: counterDmg,
        shieldMultiplier: defSpec?.counterShieldMultiplier ?? 1.15,
        knockback: 0,
        hitstun: 0,
        sourceType: 'parryCounter',
        attackOriginX: defender.x,
        attackOriginZ: defender.z,
        hitstopSec: COMBAT_FEEL_CONFIG.heavyHit.hitstopSec,
        allowCrit: defSpec?.counterAllowCrit ?? false,
        suppressShake: true,
      });
    }

    this.timeSinceLastValidHit = 0;
    return 'PARRIED';
  }

  private updateParryContact(releaseDt: number): void {
    const state = this.parryContact;
    if (!state) return;
    const defender = this.getMechaBySlot(state.defenderSlot);
    const attacker = this.getOpponent(defender);
    const guardRig = this.getRig(defender.slot);
    const attackRig = this.getRig(attacker.slot);
    let contact: THREE.Vector3;
    if (state.incomingHand) {
      const counter = defender.action === 'PARRY_COUNTER';
      const stagger = attacker.action === 'PARRY_STAGGER';
      const fighting = this.phase === 'fighting' || this.phase === 'overdrive';
      if (state.emitted && (!fighting || (!counter && !stagger))) {
        this.parryContact = null;
        return;
      }
      // A new attack can begin while the opponent is still recoiling. Only separate overlapping gloves then.
      const blend = counter && stagger ? 1 - THREE.MathUtils.smoothstep(state.releaseElapsed, 0, 0.16) : 0;
      contact = alignParryContact(guardRig, attackRig, {
        guardHand: state.guardHand,
        incomingHand: state.incomingHand,
        cameraPos: this.directorCam.camera.position,
        blend,
        surfaceClearance: 0.004,
      }, this.tmpPosA);
      // Draw the held contact on the first moving frame, then advance the release.
      if (state.emitted && this.hitstopTimer <= 0) state.releaseElapsed += releaseDt;
    } else {
      // Kicks and two-handed impacts have no single attacking glove to register.
      const left = guardRig.getSocketWorldPos('leftHand', this.tmpPosA);
      const right = guardRig.getSocketWorldPos('rightHand', this.tmpPosB);
      const a = attackRig.getSocketWorldPos('leftHand', this.tmpTargetPos);
      const b = attackRig.getSocketWorldPos('rightHand', this.tmpRightHand);
      const dl = Math.min(left.distanceToSquared(a), left.distanceToSquared(b));
      const dr = Math.min(right.distanceToSquared(a), right.distanceToSquared(b));
      contact = dl <= dr ? left : right;
      this.parryContact = null;
    }
    if (state.emitted) return;
    state.emitted = true;
    this.tmpDir.set(attacker.x - defender.x, 0, attacker.z - defender.z).normalize();
    this.art.vfx.spawnParryBurst(contact, SPARK_HOT_GOLD);
    this.art.vfx.spawnShockwave(contact, AIR_SHOCK_WHITE, 0.62, 0.09, this.tmpDir);
    const defSkill = defender.skills.defense;
    this.tmpTargetPos.set(attacker.x, contact.y, attacker.z);
    this.art.vfx.spawnSkillVfx?.(
      defSkill.vfxPreset,
      contact,
      this.tmpDir,
      this.tmpTargetPos,
      this.getAccentHex(defender),
      1.2,
      defender.id,
    );
    this.art.arena.triggerFloorImpact(contact.x, contact.z, SPARK_HOT_GOLD, 0.20);
  }

  // ============================================================================
  // 功夫招式起手：冲刺 · 三连拳 · 旋风飞踢 · 凌空下砸 · 双拳角力 · 终极蓄力爆拳
  // ============================================================================

  private startDash(m: MechaRuntime, dirX: number, dirZ: number, followUpAttack = false): boolean {
    const st = m.def.stats;
    if (m.dashCd > 0 || m.overheatTimer > 0 || m.boost < st.dashBoostCost) return false;
    m.boost -= st.dashBoostCost;
    m.boostRegenDelayTimer = COMBAT_RULES_CONFIG.boost.regenDelay;
    if (m.boost <= 0.01) {
      m.boost = 0;
      m.overheatTimer = COMBAT_RULES_CONFIG.boost.overheatLockDuration;
    }
    m.dashCd = st.dashCooldown;
    m.invincibleTimer = Math.max(m.invincibleTimer, st.dashInvincibleSec);
    const dir = normalize2D(dirX, dirZ);
    m.facingX = dir.x;
    m.facingZ = dir.z;
    m.yaw = Math.atan2(dir.x, dir.z);
    const dashDur = st.dashDuration;
    const dashDist = st.dashDistance;
    m.action = 'DASH';
    m.actionTimer = dashDur;
    m.actionDuration = dashDur;
    m.actionMeta = {
      kind: 'DASH',
      vx: (dir.x * dashDist) / dashDur,
      vz: (dir.z * dashDist) / dashDur,
      followUpAttack,
      afterimageCountEmitted: 0,
    };

    // 记录起跑坐标，等高速冲出 >= 1.45m 后再于身后生成残影，绝不在原地叠影糊脸
    const kf = this.kungFu[m.slot];
    kf.lastAfterimageX = m.x;
    kf.lastAfterimageZ = m.z;
    kf.lastAfterimageTime = this.matchClock;

    this.art.audio.playSfx('dash_boost', 0.85);
    this.tmpPosA.set(m.x, 0.14, m.z);
    this.art.vfx.spawnSmokeBurst?.(this.tmpPosA, 4, 0.72);
    return true;
  }

  private startMeleeStep(m: MechaRuntime, opp: MechaRuntime, stepIdx: 1 | 2 | 3): boolean {
    const steps = m.skills.basicCombo.comboSteps;
    if (!steps) return false;
    const step = steps[stepIdx - 1];

    const dir = normalize2D(opp.x - m.x, opp.z - m.z);
    m.facingX = dir.x;
    m.facingZ = dir.z;
    m.action = 'MELEE';
    const totalDur = step.startup + step.active + step.recovery;
    m.actionTimer = totalDur;
    m.actionDuration = totalDur;
    m.actionMeta = {
      kind: 'MELEE',
      step,
      threatId: this.nextThreatId++,
      elapsed: 0,
      hitResolved: false,
      multiHitCursor: 0,
      chainTriggered: false,
      swingSfxPlayed: false,
    };
    return true;
  }

  private startDashAttack(m: MechaRuntime, opp: MechaRuntime): boolean {
    const da = m.skills.basicCombo.dashAttack;
    if (!da) return false;
    const dir = normalize2D(opp.x - m.x, opp.z - m.z);
    m.facingX = dir.x;
    m.facingZ = dir.z;
    m.action = 'DASH_ATTACK';
    const totalDur = da.startup + da.active + da.recovery;
    m.actionTimer = totalDur;
    m.actionDuration = totalDur;
    m.actionMeta = {
      kind: 'DASH_ATTACK',
      da,
      threatId: this.nextThreatId++,
      elapsed: 0,
      hitResolved: false,
      swingSfxPlayed: false,
    };
    return true;
  }

  /** OFFENSE[0] 特色主动进攻技（旋风鞭腿 / 铁山靠冲撞 / 回旋双剪脚，完全数据驱动） */
  private startSpinKick(m: MechaRuntime, opp: MechaRuntime): boolean {
    const kf = this.kungFu[m.slot];
    if (kf.subAction !== 'NONE' || kf.spinKickCd > 0) return false;
    const skill = m.skills.offense[0];
    const dir = normalize2D(opp.x - m.x, opp.z - m.z);
    m.facingX = dir.x;
    m.facingZ = dir.z;
    m.action = 'IDLE';
    m.actionTimer = 0;
    m.actionDuration = 0;
    m.actionMeta = null;

    kf.subAction = 'SPIN_KICK';
    kf.subDuration = skill.duration;
    kf.subTimer = skill.duration;
    kf.subElapsed = 0;
    kf.airHeight = 0;
    kf.fistChargeGlow = 0.3;
    const cdSpan = Math.max(0, (skill.cooldownMax ?? skill.cooldown) - skill.cooldown);
    kf.spinKickCd = skill.cooldown + this.rng() * cdSpan;
    kf.hitResolved = false;
    kf.multiHitCursor = 0;
    kf.swingSfxPlayed = false;
    kf.threatId = this.nextThreatId++;
    this.art.audio.playSfx('dash_boost', 0.78);
    return true;
  }

  /** OFFENSE[1] 特色高跃/坠击主动进攻技（凌空电浆坠击 / 震地崩砸 / 跃空旋刃坠，完全数据驱动） */
  private startAerialSlam(m: MechaRuntime, opp: MechaRuntime): boolean {
    const kf = this.kungFu[m.slot];
    if (kf.subAction !== 'NONE' || kf.aerialSlamCd > 0) return false;
    const skill = m.skills.offense[1];
    const dir = normalize2D(opp.x - m.x, opp.z - m.z);
    m.facingX = dir.x;
    m.facingZ = dir.z;
    m.action = 'IDLE';
    m.actionTimer = 0;
    m.actionDuration = 0;
    m.actionMeta = null;

    kf.subAction = 'AERIAL_SLAM';
    kf.subDuration = skill.duration;
    kf.subTimer = skill.duration;
    kf.subElapsed = 0;
    kf.airHeight = 0;
    kf.fistChargeGlow = 0.4;
    const cdSpan = Math.max(0, (skill.cooldownMax ?? skill.cooldown) - skill.cooldown);
    kf.aerialSlamCd = skill.cooldown + this.rng() * cdSpan;
    kf.hitResolved = false;
    kf.multiHitCursor = 0;
    kf.swingSfxPlayed = false;
    kf.threatId = this.nextThreatId++;
    kf.startX = m.x;
    kf.startZ = m.z;
    // 预瞄落点（保留适度偏移防 100% 必中，并按停机坪有效半径夹紧防出界）
    const dist = dist2D(m.x, m.z, opp.x, opp.z);
    const travel = Math.min(dist - 1.1, skill.lungeDistance);
    let tx = m.x + dir.x * Math.max(1.2, travel);
    let tz = m.z + dir.z * Math.max(1.2, travel);
    const maxLandR = Math.max(1.0, this.currentArenaRadius - COMBAT_RULES_CONFIG.mechaBodyCollisionRadius);
    const targetR = Math.hypot(tx, tz);
    if (targetR > maxLandR) {
      tx = (tx / targetR) * maxLandR;
      tz = (tz / targetR) * maxLandR;
    }
    kf.targetX = tx;
    kf.targetZ = tz;

    this.art.audio.playSfx('dash_boost', 0.95);
    this.tmpPosA.set(m.x, 0.15, m.z);
    this.art.vfx.spawnSmokeBurst?.(this.tmpPosA, 6, 1.05);
    this.art.vfx.spawnShockwave(this.tmpPosA, AIR_SHOCK_WHITE, 4.2, 0.34);

    // 凌空下砸由主镜头平滑仰跟，不切分镜、不在起跳瞬间叠震屏（仅砸地瞬间单次微震）
    return true;
  }

  /** 双拳硬碰硬角力 (fist_clash)：0.80s 顶拳与侧面双人镜头。 */
  private startFistClash(a: MechaRuntime, b: MechaRuntime): boolean {
    const kfA = this.kungFu[a.slot];
    const kfB = this.kungFu[b.slot];
    if (kfA.subAction !== 'NONE' || kfB.subAction !== 'NONE') return false;
    if (
      a.action === 'ULTIMATE_FREEZE' ||
      a.action === 'ULTIMATE_ACTIVE' ||
      b.action === 'ULTIMATE_FREEZE' ||
      b.action === 'ULTIMATE_ACTIVE' ||
      a.action === 'KO' ||
      b.action === 'KO'
    ) {
      return false;
    }

    this.fistClashCooldown = 30.0 + this.rng() * 6.0;
    this.fistClashCount += 1;

    // 双方精准面对面锁死在 2.4m 对拳角力间距，先将中心与双机严格钳制在停机坪安全边界内再写入渲染插值快照
    const maxAllowedR = Math.max(0.5, this.currentArenaRadius - COMBAT_RULES_CONFIG.mechaBodyCollisionRadius);
    const maxMidR = Math.max(0.0, maxAllowedR - 1.22);
    let midX = (a.x + b.x) * 0.5;
    let midZ = (a.z + b.z) * 0.5;
    const midDist = Math.hypot(midX, midZ);
    if (midDist > maxMidR && midDist > 1e-6) {
      const s = maxMidR / midDist;
      midX *= s;
      midZ *= s;
    }
    const axis = normalize2D(b.x - a.x, b.z - a.z);
    a.x = midX - axis.x * 1.22;
    a.z = midZ - axis.z * 1.22;
    b.x = midX + axis.x * 1.22;
    b.z = midZ + axis.z * 1.22;
    for (const u of [a, b]) {
      const r = Math.hypot(u.x, u.z);
      if (r > maxAllowedR && r > 1e-6) {
        const s = maxAllowedR / r;
        u.x *= s;
        u.z *= s;
      }
    }
    a.facingX = axis.x;
    a.facingZ = axis.z;
    a.yaw = Math.atan2(axis.x, axis.z);
    b.facingX = -axis.x;
    b.facingZ = -axis.z;
    b.yaw = Math.atan2(-axis.x, -axis.z);

    for (const u of [a, b]) {
      const kf = this.kungFu[u.slot];
      u.action = 'IDLE';
      u.actionTimer = 0;
      u.actionDuration = 0;
      u.actionMeta = null;
      u.knockbackRemaining = 0;
      u.invincibleTimer = Math.max(u.invincibleTimer, 0.9);
      kf.subAction = 'FIST_CLASH';
      kf.subDuration = 0.80;
      kf.subTimer = 0.80;
      kf.subElapsed = 0;
      kf.airHeight = 0;
      kf.fistChargeGlow = 0.85;
      kf.clashSparkTimer = 0;
      kf.clashResolved = false;
    }

    // 初始撞拳音效与侧面双人镜头
    this.tmpPosA.set(midX, 2.25, midZ);
    this.tmpDir.set(0, 1, 0);
    this.tmpTargetPos.set(b.x, 2.25, b.z);
    this.art.vfx.spawnHitSparks(this.tmpPosA, this.tmpDir, SPARK_ORANGE_GOLD, 10, 0.7);
    this.art.vfx.spawnShockwave(this.tmpPosA, AIR_SHOCK_WHITE, 2.1, 0.42);
    this.art.vfx.spawnSkillVfx?.(
      'fist_clash_burst',
      this.tmpPosA,
      this.tmpDir,
      this.tmpTargetPos,
      SPARK_ORANGE_GOLD,
      1.0,
      a.id,
    );
    this.art.arena.triggerFloorImpact(midX, midZ, SPARK_ORANGE_GOLD, 1.2);
    this.art.audio.playSfx('perfect_parry', 0.95);
    this.art.audio.playSfx('melee_hit', 1.0);
    this.snapshotBothRenderPrevPoses();
    this.tmpShakeDir.set(axis.x, 0.1, axis.z).normalize();
    this.triggerCameraShake(0.10, 0.10, this.tmpShakeDir);
    this.directorCam.triggerEvent({
      type: 'fist_clash',
      priority: 2,
      focusUnit: a.id,
      otherUnit: b.id,
      focusSlot: a.slot,
      otherSlot: b.slot,
      focusPos: { x: midX, y: 2.0, z: midZ },
      impactPos: { x: midX, y: 2.25, z: midZ },
      duration: 1.25,
      shakeIntensity: 0,
    });
    this.pushBanner(
      'perfect_parry',
      '重拳角力！',
      '双拳硬碰硬对拼',
      '#FFB844',
      1.35,
    );
    this.timeSinceLastValidHit = 0;
    return true;
  }

  private startGuard(m: MechaRuntime, opp: MechaRuntime, attemptParry: boolean): boolean {
    const defSkill = m.skills.defense;
    const defSpec = defSkill.defenseSpec;
    const ag = COMBAT_RULES_CONFIG.activeGuard;
    const pp = COMBAT_RULES_CONFIG.perfectParry;
    const minBoost = attemptParry ? pp.minBoostToAttempt : Math.min(ag.minBoostToActivate, defSkill.staminaCost || ag.minBoostToActivate);
    if (m.boost < minBoost) return false;

    const holdDur = Math.max(0.24, defSkill.duration - 0.10) + this.rng() * 0.20;
    const toOpp = normalize2D(opp.x - m.x, opp.z - m.z);
    m.facingX = toOpp.x;
    m.facingZ = toOpp.z;

    m.action = 'GUARD';
    m.actionTimer = holdDur;
    m.actionDuration = holdDur;
    m.actionMeta = null;
    this.kungFu[m.slot].guardEnergyGrantedThisStance = false;

    if (attemptParry && m.parryInternalCd <= 0) {
      const baseAcc = m.phase2
        ? m.def.aiProfile.parryTimingAccuracyPhase2
        : m.def.aiProfile.parryTimingAccuracy;
      const accuracy = Math.min(0.58, baseAcc * m.seedDefense);
      if (this.rng() < accuracy) {
        m.isParryWindow = true;
        m.parryWindowTimer = defSpec?.perfectWindowSec ?? pp.windowDuration;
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

  /**
   * 爆拳三段式起手：AI 决策释放后先进入 0.40s 预兆蓄势期（不暂停时钟、不黑屏、不切镜头、不扣能量），
   * 推进至 ultTelegraph = 1.0 当帧无缝切入 1.65s 必杀蓄力特写与超音速爆裂直拳！
   */
  private startUltimate(m: MechaRuntime, opp: MechaRuntime): boolean {
    const kf = this.kungFu[m.slot];
    const ultSkill = m.skills.ultimate;
    const ultCost = ultSkill.energyCost;
    if (
      m.ult < ultCost ||
      kf.subAction !== 'NONE' ||
      this.ultFreezeTimer > 0 ||
      m.ultAntiSyncLockTimer > 0 ||
      m.armorBreakStunTimer > 0 ||
      m.action === 'ARMOR_BREAK' ||
      m.action === 'CORE_SHATTER' ||
      m.hp <= 0 ||
      opp.hp <= 0
    ) {
      return false;
    }

    const telegraphDur = ultSkill.ultimateSpec?.telegraphSec ?? ULT_TELEGRAPH_DURATION;
    const dir = normalize2D(opp.x - m.x, opp.z - m.z);
    m.facingX = dir.x;
    m.facingZ = dir.z;
    m.action = 'IDLE';
    m.actionTimer = 0;
    m.actionDuration = 0;
    m.actionMeta = null;
    m.moveDirX = 0;
    m.moveDirZ = 0;

    kf.subAction = 'ULT_TELEGRAPH';
    kf.subDuration = telegraphDur;
    kf.subTimer = telegraphDur;
    kf.subElapsed = 0;
    kf.ultTelegraphElapsed = 0;
    kf.airHeight = 0;
    kf.fistChargeGlow = 0.16;

    const scaledDur = telegraphDur / Math.max(0.25, this.playbackSpeed);
    this.art.audio.startUltTelegraphCharge?.(this.getSlotChannel(m.slot), scaledDur);
    return true;
  }

  /** 0.40s 预兆抵达 1.0 当帧：清零 ultTelegraph 并无缝切入 1.65s 必杀蓄力特写与扣能定格 */
  private commitUltimateFreeze(m: MechaRuntime, opp: MechaRuntime): void {
    const kf = this.kungFu[m.slot];
    const ultSkill = m.skills.ultimate;
    const ultSpec = ultSkill.ultimateSpec;
    const fistColorHex = m.def.palette.fistGlow.activeHex;

    // 若对手也正在 0.40s 预兆中，安全撤回对手预兆并挂 0.60s 错峰接力冷却（保留 100% 能量）
    if (this.kungFu[opp.slot].subAction === 'ULT_TELEGRAPH') {
      this.cancelUltTelegraph(opp, ULT_TELEGRAPH_RELAY_CD);
    }

    const dir = normalize2D(opp.x - m.x, opp.z - m.z);
    m.facingX = dir.x;
    m.facingZ = dir.z;
    m.yaw = Math.atan2(dir.x, dir.z);
    m.ult = Math.max(0, m.ult - ultSkill.energyCost);
    kf.ultReadySoundPlayed = false;
    m.stats.ultsUsed += 1;

    kf.subAction = 'NONE';
    kf.subTimer = 0;
    kf.subDuration = 0;
    kf.subElapsed = 0;
    kf.ultTelegraphElapsed = 0;
    kf.airHeight = 0;
    kf.fistChargeGlow = 0.35;
    kf.ultHitLanded = false;
    kf.ultSonicCount = 0;
    kf.ultBlitzFlashes = 0;
    kf.ultChargeSparkTimer = 0;
    kf.lastAfterimageX = m.x;
    kf.lastAfterimageZ = m.z;
    kf.lastAfterimageTime = this.matchClock;
    this.art.audio.stopUltTelegraphCharge?.(this.getSlotChannel(m.slot));

    const freezeDur = ultSpec?.freezeSec ?? COMBAT_RULES_CONFIG.ultimate.freezePauseDuration; // 1.65s = 0.58s Beat1 + 0.89s Beat2 + 0.18s 音画真空
    const activeDur = ultSpec?.activeSec ?? ultSkill.duration;
    m.invincibleTimer = Math.max(m.invincibleTimer, freezeDur);
    m.action = 'ULTIMATE_FREEZE';
    m.actionTimer = freezeDur;
    m.actionDuration = freezeDur;
    m.actionMeta = {
      kind: 'ULTIMATE',
      threatId: this.nextThreatId++,
      activeElapsed: 0,
      lockedDirX: dir.x,
      lockedDirZ: dir.z,
      phaseHitsFired: [0],
      phaseLockedAxis: [dir],
      truncatedByCoreShatter: false,
      afterimageTimer: 0,
    };

    this.ultFreezeTimer = Math.max(this.ultFreezeTimer, freezeDur);
    this.isUltCinematicCharge = true;
    this.ultCasterSlot = m.slot;
    this.ultCasterId = m.id;
    this.ultMoveName = ultSpec?.moveName ?? m.def.ultMoveName;
    this.ultVacuumTriggered = false;
    opp.ultAntiSyncLockTimer = Math.max(
      opp.ultAntiSyncLockTimer,
      AI_CONFIG.ultimateAntiSyncWindowSec + 0.8,
    );
    this.setAttackCadence(m, 1.0);
    this.snapshotBothRenderPrevPoses();

    // 拳锋蓄能爆发视听 + 双人侧前方镜头覆盖蓄拳、接触和后退（Stage A 近景特写给克制点火微震，满额顿震留给 Stage C 命中爆裂）
    this.tmpPosA.set(m.x, 2.05, m.z);
    this.tmpDir.set(0, 1, 0);
    this.art.vfx.spawnUltBurst(this.getSlotChannel(m.slot), this.tmpPosA, fistColorHex);
    this.tmpPosB.set(m.x, m.y, m.z);
    (this.art.vfx as UltBackdropVfxExt).spawnUltChargeBackdrop?.(
      this.tmpPosB,
      m.yaw,
      m.id,
      fistColorHex,
      freezeDur + 0.1,
    );
    this.art.vfx.spawnMuzzleShockRing?.(this.tmpPosA, this.tmpDir, fistColorHex, 1.85);
    this.art.arena.triggerFloorImpact(m.x, m.z, fistColorHex, 1.25);
    this.art.audio.playSfx(ultSkill.sfxPreset, 1.0);
    if (ultSkill.sfxPreset !== 'ult_startup') {
      this.art.audio.playSfx('ult_startup', 0.92);
    }
    this.tmpShakeDir.set(dir.x, 0.15, dir.z).normalize();
    this.triggerCameraShake(0.06, 0.08, this.tmpShakeDir);
    this.directorCam.triggerEvent({
      type: 'ult_startup',
      priority: 3,
      focusUnit: m.id,
      otherUnit: opp.id,
      focusSlot: m.slot,
      otherSlot: opp.slot,
      heroYaw: m.yaw,
      heroMechaId: m.id,
      impactAccentHex: m.def.ultImpactAccent,
      impactAngleRad: m.def.ultImpactAngle,
      focusPos: { x: m.x, y: 2.0, z: m.z },
      duration: freezeDur + activeDur,
      shakeIntensity: 0,
    });
    this.pushBanner(
      'ult',
      ultSpec?.cnTitle ?? m.def.ultCnTitle,
      `${m.def.displayName} 终极必杀`,
      m.def.themeCss.accentSoft,
      2.0,
      m.id,
      m.slot,
    );
  }

  // ============================================================================
  // 机甲每帧更新与武术动作状态机
  // ============================================================================

  private updateMecha(m: MechaRuntime, opp: MechaRuntime, simDt: number): void {
    const prevX = m.x;
    const prevZ = m.z;
    const kf = this.kungFu[m.slot];

    m.invincibleTimer = Math.max(0, m.invincibleTimer - simDt);
    m.dashCd = Math.max(0, m.dashCd - simDt);
    m.meleeCd = Math.max(0, m.meleeCd - simDt);
    m.parryInternalCd = Math.max(0, m.parryInternalCd - simDt);
    m.ultAntiSyncLockTimer = Math.max(0, m.ultAntiSyncLockTimer - simDt);
    m.wallBounceCd = Math.max(0, m.wallBounceCd - simDt);
    m.attackCadenceTimer = Math.max(0, m.attackCadenceTimer - simDt);
    kf.spinKickCd = Math.max(0, kf.spinKickCd - simDt);
    kf.aerialSlamCd = Math.max(0, kf.aerialSlamCd - simDt);
    kf.guardEnergyCd = Math.max(0, kf.guardEnergyCd - simDt);

    // 必杀被动充能（随时间持续回复，按机甲配置与在线养成加成驱动；离线恒为 1.0x）
    const passiveOnlineMod = this.getOnlineSlotModifiers(m.slot);
    const passiveEnergyMult =
      passiveOnlineMod?.energyRegenBonus &&
      Number.isFinite(passiveOnlineMod.energyRegenBonus) &&
      passiveOnlineMod.energyRegenBonus > 0
        ? 1 + passiveOnlineMod.energyRegenBonus
        : 1;
    const ultPassive =
      (this.overdriveActive
        ? m.def.stats.energyPassiveRateOverdrive
        : m.def.stats.energyPassiveRateNormal) * passiveEnergyMult;
    m.ult = Math.min(COMBAT_RULES_CONFIG.ultimate.max, m.ult + ultPassive * simDt);

    // Boost 回复与过热惩罚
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
          m.boost + COMBAT_RULES_CONFIG.boost.regenRate * simDt,
        );
      }
    }

    // 护盾回复 / 破盾重启冷却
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
          this.tmpPosA.set(m.x, 1.8, m.z);
          this.art.vfx.spawnShockwave(this.tmpPosA, m.def.palette.fistGlow.activeHex, 3.8, 0.32);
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
      m.strafeFlipTimer = 0.65 + this.rng() * 1.1;
      m.strafeSign = -m.strafeSign;
    }

    // 常规短击退物理积分
    if (m.knockbackRemaining > 0 && kf.subAction !== 'SKID_KNOCKBACK') {
      const stepDist = Math.hypot(m.knockbackVx, m.knockbackVz) * simDt;
      const clamped = Math.min(stepDist, m.knockbackRemaining);
      const ratio = stepDist > 1e-6 ? clamped / stepDist : 0;
      m.x += m.knockbackVx * simDt * ratio;
      m.z += m.knockbackVz * simDt * ratio;
      m.knockbackRemaining = Math.max(0, m.knockbackRemaining - clamped);
    }

    // 实体保持 1.0 不透明（参考片硬核实体金属格斗感，不搞半透明鬼影）
    m.phaseShiftAlpha += (1.0 - m.phaseShiftAlpha) * Math.min(1, simDt * 18);

    // 步进功夫扩展子动作或标准动作
    if (kf.subAction !== 'NONE') {
      this.stepKungFuSubAction(m, opp, kf, simDt);
    } else {
      kf.airHeight = Math.max(0, kf.airHeight - simDt * 16.0);
      this.stepMechaAction(m, opp, kf, simDt);
    }

    // 非蓄力招式时自然衰减拳锋发光
    const keepFistGlow =
      m.action === 'ULTIMATE_FREEZE' ||
      m.action === 'ULTIMATE_ACTIVE' ||
      kf.subAction === 'ULT_TELEGRAPH' ||
      kf.subAction === 'FIST_CLASH' ||
      kf.subAction === 'AERIAL_SLAM' ||
      (m.action === 'MELEE' &&
        m.actionMeta?.kind === 'MELEE' &&
        m.actionMeta.step.stepIndex === 3);
    if (!keepFistGlow) {
      kf.fistChargeGlow = Math.max(0, kf.fistChargeGlow - simDt * 3.8);
    }

    m.vx = (m.x - prevX) / simDt;
    m.vz = (m.z - prevZ) / simDt;
    const speed = Math.hypot(m.vx, m.vz);
    const targetBoostIntensity =
      m.action === 'DASH' || m.action === 'ULTIMATE_ACTIVE'
        ? 0.95
        : m.action === 'KO'
        ? 0.0
        : Math.min(0.65, 0.14 + (speed / Math.max(1, m.cfg.moveSpeed)) * 0.42);
    m.boostIntensity += (targetBoostIntensity - m.boostIntensity) * Math.min(1, simDt * 12);

    const targetYaw = Math.atan2(m.facingX, m.facingZ);
    let diff = (targetYaw - m.yaw) % (Math.PI * 2);
    if (diff > Math.PI) diff -= Math.PI * 2;
    if (diff < -Math.PI) diff += Math.PI * 2;
    m.yaw += diff * Math.min(1, simDt * 24);
  }

  private stepKungFuSubAction(
    m: MechaRuntime,
    opp: MechaRuntime,
    kf: KungFuExt,
    simDt: number,
  ): void {
    kf.subElapsed += simDt;
    kf.subTimer -= simDt;
    const p = Math.min(1, kf.subElapsed / Math.max(0.01, kf.subDuration));

    // 0. 爆拳 0.40s 释放前预兆 (ULT_TELEGRAPH)：线性推进 ultTelegraph 0 -> 1，抵达 1.0 切入 1.65s 特写
    if (kf.subAction === 'ULT_TELEGRAPH') {
      if (this.ultFreezeTimer > 0) {
        // 对手抢先进入必杀特写定格：安全撤回并挂 0.60s 错峰接力冷却（保留 100% 能量）
        this.cancelUltTelegraph(m, ULT_TELEGRAPH_RELAY_CD);
        return;
      }
      const telegraphDur = Math.max(0.05, kf.subDuration);
      const dir = normalize2D(opp.x - m.x, opp.z - m.z);
      m.facingX = dir.x;
      m.facingZ = dir.z;
      const dist = dist2D(m.x, m.z, opp.x, opp.z);
      if (dist > 2.4) {
        m.x += dir.x * m.cfg.moveSpeed * 0.22 * simDt;
        m.z += dir.z * m.cfg.moveSpeed * 0.22 * simDt;
      }
      kf.ultTelegraphElapsed = Math.min(telegraphDur, kf.subElapsed);
      kf.fistChargeGlow = 0.16 + (kf.ultTelegraphElapsed / telegraphDur) * 0.46;

      if (kf.subElapsed >= telegraphDur) {
        this.commitUltimateFreeze(m, opp);
      }
      return;
    }

    // 1. OFFENSE[0] 特色主动进攻技（旋风鞭腿 / 铁山靠冲撞 / 回旋双剪脚，支持多段 multiHitTimes）
    if (kf.subAction === 'SPIN_KICK') {
      const skill = m.skills.offense[0];
      const fistColorHex = m.def.palette.fistGlow.activeHex;
      kf.airHeight = Math.sin(p * Math.PI) * skill.airApex;
      if (!kf.swingSfxPlayed && kf.subElapsed >= skill.windupSec) {
        kf.swingSfxPlayed = true;
        this.art.audio.playSfx(
          skill.sfxPreset === 'wall_impact' ? 'dash_boost' : skill.sfxPreset,
          0.95,
        );
      }
      // 前摇突进压迫
      const rushCutoff = Math.max(skill.hitAtSec, 0.26);
      if (kf.subElapsed <= rushCutoff) {
        const dist = dist2D(m.x, m.z, opp.x, opp.z);
        if (dist > 1.85) {
          const dir = normalize2D(opp.x - m.x, opp.z - m.z);
          m.facingX = dir.x;
          m.facingZ = dir.z;
          const rushSpd = skill.dashSpeed > 0 ? skill.dashSpeed : 11.5;
          m.x += dir.x * rushSpd * simDt;
          m.z += dir.z * rushSpd * simDt;
        }
      }

      if (skill.multiHitTimes && skill.multiHitTimes.length > 0) {
        while (
          kf.multiHitCursor < skill.multiHitTimes.length &&
          kf.subElapsed >= skill.multiHitTimes[kf.multiHitCursor]
        ) {
          const hitIdx = kf.multiHitCursor++;
          const isLastHit = hitIdx === skill.multiHitTimes.length - 1;
          const hitDmg =
            skill.multiHitDamages?.[hitIdx] ??
            skill.damage / skill.multiHitTimes.length;
          if (hitIdx === 0 || isLastHit) {
            this.tmpPosA.set(m.x + m.facingX * 1.1, 1.9 + kf.airHeight * 0.5, m.z + m.facingZ * 1.1);
            this.tmpDir.set(m.facingX, 0.08, m.facingZ).normalize();
            this.art.vfx.spawnMuzzleShockRing?.(
              this.tmpPosA,
              this.tmpDir,
              isLastHit ? AIR_SHOCK_WHITE : fistColorHex,
              isLastHit ? 1.85 : 1.35,
            );
            if (isLastHit) {
              this.art.vfx.spawnShockwave(this.tmpPosA, AIR_SHOCK_WHITE, 5.2, 0.34);
            }
          }
          this.emitSkillStrikeVfx(
            skill.vfxPreset,
            m,
            opp,
            1.9 + kf.airHeight * 0.5,
            isLastHit ? 1.15 : 0.92,
            1.1,
            0.08,
          );
          if (hitIdx > 0) {
            this.art.audio.playSfx(
              skill.sfxPreset === 'wall_impact' ? 'dash_boost' : skill.sfxPreset,
              0.85,
            );
          }
          const dist = dist2D(m.x, m.z, opp.x, opp.z);
          if (dist <= skill.rangeMax + COMBAT_RULES_CONFIG.mechaBodyCollisionRadius) {
            this.applyDamage(m, opp, {
              baseDamage: hitDmg,
              shieldMultiplier: skill.shieldMultiplier,
              shieldPierceRatio: skill.shieldPierceRatio,
              knockback: isLastHit ? skill.knockback : 1.2,
              hitstun: isLastHit ? skill.hitstunSec : 0.22,
              isHeavyKnockdown: isLastHit && skill.triggerSkid,
              triggerSkid: isLastHit && skill.triggerSkid,
              skidDuration: isLastHit ? skill.skidDurationSec : 0,
              skidPower: isLastHit ? skill.skidPower : 0,
              sourceType: 'melee',
              attackOriginX: m.x,
              attackOriginZ: m.z,
              impactY: 2.15,
              hitstopKey: isLastHit ? skill.hitstopKey : 'lightHit',
              hitstopSec: isLastHit ? skill.hitstopOverrideSec : undefined,
              shakeAmplitudeOverride: isLastHit ? skill.shakeAmplitude : 0,
              shakeDurationOverrideSec: isLastHit ? skill.shakeDurationSec : 0,
              allowCrit: skill.allowCrit,
              suppressShake: !isLastHit,
            });
          }
        }
      } else if (!kf.hitResolved && kf.subElapsed >= skill.hitAtSec) {
        kf.hitResolved = true;
        // 空气音爆气浪（重型铁山靠附带浓烟与炽红激波）
        this.tmpPosA.set(m.x + m.facingX * 1.1, 1.9 + kf.airHeight * 0.5, m.z + m.facingZ * 1.1);
        this.tmpDir.set(m.facingX, 0.08, m.facingZ).normalize();
        this.art.vfx.spawnMuzzleShockRing?.(this.tmpPosA, this.tmpDir, AIR_SHOCK_WHITE, 1.85);
        this.art.vfx.spawnShockwave(this.tmpPosA, AIR_SHOCK_WHITE, 5.2, 0.34);
        this.emitSkillStrikeVfx(
          skill.vfxPreset,
          m,
          opp,
          1.9 + kf.airHeight * 0.5,
          1.12,
          1.1,
          0.08,
        );

        const dist = dist2D(m.x, m.z, opp.x, opp.z);
        if (dist <= skill.rangeMax + COMBAT_RULES_CONFIG.mechaBodyCollisionRadius) {
          this.applyDamage(m, opp, {
            baseDamage: skill.damage,
            shieldMultiplier: skill.shieldMultiplier,
            shieldPierceRatio: skill.shieldPierceRatio,
            knockback: skill.knockback,
            hitstun: skill.hitstunSec,
            isHeavyKnockdown: skill.triggerSkid,
            triggerSkid: skill.triggerSkid,
            skidDuration: skill.skidDurationSec,
            skidPower: skill.skidPower,
            sourceType: 'melee',
            attackOriginX: m.x,
            attackOriginZ: m.z,
            impactY: 2.15,
            hitstopKey: skill.hitstopKey,
            hitstopSec: skill.hitstopOverrideSec,
            shakeAmplitudeOverride: skill.shakeAmplitude,
            shakeDurationOverrideSec: skill.shakeDurationSec,
            allowCrit: skill.allowCrit,
          });
        }
      }
      if (kf.subTimer <= 0) {
        kf.subAction = 'NONE';
        kf.airHeight = 0;
        this.setAttackCadence(m, 0.92);
      }
      return;
    }

    // 2. OFFENSE[1] 特色坠击/砸地主动进攻技（凌空电浆坠击 / 震地崩砸 / 跃空旋刃坠）
    if (kf.subAction === 'AERIAL_SLAM') {
      const skill = m.skills.offense[1];
      const fistColorHex = m.def.palette.fistGlow.activeHex;
      const impactFrac = Math.min(
        0.88,
        Math.max(0.25, skill.hitAtSec / Math.max(0.1, skill.duration)),
      );
      if (p < impactFrac) {
        const airP = p / impactFrac;
        kf.airHeight = Math.sin(Math.pow(airP, 0.85) * Math.PI) * skill.airApex;
        kf.fistChargeGlow = Math.min(0.9, 0.3 + airP * 0.65);

        // 空中平滑飞向目标落点
        const moveFrac = Math.min(1, airP * 1.08);
        m.x = kf.startX + (kf.targetX - kf.startX) * moveFrac;
        m.z = kf.startZ + (kf.targetZ - kf.startZ) * moveFrac;
        const dir = normalize2D(opp.x - m.x, opp.z - m.z);
        m.facingX = dir.x;
        m.facingZ = dir.z;
      } else {
        kf.airHeight = 0;
        kf.fistChargeGlow = Math.max(0, 0.9 * (1 - (p - impactFrac) / (1 - impactFrac)));
      }

      if (!kf.hitResolved && p >= impactFrac) {
        kf.hitResolved = true;
        const craterRadius = skill.craterRadius > 0 ? skill.craterRadius : 3.6;
        // 停机坪巨型白色冲击波 + 湿雾尘埃 + 橘金火花 + 永久焦坑！
        this.tmpPosA.set(m.x + m.facingX * 0.8, 0.18, m.z + m.facingZ * 0.8);
        this.tmpDir.set(0, 1, 0);
        this.art.vfx.spawnShockwave(this.tmpPosA, AIR_SHOCK_WHITE, 10.8, 0.54);
        this.art.vfx.spawnSmokeBurst?.(this.tmpPosA, 14, 1.65);
        this.art.vfx.spawnHitSparks(this.tmpPosA, this.tmpDir, SPARK_ORANGE_GOLD, 42, 1.45);
        this.art.vfx.spawnMetalDebris?.(this.tmpPosA, this.tmpDir, 12, 0x303744);
        this.art.vfx.spawnFloorScorch?.(
          this.tmpPosA,
          'crater',
          fistColorHex,
          craterRadius,
          m.yaw,
        );
        this.tmpShakeDir.set(m.facingX, 0, m.facingZ).normalize();
        this.tmpTargetPos.set(opp.x, 0.25, opp.z);
        this.art.vfx.spawnSkillVfx?.(
          skill.vfxPreset,
          this.tmpPosA,
          this.tmpShakeDir,
          this.tmpTargetPos,
          fistColorHex,
          craterRadius / 3.6,
          m.id,
        );
        this.art.arena.triggerFloorImpact(
          this.tmpPosA.x,
          this.tmpPosA.z,
          fistColorHex,
          1.35,
        );
        this.art.audio.playSfx('wall_impact', 1.0);
        if (skill.sfxPreset !== 'wall_impact') {
          this.art.audio.playSfx(skill.sfxPreset, 0.96);
        }

        const slamHitRadius = Math.max(5.4, craterRadius + 1.2);
        const dist = dist2D(m.x, m.z, opp.x, opp.z);
        if (dist <= slamHitRadius + COMBAT_RULES_CONFIG.mechaBodyCollisionRadius) {
          this.applyDamage(m, opp, {
            baseDamage: skill.damage,
            shieldMultiplier: skill.shieldMultiplier,
            shieldPierceRatio: skill.shieldPierceRatio,
            knockback: skill.knockback,
            hitstun: skill.hitstunSec,
            isHeavyKnockdown: skill.triggerSkid,
            triggerSkid: skill.triggerSkid,
            skidDuration: skill.skidDurationSec,
            skidPower: skill.skidPower,
            sourceType: 'heavy',
            attackOriginX: m.x,
            attackOriginZ: m.z,
            impactY: 1.4,
            hitstopKey: skill.hitstopKey,
            hitstopSec: skill.hitstopOverrideSec,
            slowMoScale: skill.slowMoScaleOverride ?? COMBAT_FEEL_CONFIG.aerialSlam.slowMoScale,
            slowMoDurationSec:
              skill.slowMoDurationOverrideSec ?? COMBAT_FEEL_CONFIG.aerialSlam.slowMoDurationSec,
            allowCrit: skill.allowCrit,
            suppressShake: true,
          });
        }
        if (opp.hp > 0) {
          this.tmpShakeDir.set(0, -1, 0);
          this.triggerCameraShake(
            skill.shakeAmplitude,
            skill.shakeDurationSec,
            this.tmpShakeDir,
          );
        }
      }

      if (kf.subTimer <= 0) {
        kf.subAction = 'NONE';
        kf.airHeight = 0;
        kf.fistChargeGlow = 0;
        this.setAttackCadence(m, 1.05);
      }
      return;
    }

    // 3. 双拳硬碰硬角力 (FIST_CLASH): 0.80s 半空死磕狂飙橘金火花 -> 轰然震开炸出巨型白环气浪！
    if (kf.subAction === 'FIST_CLASH') {
      kf.fistChargeGlow = 0.68 + Math.sin(kf.subElapsed * 36) * 0.28;
      // 仅由 p1 驱动共享中点持续火花雨与结束震开，避免重复双倍发射
      if (m.slot === 'p1') {
        kf.clashSparkTimer -= simDt;
        if (kf.clashSparkTimer <= 0) {
          kf.clashSparkTimer = 0.055;
          const midX = (this.p1.x + this.p2.x) * 0.5;
          const midZ = (this.p1.z + this.p2.z) * 0.5;
          this.tmpPosA.set(midX, 2.25, midZ);
          this.tmpDir.set((this.rng() - 0.5) * 2, 0.65, (this.rng() - 0.5) * 2).normalize();
          this.art.vfx.spawnHitSparks(this.tmpPosA, this.tmpDir, SPARK_ORANGE_GOLD, 4, 0.58);
          if (Math.floor(kf.subElapsed * 10) % 2 === 0) {
            this.art.audio.playSfx('shield_block', 0.82);
          }
        }
      }

      if (kf.subTimer <= 0 && !kf.clashResolved) {
        kf.clashResolved = true;
        const oppKf = this.kungFu[opp.slot];
        oppKf.clashResolved = true;

        const midX = (m.x + opp.x) * 0.5;
        const midZ = (m.z + opp.z) * 0.5;
        const pushAxis = normalize2D(opp.x - m.x, opp.z - m.z);

        // 震开瞬间巨型白色圆形气浪 + 橘金火花大爆发
        this.tmpPosA.set(midX, 1.6, midZ);
        this.tmpDir.set(0, 1, 0);
        this.tmpTargetPos.set(opp.x, 1.6, opp.z);
        this.art.vfx.spawnShockwave(this.tmpPosA, AIR_SHOCK_WHITE, 12.2, 0.52);
        this.art.vfx.spawnHitSparks(this.tmpPosA, this.tmpDir, SPARK_ORANGE_GOLD, 48, 1.45);
        this.art.vfx.spawnSkillVfx?.(
          'fist_clash_burst',
          this.tmpPosA,
          this.tmpDir,
          this.tmpTargetPos,
          SPARK_ORANGE_GOLD,
          1.35,
          m.id,
        );
        this.tmpPosB.set(midX, 0.2, midZ);
        this.art.vfx.spawnSmokeBurst?.(this.tmpPosB, 9, 1.35);
        this.art.arena.triggerFloorImpact(midX, midZ, SPARK_ORANGE_GOLD, 1.35);
        this.art.audio.playSfx('wall_impact', 1.0);
        this.tmpShakeDir.set(pushAxis.x, 0.15, pushAxis.z).normalize();
        this.triggerCameraShake(0.10, 0.10, this.tmpShakeDir);
        this.hitstopTimer = Math.max(this.hitstopTimer, 7 / 60);

        // 双方微伤（非致死且保护 50% 碎核线）+ 充能 +10% 必杀 + 轰然犁地弹开后立刻互冲！
        for (const u of [m, opp]) {
          const halfHp = u.cfg.maxHp * MATCH_CONFIG.coreShatter.triggerHpRatio;
          const minHp = !u.coreShattered ? halfHp + 1 : 1;
          const nextHp = Math.max(minHp, u.hp - 16);
          const actualLoss = Math.max(0, u.hp - nextHp);
          u.hp = nextHp;
          u.stats.damageTaken += actualLoss;
          this.getOpponent(u).stats.damageDealt += actualLoss;
          this.recordDamageHudFeedback(u, actualLoss, 0, 'light', undefined);
          u.ult = Math.min(COMBAT_RULES_CONFIG.ultimate.max, u.ult + 10);
          u.invincibleTimer = Math.max(u.invincibleTimer, 0.4);
        }
        this.startSkidKnockback(m, -pushAxis.x, -pushAxis.z, 5.8, 0.45, true, 2.8);
        this.startSkidKnockback(opp, pushAxis.x, pushAxis.z, 5.8, 0.45, true, 2.8);
      }
      return;
    }

    // 4. 重击轰飞 + 双脚犁地火星滑行 (SKID_KNOCKBACK): 高初速爆发减速（常规 2.8 / 大招 3.0）+ 持久犁地焦痕！
    if (kf.subAction === 'SKID_KNOCKBACK') {
      // Stop sliding before the fighter plants a hand and rises.
      const slide = kf.skidKnockdown ? Math.min(1, p / 0.56) : p;
      const easedFrac = 1 - Math.pow(1 - slide, kf.skidPower);
      const deltaDist = (easedFrac - kf.skidPrevFrac) * kf.skidTotalDist;
      kf.skidPrevFrac = easedFrac;
      m.x += kf.skidDirX * deltaDist;
      m.z += kf.skidDirZ * deltaDist;

      // 持续喷溅金属犁地火星与白雾 (参考片 00:10!)
      kf.skidSparkTimer -= simDt;
      if (kf.skidSparkTimer <= 0 && slide < 0.88 && kf.skidTotalDist > 0) {
        kf.skidSparkTimer = 0.045;
        const rightX = -kf.skidDirZ;
        const rightZ = kf.skidDirX;
        const footSide = Math.floor(kf.subElapsed * 25) % 2 === 0 ? 0.36 : -0.36;
        this.tmpPosA.set(m.x + rightX * footSide, 0.1, m.z + rightZ * footSide);
        this.tmpDir
          .set(-kf.skidDirX * 0.8 + rightX * footSide * 0.4, 0.42, -kf.skidDirZ * 0.8 + rightZ * footSide * 0.4)
          .normalize();
        this.art.vfx.spawnHitSparks(this.tmpPosA, this.tmpDir, SPARK_ORANGE_GOLD, 9, 0.92);
        this.art.vfx.spawnSmokeBurst?.(this.tmpPosA, 2, 0.65);
      }
      // 高速犁地在停机坪甲板留下永久熔融拖痕 (skid scorch)
      kf.skidScorchTimer -= simDt;
      if (kf.skidScorchTimer <= 0 && slide < 0.80 && kf.skidTotalDist >= 6.5) {
        kf.skidScorchTimer = 0.11;
        this.tmpPosB.set(m.x, 0.04, m.z);
        const skidYaw = Math.atan2(kf.skidDirX, kf.skidDirZ);
        const skidRadius = kf.skidPower >= 2.95 ? 1.45 : 1.15;
        this.art.vfx.spawnFloorScorch?.(
          this.tmpPosB,
          'skid',
          SPARK_ORANGE_GOLD,
          skidRadius,
          skidYaw,
        );
      }

      if (kf.subTimer <= 0) {
        kf.subAction = 'NONE';
        kf.airHeight = 0;
        // 停稳瞬间立刻爆发高速低伏冲刺 (dash) 杀回贴身对拳！
        const dist = dist2D(m.x, m.z, opp.x, opp.z);
        if (kf.skidAutoDashAfter && m.hp > 0 && dist > 4.4 && m.overheatTimer <= 0) {
          m.dashCd = 0;
          if (m.boost < m.cfg.dash.boostCost) {
            m.boost = m.cfg.dash.boostCost;
          }
          const toOpp = normalize2D(opp.x - m.x, opp.z - m.z);
          this.startDash(m, toOpp.x, toOpp.z, dist <= 10.5 && this.rng() < 0.55);
        }
      }
    }
  }

  private stepMechaAction(
    m: MechaRuntime,
    opp: MechaRuntime,
    kf: KungFuExt,
    simDt: number,
  ): void {
    if (m.action === 'IDLE') {
      if (Math.hypot(m.moveDirX, m.moveDirZ) > 0.05) {
        const dir = normalize2D(m.moveDirX, m.moveDirZ);
        const dist = dist2D(m.x, m.z, opp.x, opp.z);
        // 超过 5m 自动 1.2x 疾跑杀回贴身，绝不慢吞吞踱步
        const hustle = dist > 5.0 ? 1.22 : 1.04;
        m.x += dir.x * m.cfg.moveSpeed * hustle * simDt;
        m.z += dir.z * m.cfg.moveSpeed * hustle * simDt;
      }
      return;
    }

    if (m.action === 'ULTIMATE_FREEZE') {
      if (this.ultFreezeTimer <= 0) {
        const activeDur = m.skills.ultimate.ultimateSpec?.activeSec ?? m.skills.ultimate.duration;
        m.action = 'ULTIMATE_ACTIVE';
        m.actionTimer = activeDur;
        m.actionDuration = activeDur;
        kf.fistChargeGlow = 1.0;
        kf.ultHitLanded = false;
        kf.ultSonicCount = 0;
        kf.ultBlitzFlashes = 0;
      }
      return;
    }

    m.actionTimer -= simDt;

    if (m.action === 'DASH' && m.actionMeta?.kind === 'DASH') {
      const meta = m.actionMeta;
      m.x += meta.vx * simDt;
      m.z += meta.vz * simDt;

      const progress = 1 - Math.max(0, m.actionTimer) / Math.max(0.01, m.actionDuration);
      const maxDashAfterimages = Math.min(2, COMBAT_FEEL_CONFIG.dashAfterimageCount);
      const desiredCount = Math.floor(progress * (maxDashAfterimages + 0.5));
      if (desiredCount > meta.afterimageCountEmitted && meta.afterimageCountEmitted < maxDashAfterimages) {
        if (this.trySpawnAfterimage(m, m.def.palette.fistGlow.activeHex)) {
          meta.afterimageCountEmitted += 1;
        }
      }

      if (m.actionTimer <= 0) {
        const followUp = meta.followUpAttack;
        m.action = 'IDLE';
        m.actionMeta = null;
        if (followUp && dist2D(m.x, m.z, opp.x, opp.z) <= 6.2) {
          this.startDashAttack(m, opp);
        }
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
      m.facingX = toOpp.x;
      m.facingZ = toOpp.z;

      const guardMove =
        m.cfg.moveSpeed * COMBAT_RULES_CONFIG.activeGuard.moveSpeedMultiplier * simDt;
      m.x += -toOpp.z * m.strafeSign * guardMove;
      m.z += toOpp.x * m.strafeSign * guardMove;
      m.boost = Math.max(
        0,
        m.boost - COMBAT_RULES_CONFIG.activeGuard.boostDrainPerSec * simDt,
      );
      m.boostRegenDelayTimer = COMBAT_RULES_CONFIG.boost.regenDelay;

      if (m.actionTimer <= 0 || m.boost <= 0.5) {
        m.isParryWindow = false;
        m.parryWindowTimer = 0;
        m.action = 'GUARD_RELEASE';
        m.actionTimer = 0.08;
        m.actionDuration = 0.08;
      }
      return;
    }

    if (m.action === 'MELEE' && m.actionMeta?.kind === 'MELEE') {
      const meta = m.actionMeta;
      const step = meta.step;
      meta.elapsed += simDt;

      // 第 3 段终结技点亮拳锋蓄能
      if (step.stepIndex === 3) {
        kf.fistChargeGlow = Math.min(0.65, (meta.elapsed / Math.max(0.05, step.startup)) * 0.65);
      }

      if (!meta.swingSfxPlayed && meta.elapsed >= step.startup * 0.45) {
        meta.swingSfxPlayed = true;
        this.art.audio.playSfx('melee_swing', step.isHeavyHit ? 1.0 : 0.78);
      }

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

      if (step.multiHitTimes && step.multiHitTimes.length > 0) {
        while (
          meta.multiHitCursor < step.multiHitTimes.length &&
          meta.elapsed >= step.multiHitTimes[meta.multiHitCursor]
        ) {
          const hitIdx = meta.multiHitCursor++;
          const isLastHit = hitIdx === step.multiHitTimes.length - 1;
          const hitDmg =
            step.multiHitDamages?.[hitIdx] ?? step.damage / step.multiHitTimes.length;
          this.emitSkillStrikeVfx(
            step.vfxPreset,
            m,
            opp,
            step.stepIndex === 3 ? 2.15 : 2.0,
            isLastHit ? 1.08 : 0.88,
            1.1,
            step.stepIndex === 3 ? 0.25 : 0.06,
          );
          this.art.audio.playSfx(
            step.sfxPreset,
            isLastHit ? (step.isHeavyHit ? 1.0 : 0.88) : 0.72,
          );
          const dist = dist2D(m.x, m.z, opp.x, opp.z);
          if (dist <= step.range + COMBAT_RULES_CONFIG.mechaBodyCollisionRadius) {
            meta.hitResolved = true;
            const res = this.applyDamage(m, opp, {
              baseDamage: hitDmg,
              shieldMultiplier: step.shieldMultiplier,
              shieldPierceRatio: step.shieldPierceRatio,
              knockback: isLastHit ? step.knockback : step.knockback * 0.35,
              hitstun: step.hitstunSec,
              isHeavyKnockdown: isLastHit && step.isHeavyHit,
              triggerSkid: isLastHit && step.triggerSkid,
              skidDuration: isLastHit ? step.skidDurationSec : 0,
              skidPower: isLastHit ? step.skidPower : 0,
              sourceType: 'melee',
              attackOriginX: m.x,
              attackOriginZ: m.z,
              hitstopKey: step.hitstopKey,
              hitstopSec: step.hitstopOverrideSec,
              shakeAmplitudeOverride: isLastHit ? step.shakeAmplitude : 0,
              shakeDurationOverrideSec: isLastHit ? step.shakeDurationSec : 0,
              allowCrit: step.allowCrit,
              suppressShake: !isLastHit,
            });
            const chainOk =
              res.outcome !== 'PARRIED' &&
              res.outcome !== 'CORE_SHATTER' &&
              res.outcome !== 'DEAD' &&
              res.outcome !== 'EVADED';
            if (isLastHit && chainOk && step.stepIndex < 3 && m.action === 'MELEE') {
              if (this.rng() < step.chainProb) {
                meta.chainTriggered = true;
              }
            }
            if (res.outcome === 'PARRIED' || res.outcome === 'CORE_SHATTER' || res.outcome === 'DEAD') {
              break;
            }
          }
        }
      } else if (!meta.hitResolved && meta.elapsed >= step.startup) {
        meta.hitResolved = true;
        this.emitSkillStrikeVfx(
          step.vfxPreset,
          m,
          opp,
          step.stepIndex === 3 ? 2.15 : 2.0,
          step.isHeavyHit ? 1.15 : 0.98,
          1.1,
          step.stepIndex === 3 ? 0.28 : 0.06,
        );
        this.art.audio.playSfx(step.sfxPreset, step.isHeavyHit ? 1.0 : 0.84);
        const dist = dist2D(m.x, m.z, opp.x, opp.z);
        if (dist <= step.range + COMBAT_RULES_CONFIG.mechaBodyCollisionRadius) {
          const res = this.applyDamage(m, opp, {
            baseDamage: step.damage,
            shieldMultiplier: step.shieldMultiplier,
            shieldPierceRatio: step.shieldPierceRatio,
            knockback: step.knockback,
            hitstun: step.hitstunSec,
            isHeavyKnockdown: step.isHeavyHit,
            triggerSkid: step.triggerSkid,
            skidDuration: step.skidDurationSec,
            skidPower: step.skidPower,
            sourceType: 'melee',
            attackOriginX: m.x,
            attackOriginZ: m.z,
            hitstopKey: step.hitstopKey,
            hitstopSec: step.hitstopOverrideSec,
            shakeAmplitudeOverride: step.shakeAmplitude,
            shakeDurationOverrideSec: step.shakeDurationSec,
            allowCrit: step.allowCrit,
          });
          const chainOk =
            res.outcome !== 'PARRIED' &&
            res.outcome !== 'CORE_SHATTER' &&
            res.outcome !== 'DEAD' &&
            res.outcome !== 'EVADED';
          if (chainOk && step.stepIndex < 3 && m.action === 'MELEE') {
            if (this.rng() < step.chainProb) {
              meta.chainTriggered = true;
            }
          }
        }
      }

      if (meta.chainTriggered && meta.elapsed >= step.startup + step.active) {
        const spinBranchProb = step.offenseSpinBranchProb ?? 0;
        if (step.stepIndex === 2 && spinBranchProb > 0 && kf.spinKickCd <= 0 && this.rng() < spinBranchProb) {
          this.startSpinKick(m, opp);
          return;
        }
        const nextStep = (step.stepIndex + 1) as 2 | 3;
        this.startMeleeStep(m, opp, nextStep);
        return;
      }

      if (m.actionTimer <= 0) {
        m.action = 'IDLE';
        m.actionMeta = null;
        m.meleeCd = m.def.stats.meleeComboCooldown;
        this.setAttackCadence(m, 1.0);
      }
      return;
    }

    if (m.action === 'DASH_ATTACK' && m.actionMeta?.kind === 'DASH_ATTACK') {
      const meta = m.actionMeta;
      const da = meta.da;
      meta.elapsed += simDt;

      if (!meta.swingSfxPlayed && meta.elapsed >= da.startup * 0.4) {
        meta.swingSfxPlayed = true;
        this.art.audio.playSfx('melee_swing', 0.9);
      }

      if (meta.elapsed <= da.startup) {
        const dist = dist2D(m.x, m.z, opp.x, opp.z);
        if (dist > 1.8) {
          const dir = normalize2D(opp.x - m.x, opp.z - m.z);
          m.facingX = dir.x;
          m.facingZ = dir.z;
          const spd = da.lungeDistance / da.startup;
          m.x += dir.x * spd * simDt;
          m.z += dir.z * spd * simDt;
        }
      }

      if (!meta.hitResolved && meta.elapsed >= da.startup) {
        meta.hitResolved = true;
        this.emitSkillStrikeVfx(da.vfxPreset, m, opp, 1.92, 1.06, 0.95, 0.06);
        this.art.audio.playSfx(da.sfxPreset, 0.92);
        const dist = dist2D(m.x, m.z, opp.x, opp.z);
        if (dist <= da.range + COMBAT_RULES_CONFIG.mechaBodyCollisionRadius) {
          const res = this.applyDamage(m, opp, {
            baseDamage: da.damage,
            shieldMultiplier: da.shieldMultiplier,
            knockback: da.knockback,
            hitstun: da.hitstunSec,
            sourceType: 'melee',
            attackOriginX: m.x,
            attackOriginZ: m.z,
            hitstopKey: da.hitstopKey,
            hitstopSec: da.hitstopOverrideSec,
            shakeAmplitudeOverride: da.shakeAmplitude,
            shakeDurationOverrideSec: da.shakeDurationSec,
            allowCrit: da.allowCrit,
          });
          if (
            da.chainsIntoStep2 &&
            (res.outcome === 'HIT' || res.outcome === 'ARMOR_BREAK') &&
            m.action === 'DASH_ATTACK'
          ) {
            this.startMeleeStep(m, opp, 2);
            return;
          }
        }
      }

      if (m.actionTimer <= 0) {
        m.action = 'IDLE';
        m.actionMeta = null;
        this.setAttackCadence(m, 0.85);
      }
      return;
    }

    // 终极蓄力爆拳实打段 (ULTIMATE_ACTIVE): 完全由 m.skills.ultimate 数据驱动
    if (m.action === 'ULTIMATE_ACTIVE' && m.actionMeta?.kind === 'ULTIMATE') {
      const meta = m.actionMeta;
      const ultSkill = m.skills.ultimate;
      const ultSpec = ultSkill.ultimateSpec;
      const fistColorHex = m.def.palette.fistGlow.activeHex;
      const rushSpeed = ultSpec?.rushSpeed ?? ultSkill.dashSpeed;
      const hitAt = ultSkill.hitAtSec;
      meta.activeElapsed += simDt;

      const blitzOrbitFlashes =
        ultSpec?.blitzOrbitFlashes ?? (ultSkill.vfxPreset === 'ult_zero_blitz' ? 5 : 0);
      const hasOrbitBlitz = blitzOrbitFlashes > 0;
      if (!kf.ultHitLanded) {
        kf.fistChargeGlow = 1.0;
        const dist = dist2D(m.x, m.z, opp.x, opp.z);
        const dir = normalize2D(opp.x - m.x, opp.z - m.z);
        m.facingX = dir.x;
        m.facingZ = dir.z;

        // 0 ~ hitAt 超音速突进逼近目标
        if (meta.activeElapsed <= hitAt + 0.02 && dist > 2.15) {
          const travel = Math.min(dist - 2.15, rushSpeed * simDt);
          m.x += dir.x * travel;
          m.z += dir.z * travel;

          // 高速贯穿空气音爆环 + 克制残影（间距 >= 1.45m 防糊脸；配置了环绕闪袭的技能走多段瞬闪残影）
          if (!hasOrbitBlitz) {
            meta.afterimageTimer -= simDt;
            if (meta.afterimageTimer <= 0 && dist > 2.4) {
              if (this.trySpawnAfterimage(m, fistColorHex)) {
                meta.afterimageTimer = 0.06;
              }
            }
          }
          if (kf.ultSonicCount < 3 && meta.activeElapsed >= kf.ultSonicCount * 0.085) {
            kf.ultSonicCount += 1;
            this.tmpPosA.set(m.x + dir.x * 0.9, 2.05, m.z + dir.z * 0.9);
            this.tmpDir.set(dir.x, 0, dir.z).normalize();
            this.art.vfx.spawnMuzzleShockRing?.(this.tmpPosA, this.tmpDir, AIR_SHOCK_WHITE, 2.1);
            this.art.vfx.spawnMuzzleShockRing?.(this.tmpPosA, this.tmpDir, fistColorHex, 1.55);
          }
        }

        // 环绕闪袭残影与切线（由 ultimateSpec.blitzOrbitFlashes 驱动，不拆伤害不破守恒）
        if (hasOrbitBlitz) {
          const maxOrbR = Math.max(
            0.8,
            this.currentArenaRadius - COMBAT_RULES_CONFIG.mechaBodyCollisionRadius,
          );
          const baseAngle = Math.atan2(meta.lockedDirX, meta.lockedDirZ);
          const flashInterval = blitzOrbitFlashes > 1 ? 0.20 / (blitzOrbitFlashes - 1) : 0;
          while (
            kf.ultBlitzFlashes < blitzOrbitFlashes &&
            meta.activeElapsed >= 0.04 + kf.ultBlitzFlashes * flashInterval
          ) {
            const flashIdx = kf.ultBlitzFlashes++;
            const orbitAngle = baseAngle + flashIdx * ((Math.PI * 2) / blitzOrbitFlashes);
            let fx = opp.x + Math.sin(orbitAngle) * 2.55;
            let fz = opp.z + Math.cos(orbitAngle) * 2.55;
            const fr = Math.hypot(fx, fz);
            if (fr > maxOrbR && fr > 1e-6) {
              const s = maxOrbR / fr;
              fx *= s;
              fz *= s;
            }
            const fYaw = Math.atan2(opp.x - fx, opp.z - fz);
            this.tmpPosA.set(fx, opp.y, fz);
            this.art.vfx.spawnAfterimage(
              this.getSlotChannel(m.slot),
              this.tmpPosA,
              fYaw,
              fistColorHex,
              true,
            );
            this.tmpPosB.set(fx, 1.95 + (flashIdx % 2 === 0 ? 0.28 : -0.18), fz);
            this.tmpTargetPos.set(opp.x, 1.95, opp.z);
            this.tmpDir
              .set(opp.x - fx, flashIdx % 2 === 0 ? -0.15 : 0.15, opp.z - fz)
              .normalize();
            this.art.vfx.spawnSkillVfx?.(
              'blink_cut_line',
              this.tmpPosB,
              this.tmpDir,
              this.tmpTargetPos,
              fistColorHex,
              0.82,
              m.id,
            );
            this.art.audio.playSfx('blink_zip', 0.72 + flashIdx * 0.05);
          }
        }

        // Close-range casts still need their windup before contact.
        if (meta.activeElapsed >= hitAt) {
          kf.ultHitLanded = true;
          this.isUltCinematicCharge = false;
          // 取消落空时黏在对手身上的爆炸、裂屏和震屏，保留招式自身的收势。
          const contactDist = dist2D(m.x, m.z, opp.x, opp.z);
          if (contactDist > 5.4 || opp.invincibleTimer > 0 || opp.hp <= 0) return;
          // 在拳锋实际命中的精准当帧触发 68ms 通用主题色一文字裂屏冲击帧
          this.art.pipeline.triggerImpactFrame?.('custom_accent', 0.068, {
            accentHex: m.def.ultImpactAccent,
            angleRad: m.def.ultImpactAngle,
          });
          const hand = this.getRig(m.slot).getSocketWorldPos('rightHand', this.tmpRightHand);
          this.tmpPosA.set(
            (hand.x + opp.x) * 0.5,
            2.1,
            (hand.z + opp.z) * 0.5,
          );
          this.tmpDir.set(dir.x, 0.15, dir.z).normalize();

          const craterRadius = ultSkill.craterRadius > 0 ? ultSkill.craterRadius : 4.8;
          // 3 层贯穿空气音爆环 + 48 粒高规火星 + 32 碎甲 + 空间撕裂斜斩裂隙 + 永久焦坑！
          this.art.vfx.spawnMuzzleShockRing?.(this.tmpPosA, this.tmpDir, AIR_SHOCK_WHITE, 2.2);
          this.art.vfx.spawnMuzzleShockRing?.(this.tmpPosA, this.tmpDir, fistColorHex, 1.55);
          this.art.vfx.spawnMuzzleShockRing?.(this.tmpPosA, this.tmpDir, AIR_SHOCK_WHITE, 0.95);
          this.tmpTargetPos.set(opp.x, 2.0, opp.z);
          if (ultSpec?.spawnSlashRift ?? ultSkill.vfxPreset !== 'ult_molten_quake') {
            this.art.vfx.spawnUltSlashRift?.(hand, this.tmpTargetPos, fistColorHex, 1.35);
          }
          this.art.vfx.spawnSkillVfx?.(
            ultSkill.vfxPreset,
            hand,
            this.tmpDir,
            this.tmpTargetPos,
            fistColorHex,
            1.35,
            m.id,
          );
          this.tmpPosB.set(opp.x, 0.12, opp.z);
          this.art.vfx.spawnFloorScorch?.(this.tmpPosB, 'crater', fistColorHex, craterRadius, m.yaw);
          this.art.vfx.spawnShockwave(this.tmpPosB, AIR_SHOCK_WHITE, 9.5, 0.48);
          this.art.vfx.spawnHitSparks(this.tmpPosA, this.tmpDir, SPARK_ORANGE_GOLD, 34, 1.5);
          this.art.vfx.spawnHitSparks(this.tmpPosA, this.tmpDir, fistColorHex, 14, 1.35);
          this.art.vfx.spawnSmokeBurst?.(this.tmpPosB, 14, 1.65);
          this.art.vfx.spawnMetalDebris?.(this.tmpPosA, this.tmpDir, 32, 0x2c3340);
          this.art.arena.triggerFloorImpact(opp.x, opp.z, fistColorHex, 1.5);
          this.art.pipeline.triggerChromaticPulse(0.65);
          this.art.audio.playSfx('ko_explosion', 0.95);
          this.art.audio.playSfx('melee_hit', 1.0);
          const ultSigSfx =
            ultSkill.sfxPreset !== 'ult_startup'
              ? ultSkill.sfxPreset
              : m.skills.offense[1].sfxPreset !== 'wall_impact'
              ? m.skills.offense[1].sfxPreset
              : m.skills.basicCombo.sfxPreset;
          this.art.audio.playSfx(ultSigSfx, 0.96);

          this.applyDamage(m, opp, {
            baseDamage: ultSkill.damage,
            shieldMultiplier: ultSkill.shieldMultiplier,
            shieldPierceRatio: ultSkill.shieldPierceRatio,
            knockback: ultSkill.knockback,
            hitstun: ultSkill.hitstunSec,
            isHeavyKnockdown: true,
            triggerSkid: ultSkill.triggerSkid,
            skidDuration: ultSkill.skidDurationSec,
            skidPower: ultSkill.skidPower,
            isUltimate: true,
            sourceType: 'ultimate',
            attackOriginX: m.x,
            attackOriginZ: m.z,
            impactY: 2.1,
            hitstopKey: ultSkill.hitstopKey,
            hitstopSec: ultSkill.hitstopOverrideSec,
            slowMoScale:
              ultSkill.slowMoScaleOverride ?? COMBAT_FEEL_CONFIG.ultimateImpact.slowMoScale,
            slowMoDurationSec:
              ultSkill.slowMoDurationOverrideSec ??
              COMBAT_FEEL_CONFIG.ultimateImpact.slowMoDurationSec,
            guardDamageReductionOverride: ultSpec?.guardDamageReduction,
            allowCrit: ultSkill.allowCrit,
            suppressShake: true,
          });
          if (opp.hp > 0) {
            this.tmpShakeDir.set(dir.x, 0.15, dir.z).normalize();
            this.triggerCameraShake(
              ultSkill.shakeAmplitude,
              ultSkill.shakeDurationSec,
              this.tmpShakeDir,
            );
          }
        }
      } else {
        // 轰中后的霸气收拳余韵
        kf.fistChargeGlow = Math.max(0, kf.fistChargeGlow - simDt * 1.4);
      }

      if (m.actionTimer <= 0) {
        m.action = 'ULTIMATE_RECOVERY';
        m.actionTimer = m.actionDuration = ULT_RECOVERY_SEC;
        m.actionMeta = null;
        kf.fistChargeGlow = 0;
        this.isUltCinematicCharge = false;
        if (this.ultCasterSlot === m.slot) {
          this.ultCasterSlot = null;
          this.ultCasterId = null;
          this.ultMoveName = null;
        }
      }
      return;
    }

    if (m.actionTimer <= 0) {
      m.action = 'IDLE';
      m.actionMeta = null;
    }
  }

  // ============================================================================
  // 开放停机坪物理（无柱无水晶，双机推挤 + 边缘弹壁与 Overdrive 缩圈）
  // ============================================================================

  private resolveHelipadPhysics(simDt: number): void {
    const bodyR = COMBAT_RULES_CONFIG.mechaBodyCollisionRadius;

    // 1. 双机近身防重叠推挤
    const dx = this.p2.x - this.p1.x;
    const dz = this.p2.z - this.p1.z;
    const dist = Math.hypot(dx, dz);
    const minSep = bodyR * 2;
    if (dist < minSep) {
      const dir = normalize2D(dx, dz);
      const push = (minSep - dist) * 0.5;
      this.p1.x -= dir.x * push;
      this.p1.z -= dir.z * push;
      this.p2.x += dir.x * push;
      this.p2.z += dir.z * push;
    }

    // 2. 停机坪圆形外缘边界 (15.5m -> Overdrive 缩圈至 9.5m)
    const collapseActive = this.matchClock >= MATCH_CONFIG.arenaCollapse.startTime;
    const maxAllowedR = this.currentArenaRadius - bodyR;
    this.wallBurnSparkTimer = Math.max(0, this.wallBurnSparkTimer - simDt);

    for (const m of [this.p1, this.p2]) {
      const kf = this.kungFu[m.slot];
      const r = Math.hypot(m.x, m.z);
      if (r > maxAllowedR) {
        const inward = normalize2D(-m.x, -m.z);
        const fastSkidImpact =
          kf.subAction === 'SKID_KNOCKBACK' &&
          kf.subElapsed < kf.subDuration * 0.72 &&
          m.wallBounceCd <= 0;
        if (
          (fastSkidImpact ||
            (m.knockbackRemaining >= ARENA_CONFIG.wallBounceTriggerKnockback &&
              m.wallBounceCd <= 0))
        ) {
          const impactX = -inward.x * this.currentArenaRadius;
          const impactZ = -inward.z * this.currentArenaRadius;
          m.knockbackRemaining = 0;
          m.knockbackVx = 0;
          m.knockbackVz = 0;
          kf.skidTotalDist = 0;
          m.wallBounceCd = ARENA_CONFIG.wallBounceInternalCooldown;
          m.x = -inward.x * Math.max(0, maxAllowedR - 1.8);
          m.z = -inward.z * Math.max(0, maxAllowedR - 1.8);

          this.tmpPosA.set(impactX, 1.8, impactZ);
          this.tmpDir.set(inward.x, 0.25, inward.z).normalize();
          // A parried unit rebounds inside the rim in this same step. A full wall burst
          // would mark empty space behind it during the close-up of the two gloves.
          if (m.action !== 'PARRY_STAGGER') {
            this.art.vfx.spawnHitSparks(this.tmpPosA, this.tmpDir, SPARK_ORANGE_GOLD, 32, 1.3);
            this.art.vfx.spawnShockwave(this.tmpPosA, AIR_SHOCK_WHITE, 5.0, 0.36, this.tmpDir);
            this.art.arena.triggerFloorImpact(impactX, impactZ, SPARK_ORANGE_GOLD, 1.05);
          }
          this.art.audio.playSfx('wall_impact', 0.95);

          this.applyDamage(this.getOpponent(m), m, {
            baseDamage: 24,
            shieldMultiplier: 1.0,
            isWallOrBurn: true,
            bypassesShield: true,
            sourceType: 'env',
          });
          if (m.hp > 0) {
            this.tmpShakeDir.set(inward.x, 0.1, inward.z).normalize();
            this.triggerCameraShake(0.10, 0.10, this.tmpShakeDir);
          }
        } else {
          m.x = -inward.x * maxAllowedR;
          m.z = -inward.z * maxAllowedR;
        }
      }

      if (
        collapseActive &&
        Math.hypot(m.x, m.z) >= maxAllowedR - MATCH_CONFIG.arenaCollapse.wallBurnEdgeTolerance
      ) {
        this.applyDamage(null, m, {
          baseDamage: MATCH_CONFIG.arenaCollapse.wallBurnDps * simDt,
          isWallOrBurn: true,
          bypassesShield: true,
          sourceType: 'env',
        });
        if (this.wallBurnSparkTimer <= 0) {
          this.wallBurnSparkTimer = 0.22;
          this.tmpPosA.set(m.x, 1.6, m.z);
          this.tmpDir.set(-m.x, 0.4, -m.z).normalize();
          this.art.vfx.spawnHitSparks(this.tmpPosA, this.tmpDir, 0xff3b4e, 8, 0.65);
        }
      }
    }
  }

  // ============================================================================
  // KO 慢动作终结与 90s 超时判胜
  // ============================================================================

  private triggerKnockout(winnerSlot: MatchSlot): void {
    const loserSlot = this.getOtherSlot(winnerSlot);
    const loser = this.getMechaBySlot(loserSlot);
    const winner = this.getMechaBySlot(winnerSlot);

    this.phase = 'ko_slowmo';
    winner.vx = winner.vz = 0;
    winner.moveDirX = winner.moveDirZ = 0;
    this.koWinnerSlot = winnerSlot;
    this.koLoserSlot = loserSlot;
    this.koSlowMoElapsed = 0;
    this.koExplosionStage = 1;
    this.koWinnerSettled = false;
    this.ultFreezeTimer = 0;
    this.ultDimIntensity = 0;
    this.isUltCinematicCharge = false;
    this.ultCasterSlot = null;
    this.ultCasterId = null;
    this.ultMoveName = null;
    this.ultVacuumTriggered = false;
    this.art.pipeline.setUltDim?.(0);
    this.cancelUltTelegraph(this.p1, 0);
    this.cancelUltTelegraph(this.p2, 0);

    const loserKf = this.kungFu[loserSlot];
    loserKf.subAction = 'NONE';
    loserKf.fistChargeGlow = 0;
    const koFallDur = Math.max(0.2, 1.42 - COMBAT_FEEL_CONFIG.knockout.hitstopSec);
    loser.action = 'KO';
    loser.actionDuration = koFallDur;
    loser.actionTimer = koFallDur;
    loser.actionMeta = null;

    // 致命一击把败者轰飞数米倒在湿润停机坪上
    const blastDir = normalize2D(loser.x - winner.x, loser.z - winner.z);
    this.applyKnockback(loser, blastDir.x, blastDir.z, 5.2);

    this.clearActiveVisuals();

    this.art.audio.setBgmStage('ko');
    this.currentBgmStage = 'ko';
    this.art.audio.speakBattleEvent?.('ko', {
      actor: winnerSlot,
      mechaId: winner.id,
      speakerMechaId: winner.id,
      p1Won: winnerSlot === 'p1',
    });
    this.spawnKoImpactBurst(loser, true);
    this.tmpShakeDir.set(blastDir.x, 0.15, blastDir.z).normalize();
    this.applyHitFeedback(COMBAT_FEEL_CONFIG.knockout, this.tmpShakeDir);

    this.directorCam.triggerEvent({
      type: 'ko',
      priority: 4,
      focusUnit: loser.id,
      otherUnit: winner.id,
      focusSlot: loserSlot,
      otherSlot: winnerSlot,
      focusPos: { x: loser.x, y: 1.6, z: loser.z },
      duration:
        COMBAT_FEEL_CONFIG.knockout.hitstopSec +
        CAMERA_CONFIG.knockoutOrbit.durationSec +
        0.2,
      shakeIntensity: 0,
    });

    this.pushBanner(
      'ko',
      '击倒！',
      `${winner.def.displayName} 获胜`,
      winner.def.themeCss.accentSoft,
      2.4,
      winner.id,
      winnerSlot,
    );
  }

  private resolveTimeoutWinner(): void {
    const p1HpPct = this.p1.hp / this.p1.cfg.maxHp;
    const p2HpPct = this.p2.hp / this.p2.cfg.maxHp;

    let winnerSlot: MatchSlot = 'p1';
    if (Math.abs(p1HpPct - p2HpPct) > 1e-4) {
      winnerSlot = p1HpPct > p2HpPct ? 'p1' : 'p2';
    } else if (Math.abs(this.p1.shield - this.p2.shield) > 1e-2) {
      winnerSlot = this.p1.shield > this.p2.shield ? 'p1' : 'p2';
    } else {
      winnerSlot = this.p1.stats.damageDealt >= this.p2.stats.damageDealt ? 'p1' : 'p2';
    }

    const winner = this.getMechaBySlot(winnerSlot);
    this.cancelUltTelegraph(this.p1, 0);
    this.cancelUltTelegraph(this.p2, 0);
    this.art.audio.setBgmStage('ko');
    this.currentBgmStage = 'ko';
    this.art.audio.speakBattleEvent?.('ko', {
      actor: winnerSlot,
      mechaId: winner.id,
      speakerMechaId: winner.id,
      p1Won: winnerSlot === 'p1',
    });
    this.pushBanner(
      'timeout',
      '时间到！',
      `${winner.def.displayName} 判定获胜`,
      winner.def.themeCss.accentSoft,
      2.4,
      winner.id,
      winnerSlot,
    );
    this.finalizeMatch(winnerSlot, 'timeout');
  }

  private finalizeMatch(winnerSlot: MatchSlot, reason: MatchEndReason): void {
    const loserSlot = this.getOtherSlot(winnerSlot);
    this.phase = 'result';
    this.autoRematchCountdown = this.onlineCombatCtx?.isRoomDuel
      ? null
      : MATCH_CONFIG.rematchAutoCountdown;

    this.cancelUltTelegraph(this.p1, 0);
    this.cancelUltTelegraph(this.p2, 0);
    this.isUltCinematicCharge = false;
    this.ultCasterSlot = null;
    this.ultCasterId = null;
    this.ultMoveName = null;
    this.ultVacuumTriggered = false;
    this.ultDimIntensity = 0;
    this.art.pipeline.setUltDim?.(0);
    this.clearActiveVisuals();
    const winnerMecha = this.getMechaBySlot(winnerSlot);
    const loserMecha = this.getMechaBySlot(loserSlot);
    this.kungFu[winnerSlot].subAction = 'NONE';
    this.kungFu[winnerSlot].airHeight = 0;
    this.kungFu[winnerSlot].fistChargeGlow = 0;
    winnerMecha.action = 'IDLE';
    winnerMecha.actionTimer = 0;
    winnerMecha.actionDuration = 0;
    winnerMecha.actionMeta = null;
    winnerMecha.vx = 0;
    winnerMecha.vz = 0;
    winnerMecha.knockbackRemaining = 0;
    winnerMecha.isParryWindow = false;
    winnerMecha.boostIntensity = 0.2;
    winnerMecha.phaseShiftAlpha = 1;
    winnerMecha.hitFlash = 0;

    if (reason === 'ko') {
      this.art.vfx.reset();
      loserMecha.actionTimer = 0;
      this.kungFu[loserSlot].airHeight = 0;
    } else {
      this.kungFu[loserSlot].subAction = 'NONE';
      this.kungFu[loserSlot].airHeight = 0;
      this.kungFu[loserSlot].fistChargeGlow = 0;
      loserMecha.action = 'IDLE';
      loserMecha.actionTimer = 0;
      loserMecha.actionDuration = 0;
      loserMecha.actionMeta = null;
      loserMecha.vx = 0;
      loserMecha.vz = 0;
      loserMecha.knockbackRemaining = 0;
      loserMecha.isParryWindow = false;
      loserMecha.phaseShiftAlpha = 1;
      loserMecha.hitFlash = 0;
    }

    const toStats = (m: MechaRuntime): MechaMatchStats => ({
      id: m.id,
      slot: m.slot,
      damageDealt: Math.round(m.stats.damageDealt),
      damageTaken: Math.round(m.stats.damageTaken),
      shieldDamageDealt: Math.round(m.stats.shieldDamageDealt),
      armorBreaksInflicted: m.stats.armorBreaksInflicted,
      armorBreaksSuffered: m.stats.armorBreaksSuffered,
      perfectParries: m.stats.perfectParries,
      maxCombo: m.stats.maxCombo,
      nodesCaptured: 0,
      ultsUsed: m.stats.ultsUsed,
      coreShattered: m.coreShattered,
      finalHp: Math.round(m.hp),
      finalHpRatio: m.hp / m.cfg.maxHp,
      finalShield: Math.round(m.shield),
    });

    const p1Stats = toStats(this.p1);
    const p2Stats = toStats(this.p2);
    const legacyStats: Record<MechaId, MechaMatchStats> = {
      [this.p1.id]: p1Stats,
      [this.p2.id]: p2Stats,
    };

    this.matchResult = {
      winner: winnerMecha.id,
      loser: loserMecha.id,
      winnerSlot,
      loserSlot,
      reason,
      duration: Math.round(this.matchClock * 10) / 10,
      seed: this.currentSeed,
      stats: legacyStats,
      slotStats: {
        p1: p1Stats,
        p2: p2Stats,
      },
    };

    if (!this.matchEndCallbackFired && this.onlineCombatCtx?.onMatchEnd) {
      this.matchEndCallbackFired = true;
      this.onlineCombatCtx.onMatchEnd(this.matchResult);
    }
  }

  // ============================================================================
  // 只读快照构建 (MechaRenderState, ArenaRenderState, MatchHudSnapshot)
  // ============================================================================

  private mapActionState(m: MechaRuntime, kf: KungFuExt): {
    action: ActionState;
    actionProgress: number;
    comboStep: 0 | 1 | 2 | 3;
    isSlashActive: boolean;
  } {
    if (kf.subAction !== 'NONE') {
      const p =
        kf.subDuration > 0.001
          ? Math.min(1, Math.max(0, kf.subElapsed / kf.subDuration))
          : 0;
      switch (kf.subAction) {
        case 'SPIN_KICK':
          return {
            action: 'spin_kick',
            actionProgress: p,
            comboStep: 2,
            isSlashActive: p >= 0.22 && p <= 0.62,
          };
        case 'AERIAL_SLAM':
          return {
            action: 'aerial_slam',
            actionProgress: p,
            comboStep: 3,
            isSlashActive: p >= 0.45 && p <= 0.76,
          };
        case 'FIST_CLASH':
          return {
            action: 'fist_clash',
            actionProgress: p,
            comboStep: 0,
            isSlashActive: false,
          };
        case 'SKID_KNOCKBACK':
          return {
            action: 'skid_knockback',
            actionProgress: p,
            comboStep: 0,
            isSlashActive: false,
          };
        case 'ULT_TELEGRAPH': {
          const moving = Math.hypot(m.vx, m.vz) > 0.5;
          return {
            action: moving ? 'move' : 'idle',
            actionProgress: p,
            comboStep: 0,
            isSlashActive: false,
          };
        }
      }
    }

    const actionProgress =
      m.actionDuration > 0.001
        ? Math.min(1, Math.max(0, 1 - m.actionTimer / m.actionDuration))
        : 0;

    switch (m.action) {
      case 'IDLE': {
        const moving = Math.hypot(m.vx, m.vz) > 0.5;
        return { action: moving ? 'move' : 'idle', actionProgress, comboStep: 0, isSlashActive: false };
      }
      case 'DASH':
        return { action: 'dash', actionProgress, comboStep: 0, isSlashActive: false };
      case 'MELEE': {
        const meta = m.actionMeta?.kind === 'MELEE' ? m.actionMeta : null;
        const stepIdx = meta ? meta.step.stepIndex : 1;
        const action: ActionState =
          stepIdx === 1 ? 'melee1' : stepIdx === 2 ? 'melee2' : 'melee3';
        // 仅第 3 段爆裂上勾拳触发短促拳风轨迹
        const slashOn =
          stepIdx === 3 &&
          meta !== null &&
          meta.elapsed >= meta.step.startup * 0.45 &&
          meta.elapsed <= meta.step.startup + meta.step.active + 0.05;
        return { action, actionProgress, comboStep: stepIdx, isSlashActive: slashOn };
      }
      case 'DASH_ATTACK': {
        return { action: 'dash_attack', actionProgress, comboStep: 1, isSlashActive: false };
      }
      case 'RANGED_LIGHT':
        return { action: 'ranged_light', actionProgress, comboStep: 0, isSlashActive: false };
      case 'HEAVY_CHARGE':
        return { action: 'charge_start', actionProgress, comboStep: 0, isSlashActive: false };
      case 'HEAVY_RECOVERY':
        return { action: 'ranged_heavy', actionProgress, comboStep: 0, isSlashActive: false };
      case 'GUARD':
      case 'GUARD_RELEASE':
        return { action: 'guard', actionProgress, comboStep: 0, isSlashActive: false };
      case 'PARRY_COUNTER':
        return { action: 'parry_counter', actionProgress, comboStep: 0, isSlashActive: true };
      case 'PARRY_STAGGER':
      case 'HITSTUN':
        return { action: 'hitstun', actionProgress, comboStep: 0, isSlashActive: false };
      case 'ARMOR_BREAK':
        return { action: 'armor_break', actionProgress, comboStep: 0, isSlashActive: false };
      case 'CORE_SHATTER':
        return { action: 'core_shatter', actionProgress, comboStep: 0, isSlashActive: false };
      case 'ULTIMATE_FREEZE':
        return { action: 'ult_startup', actionProgress, comboStep: 0, isSlashActive: false };
      case 'ULTIMATE_ACTIVE': {
        const slashOn = !kf.ultHitLanded || actionProgress < 0.42;
        return { action: 'ult_active', actionProgress, comboStep: 0, isSlashActive: slashOn };
      }
      case 'ULTIMATE_RECOVERY':
        return { action: 'ult_recovery', actionProgress, comboStep: 0, isSlashActive: false };
      case 'KO':
        return { action: 'ko', actionProgress, comboStep: 0, isSlashActive: false };
    }
  }

  private resolveRenderPose(
    m: MechaRuntime,
    kf: KungFuExt,
    mappedAction: ActionState,
  ): { poseId?: PosePrimitiveId; poseModifier?: PoseModifier } {
    const baseMod = m.def.poseModifier;
    let poseId: PosePrimitiveId | undefined;
    let skillMod: PoseModifier | undefined;

    if (kf.subAction === 'SPIN_KICK') {
      poseId = m.skills.offense[0].poseId;
      skillMod = m.skills.offense[0].poseModifier;
    } else if (kf.subAction === 'AERIAL_SLAM') {
      poseId = m.skills.offense[1].poseId;
      skillMod = m.skills.offense[1].poseModifier;
    } else if (m.action === 'MELEE' && m.actionMeta?.kind === 'MELEE') {
      poseId = m.actionMeta.step.poseId;
      skillMod = m.actionMeta.step.poseModifier;
    } else if (m.action === 'DASH_ATTACK' && m.actionMeta?.kind === 'DASH_ATTACK') {
      poseId = m.actionMeta.da.poseId;
      skillMod = m.actionMeta.da.poseModifier;
    } else if (m.action === 'GUARD' || m.action === 'GUARD_RELEASE') {
      poseId = m.skills.defense.poseId;
      skillMod = m.skills.defense.poseModifier;
    } else if (m.action === 'PARRY_COUNTER') {
      poseId = m.skills.defense.defenseSpec?.counterPoseId;
      skillMod = m.skills.defense.poseModifier;
    } else if (m.action === 'ULTIMATE_ACTIVE' || m.action === 'ULTIMATE_RECOVERY') {
      poseId = m.skills.ultimate.poseId;
      skillMod = m.skills.ultimate.poseModifier;
    } else {
      const ov = m.def.animProfile.actionOverrides?.[mappedAction];
      if (ov) {
        poseId = ov.poseId;
        skillMod = ov.modifier;
      }
    }

    const poseModifier: PoseModifier = skillMod ? { ...baseMod, ...skillMod } : baseMod;
    return { poseId, poseModifier };
  }

  private buildMechaRenderState(
    m: MechaRuntime,
    opp: MechaRuntime,
    alpha: number,
  ): MechaRenderState {
    const kf = this.kungFu[m.slot];
    const oppKf = this.kungFu[opp.slot];
    const mapped = this.mapActionState(m, kf);
    const { poseId, poseModifier } = this.resolveRenderPose(m, kf, mapped.action);

    const rx = kf.prevX + (m.x - kf.prevX) * alpha;
    const ry = kf.prevY + (m.y - kf.prevY) * alpha;
    const rz = kf.prevZ + (m.z - kf.prevZ) * alpha;
    const rYaw = lerpAngleShortest(kf.prevYaw, m.yaw, alpha);
    const rAir = kf.prevAirHeight + (kf.airHeight - kf.prevAirHeight) * alpha;

    const oppRx = oppKf.prevX + (opp.x - oppKf.prevX) * alpha;
    const oppRy = oppKf.prevY + (opp.y - oppKf.prevY) * alpha;
    const oppRz = oppKf.prevZ + (opp.z - oppKf.prevZ) * alpha;
    const oppAir = oppKf.prevAirHeight + (oppKf.airHeight - oppKf.prevAirHeight) * alpha;

    const telegraphDur = Math.max(0.05, kf.subDuration || ULT_TELEGRAPH_DURATION);
    const ultTelegraph =
      kf.subAction === 'ULT_TELEGRAPH'
        ? Math.min(1, Math.max(0, kf.ultTelegraphElapsed / telegraphDur))
        : 0;

    return {
      id: m.id,
      slot: m.slot,
      position: { x: rx, y: ry, z: rz },
      velocity: { x: m.vx, y: m.vy, z: m.vz },
      yaw: rYaw,
      action: mapped.action,
      actionProgress: mapped.actionProgress,
      comboStep: mapped.comboStep,
      boostIntensity: m.boostIntensity,
      isDashing: m.action === 'DASH' || (this.phase === 'intro' && ry > 0.2),
      isGuarding: m.action === 'GUARD',
      shieldRatio: m.shield / m.cfg.maxShield,
      shieldActive: m.shield > 0 && !m.shieldBroken,
      shieldHitFlash: m.shieldHitFlash,
      parryFlash: m.parryFlash,
      hitFlash: m.hitFlash,
      chargeRatio: kf.fistChargeGlow,
      isArmorBroken: m.shieldBroken,
      isPhaseTwo: m.phase2,
      isOverclocked: false,
      isOverdrive: this.overdriveActive,
      isKo: m.action === 'KO',
      isKnockdown: kf.subAction === 'SKID_KNOCKBACK' && kf.skidKnockdown,
      phaseShiftAlpha: m.phaseShiftAlpha,
      isSlashActive: mapped.isSlashActive,
      targetPos: { x: oppRx, y: oppRy + oppAir + 1.9, z: oppRz },
      fistChargeGlow: kf.fistChargeGlow,
      airHeight: rAir,
      poseId,
      poseModifier,
      ultTelegraph,
    };
  }

  private buildDisabledNodeRenderState(): CentralNodeRenderState {
    return {
      state: 'inactive',
      active: false,
      position: ARENA_CONFIG.overdriveNode.position,
      radius: ARENA_CONFIG.overdriveNode.captureRadius,
      warningProgress: 0,
      captureProgress: 0,
      capturingUnit: null,
      capturingSlot: null,
      contested: false,
      lastCapturedBy: null,
      lastCapturedSlot: null,
      nextSpawnIn: 0,
    };
  }

  private buildArenaRenderState(alpha: number): ArenaRenderState {
    const toPillar = (p: PillarRuntimeState): HoloPillarRenderState => ({
      id: p.id,
      position: { x: p.x, y: 0, z: p.z },
      radius: p.radius,
      height: p.height,
      pillarDissolve: 1.0,
      hitFlash: 0,
      lastHitPos: { x: p.lastHitX, y: p.lastHitY, z: p.lastHitZ },
    });

    const kf1 = this.kungFu.p1;
    const kf2 = this.kungFu.p2;
    const p1x = kf1.prevX + (this.p1.x - kf1.prevX) * alpha;
    const p1y = kf1.prevY + (this.p1.y - kf1.prevY) * alpha + kf1.prevAirHeight + (kf1.airHeight - kf1.prevAirHeight) * alpha;
    const p1z = kf1.prevZ + (this.p1.z - kf1.prevZ) * alpha;
    const p2x = kf2.prevX + (this.p2.x - kf2.prevX) * alpha;
    const p2y = kf2.prevY + (this.p2.y - kf2.prevY) * alpha + kf2.prevAirHeight + (kf2.airHeight - kf2.prevAirHeight) * alpha;
    const p2z = kf2.prevZ + (this.p2.z - kf2.prevZ) * alpha;

    return {
      arenaRadius: this.currentArenaRadius,
      initialRadius: HELIPAD_RADIUS,
      minRadius: MATCH_CONFIG.arenaCollapse.endRadius,
      isCollapsing: this.matchClock >= MATCH_CONFIG.arenaCollapse.startTime,
      isOverdrive: this.overdriveActive,
      overdriveIntensity: this.overdriveIntensity,
      ultDimIntensity: this.ultDimIntensity,
      pillarDissolve: 1.0,
      pillars: [toPillar(this.pillars[0]), toPillar(this.pillars[1])],
      centralNode: this.buildDisabledNodeRenderState(),
      p1Pos: { x: p1x, y: p1y, z: p1z },
      p2Pos: { x: p2x, y: p2y, z: p2z },
      matchTime: this.matchClock,
    };
  }

  public getHudSnapshot(): MatchHudSnapshot {
    const toHud = (m: MechaRuntime, unitLabel: string): MechaHudState => {
      const kf = this.kungFu[m.slot];
      const telegraphDur = Math.max(0.05, kf.subDuration || ULT_TELEGRAPH_DURATION);
      const ultTelegraph =
        kf.subAction === 'ULT_TELEGRAPH'
          ? Math.min(1, Math.max(0, kf.ultTelegraphElapsed / telegraphDur))
          : 0;
      return {
        id: m.id,
        slot: m.slot,
        unitLabel,
        codename: m.def.codename,
        displayName: m.def.displayName,
        themeCss: m.def.themeCss,
        ultMoveName: m.def.ultMoveName,
        ultMoveSubName: m.def.ultMoveSubName,
        hp: m.hp,
        maxHp: m.cfg.maxHp,
        hpDelayedRatio: m.hpDelayedRatio,
        shield: m.shield,
        maxShield: m.cfg.maxShield,
        shieldBroken: m.shieldBroken,
        shieldRebootProgress:
          m.shieldBroken && m.armorBreakStunTimer <= 0
            ? 1 -
              Math.min(
                1,
                m.shieldRebootTimer / Math.max(0.01, COMBAT_RULES_CONFIG.shield.rebootCooldown),
              )
            : 0,
        boost: m.boost,
        maxBoost: COMBAT_RULES_CONFIG.boost.max,
        boostOverheated: m.overheatTimer > 0,
        ultGauge: m.ult,
        ultTelegraph,
        lastDamageSeq: kf.lastDamageSeq,
        lastDamageAmount: kf.lastDamageAmount,
        lastDamageTier: kf.lastDamageTier,
        lastDamageTag: kf.lastDamageTag,
        coreShattered: m.coreShattered,
        isOverclocked: false,
        overclockRemaining: 0,
        aiState: m.aiState,
        aiTag: getAiTacticalTag(m),
        comboCount: m.comboCount,
        isGuarding: m.action === 'GUARD',
        isArmorBroken: m.armorBreakStunTimer > 0,
      };
    };

    return {
      phase: this.phase,
      timeRemaining: Math.max(0, MATCH_CONFIG.maxDuration - this.matchClock),
      elapsedTime: this.matchClock,
      clockPaused: this.ultFreezeTimer > 0 || this.isPaused,
      isPaused: this.isPaused,
      isOverdrive: this.overdriveActive,
      isArenaCollapsing: this.matchClock >= MATCH_CONFIG.arenaCollapse.startTime,
      arenaRadius: this.currentArenaRadius,
      cameraMode: this.directorCam.getMode(),
      isUserCameraOverride: this.directorCam.isUserOverriding(),
      playbackSpeed: this.playbackSpeed,
      quality: this.art.pipeline.getQuality(),
      reducedFlash: this.isReducedFlash(),
      muted: this.art.audio.isMuted(),
      p1: toHud(this.p1, 'UNIT-01'),
      p2: toHud(this.p2, 'UNIT-02'),
      centralNode: this.buildDisabledNodeRenderState(),
      activeBanner: this.activeBanner,
      result: this.matchResult,
      autoStartCountdown: this.autoStartCountdown,
      autoRematchCountdown: this.autoRematchCountdown,
      matchNumber: this.matchNumber,
      fps: Math.round(this.fpsSmoothed),
      letterboxRatio: this.directorCam.getLetterboxRatio(),
      isUltCinematicCharge: this.isUltCinematicCharge,
      ultCasterId: this.ultCasterId,
      ultCasterSlot: this.ultCasterSlot,
      ultMoveName: this.ultMoveName,
      p1MechaId: this.p1.id,
      p2MechaId: this.p2.id,
    };
  }

  public dispose(): void {
    this.clearActiveVisuals();
  }
}
