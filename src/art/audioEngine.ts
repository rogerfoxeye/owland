/**
 * 纯 Web Audio API 硬核机甲对拳打击音效 & 温暖明快原创城镇/原野风配乐引擎 (IAudioEngine)
 * v4.0《IRON CLASH // 赛博楼顶机甲对拳》重铸版：
 * - 拳拳到肉物理打击 SFX：
 *   · melee_swing：干脆疾速的低中频拳风/鞭腿破空呼啸（bandpass 滤波扫频噪声 + 轻液压伺服惯性）
 *   · melee_hit：穿透胸腔的 Sub-Bass 重击低频（115Hz→38Hz 急坠）+ 钢板脆裂 high-Q metallic FM clang
 *   · shield_block / perfect_parry：沉重清脆的双臂铁甲硬架金属铿锵撞击（金铁交鸣）
 *   · dash_boost / wall_impact：雨地蹬地爆发气浪 + 金属靴底摩擦水泥犁地嘶鸣
 *   · ult_startup / laser_fire / ko_explosion：低频电流蓄能嘶鸣 → 撕裂空气的超音速音爆重锤 (Sub Drop + 冲击波轰鸣)
 * - 温暖明快原创城镇/原野风程序化 BGM（零锯齿波/零方波/零铁砧刺耳敲击，久听不累）：
 *   · F 大调 8 小节原创温暖和声进行：Fmaj7 → Cadd9/E → Dm7 → Am7 → Bbmaj7 → Am7 → Gm7 → C9sus4
 *   · 温暖 Rhodes 电钢长音 + 八音盒/木琴/软笛主旋律 + 玩具竖琴/钢片琴琶音 + 圆润指弹贝斯 + 轻柔木质敲击与沙锤
 *   · 116 BPM (normal, F 大调) → 122 BPM (intense, F 大调＋清澈八度闪烁与竖琴增强) → 128 BPM (overdrive, 升 +2 半音至 G 大调) → ko (Fmaj9 上行八音盒尾奏留白给嘲讽语音)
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
  staff_whoosh: { throttleMs: 45, highPriority: false },
  cryo_shatter: { throttleMs: 48, highPriority: true },
  scythe_reap: { throttleMs: 46, highPriority: false },
  thunder_maul: { throttleMs: 56, highPriority: true },
};

const MAX_CONCURRENT_VOICES = 12;
const BGM_BASE_GAIN = 0.26;
const BGM_VACUUM_PEAK_GAIN = 0.29;

/** MIDI 音高转 Hz 预计算查表 (0..127)，避免调度热路径重复 Math.pow 且杜绝 NaN */
const MIDI_HZ_TABLE: readonly number[] = Array.from({ length: 128 }, (_, midi) =>
  440 * 2 ** ((midi - 69) / 12),
);

function midiToHz(midi: number): number {
  const clamped = Math.max(0, Math.min(127, Math.round(midi)));
  return MIDI_HZ_TABLE[clamped] ?? 440;
}

/** [起始 16 分步, 音符 MIDI, 持续 16 分步数, 力度 0..1] */
type BgmNoteEvent = readonly [step: number, midi: number, lenSteps: number, velocity: number];

/**
 * 100% 原创 F 大调 8 小节温暖怀旧和弦进行（Rhodes 电钢铺底，严格处于 F G A Bb C D E 自然大调内）
 * Bar 0: Fmaj7   (F3 A3 C4 E4)
 * Bar 1: Cadd9/E (E3 G3 C4 D4)
 * Bar 2: Dm7     (D3 F3 A3 C4)
 * Bar 3: Am7     (A2 C3 E3 G3)
 * Bar 4: Bbmaj7  (Bb2 D3 F3 A3)
 * Bar 5: Am7     (A2 C3 E3 G3)
 * Bar 6: Gm7     (G2 Bb2 D3 F3)
 * Bar 7: C9sus4  (C3 F3 G3 Bb3 D4)
 */
const BGM_PAD_CHORDS: readonly (readonly number[])[] = [
  [53, 57, 60, 64],     // Fmaj7
  [52, 55, 60, 62],     // Cadd9/E
  [50, 53, 57, 60],     // Dm7
  [45, 48, 52, 55],     // Am7 (低八度顺滑衔接 Dm7 → Am7 → Bbmaj7)
  [46, 50, 53, 57],     // Bbmaj7
  [45, 48, 52, 55],     // Am7
  [43, 46, 50, 53],     // Gm7
  [48, 53, 55, 58, 62], // C9sus4
];

/** 8 小节轻盈玩具竖琴 / 钢片琴 8 分音符分解琶音 (严格 F 大调音域 C4..F5，避开与 Rhodes 长音及其八度泛音的小二度碰撞) */
const BGM_HARP_ARPS: readonly (readonly number[])[] = [
  [60, 69, 72, 76, 72, 69, 72, 69], // Fmaj7:   C4 A4 C5 E5 C5 A4 C5 A4 (避开 F4 vs Pad E4 / F5 vs Pad E5)
  [64, 67, 72, 74, 72, 67, 72, 67], // Cadd9/E: E4 G4 C5 D5 C5 G4 C5 G4
  [62, 65, 69, 72, 69, 65, 69, 65], // Dm7:     D4 F4 A4 C5 A4 F4 A4 F4
  [60, 64, 67, 72, 76, 72, 67, 64], // Am7:     C4 E4 G4 C5 E5 C5 G4 E4
  [62, 65, 69, 74, 77, 74, 69, 65], // Bbmaj7:  D4 F4 A4 D5 F5 D5 A4 F4 (避开 Bb4 vs Pad A3 八度泛音 A4)
  [64, 67, 69, 72, 76, 72, 69, 67], // Am7:     E4 G4 A4 C5 E5 C5 A4 G4
  [62, 65, 67, 70, 74, 70, 67, 65], // Gm7:     D4 F4 G4 Bb4 D5 Bb4 G4 F4
  [65, 67, 70, 72, 74, 72, 70, 67], // C9sus4:  F4 G4 Bb4 C5 D5 C5 Bb4 G4
];

/** 8 小节原创明亮可哼唱主旋律（A - A' - A2 - 转折 - 三连下行模进 B/B'/C - 柔和解决，留有呼吸感） */
const BGM_MELODY_BARS: readonly (readonly BgmNoteEvent[])[] = [
  // Bar 0 (Fmaj7): A4 - C5 - E5 D5 C5
  [[0, 69, 3, 0.95], [3, 72, 3, 0.85], [6, 76, 2, 0.82], [8, 74, 2, 0.78], [10, 72, 4, 0.90]],
  // Bar 1 (Cadd9/E): D5 C5 G4 - A4 C5 D5
  [[0, 74, 2, 0.88], [2, 72, 2, 0.78], [4, 67, 4, 0.86], [8, 69, 2, 0.76], [10, 72, 2, 0.82], [12, 74, 3, 0.88]],
  // Bar 2 (Dm7): F5 - E5 - D5 C5 A4 G4
  [[0, 77, 3, 0.96], [3, 76, 3, 0.82], [6, 74, 2, 0.80], [8, 72, 2, 0.78], [10, 69, 4, 0.90], [14, 67, 2, 0.68]],
  // Bar 3 (Am7): C5 - G4 A4 C5 E5
  [[0, 72, 4, 0.92], [4, 67, 2, 0.76], [6, 69, 2, 0.80], [8, 72, 2, 0.84], [10, 76, 4, 0.88]],
  // Bar 4 (Bbmaj7): F5 - D5 - F5 G5 F5 D5
  [[0, 77, 3, 0.96], [3, 74, 3, 0.86], [6, 77, 2, 0.88], [8, 79, 2, 0.86], [10, 77, 2, 0.82], [12, 74, 3, 0.84]],
  // Bar 5 (Am7): E5 - C5 - E5 D5 C5
  [[0, 76, 3, 0.92], [3, 72, 3, 0.82], [6, 76, 2, 0.82], [8, 74, 2, 0.78], [10, 72, 4, 0.88]],
  // Bar 6 (Gm7): D5 - Bb4 - D5 C5 Bb4 A4 Bb4
  [[0, 74, 3, 0.90], [3, 70, 3, 0.80], [6, 74, 2, 0.82], [8, 72, 2, 0.80], [10, 70, 2, 0.78], [12, 69, 2, 0.78], [14, 70, 2, 0.80]],
  // Bar 7 (C9sus4): C5 D5 F5 - D5 C5 G4 (轻巧全音级进上行无冲突衔接回 Bar 0 A4)
  [[0, 72, 2, 0.88], [2, 74, 2, 0.82], [4, 77, 4, 0.94], [8, 74, 2, 0.80], [10, 72, 2, 0.82], [12, 67, 2, 0.78]],
];

/** 8 小节温暖行走旋律贝斯线（根音＋五音＋顺滑级进经过音，严格 F 大调 D2..E3 清晰低音区） */
const BGM_BASS_BARS: readonly (readonly BgmNoteEvent[])[] = [
  // Bar 0 (Fmaj7): F2 C3 A2 C3 A2 G2 F2 -> 步进 E2
  [[0, 41, 3, 1.0], [4, 48, 2, 0.72], [6, 45, 2, 0.68], [8, 48, 2, 0.82], [10, 45, 2, 0.68], [12, 43, 2, 0.74], [14, 41, 2, 0.70]],
  // Bar 1 (Cadd9/E): E2 C3 G2 C3 G2 E2 -> 步进 D2
  [[0, 40, 3, 0.96], [4, 48, 2, 0.72], [6, 43, 2, 0.68], [8, 48, 2, 0.80], [12, 43, 2, 0.72], [14, 40, 2, 0.70]],
  // Bar 2 (Dm7): D2 A2 F2 A2 C3 A2 G2 -> 步进 A2
  [[0, 38, 3, 0.98], [4, 45, 2, 0.72], [6, 41, 2, 0.68], [8, 45, 2, 0.78], [10, 48, 2, 0.74], [12, 45, 2, 0.72], [14, 43, 2, 0.68]],
  // Bar 3 (Am7): A2 E3 C3 A2 G2 A2 C3 -> 步进 Bb2
  [[0, 45, 3, 0.96], [4, 52, 2, 0.70], [6, 48, 2, 0.68], [8, 45, 2, 0.80], [10, 43, 2, 0.68], [12, 45, 2, 0.74], [14, 48, 2, 0.76]],
  // Bar 4 (Bbmaj7): Bb2 F2 Bb2 D3 C3 Bb2 -> 步进 A2
  [[0, 46, 3, 0.98], [4, 41, 2, 0.72], [6, 46, 2, 0.70], [8, 50, 3, 0.82], [12, 48, 2, 0.72], [14, 46, 2, 0.70]],
  // Bar 5 (Am7): A2 E2 G2 A2 C3 A2 -> 步进 G2
  [[0, 45, 3, 0.94], [4, 40, 2, 0.68], [6, 43, 2, 0.68], [8, 45, 3, 0.82], [12, 48, 2, 0.72], [14, 45, 2, 0.68]],
  // Bar 6 (Gm7): G2 D3 Bb2 G2 Bb2 D3 Bb2 -> 步进 C3
  [[0, 43, 3, 0.96], [4, 50, 2, 0.72], [6, 46, 2, 0.68], [8, 43, 2, 0.80], [10, 46, 2, 0.70], [12, 50, 2, 0.76], [14, 46, 2, 0.72]],
  // Bar 7 (C9sus4): C3 G2 Bb2 C3 G2 F2 G2 -> 温暖回落 F2
  [[0, 48, 3, 1.0], [4, 43, 2, 0.72], [6, 46, 2, 0.72], [8, 48, 2, 0.86], [10, 43, 2, 0.70], [12, 41, 2, 0.74], [14, 43, 2, 0.78]],
];

/** KO 终局温暖上行 Fmaj9 / Gmaj9 八音盒泛音尾奏基准音高 (随终局前调性匹配 +0 或 +2) */
const KO_CHIME_MIDI: readonly number[] = [65, 69, 72, 76, 79, 84];

interface ActivePadOsc {
  readonly osc: OscillatorNode;
  readonly startAt: number;
}

interface ActivePadHandle {
  readonly gain: GainNode;
  readonly oscs: ActivePadOsc[];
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
  private bgmReverbSend: GainNode | null = null;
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
  private koCadencePlayed = false;
  private koTranspose = 0;
  private vacuumUntil = 0;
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

    // BGM 滤波与总线（温暖低通与舒适余量，柔和烘托氛围且不遮挡战斗音效与获胜嘲讽语音）
    const bgmFilter = ctx.createBiquadFilter();
    bgmFilter.type = 'lowpass';
    bgmFilter.frequency.value = 2500;
    bgmFilter.Q.value = 0.65;

    const bgmGain = ctx.createGain();
    bgmGain.gain.value = BGM_BASE_GAIN;
    bgmFilter.connect(bgmGain);
    bgmGain.connect(compressor);

    // 静态 BGM 混响发送总线（挂载于 bgmFilter 与 bgmGain 之后，零每音符分配且湿声随 Audio Vacuum 同步受控）
    const bgmReverbSend = ctx.createGain();
    bgmReverbSend.gain.value = 0.65; // × reverbGain(0.24) ≈ 15.6% 湿干比
    bgmGain.connect(bgmReverbSend);
    bgmReverbSend.connect(reverbNode);

    this.bgmFilter = bgmFilter;
    this.bgmGain = bgmGain;
    this.bgmReverbSend = bgmReverbSend;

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
    if (stage === 'ko' && this.bgmRunning && this.currentStage !== 'ko') {
      const priorTranspose = this.currentStage === 'overdrive' ? 2 : 0;
      this.koTranspose = priorTranspose;
      this.currentStage = 'ko';
      this.pendingStage = 'ko';

      if (this.ctx && this.bgmFilter && this.bgmGain && this.ctx.state === 'running') {
        const now = this.ctx.currentTime;
        this.fadeOutOldPads(now, 0.12);
        this.resetAudioVacuumImmediate(false);
        try {
          const curFreq = Number.isFinite(this.bgmFilter.frequency.value)
            ? Math.max(40, this.bgmFilter.frequency.value)
            : 2000;
          this.bgmFilter.frequency.cancelScheduledValues(now);
          this.bgmFilter.frequency.setValueAtTime(curFreq, now);
          this.bgmFilter.frequency.exponentialRampToValueAtTime(2000, now + 0.12);
        } catch {
          // 忽略 AudioContext 关闭态异常
        }
        if (!this.koCadencePlayed) {
          this.koCadencePlayed = true;
          this.scheduleKoCadence(now, priorTranspose);
        }
      }
      return;
    }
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
    this.koCadencePlayed = false;
    this.koTranspose = 0;
    this.vacuumUntil = 0;
    this.resetAudioVacuumImmediate();
    this.nextNoteTime = ctx.currentTime + 0.05;
    this.startSchedulerTimer();
  }

  public stopBgm(): void {
    this.bgmRunning = false;
    this.currentStage = 'normal';
    this.pendingStage = 'normal';
    this.koCadencePlayed = false;
    this.koTranspose = 0;
    this.stepIndex = 0;
    this.barIndex = 0;
    this.vacuumUntil = 0;
    this.pauseSchedulerOnly();
    this.stopUltTelegraphCharge();
    this.battleVoice.cancel();
    this.resetAudioVacuumImmediate();
    if (this.ctx) {
      this.fadeOutOldPads(this.ctx.currentTime, 0.08);
    }
  }

  /** 返回当前 BGM 情绪阶段对应的温暖低通滤波频点 */
  private getStageFilterCutoff(stage: BgmStage): number {
    switch (stage) {
      case 'overdrive':
        return 3300;
      case 'intense':
        return 2900;
      case 'ko':
        return 2000;
      case 'normal':
      default:
        return 2500;
    }
  }

  /** 立即取消任何 Audio Vacuum 排期并复位 BGM/混响增益与滤波，防止切页或停播导致永久闷死 */
  private resetAudioVacuumImmediate(snapFilter = true): void {
    this.vacuumUntil = 0;
    if (!this.ctx || !this.bgmGain || !this.bgmFilter || !this.reverbGain) return;
    const now = this.ctx.currentTime;
    try {
      this.bgmGain.gain.cancelScheduledValues(now);
      this.bgmGain.gain.setValueAtTime(BGM_BASE_GAIN, now);

      if (snapFilter) {
        this.bgmFilter.frequency.cancelScheduledValues(now);
        this.bgmFilter.frequency.setValueAtTime(this.getStageFilterCutoff(this.currentStage), now);
      }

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
    const duckBgm = Math.max(0.025, BGM_BASE_GAIN * (1 - d * 1.015)); // depth=0.85 -> ~0.036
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

    // ko 阶段跳过弹回，保持终局宁静氛围；常规/激战/过载 40ms 柔和弹回当前阶段基准频点
    if (this.currentStage !== 'ko' && this.pendingStage !== 'ko') {
      const snapEnd = holdEnd + 0.04;
      const targetCutoff = this.getStageFilterCutoff(this.currentStage);

      bgmG.exponentialRampToValueAtTime(BGM_VACUUM_PEAK_GAIN, snapEnd);
      bgmG.setValueAtTime(BGM_VACUUM_PEAK_GAIN, snapEnd + 0.08);
      bgmG.exponentialRampToValueAtTime(BGM_BASE_GAIN, snapEnd + 0.16);

      bgmF.exponentialRampToValueAtTime(targetCutoff, snapEnd);
      revG.exponentialRampToValueAtTime(0.24, snapEnd);
      this.vacuumUntil = snapEnd + 0.16;
    } else {
      this.vacuumUntil = holdEnd;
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

  /** 切调/终局/停播时平滑淡出旧长音与尾奏泛音，彻底防止新旧调性打架或挂起节点泄漏 */
  private fadeOutOldPads(now: number, fadeSec = 0.08): void {
    const pads = this.activePads;
    this.activePads = [];
    for (const pad of pads) {
      try {
        pad.gain.gain.cancelScheduledValues(now);
        const curVal = Number.isFinite(pad.gain.gain.value) ? Math.max(0.0001, pad.gain.gain.value) : 0.0001;
        pad.gain.gain.setValueAtTime(curVal, now);
        pad.gain.gain.exponentialRampToValueAtTime(0.0001, now + fadeSec);
      } catch {
        // 忽略已结束或关闭态的增益异常
      }
      for (const entry of pad.oscs) {
        const stopTime = Math.max(entry.startAt + 0.005, now + fadeSec + 0.015);
        try {
          entry.osc.stop(stopTime);
        } catch {
          // 忽略已停止的振荡器
        }
      }
    }
  }

  /** 明快悠闲的城镇/原野律动：116 BPM (normal) → 122 BPM (intense) → 128 BPM (overdrive) */
  private getStageBpm(stage: BgmStage): number {
    switch (stage) {
      case 'overdrive':
        return 128;
      case 'intense':
        return 122;
      case 'normal':
      case 'ko':
      default:
        return 116;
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

      // 严格在小节首拍 (stepIndex % 16 === 0) 无痕切换速度、滤波与调性 (F 大调 <-> G 大调 +2 半音)
      if (stepInBar === 0 && this.pendingStage !== this.currentStage) {
        const oldTranspose = this.currentStage === 'overdrive' ? 2 : 0;
        const newTranspose = this.pendingStage === 'overdrive' ? 2 : 0;
        if (oldTranspose !== newTranspose || this.pendingStage === 'ko' || this.currentStage === 'ko') {
          this.fadeOutOldPads(this.nextNoteTime, 0.08);
        }
        if (this.pendingStage === 'ko') {
          this.koTranspose = oldTranspose;
        } else {
          this.koCadencePlayed = false;
          this.koTranspose = 0;
        }
        this.currentStage = this.pendingStage;

        if (this.nextNoteTime >= this.vacuumUntil) {
          const cutoff = this.getStageFilterCutoff(this.currentStage);
          this.bgmFilter.frequency.setTargetAtTime(cutoff, this.nextNoteTime, 0.18);
        }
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

  /** KO 终局单次温暖上行 Fmaj9 / Gmaj9 八音盒尾奏（轻柔消散，为获胜机甲嘲讽 MP3 留足清晰空间） */
  private scheduleKoCadence(time: number, transpose: number): void {
    const ctx = this.ctx!;
    const out = this.bgmFilter!;
    const chimeGain = ctx.createGain();
    chimeGain.gain.setValueAtTime(1.0, time);
    chimeGain.connect(out);

    const oscs: ActivePadOsc[] = [];
    let latestStop = time + 0.1;
    KO_CHIME_MIDI.forEach((midi, idx) => {
      const start = time + idx * 0.075;
      const decay = 1.9 + idx * 0.14;
      const freq = midiToHz(midi + transpose);

      const env = ctx.createGain();
      env.gain.setValueAtTime(0.0001, start);
      env.gain.linearRampToValueAtTime(0.062 - idx * 0.002, start + 0.012);
      env.gain.exponentialRampToValueAtTime(0.0001, start + decay);
      env.connect(chimeGain);

      // 纯净基音 sine + 柔和木琴三角波泛音 (0.16x)
      const oscFund = ctx.createOscillator();
      oscFund.type = 'sine';
      oscFund.frequency.setValueAtTime(freq, start);
      oscFund.connect(env);
      oscFund.start(start);
      oscFund.stop(start + decay + 0.03);
      oscs.push({ osc: oscFund, startAt: start });

      const oscTri = ctx.createOscillator();
      const triG = ctx.createGain();
      oscTri.type = 'triangle';
      oscTri.frequency.setValueAtTime(freq, start);
      triG.gain.value = 0.16;
      oscTri.connect(triG);
      triG.connect(env);
      oscTri.start(start);
      oscTri.stop(start + decay + 0.03);
      oscs.push({ osc: oscTri, startAt: start });

      if (start + decay + 0.04 > latestStop) {
        latestStop = start + decay + 0.04;
      }
    });

    this.activePads.push({
      gain: chimeGain,
      oscs,
      stopAt: latestStop,
    });
  }

  /** 温暖明快原创城镇/原野 BGM 分步调度（零锯齿波/零方波/零高频白噪嘶声） */
  private scheduleStep(time: number, step: number, bar: number): void {
    const ctx = this.ctx!;
    const out = this.bgmFilter!;
    const stage = this.currentStage;
    const barSlot = bar % 8;
    const transpose = stage === 'overdrive' ? 2 : 0;
    const bpm = this.getStageBpm(stage);
    const sixteenthDur = 60 / bpm / 4;
    const barDur = sixteenthDur * 16;

    // KO 终局：只播放一次温暖 Fmaj9 / Gmaj9 八音盒上行尾奏，随后宁静留白
    if (stage === 'ko') {
      if (step === 0 && !this.koCadencePlayed) {
        this.koCadencePlayed = true;
        this.scheduleKoCadence(time, this.koTranspose);
      }
      return;
    }

    // 1. 温暖 Rhodes 电钢长音铺底 (sine 基音 + 0.20x 高八度柔和泛音，低通 1500Hz Q:0.5)
    if (step === 0) {
      const chord = BGM_PAD_CHORDS[barSlot] ?? BGM_PAD_CHORDS[0];
      const padLpf = ctx.createBiquadFilter();
      padLpf.type = 'lowpass';
      padLpf.frequency.setValueAtTime(1500, time);
      padLpf.Q.value = 0.5;

      const padGain = ctx.createGain();
      const targetAmp = stage === 'normal' ? 0.15 : 0.16;
      const perVoice = targetAmp / Math.max(1, chord.length);
      padGain.gain.setValueAtTime(0.0001, time);
      padGain.gain.linearRampToValueAtTime(1.0, time + 0.06);
      padGain.gain.exponentialRampToValueAtTime(0.62, time + barDur * 0.85);
      padGain.gain.exponentialRampToValueAtTime(0.0001, time + barDur + 0.12);

      padLpf.connect(padGain);
      padGain.connect(out);

      const oscs: ActivePadOsc[] = [];
      for (const midi of chord) {
        const freq = midiToHz(midi + transpose);
        const noteGain = ctx.createGain();
        noteGain.gain.value = perVoice;
        noteGain.connect(padLpf);

        const oscFund = ctx.createOscillator();
        oscFund.type = 'sine';
        oscFund.frequency.setValueAtTime(freq, time);
        oscFund.connect(noteGain);
        oscFund.start(time);
        oscFund.stop(time + barDur + 0.14);
        oscs.push({ osc: oscFund, startAt: time });

        const oscOct = ctx.createOscillator();
        const octGain = ctx.createGain();
        oscOct.type = 'sine';
        oscOct.frequency.setValueAtTime(freq * 2, time);
        octGain.gain.value = 0.2;
        oscOct.connect(octGain);
        octGain.connect(noteGain);
        oscOct.start(time);
        oscOct.stop(time + barDur + 0.14);
        oscs.push({ osc: oscOct, startAt: time });
      }

      this.activePads.push({
        gain: padGain,
        oscs,
        stopAt: time + barDur + 0.16,
      });
    }

    // 2. 轻盈玩具竖琴 / 钢片琴 8 分音符分解琶音 (纯 sine，清脆短尾拨弦)
    if (step % 2 === 0) {
      const arp = BGM_HARP_ARPS[barSlot] ?? BGM_HARP_ARPS[0];
      const harpMidi = arp[(step >> 1) % arp.length];
      const harpFreq = midiToHz(harpMidi + transpose);
      const harpPeak =
        (stage === 'overdrive' ? 0.064 : stage === 'intense' ? 0.054 : 0.042) *
        (step % 4 === 0 ? 1.12 : 0.92);

      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(harpFreq, time);
      g.gain.setValueAtTime(0.0001, time);
      g.gain.linearRampToValueAtTime(harpPeak, time + 0.008);
      g.gain.exponentialRampToValueAtTime(0.0001, time + 0.24);
      osc.connect(g);
      g.connect(out);
      osc.start(time);
      osc.stop(time + 0.26);
    }

    // 3. 八音盒 / 木琴 / 软笛主旋律 (sine 基音 + 0.18x 柔和三角波泛音 + 14ms 软起音；高能态轻叠高八度纯正闪烁)
    const melodyBar = BGM_MELODY_BARS[barSlot];
    for (const [noteStep, midi, lenSteps, vel] of melodyBar) {
      if (noteStep !== step) continue;
      const freq = midiToHz(midi + transpose);
      const dur = Math.min(0.76, Math.max(0.20, lenSteps * sixteenthDur * 1.18));
      const peak = (stage === 'overdrive' ? 0.175 : stage === 'intense' ? 0.165 : 0.155) * vel;

      const env = ctx.createGain();
      env.gain.setValueAtTime(0.0001, time);
      env.gain.linearRampToValueAtTime(peak, time + 0.014);
      env.gain.exponentialRampToValueAtTime(peak * 0.56, time + Math.min(0.09, dur * 0.35));
      env.gain.exponentialRampToValueAtTime(0.0001, time + dur);
      env.connect(out);

      const oscFund = ctx.createOscillator();
      oscFund.type = 'sine';
      oscFund.frequency.setValueAtTime(freq, time);
      oscFund.connect(env);
      oscFund.start(time);
      oscFund.stop(time + dur + 0.025);

      const oscBody = ctx.createOscillator();
      const bodyG = ctx.createGain();
      oscBody.type = 'triangle';
      oscBody.frequency.setValueAtTime(freq, time);
      bodyG.gain.value = 0.18;
      oscBody.connect(bodyG);
      bodyG.connect(env);
      oscBody.start(time);
      oscBody.stop(time + dur + 0.025);

      if (stage === 'intense' || stage === 'overdrive') {
        const oscShimmer = ctx.createOscillator();
        const shimG = ctx.createGain();
        oscShimmer.type = 'sine';
        oscShimmer.frequency.setValueAtTime(freq * 2, time);
        shimG.gain.value = stage === 'overdrive' ? 0.13 : 0.11;
        oscShimmer.connect(shimG);
        shimG.connect(env);
        oscShimmer.start(time);
        oscShimmer.stop(time + dur + 0.025);
      }
    }

    // 4. 圆润指弹/木贝斯行走低音 (triangle 0.18 + 0.45x sine 同频厚底 ~0.08，温和 lowpass 480..580Hz Q:0.7)
    const bassBar = BGM_BASS_BARS[barSlot];
    for (const [noteStep, midi, lenSteps, vel] of bassBar) {
      if (noteStep !== step) continue;
      const freq = midiToHz(midi + transpose);
      const decay = Math.min(0.32, Math.max(0.18, lenSteps * sixteenthDur * 0.96));
      const amp = (stage === 'overdrive' ? 0.18 : 0.165) * vel;

      const lpf = ctx.createBiquadFilter();
      lpf.type = 'lowpass';
      lpf.frequency.setValueAtTime(
        stage === 'overdrive' ? 580 : stage === 'intense' ? 530 : 480,
        time,
      );
      lpf.Q.value = 0.7;

      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, time);
      g.gain.linearRampToValueAtTime(amp, time + 0.01);
      g.gain.exponentialRampToValueAtTime(0.0001, time + decay);

      lpf.connect(g);
      g.connect(out);

      const oscTri = ctx.createOscillator();
      oscTri.type = 'triangle';
      oscTri.frequency.setValueAtTime(freq, time);
      oscTri.connect(lpf);
      oscTri.start(time);
      oscTri.stop(time + decay + 0.02);

      const oscSub = ctx.createOscillator();
      const subG = ctx.createGain();
      oscSub.type = 'sine';
      oscSub.frequency.setValueAtTime(freq, time);
      subG.gain.value = 0.45;
      oscSub.connect(subG);
      subG.connect(lpf);
      oscSub.start(time);
      oscSub.stop(time + decay + 0.02);
    }

    // 5. 软暖轻盈底鼓 Kick (纯 sine 112Hz -> 42Hz，峰值 <= 0.20，零高频硬点击)
    const isSoftKick =
      step === 0 ||
      step === 8 ||
      (step === 10 && (bar % 2 === 1 || stage !== 'normal'));
    if (isSoftKick) {
      const accent = step === 0 ? 1.0 : step === 8 ? 0.92 : 0.76;
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(112, time);
      osc.frequency.exponentialRampToValueAtTime(42, time + 0.095);
      g.gain.setValueAtTime(0.0001, time);
      g.gain.linearRampToValueAtTime(0.20 * accent, time + 0.004);
      g.gain.exponentialRampToValueAtTime(0.0001, time + 0.185);
      osc.connect(g);
      g.connect(out);
      osc.start(time);
      osc.stop(time + 0.2);
    }

    // 6. 柔和木质边击 / 闷军鼓 (2、4 拍，triangle 260->165Hz + 轻粉红噪声 bandpass 1200Hz Q:0.9)
    if (step === 4 || step === 12) {
      const rim = ctx.createOscillator();
      const rg = ctx.createGain();
      rim.type = 'triangle';
      rim.frequency.setValueAtTime(260, time);
      rim.frequency.exponentialRampToValueAtTime(165, time + 0.055);
      rg.gain.setValueAtTime(0.0001, time);
      rg.gain.linearRampToValueAtTime(0.08, time + 0.004);
      rg.gain.exponentialRampToValueAtTime(0.0001, time + 0.09);
      rim.connect(rg);
      rg.connect(out);
      rim.start(time);
      rim.stop(time + 0.1);

      const brush = this.createNoiseSource(ctx, true);
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(1200, time);
      bp.Q.value = 0.9;
      const ng = ctx.createGain();
      ng.gain.setValueAtTime(0.0001, time);
      ng.gain.linearRampToValueAtTime(0.035, time + 0.004);
      ng.gain.exponentialRampToValueAtTime(0.0001, time + 0.075);
      brush.connect(bp);
      bp.connect(ng);
      ng.connect(out);
      brush.start(time, Math.random() * 1.2, 0.085);
    }

    // 7. 极轻沙锤刷拍 (粉红噪声 bandpass 3200Hz Q:1.2；normal/intense 八分，overdrive 轻十六分)
    const playShaker = stage === 'overdrive' ? true : step % 2 === 0;
    if (playShaker) {
      const shaker = this.createNoiseSource(ctx, true);
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(3200, time);
      bp.Q.value = 1.2;
      const sg = ctx.createGain();
      const shakerAmp =
        step % 4 === 2
          ? stage === 'overdrive'
            ? 0.028
            : 0.024
          : stage === 'overdrive'
            ? 0.017
            : 0.015;
      sg.gain.setValueAtTime(0.0001, time);
      sg.gain.linearRampToValueAtTime(shakerAmp, time + 0.005);
      sg.gain.exponentialRampToValueAtTime(0.0001, time + 0.038);
      shaker.connect(bp);
      bp.connect(sg);
      sg.connect(out);
      shaker.start(time, Math.random() * 1.4, 0.044);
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

      case 'staff_whoosh': {
        // wukong 专属：破风长棍呼啸 + 青铜金箍回响 (220ms)
        if (!this.reserveVoice(0.24, false)) return;
        const bus = ctx.createGain();
        bus.gain.setValueAtTime(0.46 * vol, t);
        bus.connect(out);
        const noise = this.createNoiseSource(ctx, false);
        const bp = ctx.createBiquadFilter();
        bp.type = 'bandpass';
        bp.Q.value = 3.2;
        bp.frequency.setValueAtTime(220, t);
        bp.frequency.exponentialRampToValueAtTime(980, t + 0.08);
        bp.frequency.exponentialRampToValueAtTime(260, t + 0.21);
        const ng = ctx.createGain();
        ng.gain.setValueAtTime(0.001, t);
        ng.gain.linearRampToValueAtTime(0.75, t + 0.04);
        ng.gain.exponentialRampToValueAtTime(0.001, t + 0.21);
        noise.connect(bp);
        bp.connect(ng);
        ng.connect(bus);
        noise.start(t, Math.random() * 1.2, 0.22);
        // 铜箍清鸣泛音
        const chime = ctx.createOscillator();
        const cg = ctx.createGain();
        chime.type = 'triangle';
        chime.frequency.setValueAtTime(520, t + 0.03);
        chime.frequency.exponentialRampToValueAtTime(340, t + 0.20);
        cg.gain.setValueAtTime(0.001, t + 0.03);
        cg.gain.linearRampToValueAtTime(0.28, t + 0.045);
        cg.gain.exponentialRampToValueAtTime(0.001, t + 0.22);
        chime.connect(cg);
        cg.connect(bus);
        chime.start(t + 0.03);
        chime.stop(t + 0.23);
        break;
      }

      case 'cryo_shatter': {
        // glacier 专属：极冻冰枪穿刺晶裂清脆爆发 (240ms)
        if (!this.reserveVoice(0.26, true)) return;
        const bus = ctx.createGain();
        bus.gain.setValueAtTime(0.42 * vol, t);
        bus.connect(out);
        const freqs = [2450, 3680, 5120];
        for (let i = 0; i < freqs.length; i++) {
          const osc = ctx.createOscillator();
          const g = ctx.createGain();
          osc.type = 'sine';
          osc.frequency.setValueAtTime(freqs[i], t + i * 0.014);
          osc.frequency.exponentialRampToValueAtTime(freqs[i] * 0.72, t + 0.18 + i * 0.02);
          g.gain.setValueAtTime(0.001, t + i * 0.014);
          g.gain.linearRampToValueAtTime(0.24 / (i + 1), t + i * 0.014 + 0.006);
          g.gain.exponentialRampToValueAtTime(0.001, t + 0.20 + i * 0.02);
          osc.connect(g);
          g.connect(bus);
          osc.start(t + i * 0.014);
          osc.stop(t + 0.23 + i * 0.02);
        }
        const crack = this.createNoiseSource(ctx, false);
        const hp = ctx.createBiquadFilter();
        hp.type = 'highpass';
        hp.frequency.value = 2800;
        const ng = ctx.createGain();
        ng.gain.setValueAtTime(0.001, t);
        ng.gain.linearRampToValueAtTime(0.55, t + 0.01);
        ng.gain.exponentialRampToValueAtTime(0.001, t + 0.16);
        crack.connect(hp);
        hp.connect(ng);
        ng.connect(bus);
        crack.start(t, Math.random() * 1.2, 0.17);
        break;
      }

      case 'scythe_reap': {
        // reaper 专属：幽冥巨镰锋锐破空尖啸 + 低沉钟鸣 (250ms)
        if (!this.reserveVoice(0.26, false)) return;
        const bus = ctx.createGain();
        bus.gain.setValueAtTime(0.44 * vol, t);
        bus.connect(out);
        const saw = ctx.createOscillator();
        const bp = ctx.createBiquadFilter();
        bp.type = 'bandpass';
        bp.Q.value = 6.5;
        bp.frequency.setValueAtTime(1600, t);
        bp.frequency.exponentialRampToValueAtTime(420, t + 0.22);
        const sg = ctx.createGain();
        sg.gain.setValueAtTime(0.001, t);
        sg.gain.linearRampToValueAtTime(0.48, t + 0.02);
        sg.gain.exponentialRampToValueAtTime(0.001, t + 0.23);
        saw.type = 'sawtooth';
        saw.frequency.setValueAtTime(780, t);
        saw.frequency.exponentialRampToValueAtTime(195, t + 0.23);
        saw.connect(bp);
        bp.connect(sg);
        sg.connect(bus);
        saw.start(t);
        saw.stop(t + 0.24);
        break;
      }

      case 'thunder_maul': {
        // raijin 专属：金刚太鼓低频轰鸣 + 高压电弧噼啪炸裂 (290ms)
        if (!this.reserveVoice(0.30, true)) return;
        const bus = ctx.createGain();
        bus.gain.setValueAtTime(0.52 * vol, t);
        bus.connect(out);
        // 太鼓低频重击
        const drum = ctx.createOscillator();
        const dg = ctx.createGain();
        drum.type = 'sine';
        drum.frequency.setValueAtTime(155, t);
        drum.frequency.exponentialRampToValueAtTime(46, t + 0.24);
        dg.gain.setValueAtTime(0.001, t);
        dg.gain.linearRampToValueAtTime(0.88, t + 0.008);
        dg.gain.exponentialRampToValueAtTime(0.001, t + 0.26);
        drum.connect(dg);
        dg.connect(bus);
        drum.start(t);
        drum.stop(t + 0.27);
        // 电弧高频噼啪
        const arc = this.createNoiseSource(ctx, false);
        const bp = ctx.createBiquadFilter();
        bp.type = 'bandpass';
        bp.Q.value = 4.0;
        bp.frequency.setValueAtTime(3400, t);
        bp.frequency.exponentialRampToValueAtTime(1100, t + 0.18);
        const ag = ctx.createGain();
        ag.gain.setValueAtTime(0.001, t);
        ag.gain.linearRampToValueAtTime(0.52, t + 0.012);
        ag.gain.exponentialRampToValueAtTime(0.001, t + 0.19);
        arc.connect(bp);
        bp.connect(ag);
        ag.connect(bus);
        arc.start(t, Math.random() * 1.2, 0.20);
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
    this.bgmReverbSend = null;
    this.reverbNode = null;
    this.reverbGain = null;
  }
}

export function createAudioEngine(): IAudioEngine {
  return new AudioEngine();
}
