// Run with node scripts/qa-poses.mjs. No browser, renderer or GPU required.
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { Texture, Vector3 } from 'three';
import { createServer } from 'vite';

const server = await createServer({
  root: fileURLToPath(new URL('../', import.meta.url)),
  server: { middlewareMode: true, hmr: false, ws: false },
  appType: 'custom',
  optimizeDeps: { noDiscovery: true },
});
const texture = new Texture();
const textures = { armorDetailMap: texture, armorBumpMap: texture, metalRoughnessMap: texture, floorBumpMap: texture };
const dt = 1 / 60;
const landmarks = ['head', 'rightFist', 'leftFist', 'pelvis'];
const distance = (a, b) => Math.max(...a.map((point, i) => point.distanceTo(b[i])));

function verify(rig, def, ultimate, recoverySec) {
  const { id } = def;
  const state = {
    id, slot: 'p1', position: new Vector3(), velocity: new Vector3(),
    targetPos: new Vector3(0, 2, 5), yaw: 0, airHeight: 0, boostIntensity: 0,
    hitFlash: 0, phaseShiftAlpha: 1, chargeRatio: 0, shieldRatio: 0,
    shieldHitFlash: 0, parryFlash: 0, fistChargeGlow: 0, ultTelegraph: 0,
  };
  function sample(action, progress, extra = {}) {
    rig.updatePose({
      ...state, action, actionProgress: progress, isKo: action === 'ko',
      poseModifier: def.poseModifier, ...extra,
    }, dt, dt);
    const points = landmarks.map(key => rig.bones[key].getWorldPosition(new Vector3()));
    const tag = id + ' ' + action + ' ' + progress.toFixed(2);
    assert(points.every(v => v.toArray().every(Number.isFinite)), tag + ' invalid transform');
    if (action === 'ko' || extra.isKnockdown) {
      assert(Math.abs(rig.measureWholeBodyMinY()) < 0.01, tag + ' lost floor contact');
    }
    return points;
  }
  function sequence(action, frames, extra) {
    return Array.from({ length: frames }, (_, i) => sample(action, (i + 1) / frames, extra));
  }
  const guard = sequence('idle', 30).at(-1);
  const standing = guard[0].y;
  const fall = sequence('skid_knockback', 66, { isKnockdown: true });
  assert(fall[32][0].y < standing * 0.35, id + ' failed to fall');
  assert(fall.at(-1)[0].y > standing * 0.9, id + ' failed to rise');
  const heavyFall = sequence('skid_knockback', 87, { isKnockdown: true });
  assert(heavyFall[43][0].y < standing * 0.35, id + ' failed to fall after ultimate');
  assert(heavyFall.at(-1)[0].y > standing * 0.9, id + ' failed to rise after ultimate');
  const ko = sequence('ko', 75);
  assert(ko.slice(-24).every(frame => frame[0].y < standing * 0.35), id + ' KO stood up');
  if (id === 'ronin') {
    const tipY = rig.bones.sockets.bladeTip.getWorldPosition(new Vector3()).y;
    assert(tipY >= 0 && tipY < 0.35, 'Ronin KO blade tip at ' + tipY + 'm');
  }
  // Reset to a new round. A defeated unit must never recover in the KO sequence.
  rig.reset();
  sequence('idle', 35);
  const skillPose = {
    poseId: ultimate.poseId,
    poseModifier: { ...def.poseModifier, ...ultimate.poseModifier },
  };
  const active = sequence('ult_active', Math.round(ultimate.ultimateSpec.activeSec / dt), skillPose);
  const recovery = sequence('ult_recovery', Math.round(recoverySec / dt), skillPose);
  const idle = sequence('idle', 30);
  const join = Math.max(distance(active.at(-1), recovery[0]), distance(recovery.at(-1), idle[0]));
  const motion = Math.max(...recovery.map(frame => distance(active.at(-1), frame)));
  console.log(id, 'standing/down/KO/join/motion (m):',
    [standing, fall[32][0].y, ko.at(-1)[0].y, join, motion].map(v => v.toFixed(3)).join(' / '));
  // At 60 Hz, keep both state boundaries within 3% of standing head height.
  assert(join < 0.03 * standing, id + ' abrupt transition');
  assert(motion > 0.04 * standing, id + ' frozen recovery');
  assert(distance(idle.at(-1), guard) < 0.14 * standing, id + ' failed to return to guard');
}

try {
  const { ULT_RECOVERY_SEC } = await server.ssrLoadModule('/src/core/BattleEngine.ts');
  const { createMechaRig } = await server.ssrLoadModule('/src/art/mechaFactory.ts');
  const { MECHA_ORDER, getMechaDef, resolveMechaSkills } = await server.ssrLoadModule('/src/config/mechas.ts');
  for (const id of MECHA_ORDER) {
    const def = getMechaDef(id);
    const rig = createMechaRig(def, textures);
    try {
      verify(rig, def, resolveMechaSkills(def).ultimate, ULT_RECOVERY_SEC);
    } finally {
      rig.dispose();
    }
  }
} finally {
  texture.dispose();
  await server.close();
}
