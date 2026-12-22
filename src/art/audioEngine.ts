/**
 * 纯 Web Audio API 硬核机甲对拳打击音效 & 工业战鼓/Taiko 动作配乐引擎 (IAudioEngine)
 * v4.0《IRON CLASH // 赛博楼顶机甲对拳》重铸版：
 * - 拳拳到肉物理打击 SFX：
 *   · melee_swing：干脆疾速的低中频拳风/鞭腿破空呼啸（bandpass 滤波扫频噪声 + 轻液压伺服惯性）
 *   · melee_hit：穿透胸腔的 Sub-Bass 重击低频（115Hz→38Hz 急坠）+ 钢板脆裂 high-Q metallic FM clang
 *   · shield_block / perfect_parry：沉重清脆的双臂铁甲硬架金属铿锵撞击（金铁交鸣）
 *   · dash_boost / wall_impact：雨地蹬地爆发气浪 + 金属靴底摩擦水泥犁地嘶鸣
 *   · ult_startup / laser_fire / ko_explosion：低频电流蓄能嘶鸣 → 撕裂空气的超音速音爆重锤 (Sub Drop + 冲击波轰鸣)
 * - 强节奏工业打击乐 BGM（告别轻飘飘合成器琶音）：
 *   · 工业重击底鼓 + 战鼓 Taiko/War-Tom 齐奏 + 铁砧金属军鼓 + 紧绷低音贝斯脉冲
 *   · 128 BPM (normal) → 134 BPM (intense) → 142 BPM (overdrive，小节首拍无痕提速升调 +2 半音，60ms 平滑淡出旧长音)
 * - 工程护栏：iOS Safari 1-sample 静音缓冲解锁、isRunning()、visibilitychange 挂起与时钟重置、
 *   12 并发声部软限幅保护、masterGain 后终级软限幅器、同类防抖、严禁总 sfxGain 挂载 WaveShaper（仅单音色轻度过载）。
 */

import type { BgmStage, IAudioEngine, MatchSlot, SfxType } from '../types/game';
import {
  BattleVoiceEngine,
  type BattleVoiceEvent,
  type BattleVoiceOptions,
} from './battleVoice';

interface SfxPolicy {
  readonly throttleMs: number;
  readonly highPriority: boolean;
}

const SFX_POLICIES: Record<SfxType, SfxPolicy> = {
  melee_swing: { throttleMs: 50, highPriority: false },
  melee_hit: { throttleMs: 42, highPriority: true },
  shoot_railgun: { throttleMs: 50, highPriority: false },
  laser_charge: { throttleMs: 60, highPriority: true },
  laser_fire: { throttleMs: 60, highPriority: true },
  dash_boost: { throttleMs: 55, highPriority: false },
  shield_block: { throttleMs: 42, highPriority: true },
  perfect_parry: { throttleMs: 40, highPriority: true },
  guard_break: { throttleMs: 60, highPriority: true },
  core_shatter: { throttleMs: 60, highPriority: true },
  node_spawn: { throttleMs: 60, highPriority: true },
  node_captured: { throttleMs: 60, highPriority: true },
  ult_startup: { throttleMs: 60, highPriority: true },
  wall_impact: { throttleMs: 52, highPriority: true },
  overdrive: { throttleMs: 60, highPriority: true },
  ko_explosion: { throttleMs: 60, highPriority: true },
  ui_click: { throttleMs: 40, highPriority: false },
  plasma_whip: { throttleMs: 45, highPriority: false },
  blade_slash: { throttleMs: 45, highPriority: false },
  blade_parry: { throttleMs: 42, highPriority: true },
  piston_slam: { throttleMs: 52, highPriority: true },
  magma_quake: { throttleMs: 70, highPriority: true },
  blink_zip: { throttleMs: 48, highPriority: false },
};

const MAX_CONCURRENT_VOICES = 12;

/** D Phrygian / Minor 紧绷工业低音贝斯脉冲频率表 (16 步 / 小节，0 表示休止符以留出重鼓呼吸空间) */
const INDUSTRIAL_BASS_NOTES: readonly number[] = [
  73.42, 0, 73.42, 77.78, 73.42, 0, 87.31, 73.42,
  65.41, 0, 73.42, 0, 82.41, 77.78, 73.42, 65.41,
];

/** 工业战鼓 Taiko / War-Tom 16 步强节奏型：0=休止, 1=低沉战鼓, 2=中音重击战鼓, 3=齐奏强音重锤 */
const TAIKO_PATTERN_BASE: readonly number[] = [
  3, 0, 1, 2, 0, 1, 2, 0,
  3, 0, 2, 1, 0, 2, 1, 2,
];

const TAIKO_PATTERN_FILL: readonly number[] = [
  3, 0, 2, 2, 1, 2, 3, 1,
  3, 2, 1, 2, 3, 2, 3, 3,
];

/** 暗黑压迫低音铜管/工业低频和弦长音（每小节首拍铺底，紧绷厚重不轻飘） */
const DARK_DRONE_CHORDS: readonly [number, number][] = [
  [73.42, 110.0],  // D5 强力五度
  [69.30, 110.0],  // 低沉半音张力
  [65.41, 98.0],   // C5 强力五度
  [77.78, 116.54], // Eb5 弗里吉亚压迫感
];

interface ActivePadHandle {
  readonly gain: GainNode;
  readonly oscs: OscillatorNode[];
  readonly stopAt: number;
}

interface ActiveTelegraphHandle {
  readonly gain: GainNode;
  readonly nodes: AudioScheduledSourceNode[];
  readonly cleanupTimer: number;
}

export class AudioEngine implements IAudioEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private sfxGain: GainNode | null = null;
  private bgmGain: GainNode | null = null;
  private bgmFilter: BiquadFilterNode | null = null;
  private reverbNode: ConvolverNode | null = null;
  private reverbGain: GainNode | null = null;

  // 启动一次性预生成的噪声与软过载曲线缓存（战斗期零分配）
  private whiteNoiseBuffer: AudioBuffer | null = null;
  private pinkNoiseBuffer: AudioBuffer | null = null;
  private softDriveCurve: Float32Array<ArrayBuffer> | null = null;

  private muted = false;
  private readonly battleVoice = new BattleVoiceEngine(false);
  private activeVoices = 0;
  private readonly lastPlayedMs = new Map<SfxType, number>();
  private readonly telegraphHandles = new Map<string, ActiveTelegraphHandle>();

  // 动态 BGM Lookahead 调度状态
  private bgmRunning = false;
  private bgmTimerId: number | null = null;
  private nextNoteTime = 0;
  private stepIndex = 0;
  private barIndex = 0;
  private currentStage: BgmStage = 'normal';
  private pendingStage: BgmStage = 'normal';
  private activePads: ActivePadHandle[] = [];

  private readonly onVisibilityChange: () => void;

  constructor() {
    this.onVisibilityChange = () => {
      if (!this.ctx) return;
      if (document.hidden) {
        this.pauseSchedulerOnly();
        void this.ctx.suspend().catch(() => {});
      } else {
        void this.ctx
          .resume()
          .then(() => {
            this.resetAudioVacuumImmediate();
            if (this.bgmRunning && this.ctx && (typeof document === 'undefined' || !document.hidden)) {
              this.nextNoteTime = this.ctx.currentTime + 0.06;
              this.startSchedulerTimer();
            }
          })
          .catch(() => {});
      }
    };
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', this.onVisibilityChange);
    }
  }

  private ensureContext(): AudioContext | null {
    if (this.ctx) return this.ctx;
    if (typeof window === 'undefined') return null;

    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return null;

    const ctx = new AudioCtx();
    this.ctx = ctx;

    // 母带软限幅防削波（收紧瞬态，确保拳拳重击炸裂但不破音）
    const compressor = ctx.createDynamicsCompressor();
    compressor.threshold.value = -9.5;
    compressor.knee.value = 14;
    compressor.ratio.value = 7;
    compressor.attack.value = 0.003;
    compressor.release.value = 0.12;

    const masterGain = ctx.createGain();
    masterGain.gain.value = this.muted ? 0 : 0.84;

    // 终级软限幅器（挂载于 masterGain 后，严格守住 -1.5dB 峰值上限，防移动端削波破音）
    const masterLimiter = ctx.createDynamicsCompressor();
    masterLimiter.threshold.value = -1.5;
    masterLimiter.knee.value = 4;
    masterLimiter.ratio.value = 12;
    masterLimiter.attack.value = 0.003;
    masterLimiter.release.value = 0.09;

    compressor.connect(masterGain);
    masterGain.connect(masterLimiter);
    masterLimiter.connect(ctx.destination);
    this.masterGain = masterGain;

    // SFX 干净总线（严禁挂载全局 WaveShaper，防止多音色互调炸麦）
    const sfxGain = ctx.createGain();
    sfxGain.gain.value = 0.90;
    sfxGain.connect(compressor);
    this.sfxGain = sfxGain;

    // 共享程序化立体声楼顶雨夜建筑反射混响 (0.72s 紧致冷硬水泥混响，金属撞击更立体)
    const reverbNode = ctx.createConvolver();
    reverbNode.buffer = this.generateReverbIR(ctx, 0.72, 3.4);
    const reverbGain = ctx.createGain();
    reverbGain.gain.value = 0.24;
    reverbNode.connect(reverbGain);
    reverbGain.connect(compressor);
    this.reverbNode = reverbNode;
    this.reverbGain = reverbGain;

    // BGM 滤波与总线（突出工业战鼓与低音贝斯，不抢拳脚金属高频瞬态）
    const bgmFilter = ctx.createBiquadFilter();
    bgmFilter.type = 'lowpass';
    bgmFilter.frequency.value = 2800;
    bgmFilter.Q.value = 0.9;

    const bgmGain = ctx.createGain();
    bgmGain.gain.value = 0.36;
    bgmFilter.connect(bgmGain);
    bgmGain.connect(compressor);
    this.bgmFilter = bgmFilter;
    this.bgmGain = bgmGain;

    // 预生成 2s 白噪声、2s 粉红噪声与轻度硬朗过载曲线
    this.whiteNoiseBuffer = this.generateWhiteNoise(ctx, 2.0);
    this.pinkNoiseBuffer = this.generatePinkNoise(ctx, 2.0);
    this.softDriveCurve = this.generateDriveCurve(20);

    return ctx;
  }

  private generateWhiteNoise(ctx: AudioContext, seconds: number): AudioBuffer {
    const len = Math.floor(ctx.sampleRate * seconds);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) {
      data[i] = Math.random() * 2 - 1;
    }
    return buf;
  }

  private generatePinkNoise(ctx: AudioContext, seconds: number): AudioBuffer {
    const len = Math.floor(ctx.sampleRate * seconds);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buf.getChannelData(0);
    let b0 = 0;
    let b1 = 0;
    let b2 = 0;
    let b3 = 0;
    let b4 = 0;
    let b5 = 0;
    let b6 = 0;
    for (let i = 0; i < len; i++) {
      const white = Math.random() * 2 - 1;
      b0 = 0.99886 * b0 + white * 0.0555179;
      b1 = 0.99332 * b1 + white * 0.0750759;
      b2 = 0.96900 * b2 + white * 0.1538520;
      b3 = 0.86650 * b3 + white * 0.3104856;
      b4 = 0.55000 * b4 + white * 0.5329522;
      b5 = -0.7616 * b5 - white * 0.0168980;
      data[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.11;
      b6 = white * 0.115926;
    }
    return buf;
  }

  private generateReverbIR(ctx: AudioContext, duration: number, decay: number): AudioBuffer {
    const len = Math.floor(ctx.sampleRate * duration);
    const buf = ctx.createBuffer(2, len, ctx.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const data = buf.getChannelData(ch);
      for (let i = 0; i < len; i++) {
        const t = i / len;
        data[i] = (Math.random() * 2 - 1) * Math.pow(1 - t, decay);
      }
    }
    return buf;
  }

  private generateDriveCurve(amount: number): Float32Array<ArrayBuffer> {
    const samples = 256;
    const curve = new Float32Array(new ArrayBuffer(samples * 4));
    for (let i = 0; i < samples; i++) {
      const x = (i * 2) / samples - 1;
      curve[i] = ((3 + amount) * x * 20 * (Math.PI / 180)) / (Math.PI + amount * Math.abs(x));
    }
    return curve;
  }

  private createSingleVoiceShaper(ctx: AudioContext): WaveShaperNode {
    const ws = ctx.createWaveShaper();
    ws.curve = this.softDriveCurve;
    ws.oversample = 'none';
    return ws;
  }

  private createNoiseSource(ctx: AudioContext, pink: boolean): AudioBufferSourceNode {
    const src = ctx.createBufferSource();
    src.buffer = pink ? this.pinkNoiseBuffer : this.whiteNoiseBuffer;
    src.loop = true;
    return src;
  }

  private reserveVoice(durationSec: number, highPriority: boolean): boolean {
    if (this.activeVoices >= MAX_CONCURRENT_VOICES) {
      if (!highPriority || this.activeVoices >= MAX_CONCURRENT_VOICES + 2) {
        return false;
      }
    }
    this.activeVoices++;
    if (typeof window !== 'undefined') {
      window.setTimeout(() => {
        this.activeVoices = Math.max(0, this.activeVoices - 1);
      }, Math.ceil(durationSec * 1000) + 40);
    } else {
      this.activeVoices = Math.max(0, this.activeVoices - 1);
    }
    return true;
  }

  public isRunning(): boolean {
    return this.ctx?.state === 'running';
  }

  public unlock(): void {
    this.battleVoice.unlock();
    const ctx = this.ensureContext();
    if (!ctx) return;

    // 1. iOS Safari / WebKit 硬件音频通道解锁铁律：在用户手势同步调用栈内播放 1-sample 静音缓冲
    try {
      const silentBuf = ctx.createBuffer(1, 1, 22050);
      const silentSrc = ctx.createBufferSource();
      silentSrc.buffer = silentBuf;
      silentSrc.connect(ctx.destination);
      silentSrc.start(0);
    } catch {
      // 忽略极端浏览器异常
    }

    // 2. 兼容 suspended 与 iOS 独有 interrupted 状态，恢复后立即拉起此前已请求的 BGM
    const state = ctx.state as string;
    if (state === 'suspended' || state === 'interrupted') {
      void ctx
        .resume()
        .then(() => {
          if (this.bgmRunning && this.ctx && (typeof document === 'undefined' || !document.hidden)) {
            this.nextNoteTime = this.ctx.currentTime + 0.05;
            this.startSchedulerTimer();
          }
        })
        .catch(() => {
          // 忽略非手势上下文 resume 拒绝
        });
    } else if (state === 'running' && this.bgmRunning && (typeof document === 'undefined' || !document.hidden)) {
      if (this.bgmTimerId === null) {
        this.nextNoteTime = ctx.currentTime + 0.05;
        this.startSchedulerTimer();
      }
    }
  }

  public setMuted(muted: boolean): void {
    this.muted = muted;
    this.battleVoice.setMuted(muted);
    if (muted) {
      this.stopUltTelegraphCharge();
    }
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(muted ? 0 : 0.84, this.ctx.currentTime, 0.02);
    }
  }

  public isMuted(): boolean {
    return this.muted;
  }

  public setOverdrive(active: boolean): void {
    this.setBgmStage(active ? 'overdrive' : 'normal');
  }

  public setBgmStage(stage: BgmStage): void {
    this.pendingStage = stage;
  }

  public startBgm(): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const state = ctx.state as string;
    if (state === 'suspended' || state === 'interrupted') {
      void ctx
        .resume()
        .then(() => {
          if (this.bgmRunning && this.ctx && (typeof document === 'undefined' || !document.hidden)) {
            this.nextNoteTime = this.ctx.currentTime + 0.05;
            this.startSchedulerTimer();
          }
        })
        .catch(() => {
          // 自动开战尚无用户手势时静默挂起，待用户点击解锁立刻起播
        });
    }
    if (this.bgmRunning) return;
    this.bgmRunning = true;
    this.stepIndex = 0;
    this.barIndex = 0;
    this.currentStage = this.pendingStage;
    this.resetAudioVacuumImmediate();
    this.nextNoteTime = ctx.currentTime + 0.05;
    this.startSchedulerTimer();
  }

  public stopBgm(): void {
    this.bgmRunning = false;
    this.pauseSchedulerOnly();
    this.stopUltTelegraphCharge();
    this.battleVoice.cancel();
    this.resetAudioVacuumImmediate();
    if (this.ctx) {
      this.fadeOutOldPads(this.ctx.currentTime, 0.08);
    }
  }

  /** 返回当前 BGM 情绪阶段对应的基准低通滤波频点 */
  private getStageFilterCutoff(stage: BgmStage): number {
    switch (stage) {
      case 'overdrive':
        return 5200;
      case 'intense':
        return 3800;
      case 'ko':
        return 580;
      case 'normal':
      default:
        return 2800;
    }
  }

  /** 立即取消任何 Audio Vacuum 排期并复位 BGM/混响增益与滤波，防止切页或停播导致永久闷死 */
  private resetAudioVacuumImmediate(): void {
    if (!this.ctx || !this.bgmGain || !this.bgmFilter || !this.reverbGain) return;
    const now = this.ctx.currentTime;
    try {
      this.bgmGain.gain.cancelScheduledValues(now);
      this.bgmGain.gain.setValueAtTime(0.36, now);

      this.bgmFilter.frequency.cancelScheduledValues(now);
      this.bgmFilter.frequency.setValueAtTime(this.getStageFilterCutoff(this.currentStage), now);

      this.reverbGain.gain.cancelScheduledValues(now);
      this.reverbGain.gain.setValueAtTime(0.24, now);
    } catch {
      // 忽略 AudioContext 关闭态异常
    }
  }

  /**
   * v4.3 雷电将军级音画真空（Audio Vacuum）：
   * 25ms 内急抽 BGM 与混响至静默压迫态，保持 durationSec 后 40ms 猛弹回当前阶段基准频点（ko 阶段不弹回）。
   */
  public triggerAudioVacuum(durationSec = 0.22, depth = 0.85): void {
    if (
      !this.ctx ||
      !this.bgmGain ||
      !this.bgmFilter ||
      !this.reverbGain ||
      this.muted ||
      this.ctx.state !== 'running'
    ) {
      return;
    }

    const now = this.ctx.currentTime;
    const dur = Math.min(0.65, Math.max(0.08, durationSec));
    const d = Math.min(0.95, Math.max(0.2, depth));
    const duckBgm = Math.max(0.03, 0.36 * (1 - d * 1.015)); // depth=0.85 -> ~0.05
    const duckRev = Math.max(0.04, 0.24 * (1 - d * 0.88));  // depth=0.85 -> ~0.06
    const duckFreq = 240;

    const bgmG = this.bgmGain.gain;
    const bgmF = this.bgmFilter.frequency;
    const revG = this.reverbGain.gain;

    bgmG.cancelScheduledValues(now);
    bgmF.cancelScheduledValues(now);
    revG.cancelScheduledValues(now);

    bgmG.setValueAtTime(Math.max(0.0001, bgmG.value), now);
    bgmF.setValueAtTime(Math.max(40, bgmF.value), now);
    revG.setValueAtTime(Math.max(0.0001, revG.value), now);

    // 25ms 急抽成真空静默
    const duckEnd = now + 0.025;
    bgmG.exponentialRampToValueAtTime(duckBgm, duckEnd);
    bgmF.exponentialRampToValueAtTime(duckFreq, duckEnd);
    revG.exponentialRampToValueAtTime(duckRev, duckEnd);

    const holdEnd = duckEnd + dur;
    bgmG.setValueAtTime(duckBgm, holdEnd);
    bgmF.setValueAtTime(duckFreq, holdEnd);
    revG.setValueAtTime(duckRev, holdEnd);

    // ko 阶段跳过弹回，保持终局闷沉氛围；常规/激战/过载 40ms 猛弹回当前阶段基准频点 + 0.40 瞬冲 80ms 后回 0.36
    if (this.currentStage !== 'ko' && this.pendingStage !== 'ko') {
      const snapEnd = holdEnd + 0.04;
      const targetCutoff = this.getStageFilterCutoff(this.currentStage);

      bgmG.exponentialRampToValueAtTime(0.40, snapEnd);
      bgmG.setValueAtTime(0.40, snapEnd + 0.08);
      bgmG.exponentialRampToValueAtTime(0.36, snapEnd + 0.16);

      bgmF.exponentialRampToValueAtTime(targetCutoff, snapEnd);
      revG.exponentialRampToValueAtTime(0.24, snapEnd);
    }
  }

  private startSchedulerTimer(): void {
    if (this.bgmTimerId !== null || typeof window === 'undefined') return;
    this.bgmTimerId = window.setInterval(() => this.scheduleBgmLookahead(), 25);
  }

  private pauseSchedulerOnly(): void {
    if (this.bgmTimerId !== null) {
      if (typeof window !== 'undefined') {
        window.clearInterval(this.bgmTimerId);
      }
      this.bgmTimerId = null;
    }
  }

  /** 切调瞬间 60ms 平滑淡出旧低音长音，彻底防止新旧调性半音打架 */
  private fadeOutOldPads(now: number, fadeSec = 0.06): void {
    for (const pad of this.activePads) {
      try {
        pad.gain.gain.cancelScheduledValues(now);
        pad.gain.gain.setValueAtTime(Math.max(0.0001, pad.gain.gain.value), now);
        pad.gain.gain.exponentialRampToValueAtTime(0.0001, now + fadeSec);
        for (const osc of pad.oscs) {
          osc.stop(now + fadeSec + 0.01);
        }
      } catch {
        // 忽略已停止的节点
      }
    }
    this.activePads = [];
  }

  /** 参考片同款硬核工业动作节奏：128 BPM 起步 → 134 BPM 激战 → 142 BPM 终局过载 */
  private getStageBpm(stage: BgmStage): number {
    switch (stage) {
      case 'overdrive':
        return 142;
      case 'intense':
        return 134;
      case 'normal':
      case 'ko':
      default:
        return 128;
    }
  }

  private scheduleBgmLookahead(): void {
    if (!this.bgmRunning || !this.ctx || !this.bgmFilter || this.ctx.state !== 'running') {
      return;
    }
    if (this.nextNoteTime < this.ctx.currentTime - 0.15) {
      this.nextNoteTime = this.ctx.currentTime + 0.04;
    }
    const lookaheadSec = 0.1;
    while (this.nextNoteTime < this.ctx.currentTime + lookaheadSec) {
      const stepInBar = this.stepIndex % 16;

      // 严格在小节首拍 (stepIndex % 16 === 0) 无痕切换速度与调性
      if (stepInBar === 0 && this.pendingStage !== this.currentStage) {
        const oldTranspose = this.currentStage === 'overdrive' ? 2 : 0;
        const newTranspose = this.pendingStage === 'overdrive' ? 2 : 0;
        if (oldTranspose !== newTranspose || this.pendingStage === 'ko') {
          this.fadeOutOldPads(this.nextNoteTime, 0.06);
        }
        this.currentStage = this.pendingStage;

        const cutoff = this.getStageFilterCutoff(this.currentStage);
        this.bgmFilter.frequency.setTargetAtTime(cutoff, this.nextNoteTime, 0.18);
      }

      this.scheduleStep(this.nextNoteTime, stepInBar, this.barIndex);

      const bpm = this.getStageBpm(this.currentStage);
      const sixteenthDur = 60 / bpm / 4;
      this.nextNoteTime += sixteenthDur;
      this.stepIndex++;
      if (this.stepIndex % 16 === 0) {
        this.barIndex++;
      }
    }

    const now = this.ctx.currentTime;
    if (this.activePads.length > 0) {
      this.activePads = this.activePads.filter((p) => p.stopAt > now);
    }
  }

  /** 强节奏工业战鼓 / Taiko 打击乐 + 紧绷低音贝斯脉冲调度 */
  private scheduleStep(time: number, step: number, bar: number): void {
    const ctx = this.ctx!;
    const out = this.bgmFilter!;
    const stage = this.currentStage;
    const pitchMul = stage === 'overdrive' ? Math.pow(2, 2 / 12) : 1.0;

    // 1. 暗黑压迫低音铜管/工业低频铺底 (每小节首拍触发，低通克制烘托雨夜张力)
    if (step === 0) {
      const chord = DARK_DRONE_CHORDS[bar % DARK_DRONE_CHORDS.length];
      const barDur = (60 / this.getStageBpm(stage)) * 4;
      const padLpf = ctx.createBiquadFilter();
      padLpf.type = 'lowpass';
      padLpf.frequency.setValueAtTime(stage === 'overdrive' ? 540 : 380, time);
      padLpf.Q.value = 1.4;

      const padGain = ctx.createGain();
      padGain.gain.setValueAtTime(0.0001, time);
      padGain.gain.linearRampToValueAtTime(stage === 'ko' ? 0.14 : 0.10, time + 0.12);
      padGain.gain.setValueAtTime(stage === 'ko' ? 0.11 : 0.085, time + barDur * 0.78);
      padGain.gain.exponentialRampToValueAtTime(0.0001, time + barDur + 0.06);

      padLpf.connect(padGain);
      padGain.connect(out);
      if (this.reverbNode) padGain.connect(this.reverbNode);

      const oscs: OscillatorNode[] = [];
      for (const freq of chord) {
        const osc = ctx.createOscillator();
        osc.type = 'sawtooth';
        osc.frequency.setValueAtTime(freq * pitchMul, time);
        osc.detune.value = (Math.random() - 0.5) * 9;
        osc.connect(padLpf);
        osc.start(time);
        osc.stop(time + barDur + 0.08);
        oscs.push(osc);
      }
      this.activePads.push({ gain: padGain, oscs, stopAt: time + barDur + 0.1 });
    }

    if (stage === 'ko') return;

    // 2. 重型工业底鼓 Kick（四拍强重锤 + 格斗切分双踩）
    const isKickStep =
      step % 4 === 0 ||
      (step === 10 && (bar % 2 === 1 || stage !== 'normal')) ||
      (step === 14 && (bar % 4 === 3 || stage === 'overdrive'));
    if (isKickStep) {
      const accent = step === 0 || step === 8 ? 1.0 : 0.84;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(165, time);
      osc.frequency.exponentialRampToValueAtTime(38, time + 0.085);
      gain.gain.setValueAtTime(0.64 * accent, time);
      gain.gain.exponentialRampToValueAtTime(0.001, time + 0.18);
      osc.connect(gain);
      gain.connect(out);
      osc.start(time);
      osc.stop(time + 0.19);

      // 鼓槌硬击瞬态 Click（让底鼓在手机与电脑扬声器都能拳拳炸响）
      const click = this.createNoiseSource(ctx, false);
      const cbp = ctx.createBiquadFilter();
      cbp.type = 'bandpass';
      cbp.frequency.setValueAtTime(2200, time);
      cbp.Q.value = 1.6;
      const cg = ctx.createGain();
      cg.gain.setValueAtTime(0.14 * accent, time);
      cg.gain.exponentialRampToValueAtTime(0.001, time + 0.022);
      click.connect(cbp);
      cbp.connect(cg);
      cg.connect(out);
      click.start(time, Math.random() * 1.4, 0.026);
    }

    // 3. 战鼓 Taiko / War-Tom 强力律动（参考片核心动作鼓点！）
    const isFillBar = bar % 4 === 3 || stage === 'overdrive';
    const taikoHit = isFillBar ? TAIKO_PATTERN_FILL[step] : TAIKO_PATTERN_BASE[step];
    if (taikoHit > 0) {
      const isStrong = taikoHit === 3;
      const startFreq = taikoHit === 1 ? 112 : taikoHit === 2 ? 156 : 128;
      const endFreq = taikoHit === 1 ? 54 : taikoHit === 2 ? 78 : 56;
      const amp = (isStrong ? 0.42 : taikoHit === 2 ? 0.30 : 0.24) * (stage === 'overdrive' ? 1.12 : 1.0);

      const tom = ctx.createOscillator();
      const tg = ctx.createGain();
      tom.type = 'triangle';
      tom.frequency.setValueAtTime(startFreq * (stage === 'overdrive' ? 1.04 : 1.0), time);
      tom.frequency.exponentialRampToValueAtTime(endFreq, time + 0.14);
      tg.gain.setValueAtTime(amp, time);
      tg.gain.exponentialRampToValueAtTime(0.001, time + (isStrong ? 0.22 : 0.16));
      tom.connect(tg);
      tg.connect(out);
      if (this.reverbNode && isStrong) tg.connect(this.reverbNode);
      tom.start(time);
      tom.stop(time + 0.24);

      // 战鼓鼓皮拍击木质感（中频瞬态拍打噪声）
      const slap = this.createNoiseSource(ctx, true);
      const sbp = ctx.createBiquadFilter();
      sbp.type = 'bandpass';
      sbp.frequency.setValueAtTime(isStrong ? 720 : 980, time);
      sbp.Q.value = 1.4;
      const sg = ctx.createGain();
      sg.gain.setValueAtTime(amp * 0.58, time);
      sg.gain.exponentialRampToValueAtTime(0.001, time + 0.065);
      slap.connect(sbp);
      sbp.connect(sg);
      sg.connect(out);
      slap.start(time, Math.random() * 1.2, 0.07);
    }

    // 4. 铁砧工业金属军鼓 Snare + Anvil Clang（2、4 拍重锤，intense/overdrive 增加切分铁击）
    const isSnareMain = step === 4 || step === 12;
    const isAnvilGhost = (stage === 'intense' || stage === 'overdrive') && (step === 7 || step === 15);
    if (isSnareMain || isAnvilGhost) {
      const sAmp = isSnareMain ? 1.0 : 0.45;
      const noise = this.createNoiseSource(ctx, false);
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(1750, time);
      bp.Q.value = 1.2;
      const ng = ctx.createGain();
      ng.gain.setValueAtTime(0.28 * sAmp, time);
      ng.gain.exponentialRampToValueAtTime(0.001, time + (isSnareMain ? 0.14 : 0.065));
      noise.connect(bp);
      bp.connect(ng);
      ng.connect(out);
      if (this.reverbNode && isSnareMain) ng.connect(this.reverbNode);
      noise.start(time, Math.random() * 1.2, 0.15);

      // 工业重铁敲击泛音（模拟打铁/钢梁撞击节奏）
      const metalA = ctx.createOscillator();
      const metalB = ctx.createOscillator();
      const mg = ctx.createGain();
      metalA.type = 'square';
      metalB.type = 'triangle';
      metalA.frequency.setValueAtTime(560, time);
      metalB.frequency.setValueAtTime(884, time);
      mg.gain.setValueAtTime(0.11 * sAmp, time);
      mg.gain.exponentialRampToValueAtTime(0.001, time + (isSnareMain ? 0.095 : 0.045));
      metalA.connect(mg);
      metalB.connect(mg);
      mg.connect(out);
      metalA.start(time);
      metalB.start(time);
      metalA.stop(time + 0.105);
      metalB.stop(time + 0.105);
    }

    // 5. 紧凑金属 Hi-Hat 脉冲（维持高速格斗压迫推进感）
    const playHat =
      stage === 'overdrive'
        ? true
        : stage === 'intense'
          ? step % 2 === 0 || step % 4 === 3
          : step % 2 === 0;
    if (playHat) {
      const noise = this.createNoiseSource(ctx, false);
      const hp = ctx.createBiquadFilter();
      hp.type = 'highpass';
      hp.frequency.setValueAtTime(7200, time);
      const g = ctx.createGain();
      const hatAmp = step % 4 === 2 ? 0.085 : 0.045;
      g.gain.setValueAtTime(hatAmp, time);
      g.gain.exponentialRampToValueAtTime(0.001, time + 0.038);
      noise.connect(hp);
      hp.connect(g);
      g.connect(out);
      noise.start(time, Math.random() * 1.4, 0.042);
    }

    // 6. 紧绷工业低音贝斯脉冲（绝非花哨琶音，而是沉重咬合鼓点的低频锯齿脉冲）
    const bassFreq = INDUSTRIAL_BASS_NOTES[step];
    if (bassFreq > 0) {
      const freq = bassFreq * pitchMul;
      const osc = ctx.createOscillator();
      const lpf = ctx.createBiquadFilter();
      const g = ctx.createGain();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(freq, time);
      lpf.type = 'lowpass';
      lpf.Q.value = stage === 'overdrive' ? 5.2 : 3.6;
      lpf.frequency.setValueAtTime(stage === 'overdrive' ? 1150 : 780, time);
      lpf.frequency.exponentialRampToValueAtTime(145, time + 0.11);
      g.gain.setValueAtTime(0.24, time);
      g.gain.exponentialRampToValueAtTime(0.001, time + 0.125);
      osc.connect(lpf);
      lpf.connect(g);
      g.connect(out);
      osc.start(time);
      osc.stop(time + 0.135);
    }

    // 7. 激战/过载态工业低音铜管短促重音 Stab（强化动作高潮张力，绝不轻飘）
    if ((stage === 'intense' || stage === 'overdrive') && (step === 0 || step === 6 || step === 12)) {
      const stabFreq = (step === 6 ? 155.56 : step === 12 ? 130.81 : 146.83) * pitchMul;
      const osc = ctx.createOscillator();
      const lpf = ctx.createBiquadFilter();
      const g = ctx.createGain();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(stabFreq, time);
      lpf.type = 'lowpass';
      lpf.frequency.setValueAtTime(1600, time);
      lpf.frequency.exponentialRampToValueAtTime(360, time + 0.12);
      lpf.Q.value = 2.2;
      g.gain.setValueAtTime(stage === 'overdrive' ? 0.11 : 0.075, time);
      g.gain.exponentialRampToValueAtTime(0.001, time + 0.13);
      osc.connect(lpf);
      lpf.connect(g);
      g.connect(out);
      osc.start(time);
      osc.stop(time + 0.14);
    }
  }

  // --------------------------------------------------------------------------
  // 23 种硬核拳脚打击 & 武器专属工业科幻程序化 SFX
  // --------------------------------------------------------------------------

  public playSfx(name: SfxType, intensity = 1.0): void {
    const ctx = this.ensureContext();
    if (!ctx || !this.sfxGain || this.muted || ctx.state !== 'running') return;

    const policy = SFX_POLICIES[name];
    if (!policy) return;
    const nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const last = this.lastPlayedMs.get(name) ?? -9999;
    if (nowMs - last < policy.throttleMs) return;
    this.lastPlayedMs.set(name, nowMs);

    const vol = Math.min(1.35, Math.max(0.25, intensity));
    const t = ctx.currentTime;
    const out = this.sfxGain;
    const rev = this.reverbNode;

    switch (name) {
      case 'melee_swing': {
        // 干脆疾速的低中频拳风 / 鞭腿破空呼啸（bandpass 滤波扫频噪声 + 轻液压伺服惯性）
        if (!this.reserveVoice(0.18, false)) return;

        // 层 1：沉实拳风低中频破空呼啸
        const lowWind = this.createNoiseSource(ctx, true);
        const bpLow = ctx.createBiquadFilter();
        bpLow.type = 'bandpass';
        bpLow.frequency.setValueAtTime(980, t);
        bpLow.frequency.exponentialRampToValueAtTime(210, t + 0.14);
        bpLow.Q.value = 2.2;
        const lwg = ctx.createGain();
        lwg.gain.setValueAtTime(0.01, t);
        lwg.gain.linearRampToValueAtTime(0.38 * vol, t + 0.015);
        lwg.gain.exponentialRampToValueAtTime(0.001, t + 0.155);
        lowWind.connect(bpLow);
        bpLow.connect(lwg);
        lwg.connect(out);
        lowWind.start(t, Math.random() * 1.2, 0.165);

        // 层 2：高频拳锋撕裂空气鞭梢感
        const hiWhip = this.createNoiseSource(ctx, false);
        const bpHi = ctx.createBiquadFilter();
        bpHi.type = 'bandpass';
        bpHi.frequency.setValueAtTime(2800, t);
        bpHi.frequency.exponentialRampToValueAtTime(680, t + 0.11);
        bpHi.Q.value = 1.6;
        const hwg = ctx.createGain();
        hwg.gain.setValueAtTime(0.20 * vol, t);
        hwg.gain.exponentialRampToValueAtTime(0.001, t + 0.12);
        hiWhip.connect(bpHi);
        bpHi.connect(hwg);
        hwg.connect(out);
        hiWhip.start(t, Math.random() * 1.4, 0.13);

        // 层 3：重型机械臂发力低频伺服惯性
        const servo = ctx.createOscillator();
        const sg = ctx.createGain();
        servo.type = 'triangle';
        servo.frequency.setValueAtTime(195, t);
        servo.frequency.exponentialRampToValueAtTime(86, t + 0.09);
        sg.gain.setValueAtTime(0.11 * vol, t);
        sg.gain.exponentialRampToValueAtTime(0.001, t + 0.10);
        servo.connect(sg);
        sg.connect(out);
        servo.start(t);
        servo.stop(t + 0.11);
        break;
      }

      case 'melee_hit': {
        // 拳拳到肉：穿透胸腔 Sub-Bass (115Hz→38Hz 急坠) + 钢板脆裂 high-Q metallic FM clang + 装甲撞击噪声
        if (!this.reserveVoice(0.28, true)) return;
        const shaper = this.createSingleVoiceShaper(ctx);
        shaper.connect(out);

        // 层 1：Sub-Bass 胸腔重击低频 (115Hz -> 38Hz 急坠)
        const sub = ctx.createOscillator();
        const sg = ctx.createGain();
        sub.type = 'sine';
        sub.frequency.setValueAtTime(115, t);
        sub.frequency.exponentialRampToValueAtTime(38, t + 0.16);
        sg.gain.setValueAtTime(0.58 * vol, t);
        sg.gain.exponentialRampToValueAtTime(0.001, t + 0.23);
        sub.connect(sg);
        sg.connect(shaper);
        sub.start(t);
        sub.stop(t + 0.24);

        // 层 1B (v4.3)：厚钢板砸凹 Body Punch（220Hz -> 72Hz 短促三角波过载，实心拳头砸穿感）
        const body = ctx.createOscillator();
        const bg = ctx.createGain();
        body.type = 'triangle';
        body.frequency.setValueAtTime(220, t);
        body.frequency.exponentialRampToValueAtTime(72, t + 0.085);
        bg.gain.setValueAtTime(0.42 * vol, t);
        bg.gain.exponentialRampToValueAtTime(0.001, t + 0.105);
        body.connect(bg);
        bg.connect(shaper);
        body.start(t);
        body.stop(t + 0.115);

        // 层 1C (v4.3)：二段 58Hz 胸腔重震 Sub 余波（重击感成倍提升）
        const sub2 = ctx.createOscillator();
        const s2g = ctx.createGain();
        sub2.type = 'sine';
        sub2.frequency.setValueAtTime(58, t + 0.025);
        sub2.frequency.exponentialRampToValueAtTime(30, t + 0.23);
        s2g.gain.setValueAtTime(0.001, t);
        s2g.gain.setValueAtTime(0.38 * vol, t + 0.025);
        s2g.gain.exponentialRampToValueAtTime(0.001, t + 0.26);
        sub2.connect(s2g);
        s2g.connect(shaper);
        sub2.start(t + 0.022);
        sub2.stop(t + 0.27);

        // 层 2：钢板脆裂瞬态金属敲击 (high-Q metallic FM clang)
        const car = ctx.createOscillator();
        const mod = ctx.createOscillator();
        const modG = ctx.createGain();
        const metalBp = ctx.createBiquadFilter();
        const cg = ctx.createGain();

        car.type = 'triangle';
        car.frequency.setValueAtTime(465, t);
        car.frequency.exponentialRampToValueAtTime(178, t + 0.14);
        mod.type = 'sine';
        mod.frequency.setValueAtTime(1310, t); // 非整数倍泛音，锻造钢板撞击金属感
        modG.gain.setValueAtTime(980, t);
        modG.gain.exponentialRampToValueAtTime(28, t + 0.10);

        metalBp.type = 'bandpass';
        metalBp.frequency.setValueAtTime(1680, t);
        metalBp.Q.value = 4.2;

        cg.gain.setValueAtTime(0.44 * vol, t);
        cg.gain.exponentialRampToValueAtTime(0.001, t + 0.18);

        mod.connect(modG);
        modG.connect(car.frequency);
        car.connect(metalBp);
        metalBp.connect(cg);
        cg.connect(shaper);
        if (rev) cg.connect(rev);
        mod.start(t);
        car.start(t);
        mod.stop(t + 0.19);
        car.stop(t + 0.19);

        // 层 3：极短脆裂装甲瞬态冲击 Snap
        const crunch = this.createNoiseSource(ctx, false);
        const cbp = ctx.createBiquadFilter();
        cbp.type = 'bandpass';
        cbp.frequency.setValueAtTime(3100, t);
        cbp.Q.value = 1.1;
        const cng = ctx.createGain();
        cng.gain.setValueAtTime(0.32 * vol, t);
        cng.gain.exponentialRampToValueAtTime(0.001, t + 0.048);
        crunch.connect(cbp);
        cbp.connect(cng);
        cng.connect(out);
        crunch.start(t, Math.random() * 1.4, 0.055);
        break;
      }

      case 'shoot_railgun': {
        if (!this.reserveVoice(0.18, false)) return;
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        osc.type = 'sawtooth';
        osc.frequency.setValueAtTime(2100, t);
        osc.frequency.exponentialRampToValueAtTime(220, t + 0.11);
        g.gain.setValueAtTime(0.24 * vol, t);
        g.gain.exponentialRampToValueAtTime(0.001, t + 0.13);
        osc.connect(g);
        g.connect(out);
        osc.start(t);
        osc.stop(t + 0.14);

        const punch = ctx.createOscillator();
        const pg = ctx.createGain();
        punch.type = 'sine';
        punch.frequency.setValueAtTime(165, t);
        punch.frequency.exponentialRampToValueAtTime(46, t + 0.09);
        pg.gain.setValueAtTime(0.30 * vol, t);
        pg.gain.exponentialRampToValueAtTime(0.001, t + 0.10);
        punch.connect(pg);
        pg.connect(out);
        punch.start(t);
        punch.stop(t + 0.11);
        break;
      }

      case 'laser_charge': {
        // 低频高压电流蓄能嘶鸣 + 狂躁电流跳动（常规蓄力重拳）
        if (!this.reserveVoice(0.55, true)) return;

        // 层 1：低频高压电磁嗡鸣上升
        for (const [baseF, det] of [
          [72, -10],
          [144, 10],
        ] as const) {
          const osc = ctx.createOscillator();
          const lpf = ctx.createBiquadFilter();
          const g = ctx.createGain();
          osc.type = 'sawtooth';
          osc.detune.value = det;
          osc.frequency.setValueAtTime(baseF, t);
          osc.frequency.exponentialRampToValueAtTime(baseF * 3.4, t + 0.48);
          lpf.type = 'lowpass';
          lpf.frequency.setValueAtTime(320, t);
          lpf.frequency.exponentialRampToValueAtTime(2600, t + 0.48);
          lpf.Q.value = 3.5;
          g.gain.setValueAtTime(0.015, t);
          g.gain.linearRampToValueAtTime(0.18 * vol, t + 0.36);
          g.gain.exponentialRampToValueAtTime(0.001, t + 0.52);
          osc.connect(lpf);
          lpf.connect(g);
          g.connect(out);
          if (rev) g.connect(rev);
          osc.start(t);
          osc.stop(t + 0.54);
        }

        // 层 2：高频跳动电弧噼啪嘶鸣（AM 调制噪声）
        const sparkNoise = this.createNoiseSource(ctx, false);
        const bp = ctx.createBiquadFilter();
        bp.type = 'bandpass';
        bp.frequency.setValueAtTime(2600, t);
        bp.frequency.exponentialRampToValueAtTime(5800, t + 0.45);
        bp.Q.value = 3.0;
        const crackleGain = ctx.createGain();
        crackleGain.gain.setValueAtTime(0.02, t);
        crackleGain.gain.linearRampToValueAtTime(0.24 * vol, t + 0.38);
        crackleGain.gain.exponentialRampToValueAtTime(0.001, t + 0.50);

        const lfo = ctx.createOscillator();
        const lfoG = ctx.createGain();
        lfo.type = 'square';
        lfo.frequency.setValueAtTime(36, t);
        lfoG.gain.setValueAtTime(0.01, t);
        lfoG.gain.linearRampToValueAtTime(0.12 * vol, t + 0.38);
        lfoG.gain.exponentialRampToValueAtTime(0.0005, t + 0.50);
        lfo.connect(lfoG);
        lfoG.connect(crackleGain.gain);

        sparkNoise.connect(bp);
        bp.connect(crackleGain);
        crackleGain.connect(out);
        sparkNoise.start(t, Math.random() * 1.1, 0.52);
        lfo.start(t);
        lfo.stop(t + 0.52);
        break;
      }

      case 'ult_startup': {
        // v4.3 雷电将军式专属起手：反向抽吸真空啸叫 (280→4200Hz 骤停) + 62Hz 低频心跳！
        // （音画抽空 triggerAudioVacuum 统一由 BattleEngine 在 Stage B 精确触发唯一一次“刀落前死寂”，避免双抽）
        if (!this.reserveVoice(0.42, true)) return;
        const shaper = this.createSingleVoiceShaper(ctx);
        shaper.connect(out);

        // 层 1：反向抽吸空气真空啸叫（280Hz -> 4200Hz 极速聚压后戛然而止）
        const suction = this.createNoiseSource(ctx, true);
        const sbp = ctx.createBiquadFilter();
        sbp.type = 'bandpass';
        sbp.frequency.setValueAtTime(280, t);
        sbp.frequency.exponentialRampToValueAtTime(4200, t + 0.24);
        sbp.Q.value = 3.2;
        const sug = ctx.createGain();
        sug.gain.setValueAtTime(0.015, t);
        sug.gain.exponentialRampToValueAtTime(0.44 * vol, t + 0.23);
        sug.gain.exponentialRampToValueAtTime(0.0005, t + 0.265);
        suction.connect(sbp);
        sbp.connect(sug);
        sug.connect(out);
        suction.start(t, Math.random() * 1.1, 0.28);

        // 层 2：62Hz 深沉心跳两连击（窒息压迫感）
        for (const [offset, startF, amp] of [
          [0.0, 62, 0.50],
          [0.16, 68, 0.36],
        ] as const) {
          const st = t + offset;
          const hb = ctx.createOscillator();
          const hbg = ctx.createGain();
          hb.type = 'sine';
          hb.frequency.setValueAtTime(startF, st);
          hb.frequency.exponentialRampToValueAtTime(38, st + 0.13);
          hbg.gain.setValueAtTime(amp * vol, st);
          hbg.gain.exponentialRampToValueAtTime(0.001, st + 0.15);
          hb.connect(hbg);
          hbg.connect(shaper);
          hb.start(st);
          hb.stop(st + 0.16);
        }

        // 层 3：极细拔刀高压电浆刃鸣骤停
        const whine = ctx.createOscillator();
        const wg = ctx.createGain();
        whine.type = 'triangle';
        whine.frequency.setValueAtTime(920, t);
        whine.frequency.exponentialRampToValueAtTime(3200, t + 0.24);
        wg.gain.setValueAtTime(0.008, t);
        wg.gain.linearRampToValueAtTime(0.11 * vol, t + 0.22);
        wg.gain.exponentialRampToValueAtTime(0.0005, t + 0.255);
        whine.connect(wg);
        wg.connect(out);
        if (rev) wg.connect(rev);
        whine.start(t);
        whine.stop(t + 0.27);
        break;
      }

      case 'laser_fire': {
        // v4.3 雷电将军式斩落爆裂：165→24Hz 巨型 Sub Drop + 空间裂帛金属爆鸣 + 音爆空气撕扯长尾
        if (!this.reserveVoice(0.62, true)) return;
        const shaper = this.createSingleVoiceShaper(ctx);
        shaper.connect(out);
        if (rev) shaper.connect(rev);

        // 层 1：165Hz -> 24Hz 巨型胸腔 Sub Drop 重锤
        const sub = ctx.createOscillator();
        const sg = ctx.createGain();
        sub.type = 'sine';
        sub.frequency.setValueAtTime(165, t);
        sub.frequency.exponentialRampToValueAtTime(24, t + 0.50);
        sg.gain.setValueAtTime(0.64 * vol, t);
        sg.gain.exponentialRampToValueAtTime(0.001, t + 0.56);
        sub.connect(sg);
        sg.connect(shaper);
        sub.start(t);
        sub.stop(t + 0.58);

        // 层 2：空间裂帛双失谐锯齿金属撕裂爆鸣 (high-Q 裂空啸坠)
        const ripBp = ctx.createBiquadFilter();
        ripBp.type = 'bandpass';
        ripBp.frequency.setValueAtTime(2850, t);
        ripBp.frequency.exponentialRampToValueAtTime(540, t + 0.36);
        ripBp.Q.value = 4.2;
        const ripGain = ctx.createGain();
        ripGain.gain.setValueAtTime(0.32 * vol, t);
        ripGain.gain.exponentialRampToValueAtTime(0.001, t + 0.40);
        ripBp.connect(ripGain);
        ripGain.connect(shaper);

        for (const [f0, f1] of [
          [740, 128],
          [1135, 192],
        ] as const) {
          const osc = ctx.createOscillator();
          osc.type = 'sawtooth';
          osc.frequency.setValueAtTime(f0, t);
          osc.frequency.exponentialRampToValueAtTime(f1, t + 0.35);
          osc.connect(ripBp);
          osc.start(t);
          osc.stop(t + 0.41);
        }

        // 层 3：音爆撕裂空气冲击波滚雷尾音
        const boom = this.createNoiseSource(ctx, true);
        const lpf = ctx.createBiquadFilter();
        lpf.type = 'lowpass';
        lpf.frequency.setValueAtTime(4800, t);
        lpf.frequency.exponentialRampToValueAtTime(180, t + 0.54);
        lpf.Q.value = 1.6;
        const ng = ctx.createGain();
        ng.gain.setValueAtTime(0.48 * vol, t);
        ng.gain.exponentialRampToValueAtTime(0.001, t + 0.58);
        boom.connect(lpf);
        lpf.connect(ng);
        ng.connect(shaper);
        boom.start(t, Math.random() * 1.1, 0.60);
        break;
      }

      case 'dash_boost': {
        // 雨地蹬地爆发气浪（沉重蹬地低频 + 湿润压缩气浪推进）
        if (!this.reserveVoice(0.22, false)) return;

        // 层 1：钢靴蹬碎楼顶积水/混凝土瞬态重踏
        const stomp = ctx.createOscillator();
        const sg = ctx.createGain();
        stomp.type = 'sine';
        stomp.frequency.setValueAtTime(125, t);
        stomp.frequency.exponentialRampToValueAtTime(42, t + 0.085);
        sg.gain.setValueAtTime(0.32 * vol, t);
        sg.gain.exponentialRampToValueAtTime(0.001, t + 0.10);
        stomp.connect(sg);
        sg.connect(out);
        stomp.start(t);
        stomp.stop(t + 0.11);

        // 层 2：高速压缩空气气浪爆裂
        const air = this.createNoiseSource(ctx, true);
        const bp = ctx.createBiquadFilter();
        bp.type = 'bandpass';
        bp.frequency.setValueAtTime(480, t);
        bp.frequency.exponentialRampToValueAtTime(1950, t + 0.07);
        bp.frequency.exponentialRampToValueAtTime(560, t + 0.19);
        bp.Q.value = 1.2;
        const ag = ctx.createGain();
        ag.gain.setValueAtTime(0.34 * vol, t);
        ag.gain.exponentialRampToValueAtTime(0.001, t + 0.20);
        air.connect(bp);
        bp.connect(ag);
        ag.connect(out);
        air.start(t, Math.random() * 1.3, 0.21);
        break;
      }

      case 'shield_block': {
        // 清脆沉重的双臂铁甲硬架金属铿锵撞击（金铁交鸣 + 沉重格挡震动）
        if (!this.reserveVoice(0.28, true)) return;

        // 层 1：格挡臂甲硬架低频冲击
        const thud = ctx.createOscillator();
        const tg = ctx.createGain();
        thud.type = 'sine';
        thud.frequency.setValueAtTime(132, t);
        thud.frequency.exponentialRampToValueAtTime(48, t + 0.11);
        tg.gain.setValueAtTime(0.36 * vol, t);
        tg.gain.exponentialRampToValueAtTime(0.001, t + 0.13);
        thud.connect(tg);
        tg.connect(out);
        thud.start(t);
        thud.stop(t + 0.14);

        // 层 2：双臂锻钢铿锵 FM 金属撞击声
        const car = ctx.createOscillator();
        const mod = ctx.createOscillator();
        const modG = ctx.createGain();
        const bp = ctx.createBiquadFilter();
        const mg = ctx.createGain();
        car.type = 'triangle';
        car.frequency.setValueAtTime(840, t);
        car.frequency.exponentialRampToValueAtTime(620, t + 0.22);
        mod.frequency.setValueAtTime(2180, t);
        modG.gain.setValueAtTime(1150, t);
        modG.gain.exponentialRampToValueAtTime(45, t + 0.14);
        bp.type = 'bandpass';
        bp.frequency.setValueAtTime(1950, t);
        bp.Q.value = 4.6;
        mg.gain.setValueAtTime(0.36 * vol, t);
        mg.gain.exponentialRampToValueAtTime(0.001, t + 0.24);
        mod.connect(modG);
        modG.connect(car.frequency);
        car.connect(bp);
        bp.connect(mg);
        mg.connect(out);
        if (rev) mg.connect(rev);
        mod.start(t);
        car.start(t);
        mod.stop(t + 0.25);
        car.stop(t + 0.25);

        // 层 3：火花迸溅高频金属擦响
        const hiss = this.createNoiseSource(ctx, false);
        const hp = ctx.createBiquadFilter();
        hp.type = 'highpass';
        hp.frequency.setValueAtTime(4400, t);
        const hg = ctx.createGain();
        hg.gain.setValueAtTime(0.18 * vol, t);
        hg.gain.exponentialRampToValueAtTime(0.001, t + 0.08);
        hiss.connect(hp);
        hp.connect(hg);
        hg.connect(out);
        hiss.start(t, Math.random() * 1.4, 0.09);
        break;
      }

      case 'perfect_parry': {
        // 终极金铁交鸣：清冽高亮锻钢共鸣 + 铁砧重敲瞬态 + 低频音爆震开！
        if (!this.reserveVoice(0.68, true)) return;

        // 层 1：高亮锻钢金铁交鸣泛音列
        for (const [f, amp] of [
          [1046.5, 0.26],
          [1618.0, 0.22],
          [2489.0, 0.18],
        ] as const) {
          const osc = ctx.createOscillator();
          const g = ctx.createGain();
          osc.type = 'triangle';
          osc.frequency.setValueAtTime(f, t);
          g.gain.setValueAtTime(amp * vol, t);
          g.gain.exponentialRampToValueAtTime(0.0008, t + 0.58);
          osc.connect(g);
          g.connect(out);
          if (rev) g.connect(rev);
          osc.start(t);
          osc.stop(t + 0.60);
        }

        // 层 2：铁拳硬撞瞬态高 Q 金属炸响
        const car = ctx.createOscillator();
        const mod = ctx.createOscillator();
        const modG = ctx.createGain();
        const cg = ctx.createGain();
        car.type = 'sine';
        car.frequency.setValueAtTime(1420, t);
        mod.frequency.setValueAtTime(3460, t);
        modG.gain.setValueAtTime(1600, t);
        modG.gain.exponentialRampToValueAtTime(40, t + 0.15);
        cg.gain.setValueAtTime(0.32 * vol, t);
        cg.gain.exponentialRampToValueAtTime(0.001, t + 0.22);
        mod.connect(modG);
        modG.connect(car.frequency);
        car.connect(cg);
        cg.connect(out);
        if (rev) cg.connect(rev);
        mod.start(t);
        car.start(t);
        mod.stop(t + 0.24);
        car.stop(t + 0.24);

        // 层 3：双拳震开低频空气反吸音爆
        const sub = ctx.createOscillator();
        const sg = ctx.createGain();
        sub.type = 'sine';
        sub.frequency.setValueAtTime(86, t);
        sub.frequency.exponentialRampToValueAtTime(168, t + 0.06);
        sub.frequency.exponentialRampToValueAtTime(34, t + 0.28);
        sg.gain.setValueAtTime(0.46 * vol, t);
        sg.gain.exponentialRampToValueAtTime(0.001, t + 0.32);
        sub.connect(sg);
        sg.connect(out);
        sub.start(t);
        sub.stop(t + 0.34);
        break;
      }

      case 'guard_break': {
        // v4.3 破盾 + 错峰 0/35/85ms 厚钢板折断脆响群
        if (!this.reserveVoice(0.58, true)) return;
        const shaper = this.createSingleVoiceShaper(ctx);
        shaper.connect(out);

        // 错峰三连装甲板撕裂折断脆响 (0ms / 35ms / 85ms)
        for (const [offset, cf, bpF, amp] of [
          [0.0, 620, 2600, 0.34],
          [0.035, 890, 3400, 0.28],
          [0.085, 510, 2100, 0.25],
        ] as const) {
          const st = t + offset;
          const snap = this.createNoiseSource(ctx, false);
          const sbp = ctx.createBiquadFilter();
          sbp.type = 'bandpass';
          sbp.frequency.setValueAtTime(bpF, st);
          sbp.Q.value = 2.8;
          const sng = ctx.createGain();
          sng.gain.setValueAtTime(amp * vol, st);
          sng.gain.exponentialRampToValueAtTime(0.001, st + 0.085);
          snap.connect(sbp);
          sbp.connect(sng);
          sng.connect(out);
          if (rev) sng.connect(rev);
          snap.start(st, Math.random() * 1.2, 0.095);

          const plate = ctx.createOscillator();
          const pg = ctx.createGain();
          plate.type = 'square';
          plate.frequency.setValueAtTime(cf, st);
          plate.frequency.exponentialRampToValueAtTime(cf * 0.42, st + 0.09);
          pg.gain.setValueAtTime(amp * 0.65 * vol, st);
          pg.gain.exponentialRampToValueAtTime(0.001, st + 0.11);
          plate.connect(pg);
          pg.connect(shaper);
          plate.start(st);
          plate.stop(st + 0.12);
        }

        const osc = ctx.createOscillator();
        const og = ctx.createGain();
        osc.type = 'sawtooth';
        osc.frequency.setValueAtTime(340, t);
        osc.frequency.exponentialRampToValueAtTime(44, t + 0.46);
        og.gain.setValueAtTime(0.40 * vol, t);
        og.gain.exponentialRampToValueAtTime(0.001, t + 0.52);
        osc.connect(og);
        og.connect(shaper);
        osc.start(t);
        osc.stop(t + 0.54);
        break;
      }

      case 'core_shatter': {
        // v4.3 核心碎裂：胸甲崩裂 Sub 轰鸣 + 0/35/85ms 装甲折断金属裂群
        if (!this.reserveVoice(0.78, true)) return;
        const shaper = this.createSingleVoiceShaper(ctx);
        shaper.connect(out);
        if (rev) shaper.connect(rev);

        const boom = ctx.createOscillator();
        const bg = ctx.createGain();
        boom.type = 'sine';
        boom.frequency.setValueAtTime(155, t);
        boom.frequency.exponentialRampToValueAtTime(24, t + 0.68);
        bg.gain.setValueAtTime(0.60 * vol, t);
        bg.gain.exponentialRampToValueAtTime(0.001, t + 0.72);
        boom.connect(bg);
        bg.connect(shaper);
        boom.start(t);
        boom.stop(t + 0.74);

        // 0/35/85ms 错峰厚装甲板折断脆响群
        for (const [offset, fStart, bpF, amp] of [
          [0.0, 960, 2900, 0.32],
          [0.035, 1340, 3800, 0.28],
          [0.085, 720, 2200, 0.26],
        ] as const) {
          const st = t + offset;
          const crack = this.createNoiseSource(ctx, false);
          const cbp = ctx.createBiquadFilter();
          cbp.type = 'bandpass';
          cbp.frequency.setValueAtTime(bpF, st);
          cbp.Q.value = 3.2;
          const cg = ctx.createGain();
          cg.gain.setValueAtTime(amp * vol, st);
          cg.gain.exponentialRampToValueAtTime(0.001, st + 0.10);
          crack.connect(cbp);
          cbp.connect(cg);
          cg.connect(out);
          if (rev) cg.connect(rev);
          crack.start(st, Math.random() * 1.2, 0.11);

          const shard = ctx.createOscillator();
          const sg = ctx.createGain();
          shard.type = 'triangle';
          shard.frequency.setValueAtTime(fStart, st);
          shard.frequency.exponentialRampToValueAtTime(fStart * 0.55, st + 0.14);
          sg.gain.setValueAtTime(amp * 0.75 * vol, st);
          sg.gain.exponentialRampToValueAtTime(0.001, st + 0.16);
          shard.connect(sg);
          sg.connect(shaper);
          shard.start(st);
          shard.stop(st + 0.17);
        }
        break;
      }

      case 'node_spawn':
      case 'node_captured': {
        if (!this.reserveVoice(0.55, true)) return;
        const notes = name === 'node_spawn' ? [293.66, 440.0, 587.33] : [440.0, 587.33, 880.0];
        notes.forEach((f, idx) => {
          const st = t + idx * 0.065;
          const osc = ctx.createOscillator();
          const g = ctx.createGain();
          osc.type = 'triangle';
          osc.frequency.setValueAtTime(f, st);
          g.gain.setValueAtTime(0.18 * vol, st);
          g.gain.exponentialRampToValueAtTime(0.001, st + 0.34);
          osc.connect(g);
          g.connect(out);
          if (rev) g.connect(rev);
          osc.start(st);
          osc.stop(st + 0.36);
        });
        break;
      }

      case 'overdrive': {
        // 终局过载深沉工业战号 + 低频轰鸣拉满
        if (!this.reserveVoice(0.75, true)) return;
        const shaper = this.createSingleVoiceShaper(ctx);
        shaper.connect(out);
        if (rev) shaper.connect(rev);

        for (const baseF of [82.41, 123.47, 164.81]) {
          const osc = ctx.createOscillator();
          const lpf = ctx.createBiquadFilter();
          const g = ctx.createGain();
          osc.type = 'sawtooth';
          osc.frequency.setValueAtTime(baseF, t);
          osc.frequency.exponentialRampToValueAtTime(baseF * 1.12, t + 0.55);
          lpf.type = 'lowpass';
          lpf.frequency.setValueAtTime(420, t);
          lpf.frequency.exponentialRampToValueAtTime(1650, t + 0.45);
          g.gain.setValueAtTime(0.02, t);
          g.gain.linearRampToValueAtTime(0.16 * vol, t + 0.16);
          g.gain.exponentialRampToValueAtTime(0.001, t + 0.70);
          osc.connect(lpf);
          lpf.connect(g);
          g.connect(shaper);
          osc.start(t);
          osc.stop(t + 0.72);
        }
        break;
      }

      case 'wall_impact': {
        // 重摔砸碎混凝土楼顶 + 金属靴底摩擦水泥犁地嘶鸣！
        if (!this.reserveVoice(0.32, true)) return;
        const shaper = this.createSingleVoiceShaper(ctx);
        shaper.connect(out);

        // 层 1：沉重混凝土砸地 Sub 重响
        const slam = ctx.createOscillator();
        const sg = ctx.createGain();
        slam.type = 'sine';
        slam.frequency.setValueAtTime(112, t);
        slam.frequency.exponentialRampToValueAtTime(30, t + 0.22);
        sg.gain.setValueAtTime(0.52 * vol, t);
        sg.gain.exponentialRampToValueAtTime(0.001, t + 0.25);
        slam.connect(sg);
        sg.connect(shaper);
        slam.start(t);
        slam.stop(t + 0.26);

        // 层 2：金属靴底硬刮混凝土犁地嘶鸣 (双共振尖锐金属刮擦)
        const scrape = this.createNoiseSource(ctx, false);
        const bp1 = ctx.createBiquadFilter();
        bp1.type = 'bandpass';
        bp1.frequency.setValueAtTime(1550, t);
        bp1.frequency.exponentialRampToValueAtTime(760, t + 0.27);
        bp1.Q.value = 5.2;

        const bp2 = ctx.createBiquadFilter();
        bp2.type = 'bandpass';
        bp2.frequency.setValueAtTime(3100, t);
        bp2.frequency.exponentialRampToValueAtTime(1480, t + 0.27);
        bp2.Q.value = 4.4;

        const scg = ctx.createGain();
        scg.gain.setValueAtTime(0.30 * vol, t);
        scg.gain.exponentialRampToValueAtTime(0.001, t + 0.29);

        scrape.connect(bp1);
        scrape.connect(bp2);
        bp1.connect(scg);
        bp2.connect(scg);
        scg.connect(out);
        if (rev) scg.connect(rev);
        scrape.start(t, Math.random() * 1.1, 0.30);
        break;
      }

      case 'ko_explosion': {
        // v4.3 终结超音速音爆重锤 (165→24Hz 巨型 Sub Drop + 空间裂帛金属爆鸣 + 滚雷冲击波)
        if (!this.reserveVoice(1.38, true)) return;
        const shaper = this.createSingleVoiceShaper(ctx);
        shaper.connect(out);
        if (rev) shaper.connect(rev);

        // 三段连环巨型 Sub-Bass Drop（首击 165Hz -> 24Hz 贯穿胸腔！）
        for (const [offset, startF, amp] of [
          [0.0, 165, 0.62],
          [0.16, 118, 0.50],
          [0.36, 92, 0.42],
        ] as const) {
          const st = t + offset;
          const sub = ctx.createOscillator();
          const sg = ctx.createGain();
          sub.type = 'sine';
          sub.frequency.setValueAtTime(startF, st);
          sub.frequency.exponentialRampToValueAtTime(24, st + 0.74);
          sg.gain.setValueAtTime(amp * vol, st);
          sg.gain.exponentialRampToValueAtTime(0.001, st + 0.78);
          sub.connect(sg);
          sg.connect(shaper);
          sub.start(st);
          sub.stop(st + 0.80);
        }

        // 空间裂帛 + 重铁崩裂金属爆鸣
        const ripBp = ctx.createBiquadFilter();
        ripBp.type = 'bandpass';
        ripBp.frequency.setValueAtTime(2600, t);
        ripBp.frequency.exponentialRampToValueAtTime(420, t + 0.48);
        ripBp.Q.value = 3.8;
        const ripG = ctx.createGain();
        ripG.gain.setValueAtTime(0.36 * vol, t);
        ripG.gain.exponentialRampToValueAtTime(0.001, t + 0.52);
        ripBp.connect(ripG);
        ripG.connect(shaper);

        const car = ctx.createOscillator();
        const mod = ctx.createOscillator();
        const modG = ctx.createGain();
        car.type = 'sawtooth';
        car.frequency.setValueAtTime(640, t);
        car.frequency.exponentialRampToValueAtTime(84, t + 0.46);
        mod.frequency.setValueAtTime(1480, t);
        modG.gain.setValueAtTime(1450, t);
        modG.gain.exponentialRampToValueAtTime(30, t + 0.38);
        mod.connect(modG);
        modG.connect(car.frequency);
        car.connect(ripBp);
        mod.start(t);
        car.start(t);
        mod.stop(t + 0.52);
        car.stop(t + 0.52);

        // 撕裂空气冲击波滚雷噪声
        const n = this.createNoiseSource(ctx, true);
        const lpf = ctx.createBiquadFilter();
        lpf.type = 'lowpass';
        lpf.frequency.setValueAtTime(4000, t);
        lpf.frequency.exponentialRampToValueAtTime(140, t + 1.22);
        const ng = ctx.createGain();
        ng.gain.setValueAtTime(0.48 * vol, t);
        ng.gain.exponentialRampToValueAtTime(0.001, t + 1.28);
        n.connect(lpf);
        lpf.connect(ng);
        ng.connect(shaper);
        n.start(t, Math.random() * 0.5, 1.30);
        break;
      }

      case 'ui_click': {
        if (!this.reserveVoice(0.08, false)) return;
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(1320, t);
        osc.frequency.exponentialRampToValueAtTime(780, t + 0.048);
        g.gain.setValueAtTime(0.14 * vol, t);
        g.gain.exponentialRampToValueAtTime(0.001, t + 0.055);
        osc.connect(g);
        g.connect(out);
        osc.start(t);
        osc.stop(t + 0.06);
        break;
      }

      case 'plasma_whip': {
        // valkyrie 专属：高压电弧鞭裂 + 离子脆响 (180ms, gain 0.42)
        if (!this.reserveVoice(0.20, false)) return;

        const bus = ctx.createGain();
        bus.gain.setValueAtTime(0.42 * vol, t);

        const highShelf = ctx.createBiquadFilter();
        highShelf.type = 'highshelf';
        highShelf.frequency.setValueAtTime(4000, t);
        highShelf.gain.setValueAtTime(4, t);
        bus.connect(highShelf);
        highShelf.connect(out);

        // 层 1：双失谐锯齿波 (+14¢) 经 BP 2.8kHz -> 650Hz (Q=3.2) 极速电鞭扫坠
        const whipBp = ctx.createBiquadFilter();
        whipBp.type = 'bandpass';
        whipBp.frequency.setValueAtTime(2800, t);
        whipBp.frequency.exponentialRampToValueAtTime(650, t + 0.165);
        whipBp.Q.value = 3.2;

        const sawGain = ctx.createGain();
        sawGain.gain.setValueAtTime(0.0005, t);
        sawGain.gain.linearRampToValueAtTime(0.46, t + 0.006);
        sawGain.gain.exponentialRampToValueAtTime(0.0008, t + 0.168);

        whipBp.connect(sawGain);
        sawGain.connect(bus);

        for (const detuneCents of [0, 14]) {
          const saw = ctx.createOscillator();
          saw.type = 'sawtooth';
          saw.detune.value = detuneCents;
          saw.frequency.setValueAtTime(1600, t);
          saw.frequency.exponentialRampToValueAtTime(240, t + 0.095);
          saw.connect(whipBp);
          saw.start(t);
          saw.stop(t + 0.18);
        }

        // 层 2：FM 正弦载波 (mod 3.1x) 高压电离瞬态脆响
        const carrier = ctx.createOscillator();
        const mod = ctx.createOscillator();
        const modGain = ctx.createGain();
        const fmGain = ctx.createGain();

        carrier.type = 'sine';
        carrier.frequency.setValueAtTime(1600, t);
        carrier.frequency.exponentialRampToValueAtTime(240, t + 0.095);

        mod.type = 'sine';
        mod.frequency.setValueAtTime(1600 * 3.1, t);
        mod.frequency.exponentialRampToValueAtTime(240 * 3.1, t + 0.095);

        modGain.gain.setValueAtTime(2320, t);
        modGain.gain.exponentialRampToValueAtTime(35, t + 0.095);

        fmGain.gain.setValueAtTime(0.0005, t);
        fmGain.gain.linearRampToValueAtTime(0.34, t + 0.004);
        fmGain.gain.exponentialRampToValueAtTime(0.0008, t + 0.155);

        mod.connect(modGain);
        modGain.connect(carrier.frequency);
        carrier.connect(fmGain);
        fmGain.connect(bus);
        if (rev) highShelf.connect(rev);
        mod.start(t);
        carrier.start(t);
        mod.stop(t + 0.18);
        carrier.stop(t + 0.18);

        // 层 3：短促白噪声高压电弧裂帛
        const crack = this.createNoiseSource(ctx, false);
        const crackBp = ctx.createBiquadFilter();
        crackBp.type = 'bandpass';
        crackBp.frequency.setValueAtTime(3400, t);
        crackBp.frequency.exponentialRampToValueAtTime(820, t + 0.072);
        crackBp.Q.value = 1.8;

        const crackGain = ctx.createGain();
        crackGain.gain.setValueAtTime(0.46, t);
        crackGain.gain.exponentialRampToValueAtTime(0.0008, t + 0.068);

        crack.connect(crackBp);
        crackBp.connect(crackGain);
        crackGain.connect(bus);
        crack.start(t, Math.random() * 1.4, 0.078);
        break;
      }

      case 'blade_slash': {
        // ronin/phantom 专属：利刃破空斩切 + 高频钢吟 (210ms, gain 0.38)
        if (!this.reserveVoice(0.23, false)) return;

        const bus = ctx.createGain();
        bus.gain.setValueAtTime(0.38 * vol, t);
        bus.connect(out);
        if (rev) bus.connect(rev);

        // 层 1：粉红/白噪声混合刀风扫频 (BP 5.8kHz -> 1.9kHz, Q=4.8)
        const sliceBp = ctx.createBiquadFilter();
        sliceBp.type = 'bandpass';
        sliceBp.frequency.setValueAtTime(5800, t);
        sliceBp.frequency.exponentialRampToValueAtTime(1900, t + 0.16);
        sliceBp.Q.value = 4.8;

        const sliceEnv = ctx.createGain();
        sliceEnv.gain.setValueAtTime(0.0005, t);
        sliceEnv.gain.linearRampToValueAtTime(0.62, t + 0.012);
        sliceEnv.gain.exponentialRampToValueAtTime(0.0008, t + 0.175);

        sliceBp.connect(sliceEnv);
        sliceEnv.connect(bus);

        const pinkSlice = this.createNoiseSource(ctx, true);
        const pinkMix = ctx.createGain();
        pinkMix.gain.setValueAtTime(0.42, t);
        pinkSlice.connect(pinkMix);
        pinkMix.connect(sliceBp);
        pinkSlice.start(t, Math.random() * 1.2, 0.185);

        const whiteSlice = this.createNoiseSource(ctx, false);
        const whiteMix = ctx.createGain();
        whiteMix.gain.setValueAtTime(0.58, t);
        whiteSlice.connect(whiteMix);
        whiteMix.connect(sliceBp);
        whiteSlice.start(t, Math.random() * 1.2, 0.185);

        // 层 2：高频金属 FM 对 (非谐波比 2.76) + 钢吟 3.4kHz/5.1kHz，统一经 HP 1.2kHz
        const chimeHp = ctx.createBiquadFilter();
        chimeHp.type = 'highpass';
        chimeHp.frequency.setValueAtTime(1200, t);
        chimeHp.Q.value = 0.707;
        chimeHp.connect(bus);

        const car = ctx.createOscillator();
        const mod = ctx.createOscillator();
        const modG = ctx.createGain();
        const fmEnv = ctx.createGain();

        car.type = 'sine';
        car.frequency.setValueAtTime(2150, t);
        car.frequency.exponentialRampToValueAtTime(1820, t + 0.18);

        mod.type = 'sine';
        mod.frequency.setValueAtTime(2150 * 2.76, t);
        mod.frequency.exponentialRampToValueAtTime(1820 * 2.76, t + 0.18);

        modG.gain.setValueAtTime(1650, t);
        modG.gain.exponentialRampToValueAtTime(40, t + 0.12);

        fmEnv.gain.setValueAtTime(0.0005, t);
        fmEnv.gain.linearRampToValueAtTime(0.26, t + 0.004);
        fmEnv.gain.exponentialRampToValueAtTime(0.0008, t + 0.205);

        mod.connect(modG);
        modG.connect(car.frequency);
        car.connect(fmEnv);
        fmEnv.connect(chimeHp);
        mod.start(t);
        car.start(t);
        mod.stop(t + 0.21);
        car.stop(t + 0.21);

        // 层 3：清冽刀锋余振钢吟 (3.4kHz + 5.1kHz)
        for (const [freq, amp, tail] of [
          [3400, 0.18, 0.208],
          [5100, 0.12, 0.19],
        ] as const) {
          const ring = ctx.createOscillator();
          const rg = ctx.createGain();
          ring.type = 'sine';
          ring.frequency.setValueAtTime(freq, t);
          rg.gain.setValueAtTime(0.0005, t);
          rg.gain.linearRampToValueAtTime(amp, t + 0.004);
          rg.gain.exponentialRampToValueAtTime(0.0008, t + tail);
          ring.connect(rg);
          rg.connect(chimeHp);
          ring.start(t);
          ring.stop(t + 0.21);
        }
        break;
      }

      case 'blade_parry': {
        // ronin 防守/反击专属：百炼钢长刀鸣响格挡 (420ms, gain 0.46)
        if (!this.reserveVoice(0.45, true)) return;

        const bus = ctx.createGain();
        bus.gain.setValueAtTime(0.46 * vol, t);

        const hp = ctx.createBiquadFilter();
        hp.type = 'highpass';
        hp.frequency.setValueAtTime(900, t);
        hp.Q.value = 0.707;

        const peak = ctx.createBiquadFilter();
        peak.type = 'peaking';
        peak.frequency.setValueAtTime(2900, t);
        peak.Q.value = 7;
        peak.gain.setValueAtTime(5.5, t);

        bus.connect(hp);
        hp.connect(peak);
        peak.connect(out);
        if (rev) peak.connect(rev);

        // 层 1：3 个非谐波泛音分音 (1.0 / 2.41 / 3.89 × 1.18kHz)
        const baseFreq = 1180;
        for (const [ratio, type, amp, tail] of [
          [1.0, 'triangle', 0.44, 0.418],
          [2.41, 'sine', 0.16, 0.36],
          [3.89, 'triangle', 0.22, 0.27],
        ] as const) {
          const osc = ctx.createOscillator();
          const g = ctx.createGain();
          osc.type = type;
          osc.frequency.setValueAtTime(baseFreq * ratio, t);
          g.gain.setValueAtTime(0.0005, t);
          g.gain.linearRampToValueAtTime(amp, t + 0.002);
          g.gain.exponentialRampToValueAtTime(0.0008, t + tail);
          osc.connect(g);
          g.connect(bus);
          osc.start(t);
          osc.stop(t + 0.422);
        }

        // 层 2：12ms 极短白噪声金铁脆碰瞬态 Click
        const click = this.createNoiseSource(ctx, false);
        const cg = ctx.createGain();
        cg.gain.setValueAtTime(0.55, t);
        cg.gain.exponentialRampToValueAtTime(0.0008, t + 0.012);
        click.connect(cg);
        cg.connect(bus);
        click.start(t, Math.random() * 1.4, 0.015);
        break;
      }

      case 'piston_slam': {
        // titan 专属：高压液压泄气嘶鸣 + 重型打桩机铁砧轰击 (340ms, gain 0.58)
        if (!this.reserveVoice(0.36, true)) return;

        const bus = ctx.createGain();
        bus.gain.setValueAtTime(0.58 * vol, t);
        bus.connect(out);
        if (rev) bus.connect(rev);

        // 预击 55ms 高压液压泄气嘶鸣 (BP 4.2kHz)
        const hitT = t + 0.055;
        const hiss = this.createNoiseSource(ctx, false);
        const hissBp = ctx.createBiquadFilter();
        hissBp.type = 'bandpass';
        hissBp.frequency.setValueAtTime(4200, t);
        hissBp.Q.value = 2.6;
        const hissGain = ctx.createGain();
        hissGain.gain.setValueAtTime(0.0005, t);
        hissGain.gain.linearRampToValueAtTime(0.34, t + 0.012);
        hissGain.gain.exponentialRampToValueAtTime(0.0008, hitT);
        hiss.connect(hissBp);
        hissBp.connect(hissGain);
        hissGain.connect(bus);
        hiss.start(t, Math.random() * 1.4, 0.06);

        // 低通扫频总线 (1.1kHz -> 160Hz) 承载沉重打桩冲击
        const boomLp = ctx.createBiquadFilter();
        boomLp.type = 'lowpass';
        boomLp.frequency.setValueAtTime(1100, hitT);
        boomLp.frequency.exponentialRampToValueAtTime(160, t + 0.335);
        boomLp.Q.value = 1.4;
        boomLp.connect(bus);

        // 层 1：Sub 正弦重锤急坠 (195Hz -> 36Hz / 220ms)
        const sub = ctx.createOscillator();
        const sg = ctx.createGain();
        sub.type = 'sine';
        sub.frequency.setValueAtTime(195, hitT);
        sub.frequency.exponentialRampToValueAtTime(36, hitT + 0.22);
        sg.gain.setValueAtTime(0.0005, hitT);
        sg.gain.linearRampToValueAtTime(0.52, hitT + 0.006);
        sg.gain.exponentialRampToValueAtTime(0.0008, t + 0.335);
        sub.connect(sg);
        sg.connect(boomLp);
        sub.start(hitT);
        sub.stop(t + 0.342);

        // 层 2：轻度软过载方波拳劲 (复用 softDriveCurve)
        const shaper = this.createSingleVoiceShaper(ctx);
        const punch = ctx.createOscillator();
        const pg = ctx.createGain();
        punch.type = 'square';
        punch.frequency.setValueAtTime(170, hitT);
        punch.frequency.exponentialRampToValueAtTime(58, hitT + 0.12);
        pg.gain.setValueAtTime(0.0005, hitT);
        pg.gain.linearRampToValueAtTime(0.28, hitT + 0.004);
        pg.gain.exponentialRampToValueAtTime(0.0008, hitT + 0.14);
        punch.connect(pg);
        pg.connect(shaper);
        shaper.connect(boomLp);
        punch.start(hitT);
        punch.stop(hitT + 0.15);

        // 层 3：铁砧金属余响 (820Hz / 1490Hz)
        for (const [freq, amp, tail] of [
          [820, 0.16, 0.28],
          [1490, 0.12, 0.24],
        ] as const) {
          const anvil = ctx.createOscillator();
          const ag = ctx.createGain();
          anvil.type = 'triangle';
          anvil.frequency.setValueAtTime(freq, hitT);
          ag.gain.setValueAtTime(0.0005, hitT);
          ag.gain.linearRampToValueAtTime(amp, hitT + 0.003);
          ag.gain.exponentialRampToValueAtTime(0.0008, hitT + tail);
          anvil.connect(ag);
          ag.connect(bus);
          anvil.start(hitT);
          anvil.stop(t + 0.342);
        }
        break;
      }

      case 'magma_quake': {
        // titan 震击/大招专属：熔岩板块地壳轰鸣 + 玄武岩碎裂爆响 (560ms / intensity>=0.9 时 920ms, gain 0.62)
        const totalDur = intensity >= 0.9 ? 0.92 : 0.56;
        if (!this.reserveVoice(totalDur + 0.05, true)) return;

        const bus = ctx.createGain();
        bus.gain.setValueAtTime(0.62 * vol, t);
        bus.connect(out);
        if (rev) bus.connect(rev);

        // 层 1：低频震动总线 LP 220Hz (Q=1.6)
        const rumbleLp = ctx.createBiquadFilter();
        rumbleLp.type = 'lowpass';
        rumbleLp.frequency.setValueAtTime(220, t);
        rumbleLp.Q.value = 1.6;
        rumbleLp.connect(bus);

        // 双层板块 Sub 正弦低频滚雷 (72Hz -> 28Hz)
        const sub1 = ctx.createOscillator();
        const s1g = ctx.createGain();
        sub1.type = 'sine';
        sub1.frequency.setValueAtTime(72, t);
        sub1.frequency.exponentialRampToValueAtTime(28, t + totalDur * 0.92);
        s1g.gain.setValueAtTime(0.0005, t);
        s1g.gain.linearRampToValueAtTime(0.52, t + 0.035);
        s1g.gain.exponentialRampToValueAtTime(0.0008, t + totalDur - 0.01);
        sub1.connect(s1g);
        s1g.connect(rumbleLp);
        sub1.start(t);
        sub1.stop(t + totalDur);

        const sub2 = ctx.createOscillator();
        const s2g = ctx.createGain();
        sub2.type = 'sine';
        sub2.frequency.setValueAtTime(54, t + 0.04);
        sub2.frequency.exponentialRampToValueAtTime(24, t + totalDur * 0.95);
        s2g.gain.setValueAtTime(0.0005, t);
        s2g.gain.linearRampToValueAtTime(0.28, t + 0.11);
        s2g.gain.exponentialRampToValueAtTime(0.0008, t + totalDur - 0.01);
        sub2.connect(s2g);
        s2g.connect(rumbleLp);
        sub2.start(t + 0.04);
        sub2.stop(t + totalDur);

        // 低通粉红/褐噪声熔岩暗涌（复用 pinkNoiseBuffer）
        const rumbleNoise = this.createNoiseSource(ctx, true);
        const rng = ctx.createGain();
        rng.gain.setValueAtTime(0.0005, t);
        rng.gain.linearRampToValueAtTime(0.42, t + 0.03);
        rng.gain.exponentialRampToValueAtTime(0.0008, t + totalDur - 0.01);
        rumbleNoise.connect(rng);
        rng.connect(rumbleLp);
        rumbleNoise.start(t, Math.random() * 0.8, totalDur);

        // 层 2：8–12 颗错峰玄武岩碎裂微脉冲颗粒 (BP 1.4kHz)
        const crackleBp = ctx.createBiquadFilter();
        crackleBp.type = 'bandpass';
        crackleBp.frequency.setValueAtTime(1400, t);
        crackleBp.Q.value = 2.4;
        crackleBp.connect(bus);

        const popCount = intensity >= 0.9 ? 12 : 9;
        for (let i = 0; i < popCount; i++) {
          const offset = Math.min(
            totalDur - 0.04,
            (i / popCount) * (totalDur * 0.8) + Math.random() * 0.032,
          );
          const popStart = t + offset;
          const popDur = 0.016 + Math.random() * 0.018;
          const popAmp = (0.28 + Math.random() * 0.24) * (1 - (offset / totalDur) * 0.45);

          const pop = this.createNoiseSource(ctx, false);
          const pg = ctx.createGain();
          pg.gain.setValueAtTime(popAmp, popStart);
          pg.gain.exponentialRampToValueAtTime(0.0008, popStart + popDur);
          pop.connect(pg);
          pg.connect(crackleBp);
          pop.start(popStart, Math.random() * 1.4, popDur + 0.004);
        }
        break;
      }

      case 'blink_zip': {
        // phantom 专属：超音速相位瞬移 Zip + 干脆数字切声 (95ms 疾掠 + 50ms 尾音, gain 0.40)
        if (!this.reserveVoice(0.165, false)) return;

        const bus = ctx.createGain();
        bus.gain.setValueAtTime(0.40 * vol, t);
        bus.connect(out);

        // 陡峭带通扫频 380Hz -> 6.2kHz -> 1.1kHz (Q=5.0)
        const zipBp = ctx.createBiquadFilter();
        zipBp.type = 'bandpass';
        zipBp.Q.value = 5.0;
        zipBp.frequency.setValueAtTime(380, t);
        zipBp.frequency.exponentialRampToValueAtTime(6200, t + 0.095);
        zipBp.frequency.exponentialRampToValueAtTime(1100, t + 0.145);
        zipBp.connect(bus);

        // 层 1：高速扫频正弦/三角波相位啁啾
        const chirpEnv = ctx.createGain();
        chirpEnv.gain.setValueAtTime(0.0008, t);
        chirpEnv.gain.linearRampToValueAtTime(0.56, t + 0.015);
        chirpEnv.gain.linearRampToValueAtTime(0.62, t + 0.09);
        chirpEnv.gain.exponentialRampToValueAtTime(0.0008, t + 0.145);
        chirpEnv.connect(zipBp);

        const chirpSin = ctx.createOscillator();
        chirpSin.type = 'sine';
        chirpSin.frequency.setValueAtTime(320, t);
        chirpSin.frequency.exponentialRampToValueAtTime(5400, t + 0.095);
        chirpSin.frequency.exponentialRampToValueAtTime(920, t + 0.145);
        chirpSin.connect(chirpEnv);
        chirpSin.start(t);
        chirpSin.stop(t + 0.148);

        const chirpTri = ctx.createOscillator();
        const triScale = ctx.createGain();
        triScale.gain.setValueAtTime(0.4, t);
        chirpTri.type = 'triangle';
        chirpTri.frequency.setValueAtTime(640, t);
        chirpTri.frequency.exponentialRampToValueAtTime(3100, t + 0.095);
        chirpTri.frequency.exponentialRampToValueAtTime(1450, t + 0.145);
        chirpTri.connect(triScale);
        triScale.connect(chirpEnv);
        chirpTri.start(t);
        chirpTri.stop(t + 0.148);

        // 层 2：短促干脆白噪声切裂脉冲
        const burst = this.createNoiseSource(ctx, false);
        const bg = ctx.createGain();
        bg.gain.setValueAtTime(0.0008, t);
        bg.gain.linearRampToValueAtTime(0.55, t + 0.008);
        bg.gain.exponentialRampToValueAtTime(0.0008, t + 0.138);
        burst.connect(bg);
        bg.connect(zipBp);
        burst.start(t, Math.random() * 1.4, 0.145);
        break;
      }
    }
  }

  /**
   * 爆拳能量刚抵达 100% 时的极轻就绪提示音（0.12s，约 -14dB，仅播放 1 次绝不噪耳）
   */
  public playUltReadyChime(): void {
    const ctx = this.ensureContext();
    if (!ctx || !this.sfxGain || this.muted || ctx.state !== 'running') return;
    if (!this.reserveVoice(0.14, false)) return;

    const t = ctx.currentTime;
    const out = this.sfxGain;
    // -14dB 轻量双泛音清脆微鸣，仅 0.12s
    const freqs: readonly [number, number][] = [
      [1174.66, 0.12], // D6
      [1760.0, 0.065], // A6 纯五度泛音
    ];
    for (const [freq, peak] of freqs) {
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, t);
      g.gain.setValueAtTime(0.0005, t);
      g.gain.linearRampToValueAtTime(peak, t + 0.012);
      g.gain.exponentialRampToValueAtTime(0.0005, t + 0.12);
      osc.connect(g);
      g.connect(out);
      osc.start(t);
      osc.stop(t + 0.128);
    }
  }

  /**
   * 0.40s 必杀释放前轻沉低频蓄气升频音（按 MatchSlot | string 隔离，支持镜像战且支持随时干净取消）
   */
  public startUltTelegraphCharge(slot: MatchSlot | string, durationSec = 0.4): void {
    const key = String(slot);
    this.stopUltTelegraphCharge(key);
    const ctx = this.ensureContext();
    if (!ctx || !this.sfxGain || this.muted || ctx.state !== 'running') return;

    const dur = Math.max(0.15, Math.min(0.8, durationSec));
    if (!this.reserveVoice(dur + 0.05, true)) return;

    const t = ctx.currentTime;
    const masterEnv = ctx.createGain();
    masterEnv.gain.setValueAtTime(0.001, t);
    masterEnv.gain.linearRampToValueAtTime(0.15, t + dur * 0.85);
    masterEnv.gain.exponentialRampToValueAtTime(0.001, t + dur + 0.04);

    const lpf = ctx.createBiquadFilter();
    lpf.type = 'lowpass';
    lpf.frequency.setValueAtTime(220, t);
    lpf.frequency.exponentialRampToValueAtTime(1150, t + dur);
    lpf.Q.value = 2.6;

    lpf.connect(masterEnv);
    masterEnv.connect(this.sfxGain);

    const oscLow = ctx.createOscillator();
    oscLow.type = 'triangle';
    oscLow.frequency.setValueAtTime(64, t);
    oscLow.frequency.exponentialRampToValueAtTime(176, t + dur);

    const oscMid = ctx.createOscillator();
    oscMid.type = 'sine';
    oscMid.frequency.setValueAtTime(128, t);
    oscMid.frequency.exponentialRampToValueAtTime(352, t + dur);

    const midGain = ctx.createGain();
    midGain.gain.value = 0.45;
    oscLow.connect(lpf);
    oscMid.connect(midGain);
    midGain.connect(lpf);

    oscLow.start(t);
    oscMid.start(t);
    oscLow.stop(t + dur + 0.05);
    oscMid.stop(t + dur + 0.05);

    const cleanupTimer =
      typeof window !== 'undefined'
        ? window.setTimeout(() => {
            this.telegraphHandles.delete(key);
          }, Math.ceil((dur + 0.06) * 1000))
        : 0;

    this.telegraphHandles.set(key, {
      gain: masterEnv,
      nodes: [oscLow, oscMid],
      cleanupTimer,
    });
  }

  /**
   * 立即干净停止指定席位/机体（或全部）0.40s 蓄气升频音（预兆被破盾/碎核/KO/超时/抢先定格取消时调用）
   */
  public stopUltTelegraphCharge(slot?: MatchSlot | string): void {
    const targets: string[] =
      slot !== undefined ? [String(slot)] : Array.from(this.telegraphHandles.keys());
    const now = this.ctx?.currentTime ?? 0;

    for (const id of targets) {
      const handle = this.telegraphHandles.get(id);
      if (!handle) continue;
      this.telegraphHandles.delete(id);
      if (typeof window !== 'undefined' && handle.cleanupTimer) {
        window.clearTimeout(handle.cleanupTimer);
      }
      try {
        handle.gain.gain.cancelScheduledValues(now);
        handle.gain.gain.setValueAtTime(Math.max(0.0005, handle.gain.gain.value), now);
        handle.gain.gain.exponentialRampToValueAtTime(0.0005, now + 0.022);
      } catch {
        // 忽略已结束或上下文未运行时的增益斜坡异常
      }
      for (const node of handle.nodes) {
        try {
          node.stop(now + 0.028);
        } catch {
          // Safari 对已排期 stop 节点可能抛 InvalidStateError，逐个容错以免跳过后续节点
        }
      }
    }
  }

  /** 仅允许终局（`ko` / 超时判定）播放获胜机甲嘲讽语音；战中播报已全面停用 */
  public speakBattleEvent(event: BattleVoiceEvent, options?: BattleVoiceOptions): void {
    if (this.muted || event !== 'ko') return;
    this.battleVoice.speak(event, options);
  }

  public dispose(): void {
    this.stopUltTelegraphCharge();
    this.resetAudioVacuumImmediate();
    this.stopBgm();
    this.battleVoice.dispose();
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.onVisibilityChange);
    }
    if (this.ctx) {
      void this.ctx.close();
      this.ctx = null;
    }
    this.masterGain = null;
    this.sfxGain = null;
    this.bgmGain = null;
    this.bgmFilter = null;
    this.reverbNode = null;
    this.reverbGain = null;
  }
}

export function createAudioEngine(): IAudioEngine {
  return new AudioEngine();
}
