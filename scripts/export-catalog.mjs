/**
 * AEGIS ZERO // 机甲决斗 v6.0 — 共享静态配置导出脚本 (`scripts/export-catalog.mjs`)
 *
 * 运行方式：
 *   node --experimental-strip-types scripts/export-catalog.mjs
 *
 * 职责：
 * 1. 直接读取前端真源 `src/config/mechas.ts` 与 `src/config/skills.ts`；
 * 2. 运行 `validateRegistries()` + `assertBaselineLocked()` 强校验确保零脏数据；
 * 3. 导出确定性 JSON 至 `data/mechas.json` 与 `data/skills.json`，附带 `schemaVersion` 与 SHA-256 `catalogHash`。
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  DEFAULT_MATCHUP,
  DEFAULT_P1_MECHA_ID,
  DEFAULT_P2_MECHA_ID,
  MECHA_ORDER,
  MECHA_REGISTRY,
} from '../src/config/mechas.ts';
import { SKILL_ENERGY_RULES, SKILL_REGISTRY } from '../src/config/skills.ts';
import { assertBaselineLocked, validateRegistries } from '../src/config/validator.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_ROOT = path.resolve(__dirname, '..');
const DATA_DIR = path.join(PROJECT_ROOT, 'data');

const SCHEMA_VERSION = '6.0.0';

/** 确定性递归键排序，保证跨平台哈希 100% 一致 */
function canonicalize(value) {
  if (value === null || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map(canonicalize);
  }
  const sorted = {};
  for (const key of Object.keys(value).sort()) {
    const v = value[key];
    if (v !== undefined) {
      sorted[key] = canonicalize(v);
    }
  }
  return sorted;
}

function sha256Hex(obj) {
  const payload = JSON.stringify(canonicalize(obj));
  return crypto.createHash('sha256').update(payload, 'utf8').digest('hex');
}

function main() {
  const report = validateRegistries(MECHA_REGISTRY, SKILL_REGISTRY);
  if (!report.ok) {
    console.error('[export-catalog] 注册表校验失败:', report.errors);
    process.exit(1);
  }
  assertBaselineLocked();

  fs.mkdirSync(DATA_DIR, { recursive: true });

  const mechasPayload = {
    defaultMatchup: DEFAULT_MATCHUP,
    defaultP1MechaId: DEFAULT_P1_MECHA_ID,
    defaultP2MechaId: DEFAULT_P2_MECHA_ID,
    order: [...MECHA_ORDER],
    mechas: MECHA_REGISTRY,
  };
  const mechasHash = sha256Hex({ schemaVersion: SCHEMA_VERSION, ...mechasPayload });
  const mechasDoc = {
    schemaVersion: SCHEMA_VERSION,
    catalogHash: mechasHash,
    ...mechasPayload,
  };

  const skillsPayload = {
    energyRules: SKILL_ENERGY_RULES,
    order: Object.keys(SKILL_REGISTRY),
    skills: SKILL_REGISTRY,
  };
  const skillsHash = sha256Hex({ schemaVersion: SCHEMA_VERSION, ...skillsPayload });
  const skillsDoc = {
    schemaVersion: SCHEMA_VERSION,
    catalogHash: skillsHash,
    ...skillsPayload,
  };

  const mechasOut = path.join(DATA_DIR, 'mechas.json');
  const skillsOut = path.join(DATA_DIR, 'skills.json');

  fs.writeFileSync(mechasOut, JSON.stringify(mechasDoc, null, 2) + '\n', 'utf8');
  fs.writeFileSync(skillsOut, JSON.stringify(skillsDoc, null, 2) + '\n', 'utf8');

  console.log(
    JSON.stringify(
      {
        ok: true,
        schemaVersion: SCHEMA_VERSION,
        mechas: {
          path: 'data/mechas.json',
          count: MECHA_ORDER.length,
          catalogHash: mechasHash,
        },
        skills: {
          path: 'data/skills.json',
          count: Object.keys(SKILL_REGISTRY).length,
          catalogHash: skillsHash,
        },
      },
      null,
      2,
    ),
  );
}

main();
