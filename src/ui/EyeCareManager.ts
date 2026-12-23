/**
 * IRON CLASH // 护眼与视觉舒适度管理器 (`src/ui/EyeCareManager.ts`)
 *
 * 负责统一管理三项护眼与视觉舒适能力并持久化至 localStorage：
 * 1. 大厅与答题三态护眼主题（默认开启 'jade' 玉石青绿纸感，兼容 'slate' 静夜暗蓝与 'cyber' 科幻深色）
 *    - 3D 实战舞台与开箱/抽卡聚光剧场始终保留深色光影张力
 * 2. 降低闪光与特效强度开关（抑制全屏冲击帧、黑白反转、大招边缘爆闪、高强度色散与剧烈抖动）
 * 3. 20-20-20 连续用眼提醒（每连续活跃使用 20 分钟，提醒远眺 6 米外至少 20 秒，内置 20 秒倒计时）
 */

export type HubThemeMode = 'jade' | 'slate' | 'cyber';

const STORAGE_HUB_THEME = 'owland_hub_theme_mode';
const STORAGE_QUIZ_COMFORT_LEGACY = 'owland_quiz_comfort_theme';
const STORAGE_REDUCED_FLASH = 'owland_reduced_flash';
const STORAGE_REST_REMINDER = 'owland_eyecare_rest_reminder';

const REMINDER_INTERVAL_SEC = 20 * 60; // 20 分钟
const SNOOZE_INTERVAL_SEC = 5 * 60; // 5 分钟稍后提醒
const REST_DURATION_SEC = 20; // 远眺 20 秒
const HIDDEN_RESET_THRESHOLD_MS = 2 * 60 * 1000; // 切后台满 2 分钟自动视为已休息

export interface EyeCareSettings {
  readonly hubTheme: HubThemeMode;
  readonly reducedFlash: boolean;
  readonly restReminderEnabled: boolean;
}

export interface EyeCareManagerOptions {
  /** 是否在评审/截图模式下禁用定时提醒弹窗 */
  readonly disableReminder?: boolean;
  /** 返回当前是否处于激烈战斗播放中（战斗中延后弹出，待结算或返回大厅后温和提示） */
  readonly isInActiveBattle?: () => boolean;
  /** 设置变化时的外部同步回调 */
  readonly onSettingsChange?: (settings: EyeCareSettings) => void;
}

function readStoredBool(key: string): boolean | null {
  try {
    const raw = window.localStorage.getItem(key);
    if (raw === '1' || raw === 'true') return true;
    if (raw === '0' || raw === 'false') return false;
  } catch {
    // 忽略隐私模式或禁用存储异常
  }
  return null;
}

function writeStoredBool(key: string, value: boolean): void {
  try {
    window.localStorage.setItem(key, value ? '1' : '0');
  } catch {
    // 忽略存储配额或禁用异常
  }
}

function readStoredHubTheme(): HubThemeMode {
  try {
    const raw = window.localStorage.getItem(STORAGE_HUB_THEME);
    if (raw === 'jade' || raw === 'slate' || raw === 'cyber') {
      return raw;
    }
    // 兼容旧版开关：若曾显式关闭护眼配色则保留科幻深色，否则默认升级为柔和玉石青绿
    const legacy = readStoredBool(STORAGE_QUIZ_COMFORT_LEGACY);
    if (legacy === false) {
      return 'cyber';
    }
  } catch {
    // 忽略异常
  }
  return 'jade';
}

function writeStoredHubTheme(mode: HubThemeMode): void {
  try {
    window.localStorage.setItem(STORAGE_HUB_THEME, mode);
    window.localStorage.setItem(STORAGE_QUIZ_COMFORT_LEGACY, mode === 'cyber' ? '0' : '1');
  } catch {
    // 忽略存储异常
  }
}

function prefersReducedMotion(): boolean {
  try {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}

export class EyeCareManager {
  private readonly host: HTMLElement;
  private readonly options: EyeCareManagerOptions;

  private hubTheme: HubThemeMode;
  private reducedFlash: boolean;
  private restReminderEnabled: boolean;

  private continuousActiveSec = 0;
  private nextReminderAtSec = REMINDER_INTERVAL_SEC;
  private reminderPending = false;
  private restSecondsLeft = 0;
  private restDoneMessageVisible = false;
  private hiddenSinceMs: number | null = null;

  private tickTimer: number | null = null;
  private restTimer: number | null = null;
  private doneHideTimer: number | null = null;
  private disposed = false;

  // 20-20-20 护眼提醒浮卡 DOM
  private readonly cardEl: HTMLElement;
  private readonly titleEl: HTMLElement;
  private readonly descEl: HTMLElement;
  private readonly progressTrackEl: HTMLElement;
  private readonly progressFillEl: HTMLElement;
  private readonly actionsEl: HTMLElement;
  private readonly startRestBtn: HTMLButtonElement;
  private readonly snoozeBtn: HTMLButtonElement;
  private readonly dismissBtn: HTMLButtonElement;

  constructor(host: HTMLElement, options: EyeCareManagerOptions = {}) {
    this.host = host;
    this.options = options;

    this.hubTheme = readStoredHubTheme();

    const storedReduced = readStoredBool(STORAGE_REDUCED_FLASH);
    this.reducedFlash = storedReduced ?? prefersReducedMotion();

    const storedReminder = readStoredBool(STORAGE_REST_REMINDER);
    this.restReminderEnabled = storedReminder ?? true;

    // 构建 20-20-20 护眼远眺提醒卡片（默认隐藏，随当前主题自动配色）
    this.cardEl = document.createElement('aside');
    this.cardEl.className = 'eyecare-reminder-card hidden';
    this.cardEl.setAttribute('role', 'status');
    this.cardEl.setAttribute('aria-live', 'polite');

    const headRow = document.createElement('div');
    headRow.className = 'eyecare-reminder-head';
    const badge = document.createElement('span');
    badge.className = 'eyecare-reminder-badge';
    badge.textContent = '20-20-20 护眼提醒';
    this.titleEl = document.createElement('strong');
    this.titleEl.className = 'eyecare-reminder-title';
    this.titleEl.textContent = '已连续使用 20 分钟';
    headRow.append(badge, this.titleEl);

    this.descEl = document.createElement('p');
    this.descEl.className = 'eyecare-reminder-desc';
    this.descEl.textContent = '请抬头远眺 6 米外景物至少 20 秒，眨眨眼放松睫状肌。';

    this.progressTrackEl = document.createElement('div');
    this.progressTrackEl.className = 'eyecare-reminder-track hidden';
    this.progressFillEl = document.createElement('div');
    this.progressFillEl.className = 'eyecare-reminder-fill';
    this.progressTrackEl.appendChild(this.progressFillEl);

    this.actionsEl = document.createElement('div');
    this.actionsEl.className = 'eyecare-reminder-actions';

    this.startRestBtn = document.createElement('button');
    this.startRestBtn.type = 'button';
    this.startRestBtn.className = 'eyecare-btn eyecare-btn-primary';
    this.startRestBtn.textContent = '开始 20 秒远眺';
    this.startRestBtn.addEventListener('click', () => this.startRestCountdown());

    this.snoozeBtn = document.createElement('button');
    this.snoozeBtn.type = 'button';
    this.snoozeBtn.className = 'eyecare-btn';
    this.snoozeBtn.textContent = '5 分钟后提醒';
    this.snoozeBtn.addEventListener('click', () => this.snoozeReminder());

    this.dismissBtn = document.createElement('button');
    this.dismissBtn.type = 'button';
    this.dismissBtn.className = 'eyecare-btn eyecare-btn-ghost';
    this.dismissBtn.textContent = '已休息';
    this.dismissBtn.addEventListener('click', () => this.dismissAndReset());

    this.actionsEl.append(this.startRestBtn, this.snoozeBtn, this.dismissBtn);
    this.cardEl.append(headRow, this.descEl, this.progressTrackEl, this.actionsEl);
    this.host.appendChild(this.cardEl);

    this.applyBodyAttributes();
    document.addEventListener('visibilitychange', this.handleVisibilityChange);

    if (!this.options.disableReminder) {
      this.tickTimer = window.setInterval(this.handleUsageTick, 1000);
    }
  }

  public getSettings(): EyeCareSettings {
    return {
      hubTheme: this.hubTheme,
      reducedFlash: this.reducedFlash,
      restReminderEnabled: this.restReminderEnabled,
    };
  }

  public getHubTheme(): HubThemeMode {
    return this.hubTheme;
  }

  public isReducedFlash(): boolean {
    return this.reducedFlash;
  }

  public isRestReminderEnabled(): boolean {
    return this.restReminderEnabled;
  }

  public getContinuousMinutes(): number {
    return Math.floor(this.continuousActiveSec / 60);
  }

  public getSecondsUntilReminder(): number {
    return Math.max(0, this.nextReminderAtSec - this.continuousActiveSec);
  }

  public setHubTheme(mode: HubThemeMode): void {
    if (this.hubTheme === mode) return;
    this.hubTheme = mode;
    writeStoredHubTheme(mode);
    this.applyBodyAttributes();
    this.emitSettingsChange();
  }

  public setReducedFlash(enabled: boolean): void {
    if (this.reducedFlash === enabled) return;
    this.reducedFlash = enabled;
    writeStoredBool(STORAGE_REDUCED_FLASH, enabled);
    this.applyBodyAttributes();
    this.emitSettingsChange();
  }

  public setRestReminderEnabled(enabled: boolean): void {
    if (this.restReminderEnabled === enabled) return;
    this.restReminderEnabled = enabled;
    writeStoredBool(STORAGE_REST_REMINDER, enabled);
    if (!enabled) {
      this.reminderPending = false;
      if (this.restSecondsLeft <= 0) {
        this.hideCard();
      }
    } else if (this.continuousActiveSec >= this.nextReminderAtSec) {
      this.nextReminderAtSec = this.continuousActiveSec + REMINDER_INTERVAL_SEC;
    }
    this.emitSettingsChange();
  }

  /** 手动立即开启一次 20 秒远眺护眼倒计时 */
  public startRestCountdown(): void {
    this.clearRestTimer();
    this.clearDoneHideTimer();
    this.reminderPending = false;
    this.restDoneMessageVisible = false;
    this.restSecondsLeft = REST_DURATION_SEC;

    this.cardEl.classList.remove('hidden', 'is-complete');
    this.cardEl.classList.add('is-resting');
    this.progressTrackEl.classList.remove('hidden');
    this.startRestBtn.classList.add('hidden');
    this.snoozeBtn.classList.add('hidden');
    this.dismissBtn.textContent = '结束计时';

    this.syncRestCountdownUi();

    this.restTimer = window.setInterval(() => {
      if (this.disposed) {
        this.clearRestTimer();
        return;
      }
      this.restSecondsLeft -= 1;
      if (this.restSecondsLeft <= 0) {
        this.completeRestCountdown();
      } else {
        this.syncRestCountdownUi();
      }
    }, 1000);
  }

  private syncRestCountdownUi(): void {
    const left = Math.max(0, this.restSecondsLeft);
    const ratio = ((REST_DURATION_SEC - left) / REST_DURATION_SEC) * 100;
    this.titleEl.textContent = `远眺放松中 · 还剩 ${left} 秒`;
    this.descEl.textContent = '眼睛望向 6 米以外的远方或绿植，自然眨眼深呼吸。';
    this.progressFillEl.style.width = `${Math.min(100, Math.max(0, ratio)).toFixed(1)}%`;
  }

  private completeRestCountdown(): void {
    this.clearRestTimer();
    this.restSecondsLeft = 0;
    this.continuousActiveSec = 0;
    this.nextReminderAtSec = REMINDER_INTERVAL_SEC;
    this.reminderPending = false;
    this.restDoneMessageVisible = true;

    this.cardEl.classList.remove('is-resting');
    this.cardEl.classList.add('is-complete');
    this.titleEl.textContent = '20 秒远眺完成！';
    this.descEl.textContent = '眼睛放松好啦，20 分钟护眼计时已重新开始。';
    this.progressFillEl.style.width = '100%';
    this.dismissBtn.textContent = '继续';

    this.clearDoneHideTimer();
    this.doneHideTimer = window.setTimeout(() => {
      this.doneHideTimer = null;
      if (this.restDoneMessageVisible) {
        this.hideCard();
      }
    }, 4000);
  }

  private showReminderPrompt(): void {
    this.clearDoneHideTimer();
    this.restDoneMessageVisible = false;
    const mins = Math.max(20, this.getContinuousMinutes());
    this.cardEl.classList.remove('hidden', 'is-resting', 'is-complete');
    this.progressTrackEl.classList.add('hidden');
    this.progressFillEl.style.width = '0%';
    this.startRestBtn.classList.remove('hidden');
    this.snoozeBtn.classList.remove('hidden');
    this.dismissBtn.textContent = '已休息';
    this.titleEl.textContent = `已连续使用 ${mins} 分钟`;
    this.descEl.textContent = '请远眺 6 米外景物至少 20 秒，缓解眼部疲劳。';
  }

  private snoozeReminder(): void {
    this.clearRestTimer();
    this.reminderPending = false;
    this.nextReminderAtSec = this.continuousActiveSec + SNOOZE_INTERVAL_SEC;
    this.hideCard();
  }

  private dismissAndReset(): void {
    const wasResting = this.restSecondsLeft > 0;
    this.clearRestTimer();
    this.clearDoneHideTimer();
    this.restSecondsLeft = 0;
    this.restDoneMessageVisible = false;
    this.reminderPending = false;
    if (!wasResting) {
      this.continuousActiveSec = 0;
      this.nextReminderAtSec = REMINDER_INTERVAL_SEC;
    } else {
      // 中途退出手动远眺时不缩短原有 20 分钟周期，至少保证 5 分钟后温和提醒
      this.nextReminderAtSec = Math.max(
        this.nextReminderAtSec,
        this.continuousActiveSec + SNOOZE_INTERVAL_SEC,
      );
    }
    this.hideCard();
  }

  private hideCard(): void {
    this.cardEl.classList.add('hidden');
    this.cardEl.classList.remove('is-resting', 'is-complete');
  }

  private applyBodyAttributes(): void {
    document.body.dataset.hubTheme = this.hubTheme;
    document.body.classList.toggle('quiz-comfort-theme', this.hubTheme === 'slate');
    document.body.classList.toggle('reduced-flash', this.reducedFlash);
  }

  private emitSettingsChange(): void {
    this.options.onSettingsChange?.(this.getSettings());
  }

  private readonly handleVisibilityChange = (): void => {
    if (document.hidden) {
      this.hiddenSinceMs = Date.now();
      return;
    }
    if (this.hiddenSinceMs !== null) {
      const awayMs = Date.now() - this.hiddenSinceMs;
      this.hiddenSinceMs = null;
      if (awayMs >= HIDDEN_RESET_THRESHOLD_MS) {
        this.continuousActiveSec = 0;
        this.nextReminderAtSec = REMINDER_INTERVAL_SEC;
        this.reminderPending = false;
        if (this.restSecondsLeft <= 0) {
          this.hideCard();
        }
      }
    }
  };

  private readonly handleUsageTick = (): void => {
    if (this.disposed || document.hidden || this.restSecondsLeft > 0) {
      return;
    }
    this.continuousActiveSec += 1;

    if (!this.restReminderEnabled) {
      return;
    }

    if (this.continuousActiveSec >= this.nextReminderAtSec) {
      this.reminderPending = true;
    }

    if (this.reminderPending && this.cardEl.classList.contains('hidden')) {
      const inBattle = this.options.isInActiveBattle?.() ?? false;
      if (!inBattle) {
        this.reminderPending = false;
        this.showReminderPrompt();
      }
    }
  };

  private clearRestTimer(): void {
    if (this.restTimer !== null) {
      window.clearInterval(this.restTimer);
      this.restTimer = null;
    }
  }

  private clearDoneHideTimer(): void {
    if (this.doneHideTimer !== null) {
      window.clearTimeout(this.doneHideTimer);
      this.doneHideTimer = null;
    }
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.tickTimer !== null) {
      window.clearInterval(this.tickTimer);
      this.tickTimer = null;
    }
    this.clearRestTimer();
    this.clearDoneHideTimer();
    document.removeEventListener('visibilitychange', this.handleVisibilityChange);
    delete document.body.dataset.hubTheme;
    document.body.classList.remove('quiz-comfort-theme', 'reduced-flash');
    this.cardEl.remove();
  }
}
