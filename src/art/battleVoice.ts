/**
 * IRON CLASH // 机甲对战终局嘲讽语音引擎 (`src/art/battleVoice.ts`)
 *
 * - 战斗过程中全程零播报、零语音字幕弹窗（仅保留打击/大招/格挡 SFX）
 * - 仅在 KO 或时间判定终局（`event === 'ko'`）时，由获胜机甲说一句短促俏皮的嘲讽台词
 * - 播放本地预合成的高表现力神经中文语音 MP3（`./audio/voice/manifest.json`，100% 离线零外链 CDN）
 * - 说话人角标、字幕色与音色严格归属获胜机甲 `speakerMechaId`（`valkyrie` / `ronin` / `titan` / `phantom`）
 * - 仅受静音开关与 `owland_quiz_voice_on` 控制；终局台词不被冷却或旧状态拦截
 * - Headless / Node 环境 100% 安全静默 no-op
 */

import { getCachedVoiceManifest, loadVoiceManifest, unlockHtmlAudioElement } from '../audio/voiceManifest';
import { MECHA_REGISTRY } from '../config/mechas';

export type BattleVoicePersona = 'rival' | 'warm';

export type BattleVoiceEvent =
  | 'match_start'
  | 'big_hit'
  | 'combo'
  | 'parry'
  | 'guard_crush'
  | 'fist_clash'
  | 'ult'
  | 'ko';

export interface BattleVoiceOptions {
  /** 触发动作或得分的席位（p1=左席玩家, p2=右席宿敌） */
  readonly actor?: 'p1' | 'p2';
  /** 释放大招或触发动作的机甲原型 ID */
  readonly mechaId?: string;
  /** 实际说话人角标/音色归属的机甲原型 ID（终局嘲讽传获胜机甲 id） */
  readonly speakerMechaId?: string;
  /** 终局是否由玩家 p1 获胜（兼容字段，终局统一使用获胜机甲嘲讽词库） */
  readonly p1Won?: boolean;
  /** 当前连击数（可选） */
  readonly comboCount?: number;
}

const VOICE_STORAGE_KEY = 'owland_quiz_voice_on';

const STALE_SPEAKING_TIMEOUT_MS = 5500;
const KO_SUBTITLE_DURATION_MS = 3400;

export const BATTLE_VOICE_PRIORITIES: Readonly<Record<BattleVoiceEvent, number>> = {
  ko: 100,
  ult: 85,
  guard_crush: 75,
  parry: 70,
  fist_clash: 65,
  match_start: 60,
  combo: 45,
  big_hit: 35,
};

/** 终局获胜机甲统一嘲讽词库（短促俏皮、适合五年级兄妹互怼，零脏话与人身攻击） */
export const VICTORY_TAUNT_LINES: readonly string[] = [
  '你以为你能赢？',
  '回去喝奶吧！',
  '就这？太轻松了！',
  '再练十年再来吧！',
  '我还没认真打呢！',
  '闭着眼都能赢你！',
  '下次记得热身哦！',
  '输了不许哭鼻子！',
  '这么快就倒下啦？',
  '想赢我？早着呢！',
];

interface PerspectiveLines {
  readonly p1: readonly string[];
  readonly p2: readonly string[];
}

interface EventLineBank {
  readonly match_start: readonly string[];
  readonly big_hit: PerspectiveLines;
  readonly combo: PerspectiveLines;
  readonly parry: PerspectiveLines;
  readonly guard_crush: PerspectiveLines;
  readonly fist_clash: readonly string[];
  readonly ultGeneric: readonly string[];
  readonly ultByMecha: Readonly<Record<string, readonly string[]>>;
  readonly ko: {
    readonly p1Won: readonly string[];
    readonly p2Won: readonly string[];
  };
}

const EMPTY_LINES: readonly string[] = [];
const EMPTY_PERSPECTIVE: PerspectiveLines = { p1: EMPTY_LINES, p2: EMPTY_LINES };

const DISABLED_MID_BATTLE_BANK: EventLineBank = {
  match_start: EMPTY_LINES,
  big_hit: EMPTY_PERSPECTIVE,
  combo: EMPTY_PERSPECTIVE,
  parry: EMPTY_PERSPECTIVE,
  guard_crush: EMPTY_PERSPECTIVE,
  fist_clash: EMPTY_LINES,
  ultGeneric: EMPTY_LINES,
  ultByMecha: {},
  ko: {
    p1Won: VICTORY_TAUNT_LINES,
    p2Won: VICTORY_TAUNT_LINES,
  },
};

export const BATTLE_VOICE_LINES: Readonly<Record<BattleVoicePersona, EventLineBank>> = {
  rival: DISABLED_MID_BATTLE_BANK,
  warm: DISABLED_MID_BATTLE_BANK,
};

const TOP_NATURAL_ZH_PATTERNS: readonly RegExp[] = [/xiaoxiao/i, /晓晓/, /yunxi/i, /云希/];
const NATURAL_ZH_PATTERNS: readonly RegExp[] = [
  /xiaoyi/i,
  /晓伊/,
  /yunjian/i,
  /云健/,
  /yunyang/i,
  /云扬/,
  /xiaochen/i,
  /xiaohan/i,
  /xiaoxuan/i,
  /ting-?ting/i,
  /婷婷/,
  /natural/i,
  /neural/i,
  /online/i,
  /microsoft/i,
];

function getSpeechSynth(): SpeechSynthesis | null {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return null;
  if (typeof SpeechSynthesisUtterance === 'undefined') return null;
  try {
    return window.speechSynthesis ?? null;
  } catch {
    return null;
  }
}

function readVoiceEnabled(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const raw = window.localStorage.getItem(VOICE_STORAGE_KEY);
    if (raw === null) return true;
    const normalized = raw.trim().toLowerCase();
    return normalized !== '0' && normalized !== 'false' && normalized !== 'off';
  } catch {
    return true;
  }
}

function scoreZhVoice(voice: SpeechSynthesisVoice): number {
  const lang = (voice.lang || '').toLowerCase();
  if (!lang.startsWith('zh')) return -1;
  const name = voice.name || '';
  let score = 10;
  if (lang === 'zh-cn' || lang === 'zh_cn' || lang === 'zh-hans-cn') score += 45;
  else if (lang.startsWith('zh-hans') || lang === 'zh-sg') score += 28;
  else if (lang.startsWith('zh-tw') || lang.startsWith('zh-hk')) score += 16;

  if (TOP_NATURAL_ZH_PATTERNS.some((re) => re.test(name))) score += 40;
  else if (NATURAL_ZH_PATTERNS.some((re) => re.test(name))) score += 20;
  if (voice.localService) score += 4;
  return score;
}

function selectBestZhVoice(synth: SpeechSynthesis): SpeechSynthesisVoice | null {
  let voices: SpeechSynthesisVoice[] = [];
  try {
    voices = synth.getVoices();
  } catch {
    return null;
  }
  let best: SpeechSynthesisVoice | null = null;
  let bestScore = -1;
  for (const voice of voices) {
    const s = scoreZhVoice(voice);
    if (s > bestScore) {
      bestScore = s;
      best = voice;
    }
  }
  return best;
}

function nowMillis(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

function resolveMechaBadgeMeta(mechaId: string | undefined, actor?: 'p1' | 'p2'): { label: string; color: string } {
  const def = mechaId ? MECHA_REGISTRY[mechaId] : undefined;
  if (def) {
    return {
      label: def.voiceProfile?.label ?? def.displayName,
      color: def.voiceProfile?.color ?? def.themeCss.accentSoft ?? def.themeCss.accent,
    };
  }
  return {
    label: '胜者',
    color: actor === 'p2' ? '#fb923c' : '#c084fc',
  };
}

export class BattleVoiceEngine {
  private muted: boolean;
  private cachedVoice: SpeechSynthesisVoice | null = null;
  private voicesListenerAttached = false;
  private readonly lastLineIndex = new Map<string, number>();
  private utteranceSeq = 0;
  private activeClipSeq = 0;
  private pillEl: HTMLDivElement | null = null;
  private pillSpeakerEl: HTMLSpanElement | null = null;
  private pillTextEl: HTMLSpanElement | null = null;
  private hideTimer: number | null = null;
  private activeClearTimer: number | null = null;
  private voiceAudio: HTMLAudioElement | null = null;

  constructor(initialMuted = false) {
    this.muted = Boolean(initialMuted);
    void loadVoiceManifest();
  }

  public unlock(): void {
    void loadVoiceManifest();
    const audio = this.ensureVoiceAudio();
    if (audio) {
      unlockHtmlAudioElement(audio);
    }
  }

  public setMuted(muted: boolean): void {
    this.muted = Boolean(muted);
    if (this.muted) {
      this.cancel();
    }
  }

  public isMuted(): boolean {
    return this.muted;
  }

  public cancel(): void {
    this.utteranceSeq += 1;
    if (this.hideTimer !== null && typeof window !== 'undefined') {
      window.clearTimeout(this.hideTimer);
      this.hideTimer = null;
    }
    if (this.activeClearTimer !== null && typeof window !== 'undefined') {
      window.clearTimeout(this.activeClearTimer);
      this.activeClearTimer = null;
    }
    if (this.voiceAudio) {
      try {
        this.voiceAudio.pause();
        this.voiceAudio.currentTime = 0;
      } catch {
        // ignore
      }
    }
    if (this.pillEl) {
      this.pillEl.style.opacity = '0';
      this.pillEl.style.transform = 'translate(-50%, 8px)';
    }
  }

  public stop(): void {
    this.cancel();
  }

  /**
   * 仅允许终局（`event === 'ko'`，涵盖 KO 与时间判定）播放获胜机甲嘲讽语音与字幕：
   * - 任何战中事件一律直接静默返回 false（防御纵深，无论 rival / warm 人设）
   * - 终局嘲讽不被冷却或旧播放状态拦截，播放前先清理上一条音频/定时器防重叠
   * - 仍严格遵循静音开关、`owland_quiz_voice_on` 与 Headless 安全 no-op
   */
  public speak(event: BattleVoiceEvent, options?: BattleVoiceOptions): boolean {
    if (event !== 'ko') return false;
    if (this.muted) return false;
    if (!readVoiceEnabled()) return false;
    if (typeof window === 'undefined' || typeof document === 'undefined') return false;

    const text = this.pickLine(VICTORY_TAUNT_LINES, 'ko:taunt');
    if (!text) return false;

    this.cancel();
    const seq = ++this.utteranceSeq;
    const speakerId = options?.speakerMechaId ?? options?.mechaId;

    this.playBattleVoiceClip(text, speakerId, seq);
    this.showCommsSubtitle(text, speakerId, options?.actor);

    this.activeClearTimer = window.setTimeout(() => {
      this.activeClearTimer = null;
    }, STALE_SPEAKING_TIMEOUT_MS);

    return true;
  }

  public dispose(): void {
    this.cancel();
    this.voiceAudio = null;
    if (this.pillEl) {
      this.pillEl.remove();
      this.pillEl = null;
      this.pillSpeakerEl = null;
      this.pillTextEl = null;
    }
    this.cachedVoice = null;
    this.voicesListenerAttached = false;
  }

  private ensureVoiceAudio(): HTMLAudioElement | null {
    if (typeof window === 'undefined' || typeof Audio === 'undefined') return null;
    if (!this.voiceAudio) {
      const audio = new Audio();
      audio.preload = 'auto';
      audio.volume = 0.95;
      this.voiceAudio = audio;
    }
    return this.voiceAudio;
  }

  private playUrlNow(url: string, seq: number): void {
    if (seq !== this.utteranceSeq || this.muted || !readVoiceEnabled()) return;
    const audio = this.ensureVoiceAudio();
    if (!audio) return;
    try {
      this.activeClipSeq = seq;
      audio.pause();
      audio.currentTime = 0;
      audio.src = url;
      audio.volume = 0.95;
      void audio.play().catch(() => {
        // 忽略受限环境或自动播放策略拒绝
      });
    } catch {
      // ignore
    }
  }

  private playBattleVoiceClip(text: string, mechaId: string | undefined, seq: number): void {
    if (this.muted || !readVoiceEnabled()) return;
    const resolveUrl = (battleMap: Record<string, string> | undefined): string | undefined => {
      if (!battleMap) return undefined;
      const def = mechaId ? MECHA_REGISTRY[mechaId] : undefined;
      const voiceKey = (def?.voiceProfile?.voiceKey ?? mechaId ?? '').trim().toLowerCase();
      return (voiceKey ? battleMap[`${voiceKey}:${text}`] : undefined) ?? battleMap[`default:${text}`];
    };
    const cached = getCachedVoiceManifest();
    if (cached) {
      const url = resolveUrl(cached.battle);
      if (!url) return;
      this.playUrlNow(url, seq);
      return;
    }
    void loadVoiceManifest().then((manifest) => {
      if (seq !== this.utteranceSeq || this.muted || !readVoiceEnabled()) return;
      const url = resolveUrl(manifest?.battle);
      if (!url) return;
      this.playUrlNow(url, seq);
    });
  }

  private showCommsSubtitle(text: string, mechaId?: string, actor?: 'p1' | 'p2'): void {
    if (typeof document === 'undefined') return;
    if (!this.pillEl) {
      const pill = document.createElement('div');
      pill.style.position = 'fixed';
      pill.style.left = '50%';
      pill.style.bottom = 'max(72px, 12vh)';
      pill.style.transform = 'translate(-50%, 8px)';
      pill.style.zIndex = '95';
      pill.style.maxWidth = 'min(520px, 88vw)';
      pill.style.padding = '7px 14px';
      pill.style.display = 'flex';
      pill.style.alignItems = 'center';
      pill.style.gap = '8px';
      pill.style.borderRadius = '4px';
      pill.style.border = '1px solid rgba(253, 224, 71, 0.85)';
      pill.style.background = 'rgba(8, 12, 22, 0.88)';
      pill.style.backdropFilter = 'blur(6px)';
      pill.style.color = '#f8fafc';
      pill.style.fontFamily = "'Segoe UI', system-ui, sans-serif";
      pill.style.fontSize = '13.5px';
      pill.style.fontWeight = '700';
      pill.style.pointerEvents = 'none';
      pill.style.opacity = '0';
      pill.style.transition = 'opacity 180ms ease, transform 180ms ease';

      const speaker = document.createElement('span');
      speaker.style.fontSize = '11px';
      speaker.style.fontWeight = '900';
      speaker.style.whiteSpace = 'nowrap';
      const body = document.createElement('span');
      pill.append(speaker, body);
      document.body.appendChild(pill);
      this.pillEl = pill;
      this.pillSpeakerEl = speaker;
      this.pillTextEl = body;
    }

    const meta = resolveMechaBadgeMeta(mechaId, actor);
    this.pillSpeakerEl!.textContent = `[${meta.label}]`;
    this.pillSpeakerEl!.style.color = meta.color;
    this.pillEl.style.borderColor = meta.color;
    this.pillTextEl!.textContent = text;
    this.pillEl.style.opacity = '1';
    this.pillEl.style.transform = 'translate(-50%, 0)';

    if (this.hideTimer !== null) window.clearTimeout(this.hideTimer);
    this.hideTimer = window.setTimeout(() => {
      if (this.pillEl) {
        this.pillEl.style.opacity = '0';
        this.pillEl.style.transform = 'translate(-50%, 8px)';
      }
      this.hideTimer = null;
    }, KO_SUBTITLE_DURATION_MS);
  }

  private resolveLinePool(
    _persona: BattleVoicePersona,
    event: BattleVoiceEvent,
    _options?: BattleVoiceOptions,
  ): { readonly pool: readonly string[]; readonly key: string } {
    if (event === 'ko') {
      return { pool: VICTORY_TAUNT_LINES, key: 'ko:taunt' };
    }
    return { pool: EMPTY_LINES, key: '' };
  }

  private pickLine(pool: readonly string[], key: string): string {
    if (pool.length === 0) return '';
    if (pool.length === 1) return pool[0];
    const prev = this.lastLineIndex.get(key) ?? -1;
    let idx = Math.floor(Math.random() * pool.length);
    if (idx === prev) {
      idx = (idx + 1 + Math.floor(Math.random() * (pool.length - 1))) % pool.length;
    }
    this.lastLineIndex.set(key, idx);
    return pool[idx];
  }

  private attachVoicesListener(): void {
    void this.voicesListenerAttached;
  }
}
