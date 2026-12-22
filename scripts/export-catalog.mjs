/**
 * AEGIS ZERO // 共享静态配置校验与哈希同步脚本 (`scripts/export-catalog.mjs`)
 *
 * 运行方式：
 *   node --experimental-strip-types scripts/export-catalog.mjs
 *
 * 职责：
 * 1. 直接以 `data/mechas.json` 与 `data/skills.json` 为唯一真源（前后端共用）；
 * 2. 运行 `validateRegistries()` + `assertBaselineLocked()` 强校验确保零脏数据；
 * 3. 确定性刷新两份 JSON 的 `order` 与 SHA-256 `catalogHash`。
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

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
  const mechasPath = path.join(DATA_DIR, 'mechas.json');
  const skillsPath = path.join(DATA_DIR, 'skills.json');

  const rawMechas = JSON.parse(fs.readFileSync(mechasPath, 'utf8'));
  const rawSkills = JSON.parse(fs.readFileSync(skillsPath, 'utf8'));

  const mechaOrder = Array.isArray(rawMechas.order) && rawMechas.order.length > 0
    ? [...rawMechas.order]
    : Object.keys(rawMechas.mechas ?? {});
  for (const id of Object.keys(rawMechas.mechas ?? {})) {
    if (!mechaOrder.includes(id)) mechaOrder.push(id);
  }
  const defaultMatchup = rawMechas.defaultMatchup ?? {
    p1: rawMechas.defaultP1MechaId ?? mechaOrder[0],
    p2: rawMechas.defaultP2MechaId ?? mechaOrder[1] ?? mechaOrder[0],
  };

  const report = validateRegistries(rawMechas.mechas, rawSkills.skills, {
    throwOnError: false,
    mechaOrder,
    defaultMatchup,
  });
  if (!report.ok) {
    console.error('[export-catalog] 注册表校验失败:', report.errors);
    process.exit(1);
  }
  assertBaselineLocked(rawMechas.mechas, rawSkills.skills);

  const schemaVersion = rawMechas.schemaVersion || SCHEMA_VERSION;
  const mechasPayload = {
    defaultMatchup,
    defaultP1MechaId: rawMechas.defaultP1MechaId ?? defaultMatchup.p1,
    defaultP2MechaId: rawMechas.defaultP2MechaId ?? defaultMatchup.p2,
    order: mechaOrder,
    mechas: rawMechas.mechas,
  };
  const mechasHash = sha256Hex({ schemaVersion, ...mechasPayload });
  const mechasDoc = {
    schemaVersion,
    catalogHash: mechasHash,
    ...mechasPayload,
  };

  const skillsSchemaVersion = rawSkills.schemaVersion || SCHEMA_VERSION;
  const skillsPayload = {
    energyRules: rawSkills.energyRules,
    order: Object.keys(rawSkills.skills),
    skills: rawSkills.skills,
  };
  const skillsHash = sha256Hex({ schemaVersion: skillsSchemaVersion, ...skillsPayload });
  const skillsDoc = {
    schemaVersion: skillsSchemaVersion,
    catalogHash: skillsHash,
    ...skillsPayload,
  };

  fs.writeFileSync(mechasPath, JSON.stringify(mechasDoc, null, 2) + '\n', 'utf8');
  fs.writeFileSync(skillsPath, JSON.stringify(skillsDoc, null, 2) + '\n', 'utf8');

  console.log(
    JSON.stringify(
      {
        ok: true,
        schemaVersion,
        mechas: {
          path: 'data/mechas.json',
          count: mechaOrder.length,
          catalogHash: mechasHash,
        },
        skills: {
          path: 'data/skills.json',
          count: Object.keys(rawSkills.skills).length,
          catalogHash: skillsHash,
        },
      },
      null,
      2,
    ),
  );
}

main();
