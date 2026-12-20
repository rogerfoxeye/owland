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
  KUNG_FU_DAMAGE_CONFIG,
  MATCH_CONFIG,
  MECHA_CONFIGS,
  type HitFeedbackSpec,
} from '../config/balance';
import type {
  ActionState,
  ArenaRenderState,
  BannerEvent,
  BannerType,
  BgmStage,
  CameraMode,
  CentralNodeRenderState,
  HoloPillarRenderState,
  IArtContext,
  MatchEndReason,
  MatchHudSnapshot,
  MatchPhase,
  MatchResult,
  MechaHudState,
  MechaId,
  MechaMatchStats,
  MechaRenderState,
  PlaybackSpeed,
  QualityLevel,
  ReadonlyVec3,
  SpectatorControls,
} from '../types/game';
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

/** v4.0 双仿生格斗机甲专属显示名与能量色板（对齐 mechaPalette.ts） */
const V4_MECHA_META: Readonly<
  Record<
    MechaId,
    {
      readonly codeName: string;
      readonly displayName: string;
      readonly fistColorHex: number;
      readonly fistCssHex: string;
      readonly ultCodeName: string;
      readonly ultCnName: string;
      readonly ultMoveName: string;
    }
  >
> = {
  valkyrie: {
    codeName: 'PEARL STRIKER',
    displayName: '珍珠女武神',
    fistColorHex: 0xb44cff,
    fistCssHex: '#C084FC',
    ultCodeName: 'PLASMA OVERDRIVE FIST',
    ultCnName: '电浆贯空爆拳',
    ultMoveName: '电浆裂空',
  },
  ronin: {
    codeName: 'OBSIDIAN PHANTOM',
    displayName: '黑金暗影',
    fistColorHex: 0xff981a,
    fistCssHex: '#FFAA22',
    ultCodeName: 'SOLAR ECLIPSE FIST',
    ultCnName: '炽金裂穹爆拳',
    ultMoveName: '煌金陨星',
  },
};

const SPARK_ORANGE_GOLD = 0xff9e2a;
const SPARK_HOT_GOLD = 0xffb844;
const AIR_SHOCK_WHITE = 0xeef5ff;

/** 爆拳必杀释放前预兆持续时长 (s) 与取消/接力冷却 */
const ULT_TELEGRAPH_DURATION = 0.40;
const ULT_TELEGRAPH_BREAK_RETRY_CD = 0.85;
const ULT_TELEGRAPH_RELAY_CD = 0.60;

/** 残影防糊脸最小间距 (m) 与最小触发间隔 (s) */
const AFTERIMAGE_MIN_SPACING = 1.45;
const AFTERIMAGE_MIN_INTERVAL = 0.055;

interface UltTelegraphAudioExt {
  playUltReadyChime?: () => void;
  startUltTelegraphCharge?: (unitId: MechaId, durationSec?: number) => void;
  stopUltTelegraphCharge?: (unitId?: MechaId) => void;
}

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
  swingSfxPlayed: boolean;
  threatId: number;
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
  readonly slowMoScale?: number;
  readonly slowMoDurationSec?: number;
  readonly suppressShake?: boolean;
}

type DamageOutcome = 'DEAD' | 'EVADED' | 'PARRIED' | 'CORE_SHATTER' | 'ARMOR_BREAK' | 'GUARDED' | 'HIT';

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
  private ultCasterId: MechaId | null = null;
  private ultMoveName: string | null = null;
  private ultVacuumTriggered = false;
  private hitstopTimer = 0;
  private slowMoTimer = 0;
  private slowMoScale = 1.0;
  private koSlowMoElapsed = 0;
  private koExplosionStage = 0;
  private koWinnerSettled = false;
  private koWinnerId: MechaId | null = null;
  private koLoserId: MechaId | null = null;
  private readonly phase2SteamTimers: Record<MechaId, number> = {
    valkyrie: 0.65,
    ronin: 0.75,
  };

  // 自动开战 / 自动续播倒计时
  private autoStartCountdown: number | null = MATCH_CONFIG.autoStartIdleTimeout;
  private autoRematchCountdown: number | null = null;

  // 楼顶停机坪运行态（开放无柱无水晶）
  private overdriveActive = false;
  private overdriveIntensity = 0;
  private currentArenaRadius = HELIPAD_RADIUS;
  private timeSinceLastValidHit = 0;
  private nextThreatId = 1;
  private lastAttacker: MechaId | null = null;
  private currentBgmStage: BgmStage = 'normal';
  private wallBurnSparkTimer = 0;
  // The physics callback discards the attack metadata before either rig draws its reaction.
  private parryContact: {
    defender: MechaId;
    guardHand: 'leftHand';
    incomingHand: 'leftHand' | 'rightHand' | null;
    emitted: boolean;
    releaseElapsed: number;
  } | null = null;
  private simStepParity = 0;

  // 功夫高潮节拍冷却（控制双拳角力 ~2 次/局 & 凌空下砸切镜节奏）
  private fistClashCooldown = 11.0;
  private fistClashCount = 0;
  private overheadCamCooldown = 6.0;

  // 实体与功夫扩展态
  private p1!: MechaRuntime;
  private p2!: MechaRuntime;
  private readonly kungFu: Record<MechaId, KungFuExt> = {
    valkyrie: this.createInitialKungFuExt(),
    ronin: this.createInitialKungFuExt(),
  };
  private pillars: [PillarRuntimeState, PillarRuntimeState] = this.createDissolvedPillars();
  private nodeState: NodeRuntimeState = this.createDisabledNodeState();
  private readonly emptyProjectiles: readonly ProjectileRuntime[] = [];

  // 横幅与结算
  private bannerIdSeq = 1;
  private activeBanner: BannerEvent | null = null;
  private matchResult: MatchResult | null = null;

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

  constructor(art: IArtContext, directorCam: DirectorCamera) {
    this.art = art;
    this.directorCam = directorCam;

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

  public startDuel(): void {
    this.art.audio.unlock();
    this.art.audio.playSfx('ui_click', 0.8);
    this.beginNewMatch();
  }

  public restartDuel(): void {
    this.art.audio.unlock();
    this.art.audio.playSfx('ui_click', 0.8);
    this.beginNewMatch();
  }

  public togglePause(): void {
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
    this.art.audio.unlock();
    this.playbackSpeed = speed;
    this.art.audio.playSfx('ui_click', 0.55);
  }

  public setQuality(quality: QualityLevel): void {
    this.art.audio.unlock();
    this.art.pipeline.setQuality(quality);
    this.art.audio.playSfx('ui_click', 0.55);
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
      swingSfxPlayed: false,
      threatId: 0,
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

  private getAudioExt(): UltTelegraphAudioExt {
    return this.art.audio as unknown as UltTelegraphAudioExt;
  }

  private snapshotRenderPrevPose(m: MechaRuntime): void {
    const kf = this.kungFu[m.id];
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
    const kf = this.kungFu[m.id];
    if (this.matchClock - kf.lastAfterimageTime < AFTERIMAGE_MIN_INTERVAL) return false;
    if (dist2D(m.x, m.z, kf.lastAfterimageX, kf.lastAfterimageZ) < AFTERIMAGE_MIN_SPACING) {
      return false;
    }
    kf.lastAfterimageX = m.x;
    kf.lastAfterimageZ = m.z;
    kf.lastAfterimageTime = this.matchClock;
    this.tmpPosA.set(m.x, m.y, m.z);
    this.art.vfx.spawnAfterimage(m.id, this.tmpPosA, m.yaw, colorHex, true);
    return true;
  }

  /** 安全取消 0.40s 爆拳预兆（保留 100% 爆拳能量、清理右拳电弧与蓄气音、按需挂重试/接力冷却） */
  private cancelUltTelegraph(m: MechaRuntime, retryCooldownSec = 0): void {
    const kf = this.kungFu[m.id];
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
      this.art.vfx.clearChargeEffect(m.id);
      this.getAudioExt().stopUltTelegraphCharge?.(m.id);
      if (retryCooldownSec > 0) {
        m.ultAntiSyncLockTimer = Math.max(m.ultAntiSyncLockTimer, retryCooldownSec);
      }
    }
  }

  /** 爆拳能量刚满 100% 时仅播放 1 次极轻就绪提示音 (0.12s / -14dB) */
  private checkUltReadyChime(m: MechaRuntime): void {
    const kf = this.kungFu[m.id];
    if (m.ult >= COMBAT_RULES_CONFIG.ultimate.max) {
      if (!kf.ultReadySoundPlayed) {
        kf.ultReadySoundPlayed = true;
        this.getAudioExt().playUltReadyChime?.();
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

  private createMechaRuntime(id: MechaId): MechaRuntime {
    const cfg = MECHA_CONFIGS[id];
    const aiCfg = AI_CONFIG.personalities[id];
    const spawnSign = Math.sign(ARENA_CONFIG.spawnPositions[id].x) || (id === 'valkyrie' ? -1 : 1);
    const jitter = () => 1 + (this.rng() * 2 - 1) * AI_CONFIG.personalityJitterRange;

    const facingX = -spawnSign;
    const facingZ = 0;

    return {
      id,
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

      hp: cfg.maxHp,
      hpDelayedRatio: 1,
      shield: cfg.maxShield,
      boost: COMBAT_RULES_CONFIG.boost.max,
      ult: 0,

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
    this.art.vfx.clearSlashTrail('valkyrie');
    this.art.vfx.clearSlashTrail('ronin');
    this.art.vfx.clearChargeEffect('valkyrie');
    this.art.vfx.clearChargeEffect('ronin');
    this.getAudioExt().stopUltTelegraphCharge?.();
  }

  private setupShowcaseTitleState(): void {
    this.clearActiveVisuals();
    this.art.reset();
    this.directorCam.reset();
    this.currentSeed = ((Date.now() ^ Math.floor(Math.random() * 0x7fffffff)) >>> 0) || 1;
    this.rng = createMulberry32(this.currentSeed);
    this.p1 = this.createMechaRuntime('valkyrie');
    this.p2 = this.createMechaRuntime('ronin');
    this.kungFu.valkyrie = this.createInitialKungFuExt();
    this.kungFu.ronin = this.createInitialKungFuExt();
    this.snapshotBothRenderPrevPoses();
    this.pillars = this.createDissolvedPillars();
    this.nodeState = this.createDisabledNodeState();
    this.phase = 'title';
    this.matchClock = 0;
    this.overdriveActive = false;
    this.overdriveIntensity = 0;
    this.ultDimIntensity = 0;
    this.isUltCinematicCharge = false;
    this.ultCasterId = null;
    this.ultMoveName = null;
    this.ultVacuumTriggered = false;
    this.art.pipeline.setUltDim?.(0);
    this.currentArenaRadius = HELIPAD_RADIUS;
    this.activeBanner = null;
    this.matchResult = null;
    this.autoStartCountdown = MATCH_CONFIG.autoStartIdleTimeout;
    this.autoRematchCountdown = null;
  }

  private beginNewMatch(): void {
    this.clearActiveVisuals();
    this.art.reset();
    this.directorCam.reset();

    this.matchNumber += 1;
    this.currentSeed =
      ((Date.now() + this.matchNumber * 2654435761) ^
        Math.floor(Math.random() * 0xffffffff)) >>>
      0 || 1337;
    this.rng = createMulberry32(this.currentSeed);

    this.p1 = this.createMechaRuntime('valkyrie');
    this.p2 = this.createMechaRuntime('ronin');
    this.kungFu.valkyrie = this.createInitialKungFuExt();
    this.kungFu.ronin = this.createInitialKungFuExt();
    this.kungFu.valkyrie.spinKickCd = 2.0 + this.rng() * 1.4;
    this.kungFu.ronin.spinKickCd = 2.2 + this.rng() * 1.4;
    this.kungFu.valkyrie.aerialSlamCd = 6.0 + this.rng() * 2.5;
    this.kungFu.ronin.aerialSlamCd = 7.5 + this.rng() * 2.5;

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
    this.simAccumulator = 0;
    this.matchClock = 0;
    this.introElapsed = 0;
    this.introLanded = false;
    this.ultFreezeTimer = 0;
    this.ultDimIntensity = 0;
    this.isUltCinematicCharge = false;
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
    this.koWinnerId = null;
    this.koLoserId = null;
    this.phase2SteamTimers.valkyrie = 0.65;
    this.phase2SteamTimers.ronin = 0.75;
    this.autoStartCountdown = null;
    this.autoRematchCountdown = null;

    this.overdriveActive = false;
    this.overdriveIntensity = 0;
    this.currentArenaRadius = HELIPAD_RADIUS;
    this.timeSinceLastValidHit = 0;
    this.nextThreatId = 1;
    this.lastAttacker = null;
    this.activeBanner = null;
    this.matchResult = null;
    this.currentBgmStage = 'normal';
    this.wallBurnSparkTimer = 0;
    this.simStepParity = 0;

    this.fistClashCooldown = 14.0 + this.rng() * 5.0;
    this.fistClashCount = 0;
    this.overheadCamCooldown = 7.0;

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
      if (this.autoStartCountdown !== null) {
        this.autoStartCountdown = Math.max(0, this.autoStartCountdown - unscaledDt);
        if (this.autoStartCountdown <= 0) {
          this.beginNewMatch();
        }
      }
    }

    if (this.phase === 'result') {
      if (this.autoRematchCountdown !== null) {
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

    const p1Kf = this.kungFu[this.p1.id];
    const p2Kf = this.kungFu[this.p2.id];
    const p1UltTele =
      p1Kf.subAction === 'ULT_TELEGRAPH'
        ? Math.min(1, Math.max(0, p1Kf.ultTelegraphElapsed / ULT_TELEGRAPH_DURATION))
        : 0;
    const p2UltTele =
      p2Kf.subAction === 'ULT_TELEGRAPH'
        ? Math.min(1, Math.max(0, p2Kf.ultTelegraphElapsed / ULT_TELEGRAPH_DURATION))
        : 0;
    const ultTelegraph = Math.max(p1UltTele, p2UltTele);
    const ultTelegraphUnit =
      ultTelegraph > 0 ? (p1UltTele >= p2UltTele ? this.p1.id : this.p2.id) : null;

    this.directorCam.update(
      {
        phase: this.phase,
        introProgress: Math.min(1, this.introElapsed / MATCH_CONFIG.dropInDuration),
        p1: p1State,
        p2: p2State,
        arenaRadius: this.currentArenaRadius,
        winnerId: this.matchResult?.winner ?? this.koWinnerId,
        lastAttacker: this.lastAttacker,
        playbackSpeed: this.isPaused ? 0 : this.playbackSpeed,
        ultTelegraph,
        ultTelegraphUnit,
      },
      unscaledDt,
    );

    const impactReq = this.directorCam.consumeImpactFrame();
    if (impactReq) {
      this.art.pipeline.triggerImpactFrame?.(impactReq.style, impactReq.durationSec);
    }

    // 1. 驱动双机骨骼、拳锋能量发光与离地腾空高度
    this.art.rigs.valkyrie.updatePose(p1State, scaledDt, this.isPaused ? 0 : unscaledDt);
    this.art.rigs.ronin.updatePose(p2State, scaledDt, this.isPaused ? 0 : unscaledDt);
    this.updateParryContact(scaledDt > 0 ? unscaledDt * this.playbackSpeed : 0);

    // 2. 更新拳风轨迹与单拳蓄能电弧 VFX
    if (!this.isPaused) {
      this.syncFistAndChargeVfx(this.p1, p1State, this.p2);
      this.syncFistAndChargeVfx(this.p2, p2State, this.p1);
      this.art.vfx.update(scaledDt);
    }

    // 3. 更新停机坪舞台与电影背光
    const envDt = this.isPaused ? 0 : scaledDt;
    this.art.arena.update(arenaState, envDt, this.directorCam.camera);
    this.art.updateEnvironment(this.directorCam.camera, arenaState, envDt);

    // 4. HDR 后处理渲染
    this.art.pipeline.render(this.isPaused ? 0 : unscaledDt);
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
          this.art.arena.triggerFloorImpact(m.x, m.z, V4_MECHA_META[m.id].fistColorHex, 1.0);
        }
      }
    }

    if (this.introElapsed >= MATCH_CONFIG.dropInDuration) {
      this.phase = 'fighting';
      this.snapshotBothRenderPrevPoses();
    }
  }

  private updateKoSlowMo(unscaledDt: number, inHitstop: boolean): void {
    this.koSlowMoElapsed += unscaledDt;
    const loser = this.koLoserId === 'valkyrie' ? this.p1 : this.p2;
    const winner = this.koWinnerId === 'valkyrie' ? this.p1 : this.p2;
    const loserKf = this.kungFu[loser.id];

    if (!inHitstop) {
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

    if (!this.koWinnerSettled && this.koSlowMoElapsed >= 1.55) {
      this.koWinnerSettled = true;
      const winKf = this.kungFu[winner.id];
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
      if (this.koWinnerId) {
        this.finalizeMatch(this.koWinnerId, 'ko');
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
        const kf = this.kungFu[m.id];
        m.actionTimer -= dt;
        const progress =
          1 - Math.max(0, m.actionTimer) / Math.max(0.01, m.actionDuration);
        kf.fistChargeGlow = Math.min(1, progress * 1.15);

        // 单拳蓄力爆发紫电/炽金电弧火星（紧锁 rightHand 拳套）
        kf.ultChargeSparkTimer -= dt;
        if (kf.ultChargeSparkTimer <= 0) {
          kf.ultChargeSparkTimer = 0.08;
          const hand = this.art.rigs[m.id].getSocketWorldPos('rightHand', this.tmpRightHand);
          this.tmpDir.set((this.rng() - 0.5) * 1.4, 0.5, (this.rng() - 0.5) * 1.4).normalize();
          this.art.vfx.spawnHitSparks(
            hand,
            this.tmpDir,
            V4_MECHA_META[m.id].fistColorHex,
            3,
            0.55,
          );
        }

        if (m.actionTimer <= 0) {
          m.action = 'ULTIMATE_ACTIVE';
          m.actionTimer = 1.45;
          m.actionDuration = 1.45;
          kf.fistChargeGlow = 1.0;
          kf.ultHitLanded = false;
          kf.ultSonicCount = 0;
          this.art.audio.playSfx('dash_boost', 1.0);
        }
      }
    }
  }

  private updateVisualSmoothers(unscaledDt: number): void {
    const targetOd = this.overdriveActive ? 1 : 0;
    this.overdriveIntensity +=
      (targetOd - this.overdriveIntensity) * (1 - Math.exp(-3.2 * unscaledDt));

    const targetUltDim = this.isUltCinematicCharge ? 0.85 : 0;
    const dimLambda = targetUltDim > this.ultDimIntensity ? 10.0 : 5.5;
    this.ultDimIntensity +=
      (targetUltDim - this.ultDimIntensity) * (1 - Math.exp(-dimLambda * unscaledDt));
    if (this.ultDimIntensity < 0.002 && targetUltDim === 0) {
      this.ultDimIntensity = 0;
    }
    const dimAccent = this.ultCasterId ? V4_MECHA_META[this.ultCasterId].fistColorHex : undefined;
    this.art.pipeline.setUltDim?.(this.ultDimIntensity, dimAccent);

    if (this.phase === 'fighting' || this.phase === 'overdrive') {
      for (const m of [this.p1, this.p2]) {
        if (!m.phase2 || m.hp <= 0) continue;
        this.phase2SteamTimers[m.id] -= unscaledDt;
        if (this.phase2SteamTimers[m.id] <= 0) {
          this.phase2SteamTimers[m.id] = 0.52 + this.rng() * 0.35;
          const chest = this.art.rigs[m.id].getSocketWorldPos('chest', this.tmpChest);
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
      const kf = this.kungFu[m.id];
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
    const rig = this.art.rigs[m.id];
    const meta = V4_MECHA_META[m.id];
    const kf = this.kungFu[m.id];

    // 仅重拳/旋风踢/弹反/爆拳大招开启短促凌厉拳风轨迹，常规刺拳零杂乱丝带
    rig.getSocketWorldPos('bladeBase', this.tmpBladeBase);
    rig.getSocketWorldPos('bladeTip', this.tmpBladeTip);
    this.art.vfx.updateSlashTrail(
      m.id,
      this.tmpBladeBase,
      this.tmpBladeTip,
      state.isSlashActive,
      meta.fistColorHex,
    );

    // 阶段 3：0.40s 爆拳预兆期在右拳亮起紧致电弧 (半径 <= 0.45m 不糊机身，1号机 #b44cff / 2号机 #ff981a)
    // 以及 0.72s 必杀特写与超音速突进段的单拳蓄能电弧（严禁画红狙击线 showWarningLine = false！）
    const isTelegraphing = kf.subAction === 'ULT_TELEGRAPH';
    const showUltCharge =
      (m.action === 'ULTIMATE_FREEZE' ||
        (m.action === 'ULTIMATE_ACTIVE' && !kf.ultHitLanded)) &&
      kf.fistChargeGlow > 0.08;

    if (isTelegraphing) {
      const tele = Math.min(1, Math.max(0, kf.ultTelegraphElapsed / ULT_TELEGRAPH_DURATION));
      // 将 chargeRatio 收敛在 [0.14, 0.52]，保证右拳电弧簇紧贴拳套 (半径 <= 0.45m) 且不触发泛白动态光
      const compactRatio = 0.14 + tele * 0.38;
      rig.getSocketWorldPos('rightHand', this.tmpRightHand);
      this.tmpTargetPos.set(opp.x, 2.0, opp.z);
      this.art.vfx.updateChargeEffect(
        m.id,
        this.tmpRightHand,
        this.tmpTargetPos,
        compactRatio,
        meta.fistColorHex,
        false,
      );
    } else if (showUltCharge) {
      rig.getSocketWorldPos('rightHand', this.tmpRightHand);
      this.tmpTargetPos.set(opp.x, 2.0, opp.z);
      this.art.vfx.updateChargeEffect(
        m.id,
        this.tmpRightHand,
        this.tmpTargetPos,
        Math.min(1, kf.fistChargeGlow),
        meta.fistColorHex,
        false,
      );
    } else {
      this.art.vfx.clearChargeEffect(m.id);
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
      this.overheadCamCooldown = Math.max(0, this.overheadCamCooldown - simDt);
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

    // KO 与 90s 超时判定
    if (this.p1.hp <= 0 || this.p2.hp <= 0) {
      const winner: MechaId =
        this.p1.hp > this.p2.hp
          ? 'valkyrie'
          : this.p2.hp > this.p1.hp
          ? 'ronin'
          : this.p1.stats.damageDealt >= this.p2.stats.damageDealt
          ? 'valkyrie'
          : 'ronin';
      this.triggerKnockout(winner);
      return;
    }

    if (this.matchClock >= MATCH_CONFIG.maxDuration) {
      this.matchClock = MATCH_CONFIG.maxDuration;
      this.resolveTimeoutWinner();
    }
  }

  private checkSimultaneousFistClash(): void {
    if (this.fistClashCooldown > 0 || this.fistClashCount >= 3) return;
    const kf1 = this.kungFu.valkyrie;
    const kf2 = this.kungFu.ronin;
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
      getUnitKungFu: (id: MechaId): KungFuUnitSnapshot => {
        const kf = this.kungFu[id];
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
    this.art.rigs.valkyrie.setOverdrive(true);
    this.art.rigs.ronin.setOverdrive(true);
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

  private pushBanner(
    type: BannerType,
    title: string,
    subtitle: string | undefined,
    accentColor: string,
    duration = 1.55,
    sourceId?: MechaId,
  ): void {
    this.activeBanner = {
      id: this.bannerIdSeq++,
      type,
      title,
      subtitle,
      accentColor,
      sourceId,
      duration,
      remaining: duration,
    };
  }

  private setAttackCadence(m: MechaRuntime, scale = 1.0): void {
    const opp = this.getOpponent(m);
    // 贴身快节奏功夫呼吸（0.44 ~ 0.76s），Overdrive 明显加速收尾确保 68~82s KO 决胜
    let dur = (0.44 + this.rng() * 0.32) * scale;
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
    const kf = this.kungFu[target.id];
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
  ): void {
    const kf = this.kungFu[target.id];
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
    kf.skidAutoDashAfter = autoDashBack;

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
      slowMoScale,
      slowMoDurationSec,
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

    // 2. 全局增伤倍率 (T=60s Overdrive ×1.35)
    let dmg = baseDamage;
    if (!isWallOrBurn && attacker && this.overdriveActive) {
      dmg *= MATCH_CONFIG.overdrive.damageMultiplier;
    }

    // 3. 硬派交叉格挡 / 爆拳大招霸体减伤
    const isGuardingFront = !isWallOrBurn && target.action === 'GUARD' && inFrontArc;
    const isSuperArmor =
      !isWallOrBurn &&
      (target.action === 'ULTIMATE_ACTIVE' || target.action === 'ULTIMATE_FREEZE');

    if (isGuardingFront) {
      const guardReduction = isUltimate
        ? KUNG_FU_DAMAGE_CONFIG.ultimateGuardDamageReduction
        : COMBAT_RULES_CONFIG.activeGuard.damageReduction;
      dmg *= 1 - guardReduction;
    } else if (isSuperArmor) {
      dmg *= 1 - COMBAT_RULES_CONFIG.ultimate.superArmorDamageReduction;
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
    const targetKf = this.kungFu[target.id];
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
        MATCH_CONFIG.coreShatter.invincibleDuration,
      );
      target.shield = Math.min(
        target.cfg.maxShield,
        target.shield + target.cfg.maxShield * MATCH_CONFIG.coreShatter.shieldRestoreRatio,
      );
      target.ult = Math.min(
        COMBAT_RULES_CONFIG.ultimate.max,
        target.ult + MATCH_CONFIG.coreShatter.ultimateGain,
      );
      // 碎核触发立即安全取消 0.40s 爆拳预兆（保留 100% 能量 + 0.85s AI 重试冷却）
      this.cancelUltTelegraph(target, ULT_TELEGRAPH_BREAK_RETRY_CD);
      const opp = this.getOpponent(target);
      const pushDir = normalize2D(opp.x - target.x, opp.z - target.z);
      if (isUltimate && attacker) {
        // v4.3 防吞：大招打过 50% 碎核线时仍让受击方吃满 13.5m 轰飞犁地，绝不打断/反推施法者！
        this.startSkidKnockback(
          target,
          -pushDir.x,
          -pushDir.z,
          Math.max(13.5, knockback),
          0.65,
          true,
          3.0,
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

      const burstColor = V4_MECHA_META[target.id].fistColorHex;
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
        this.applyHitFeedback(COMBAT_FEEL_CONFIG.ultimateImpact, this.tmpShakeDir, true);
      }
      this.directorCam.triggerEvent({
        type: 'core_shatter',
        priority: 2,
        focusUnit: target.id,
        otherUnit: opp.id,
        focusPos: { x: target.x, y: 2.1, z: target.z },
        duration: CAMERA_CONFIG.breakZoom.durationSec,
        shakeIntensity: 0,
      });
      this.pushBanner(
        'core_shatter',
        '二阶段觉醒',
        `${V4_MECHA_META[target.id].displayName} 突破极限`,
        V4_MECHA_META[target.id].fistCssHex,
        1.75,
        target.id,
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
          // P0 防吞演出：终极必杀打穿护盾时，仍必须完整执行 13.5m 轰飞犁地，不被原地破盾状态覆盖！
          this.startSkidKnockback(
            target,
            hitNormal.x,
            hitNormal.z,
            Math.max(13.5, knockback),
            skidDuration,
            true,
            skidPower,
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

      const shieldColor = V4_MECHA_META[target.id].fistColorHex;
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
      // P0 防吞演出：大招触发破盾时，必须按大招规格执行 0.16s 硬顿帧 + 0.25x/0.24s 微慢放！
      const breakFeel = isUltimate
        ? COMBAT_FEEL_CONFIG.ultimateImpact
        : COMBAT_FEEL_CONFIG.armorBreak;
      this.applyHitFeedback(breakFeel, this.tmpShakeDir, suppressShake || target.hp <= 0);
      if (!isSuperArmor) {
        this.directorCam.triggerEvent({
          type: 'armor_break',
          priority: 2,
          focusUnit: target.id,
          otherUnit: this.getOpponent(target).id,
          focusPos: { x: target.x, y: 2.05, z: target.z },
          duration: CAMERA_CONFIG.breakZoom.durationSec,
          shakeIntensity: 0,
        });
      }
      this.pushBanner(
        'armor_break',
        '破防！',
        `${V4_MECHA_META[target.id].displayName} 防御击碎`,
        '#E2E8F0',
        1.55,
        attacker?.id,
      );
    } else if (
      (!isGuardingFront || isUltimate) &&
      !isSuperArmor &&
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
      if (isGuardingFront && !isUltimate) {
        target.shieldHitFlash = 0.9;
        this.art.rigs[target.id].triggerShieldHit(this.tmpDir, false);
        this.art.vfx.spawnHitSparks(this.tmpPosA, this.tmpDir, SPARK_HOT_GOLD, 18, 0.9);
        this.art.audio.playSfx('shield_block', isHeavy ? 1.0 : 0.78);
        this.hitstopTimer = Math.max(
          this.hitstopTimer,
          isHeavy ? 0.050 : COMBAT_FEEL_CONFIG.lightHit.hitstopSec,
        );
      } else {
        if (hitShield || isGuardingFront) {
          target.shieldHitFlash = 0.78;
          this.art.rigs[target.id].triggerShieldHit(this.tmpDir, false);
        }
        if (!hitShield || isUltimate) {
          target.hitFlash = isUltimate ? 0.82 : 0.55;
          this.art.rigs[target.id].triggerHitFlash(isUltimate ? 0.82 : 0.58);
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

        const stopSec =
          hitstopSec !== undefined
            ? hitstopSec
            : hitstopFrames !== undefined
            ? hitstopFrames / 60
            : isUltimate
            ? COMBAT_FEEL_CONFIG.ultimateImpact.hitstopSec
            : isHeavy
            ? COMBAT_FEEL_CONFIG.heavyHit.hitstopSec
            : COMBAT_FEEL_CONFIG.lightHit.hitstopSec;

        if (isUltimate) {
          this.tmpShakeDir.set(hitNormal.x, 0.15, hitNormal.z).normalize();
          this.applyHitFeedback(
            {
              hitstopSec: stopSec,
              hitstopFrames: Math.round(stopSec * 60),
              slowMoScale: slowMoScale ?? COMBAT_FEEL_CONFIG.ultimateImpact.slowMoScale,
              slowMoDurationSec:
                slowMoDurationSec ?? COMBAT_FEEL_CONFIG.ultimateImpact.slowMoDurationSec,
              shakeAmplitude: COMBAT_FEEL_CONFIG.ultimateImpact.shakeAmplitude,
              shakeDurationSec: COMBAT_FEEL_CONFIG.ultimateImpact.shakeDurationSec,
            },
            this.tmpShakeDir,
            suppressShake || target.hp <= 0,
          );
        } else if (isHeavy) {
          this.art.vfx.spawnMuzzleShockRing?.(this.tmpPosA, this.tmpDir, AIR_SHOCK_WHITE, 1.55);
          this.tmpPosB.set(target.x, 0.16, target.z);
          this.art.vfx.spawnSmokeBurst?.(this.tmpPosB, 5, 0.95);
          this.art.vfx.spawnShockwave(this.tmpPosA, AIR_SHOCK_WHITE, 5.8, 0.36);
          this.art.arena.triggerFloorImpact(target.x, target.z, SPARK_ORANGE_GOLD, 0.95);
          this.art.audio.playSfx('melee_hit', 1.0);
          this.tmpShakeDir.set(hitNormal.x, 0.1, hitNormal.z).normalize();
          this.applyHitFeedback(
            {
              hitstopSec: stopSec,
              hitstopFrames: Math.round(stopSec * 60),
              slowMoScale: slowMoScale ?? COMBAT_FEEL_CONFIG.heavyHit.slowMoScale,
              slowMoDurationSec: slowMoDurationSec ?? COMBAT_FEEL_CONFIG.heavyHit.slowMoDurationSec,
              shakeAmplitude: COMBAT_FEEL_CONFIG.heavyHit.shakeAmplitude,
              shakeDurationSec: COMBAT_FEEL_CONFIG.heavyHit.shakeDurationSec,
            },
            this.tmpShakeDir,
            suppressShake || target.hp <= 0,
          );
        } else {
          if (sourceType !== 'parryCounter') {
            this.art.vfx.spawnMuzzleShockRing?.(this.tmpPosA, this.tmpDir, AIR_SHOCK_WHITE, 0.95);
          }
          this.art.audio.playSfx('melee_hit', 0.78);
          this.applyHitFeedback({
            hitstopSec: stopSec,
            hitstopFrames: Math.round(stopSec * 60),
            slowMoScale: 1.0,
            slowMoDurationSec: 0,
            shakeAmplitude: COMBAT_FEEL_CONFIG.lightHit.shakeAmplitude,
            shakeDurationSec: COMBAT_FEEL_CONFIG.lightHit.shakeDurationSec,
          });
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
      attacker.ult = Math.min(
        COMBAT_RULES_CONFIG.ultimate.max,
        attacker.ult +
          (ultChargeBase / 100) * COMBAT_RULES_CONFIG.ultimate.gainPer100DamageDealt,
      );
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
      target.ult = Math.min(
        COMBAT_RULES_CONFIG.ultimate.max,
        target.ult +
          (ultChargeBase / 100) * COMBAT_RULES_CONFIG.ultimate.gainPer100DamageTaken,
      );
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

  /** 硬派闪身弹反反击拳（单局约 1.5~2.0 次，0.75s 主角锁镜 0.30x 慢放！） */
  private resolvePerfectParry(
    attacker: MechaRuntime,
    defender: MechaRuntime,
  ): DamageOutcome {
    // 8.2s 冷却确保弹反惊艳稀有（单局约 1.5~2.0 次，绝不刷屏）
    defender.parryInternalCd = 8.2;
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
      defender: defender.id,
      guardHand: 'leftHand',
      incomingHand: attack?.kind === 'MELEE'
        ? (attack.step.stepIndex === 1 ? 'leftHand' : 'rightHand')
        : (attack?.kind === 'DASH_ATTACK' ? 'rightHand' : null),
      emitted: false,
      releaseElapsed: 0,
    };
    this.art.rigs[defender.id].triggerShieldHit(this.tmpDir, true);
    this.art.pipeline.triggerChromaticPulse(0.40);
    this.art.audio.playSfx('perfect_parry', 1.0);

    // 锁死反击主角特写慢放 (0.120s 硬顿帧 + 0.25x / 0.35s 慢放 + 0.12/0.11 单向顿震)
    const parryDir = normalize2D(attacker.x - defender.x, attacker.z - defender.z);
    this.tmpShakeDir.set(parryDir.x, 0.15, parryDir.z).normalize();
    this.applyHitFeedback(COMBAT_FEEL_CONFIG.perfectParry, this.tmpShakeDir);
    this.directorCam.triggerEvent({
      type: 'perfect_parry',
      priority: 1,
      focusUnit: defender.id,
      otherUnit: attacker.id,
      focusPos: { x: defender.x, y: 2.1, z: defender.z },
      duration: 0.75,
      shakeIntensity: 0,
    });
    this.pushBanner(
      'perfect_parry',
      '闪身反击！',
      `${V4_MECHA_META[defender.id].displayName} 完美弹反`,
      '#FFD24C',
      1.4,
      defender.id,
    );

    defender.boost = Math.min(COMBAT_RULES_CONFIG.boost.max, defender.boost + 35);
    defender.ult = Math.min(COMBAT_RULES_CONFIG.ultimate.max, defender.ult + 12);

    const defKf = this.kungFu[defender.id];
    defKf.subAction = 'NONE';
    defKf.airHeight = 0;
    defKf.fistChargeGlow = 0.65;
    defender.action = 'PARRY_COUNTER';
    defender.actionTimer = 0.28;
    defender.actionDuration = 0.28;
    defender.actionMeta = null;
    defender.invincibleTimer = Math.max(defender.invincibleTimer, 0.32);

    const attKf = this.kungFu[attacker.id];
    attKf.subAction = 'NONE';
    attKf.airHeight = 0;
    attacker.action = 'PARRY_STAGGER';
    attacker.actionTimer = 0.68;
    attacker.actionDuration = 0.68;
    attacker.actionMeta = null;

    this.applyKnockback(attacker, dir.x, dir.z, 3.6);

    // 贴身致命反击直拳伤害（读取 KUNG_FU_DAMAGE_CONFIG 30/32，沿用弹反单次顿震防叠加）
    if (dist <= 5.4) {
      const counterDmg = KUNG_FU_DAMAGE_CONFIG[defender.id].parryCounter;
      this.applyDamage(defender, attacker, {
        baseDamage: counterDmg,
        shieldMultiplier: 1.15,
        knockback: 0,
        hitstun: 0,
        sourceType: 'parryCounter',
        attackOriginX: defender.x,
        attackOriginZ: defender.z,
        hitstopSec: COMBAT_FEEL_CONFIG.heavyHit.hitstopSec,
        suppressShake: true,
      });
    }

    this.timeSinceLastValidHit = 0;
    return 'PARRIED';
  }

  private updateParryContact(releaseDt: number): void {
    const state = this.parryContact;
    if (!state) return;
    const defender = state.defender === 'valkyrie' ? this.p1 : this.p2;
    const attacker = this.getOpponent(defender);
    const guardRig = this.art.rigs[defender.id];
    const attackRig = this.art.rigs[attacker.id];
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
    this.art.arena.triggerFloorImpact(contact.x, contact.z, SPARK_HOT_GOLD, 0.20);
  }

  // ============================================================================
  // 功夫招式起手：冲刺 · 三连拳 · 旋风飞踢 · 凌空下砸 · 双拳角力 · 终极蓄力爆拳
  // ============================================================================

  private startDash(m: MechaRuntime, dirX: number, dirZ: number, followUpAttack = false): boolean {
    const dc = m.cfg.dash;
    if (m.dashCd > 0 || m.overheatTimer > 0 || m.boost < dc.boostCost) return false;
    m.boost -= dc.boostCost;
    m.boostRegenDelayTimer = COMBAT_RULES_CONFIG.boost.regenDelay;
    if (m.boost <= 0.01) {
      m.boost = 0;
      m.overheatTimer = COMBAT_RULES_CONFIG.boost.overheatLockDuration;
    }
    m.dashCd = 0.44;
    m.invincibleTimer = Math.max(m.invincibleTimer, dc.invincibleDuration);
    const dir = normalize2D(dirX, dirZ);
    m.facingX = dir.x;
    m.facingZ = dir.z;
    m.yaw = Math.atan2(dir.x, dir.z);
    m.action = 'DASH';
    m.actionTimer = 0.24;
    m.actionDuration = 0.24;
    const dashDist = 6.4;
    m.actionMeta = {
      kind: 'DASH',
      vx: (dir.x * dashDist) / 0.24,
      vz: (dir.z * dashDist) / 0.24,
      followUpAttack,
      afterimageCountEmitted: 0,
    };

    // 记录起跑坐标，等高速冲出 >= 1.45m 后再于身后生成残影，绝不在原地叠影糊脸
    const kf = this.kungFu[m.id];
    kf.lastAfterimageX = m.x;
    kf.lastAfterimageZ = m.z;
    kf.lastAfterimageTime = this.matchClock;

    this.art.audio.playSfx('dash_boost', 0.85);
    this.tmpPosA.set(m.x, 0.14, m.z);
    this.art.vfx.spawnSmokeBurst?.(this.tmpPosA, 4, 0.72);
    return true;
  }

  private startMeleeStep(m: MechaRuntime, opp: MechaRuntime, stepIdx: 1 | 2 | 3): boolean {
    const baseStep = m.cfg.meleeCombo[stepIdx - 1];
    // 均衡双方功夫连拳节奏与 1:1 伤害守恒（读取 balance.ts KUNG_FU_DAMAGE_CONFIG）
    const dmgProfile = KUNG_FU_DAMAGE_CONFIG[m.id];
    const dmg =
      stepIdx === 1
        ? dmgProfile.melee1
        : stepIdx === 2
        ? dmgProfile.melee2
        : dmgProfile.melee3;
    const startup = stepIdx === 1 ? 0.13 : stepIdx === 2 ? 0.14 : 0.20;
    const active = stepIdx === 1 ? 0.08 : stepIdx === 2 ? 0.09 : 0.10;
    const recovery = stepIdx === 1 ? 0.20 : stepIdx === 2 ? 0.22 : 0.34;
    const step = {
      ...baseStep,
      stepIndex: stepIdx,
      hitCount: 1,
      damagePerHit: dmg,
      totalDamage: dmg,
      shieldMultiplier: stepIdx === 3 ? 1.12 : stepIdx === 2 ? 1.0 : 0.94,
      startup,
      active,
      recovery,
      range: stepIdx === 1 ? 4.0 : stepIdx === 2 ? 4.2 : 4.6,
      lungeMaxRange: 5.8,
      lungeDistance: stepIdx === 1 ? 2.2 : stepIdx === 2 ? 1.7 : 2.0,
      knockback: stepIdx === 1 ? 0.9 : stepIdx === 2 ? 1.4 : 8.8,
      hitstun: stepIdx === 1 ? 0.22 : stepIdx === 2 ? 0.26 : 0.42,
      isHeavyHit: stepIdx === 3,
    };

    const dir = normalize2D(opp.x - m.x, opp.z - m.z);
    m.facingX = dir.x;
    m.facingZ = dir.z;
    m.action = 'MELEE';
    const totalDur = startup + active + recovery;
    m.actionTimer = totalDur;
    m.actionDuration = totalDur;
    m.actionMeta = {
      kind: 'MELEE',
      step,
      threatId: this.nextThreatId++,
      elapsed: 0,
      hitResolved: false,
      chainTriggered: false,
      swingSfxPlayed: false,
    };
    return true;
  }

  private startDashAttack(m: MechaRuntime, opp: MechaRuntime): boolean {
    const da = {
      ...m.cfg.dashAttack,
      damage: KUNG_FU_DAMAGE_CONFIG[m.id].dashAttack,
      shieldMultiplier: 0.98,
      startup: 0.12,
      active: 0.09,
      recovery: 0.22,
      lungeDistance: 3.4,
      range: 4.3,
      projectileSpeed: 0, // 纯近身超人飞冲直拳，绝不射激光！
      knockback: 1.8,
      hitstun: 0.26,
      chainsIntoMeleeStep2: true,
    };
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

  /** 旋风回旋飞踢 (spin_kick)：凌空跃起 airHeight=1.8m 旋转鞭腿横扫 + 白色音爆气浪 + 犁地轰飞 */
  private startSpinKick(m: MechaRuntime, opp: MechaRuntime): boolean {
    const kf = this.kungFu[m.id];
    if (kf.subAction !== 'NONE' || kf.spinKickCd > 0) return false;
    const dir = normalize2D(opp.x - m.x, opp.z - m.z);
    m.facingX = dir.x;
    m.facingZ = dir.z;
    m.action = 'IDLE';
    m.actionTimer = 0;
    m.actionDuration = 0;
    m.actionMeta = null;

    kf.subAction = 'SPIN_KICK';
    kf.subDuration = 0.68;
    kf.subTimer = 0.68;
    kf.subElapsed = 0;
    kf.airHeight = 0;
    kf.fistChargeGlow = 0.3;
    kf.spinKickCd = 5.4 + this.rng() * 1.4;
    kf.hitResolved = false;
    kf.swingSfxPlayed = false;
    kf.threatId = this.nextThreatId++;
    this.art.audio.playSfx('dash_boost', 0.78);
    return true;
  }

  /** 凌空高跃下砸重拳 (aerial_slam)：高跃 airHeight=4.2m 暴扣砸地 + 巨型白色冲击波与湿雾尘埃 */
  private startAerialSlam(m: MechaRuntime, opp: MechaRuntime): boolean {
    const kf = this.kungFu[m.id];
    if (kf.subAction !== 'NONE' || kf.aerialSlamCd > 0) return false;
    const dir = normalize2D(opp.x - m.x, opp.z - m.z);
    m.facingX = dir.x;
    m.facingZ = dir.z;
    m.action = 'IDLE';
    m.actionTimer = 0;
    m.actionDuration = 0;
    m.actionMeta = null;

    kf.subAction = 'AERIAL_SLAM';
    kf.subDuration = 1.05;
    kf.subTimer = 1.05;
    kf.subElapsed = 0;
    kf.airHeight = 0;
    kf.fistChargeGlow = 0.4;
    kf.aerialSlamCd = 11.5 + this.rng() * 2.5;
    kf.hitResolved = false;
    kf.swingSfxPlayed = false;
    kf.threatId = this.nextThreatId++;
    kf.startX = m.x;
    kf.startZ = m.z;
    // 预瞄落点（保留适度偏移防 100% 必中，并按停机坪有效半径夹紧防出界）
    const dist = dist2D(m.x, m.z, opp.x, opp.z);
    const travel = Math.min(dist - 1.1, 7.2);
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
    const kfA = this.kungFu[a.id];
    const kfB = this.kungFu[b.id];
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
    this.overheadCamCooldown = 14.0;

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
      const kf = this.kungFu[u.id];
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
    this.art.vfx.spawnHitSparks(this.tmpPosA, this.tmpDir, SPARK_ORANGE_GOLD, 10, 0.7);
    this.art.vfx.spawnShockwave(this.tmpPosA, AIR_SHOCK_WHITE, 2.1, 0.42);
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
    const ag = COMBAT_RULES_CONFIG.activeGuard;
    const pp = COMBAT_RULES_CONFIG.perfectParry;
    if (m.boost < (attemptParry ? pp.minBoostToAttempt : ag.minBoostToActivate)) return false;

    const holdDur = 0.24 + this.rng() * 0.20;
    const toOpp = normalize2D(opp.x - m.x, opp.z - m.z);
    m.facingX = toOpp.x;
    m.facingZ = toOpp.z;

    m.action = 'GUARD';
    m.actionTimer = holdDur;
    m.actionDuration = holdDur;
    m.actionMeta = null;

    if (attemptParry && m.parryInternalCd <= 0) {
      const accuracy = Math.min(0.54, (m.phase2 ? 0.40 : 0.30) * m.seedDefense);
      if (this.rng() < accuracy) {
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

  /**
   * 爆拳三段式起手：AI 决策释放后先进入 0.40s 预兆蓄势期（不暂停时钟、不黑屏、不切镜头、不扣能量），
   * 推进至 ultTelegraph = 1.0 当帧无缝切入 0.72s 必杀蓄力特写与超音速爆裂直拳！
   */
  private startUltimate(m: MechaRuntime, opp: MechaRuntime): boolean {
    const kf = this.kungFu[m.id];
    if (
      m.ult < COMBAT_RULES_CONFIG.ultimate.max ||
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
    kf.subDuration = ULT_TELEGRAPH_DURATION;
    kf.subTimer = ULT_TELEGRAPH_DURATION;
    kf.subElapsed = 0;
    kf.ultTelegraphElapsed = 0;
    kf.airHeight = 0;
    kf.fistChargeGlow = 0.16;

    const scaledDur = ULT_TELEGRAPH_DURATION / Math.max(0.25, this.playbackSpeed);
    this.getAudioExt().startUltTelegraphCharge?.(m.id, scaledDur);
    return true;
  }

  /** 0.40s 预兆抵达 1.0 当帧：清零 ultTelegraph 并无缝切入 0.72s 必杀蓄力特写与扣能定格 */
  private commitUltimateFreeze(m: MechaRuntime, opp: MechaRuntime): void {
    const kf = this.kungFu[m.id];
    const meta = V4_MECHA_META[m.id];

    // 若对手也正在 0.40s 预兆中，安全撤回对手预兆并挂 0.60s 错峰接力冷却（保留 100% 能量）
    if (this.kungFu[opp.id].subAction === 'ULT_TELEGRAPH') {
      this.cancelUltTelegraph(opp, ULT_TELEGRAPH_RELAY_CD);
    }

    const dir = normalize2D(opp.x - m.x, opp.z - m.z);
    m.facingX = dir.x;
    m.facingZ = dir.z;
    m.yaw = Math.atan2(dir.x, dir.z);
    m.ult = 0;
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
    kf.ultChargeSparkTimer = 0;
    kf.lastAfterimageX = m.x;
    kf.lastAfterimageZ = m.z;
    kf.lastAfterimageTime = this.matchClock;
    this.getAudioExt().stopUltTelegraphCharge?.(m.id);

    const freezeDur = COMBAT_RULES_CONFIG.ultimate.freezePauseDuration; // 1.15s = 0.95s 特写 + 0.20s 音画真空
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
    this.ultCasterId = m.id;
    this.ultMoveName = meta.ultMoveName;
    this.ultVacuumTriggered = false;
    opp.ultAntiSyncLockTimer = Math.max(
      opp.ultAntiSyncLockTimer,
      AI_CONFIG.ultimateAntiSyncWindowSec + 0.8,
    );
    this.setAttackCadence(m, 1.0);
    this.snapshotBothRenderPrevPoses();

    // 拳锋蓄能爆发视听 + 双人侧前方镜头覆盖蓄拳、接触和后退（Stage A 近景特写给克制点火微震，满额 0.16/0.14 留给 Stage C 命中爆裂）
    this.tmpPosA.set(m.x, 2.05, m.z);
    this.tmpDir.set(0, 1, 0);
    this.art.vfx.spawnUltBurst(m.id, this.tmpPosA, meta.fistColorHex);
    this.art.vfx.spawnMuzzleShockRing?.(this.tmpPosA, this.tmpDir, meta.fistColorHex, 1.85);
    this.art.arena.triggerFloorImpact(m.x, m.z, meta.fistColorHex, 1.25);
    this.art.audio.playSfx('ult_startup', 1.0);
    this.tmpShakeDir.set(dir.x, 0.15, dir.z).normalize();
    this.triggerCameraShake(0.06, 0.08, this.tmpShakeDir);
    this.directorCam.triggerEvent({
      type: 'ult_startup',
      priority: 3,
      focusUnit: m.id,
      otherUnit: opp.id,
      focusPos: { x: m.x, y: 2.0, z: m.z },
      duration: freezeDur + 1.45, // 1.15s + 1.45s
      shakeIntensity: 0,
    });
    this.pushBanner(
      'ult',
      meta.ultCnName,
      `${meta.displayName} 终极必杀`,
      meta.fistCssHex,
      2.0,
      m.id,
    );
  }

  // ============================================================================
  // 机甲每帧更新与武术动作状态机
  // ============================================================================

  private updateMecha(m: MechaRuntime, opp: MechaRuntime, simDt: number): void {
    const prevX = m.x;
    const prevZ = m.z;
    const kf = this.kungFu[m.id];

    m.invincibleTimer = Math.max(0, m.invincibleTimer - simDt);
    m.dashCd = Math.max(0, m.dashCd - simDt);
    m.meleeCd = Math.max(0, m.meleeCd - simDt);
    m.parryInternalCd = Math.max(0, m.parryInternalCd - simDt);
    m.ultAntiSyncLockTimer = Math.max(0, m.ultAntiSyncLockTimer - simDt);
    m.wallBounceCd = Math.max(0, m.wallBounceCd - simDt);
    m.attackCadenceTimer = Math.max(0, m.attackCadenceTimer - simDt);
    kf.spinKickCd = Math.max(0, kf.spinKickCd - simDt);
    kf.aerialSlamCd = Math.max(0, kf.aerialSlamCd - simDt);

    // 必杀被动充能（略压平充能斜率确保 70~80s 单局精准 ~2 次蓄力爆拳大招，每人 1 次压轴）
    const ultPassive =
      (this.overdriveActive
        ? COMBAT_RULES_CONFIG.ultimate.passiveRateOverdrive
        : COMBAT_RULES_CONFIG.ultimate.passiveRateNormal) * 0.84;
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
          this.art.vfx.spawnShockwave(this.tmpPosA, V4_MECHA_META[m.id].fistColorHex, 3.8, 0.32);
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

    // 0. 爆拳 0.40s 释放前预兆 (ULT_TELEGRAPH)：线性推进 ultTelegraph 0 -> 1，抵达 1.0 切入 0.72s 特写
    if (kf.subAction === 'ULT_TELEGRAPH') {
      if (this.ultFreezeTimer > 0) {
        // 对手抢先进入 0.72s 必杀特写定格：安全撤回并挂 0.60s 错峰接力冷却（保留 100% 能量）
        this.cancelUltTelegraph(m, ULT_TELEGRAPH_RELAY_CD);
        return;
      }
      const dir = normalize2D(opp.x - m.x, opp.z - m.z);
      m.facingX = dir.x;
      m.facingZ = dir.z;
      const dist = dist2D(m.x, m.z, opp.x, opp.z);
      if (dist > 2.4) {
        m.x += dir.x * m.cfg.moveSpeed * 0.22 * simDt;
        m.z += dir.z * m.cfg.moveSpeed * 0.22 * simDt;
      }
      kf.ultTelegraphElapsed = Math.min(ULT_TELEGRAPH_DURATION, kf.subElapsed);
      kf.fistChargeGlow = 0.16 + (kf.ultTelegraphElapsed / ULT_TELEGRAPH_DURATION) * 0.46;

      if (kf.subElapsed >= ULT_TELEGRAPH_DURATION) {
        this.commitUltimateFreeze(m, opp);
      }
      return;
    }

    // 1. 旋风回旋飞踢 (SPIN_KICK): 凌空 airHeight = 1.85m 旋转鞭腿横扫
    if (kf.subAction === 'SPIN_KICK') {
      kf.airHeight = Math.sin(p * Math.PI) * 1.85;
      if (!kf.swingSfxPlayed && kf.subElapsed >= 0.14) {
        kf.swingSfxPlayed = true;
        this.art.audio.playSfx('melee_swing', 0.95);
      }
      // 前摇腾空突进压迫
      if (kf.subElapsed <= 0.26) {
        const dist = dist2D(m.x, m.z, opp.x, opp.z);
        if (dist > 1.85) {
          const dir = normalize2D(opp.x - m.x, opp.z - m.z);
          m.facingX = dir.x;
          m.facingZ = dir.z;
          m.x += dir.x * 11.5 * simDt;
          m.z += dir.z * 11.5 * simDt;
        }
      }
      if (!kf.hitResolved && kf.subElapsed >= 0.25) {
        kf.hitResolved = true;
        // 白色空气音爆气浪
        this.tmpPosA.set(m.x + m.facingX * 1.1, 1.9 + kf.airHeight * 0.5, m.z + m.facingZ * 1.1);
        this.tmpDir.set(m.facingX, 0.08, m.facingZ).normalize();
        this.art.vfx.spawnMuzzleShockRing?.(this.tmpPosA, this.tmpDir, AIR_SHOCK_WHITE, 1.85);
        this.art.vfx.spawnShockwave(this.tmpPosA, AIR_SHOCK_WHITE, 5.2, 0.34);

        const dist = dist2D(m.x, m.z, opp.x, opp.z);
        if (dist <= 5.0 + COMBAT_RULES_CONFIG.mechaBodyCollisionRadius) {
          const dmg = KUNG_FU_DAMAGE_CONFIG[m.id].spinKick;
          this.applyDamage(m, opp, {
            baseDamage: dmg,
            shieldMultiplier: 1.1,
            knockback: 9.0,
            hitstun: 0.42,
            isHeavyKnockdown: true,
            triggerSkid: true,
            skidDuration: 0.62,
            skidPower: 2.8,
            sourceType: 'melee',
            attackOriginX: m.x,
            attackOriginZ: m.z,
            impactY: 2.15,
            hitstopSec: COMBAT_FEEL_CONFIG.heavyHit.hitstopSec,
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

    // 2. 凌空高跃下砸重拳 (AERIAL_SLAM): 高跃至 airHeight = 4.2m 暴扣砸地！
    if (kf.subAction === 'AERIAL_SLAM') {
      const impactFrac = 0.65; // t = 0.68s / 1.05s 砸地
      if (p < impactFrac) {
        const airP = p / impactFrac;
        // 抛物线高跃至 4.2m 顶峰后加速俯冲暴扣
        kf.airHeight = Math.sin(Math.pow(airP, 0.85) * Math.PI) * 4.2;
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
        // 停机坪巨型白色冲击波 + 湿雾尘埃 + 橘金火花！
        this.tmpPosA.set(m.x + m.facingX * 0.8, 0.18, m.z + m.facingZ * 0.8);
        this.tmpDir.set(0, 1, 0);
        this.art.vfx.spawnShockwave(this.tmpPosA, AIR_SHOCK_WHITE, 10.8, 0.54);
        this.art.vfx.spawnSmokeBurst?.(this.tmpPosA, 14, 1.65);
        this.art.vfx.spawnHitSparks(this.tmpPosA, this.tmpDir, SPARK_ORANGE_GOLD, 42, 1.45);
        this.art.vfx.spawnMetalDebris?.(this.tmpPosA, this.tmpDir, 12, 0x303744);
        this.art.vfx.spawnFloorScorch?.(
          this.tmpPosA,
          'crater',
          V4_MECHA_META[m.id].fistColorHex,
          3.6,
          m.yaw,
        );
        this.art.arena.triggerFloorImpact(
          this.tmpPosA.x,
          this.tmpPosA.z,
          V4_MECHA_META[m.id].fistColorHex,
          1.35,
        );
        this.art.audio.playSfx('wall_impact', 1.0);

        const dist = dist2D(m.x, m.z, opp.x, opp.z);
        if (dist <= 5.4 + COMBAT_RULES_CONFIG.mechaBodyCollisionRadius) {
          const dmg = KUNG_FU_DAMAGE_CONFIG[m.id].aerialSlam;
          this.applyDamage(m, opp, {
            baseDamage: dmg,
            shieldMultiplier: 1.18,
            shieldPierceRatio: 0.20,
            knockback: 10.2,
            hitstun: 0.45,
            isHeavyKnockdown: true,
            triggerSkid: true,
            skidDuration: 0.64,
            skidPower: 2.8,
            sourceType: 'heavy',
            attackOriginX: m.x,
            attackOriginZ: m.z,
            impactY: 1.4,
            hitstopSec: COMBAT_FEEL_CONFIG.aerialSlam.hitstopSec,
            slowMoScale: COMBAT_FEEL_CONFIG.aerialSlam.slowMoScale,
            slowMoDurationSec: COMBAT_FEEL_CONFIG.aerialSlam.slowMoDurationSec,
            suppressShake: true,
          });
        }
        if (opp.hp > 0) {
          this.tmpShakeDir.set(0, -1, 0);
          this.triggerCameraShake(
            COMBAT_FEEL_CONFIG.aerialSlam.shakeAmplitude,
            COMBAT_FEEL_CONFIG.aerialSlam.shakeDurationSec,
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
      if (m === this.p1) {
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
        const oppKf = this.kungFu[opp.id];
        oppKf.clashResolved = true;

        const midX = (m.x + opp.x) * 0.5;
        const midZ = (m.z + opp.z) * 0.5;
        const pushAxis = normalize2D(opp.x - m.x, opp.z - m.z);

        // 震开瞬间巨型白色圆形气浪 + 橘金火花大爆发
        this.tmpPosA.set(midX, 1.6, midZ);
        this.tmpDir.set(0, 1, 0);
        this.art.vfx.spawnShockwave(this.tmpPosA, AIR_SHOCK_WHITE, 12.2, 0.52);
        this.art.vfx.spawnHitSparks(this.tmpPosA, this.tmpDir, SPARK_ORANGE_GOLD, 48, 1.45);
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
      const easedFrac = 1 - Math.pow(1 - p, kf.skidPower);
      const deltaDist = (easedFrac - kf.skidPrevFrac) * kf.skidTotalDist;
      kf.skidPrevFrac = easedFrac;
      m.x += kf.skidDirX * deltaDist;
      m.z += kf.skidDirZ * deltaDist;

      // 持续喷溅金属犁地火星与白雾 (参考片 00:10!)
      kf.skidSparkTimer -= simDt;
      if (kf.skidSparkTimer <= 0 && p < 0.88) {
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
      if (kf.skidScorchTimer <= 0 && p < 0.80 && kf.skidTotalDist >= 6.5) {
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
        m.action = 'ULTIMATE_ACTIVE';
        m.actionTimer = 1.45;
        m.actionDuration = 1.45;
        kf.fistChargeGlow = 1.0;
        kf.ultHitLanded = false;
        kf.ultSonicCount = 0;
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
        if (this.trySpawnAfterimage(m, V4_MECHA_META[m.id].fistColorHex)) {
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

      // 第 3 段爆裂上勾拳微点亮拳锋蓄能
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

      if (!meta.hitResolved && meta.elapsed >= step.startup) {
        meta.hitResolved = true;
        const dist = dist2D(m.x, m.z, opp.x, opp.z);
        if (dist <= step.range + COMBAT_RULES_CONFIG.mechaBodyCollisionRadius) {
          const res = this.applyDamage(m, opp, {
            baseDamage: step.damagePerHit,
            shieldMultiplier: step.shieldMultiplier,
            knockback: step.knockback,
            hitstun: step.hitstun,
            isHeavyKnockdown: step.isHeavyHit,
            triggerSkid: step.stepIndex === 3,
            skidDuration: 0.62,
            skidPower: 2.8,
            sourceType: 'melee',
            attackOriginX: m.x,
            attackOriginZ: m.z,
            hitstopSec:
              step.stepIndex === 3
                ? COMBAT_FEEL_CONFIG.heavyHit.hitstopSec
                : step.stepIndex === 2
                ? COMBAT_FEEL_CONFIG.mediumHit.hitstopSec
                : COMBAT_FEEL_CONFIG.lightHit.hitstopSec,
          });
          const chainOk =
            res.outcome !== 'PARRIED' &&
            res.outcome !== 'CORE_SHATTER' &&
            res.outcome !== 'DEAD' &&
            res.outcome !== 'EVADED';
          if (chainOk && step.stepIndex < 3 && m.action === 'MELEE') {
            const chainProb = step.stepIndex === 1 ? 0.80 : 0.74;
            if (this.rng() < chainProb) {
              meta.chainTriggered = true;
            }
          }
        }
      }

      if (meta.chainTriggered && meta.elapsed >= step.startup + step.active) {
        // 第 2 段命中后 28% 概率炫酷变招接旋风回旋飞踢 (spin_kick)！
        if (step.stepIndex === 2 && kf.spinKickCd <= 0 && this.rng() < 0.28) {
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
        m.meleeCd = 1.15;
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
        const dist = dist2D(m.x, m.z, opp.x, opp.z);
        if (dist <= da.range + COMBAT_RULES_CONFIG.mechaBodyCollisionRadius) {
          const res = this.applyDamage(m, opp, {
            baseDamage: da.damage,
            shieldMultiplier: da.shieldMultiplier,
            knockback: da.knockback,
            hitstun: da.hitstun,
            sourceType: 'melee',
            attackOriginX: m.x,
            attackOriginZ: m.z,
            hitstopSec: COMBAT_FEEL_CONFIG.mediumHit.hitstopSec,
          });
          if (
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

    // 终极蓄力爆拳实打段 (ULTIMATE_ACTIVE): 超音速贯穿空气音爆环 -> 一记毁天灭地直拳轰飞 12m！
    if (m.action === 'ULTIMATE_ACTIVE' && m.actionMeta?.kind === 'ULTIMATE') {
      const meta = m.actionMeta;
      const v4 = V4_MECHA_META[m.id];
      meta.activeElapsed += simDt;

      if (!kf.ultHitLanded) {
        kf.fistChargeGlow = 1.0;
        const dist = dist2D(m.x, m.z, opp.x, opp.z);
        const dir = normalize2D(opp.x - m.x, opp.z - m.z);
        m.facingX = dir.x;
        m.facingZ = dir.z;

        // 0 ~ 0.34s 超音速突进逼近目标
        if (meta.activeElapsed <= 0.36 && dist > 2.15) {
          const rushSpeed = 36.0;
          m.x += dir.x * rushSpeed * simDt;
          m.z += dir.z * rushSpeed * simDt;

          // 高速贯穿空气音爆环 + 克制残影（间距 >= 1.45m 防糊脸）
          meta.afterimageTimer -= simDt;
          if (meta.afterimageTimer <= 0 && dist > 2.4) {
            if (this.trySpawnAfterimage(m, v4.fistColorHex)) {
              meta.afterimageTimer = 0.06;
            }
          }
          if (kf.ultSonicCount < 3 && meta.activeElapsed >= kf.ultSonicCount * 0.085) {
            kf.ultSonicCount += 1;
            this.tmpPosA.set(m.x + dir.x * 0.9, 2.05, m.z + dir.z * 0.9);
            this.tmpDir.set(dir.x, 0, dir.z).normalize();
            this.art.vfx.spawnMuzzleShockRing?.(this.tmpPosA, this.tmpDir, AIR_SHOCK_WHITE, 2.1);
            this.art.vfx.spawnMuzzleShockRing?.(this.tmpPosA, this.tmpDir, v4.fistColorHex, 1.55);
          }
        }

        // 抵达拳距或突进满时：终极爆裂直拳轰中！（Stage C 爆裂当帧立即切 isUltCinematicCharge = false！）
        if (dist <= 3.35 || meta.activeElapsed >= 0.34) {
          kf.ultHitLanded = true;
          this.isUltCinematicCharge = false;
          // 在拳锋实际命中的精准当帧触发 68ms 一文字裂屏冲击帧（避免远距半空突进段提前闪完）
          this.art.pipeline.triggerImpactFrame?.(
            m.id === 'valkyrie' ? 'violet_black' : 'gold_black',
            0.068,
          );
          const hand = this.art.rigs[m.id].getSocketWorldPos('rightHand', this.tmpRightHand);
          this.tmpPosA.set(
            (hand.x + opp.x) * 0.5,
            2.1,
            (hand.z + opp.z) * 0.5,
          );
          this.tmpDir.set(dir.x, 0.15, dir.z).normalize();

          // 3 层贯穿空气音爆环 + 48 粒高规火星 + 32 碎甲 + 空间撕裂斜斩裂隙 + 4.8m 永久焦坑！
          this.art.vfx.spawnMuzzleShockRing?.(this.tmpPosA, this.tmpDir, AIR_SHOCK_WHITE, 2.2);
          this.art.vfx.spawnMuzzleShockRing?.(this.tmpPosA, this.tmpDir, v4.fistColorHex, 1.55);
          this.art.vfx.spawnMuzzleShockRing?.(this.tmpPosA, this.tmpDir, AIR_SHOCK_WHITE, 0.95);
          this.tmpTargetPos.set(opp.x, 2.0, opp.z);
          this.art.vfx.spawnUltSlashRift?.(hand, this.tmpTargetPos, v4.fistColorHex, 1.35);
          this.tmpPosB.set(opp.x, 0.12, opp.z);
          this.art.vfx.spawnFloorScorch?.(this.tmpPosB, 'crater', v4.fistColorHex, 4.8, m.yaw);
          this.art.vfx.spawnShockwave(this.tmpPosB, AIR_SHOCK_WHITE, 9.5, 0.48);
          this.art.vfx.spawnHitSparks(this.tmpPosA, this.tmpDir, SPARK_ORANGE_GOLD, 34, 1.5);
          this.art.vfx.spawnHitSparks(this.tmpPosA, this.tmpDir, v4.fistColorHex, 14, 1.35);
          this.art.vfx.spawnSmokeBurst?.(this.tmpPosB, 14, 1.65);
          this.art.vfx.spawnMetalDebris?.(this.tmpPosA, this.tmpDir, 32, 0x2c3340);
          this.art.arena.triggerFloorImpact(opp.x, opp.z, v4.fistColorHex, 1.5);
          this.art.pipeline.triggerChromaticPulse(0.65);
          this.art.audio.playSfx('ko_explosion', 0.95);
          this.art.audio.playSfx('melee_hit', 1.0);

          if (dist <= 5.4) {
            const ultDmg = KUNG_FU_DAMAGE_CONFIG[m.id].ultimate;
            this.applyDamage(m, opp, {
              baseDamage: ultDmg,
              shieldMultiplier: KUNG_FU_DAMAGE_CONFIG.ultimateShieldMultiplier,
              shieldPierceRatio: KUNG_FU_DAMAGE_CONFIG.ultimateShieldPierceRatio,
              knockback: 13.5,
              hitstun: 0.5,
              isHeavyKnockdown: true,
              triggerSkid: true,
              skidDuration: 0.72,
              skidPower: 3.0,
              isUltimate: true,
              sourceType: 'ultimate',
              attackOriginX: m.x,
              attackOriginZ: m.z,
              impactY: 2.1,
              hitstopSec: COMBAT_FEEL_CONFIG.ultimateImpact.hitstopSec,
              slowMoScale: COMBAT_FEEL_CONFIG.ultimateImpact.slowMoScale,
              slowMoDurationSec: COMBAT_FEEL_CONFIG.ultimateImpact.slowMoDurationSec,
              suppressShake: true,
            });
          }
          if (opp.hp > 0) {
            this.tmpShakeDir.set(dir.x, 0.15, dir.z).normalize();
            this.triggerCameraShake(
              COMBAT_FEEL_CONFIG.ultimateImpact.shakeAmplitude,
              COMBAT_FEEL_CONFIG.ultimateImpact.shakeDurationSec,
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
        m.actionTimer = 0.25;
        m.actionDuration = 0.25;
        m.actionMeta = null;
        kf.fistChargeGlow = 0;
        this.isUltCinematicCharge = false;
        if (this.ultCasterId === m.id) {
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
      const kf = this.kungFu[m.id];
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

  private triggerKnockout(winnerId: MechaId): void {
    const loserId: MechaId = winnerId === 'valkyrie' ? 'ronin' : 'valkyrie';
    const loser = loserId === 'valkyrie' ? this.p1 : this.p2;
    const winner = winnerId === 'valkyrie' ? this.p1 : this.p2;

    this.phase = 'ko_slowmo';
    this.koWinnerId = winnerId;
    this.koLoserId = loserId;
    this.koSlowMoElapsed = 0;
    this.koExplosionStage = 1;
    this.koWinnerSettled = false;
    this.ultFreezeTimer = 0;
    this.ultDimIntensity = 0;
    this.isUltCinematicCharge = false;
    this.ultCasterId = null;
    this.ultMoveName = null;
    this.ultVacuumTriggered = false;
    this.art.pipeline.setUltDim?.(0);
    this.cancelUltTelegraph(this.p1, 0);
    this.cancelUltTelegraph(this.p2, 0);

    const loserKf = this.kungFu[loserId];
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
    this.spawnKoImpactBurst(loser, true);
    this.tmpShakeDir.set(blastDir.x, 0.15, blastDir.z).normalize();
    this.applyHitFeedback(COMBAT_FEEL_CONFIG.knockout, this.tmpShakeDir);

    this.directorCam.triggerEvent({
      type: 'ko',
      priority: 4,
      focusUnit: loserId,
      otherUnit: winnerId,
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
      `${V4_MECHA_META[winnerId].displayName} 获胜`,
      V4_MECHA_META[winnerId].fistCssHex,
      2.4,
      winnerId,
    );
  }

  private resolveTimeoutWinner(): void {
    const p1HpPct = this.p1.hp / this.p1.cfg.maxHp;
    const p2HpPct = this.p2.hp / this.p2.cfg.maxHp;

    let winner: MechaId = 'valkyrie';
    if (Math.abs(p1HpPct - p2HpPct) > 1e-4) {
      winner = p1HpPct > p2HpPct ? 'valkyrie' : 'ronin';
    } else if (Math.abs(this.p1.shield - this.p2.shield) > 1e-2) {
      winner = this.p1.shield > this.p2.shield ? 'valkyrie' : 'ronin';
    } else {
      winner = this.p1.stats.damageDealt >= this.p2.stats.damageDealt ? 'valkyrie' : 'ronin';
    }

    this.cancelUltTelegraph(this.p1, 0);
    this.cancelUltTelegraph(this.p2, 0);
    this.art.audio.setBgmStage('ko');
    this.currentBgmStage = 'ko';
    this.pushBanner(
      'timeout',
      '时间到！',
      `${V4_MECHA_META[winner].displayName} 判定获胜`,
      V4_MECHA_META[winner].fistCssHex,
      2.4,
      winner,
    );
    this.finalizeMatch(winner, 'timeout');
  }

  private finalizeMatch(winner: MechaId, reason: MatchEndReason): void {
    const loser: MechaId = winner === 'valkyrie' ? 'ronin' : 'valkyrie';
    this.phase = 'result';
    this.autoRematchCountdown = MATCH_CONFIG.rematchAutoCountdown;

    this.cancelUltTelegraph(this.p1, 0);
    this.cancelUltTelegraph(this.p2, 0);
    this.isUltCinematicCharge = false;
    this.ultCasterId = null;
    this.ultMoveName = null;
    this.ultVacuumTriggered = false;
    this.ultDimIntensity = 0;
    this.art.pipeline.setUltDim?.(0);
    this.clearActiveVisuals();
    const winnerMecha = winner === 'valkyrie' ? this.p1 : this.p2;
    const loserMecha = loser === 'valkyrie' ? this.p1 : this.p2;
    this.kungFu[winner].subAction = 'NONE';
    this.kungFu[winner].airHeight = 0;
    this.kungFu[winner].fistChargeGlow = 0;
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
      this.kungFu[loser].airHeight = 0;
    } else {
      this.kungFu[loser].subAction = 'NONE';
      this.kungFu[loser].airHeight = 0;
      this.kungFu[loser].fistChargeGlow = 0;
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

    this.matchResult = {
      winner,
      loser,
      reason,
      duration: Math.round(this.matchClock * 10) / 10,
      seed: this.currentSeed,
      stats: {
        valkyrie: toStats(this.p1),
        ronin: toStats(this.p2),
      },
    };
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
        return { action: 'idle', actionProgress: 0, comboStep: 0, isSlashActive: false };
      case 'KO':
        return { action: 'ko', actionProgress, comboStep: 0, isSlashActive: false };
    }
  }

  private buildMechaRenderState(
    m: MechaRuntime,
    opp: MechaRuntime,
    alpha: number,
  ): MechaRenderState {
    const kf = this.kungFu[m.id];
    const oppKf = this.kungFu[opp.id];
    const mapped = this.mapActionState(m, kf);

    const rx = kf.prevX + (m.x - kf.prevX) * alpha;
    const ry = kf.prevY + (m.y - kf.prevY) * alpha;
    const rz = kf.prevZ + (m.z - kf.prevZ) * alpha;
    const rYaw = lerpAngleShortest(kf.prevYaw, m.yaw, alpha);
    const rAir = kf.prevAirHeight + (kf.airHeight - kf.prevAirHeight) * alpha;

    const oppRx = oppKf.prevX + (opp.x - oppKf.prevX) * alpha;
    const oppRy = oppKf.prevY + (opp.y - oppKf.prevY) * alpha;
    const oppRz = oppKf.prevZ + (opp.z - oppKf.prevZ) * alpha;
    const oppAir = oppKf.prevAirHeight + (oppKf.airHeight - oppKf.prevAirHeight) * alpha;

    const ultTelegraph =
      kf.subAction === 'ULT_TELEGRAPH'
        ? Math.min(1, Math.max(0, kf.ultTelegraphElapsed / ULT_TELEGRAPH_DURATION))
        : 0;

    const state: MechaRenderState & { readonly ultTelegraph: number } = {
      id: m.id,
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
      phaseShiftAlpha: m.phaseShiftAlpha,
      isSlashActive: mapped.isSlashActive,
      targetPos: { x: oppRx, y: oppRy + oppAir + 1.9, z: oppRz },
      fistChargeGlow: kf.fistChargeGlow,
      airHeight: rAir,
      ultTelegraph,
    };
    return state;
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
      contested: false,
      lastCapturedBy: null,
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

    const kf1 = this.kungFu.valkyrie;
    const kf2 = this.kungFu.ronin;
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
      const kf = this.kungFu[m.id];
      const ultTelegraph =
        kf.subAction === 'ULT_TELEGRAPH'
          ? Math.min(1, Math.max(0, kf.ultTelegraphElapsed / ULT_TELEGRAPH_DURATION))
          : 0;
      return {
        id: m.id,
        unitLabel,
        codename: V4_MECHA_META[m.id].codeName,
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
      ultMoveName: this.ultMoveName,
    };
  }

  public dispose(): void {
    this.clearActiveVisuals();
  }
}
