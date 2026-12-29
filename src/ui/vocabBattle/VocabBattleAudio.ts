/**
 * 《单词侏罗纪》轻量音频与英语朗读引擎
 * - 零外链：Web Audio API 程序化音效 + 浏览器 speechSynthesis 英文单词朗读
 * - 严格遵守全局静音设置，安全释放 AudioContext
 */

export type DinoTier = 1 | 2 | 3 | 4;
export type JurassicSkillId = 'meteor' | 'shield' | 'reinforce';

export class VocabBattleAudio {
  private ctx: AudioContext | null = null;
  private muted = false;
  private voiceEnabled = true;
  private cachedEnVoice: SpeechSynthesisVoice | null = null;

  public constructor(initialMuted = false) {
    this.muted = initialMuted;
  }

  public setMuted(muted: boolean): void {
    this.muted = muted;
    if (muted) {
      this.cancelSpeech();
    }
  }

  public isMuted(): boolean {
    return this.muted;
  }

  public setVoiceEnabled(enabled: boolean): void {
    this.voiceEnabled = enabled;
    if (!enabled) {
      this.cancelSpeech();
    }
  }

  public isVoiceEnabled(): boolean {
    return this.voiceEnabled;
  }

  public unlock(): void {
    if (typeof window === 'undefined') return;
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (AudioCtx) {
        try {
          this.ctx = new AudioCtx();
        } catch {
          this.ctx = null;
        }
      }
    }
    if (this.ctx && this.ctx.state === 'suspended') {
      void this.ctx.resume().catch(() => {});
    }
  }

  private getCtx(): AudioContext | null {
    if (this.muted) return null;
    if (!this.ctx) this.unlock();
    if (!this.ctx || this.ctx.state !== 'running') return null;
    return this.ctx;
  }

  private tone(
    freq: number,
    endFreq: number,
    durationSec: number,
    type: OscillatorType,
    gainPeak: number,
    delaySec = 0,
  ): void {
    const ctx = this.getCtx();
    if (!ctx) return;
    const now = ctx.currentTime + delaySec;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(Math.max(40, freq), now);
    if (endFreq !== freq) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(40, endFreq), now + durationSec);
    }
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(gainPeak, now + Math.min(0.02, durationSec * 0.25));
    gain.gain.exponentialRampToValueAtTime(0.0001, now + durationSec);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + durationSec + 0.02);
  }

  public playCorrect(streak: number): void {
    const step = Math.min(streak, 8);
    const base = 440 * Math.pow(1.06, step);
    this.tone(base, base * 1.02, 0.11, 'triangle', 0.12, 0);
    this.tone(base * 1.25, base * 1.28, 0.16, 'triangle', 0.13, 0.07);
    if (streak >= 5) {
      this.tone(base * 1.5, base * 1.52, 0.22, 'sine', 0.11, 0.13);
    }
  }

  public playWrong(): void {
    this.tone(240, 175, 0.14, 'sawtooth', 0.075, 0);
    this.tone(180, 130, 0.18, 'triangle', 0.07, 0.09);
  }

  public playSummon(tier: DinoTier): void {
    switch (tier) {
      case 1: // 剑龙：轻快踏步
        this.tone(310, 390, 0.1, 'triangle', 0.09, 0);
        break;
      case 2: // 三角龙：沉稳冲撞
        this.tone(190, 260, 0.15, 'sawtooth', 0.09, 0);
        this.tone(260, 220, 0.12, 'triangle', 0.08, 0.08);
        break;
      case 3: // 翼龙：高频俯冲鸣叫
        this.tone(720, 520, 0.14, 'sine', 0.09, 0);
        this.tone(640, 880, 0.16, 'triangle', 0.08, 0.09);
        break;
      case 4: // 霸王龙：低沉吼声
        this.tone(150, 82, 0.34, 'sawtooth', 0.14, 0);
        this.tone(220, 110, 0.28, 'square', 0.07, 0.05);
        this.tone(520, 680, 0.2, 'triangle', 0.09, 0.18);
        break;
    }
  }

  public playSkill(skill: JurassicSkillId): void {
    if (skill === 'meteor') {
      this.tone(520, 95, 0.42, 'sawtooth', 0.14, 0);
      this.tone(160, 58, 0.45, 'triangle', 0.16, 0.16);
    } else if (skill === 'shield') {
      this.tone(360, 660, 0.22, 'sine', 0.12, 0);
      this.tone(540, 880, 0.28, 'triangle', 0.1, 0.1);
    } else {
      // reinforce horn
      this.tone(330, 330, 0.13, 'triangle', 0.11, 0);
      this.tone(440, 440, 0.14, 'triangle', 0.12, 0.11);
      this.tone(554, 660, 0.24, 'triangle', 0.13, 0.22);
    }
  }

  public playHit(): void {
    this.tone(165, 90, 0.07, 'square', 0.04, 0);
  }

  public playVictory(): void {
    const notes = [523.25, 659.25, 783.99, 1046.5];
    notes.forEach((f, idx) => {
      this.tone(f, f * 1.01, 0.22, 'triangle', 0.13, idx * 0.11);
    });
  }

  public playDefeat(): void {
    const notes = [392, 349.23, 329.63, 261.63];
    notes.forEach((f, idx) => {
      this.tone(f, f * 0.98, 0.24, 'triangle', 0.1, idx * 0.14);
    });
  }

  private pickEnVoice(synth: SpeechSynthesis): SpeechSynthesisVoice | null {
    if (this.cachedEnVoice) return this.cachedEnVoice;
    let voices: SpeechSynthesisVoice[] = [];
    try {
      voices = synth.getVoices();
    } catch {
      return null;
    }
    if (!voices.length) return null;
    let best: SpeechSynthesisVoice | null = null;
    let bestScore = -1;
    for (const v of voices) {
      const lang = (v.lang || '').toLowerCase();
      if (!lang.startsWith('en')) continue;
      let score = 1;
      if (lang === 'en-us') score += 5;
      else if (lang === 'en-gb') score += 4;
      const name = (v.name || '').toLowerCase();
      if (name.includes('natural') || name.includes('google') || name.includes('samantha') || name.includes('aria')) {
        score += 4;
      }
      if (v.localService) score += 1;
      if (score > bestScore) {
        bestScore = score;
        best = v;
      }
    }
    this.cachedEnVoice = best;
    return best;
  }

  public speakWord(word: string, force = false): void {
    if (this.muted) return;
    if (!force && !this.voiceEnabled) return;
    const text = word.trim();
    if (!text) return;
    if (typeof window === 'undefined' || !('speechSynthesis' in window) || typeof SpeechSynthesisUtterance === 'undefined') {
      return;
    }
    try {
      const synth = window.speechSynthesis;
      synth.cancel();
      const utt = new SpeechSynthesisUtterance(text);
      utt.lang = 'en-US';
      utt.rate = 0.94;
      utt.pitch = 1.02;
      const voice = this.pickEnVoice(synth);
      if (voice) utt.voice = voice;
      synth.speak(utt);
    } catch {
      // 浏览器禁止或不支持语音朗读时静默忽略
    }
  }

  public cancelSpeech(): void {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    try {
      window.speechSynthesis.cancel();
    } catch {
      // ignore
    }
  }

  public dispose(): void {
    this.cancelSpeech();
    if (this.ctx) {
      void this.ctx.close().catch(() => {});
      this.ctx = null;
    }
  }
}
