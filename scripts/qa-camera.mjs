// node scripts/qa-camera.mjs [--baseline]  (baseline uses the camera from HEAD)
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Raycaster, Texture, Vector3 } from 'three';
import { createServer } from 'vite';

const root = fileURLToPath(new URL('../', import.meta.url));
const baseline = process.argv.includes('--baseline');
const server = await createServer({
  root, appType: 'custom', server: { middlewareMode: true, hmr: false, ws: false },
  optimizeDeps: { noDiscovery: true },
  plugins: baseline ? [{
    name: 'baseline-camera', enforce: 'pre',
    load(id) {
      if (id.endsWith('/src/core/DirectorCamera.ts')) {
        return execFileSync('git', ['show', 'HEAD:src/core/DirectorCamera.ts'], { cwd: root, encoding: 'utf8' });
      }
    },
  }] : [],
});
const tex = new Texture();
const textures = { armorDetailMap: tex, armorBumpMap: tex, metalRoughnessMap: tex };
const dt = 1 / 60;
const scenarios = [
  ['close', 'p1', 0, 0, Math.PI / 2],
  ['reverse', 'p2', 0, 0, -Math.PI / 2],
  ['rim', 'p1', 13.6, 0, 0],
];
function fighter(id, slot, position, yaw) {
  return {
    id, slot, position, yaw, velocity: new Vector3(), targetPos: new Vector3(),
    airHeight: 0, boostIntensity: 0, hitFlash: 0, phaseShiftAlpha: 1, chargeRatio: 0,
    shieldRatio: 0, shieldHitFlash: 0, parryFlash: 0, fistChargeGlow: 0,
    ultTelegraph: 0, action: 'idle', actionProgress: 0,
  };
}
const ray = new Raycaster();
function opaque(root) {
  const meshes = [];
  root.traverseVisible(o => {
    if (o.isMesh && !o.material.transparent && o.material.visible) meshes.push(o);
  });
  if (!meshes.length) throw Error('no test geometry');
  return meshes;
}
function blocked(camera, point, meshes, surface) {
  const delta = point.clone().sub(camera.position);
  ray.far = delta.length();
  ray.near = camera.near;
  ray.set(camera.position, delta.normalize());
  // Stop at the visible faceplate/chest, not a joint buried inside the hull.
  ray.far = ray.intersectObjects(surface, false)[0]?.distance ?? ray.far;
  return ray.intersectObjects(meshes, false).length > 0;
}

function checkFree(DirectorCamera, gap, yaw, x) {
  const director = new DirectorCamera(16 / 9);
  const camera = director.camera;
  const p1 = fighter('titan', 'p1', new Vector3(x, 0, -gap / 2), 0);
  const p2 = fighter('titan', 'p2', new Vector3(x, 0, gap / 2), Math.PI);
  const input = { phase: 'fighting', introProgress: 1, p1, p2, arenaRadius: 15.5,
    playbackSpeed: 1, ultTelegraph: 0 };
  for (let i = 0; i < 120; i++) director.update(input, dt);
  director.handlePointerDown({ button: 0, clientX: 0, clientY: 0 });
  director.handlePointerMove({ clientX: (director.userAzimuth - yaw) / 0.006, clientY: 0 });
  director.handleWheel({ preventDefault() {}, deltaY: -1600 });
  for (let i = 0; i < 120; i++) director.update(input, dt);
  camera.updateMatrixWorld();
  const points = [p1, p2].flatMap(p => [0, 4.55].map(y => p.position.clone().setY(y)));
  const nearest = Math.min(...[p1, p2].map(p => p.position.clone().setY(2).distanceTo(camera.position)));
  const misses = points.filter(pt => {
    const ndc = pt.project(camera);
    return Math.max(Math.abs(ndc.x), Math.abs(ndc.y), Math.abs(ndc.z)) > 1;
  }).length;
  console.log('free gap=%s yaw=%s x=%s nearest=%s misses=%s', gap, yaw.toFixed(2), x, nearest.toFixed(2), misses);
  director.dispose();
  return misses + Number(nearest < 2);
}

// The same trajectory at both frame rates includes a drop, crossover, dash,
// vertical launch, knockout and front-facing victory orbit.
function checkAuto(DirectorCamera, aspect, hz) {
  const director = new DirectorCamera(aspect);
  const camera = director.camera;
  const a = fighter('ronin', 'p1', new Vector3(), Math.PI / 2);
  const b = fighter('titan', 'p2', new Vector3(), -Math.PI / 2);
  const input = { phase: 'intro', p1: a, p2: b, arenaRadius: 15.5, playbackSpeed: 1 };
  let peakTime = 0, misses = 0, maxStep = 0, maxTurn = 0, fill = 0;
  const samples = [];
  const pos = new Vector3();
  const rot = camera.quaternion.clone();
  for (let i = 1; i <= hz * 12; i++) {
    const t = i / hz;
    const fall = Math.max(0, 16 * (1 - (t / 1.05) ** 2));
    input.introProgress = Math.min(1, t / 2.4);
    input.phase = t < 2.4 ? 'intro' : t < 6 ? 'fighting' : t < 8 ? 'overdrive' : t < 9 ? 'ko_slowmo' : 'result';
    const x = t < 2.4 ? 5.2 : 5.2 - 4 * Math.min(1, (t - 2.4) * 2)
      - 2.4 * Math.min(1, Math.max(0, (t - 4) * 5))
      - 7 * Math.min(1, Math.max(0, (t - 5) * 3));
    const angle = Math.min(1, Math.max(0, t - 6)) * 1.2;
    const shift = Math.min(1, Math.max(0, (t - 5) * 3)) * 4;
    a.position.set(shift - x * Math.cos(angle), fall, -x * Math.sin(angle));
    b.position.set(shift + x * Math.cos(angle), fall, x * Math.sin(angle));
    a.airHeight = t > 7 && t < 8 ? 4.2 * Math.sin(Math.PI * (t - 7)) : 0;
    if (t >= 8) { a.isKo = true; input.winnerSlot = 'p2'; }
    director.update(input, 1 / hz);
    camera.updateMatrixWorld();
    if (t > 0.4) {
      if (pos.distanceTo(camera.position) * hz > maxStep) peakTime = t;
      maxStep = Math.max(maxStep, pos.distanceTo(camera.position) * hz);
      maxTurn = Math.max(maxTurn, rot.angleTo(camera.quaternion) * hz);
    }
    pos.copy(camera.position);
    rot.copy(camera.quaternion);
    if (i % Math.round(hz / 2) === 0) samples.push(pos.clone());
    if (t >= 2.4 && t < 9) {
      for (const [unit, height] of [[a, 4.2], [b, 4.55]]) {
        const foot = unit.position.clone().setY(unit.airHeight).project(camera);
        const head = unit.position.clone().setY(unit.airHeight + height).project(camera);
        if (Math.abs(head.x) > 0.96 || Math.abs(foot.x) > 0.96 || head.y > 0.64 || foot.y < -0.72) misses++;
        if (unit === b && t === 4) fill = (head.y - foot.y) / 2;
      }
    }
  }
  const view = camera.position.clone().sub(b.position).setY(0).normalize();
  const front = new Vector3(Math.sin(b.yaw), 0, Math.cos(b.yaw));
  const victoryAngle = view.angleTo(front) * 180 / Math.PI;
  const winnerX = b.position.clone().setY(2).project(camera).x;
  const bad = misses || maxStep > 50 || maxTurn > 4 || !(fill > 0.44 && fill < 0.53)
    || !(victoryAngle > 30 && victoryAngle < 40 && winnerX > 0.15 && winnerX < 0.6 && camera.position.y < 1.4);
  console.log('auto', { aspect, hz, misses, peakTime, maxStep, maxTurn, fill, victoryAngle, winnerX });
  director.dispose();
  return { samples, bad: Number(Boolean(bad)) };
}

function check(DirectorCamera, rig, enemy, def, skill, [name, slot, x, z, yaw], scale) {
  const director = new DirectorCamera(16 / 9);
  const camera = director.camera;
  const hero = fighter(def.id, slot, new Vector3(x, 0, z), yaw);
  const start = hero.position.clone().addScaledVector(new Vector3(Math.sin(yaw), 0, Math.cos(yaw)), 2.15);
  const foe = fighter('titan', slot === 'p1' ? 'p2' : 'p1', start, yaw + Math.PI);
  hero.targetPos.copy(foe.position).y = foe.targetPos.copy(hero.position).y = 1.9;
  const input = {
    phase: 'fighting', introProgress: 1, [slot]: hero, [foe.slot]: foe, arenaRadius: 15.5,
    playbackSpeed: 1, ultTelegraph: 0, lastAttackerSlot: slot, lastAttacker: def.id,
  };
  const { freezeSec, activeSec } = skill.ultimateSpec;
  rig.reset();
  enemy.reset();
  for (let i = 0; i < 60; i++) {
    director.update(input, dt);
    rig.updatePose(hero, dt, dt);
    enemy.updatePose(foe, dt, dt);
  }
  const meshes = opaque(enemy.root);
  const helmet = opaque(rig.bones.head);
  const torso = opaque(rig.bones.torso);
  director.triggerEvent({
    type: 'ult_startup', priority: 3, focusUnit: hero.id, otherUnit: foe.id,
    focusSlot: slot, otherSlot: foe.slot, heroYaw: yaw, heroMechaId: hero.id,
    focusPos: hero.position, duration: freezeSec + activeSec, shakeIntensity: 0,
  });
  let clipped = 0, hidden = 0, both = 0, releaseCrop = 0, overlap = 0, samples = 0, wrongSlot = 0;
  let drift = 0;
  const lastRotation = camera.quaternion.clone();
  function checkReturn() {
    if (!Number.isFinite(camera.position.length()) || camera.quaternion.angleTo(lastRotation) > 0.15) drift++;
    lastRotation.copy(camera.quaternion);
  }
  for (let i = 1; i <= Math.round((freezeSec + skill.hitAtSec) / dt); i++) {
    const t = i * dt;
    const charging = t < freezeSec - 1e-6;
    hero.action = charging ? 'ult_startup' : 'ult_active';
    hero.poseId = charging ? undefined : skill.poseId;
    hero.actionProgress = charging ? t / freezeSec : (t - freezeSec) / activeSec;
    hero.fistChargeGlow = hero.chargeRatio = charging ? t / freezeSec : 1;
    director.update(input, dt);
    rig.updatePose(hero, dt * (charging ? (freezeSec - t < 0.2 ? 0.02 : scale) : 1), dt);
    camera.updateMatrixWorld();
    const head = rig.bones.head.getWorldPosition(new Vector3());
    const chest = rig.bones.torso.localToWorld(new Vector3(0, 0.58, 0));
    const visible = point => {
      const p = point.clone().project(camera);
      return Math.abs(p.x) < 1 && Math.abs(p.y) < (charging ? 0.83 : 1) && Math.abs(p.z) < 1;
    };
    const portrait = director.portraitSlot;
    if (!baseline && (charging ? portrait !== slot : portrait != null)) wrongSlot++;
    const visibleFoe = portrait !== slot;
    const faceBlocked = visibleFoe && blocked(camera, head, meshes, helmet);
    const chestBlocked = visibleFoe && blocked(camera, chest, meshes, torso);
    if (charging) {
      lastRotation.copy(camera.quaternion);
      samples++;
      if (!visible(head)) clipped++;
      if (faceBlocked) hidden++;
      if (faceBlocked && chestBlocked) both++;
    } else {
      checkReturn();
      if (!visible(head) || !visible(enemy.bones.head.getWorldPosition(new Vector3()))) releaseCrop++;
      // During a dash, actors can cross each other's silhouette. Report those
      // frames separately from clipping or a broken portrait which are regressions.
      if (faceBlocked && chestBlocked) overlap++;
    }
  }
  let ejected = 0;
  if (name !== 'rim') {
    const origin = foe.position.clone();
    const axis = origin.clone().sub(hero.position).normalize();
    for (let i = 1; i <= 66; i++) {
      const p = i / 66;
      foe.position.copy(origin).addScaledVector(axis, skill.knockback * (1 - (1 - Math.min(1, p / 0.56)) ** skill.skidPower));
      foe.action = 'skid_knockback';
      foe.actionProgress = p;
      foe.isKnockdown = true;
      hero.actionProgress = Math.min(1, (skill.hitAtSec + i * dt) / activeSec);
      director.update(input, dt);
      checkReturn();
      camera.updateMatrixWorld();
      rig.updatePose(hero, dt, dt);
      enemy.updatePose(foe, dt, dt);
      if ([rig, enemy].some(r => [r.bones.head, r.bones.pelvis].some(b => {
        const point = b.getWorldPosition(new Vector3()).project(camera);
        return Math.max(Math.abs(point.x), Math.abs(point.y), Math.abs(point.z)) > 1;
      }))) ejected++;
    }
  }
  director.dispose();
  console.log(def.id, name, JSON.stringify({ samples, clipped, hidden, both, releaseCrop, overlap, ejected, wrongSlot, drift }));
  return clipped + hidden + releaseCrop + ejected + wrongSlot + drift;
}

const rigs = [];
try {
  const { DirectorCamera } = await server.ssrLoadModule('/src/core/DirectorCamera.ts');
  const { createMechaRig } = await server.ssrLoadModule('/src/art/mechaFactory.ts');
  const { MECHA_ORDER, getMechaDef, resolveMechaSkills } = await server.ssrLoadModule('/src/config/mechas.ts');
  const { COMBAT_FEEL_CONFIG } = await server.ssrLoadModule('/src/config/balance.ts');
  const enemy = createMechaRig('titan', textures);
  rigs.push(enemy);
  let issues = 0;
  for (const aspect of [16 / 9, 4 / 3, 21 / 9]) {
    const low = checkAuto(DirectorCamera, aspect, 60);
    const high = checkAuto(DirectorCamera, aspect, 144);
    const error = Math.max(...low.samples.map((p, i) => p.distanceTo(high.samples[i])));
    console.log('60/144 Hz maximum position difference (m)', error);
    issues += low.bad + high.bad + Number(error > 0.55);
  }
  for (const args of [[2.15, Math.PI / 2, 0], [11, 0, 0], [13, Math.PI / 2, 0], [2.15, Math.PI / 2, 13.6]]) {
    issues += checkFree(DirectorCamera, ...args);
  }
  for (const id of MECHA_ORDER) {
    const def = getMechaDef(id);
    const rig = createMechaRig(id, textures);
    rigs.push(rig);
    for (const scenario of scenarios) {
      issues += check(DirectorCamera, rig, enemy, def, resolveMechaSkills(def).ultimate,
        scenario, COMBAT_FEEL_CONFIG.ultimateStart.slowMoScale);
    }
  }
  if (issues && !baseline) process.exitCode = 1;
  console.log(baseline ? 'HEAD camera baseline' : 'Current camera', 'failed checks:', issues);
} finally {
  rigs.forEach(rig => rig.dispose());
  tex.dispose();
  await server.close();
}

