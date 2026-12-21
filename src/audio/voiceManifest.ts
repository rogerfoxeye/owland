/**
 * 共享本地神经语音清单加载器（单次请求去重 + 失败自动清空重试 + 兼容任意 base 路径）
 */

export interface VoiceManifest {
  readonly quiz: Record<string, string>;
  readonly battle: Record<string, string>;
}

let cachedManifest: VoiceManifest | null = null;
let inflightPromise: Promise<VoiceManifest | null> | null = null;

function resolveManifestUrl(): string {
  const base =
    typeof import.meta !== 'undefined' && import.meta.env?.BASE_URL
      ? import.meta.env.BASE_URL
      : './';
  const normalized = base.endsWith('/') ? base : `${base}/`;
  return `${normalized}audio/voice/manifest.json`;
}

export function getCachedVoiceManifest(): VoiceManifest | null {
  return cachedManifest;
}

export function loadVoiceManifest(): Promise<VoiceManifest | null> {
  if (cachedManifest) return Promise.resolve(cachedManifest);
  if (inflightPromise) return inflightPromise;
  if (typeof window === 'undefined' || typeof fetch !== 'function') {
    return Promise.resolve(null);
  }
  inflightPromise = fetch(resolveManifestUrl())
    .then((res) => (res.ok ? res.json() : null))
    .then((data: unknown) => {
      if (
        data &&
        typeof data === 'object' &&
        'quiz' in data &&
        'battle' in data &&
        typeof (data as VoiceManifest).quiz === 'object' &&
        typeof (data as VoiceManifest).battle === 'object'
      ) {
        cachedManifest = data as VoiceManifest;
        return cachedManifest;
      }
      inflightPromise = null;
      return null;
    })
    .catch(() => {
      inflightPromise = null;
      return null;
    });
  return inflightPromise;
}

const unlockedAudioEls = new WeakSet<HTMLAudioElement>();

/** 在用户手势同步栈内静音预解锁 HTMLAudioElement（每个元素仅执行一次，绝不打断正在播放的语音） */
export function unlockHtmlAudioElement(audio: HTMLAudioElement): void {
  if (unlockedAudioEls.has(audio) || !audio.paused) return;
  try {
    const prevMuted = audio.muted;
    const hadSrc = Boolean(audio.currentSrc || audio.getAttribute('src'));
    if (hadSrc) {
      // 已有真实音频源时不做静音播停，避免竞态暂停刚切过来的语音
      unlockedAudioEls.add(audio);
      return;
    }
    audio.muted = true;
    // 极短静音 WAV 占位（44B + 1 sample），纯内存零网络
    audio.src = 'data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA';
    const p = audio.play();
    if (p && typeof p.then === 'function') {
      void p
        .then(() => {
          unlockedAudioEls.add(audio);
          if (audio.src.startsWith('data:audio/wav')) {
            audio.pause();
            audio.currentTime = 0;
            audio.removeAttribute('src');
          }
          audio.muted = prevMuted;
        })
        .catch(() => {
          if (audio.src.startsWith('data:audio/wav')) {
            audio.removeAttribute('src');
          }
          audio.muted = prevMuted;
        });
    } else {
      unlockedAudioEls.add(audio);
      audio.muted = prevMuted;
    }
  } catch {
    // 忽略受限环境异常
  }
}
