/**
 * IRON CLASH // 静谧机库大厅程序化背景音乐 (`src/ui/hub/lobbyMusic.ts`)
 *
 * - 零外部音频 / 零 CDN，纯 Web Audio API 实时编曲合成
 * - 风格：104 BPM 赛博机库轻电音（Am9 → Fmaj7 → Cmaj7 → G6，类似主机游戏菜单 OST）
 *   1. 温暖双振荡器 Pad 和弦铺底（低通滤波柔化，零刺耳感）
 *   2. 明亮电钢切分音（轻快但不喧宾夺主，做题也能静心听）
 *   3. 圆润低音 Bass 律动（根音 + 八度弹性）
 *   4. 晶莹五声主旋律（每 4 小节变化一次，耐听不机械）
 *   5. 极轻电子刷鼓（轻柔低频 Kick + 气声 Hi-Hat，营造“真游戏大厅”生命力）
 * - 支持：自动首击解封淡入、静音联动、切战斗无缝停播、说话时自动闪避 (ducking)
 */

const BPM = 104;
const STEP_SEC = 60 / BPM / 2; // 八分音符步长（约 0.288s）
const STEPS_PER_BAR = 8;
const TOTAL_BARS = 8; // 8 小节完整循环（约 18.4 秒，含 A/B 两段旋律变化）
const LOOKAHEAD_SEC = 0.24;
const SCHEDULER_INTERVAL_MS = 90;
const BASE_MASTER_GAIN = 0.26;

function midiToHz(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

// Am9 → Fmaj7 → Cmaj7 → G6 循环（阳光帅气 + 科技静谧感）
const CHORD_PROGRESSION: readonly (readonly number[])[] = [
  [57, 60, 64, 67, 71], // Am9
  [53, 57, 60, 64, 67], // Fmaj7
  [48, 52, 55, 59, 62], // Cmaj7
  [55, 59, 62, 64, 67], // G6
];

const BASS_ROOTS: readonly number[] = [33, 29, 36, 31]; // A1, F1, C2, G1

// A 段主旋律 (小节 0..3，单位：[步偏移, MIDI音高, 时值步数])
const MELODY_A: readonly (readonly [number, number, number])[] = [
  [0, 76, 2], [3, 72, 1], [5, 74, 2], [7, 71, 1],
  [8, 69, 2], [11, 72, 2], [14, 76, 2],
  [16, 79, 3], [19, 76, 1], [21, 74, 2], [23, 72, 1],
  [24, 74, 3], [28, 71, 2], [30, 67, 2],
];

// B 段主旋律变化 (小节 4..7)
const MELODY_B: readonly (readonly [number, number, number])[] = [
  [0, 79, 2], [2, 76, 1], [4, 81, 2], [6, 79, 2],
  [8, 76, 2], [10, 74, 1], [12, 72, 3],
  [16, 76, 2], [19, 79, 2], [21, 83, 2], [23, 79, 1],
  [24, 76, 2], [26, 74, 2], [28, 72, 3],
];

export class LobbyMusicEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private padFilter: BiquadFilterNode | null = null;
  private noiseBuf: AudioBuffer | null = null;
  private timer: number | null = null;

  private muted = false;
  private enabled = true;
  private playing = false;
  private ducked = false;
  private disposed = false;

  private nextStepTime = 0;
  private currentStep = 0;

  constructor(initialMuted = false) {
    this.muted = Boolean(initialMuted);
  }

  public isPlaying(): boolean {
    return this.playing;
  }

  public isEnabled(): boolean {
    return this.enabled;
  }

  public setEnabled(on: boolean): void {
    this.enabled = Boolean(on);
    if (!this.enabled) {
      this.stop();
    } else if (this.playing || this.ctx?.state === 'running') {
      this.start();
    }
  }

  public setMuted(muted: boolean): void {
    this.muted = Boolean(muted);
    this.syncMasterGain(0.14);
  }

  public setDucked(ducked: boolean): void {
    this.ducked = Boolean(ducked);
    this.syncMasterGain(0.18);
  }

  public unlockAndStart(): void {
    if (this.disposed || !this.enabled) return;
    const ctx = this.ensureContext();
    if (!ctx) return;
    try {
      if (ctx.state === 'suspended' || (ctx.state as string) === 'interrupted') {
        void ctx.resume().catch(() => undefined);
      }
    } catch {
      return;
    }
    this.start();
  }

  public start(): void {
    if (this.disposed || !this.enabled) return;
    const ctx = this.ensureContext();
    if (!ctx) return;
    try {
      if (ctx.state === 'suspended' || (ctx.state as string) === 'interrupted') {
        void ctx.resume().catch(() => undefined);
      }
    } catch {
      return;
    }

    if (!this.playing) {
      this.playing = true;
      this.currentStep = 0;
      this.nextStepTime = ctx.currentTime + 0.08;
    }

    this.syncMasterGain(0.45);

    if (this.timer === null && typeof window !== 'undefined') {
      this.timer = window.setInterval(() => this.scheduler(), SCHEDULER_INTERVAL_MS);
    }
  }

  public stop(): void {
    this.playing = false;
    if (this.timer !== null && typeof window !== 'undefined') {
      window.clearInterval(this.timer);
      this.timer = null;
    }
    this.syncMasterGain(0.22);
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.stop();
    if (this.ctx) {
      try {
        void this.ctx.close();
      } catch {
        // ignore
      }
      this.ctx = null;
    }
    this.masterGain = null;
    this.padFilter = null;
    this.noiseBuf = null;
  }

  private ensureContext(): AudioContext | null {
    if (this.ctx) return this.ctx;
    if (typeof window === 'undefined') return null;
    const AudioCtor =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtor) return null;

    try {
      const ctx = new AudioCtor();
      const master = ctx.createGain();
      master.gain.setValueAtTime(0.0001, ctx.currentTime);

      const comp = ctx.createDynamicsCompressor();
      comp.threshold.setValueAtTime(-16, ctx.currentTime);
      comp.ratio.setValueAtTime(3.2, ctx.currentTime);
      comp.attack.setValueAtTime(0.015, ctx.currentTime);
      comp.release.setValueAtTime(0.2, ctx.currentTime);

      const padFilter = ctx.createBiquadFilter();
      padFilter.type = 'lowpass';
      padFilter.frequency.setValueAtTime(1050, ctx.currentTime);
      padFilter.Q.setValueAtTime(0.8, ctx.currentTime);

      padFilter.connect(master);
      master.connect(comp);
      comp.connect(ctx.destination);

      this.ctx = ctx;
      this.masterGain = master;
      this.padFilter = padFilter;
      return ctx;
    } catch {
      return null;
    }
  }

  private getNoiseBuffer(ctx: AudioContext): AudioBuffer {
    if (this.noiseBuf) return this.noiseBuf;
    const len = Math.floor(ctx.sampleRate * 0.25);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const ch = buf.getChannelData(0);
    for (let i = 0; i < len; i++) {
      ch[i] = Math.random() * 2 - 1;
    }
    this.noiseBuf = buf;
    return buf;
  }

  private syncMasterGain(fadeSec: number): void {
    if (!this.ctx || !this.masterGain) return;
    try {
      const now = this.ctx.currentTime;
      const target =
        !this.playing || this.muted || !this.enabled
          ? 0.0001
          : this.ducked
          ? BASE_MASTER_GAIN * 0.35
          : BASE_MASTER_GAIN;
      this.masterGain.gain.cancelScheduledValues(now);
      this.masterGain.gain.setValueAtTime(Math.max(0.0001, this.masterGain.gain.value), now);
      this.masterGain.gain.linearRampToValueAtTime(target, now + Math.max(0.04, fadeSec));
    } catch {
      // ignore
    }
  }

  private scheduler(): void {
    if (this.disposed || !this.playing || !this.ctx || !this.masterGain || !this.padFilter) {
      return;
    }
    if (this.ctx.state === 'suspended' || (this.ctx.state as string) === 'interrupted') {
      void this.ctx.resume().catch(() => undefined);
    }
    if (this.ctx.state !== 'running') return;

    const now = this.ctx.currentTime;
    if (this.nextStepTime < now - 0.15) {
      this.nextStepTime = now + 0.06;
    }

    const totalSteps = STEPS_PER_BAR * TOTAL_BARS;
    while (this.nextStepTime < now + LOOKAHEAD_SEC) {
      this.scheduleStep(this.currentStep, this.nextStepTime);
      this.nextStepTime += STEP_SEC;
      this.currentStep = (this.currentStep + 1) % totalSteps;
    }
  }

  private scheduleStep(globalStep: number, time: number): void {
    const ctx = this.ctx!;
    const bar = Math.floor(globalStep / STEPS_PER_BAR);
    const beatStep = globalStep % STEPS_PER_BAR; // 0..7
    const chordIdx = bar % CHORD_PROGRESSION.length;
    const chord = CHORD_PROGRESSION[chordIdx];
    const bassRoot = BASS_ROOTS[chordIdx];

    // 1. 每小节第 1 拍铺温暖 Pad 和弦（略低通、柔起柔落）
    if (beatStep === 0) {
      this.playPadChord(ctx, chord, time, STEPS_PER_BAR * STEP_SEC);
    }

    // 2. 切分电钢点缀（步 0 / 3 / 6）
    if (beatStep === 0 || beatStep === 3 || beatStep === 6) {
      const gain = beatStep === 0 ? 0.14 : 0.09;
      this.playElectricKey(ctx, chord.slice(1, 4), time, STEP_SEC * 1.4, gain);
    }

    // 3. 温暖弹性贝斯（根音 + 第 5 拍八度轻跳）
    if (beatStep === 0 || beatStep === 4) {
      const midi = beatStep === 4 ? bassRoot + 12 : bassRoot;
      this.playBassNote(ctx, midi, time, STEP_SEC * 2.2, beatStep === 0 ? 0.34 : 0.2);
    } else if (beatStep === 7) {
      this.playBassNote(ctx, bassRoot + 7, time, STEP_SEC * 0.9, 0.15);
    }

    // 4. 晶莹五声主旋律（A 段 bar 0..3 / B 段 bar 4..7）
    const sectionStep = globalStep % (STEPS_PER_BAR * 4);
    const mel = bar < 4 ? MELODY_A : MELODY_B;
    for (const [stepOffset, midi, len] of mel) {
      if (stepOffset === sectionStep) {
        this.playBellMelody(ctx, midi, time, len * STEP_SEC);
      }
    }

    // 5. 极轻电子刷鼓节奏（有游戏大厅生命力，不抢耳朵）
    if (beatStep === 0 || beatStep === 4) {
      this.playSoftKick(ctx, time);
    }
    if (beatStep % 2 === 1) {
      this.playSoftHat(ctx, time, 0.045);
    } else if (beatStep === 2 || beatStep === 6) {
      this.playSoftHat(ctx, time, 0.025);
    }
  }

  private playPadChord(ctx: AudioContext, notes: readonly number[], time: number, dur: number): void {
    const dest = this.padFilter!;
    for (let i = 0; i < Math.min(5, notes.length); i++) {
      const freq = midiToHz(notes[i]);
      const osc = ctx.createOscillator();
      const env = ctx.createGain();
      osc.type = i % 2 === 0 ? 'sine' : 'triangle';
      osc.frequency.setValueAtTime(freq, time);
      osc.detune.setValueAtTime((i - 1.5) * 4.5, time);

      env.gain.setValueAtTime(0.0001, time);
      env.gain.linearRampToValueAtTime(0.065, time + 0.35);
      env.gain.setValueAtTime(0.055, time + dur * 0.72);
      env.gain.exponentialRampToValueAtTime(0.0001, time + dur + 0.25);

      osc.connect(env);
      env.connect(dest);
      osc.start(time);
      osc.stop(time + dur + 0.3);
    }
  }

  private playElectricKey(
    ctx: AudioContext,
    notes: readonly number[],
    time: number,
    dur: number,
    peak: number,
  ): void {
    const dest = this.masterGain!;
    for (const n of notes) {
      const osc = ctx.createOscillator();
      const env = ctx.createGain();
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.setValueAtTime(1900, time);
      lp.frequency.exponentialRampToValueAtTime(620, time + dur);

      osc.type = 'triangle';
      osc.frequency.setValueAtTime(midiToHz(n), time);

      env.gain.setValueAtTime(0.0001, time);
      env.gain.linearRampToValueAtTime(peak / notes.length, time + 0.014);
      env.gain.exponentialRampToValueAtTime(0.0001, time + dur);

      osc.connect(lp);
      lp.connect(env);
      env.connect(dest);
      osc.start(time);
      osc.stop(time + dur + 0.04);
    }
  }

  private playBassNote(ctx: AudioContext, midi: number, time: number, dur: number, peak: number): void {
    const osc = ctx.createOscillator();
    const lp = ctx.createBiquadFilter();
    const env = ctx.createGain();

    osc.type = 'triangle';
    osc.frequency.setValueAtTime(midiToHz(midi), time);
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(280, time);

    env.gain.setValueAtTime(0.0001, time);
    env.gain.linearRampToValueAtTime(peak, time + 0.02);
    env.gain.exponentialRampToValueAtTime(0.0001, time + dur);

    osc.connect(lp);
    lp.connect(env);
    env.connect(this.masterGain!);
    osc.start(time);
    osc.stop(time + dur + 0.04);
  }

  private playBellMelody(ctx: AudioContext, midi: number, time: number, dur: number): void {
    const freq = midiToHz(midi);
    const osc = ctx.createOscillator();
    const overtone = ctx.createOscillator();
    const env = ctx.createGain();
    const overEnv = ctx.createGain();

    osc.type = 'sine';
    osc.frequency.setValueAtTime(freq, time);
    overtone.type = 'triangle';
    overtone.frequency.setValueAtTime(freq * 2, time);

    const hold = Math.max(0.18, dur);
    env.gain.setValueAtTime(0.0001, time);
    env.gain.linearRampToValueAtTime(0.11, time + 0.016);
    env.gain.exponentialRampToValueAtTime(0.0001, time + hold + 0.22);

    overEnv.gain.setValueAtTime(0.0001, time);
    overEnv.gain.linearRampToValueAtTime(0.025, time + 0.012);
    overEnv.gain.exponentialRampToValueAtTime(0.0001, time + hold * 0.65);

    osc.connect(env);
    overtone.connect(overEnv);
    env.connect(this.masterGain!);
    overEnv.connect(this.masterGain!);

    osc.start(time);
    overtone.start(time);
    osc.stop(time + hold + 0.26);
    overtone.stop(time + hold + 0.26);
  }

  private playSoftKick(ctx: AudioContext, time: number): void {
    const osc = ctx.createOscillator();
    const env = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(102, time);
    osc.frequency.exponentialRampToValueAtTime(46, time + 0.14);

    env.gain.setValueAtTime(0.0001, time);
    env.gain.linearRampToValueAtTime(0.18, time + 0.006);
    env.gain.exponentialRampToValueAtTime(0.0001, time + 0.16);

    osc.connect(env);
    env.connect(this.masterGain!);
    osc.start(time);
    osc.stop(time + 0.18);
  }

  private playSoftHat(ctx: AudioContext, time: number, peak: number): void {
    const src = ctx.createBufferSource();
    src.buffer = this.getNoiseBuffer(ctx);
    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.setValueAtTime(6200, time);
    const env = ctx.createGain();

    env.gain.setValueAtTime(0.0001, time);
    env.gain.linearRampToValueAtTime(peak, time + 0.003);
    env.gain.exponentialRampToValueAtTime(0.0001, time + 0.055);

    src.connect(hp);
    hp.connect(env);
    env.connect(this.masterGain!);
    src.start(time);
    src.stop(time + 0.07);
  }
}
