/**
 * AEGIS ZERO // 机甲决斗 — 技能注册表运行期入口 (`src/config/skills.ts`)
 *
 * 唯一真源为 `data/skills.json`（前后端共用）。
 * - 离线/构建/QA 场景直接读取打包内置的 `data/skills.json`；
 * - 联机场景可通过 `hydrateRuntimeCatalog()` 按服务端 `/api/catalog` 下发的最新配置热更新。
 */

import skillsDoc from '../../data/skills.json' with { type: 'json' };
import type { SkillDef } from '../types/registry.ts';

/** 全局能量规则锁死常量 */
export const SKILL_ENERGY_RULES = {
  readonlyMax: skillsDoc.energyRules.readonlyMax,
  ultimateEnergyCost: skillsDoc.energyRules.ultimateEnergyCost,
  perfectDefenseEnergyMultiplier: skillsDoc.energyRules.perfectDefenseEnergyMultiplier,
} as const;

const mutableSkillRegistry: Record<string, SkillDef> = {
  ...(skillsDoc.skills as unknown as Record<string, SkillDef>),
};

export const SKILL_REGISTRY: Readonly<Record<string, SkillDef>> = mutableSkillRegistry;

/** 运行期原地更新技能注册表（仅由已校验的 catalogRuntime 调用） */
export function replaceSkillRegistry(nextSkills: Readonly<Record<string, SkillDef>>): void {
  for (const key of Object.keys(mutableSkillRegistry)) {
    delete mutableSkillRegistry[key];
  }
  for (const [key, def] of Object.entries(nextSkills)) {
    mutableSkillRegistry[key] = def;
  }
}

/** 辅助查表：按 ID 读取技能定义，缺失时抛出明确中文错误 */
export function getSkillDef(skillId: string): SkillDef {
  const def = SKILL_REGISTRY[skillId];
  if (!def) {
    throw new Error(`[SKILL_REGISTRY] 未找到技能定义: "${skillId}"`);
  }
  return def;
}
