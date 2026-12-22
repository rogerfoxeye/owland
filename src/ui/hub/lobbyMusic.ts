// Original 24-bar forest theme in 6/8.
const themeUrl = new URL('../../art/forest.mp3', import.meta.url).href;
const BASE_MASTER_GAIN = 0.17;

export class LobbyMusicEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private source: AudioBufferSourceNode | null = null;
  private fadingSource: AudioBufferSourceNode | null = null;
  private loading = false;
  private theme: AudioBuffer | null = null;

  private muted = false;
  private enabled = true;
  private playing = false;
  private ducked = false;
  private disposed = false;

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

    this.playing = true;
    this.syncMasterGain(0.45);
    if (this.source || this.loading) return;
    if (this.theme) this.playTheme(ctx, this.theme);
    else void this.loadTheme(ctx);
  }

  private async loadTheme(ctx: AudioContext): Promise<void> {
    this.loading = true;
    try {
      const response = await fetch(themeUrl);
      if (!response.ok) throw new Error(String(response.status));
      const buffer = await ctx.decodeAudioData(await response.arrayBuffer());
      if (this.disposed) return;
      this.theme = buffer;
      if (this.playing && !this.source && this.masterGain) this.playTheme(ctx, buffer);
    } catch (error) {
      if (!this.disposed) console.warn('Lobby music unavailable', error);
    } finally {
      this.loading = false;
    }
  }

  private playTheme(ctx: AudioContext, buffer: AudioBuffer): void {
    this.stopFadingSourceImmediate();
    if (!this.masterGain) return;
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.loop = true;
    source.connect(this.masterGain);
    source.start();
    this.source = source;
  }

  private stopFadingSourceImmediate(): void {
    const fading = this.fadingSource;
    this.fadingSource = null;
    if (!fading) return;
    try {
      fading.onended = null;
      fading.stop();
    } catch {
      // ignore already stopped source
    }
    try {
      fading.disconnect();
    } catch {
      // ignore
    }
  }

  public stop(): void {
    this.playing = false;
    this.syncMasterGain(0.22);
    if (this.source && this.ctx) {
      const old = this.source;
      this.source = null;
      this.stopFadingSourceImmediate();
      if (this.ctx.state === 'running') {
        this.fadingSource = old;
        old.onended = () => {
          if (this.fadingSource === old) this.fadingSource = null;
          try {
            old.disconnect();
          } catch {
            // ignore
          }
        };
        try {
          old.stop(this.ctx.currentTime + 0.22);
        } catch {
          this.stopFadingSourceImmediate();
        }
      } else {
        this.fadingSource = old;
        this.stopFadingSourceImmediate();
      }
    }
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.stop();
    this.stopFadingSourceImmediate();
    if (this.ctx) {
      try {
        void this.ctx.close();
      } catch {
        // ignore
      }
      this.ctx = null;
    }
    this.masterGain = null;
    this.theme = null;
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

      master.connect(comp);
      comp.connect(ctx.destination);

      this.ctx = ctx;
      this.masterGain = master;
      return ctx;
    } catch {
      return null;
    }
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
}
