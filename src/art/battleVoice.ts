/**
 * IRON CLASH // 机甲对战嘴硬宿敌风中文语音引擎 (`src/art/battleVoice.ts`)
 *
 * - 播放本地预合成的高表现力神经中文语音 MP3（`./audio/voice/manifest.json`，100% 离线零外链 CDN）
 * - 说话人角标优先取 `speakerMechaId`（宿敌发声恒归属对手 p2；大招归属释放者本身）
 * - 与答题教练 `localStorage` 偏好实时联动（`owland_quiz_voice_on` / `owland_quiz_persona`）
 * - 严格防吵冷却（普通事件 >= 3800ms）、优先级抢占（>= 75 可打断）、序列号守卫防迟到事件误释放
 * - Headless / Node 环境 100% 安全静默 no-op
 */

import { getCachedVoiceManifest, loadVoiceManifest, unlockHtmlAudioElement } from '../audio/voiceManifest';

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
  /** 实际说话人角标/音色归属的机甲原型 ID（宿敌台词传 p2.id，大招传释放者 id） */
  readonly speakerMechaId?: string;
  /** 终局是否由玩家 p1 获胜（用于 `ko` 区分破防/得意台词） */
  readonly p1Won?: boolean;
  /** 当前连击数（可选） */
  readonly comboCount?: number;
}

const VOICE_STORAGE_KEY = 'owland_quiz_voice_on';
const PERSONA_STORAGE_KEY = 'owland_quiz_persona';

const NORMAL_GLOBAL_COOLDOWN_MS = 3800;
const HIGH_PRIORITY_THRESHOLD = 75;
const STALE_SPEAKING_TIMEOUT_MS = 5500;

const UTTERANCE_VOLUME = 0.78;
const UTTERANCE_RATE = 1.12;
const UTTERANCE_PITCH = 1.06;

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

const HIGH_PRIORITY_SAME_EVENT_COOLDOWN_MS: Readonly<Partial<Record<BattleVoiceEvent, number>>> = {
  ko: 2600,
  ult: 2000,
  guard_crush: 1800,
};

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

export const BATTLE_VOICE_LINES: Readonly<Record<BattleVoicePersona, EventLineBank>> = {
  rival: {
    match_start: [
      '别睡了，开打！',
      '准备挨揍没？',
      '又来送分啦？',
      '输了别哭哦！',
      '闭眼都能赢你！',
    ],
    big_hit: {
      p1: [
        '蒙中一下而已！',
        '不疼，像挠痒！',
        '你也就这点劲？',
        '不算，我走神了！',
        '下一下还给你！',
      ],
      p2: [
        '就这？',
        '你睡着了吗？',
        '你是9漏鱼吧！',
        '乱选都比你对！',
        '你只会干饭吗？',
        '用脚躲的吧？',
        '我奶奶都比你快！',
      ],
    },
    combo: {
      p1: [
        '偷袭算啥本事！',
        '停！这不公平！',
        '肯定卡了，不算！',
        '蒙这么多下？',
      ],
      p2: [
        '还不如去睡觉！',
        '只会干饭吗？',
        '你这叫在打架？',
        '站着让我打呢？',
      ],
    },
    parry: {
      p1: [
        '蒙中一次而已！',
        '故意放慢让你的！',
        '得意啥，下招呢！',
        '算你走运！',
      ],
      p2: [
        '就这速度？',
        '看穿咯，太慢！',
        '闭眼都能挡！',
        '打不着，气不气？',
      ],
    },
    guard_crush: {
      p1: [
        '这盾纸糊的？',
        '不许趁机打我！',
        '肯定没充饱电！',
        '没盾一样赢你！',
      ],
      p2: [
        '纸糊的盾呀？',
        '盾碎咯，快跑吧！',
        '还扛？笑死我！',
        '盾都碎了还硬顶？',
      ],
    },
    fist_clash: [
      '就这点力气？',
      '你没吃饭吧？',
      '手抖了吧你！',
      '快认输算了！',
      '顶不住就别硬撑！',
    ],
    ultGeneric: [
      '就这？接大招！',
      '躲得掉算我输！',
      '闭眼吃这招吧！',
      '醒醒，大的来了！',
    ],
    ultByMecha: {
      valkyrie: [
        '慢得像蜗牛，接招！',
        '眨眼你就没了！',
        '电浆裂空，睡吧！',
        '雷霆直拳，躲啊！',
      ],
      ronin: [
        '逼我拔刀？算你狠！',
        '一刀送你去睡觉！',
        '煌金陨星，接好！',
        '看清没？太慢了！',
      ],
      titan: [
        '小身板扛得住吗？',
        '直接压成饼！',
        '熔核崩山，跑啊！',
        '地板都抖了，怕没？',
      ],
      phantom: [
        '跟得上影子没？',
        '看后面呢，睡着了？',
        '断界零闪，再见！',
        '太慢，我在背后！',
      ],
    },
    ko: {
      p1Won: [
        '不算！重来！',
        '手滑了，不算数！',
        '蒙赢的，得意啥！',
        '我让你的而已！',
        '下局让你原形毕露！',
      ],
      p2Won: [
        '就这？',
        '你睡着了吗？',
        '乱选都比你对！',
        '你还不如去睡觉！',
        '你只会干饭吗？',
        '赢你真没意思！',
      ],
    },
  },
  warm: {
    match_start: [
      '开局哨响！双机就位，精彩对决马上开始！',
      '欢迎来到铁甲赛场！两台机甲气势拉满！',
      '全场准备，比赛开始！看谁先拿下第一分！',
      '能量满格，蓄势待发！一起燃起来吧！',
    ],
    big_hit: {
      p1: [
        '漂亮的强攻！这一击正中目标！',
        '哇，好猛的爆发力！节奏完全握在手里！',
        '干得漂亮！这波重击打出了气势！',
        '太准了！这一拳简直势不可挡！',
      ],
      p2: [
        '哇，对手抓住了空档！快调整架势稳住！',
        '小心这一波重击！深呼吸准备反击！',
        '好凶的进攻！赶紧拉开距离重新找手感！',
        '对手来势汹汹，咱们稳住防守再找机会！',
      ],
    },
    combo: {
      p1: [
        '哇塞！连击停不下来！全场沸腾啦！',
        '行云流水的连续进攻！手感火热到发烫！',
        '太秀了！一波流打出了冠军级节奏！',
        '节奏满分！稳稳把优势继续扩大！',
      ],
      p2: [
        '对手打出一波连击，快找准时机断掉节奏！',
        '沉住气！抓一个破绽就能瞬间逆转！',
        '别慌张，守住下一招就能打断连击！',
        '考验防守的时刻到了，稳扎稳打！',
      ],
    },
    parry: {
      p1: [
        '漂亮反击！这记完美弹反帅呆了！',
        '时机卡得太绝了！教科书级别的防守！',
        '铜墙铁壁！瞬间逆转攻守态势！',
        '哇哦，毫秒级预判！全场都要起立鼓掌了！',
      ],
      p2: [
        '对手这记弹反真机敏！下次加点假动作！',
        '漂亮的对峙！刚才那一下被对手读到啦！',
        '险些得分！换个进攻节奏继续冲！',
        '好快的反应速度，比赛越来越精彩了！',
      ],
    },
    guard_crush: {
      p1: [
        '轰碎防线！护盾彻底被击穿了！',
        '超级破防！绝佳的追击窗口出现啦！',
        '太霸气了！直接打穿对手的铁壁！',
        '势不可挡！这一拳震开了全部防御！',
      ],
      p2: [
        '护盾碎裂啦！快拉开身位等待重启！',
        '注意保护！暂避锋芒等护盾恢复！',
        '防线告急！用灵活走位躲开这波追击！',
        '挺住挺住！撑过几秒就能重新反攻！',
      ],
    },
    fist_clash: [
      '双拳硬碰硬！火星像烟花一样炸开了！',
      '针尖对麦芒！两台机甲谁也不肯让步！',
      '太燃了！这是纯粹力量的巅峰角力！',
      '哇，拳锋对撞的冲击波太震撼啦！',
    ],
    ultGeneric: [
      '终极必杀释放！全场气氛燃到顶点！',
      '满能爆发！这一招气势太惊人啦！',
      '决定胜负的高光时刻，准备见证奇迹！',
      '能量轰鸣！超级绝招震撼登场！',
    ],
    ultByMecha: {
      valkyrie: [
        '女武神终极必杀，电浆裂空爆发！',
        '紫色雷霆撕裂夜空！太震撼啦！',
        '能量满格释放！电浆直拳势不可挡！',
        '闪电般的速度！这就是女武神的绝技！',
      ],
      ronin: [
        '黑金暗影终极奥义，煌金陨星降临！',
        '金色刀光划破长空！太帅气了！',
        '千锤百炼的一击！暗影拔刀决胜！',
        '光芒万丈！整座停机坪都被照亮啦！',
      ],
      titan: [
        '泰坦终极必杀，熔核崩山来袭！',
        '地动山摇！这就是重装机甲的力量！',
        '熔岩冲击波震撼全场！气势如虹！',
        '重锤压阵！感受泰坦的钢铁轰鸣吧！',
      ],
      phantom: [
        '幻影终极绝技，断界零闪启动！',
        '疾如闪电的残影连斩！眼花缭乱！',
        '空间闪烁突击！幻影展现极限速度！',
        '双刃破空，一气呵成的华丽连闪！',
      ],
    },
    ko: {
      p1Won: [
        '精彩绝伦！恭喜你拿下本局胜利！',
        '漂亮翻盘！实力和冷静都满分！',
        '全场欢呼！冠军荣耀属于这一刻！',
        '打得太棒了！期待你下一场更精彩的发挥！',
      ],
      p2Won: [
        '惜败一局没关系！刚才的攻防非常精彩！',
        '好可惜，差一点就赢了！再战一局一定行！',
        '越战越勇！休息一下再来挑战对手吧！',
        '精彩的较量！你的节奏越来越好了！',
      ],
    },
  },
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

function readPersona(): BattleVoicePersona {
  if (typeof window === 'undefined') return 'rival';
  try {
    const raw = window.localStorage.getItem(PERSONA_STORAGE_KEY);
    if (raw === null) return 'rival';
    return raw.trim().toLowerCase() === 'warm' ? 'warm' : 'rival';
  } catch {
    return 'rival';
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

const MECHA_COMMS_HZ: Readonly<Record<string, number>> = {
  titan: 148,
  ronin: 245,
  valkyrie: 302,
  phantom: 348,
};

const MECHA_BADGE_META: Readonly<Record<string, { label: string; color: string }>> = {
  valkyrie: { label: '珍珠女武神', color: '#c084fc' },
  ronin: { label: '黑金暗影', color: '#fb923c' },
  titan: { label: '赤铸泰坦', color: '#f87171' },
  phantom: { label: '苍刃幻影', color: '#38bdf8' },
};

export class BattleVoiceEngine {
  private muted: boolean;
  private cachedVoice: SpeechSynthesisVoice | null = null;
  private voicesListenerAttached = false;
  private lastSpokeMs = -100000;
  private readonly lastEventMs = new Map<BattleVoiceEvent, number>();
  private readonly lastLineIndex = new Map<string, number>();
  private activePriority = 0;
  private lastEvent: BattleVoiceEvent | null = null;
  private lastActor: 'p1' | 'p2' | null = null;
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
    this.activePriority = 0;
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
   * 彻底停用机械 TTS 朗读：改为「机甲无线电拟声律动 + 轻盈冷嘲弹幕字幕」
   * - 按机体原型区分音高（泰坦低沉重音 / 暗影凌厉 / 女武神清亮 / 幻影灵动）
   * - Headless / Node 环境 100% 静默安全 no-op
   */
  public speak(event: BattleVoiceEvent, options?: BattleVoiceOptions): boolean {
    if (this.muted) return false;
    if (!readVoiceEnabled()) return false;
    if (typeof window === 'undefined' || typeof document === 'undefined') return false;

    const nowMs = nowMillis();
    const priority = BATTLE_VOICE_PRIORITIES[event];
    const isHighPriority = priority >= HIGH_PRIORITY_THRESHOLD;
    const isActive = this.activePriority > 0 && nowMs - this.lastSpokeMs < STALE_SPEAKING_TIMEOUT_MS;

    if (isHighPriority) {
      const sameEventCd = HIGH_PRIORITY_SAME_EVENT_COOLDOWN_MS[event] ?? 1500;
      const prevEventAt = this.lastEventMs.get(event) ?? -100000;
      if (nowMs - prevEventAt < sameEventCd) return false;
      if (isActive && priority <= this.activePriority) return false;
    } else {
      if (nowMs - this.lastSpokeMs < NORMAL_GLOBAL_COOLDOWN_MS) return false;
      if (isActive && this.activePriority >= priority) return false;
    }

    const persona = readPersona();
    const { pool, key } = this.resolveLinePool(persona, event, options);
    let text = this.pickLine(pool, key);

    // 超短连续嘲讽接话（4~9字，一秒扫完）
    if (persona === 'rival') {
      const actor = options?.actor ?? 'p1';
      if (event === 'big_hit' && this.lastEvent === 'guard_crush' && this.lastActor === actor) {
        text = actor === 'p2' ? '没盾还愣？去睡觉！' : '趁没盾偷袭算啥！';
      } else if (event === 'parry' && this.lastEvent === 'big_hit' && this.lastActor !== actor) {
        text = actor === 'p2' ? '打中一下就飘了？' : '就这？全挡住咯！';
      } else if (event === 'combo' && this.lastEvent === 'big_hit' && this.lastActor === actor) {
        text = actor === 'p2' ? '还不如去睡觉！' : '偷袭连打不算数！';
      } else if (
        event === 'ko' &&
        this.lastEvent === 'ult' &&
        nowMs - this.lastSpokeMs < 8000 &&
        ((options?.p1Won && this.lastActor === 'p1') || (!options?.p1Won && this.lastActor === 'p2'))
      ) {
        text = options?.p1Won
          ? '开大蒙赢，不算！'
          : '大招都躲不开？';
      }
    }

    if (!text) return false;
    this.lastEvent = event;
    this.lastActor = options?.actor ?? null;

    const seq = ++this.utteranceSeq;
    const speakerId = options?.speakerMechaId ?? options?.mechaId;
    const voiceKeyId = event === 'ult' ? (options?.mechaId ?? speakerId) : speakerId;
    this.activePriority = priority;
    this.lastSpokeMs = nowMs;
    this.lastEventMs.set(event, nowMs);

    this.playBattleVoiceClip(text, voiceKeyId, seq);
    this.showCommsSubtitle(text, speakerId, options?.actor, event === 'ko');

    if (this.activeClearTimer !== null) window.clearTimeout(this.activeClearTimer);
    this.activeClearTimer = window.setTimeout(() => {
      if (this.utteranceSeq === seq) {
        this.activePriority = 0;
      }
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
      const release = (): void => {
        if (this.activeClipSeq !== this.utteranceSeq) return;
        if (audio.ended || audio.error) {
          this.activePriority = 0;
        }
      };
      audio.addEventListener('ended', release);
      audio.addEventListener('error', release);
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
        if (seq === this.utteranceSeq) {
          this.activePriority = 0;
        }
      });
    } catch {
      if (seq === this.utteranceSeq) {
        this.activePriority = 0;
      }
    }
  }

  private playBattleVoiceClip(text: string, mechaId: string | undefined, seq: number): void {
    if (this.muted || !readVoiceEnabled()) return;
    const resolveUrl = (battleMap: Record<string, string> | undefined): string | undefined => {
      if (!battleMap) return undefined;
      const mechaKey = (mechaId ?? '').trim().toLowerCase();
      return (mechaKey ? battleMap[`${mechaKey}:${text}`] : undefined) ?? battleMap[`default:${text}`];
    };
    const cached = getCachedVoiceManifest();
    if (cached) {
      const url = resolveUrl(cached.battle);
      if (!url) {
        if (seq === this.utteranceSeq) this.activePriority = 0;
        return;
      }
      this.playUrlNow(url, seq);
      return;
    }
    void loadVoiceManifest().then((manifest) => {
      if (seq !== this.utteranceSeq || this.muted || !readVoiceEnabled()) return;
      const url = resolveUrl(manifest?.battle);
      if (!url) {
        this.activePriority = 0;
        return;
      }
      this.playUrlNow(url, seq);
    });
  }

  private showCommsSubtitle(text: string, mechaId?: string, actor?: 'p1' | 'p2', isKo = false): void {
    if (typeof document === 'undefined') return;
    if (!this.pillEl) {
      const pill = document.createElement('div');
      pill.style.position = 'fixed';
      pill.style.left = '50%';
      pill.style.bottom = 'max(72px, 12vh)';
      pill.style.transform = 'translate(-50%, 8px)';
      pill.style.zIndex = '75';
      pill.style.maxWidth = 'min(520px, 88vw)';
      pill.style.padding = '7px 14px';
      pill.style.display = 'flex';
      pill.style.alignItems = 'center';
      pill.style.gap = '8px';
      pill.style.borderRadius = '4px';
      pill.style.border = '1px solid rgba(251, 191, 36, 0.48)';
      pill.style.background = 'rgba(8, 12, 22, 0.84)';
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

    const meta = MECHA_BADGE_META[(mechaId ?? '').toLowerCase()] ?? {
      label: actor === 'p2' ? '宿敌' : '机甲通讯',
      color: actor === 'p2' ? '#fb923c' : '#c084fc',
    };
    this.pillSpeakerEl!.textContent = `[${meta.label}]`;
    this.pillSpeakerEl!.style.color = meta.color;
    this.pillEl.style.borderColor = isKo ? 'rgba(253, 224, 71, 0.85)' : 'rgba(251, 191, 36, 0.42)';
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
    }, isKo ? 3400 : 2500);
  }

  private resolveLinePool(
    persona: BattleVoicePersona,
    event: BattleVoiceEvent,
    options?: BattleVoiceOptions,
  ): { readonly pool: readonly string[]; readonly key: string } {
    const bank = BATTLE_VOICE_LINES[persona];
    const side: 'p1' | 'p2' = options?.actor === 'p2' ? 'p2' : 'p1';

    switch (event) {
      case 'match_start':
        return { pool: bank.match_start, key: `${persona}:match_start` };
      case 'big_hit':
        return { pool: bank.big_hit[side], key: `${persona}:big_hit:${side}` };
      case 'combo':
        return { pool: bank.combo[side], key: `${persona}:combo:${side}` };
      case 'parry':
        return { pool: bank.parry[side], key: `${persona}:parry:${side}` };
      case 'guard_crush':
        return { pool: bank.guard_crush[side], key: `${persona}:guard_crush:${side}` };
      case 'fist_clash':
        return { pool: bank.fist_clash, key: `${persona}:fist_clash` };
      case 'ult': {
        const mechaId = options?.mechaId?.trim().toLowerCase() ?? '';
        const mechaPool = mechaId ? bank.ultByMecha[mechaId] : undefined;
        if (mechaPool && mechaPool.length > 0) {
          return { pool: mechaPool, key: `${persona}:ult:${mechaId}` };
        }
        return { pool: bank.ultGeneric, key: `${persona}:ult:generic` };
      }
      case 'ko': {
        const p1Won = options?.p1Won === true;
        return {
          pool: p1Won ? bank.ko.p1Won : bank.ko.p2Won,
          key: `${persona}:ko:${p1Won ? 'p1Won' : 'p2Won'}`,
        };
      }
    }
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
