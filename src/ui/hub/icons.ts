/**
 * IRON CLASH // 铁拳对决 v6.0 — 纯内联 SVG 工业几何图标集 (`src/ui/hub/icons.ts`)
 *
 * - 零外链 CDN、零 PNG/JPG，任意 DPR 高清锐利
 * - 统一 viewBox="0 0 24 24"、硬朗斜切与折线线条，契合雨夜赛博军工美学
 * - 涵盖：4 大技能分类 × 5 技能位节点、货币、宝箱、金属徽章、锁、年级、刷新及 4 机几何徽记
 */

import { MECHA_REGISTRY } from '../../config/mechas';
import type { MechaEmblemStyle } from '../../types/registry';

export type HubIconName =
  // 4 大技能分类
  | 'cat_combo'
  | 'cat_defense'
  | 'cat_offense'
  | 'cat_ultimate'
  // 5 技能位节点
  | 'slot_combo'
  | 'slot_defense'
  | 'slot_offense_a'
  | 'slot_offense_b'
  | 'slot_ult'
  // 货币与资产
  | 'credits'
  | 'tickets'
  | 'alloy'
  | 'crystals'
  | 'fuel'
  | 'shards'
  | 'chip'
  // 核心功能与系统图标
  | 'chest'
  | 'medal'
  | 'lock'
  | 'star_filled'
  | 'star_empty'
  | 'grade'
  | 'refresh'
  | 'settings'
  | 'logout'
  | 'close'
  | 'skip'
  | 'deploy'
  | 'quiz'
  | 'gacha'
  | 'bag'
  | 'upgrade'
  | 'leaderboard'
  | 'spark'
  | 'warning'
  | 'check'
  | 'sound_on'
  | 'sound_off'
  | 'chevron_down'
  | 'swap'
  | 'rotate_phone'
  | 'locate'
  | 'backspace'
  | 'clock'
  | 'fullscreen'
  | 'fullscreen_exit';

const ICON_SVG_MAP: Readonly<Record<HubIconName, string>> = {
  // ---- 4 大技能分类 ----
  cat_combo: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="square" stroke-linejoin="miter"><path d="M4 17L11 5"/><path d="M9.5 19L16.5 5"/><path d="M15 19L20.5 8"/></svg>`,
  cat_defense: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="square" stroke-linejoin="miter"><polygon points="12,3 20,7 18,16 12,21 6,16 4,7"/><path d="M12 7v10M8.5 10.5L12 8l3.5 2.5"/></svg>`,
  cat_offense: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="square" stroke-linejoin="miter"><polygon points="10,3 4,7 5,15 10,20"/><polygon points="14,3 20,7 19,15 14,20"/><path d="M3 12h18M17 9l4 3-4 3"/></svg>`,
  cat_ultimate: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="square" stroke-linejoin="miter"><polygon points="8,3 16,3 21,8 21,16 16,21 8,21 3,16 3,8"/><polygon points="12,7 17,12 12,17 7,12"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3"/></svg>`,

  // ---- 5 技能位节点 ----
  slot_combo: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="square"><path d="M5 16l6-9 2 4 6-6"/><path d="M15 5h4v4"/><path d="M5 20h14"/></svg>`,
  slot_defense: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="square"><polygon points="12,3 19,6.5 17.5,16 12,20.5 6.5,16 5,6.5"/><path d="M9 12l2.2 2.2L15.5 9.8"/></svg>`,
  slot_offense_a: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="square"><path d="M4 15l9-9 7 2-5 11-4-4-7 0z"/><path d="M14 9l-3 3"/></svg>`,
  slot_offense_b: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="square"><path d="M12 3v12"/><path d="M7 10l5 5 5-5"/><path d="M4 19l4-2 4 2 4-2 4 2"/></svg>`,
  slot_ult: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="square"><polygon points="12,2 22,12 12,22 2,12"/><polygon points="12,7 17,12 12,17 7,12" fill="currentColor" fill-opacity="0.22"/><path d="M12 2v5M12 17v5M2 12h5M17 12h5"/></svg>`,

  // ---- 货币与资产 ----
  credits: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="square"><polygon points="12,2.5 20,7.2 20,16.8 12,21.5 4,16.8 4,7.2"/><path d="M12 6.8v10.4M9 9.5h6M9 14.5h6"/></svg>`,
  tickets: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="square"><path d="M3 7h18v3.5a1.5 1.5 0 000 3V17H3v-3.5a1.5 1.5 0 000-3V7z"/><path d="M14 7v10" stroke-dasharray="2 2"/><path d="M7.5 12h3.5"/></svg>`,
  alloy: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="square"><polygon points="12,3 20,12 12,21 4,12"/><polygon points="12,8 16,12 12,16 8,12" fill="currentColor" fill-opacity="0.28"/></svg>`,
  crystals: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="square"><polygon points="12,2 19,9 12,22 5,9"/><path d="M5 9h14M12 2l-2.5 7 2.5 13 2.5-13L12 2z"/></svg>`,
  fuel: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="miter"><polygon points="13,2 4.5,13 11,13 9.5,22 19.5,10.5 13,10.5" fill="currentColor" fill-opacity="0.22"/></svg>`,
  shards: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="square"><polygon points="12,3 17.5,9 14.5,20 7,17 6.5,8.5"/><path d="M12 3l-.5 9.5L17.5 9M11.5 12.5L7 17"/></svg>`,
  chip: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="square"><rect x="6" y="6" width="12" height="12"/><rect x="9.5" y="9.5" width="5" height="5" fill="currentColor" fill-opacity="0.25"/><path d="M9 3v3M15 3v3M9 18v3M15 18v3M3 9h3M3 15h3M18 9h3M18 15h3"/></svg>`,

  // ---- 核心功能与系统 ----
  chest: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="square"><polygon points="4,8 7,4.5 17,4.5 20,8 20,19 4,19"/><path d="M4 10.5h16"/><rect x="10" y="9" width="4" height="4.5" fill="currentColor" fill-opacity="0.28"/></svg>`,
  medal: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="square"><path d="M8 3l4 6 4-6"/><polygon points="12,9.5 18,12 18,17 12,21 6,17 6,12" fill="currentColor" fill-opacity="0.18"/><path d="M12 12.5v5"/></svg>`,
  lock: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="square"><rect x="5" y="10.5" width="14" height="10"/><path d="M8.5 10.5V7.5a3.5 3.5 0 017 0v3"/><path d="M12 14.5v2.5"/></svg>`,
  star_filled: `<svg viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" stroke-width="1.2" stroke-linejoin="miter"><polygon points="12,3 14.7,9.1 21.2,9.6 16.2,13.9 17.8,20.4 12,16.9 6.2,20.4 7.8,13.9 2.8,9.6 9.3,9.1"/></svg>`,
  star_empty: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="miter"><polygon points="12,3 14.7,9.1 21.2,9.6 16.2,13.9 17.8,20.4 12,16.9 6.2,20.4 7.8,13.9 2.8,9.6 9.3,9.1"/></svg>`,
  grade: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="square"><polygon points="12,4 22,9 12,14 2,9"/><path d="M6 11.2V16l6 3 6-3v-4.8"/><path d="M22 9v6"/></svg>`,
  refresh: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="square"><path d="M19 8a7.5 7.5 0 00-13.2-2L4 8"/><path d="M4 3.5V8h4.5"/><path d="M5 16a7.5 7.5 0 0013.2 2l1.8-2"/><path d="M20 20.5V16h-4.5"/></svg>`,
  settings: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="square"><polygon points="12,3 14.5,5.2 17.8,4.6 19,7.7 21.5,10 20.3,13.2 21.2,16.4 18.2,18 16.4,20.8 13.1,20.2 10.1,21.5 7.8,19 4.7,18.2 4.3,14.9 2.5,12.2 4.3,9.4 4.8,6.1 8,5.3 10.2,3"/><circle cx="12" cy="12" r="3.2"/></svg>`,
  logout: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="square"><path d="M10 4H4v16h6"/><path d="M9 12h11M16 8l4 4-4 4"/></svg>`,
  close: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="square"><path d="M5 5l14 14M19 5L5 19"/></svg>`,
  skip: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="square"><polygon points="4,6 13,12 4,18"/><polygon points="12,6 20,12 12,18"/></svg>`,
  deploy: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="square"><polygon points="6,4 20,12 6,20" fill="currentColor" fill-opacity="0.22"/></svg>`,
  quiz: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="square"><polygon points="4,4 17,4 20,7 20,20 4,20"/><path d="M8 9h8M8 13h5M8 16.5h7"/></svg>`,
  gacha: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="square"><polygon points="12,2 20,7 20,17 12,22 4,17 4,7"/><path d="M12 2v20M4 7l8 5 8-5"/></svg>`,
  bag: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="square"><path d="M4 7h16v13H4z"/><path d="M8.5 7V4.5h7V7"/><path d="M4 11.5h16M10 11.5v3h4v-3"/></svg>`,
  upgrade: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="square"><path d="M5 17l7-7 7 7"/><path d="M5 11.5l7-7 7 7"/><path d="M6 20.5h12"/></svg>`,
  leaderboard: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="square"><path d="M3 20h18"/><rect x="4" y="12" width="4.5" height="8"/><rect x="9.75" y="5" width="4.5" height="15"/><rect x="15.5" y="9" width="4.5" height="11"/></svg>`,
  spark: `<svg viewBox="0 0 24 24" fill="currentColor"><polygon points="12,2 14.2,9.8 22,12 14.2,14.2 12,22 9.8,14.2 2,12 9.8,9.8"/></svg>`,
  warning: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="square"><polygon points="12,3 22,20 2,20"/><path d="M12 9.5v4.5M12 16.5v.8"/></svg>`,
  check: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="square"><path d="M4.5 12.5l5 5 10-10.5"/></svg>`,
  sound_on: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="square"><polygon points="4,9 8.5,9 13,5 13,19 8.5,15 4,15"/><path d="M16.5 9a4.2 4.2 0 010 6M19 6.5a7.5 7.5 0 010 11"/></svg>`,
  sound_off: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="square"><polygon points="4,9 8.5,9 13,5 13,19 8.5,15 4,15"/><path d="M16 9l5 6M21 9l-5 6"/></svg>`,
  chevron_down: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="square"><path d="M6 9l6 6 6-6"/></svg>`,
  swap: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="square"><path d="M5 8h13M14 4.5L18 8l-4 3.5"/><path d="M19 16H6M10 12.5L6 16l4 3.5"/></svg>`,
  rotate_phone: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="square"><rect x="7" y="3" width="10" height="18"/><path d="M11 17.5h2"/><path d="M18.5 7.5a6.5 6.5 0 012.5 5M21 9.5v3h-3"/></svg>`,
  locate: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="square"><circle cx="12" cy="12" r="5.5"/><path d="M12 2.5v3.5M12 18v3.5M2.5 12H6M18 12h3.5"/></svg>`,
  backspace: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="square"><polygon points="8,5 21,5 21,19 8,19 2.5,12"/><path d="M11.5 9l5 6M16.5 9l-5 6"/></svg>`,
  clock: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="square"><polygon points="8,3 16,3 21,8 21,16 16,21 8,21 3,16 3,8"/><path d="M12 7v5l3.5 2.2"/></svg>`,
  fullscreen: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="square"><path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5"/></svg>`,
  fullscreen_exit: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="square"><path d="M9 4v5H4M20 9h-5V4M15 20v-5h5M4 15h5v5"/></svg>`,
};

/** 按 emblemStyle 预设索引的工业几何轮廓徽记（任意新机可在配置中选用或自动回退 hex_core） */
const MECHA_EMBLEM_MAP: Readonly<Record<MechaEmblemStyle, string>> = {
  seraph_wings: `<svg viewBox="0 0 40 40" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="square"><polygon points="20,4 31,12 27,31 20,36 13,31 9,12" fill="currentColor" fill-opacity="0.14"/><path d="M20 4l-6 14h12L20 4z"/><path d="M11 16l-5 5 5 6M29 16l5 5-5 6"/><path d="M16 21h8l-4 7-4-7z" fill="currentColor" fill-opacity="0.35"/></svg>`,
  crescent_blade: `<svg viewBox="0 0 40 40" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="square"><path d="M8 7l9 6h6l9-6-4 11 4 7-12 11-12-11 4-7-4-11z" fill="currentColor" fill-opacity="0.14"/><path d="M13 18h14M16 24l4 4 4-4"/><path d="M20 9v7" stroke-width="2.2"/></svg>`,
  hex_reactor: `<svg viewBox="0 0 40 40" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="square"><polygon points="6,10 14,5 26,5 34,10 35,27 27,35 13,35 5,27" fill="currentColor" fill-opacity="0.16"/><rect x="11" y="13" width="18" height="7"/><path d="M10 25h20M15 25v6M25 25v6M20 20v11"/></svg>`,
  twin_rift: `<svg viewBox="0 0 40 40" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="square"><polygon points="20,3 35,14 26,35 20,28 14,35 5,14" fill="currentColor" fill-opacity="0.14"/><path d="M20 3v18M8 15l12 6 12-6"/><path d="M13 24l7-4 7 4"/></svg>`,
  jade_crown: `<svg viewBox="0 0 40 40" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="square"><circle cx="20" cy="20" r="13" stroke-dasharray="14 5" fill="currentColor" fill-opacity="0.10"/><path d="M15 14C10 7 5 9 5 16c3-3 6-2 9 1M25 14c5-7 10-5 10 2-3-3-6-2-9 1"/><path d="M8 32L32 8" stroke-width="2.6"/><circle cx="20" cy="20" r="3.2" fill="currentColor"/></svg>`,
  frost_lance: `<svg viewBox="0 0 40 40" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="square"><polygon points="20,3 27,13 37,20 27,27 20,37 13,27 3,20 13,13" fill="currentColor" fill-opacity="0.14"/><polygon points="20,4 23.5,24 20,36 16.5,24" fill="currentColor" fill-opacity="0.45"/><path d="M11 23h18M14 27h12"/></svg>`,
  crimson_scythe: `<svg viewBox="0 0 40 40" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="square"><path d="M9 10c11-6 25 1 25 14-5-8-15-10-23-6z" fill="currentColor" fill-opacity="0.32"/><path d="M11 12l8 24" stroke-width="2.4"/><path d="M6 21l7 4-5 6M34 28l-8-1 4 8"/></svg>`,
  thunder_drum: `<svg viewBox="0 0 40 40" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="square"><circle cx="20" cy="20" r="12.5"/><circle cx="20" cy="6.5" r="2.6" fill="currentColor"/><circle cx="32.5" cy="15.5" r="2.6" fill="currentColor"/><circle cx="28" cy="30.5" r="2.6" fill="currentColor"/><circle cx="12" cy="30.5" r="2.6" fill="currentColor"/><circle cx="7.5" cy="15.5" r="2.6" fill="currentColor"/><polygon points="22,10 14,21 20,21 18,30 27,18 21,18" fill="currentColor"/></svg>`,
  hex_core: `<svg viewBox="0 0 40 40" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="square"><polygon points="20,4 34,12 34,28 20,36 6,28 6,12" fill="currentColor" fill-opacity="0.14"/><polygon points="20,11 28,16 28,24 20,29 12,24 12,16"/></svg>`,
};

export function getIconSvg(name: HubIconName): string {
  return ICON_SVG_MAP[name];
}

export function getMechaEmblemSvg(mechaIdOrStyle: string): string {
  const style =
    MECHA_REGISTRY[mechaIdOrStyle]?.emblemStyle ??
    (mechaIdOrStyle in MECHA_EMBLEM_MAP ? (mechaIdOrStyle as MechaEmblemStyle) : 'hex_core');
  return MECHA_EMBLEM_MAP[style] ?? MECHA_EMBLEM_MAP.hex_core;
}

/** 创建仅包含内置静态 SVG 常量的图标容器（零外部输入拼接，杜绝 XSS） */
export function createIconEl(name: HubIconName, className = 'hub-icon'): HTMLElement {
  const el = document.createElement('span');
  el.className = className;
  el.setAttribute('aria-hidden', 'true');
  el.innerHTML = ICON_SVG_MAP[name];
  return el;
}

export function createMechaEmblemEl(mechaId: string, className = 'hub-mecha-emblem'): HTMLElement {
  const el = document.createElement('span');
  el.className = className;
  el.setAttribute('aria-hidden', 'true');
  el.innerHTML = getMechaEmblemSvg(mechaId);
  return el;
}
