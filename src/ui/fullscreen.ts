/**
 * 浏览器全屏与 PWA 独立全屏辅助工具 (`src/ui/fullscreen.ts`)
 *
 * - Android / iPad / 桌面浏览器：使用标准 Fullscreen API（兼容 webkit 前缀）
 * - iPhone Safari：网页标签页受系统限制不支持非 video 全屏，引导通过 PWA「添加到主屏幕」获得无地址栏全屏
 */

interface WebkitFullscreenDocument extends Document {
  readonly webkitFullscreenElement?: Element | null;
  readonly webkitFullscreenEnabled?: boolean;
  webkitExitFullscreen?: () => Promise<void> | void;
}

interface WebkitFullscreenElement extends HTMLElement {
  webkitRequestFullscreen?: () => Promise<void> | void;
}

interface StandaloneNavigator extends Navigator {
  readonly standalone?: boolean;
}

export type FullscreenToggleResult =
  | 'entered'
  | 'exited'
  | 'already_standalone'
  | 'unsupported_ios'
  | 'unsupported'
  | 'failed';

export function isStandalonePwa(): boolean {
  if (typeof window === 'undefined') return false;
  const nav = navigator as StandaloneNavigator;
  if (nav.standalone === true) return true;
  return (
    (!isFullscreenActive() && window.matchMedia('(display-mode: fullscreen)').matches) ||
    window.matchMedia('(display-mode: standalone)').matches
  );
}

export function isFullscreenActive(): boolean {
  if (typeof document === 'undefined') return false;
  const doc = document as WebkitFullscreenDocument;
  return Boolean(doc.fullscreenElement || doc.webkitFullscreenElement);
}

export function canUseFullscreenApi(): boolean {
  if (typeof document === 'undefined') return false;
  const doc = document as WebkitFullscreenDocument;
  const el = document.documentElement as WebkitFullscreenElement;
  const standardOk = typeof el.requestFullscreen === 'function' && doc.fullscreenEnabled !== false;
  const webkitOk = typeof el.webkitRequestFullscreen === 'function' && doc.webkitFullscreenEnabled !== false;
  return standardOk || webkitOk;
}

export function isLikelyIosPhone(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /iPhone|iPod/i.test(navigator.userAgent);
}

export function isTouchDevice(): boolean {
  if (typeof window === 'undefined') return false;
  return window.matchMedia('(pointer: coarse)').matches || navigator.maxTouchPoints > 0;
}

export async function enterFullscreen(): Promise<boolean> {
  if (isFullscreenActive() || isStandalonePwa()) return true;
  if (!canUseFullscreenApi()) return false;
  const doc = document as WebkitFullscreenDocument;
  const el = document.documentElement as WebkitFullscreenElement;
  try {
    if (typeof el.requestFullscreen === 'function' && doc.fullscreenEnabled !== false) {
      try {
        await el.requestFullscreen({ navigationUI: 'hide' });
      } catch {
        await el.requestFullscreen();
      }
      return true;
    }
    if (typeof el.webkitRequestFullscreen === 'function' && doc.webkitFullscreenEnabled !== false) {
      await el.webkitRequestFullscreen();
      return true;
    }
  } catch {
    return false;
  }
  return false;
}

export async function exitFullscreen(): Promise<boolean> {
  if (!isFullscreenActive()) return true;
  const doc = document as WebkitFullscreenDocument;
  try {
    if (doc.fullscreenElement && typeof doc.exitFullscreen === 'function') {
      await doc.exitFullscreen();
      return true;
    }
    if (doc.webkitFullscreenElement && typeof doc.webkitExitFullscreen === 'function') {
      await doc.webkitExitFullscreen();
      return true;
    }
    if (typeof doc.exitFullscreen === 'function') {
      await doc.exitFullscreen();
      return true;
    }
    if (typeof doc.webkitExitFullscreen === 'function') {
      await doc.webkitExitFullscreen();
      return true;
    }
  } catch {
    return false;
  }
  return false;
}

export async function toggleFullscreen(): Promise<FullscreenToggleResult> {
  if (isFullscreenActive()) {
    return (await exitFullscreen()) ? 'exited' : 'failed';
  }
  if (isStandalonePwa()) return 'already_standalone';
  if (!canUseFullscreenApi()) {
    return isLikelyIosPhone() ? 'unsupported_ios' : 'unsupported';
  }
  return (await enterFullscreen()) ? 'entered' : 'failed';
}

/** 仅在触屏设备且支持 Fullscreen API 时，静默尝试进入全屏（不阻断主操作） */
export function tryAutoFullscreenOnTouch(): void {
  if (!isTouchDevice() || isStandalonePwa() || isFullscreenActive() || !canUseFullscreenApi()) return;
  void enterFullscreen();
}

export function onFullscreenChange(listener: () => void): () => void {
  document.addEventListener('fullscreenchange', listener);
  document.addEventListener('webkitfullscreenchange', listener);
  return () => {
    document.removeEventListener('fullscreenchange', listener);
    document.removeEventListener('webkitfullscreenchange', listener);
  };
}
