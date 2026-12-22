/**
 * AEGIS ZERO // 机甲决斗 — 机甲注册表运行期入口 (`src/config/mechas.ts`)
 *
 * 唯一真源为 `data/mechas.json`（前后端共用）。
 * - 离线/构建/QA 场景直接读取打包内置的 `data/mechas.json`；
 * - 联机场景可通过 `hydrateRuntimeCatalog()` 按服务端 `/api/catalog` 下发的最新配置热更新。
 */

import mechasDoc from '../../data/mechas.json' with { type: 'json' };
import type { MatchupConfig, MechaDef, MechaId, SkillDef } from '../types/registry.ts';
import { getSkillDef } from './skills.ts';

export const DEFAULT_P1_MECHA_ID: MechaId = mechasDoc.defaultP1MechaId;
export const DEFAULT_P2_MECHA_ID: MechaId = mechasDoc.defaultP2MechaId;

const mutableDefaultMatchup: { p1: MechaId; p2: MechaId } = {
  p1: mechasDoc.defaultMatchup.p1,
  p2: mechasDoc.defaultMatchup.p2,
};

export const DEFAULT_MATCHUP: MatchupConfig = mutableDefaultMatchup;

const mutableMechaOrder: MechaId[] = [...mechasDoc.order];

/** 花名册展示与选边循环顺序（联机目录更新时原地刷新） */
export const MECHA_ORDER: readonly MechaId[] = mutableMechaOrder;

const mutableMechaRegistry: Record<string, MechaDef> = {
  ...(mechasDoc.mechas as unknown as Record<string, MechaDef>),
};

export const MECHA_REGISTRY: Readonly<Record<string, MechaDef>> = mutableMechaRegistry;

/** 运行期原地更新机甲注册表与展示顺序（仅由已校验的 catalogRuntime 调用） */
export function replaceMechaRegistry(
  nextMechas: Readonly<Record<string, MechaDef>>,
  nextOrder: readonly MechaId[],
  nextDefaultMatchup?: MatchupConfig,
): void {
  for (const key of Object.keys(mutableMechaRegistry)) {
    delete mutableMechaRegistry[key];
  }
  for (const [key, def] of Object.entries(nextMechas)) {
    mutableMechaRegistry[key] = def;
  }
  const normalizedOrder = nextOrder.filter((id) => Boolean(mutableMechaRegistry[id]));
  for (const id of Object.keys(mutableMechaRegistry)) {
    if (!normalizedOrder.includes(id)) normalizedOrder.push(id);
  }
  mutableMechaOrder.splice(0, mutableMechaOrder.length, ...normalizedOrder);
  if (nextDefaultMatchup && mutableMechaRegistry[nextDefaultMatchup.p1] && mutableMechaRegistry[nextDefaultMatchup.p2]) {
    mutableDefaultMatchup.p1 = nextDefaultMatchup.p1;
    mutableDefaultMatchup.p2 = nextDefaultMatchup.p2;
  }
}

/** 辅助查表：按 ID 读取机甲定义，缺失时抛出明确中文错误 */
export function getMechaDef(mechaId: MechaId): MechaDef {
  const def = MECHA_REGISTRY[mechaId];
  if (!def) {
    throw new Error(`[MECHA_REGISTRY] 未找到机甲定义: "${mechaId}"`);
  }
  return def;
}

/** 辅助解析：解析机甲固定 5 槽位技能对象 */
export function resolveMechaSkills(def: MechaDef): {
  readonly basicCombo: SkillDef;
  readonly defense: SkillDef;
  readonly offense: readonly [SkillDef, SkillDef];
  readonly ultimate: SkillDef;
} {
  return {
    basicCombo: getSkillDef(def.loadout.basicCombo),
    defense: getSkillDef(def.loadout.defense),
    offense: [getSkillDef(def.loadout.offense[0]), getSkillDef(def.loadout.offense[1])],
    ultimate: getSkillDef(def.loadout.ultimate),
  };
}
