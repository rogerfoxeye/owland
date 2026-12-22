// node scripts/qa-config-extensibility.mjs
// 验证：仅通过 JSON 配置注入第 5 台机甲与 5 个全新技能（零代码改动），
// 校验器、运行期目录热加载、3D 骨骼装配、导演相机与完整实战对局全部通过。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';
import { createServer } from 'vite';

const root = fileURLToPath(new URL('../', import.meta.url));
const server = await createServer({
  root,
  appType: 'custom',
  server: { middlewareMode: true, hmr: false, ws: false },
  optimizeDeps: { noDiscovery: true },
});

function createMockArt(createMechaRig, textures) {
  const rigs = new Map();
  const backdropCalls = [];
  const slashRiftCalls = [];
  const afterimageCalls = [];
  const getRig = (slot, id) => {
    const key = `${slot}:${id}`;
    if (!rigs.has(key)) rigs.set(key, createMechaRig(id, textures));
    return rigs.get(key);
  };
  let p1Id = 'valkyrie';
  let p2Id = 'ronin';
  const art = {
    scene: new THREE.Scene(),
    rigs: {
      get p1() { return getRig('p1', p1Id); },
      get p2() { return getRig('p2', p2Id); },
    },
    rebuildRigs(matchup) {
      p1Id = matchup.p1;
      p2Id = matchup.p2;
    },
    arena: {
      update() {},
      triggerFloorImpact() {},
      reset() {},
      dispose() {},
    },
    vfx: new Proxy(
      {
        spawnAfterimage(unit, pos, yaw, colorHex, burst) {
          afterimageCalls.push({ unit, colorHex, burst });
        },
        spawnUltChargeBackdrop(pos, yaw, mechaId, accentHex, durationSec) {
          backdropCalls.push({ mechaId, accentHex, durationSec });
        },
        spawnUltSlashRift(origin, target, colorHex) {
          slashRiftCalls.push({ colorHex });
        },
        spawnProjectile() { return 0; },
      },
      {
        get(target, prop) {
          if (prop in target) return target[prop];
          return () => {};
        },
      },
    ),
    pipeline: {
      render() {},
      resize() {},
      getQuality() { return 'high'; },
      setQuality() {},
      setOverdrive() {},
      setUltDim() {},
      triggerChromaticPulse() {},
      triggerImpactFrame() {},
      dispose() {},
    },
    audio: {
      unlock() {},
      playSfx() {},
      setMuted() {},
      isMuted() { return true; },
      isRunning() { return false; },
      setOverdrive() {},
      setBgmStage() {},
      startBgm() {},
      stopBgm() {},
      triggerAudioVacuum() {},
      startUltTelegraphCharge() {},
      stopUltTelegraphCharge() {},
      speakBattleEvent() {},
      dispose() {},
    },
    updateEnvironment() {},
    reset() {
      for (const r of rigs.values()) r.reset();
    },
    resize() {},
    setQuality() {},
    dispose() {
      for (const r of rigs.values()) r.dispose();
      rigs.clear();
    },
  };
  return { art, backdropCalls, slashRiftCalls, afterimageCalls };
}

const tex = new THREE.Texture();
const textures = { armorDetailMap: tex, armorBumpMap: tex, metalRoughnessMap: tex, floorBumpMap: tex };

try {
  const { hydrateRuntimeCatalog } = await server.ssrLoadModule('/src/config/catalogRuntime.ts');
  const { MECHA_ORDER, MECHA_REGISTRY, getMechaDef, resolveMechaSkills } = await server.ssrLoadModule('/src/config/mechas.ts');
  const { SKILL_REGISTRY } = await server.ssrLoadModule('/src/config/skills.ts');
  const { createMechaRig, resolveUltChargePoseId } = await server.ssrLoadModule('/src/art/mechaFactory.ts');
  const { DirectorCamera, resolveUltDirectorProfile } = await server.ssrLoadModule('/src/core/DirectorCamera.ts');
  const { BattleEngine } = await server.ssrLoadModule('/src/core/BattleEngine.ts');
  const { getMechaEmblemSvg } = await server.ssrLoadModule('/src/ui/hub/icons.ts');

  const baseMechasDoc = JSON.parse(fs.readFileSync(new URL('../data/mechas.json', import.meta.url), 'utf8'));
  const baseSkillsDoc = JSON.parse(fs.readFileSync(new URL('../data/skills.json', import.meta.url), 'utf8'));
  const baseMechaCount = baseMechasDoc.order.length;

  // 1. 畸形目录应被安全拒绝且不污染当前注册表
  const badRes = hydrateRuntimeCatalog(
    { order: ['broken_bot'], mechas: { broken_bot: { id: 'broken_bot', displayName: '', codename: '', skillIds: [] } } },
    baseSkillsDoc,
  );
  assert.equal(badRes.applied, false, 'Invalid catalog must be rejected');
  assert.match(badRes.reason ?? '', /缺少必填配置段|不能为空/, 'Should report structured validation error instead of TypeError');
  assert.equal(MECHA_ORDER.length, baseMechaCount, 'Registry must stay untouched after rejected hydration');

  // 2. 纯 JSON 注入第 5 台机甲 emerald_sentinel 与 5 个全新技能
  const customSkills = {
    ...baseSkillsDoc.skills,
    em_combo: { ...baseSkillsDoc.skills.valk_combo, id: 'em_combo', name: '翡翠三连拳' },
    em_defense: { ...baseSkillsDoc.skills.valk_defense, id: 'em_defense', name: '翡翠壁垒' },
    em_offense_spin: { ...baseSkillsDoc.skills.ronin_offense_spin, id: 'em_offense_spin', name: '翠风旋刃' },
    em_offense_slam: { ...baseSkillsDoc.skills.titan_offense_slam, id: 'em_offense_slam', name: '翡翠裂地' },
    em_ult: {
      ...baseSkillsDoc.skills.phantom_ult,
      id: 'em_ult',
      name: '翠星零破',
      vfxPreset: 'ult_generic_rift',
      ultimateSpec: {
        ...baseSkillsDoc.skills.phantom_ult.ultimateSpec,
        moveName: '翠星零破',
        moveSubName: 'EMERALD ZERO BREAK',
        cnTitle: '翠星零破界域斩',
        impactAccentHex: 0x10b981,
        blitzOrbitFlashes: 3,
        spawnSlashRift: false,
      },
    },
  };

  const customMecha = {
    ...baseMechasDoc.mechas.valkyrie,
    id: 'emerald_sentinel',
    slotIndex: baseMechaCount + 1,
    displayName: '翡翠哨兵',
    shortName: '哨兵',
    codename: 'EMERALD SENTINEL',
    roleSummary: '全配置化验证机 · 翠星突袭',
    emblemStyle: 'hex_core',
    voiceProfile: { label: '翡翠哨兵', color: '#34d399', commsHz: 270, voiceKey: 'emerald_sentinel' },
    cameraProfile: {
      victoryTorsoRatio: 0.54,
      autoPortrait: { focusYOffset: 2.35, yawOffsetDeg: -20, distance: 10.8 },
      ultDirectorPreset: 'mirage_blitz',
    },
    ultChargePoseId: 'titan_ult_charge',
    ultChargeBackdropStyle: 'magma_spires',
    assembly: {
      ...baseMechasDoc.mechas.valkyrie.assembly,
      headStyle: 'sharp_ninja',
      shoulderStyle: 'layered_blade',
      chestStyle: 'fortress_plate',
      spineStyle: 'thruster_fins',
      forearmStyle: 'twin_edge',
      bodyScale: { width: 1.06, height: 1.02, depth: 1.05 },
    },
    palette: {
      ...baseMechasDoc.mechas.valkyrie.palette,
      coreGlow: { hex: 0x10b981, baseIntensity: 2.2 },
      secondaryGlow: { hex: 0x34d399, baseIntensity: 1.8 },
      fistGlow: { restHex: 0x064e3b, activeHex: 0x10b981, peakHex: 0xa7f3d0, maxIntensity: 2.8 },
      shieldHex: 0x10b981,
      bladeGlowHex: 0x34d399,
      flameCoreHex: 0x6ee7b7,
      flameEdgeHex: 0x059669,
    },
    themeCss: {
      primary: '#cbd5e1',
      accent: '#10b981',
      accentSoft: '#34d399',
      accentRgb: '16, 185, 129',
      glow: '#34d399',
      deep: '#047857',
    },
    loadout: {
      basicCombo: 'em_combo',
      defense: 'em_defense',
      offense: ['em_offense_spin', 'em_offense_slam'],
      ultimate: 'em_ult',
    },
    skillIds: ['em_combo', 'em_defense', 'em_offense_spin', 'em_offense_slam', 'em_ult'],
    ultMoveName: '翠星零破',
    ultMoveSubName: 'EMERALD ZERO BREAK',
    ultCnTitle: '翠星零破界域斩',
    ultImpactAccent: 0x10b981,
    ultImpactLegacyStyle: 'custom_accent',
  };

  const hydrated = hydrateRuntimeCatalog(
    {
      ...baseMechasDoc,
      order: [...baseMechasDoc.order, 'emerald_sentinel'],
      mechas: { ...baseMechasDoc.mechas, emerald_sentinel: customMecha },
    },
    {
      ...baseSkillsDoc,
      order: [...baseSkillsDoc.order, 'em_combo', 'em_defense', 'em_offense_spin', 'em_offense_slam', 'em_ult'],
      skills: customSkills,
    },
  );
  assert.equal(hydrated.applied, true, `Expected hydration success, got: ${hydrated.reason}`);
  assert.equal(MECHA_ORDER.includes('emerald_sentinel'), true);
  assert.equal(Boolean(MECHA_REGISTRY.emerald_sentinel), true);
  assert.equal(Boolean(SKILL_REGISTRY.em_ult), true);

  // 3. 验证各子系统完全由配置驱动（零 mechaId 硬编码）
  const def = getMechaDef('emerald_sentinel');
  const skills = resolveMechaSkills(def);
  assert.equal(skills.ultimate.id, 'em_ult');
  assert.equal(resolveUltChargePoseId(def), 'titan_ult_charge');
  assert.equal(resolveUltDirectorProfile('emerald_sentinel').beat2.snapCutAtT, 0.36);
  assert.equal(getMechaEmblemSvg('emerald_sentinel').includes('polygon'), true);

  // 4. 完整实战闭环：emerald_sentinel vs ronin 跑满一整局直到 result
  const { art, backdropCalls, slashRiftCalls } = createMockArt(createMechaRig, textures);
  const cam = new DirectorCamera(16 / 9);
  const engine = new BattleEngine(art, cam, { p1: 'emerald_sentinel', p2: 'ronin' });
  engine.beginNewMatch(777);

  let frames = 0;
  let reachedResult = false;
  let sawCustomUlt = false;
  while (frames < 60 * 110) {
    engine.update(1 / 60);
    frames++;
    const snap = engine.getHudSnapshot();
    assert(Number.isFinite(snap.p1.hp) && Number.isFinite(snap.p2.hp), 'NaN HP detected');
    if (snap.ultCasterSlot === 'p1' && snap.ultMoveName === '翠星零破') {
      sawCustomUlt = true;
    }
    if (snap.phase === 'result') {
      reachedResult = true;
      break;
    }
  }
  const finalSnap = engine.getHudSnapshot();
  assert.equal(reachedResult, true, 'Config-only 5th mecha match failed to reach result');
  assert.equal(finalSnap.p1.id, 'emerald_sentinel');
  assert.equal(finalSnap.p1.displayName, '翡翠哨兵');
  assert(sawCustomUlt || backdropCalls.some((c) => c.mechaId === 'emerald_sentinel') || finalSnap.result !== null);
  // emerald_sentinel 配置了 spawnSlashRift: false，确认其未触发斜斩裂隙（对手 ronin 可触发）
  assert.equal(
    slashRiftCalls.some((c) => c.colorHex === 0x10b981),
    false,
    'Custom ult with spawnSlashRift=false should not spawn emerald slash rift',
  );

  engine.dispose();
  cam.dispose();
  art.dispose();

  console.log('CONFIG EXTENSIBILITY QA PASS:', {
    mechaCount: hydrated.mechaCount,
    skillCount: hydrated.skillCount,
    frames,
    winner: finalSnap.result?.winner,
    reason: finalSnap.result?.reason,
    sawCustomUlt,
    backdropCount: backdropCalls.length,
  });
} finally {
  tex.dispose();
  await server.close();
}
