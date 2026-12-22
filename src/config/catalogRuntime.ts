/**
 * AEGIS ZERO // 运行期目录热加载桥接 (`src/config/catalogRuntime.ts`)
 *
 * 在联机大厅拉取 `/api/catalog` 后，对服务端下发的 `mechas` / `skills` 做强校验，
 * 校验通过后原子更新前端内存中的 `MECHA_REGISTRY`、`MECHA_ORDER` 与 `SKILL_REGISTRY`；
 * 校验失败时安全回退内置配置，绝不污染运行态。
 */

import type { MatchupConfig, MechaDef, SkillDef } from '../types/registry.ts';
import { DEFAULT_MATCHUP, MECHA_REGISTRY, replaceMechaRegistry } from './mechas.ts';
import { replaceSkillRegistry } from './skills.ts';
import { validateRegistries } from './validator.ts';

export interface RuntimeCatalogMechasPayload {
  readonly order?: readonly string[];
  readonly defaultMatchup?: MatchupConfig;
  readonly defaultP1MechaId?: string;
  readonly defaultP2MechaId?: string;
  readonly mechas?: Readonly<Record<string, unknown>>;
}

export interface RuntimeCatalogSkillsPayload {
  readonly order?: readonly string[];
  readonly skills?: Readonly<Record<string, unknown>>;
}

export interface RuntimeCatalogHydrationResult {
  readonly applied: boolean;
  readonly mechaCount: number;
  readonly skillCount: number;
  readonly reason?: string;
}

/**
 * 校验并原子注入服务端下发的机甲与技能目录。
 */
export function hydrateRuntimeCatalog(
  mechasPayload: RuntimeCatalogMechasPayload | null | undefined,
  skillsPayload: RuntimeCatalogSkillsPayload | null | undefined,
): RuntimeCatalogHydrationResult {
  if (
    !mechasPayload?.mechas ||
    typeof mechasPayload.mechas !== 'object' ||
    Array.isArray(mechasPayload.mechas) ||
    !skillsPayload?.skills ||
    typeof skillsPayload.skills !== 'object' ||
    Array.isArray(skillsPayload.skills)
  ) {
    return {
      applied: false,
      mechaCount: 0,
      skillCount: 0,
      reason: '目录载荷缺少合法的 mechas 或 skills 对象',
    };
  }

  const rawMechas = mechasPayload.mechas as Readonly<Record<string, MechaDef>>;
  const nextMechas: Record<string, MechaDef> = {};
  for (const [id, incoming] of Object.entries(rawMechas)) {
    const existing = MECHA_REGISTRY[id];
    if (existing && incoming && typeof incoming === 'object') {
      nextMechas[id] = {
        ...incoming,
        shortName: incoming.shortName ?? existing.shortName,
        emblemStyle: incoming.emblemStyle ?? existing.emblemStyle,
        voiceProfile: incoming.voiceProfile ?? existing.voiceProfile,
        cameraProfile: incoming.cameraProfile ?? existing.cameraProfile,
        ultChargePoseId: incoming.ultChargePoseId ?? existing.ultChargePoseId,
        ultChargeBackdropStyle: incoming.ultChargeBackdropStyle ?? existing.ultChargeBackdropStyle,
      };
    } else {
      nextMechas[id] = incoming;
    }
  }
  const nextSkills = skillsPayload.skills as Readonly<Record<string, SkillDef>>;
  const rawOrder = Array.isArray(mechasPayload.order) && mechasPayload.order.length > 0
    ? [...mechasPayload.order]
    : Object.keys(nextMechas);
  const p1 = mechasPayload.defaultMatchup?.p1 ?? mechasPayload.defaultP1MechaId ?? rawOrder[0] ?? DEFAULT_MATCHUP.p1;
  const p2 = mechasPayload.defaultMatchup?.p2 ?? mechasPayload.defaultP2MechaId ?? rawOrder[1] ?? rawOrder[0] ?? DEFAULT_MATCHUP.p2;
  const nextDefaultMatchup: MatchupConfig = { p1, p2 };

  let report;
  try {
    report = validateRegistries(nextMechas, nextSkills, {
      throwOnError: false,
      mechaOrder: rawOrder,
      defaultMatchup: nextDefaultMatchup,
    });
  } catch (err) {
    return {
      applied: false,
      mechaCount: Object.keys(nextMechas).length,
      skillCount: Object.keys(nextSkills).length,
      reason: err instanceof Error ? err.message : String(err),
    };
  }

  if (!report.ok) {
    const firstErr = report.errors[0];
    return {
      applied: false,
      mechaCount: report.mechaCount,
      skillCount: report.skillCount,
      reason: firstErr
        ? `[${firstErr.scope}:${firstErr.targetId}] ${firstErr.path}: ${firstErr.message}`
        : '目录校验未通过',
    };
  }

  replaceSkillRegistry(nextSkills);
  replaceMechaRegistry(nextMechas, rawOrder, nextDefaultMatchup);
  return {
    applied: true,
    mechaCount: report.mechaCount,
    skillCount: report.skillCount,
  };
}
