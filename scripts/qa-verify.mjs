/**
 * IRON CLASH // 赛博楼顶机甲对拳 — v4.0 全量 QA 回归自动化验收脚本 (`scripts/qa-verify.mjs`)
 *
 * 直接通过 Vite SSR 加载真实生产 TypeScript 源码：
 * - `src/core/BattleEngine.ts`
 * - `src/core/DirectorCamera.ts`
 * - `src/art/audioEngine.ts`
 * - `src/config/balance.ts`
 *
 * 完整执行：
 * 1. 真实引擎默认 100 局连跑 (intro -> fighting -> overdrive -> ko_slowmo -> result -> restart)
 * 2. 开放停机坪 (R=15.5m -> 9.5m) 边界防穿透、无屏障柱/无中央水晶球确认、四维资源值域、零 NaN / 零异常 / 零泄漏
 * 3. v4.0 近身功夫对拳专项回归断言：
 *    - 四大新动作真实触发并闭环：`fist_clash` / `aerial_slam` / `spin_kick` / `skid_knockback`
 *    - `airHeight` 全帧有限且非负 (`>= 0`)、腾空峰值有效、结算严格归 `0`
 *    - `fistChargeGlow` 全帧有限且严格落于 `[0, 1]`、单拳紫电/炽金蓄力爆拳视觉链路有效触发
 *    - 单局时长 配置窗口 达标率、均时与双机胜率监控
 *    - 大招 `0.72s` 停表真冻结 + `2.40s` KO 慢动作完整倒地 + 2.35:1 电影黑边 + 物理级 VFX 联动
 * 4. 极端边缘压测（超大 dt + NaN/±Inf 防御 + Headless dispose + 战中 5 次 restart + 倍速/暂停/4 镜头 + AudioEngine.isRunning()）
 * 5. 新版 `dist/` 生产构建产物一致性与零外部 CDN 校验
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';
import { createServer } from 'vite';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_ROOT = path.resolve(__dirname, '..');

/** v4.0 开放赛博楼顶圆形停机坪战斗有效半径 (m) */
const HELIPAD_RADIUS = 15.5;

// ============================================================================
// Mock IArtContext（高保真埋点与生命周期核验）
// ============================================================================

function createInstrumentedMockArt() {
  const stats = {
    rigUpdatePoseCalls: { valkyrie: 0, ronin: 0 },
    slashActiveFrames: { valkyrie: 0, ronin: 0 },
    slashActivations: { valkyrie: 0, ronin: 0 },
    hitFlashCalls: { valkyrie: 0, ronin: 0 },
    shieldHitCalls: { valkyrie: 0, ronin: 0 },
    parryShieldHitCalls: { valkyrie: 0, ronin: 0 },
    rigOverdriveCalls: { valkyrie: 0, ronin: 0 },
    rigResetCalls: { valkyrie: 0, ronin: 0 },

    vfxSlashTrailActiveFrames: { valkyrie: 0, ronin: 0 },
    vfxSlashTrailActivations: { valkyrie: 0, ronin: 0 },
    vfxClearSlashCalls: 0,
    vfxProjSpawned: 0,
    vfxProjUpdated: 0,
    vfxProjRemoved: 0,
    vfxProjRemovedUnknownId: 0,
    vfxProjClearedByReset: 0,
    vfxBeamCalls: 0,
    vfxChargeActiveFrames: 0,
    vfxClearChargeCalls: 0,
    vfxEnergyWaveCalls: 0,
    vfxHitSparksCalls: 0,
    vfxShieldBreakCalls: 0,
    vfxExplosionCalls: 0,
    vfxShockwaveCalls: 0,
    vfxSmokeBurstCalls: 0,
    vfxMetalDebrisCalls: 0,
    vfxMuzzleShockRingCalls: 0,
    vfxSteamVentCalls: 0,
    vfxAfterimageCalls: 0,
    vfxParryBurstCalls: 0,
    vfxCoreShatterCalls: 0,
    vfxUltBurstCalls: 0,
    vfxUpdateCalls: 0,
    vfxResetCalls: 0,

    arenaUpdateCalls: 0,
    arenaFloorImpactCalls: 0,
    arenaPillarHitCalls: 0,
    arenaResetCalls: 0,

    envUpdateCalls: 0,
    pipelineRenderCalls: 0,
    pipelineChromaticCalls: 0,
    pipelineImpactFrameCalls: 0,
    pipelineImpactFrameByStyle: /** @type {Record<string, number>} */ ({}),
    pipelineOverdriveTrueCalls: 0,
    pipelineOverdriveFalseCalls: 0,

    audioUnlockCalls: 0,
    audioStartBgmCalls: 0,
    audioStopBgmCalls: 0,
    audioSetOverdriveCalls: { true: 0, false: 0 },
    audioBgmStages: /** @type {Record<string, number>} */ ({}),
    audioSfxCounts: /** @type {Record<string, number>} */ ({}),

    artResetCalls: 0,
  };

  const activeVfxProjIds = new Set();
  const lastMechaState = { valkyrie: null, ronin: null };
  const prevSlashActive = { valkyrie: false, ronin: false };
  const prevVfxSlashActive = { valkyrie: false, ronin: false };
  let lastArenaState = null;

  let quality = 'high';
  let muted = false;

  const makeRig = (id) => ({
    id,
    root: new THREE.Group(),
    updatePose(state, _scaledDt, _unscaledDt) {
      stats.rigUpdatePoseCalls[id] += 1;
      lastMechaState[id] = state;
      if (state.isSlashActive) {
        stats.slashActiveFrames[id] += 1;
        if (!prevSlashActive[id]) {
          stats.slashActivations[id] += 1;
        }
      }
      prevSlashActive[id] = state.isSlashActive;
    },
    getSocketWorldPos(socket, out) {
      const st = lastMechaState[id];
      const px = st ? st.position.x : id === 'valkyrie' ? -5.2 : 5.2;
      const py = st ? st.position.y + (st.airHeight ?? 0) : 0;
      const pz = st ? st.position.z : 0;
      const yaw = st ? st.yaw : id === 'valkyrie' ? Math.PI * 0.5 : -Math.PI * 0.5;
      const fx = Math.sin(yaw);
      const fz = Math.cos(yaw);
      const rx = Math.cos(yaw);
      const rz = -Math.sin(yaw);
      switch (socket) {
        case 'bladeBase':
          return out.set(px + fx * 0.8, py + 2.0, pz + fz * 0.8);
        case 'bladeTip':
          return out.set(px + fx * 2.2, py + 2.15, pz + fz * 2.2);
        case 'rightHand':
          return out.set(px + fx * 1.15 + rx * 0.45, py + 2.1, pz + fz * 1.15 + rz * 0.45);
        case 'leftHand':
          return out.set(px + fx * 1.05 - rx * 0.45, py + 2.1, pz + fz * 1.05 - rz * 0.45);
        case 'muzzle':
          return out.set(px + fx * 1.3, py + 2.15, pz + fz * 1.3);
        case 'chest':
          return out.set(px, py + 2.35, pz);
        default:
          return out.set(px + fx * 0.6, py + 2.0, pz + fz * 0.6);
      }
    },
    triggerHitFlash(_intensity) {
      stats.hitFlashCalls[id] += 1;
    },
    triggerShieldHit(_worldDir, isParry = false) {
      stats.shieldHitCalls[id] += 1;
      if (isParry) stats.parryShieldHitCalls[id] += 1;
    },
    setOverdrive(_active) {
      stats.rigOverdriveCalls[id] += 1;
    },
    reset() {
      stats.rigResetCalls[id] += 1;
      prevSlashActive[id] = false;
    },
    dispose() {},
  });

  const art = {
    scene: new THREE.Scene(),
    pipeline: {
      renderer: /** @type {any} */ ({}),
      domElement: /** @type {any} */ ({}),
      setQuality(q) {
        quality = q;
      },
      getQuality() {
        return quality;
      },
      setOverdrive(active) {
        if (active) stats.pipelineOverdriveTrueCalls += 1;
        else stats.pipelineOverdriveFalseCalls += 1;
      },
      triggerChromaticPulse(_intensity) {
        stats.pipelineChromaticCalls += 1;
      },
      triggerImpactFrame(style, _durationSec) {
        stats.pipelineImpactFrameCalls += 1;
        stats.pipelineImpactFrameByStyle[style] =
          (stats.pipelineImpactFrameByStyle[style] ?? 0) + 1;
      },
      resize() {},
      render(_dt) {
        stats.pipelineRenderCalls += 1;
      },
      dispose() {},
    },
    arena: {
      group: new THREE.Group(),
      update(state, _dt, _camera) {
        stats.arenaUpdateCalls += 1;
        lastArenaState = state;
      },
      triggerFloorImpact(_x, _z, _colorHex, _strength) {
        stats.arenaFloorImpactCalls += 1;
      },
      triggerPillarHit(_pillarId, _worldPos, _colorHex) {
        stats.arenaPillarHitCalls += 1;
      },
      reset() {
        stats.arenaResetCalls += 1;
      },
      dispose() {},
    },
    rigs: {
      valkyrie: makeRig('valkyrie'),
      ronin: makeRig('ronin'),
    },
    vfx: {
      updateSlashTrail(unitId, _base, _tip, active, _colorHex) {
        if (active) {
          stats.vfxSlashTrailActiveFrames[unitId] += 1;
          if (!prevVfxSlashActive[unitId]) {
            stats.vfxSlashTrailActivations[unitId] += 1;
          }
        }
        prevVfxSlashActive[unitId] = active;
      },
      clearSlashTrail(unitId) {
        stats.vfxClearSlashCalls += 1;
        prevVfxSlashActive[unitId] = false;
      },
      spawnProjectile(id, _pos, _vel, _colorHex, _radius, _length) {
        stats.vfxProjSpawned += 1;
        activeVfxProjIds.add(id);
      },
      updateProjectile(_id, _pos, _vel) {
        stats.vfxProjUpdated += 1;
      },
      removeProjectile(id, _explode, _impactNormal) {
        stats.vfxProjRemoved += 1;
        if (activeVfxProjIds.has(id)) {
          activeVfxProjIds.delete(id);
        } else {
          stats.vfxProjRemovedUnknownId += 1;
        }
      },
      spawnBeam(_origin, _end, _colorHex, _radius, _duration) {
        stats.vfxBeamCalls += 1;
      },
      updateChargeEffect(_unitId, _muzzlePos, _targetPos, chargeRatio, _colorHex, _showLine) {
        if (chargeRatio > 0) stats.vfxChargeActiveFrames += 1;
      },
      clearChargeEffect(_unitId) {
        stats.vfxClearChargeCalls += 1;
      },
      spawnEnergyWave(_origin, _dir, _colorHex, _w, _l, _spd, _dur) {
        stats.vfxEnergyWaveCalls += 1;
      },
      spawnHitSparks(_pos, _normal, _colorHex, _count, _intensity) {
        stats.vfxHitSparksCalls += 1;
      },
      spawnShieldBreak(_pos, _colorHex, _count) {
        stats.vfxShieldBreakCalls += 1;
      },
      spawnExplosion(_pos, _colorHex, _scale, _lightIntensity) {
        stats.vfxExplosionCalls += 1;
      },
      spawnShockwave(_pos, _colorHex, _maxR, _dur, _tilt) {
        stats.vfxShockwaveCalls += 1;
      },
      spawnSmokeBurst(_pos, _count, _scale) {
        stats.vfxSmokeBurstCalls += 1;
      },
      spawnMetalDebris(_pos, _normal, _count, _colorHex) {
        stats.vfxMetalDebrisCalls += 1;
      },
      spawnMuzzleShockRing(_pos, _direction, _colorHex, _scale) {
        stats.vfxMuzzleShockRingCalls += 1;
      },
      spawnSteamVent(_pos, _direction) {
        stats.vfxSteamVentCalls += 1;
      },
      spawnAfterimage(_unitId, _pos, _yaw, _colorHex, _isDashing) {
        stats.vfxAfterimageCalls += 1;
      },
      spawnParryBurst(_pos, _colorHex) {
        stats.vfxParryBurstCalls += 1;
      },
      spawnCoreShatter(_pos, _colorHex) {
        stats.vfxCoreShatterCalls += 1;
      },
      spawnUltBurst(_unitId, _pos, _colorHex) {
        stats.vfxUltBurstCalls += 1;
      },
      update(_scaledDt) {
        stats.vfxUpdateCalls += 1;
      },
      reset() {
        stats.vfxResetCalls += 1;
        if (activeVfxProjIds.size > 0) {
          stats.vfxProjClearedByReset += activeVfxProjIds.size;
          activeVfxProjIds.clear();
        }
        prevVfxSlashActive.valkyrie = false;
        prevVfxSlashActive.ronin = false;
      },
      dispose() {},
    },
    audio: {
      unlock() {
        stats.audioUnlockCalls += 1;
      },
      isRunning() {
        return true;
      },
      setMuted(m) {
        muted = m;
      },
      isMuted() {
        return muted;
      },
      startBgm() {
        stats.audioStartBgmCalls += 1;
      },
      stopBgm() {
        stats.audioStopBgmCalls += 1;
      },
      setOverdrive(active) {
        stats.audioSetOverdriveCalls[String(active)] += 1;
      },
      setBgmStage(stage) {
        stats.audioBgmStages[stage] = (stats.audioBgmStages[stage] ?? 0) + 1;
      },
      playSfx(name, _intensity) {
        stats.audioSfxCounts[name] = (stats.audioSfxCounts[name] ?? 0) + 1;
      },
      dispose() {},
    },
    updateEnvironment(_cam, arenaState, _dt) {
      stats.envUpdateCalls += 1;
      this.pipeline.setOverdrive(arenaState.isOverdrive);
    },
    reset() {
      stats.artResetCalls += 1;
      this.arena.reset();
      this.rigs.valkyrie.reset();
      this.rigs.ronin.reset();
      this.vfx.reset();
      this.pipeline.setOverdrive(false);
    },
    dispose() {},
  };

  return {
    art,
    stats,
    activeVfxProjIds,
    getLastMechaState: (id) => lastMechaState[id],
    getLastArenaState: () => lastArenaState,
  };
}

// ============================================================================
// 数值与有限性校验辅助
// ============================================================================

function isFiniteNum(v) {
  return typeof v === 'number' && Number.isFinite(v);
}

function checkMechaStateFiniteAndBounds(st, hud, cfg, label, errors, kungFuBounds) {
  if (!st) return;
  const airHeight = st.airHeight ?? 0;
  const fistChargeGlow = st.fistChargeGlow ?? 0;
  const fields = [
    ['pos.x', st.position.x],
    ['pos.y', st.position.y],
    ['pos.z', st.position.z],
    ['vel.x', st.velocity.x],
    ['vel.y', st.velocity.y],
    ['vel.z', st.velocity.z],
    ['yaw', st.yaw],
    ['shieldRatio', st.shieldRatio],
    ['boostIntensity', st.boostIntensity],
    ['actionProgress', st.actionProgress],
    ['airHeight', airHeight],
    ['fistChargeGlow', fistChargeGlow],
    ['hp', hud.hp],
    ['hpDelayedRatio', hud.hpDelayedRatio],
    ['shield', hud.shield],
    ['boost', hud.boost],
    ['ultGauge', hud.ultGauge],
  ];
  for (const [name, val] of fields) {
    if (!isFiniteNum(val)) {
      errors.push(`[NaN/Inf] ${label}.${name} = ${val}`);
    }
  }
  if (hud.hp < -1e-4 || hud.hp > cfg.maxHp + 1e-4) {
    errors.push(`[Range] ${label}.hp = ${hud.hp}`);
  }
  if (hud.shield < -1e-4 || hud.shield > cfg.maxShield + 1e-4) {
    errors.push(`[Range] ${label}.shield = ${hud.shield}`);
  }
  if (hud.boost < -1e-4 || hud.boost > 100.001) {
    errors.push(`[Range] ${label}.boost = ${hud.boost}`);
  }
  if (hud.ultGauge < -1e-4 || hud.ultGauge > 100.001) {
    errors.push(`[Range] ${label}.ultGauge = ${hud.ultGauge}`);
  }
  if (!isFiniteNum(airHeight) || airHeight < -1e-6) {
    const msg = `[v4.0 Range] ${label}.airHeight = ${airHeight} (must be finite >= 0)`;
    errors.push(msg);
    if (kungFuBounds) kungFuBounds.airHeightViolations.push(msg);
  } else if (kungFuBounds && airHeight > kungFuBounds.maxAirHeight) {
    kungFuBounds.maxAirHeight = airHeight;
  }
  if (!isFiniteNum(fistChargeGlow) || fistChargeGlow < -1e-6 || fistChargeGlow > 1.000001) {
    const msg = `[v4.0 Range] ${label}.fistChargeGlow = ${fistChargeGlow} (must be in [0, 1])`;
    errors.push(msg);
    if (kungFuBounds) kungFuBounds.fistChargeViolations.push(msg);
  } else if (kungFuBounds) {
    if (fistChargeGlow > kungFuBounds.maxFistChargeGlow) {
      kungFuBounds.maxFistChargeGlow = fistChargeGlow;
    }
    if (fistChargeGlow > 0.08) {
      kungFuBounds.fistChargeActiveFrames += 1;
    }
  }
}

function checkCameraFinite(cam, errors, context) {
  const vals = [
    ['cam.pos.x', cam.position.x],
    ['cam.pos.y', cam.position.y],
    ['cam.pos.z', cam.position.z],
    ['cam.rot.x', cam.rotation.x],
    ['cam.rot.y', cam.rotation.y],
    ['cam.rot.z', cam.rotation.z],
    ['cam.fov', cam.fov],
  ];
  for (const [name, val] of vals) {
    if (!isFiniteNum(val)) {
      errors.push(`[NaN/Inf] ${context} ${name} = ${val}`);
    }
  }
  const dir = new THREE.Vector3();
  cam.getWorldDirection(dir);
  if (!isFiniteNum(dir.x) || !isFiniteNum(dir.y) || !isFiniteNum(dir.z)) {
    errors.push(`[NaN/Inf] ${context} cam.lookAt dir=(${dir.x},${dir.y},${dir.z})`);
  }
}

/** 校验 dist/ 构建产物完整性、HTML 资源引用一致性与离线纯洁性 */
function verifyDistArtifacts() {
  const errors = [];
  const distDir = path.join(PROJECT_ROOT, 'dist');
  const htmlPath = path.join(distDir, 'index.html');
  const assetsDir = path.join(distDir, 'assets');

  if (!fs.existsSync(htmlPath)) {
    return { passed: false, errors: ['dist/index.html does not exist'], summary: null };
  }
  const html = fs.readFileSync(htmlPath, 'utf8');
  const hasViewportCover = html.includes('viewport-fit=cover');
  const hasInlineFavicon = html.includes('data:image/svg+xml');
  if (!hasViewportCover) errors.push('dist/index.html missing viewport-fit=cover');
  if (!hasInlineFavicon) errors.push('dist/index.html missing inline SVG favicon');

  // 提取 HTML 引用的 ./assets/xxx 资源
  const assetRefs = [...html.matchAll(/(?:src|href)=["']\.\/assets\/([^"']+)["']/g)].map((m) => m[1]);
  if (assetRefs.length < 2) {
    errors.push(`dist/index.html expected >=2 asset refs (js+css), found ${assetRefs.length}`);
  }
  const actualAssets = fs.existsSync(assetsDir) ? fs.readdirSync(assetsDir).sort() : [];
  const refSet = new Set(assetRefs);
  for (const ref of assetRefs) {
    if (!actualAssets.includes(ref)) {
      errors.push(`dist/index.html references missing asset: assets/${ref}`);
    }
  }
  // Vite emits imported audio and other dependencies next to the entry module.
  for (const ref of refSet) {
    if (!actualAssets.includes(ref) || !/\.(js|css)$/.test(ref)) continue;
    const source = fs.readFileSync(path.join(assetsDir, ref), 'utf8');
    for (const asset of actualAssets) {
      if (source.includes(asset)) refSet.add(asset);
    }
  }
  for (const file of actualAssets) {
    if (!refSet.has(file)) {
      errors.push(`Stale unreferenced asset in dist/assets/: ${file}`);
    }
  }

  // 扫描外部 CDN 依赖（排除标准 W3C XML 命名空间）
  const allowedUrls = new Set(['http://www.w3.org/2000/svg', 'http://www.w3.org/1999/xhtml']);
  const externalUrls = new Set();
  const scanFiles = [htmlPath, ...actualAssets.map((f) => path.join(assetsDir, f))];
  const assetSizes = {};
  for (const filePath of scanFiles) {
    const stat = fs.statSync(filePath);
    assetSizes[path.relative(distDir, filePath).replace(/\\/g, '/')] = stat.size;
    const content = fs.readFileSync(filePath, 'utf8');
    const urls = content.match(/https?:\/\/[^\s"'`)\\<>]+/g) ?? [];
    for (const u of urls) {
      if (!allowedUrls.has(u) && !u.startsWith('http://www.w3.org/')) {
        externalUrls.add(u);
      }
    }
  }
  if (externalUrls.size > 0) {
    errors.push(`External URLs found in dist/: ${Array.from(externalUrls).join(', ')}`);
  }

  return {
    passed: errors.length === 0,
    errors,
    summary: {
      hasViewportCover,
      hasInlineFavicon,
      assetRefs,
      actualAssets,
      assetSizes,
      externalUrlCount: externalUrls.size,
    },
  };
}

// ============================================================================
// 主回归验证流程
// ============================================================================

async function main() {
  const server = await createServer({
    server: { middlewareMode: true },
    appType: 'custom',
    logLevel: 'error',
  });

  try {
    const { BattleEngine } = await server.ssrLoadModule('/src/core/BattleEngine.ts');
    const { DirectorCamera } = await server.ssrLoadModule('/src/core/DirectorCamera.ts');
    const { createAudioEngine } = await server.ssrLoadModule('/src/art/audioEngine.ts');
    const { BALANCE_META, COMBAT_RULES_CONFIG, MATCH_CONFIG, MECHA_CONFIGS, CAMERA_CONFIG } =
      await server.ssrLoadModule('/src/config/balance.ts');

    const DT = 1 / 60;
    const BODY_R = COMBAT_RULES_CONFIG.mechaBodyCollisionRadius;
    const NUM_MATCHES = Number(process.env.QA_MATCHES ?? 100);
    if (!Number.isSafeInteger(NUM_MATCHES) || NUM_MATCHES < 1) throw new Error('Invalid QA_MATCHES');

    console.log('========================================================================');
    console.log('IRON CLASH // v4.0 赛博楼顶机甲对拳 全量 QA 回归自动化验收');
    console.log('========================================================================\n');

    // ------------------------------------------------------------------------
    // PART A: 固定种子真实引擎完整连跑 + v4.0 功夫动作 / 停机坪 / 演出专项监控
    // ------------------------------------------------------------------------
    const mock = createInstrumentedMockArt();
    const directorCam = new DirectorCamera(16 / 9);
    const engine = new BattleEngine(mock.art, directorCam);

    const matchRecords = [];
    const runtimeErrors = [];
    const nanErrors = [];
    const boundaryViolations = [];
    const helipadRuleViolations = [];
    const restartLeakErrors = [];
    const camSafetyViolations = [];

    // v4.0 功夫格斗专项追踪器
    const kungFuStats = {
      actions: {
        fist_clash: { entries: 0, frames: 0 },
        aerial_slam: { entries: 0, frames: 0 },
        spin_kick: { entries: 0, frames: 0 },
        skid_knockback: { entries: 0, frames: 0 },
      },
      maxAirHeight: 0,
      maxFistChargeGlow: 0,
      fistChargeActiveFrames: 0,
      airHeightViolations: [],
      airHeightResultViolations: [],
      fistChargeViolations: [],
    };

    // 大招 0.72s 真冻结 & 2.40s KO 倒地 & 2.35:1 黑边
    const ultFreezeStats = {
      freezeEventsDetected: 0,
      frozenFramesVerified: 0,
      clockDriftViolations: [],
      physicsMoveViolations: [],
    };
    const koFallStats = {
      koMatchesChecked: 0,
      koFallCompletedCount: 0,
      koImmediateProjClearCount: 0,
      koSlowMoTotalFrames: 0,
      koFallViolations: [],
    };
    const letterboxStats = {
      maxRatio: 0,
      activeFramesOver05: 0,
      rangeViolations: [],
    };

    const overdriveChecks = {
      matchesReaching60s: 0,
      overdriveActivatedCount: 0,
    };
    const collapseChecks = {
      matchesReaching68s: 0,
      collapseActivatedCount: 0,
      radiusShrunkCount: 0,
      minObservedRadius: HELIPAD_RADIUS,
    };
    let totalFramesSimulated = 0;
    let recoveredUlts = 0;
    let groundedFrames = 0;

    const viewport = { samples: 0, outsideSafeY: 0, clipped: 0, tooSmall: 0 };
    const projected = new THREE.Vector3();
    engine.beginNewMatch(1);

    for (let matchIdx = 1; matchIdx <= NUM_MATCHES; matchIdx++) {
      const phasesVisited = new Set();
      let reached60 = false;
      let odActivated = false;
      let reached68 = false;
      let collapseActivated = false;
      let radiusShrunk = false;

      // 每局新动作追踪（检测动作切换进入次数）
      const prevAction = { valkyrie: null, ronin: null };
      const matchKungFu = {
        fist_clash: 0,
        aerial_slam: 0,
        spin_kick: 0,
        skid_knockback: 0,
      };

      // KO 倒地监控
      let inKoSlowMo = false;
      let koLoserId = null;
      let finishingUlt = false;
      let sawRecovery = false;
      let koMinProgress = 1;
      let koMaxProgress = 0;
      let koPrevProgress = -1;
      let koProjClearedOnEntry = false;

      // 大招 0.72s 真冻结监控
      let prevInUltFreeze = false;
      let prevFreezeClock = 0;
      let prevFreezeP1 = null;
      let prevFreezeP2 = null;

      const maxFramesPerMatch = 60 * 160;
      let framesThisMatch = 0;
      let matchResult = null;

      while (framesThisMatch < maxFramesPerMatch) {
        try {
          engine.update(DT);
        } catch (err) {
          runtimeErrors.push(`Match #${matchIdx} frame ${framesThisMatch}: ${err?.stack || err}`);
          break;
        }
        framesThisMatch += 1;
        totalFramesSimulated += 1;

        const snap = engine.getHudSnapshot();
        const p1St = mock.getLastMechaState('valkyrie');
        const p2St = mock.getLastMechaState('ronin');
        // 仅检查常态双人镜头。独立特写和结算构图由 qa-camera 覆盖。
        if (['fighting', 'overdrive', 'ko_slowmo'].includes(snap.phase) && !directorCam.portraitSlot) {
          const cam = directorCam.camera;
          cam.updateMatrixWorld();
          for (const st of [p1St, p2St]) {
            const { x, y, z } = st.position;
            const foot = y + st.airHeight;
            const low = projected.set(x, foot, z).project(cam).y;
            const high = projected.set(x, foot + MECHA_CONFIGS[st.id].height, z).project(cam).y;
            viewport.samples++;
            if (high > 0.64 || low < -0.72) viewport.outsideSafeY++;
            if (!Number.isFinite(high + low) || high > 1 || low < -1 || Math.abs(projected.x) > 1) viewport.clipped++;
            if (high - low < 0.3) viewport.tooSmall++;
          }
        }
        const arenaSt = mock.getLastArenaState();
        phasesVisited.add(snap.phase);

        // 0. v4.0 开放停机坪规则确认（R=15.5m 初始、无屏障柱、无中央节点）
        if (arenaSt) {
          if (Math.abs(arenaSt.initialRadius - HELIPAD_RADIUS) > 1e-4 && helipadRuleViolations.length < 10) {
            helipadRuleViolations.push(`M${matchIdx}: arena.initialRadius=${arenaSt.initialRadius} !== ${HELIPAD_RADIUS}`);
          }
          if (arenaSt.pillarDissolve < 0.999 && helipadRuleViolations.length < 10) {
            helipadRuleViolations.push(`M${matchIdx}: expected no pillars (dissolve=1), got ${arenaSt.pillarDissolve}`);
          }
        }
        if (snap.centralNode.active && helipadRuleViolations.length < 10) {
          helipadRuleViolations.push(`M${matchIdx} F${framesThisMatch}: centralNode unexpectedly active in v4.0`);
        }

        // 1. 全量 NaN / 四维资源 / airHeight>=0 / fistChargeGlow∈[0,1] 校验
        if (nanErrors.length < 30) {
          checkMechaStateFiniteAndBounds(
            p1St,
            snap.p1,
            MECHA_CONFIGS.valkyrie,
            `M${matchIdx}:F${framesThisMatch}:p1`,
            nanErrors,
            kungFuStats,
          );
          checkMechaStateFiniteAndBounds(
            p2St,
            snap.p2,
            MECHA_CONFIGS.ronin,
            `M${matchIdx}:F${framesThisMatch}:p2`,
            nanErrors,
            kungFuStats,
          );
          checkCameraFinite(directorCam.camera, nanErrors, `M${matchIdx}:F${framesThisMatch}`);
        } else {
          // 即使 nanErrors 满 30 条，仍持续记录 v4.0 airHeight / fistChargeGlow 峰值与违规
          for (const [id, st] of [['valkyrie', p1St], ['ronin', p2St]]) {
            if (!st) continue;
            const ah = st.airHeight ?? 0;
            const fg = st.fistChargeGlow ?? 0;
            if (isFiniteNum(ah) && ah > kungFuStats.maxAirHeight) kungFuStats.maxAirHeight = ah;
            if (isFiniteNum(fg) && fg > kungFuStats.maxFistChargeGlow) kungFuStats.maxFistChargeGlow = fg;
          }
        }

        // 1a. v4.0 四大功夫招式统计
        for (const [id, st] of [['valkyrie', p1St], ['ronin', p2St]]) {
          if (!st) continue;
          const act = st.action;
          if (act === 'ult_recovery' && prevAction[id] === 'ult_active') recoveredUlts++;
          if (st.isKnockdown && st.actionProgress >= 0.4 && st.actionProgress < 0.5) groundedFrames++;
          if (act in kungFuStats.actions) {
            kungFuStats.actions[act].frames += 1;
            if (prevAction[id] !== act) {
              // fist_clash 双机同时进入，按“次”统计时用 valkyrie 计数避免双倍记账
              if (act !== 'fist_clash' || id === 'valkyrie') {
                kungFuStats.actions[act].entries += 1;
                matchKungFu[act] += 1;
              }
            }
          }
          prevAction[id] = act;
        }

        if (directorCam.camera.position.y < CAMERA_CONFIG.minHeightY - 1e-4) {
          camSafetyViolations.push(
            `M${matchIdx} F${framesThisMatch}: cam.y=${directorCam.camera.position.y.toFixed(4)}`,
          );
        }

        // 1b. 2.35:1 电影黑边比例校验 [0, 1]
        const lb = snap.letterboxRatio;
        if (!isFiniteNum(lb) || lb < -1e-4 || lb > 1.0001) {
          letterboxStats.rangeViolations.push(
            `M${matchIdx} F${framesThisMatch}: invalid letterboxRatio=${lb}`,
          );
        } else {
          if (lb > letterboxStats.maxRatio) letterboxStats.maxRatio = lb;
          if (lb > 0.5) letterboxStats.activeFramesOver05 += 1;
        }

        // 2. 专项回归：大招 0.72s 真冻结（matchClock 停表 + 双机位置严格冻结）
        const isUltFreezeNow =
          (snap.phase === 'fighting' || snap.phase === 'overdrive') &&
          !snap.isPaused &&
          snap.clockPaused &&
          (p1St?.action === 'ult_startup' || p2St?.action === 'ult_startup');

        if (isUltFreezeNow) {
          if (!prevInUltFreeze) {
            ultFreezeStats.freezeEventsDetected += 1;
          } else {
            ultFreezeStats.frozenFramesVerified += 1;
            const clockDelta = Math.abs(snap.elapsedTime - prevFreezeClock);
            if (clockDelta > 1e-9) {
              ultFreezeStats.clockDriftViolations.push(
                `M${matchIdx} F${framesThisMatch}: matchClock drifted by ${clockDelta} during ultFreeze`,
              );
            }
            if (prevFreezeP1 && p1St) {
              const d1 = Math.hypot(
                p1St.position.x - prevFreezeP1.x,
                p1St.position.z - prevFreezeP1.z,
              );
              if (d1 > 1e-6) {
                ultFreezeStats.physicsMoveViolations.push(
                  `M${matchIdx} F${framesThisMatch}: p1 moved ${d1.toFixed(5)}m during ultFreeze`,
                );
              }
            }
            if (prevFreezeP2 && p2St) {
              const d2 = Math.hypot(
                p2St.position.x - prevFreezeP2.x,
                p2St.position.z - prevFreezeP2.z,
              );
              if (d2 > 1e-6) {
                ultFreezeStats.physicsMoveViolations.push(
                  `M${matchIdx} F${framesThisMatch}: p2 moved ${d2.toFixed(5)}m during ultFreeze`,
                );
              }
            }
          }
          prevFreezeClock = snap.elapsedTime;
          prevFreezeP1 = p1St ? { x: p1St.position.x, z: p1St.position.z } : null;
          prevFreezeP2 = p2St ? { x: p2St.position.x, z: p2St.position.z } : null;
        }
        prevInUltFreeze = isUltFreezeNow;

        // 3. 专项回归：2.40s KO 败者 actionProgress 0 -> 1 真正倒地
        if (snap.phase === 'ko_slowmo') {
          koFallStats.koSlowMoTotalFrames += 1;
          if (!inKoSlowMo) {
            inKoSlowMo = true;
            koLoserId = p1St?.action === 'ko' ? 'valkyrie' : p2St?.action === 'ko' ? 'ronin' : null;
            finishingUlt = (koLoserId === 'valkyrie' ? p2St : p1St)?.action === 'ult_active';
            koProjClearedOnEntry = mock.activeVfxProjIds.size === 0;
            if (!koLoserId) {
              koFallStats.koFallViolations.push(`M${matchIdx}: entered ko_slowmo without loser in 'ko' action`);
            }
            if (!koProjClearedOnEntry) {
              koFallStats.koFallViolations.push(
                `M${matchIdx}: ${mock.activeVfxProjIds.size} projectiles lingered on ko_slowmo entry`,
              );
            }
          }
          if (koLoserId) {
            const loserSt = koLoserId === 'valkyrie' ? p1St : p2St;
            if ((koLoserId === 'valkyrie' ? p2St : p1St)?.action === 'ult_recovery') sawRecovery = true;
            if (loserSt) {
              const prog = loserSt.actionProgress;
              koMinProgress = Math.min(koMinProgress, prog);
              koMaxProgress = Math.max(koMaxProgress, prog);
              if (koPrevProgress >= 0 && prog + 1e-6 < koPrevProgress) {
                koFallStats.koFallViolations.push(
                  `M${matchIdx}: loser actionProgress went backwards (${koPrevProgress} -> ${prog})`,
                );
              }
              koPrevProgress = prog;
            }
          }
        }

        // 4. 战斗期开放停机坪边界 (15.5m -> 9.5m)、T=60s Overdrive、T=68s 缩圈校验
        if (snap.phase === 'fighting' || snap.phase === 'overdrive') {
          const maxAllowedR = snap.arenaRadius - BODY_R;
          for (const [id, st] of [
            ['valkyrie', p1St],
            ['ronin', p2St],
          ]) {
            if (!st) continue;
            const r = Math.hypot(st.position.x, st.position.z);
            if (r > maxAllowedR + 0.02) {
              boundaryViolations.push(
                `M${matchIdx} T=${snap.elapsedTime.toFixed(2)}s ${id} r=${r.toFixed(3)} > maxAllowed=${maxAllowedR.toFixed(3)}`,
              );
            }
          }

          if (snap.elapsedTime >= MATCH_CONFIG.overdrive.startTime + 0.02) {
            reached60 = true;
            if (snap.isOverdrive && snap.phase === 'overdrive') odActivated = true;
          }

          if (snap.elapsedTime >= MATCH_CONFIG.arenaCollapse.startTime + 0.2) {
            reached68 = true;
            if (snap.isArenaCollapsing) collapseActivated = true;
            if (snap.arenaRadius < HELIPAD_RADIUS - 0.1) radiusShrunk = true;
            collapseChecks.minObservedRadius = Math.min(
              collapseChecks.minObservedRadius,
              snap.arenaRadius,
            );
          }
        }

        if (snap.phase === 'result' && snap.result) {
          matchResult = snap.result;
          // 结算帧严格断言双方 airHeight === 0（归零）
          const p1Air = p1St?.airHeight ?? 0;
          const p2Air = p2St?.airHeight ?? 0;
          if (Math.abs(p1Air) > 1e-6 || Math.abs(p2Air) > 1e-6) {
            kungFuStats.airHeightResultViolations.push(
              `M${matchIdx} result: airHeight not reset to 0 (p1=${p1Air}, p2=${p2Air})`,
            );
          }
          // 结算时复核 KO 败者最终倒地进度
          if (matchResult.reason === 'ko') {
            koFallStats.koMatchesChecked += 1;
            const loserSt = matchResult.loser === 'valkyrie' ? p1St : p2St;
            const finalProg = loserSt ? loserSt.actionProgress : 0;
            koMaxProgress = Math.max(koMaxProgress, finalProg);
            if (koMinProgress <= 0.1 && koMaxProgress >= 0.99) {
              koFallStats.koFallCompletedCount += 1;
            } else {
              koFallStats.koFallViolations.push(
                `M${matchIdx}: KO loser progress range [${koMinProgress.toFixed(3)}, ${koMaxProgress.toFixed(3)}] did not reach full knockdown (0 -> 1)`,
              );
            }
            if (koProjClearedOnEntry) koFallStats.koImmediateProjClearCount += 1;
          }
          break;
        }
      }

      if (!matchResult) {
        runtimeErrors.push(`Match #${matchIdx} failed to reach 'result'`);
      } else {
        matchRecords.push({
          matchIdx,
          winner: matchResult.winner,
          reason: matchResult.reason,
          duration: matchResult.duration,
          seed: matchResult.seed,
          phases: Array.from(phasesVisited),
          p1: matchResult.stats.valkyrie,
          p2: matchResult.stats.ronin,
          kungFu: matchKungFu,
        });
      }

      if (finishingUlt && !sawRecovery) koFallStats.koFallViolations.push('Missing KO recovery in match ' + matchIdx);
      if (reached60) {
        overdriveChecks.matchesReaching60s += 1;
        if (odActivated) overdriveChecks.overdriveActivatedCount += 1;
      }
      if (reached68) {
        collapseChecks.matchesReaching68s += 1;
        if (collapseActivated) collapseChecks.collapseActivatedCount += 1;
        if (radiusShrunk) collapseChecks.radiusShrunkCount += 1;
      }

      if (mock.activeVfxProjIds.size > 0) {
        restartLeakErrors.push(
          `Match #${matchIdx} at result: ${mock.activeVfxProjIds.size} unremoved projectiles`,
        );
      }

      engine.beginNewMatch(matchIdx + 1);
      const postRestart = engine.getHudSnapshot();
      if (
        mock.activeVfxProjIds.size !== 0 ||
        postRestart.phase !== 'intro' ||
        postRestart.elapsedTime !== 0 ||
        postRestart.isOverdrive !== false ||
        Math.abs(postRestart.arenaRadius - HELIPAD_RADIUS) > 1e-4 ||
        postRestart.p1.hp !== MECHA_CONFIGS.valkyrie.maxHp ||
        postRestart.p2.hp !== MECHA_CONFIGS.ronin.maxHp ||
        postRestart.p1.shield !== MECHA_CONFIGS.valkyrie.maxShield ||
        postRestart.p2.shield !== MECHA_CONFIGS.ronin.maxShield ||
        postRestart.p1.ultGauge !== COMBAT_RULES_CONFIG.ultimate.startingEnergy ||
        postRestart.p2.ultGauge !== COMBAT_RULES_CONFIG.ultimate.startingEnergy ||
        postRestart.activeBanner !== null ||
        postRestart.result !== null
      ) {
        restartLeakErrors.push(`Match #${matchIdx} post-restart state not cleanly reset`);
      }
    }

    // 主引擎直接调用 dispose()，验证 Node Headless 零报错
    engine.dispose();
    directorCam.dispose();

    // 汇总对战统计
    const durations = matchRecords.map((r) => r.duration);
    const sortedDur = [...durations].sort((a, b) => a - b);
    const meanDur = durations.reduce((a, b) => a + b, 0) / durations.length;
    const minDur = sortedDur[0];
    const maxDur = sortedDur[sortedDur.length - 1];
    const middle = Math.floor(sortedDur.length / 2);
    const medianDur = sortedDur.length % 2 ? sortedDur[middle] : (sortedDur[middle - 1] + sortedDur[middle]) / 2;
    const [minSec, maxSec] = BALANCE_META.targetWindowSec;
    const inWindow = matchRecords.filter((r) => r.duration >= minSec && r.duration <= maxSec).length;
    const inWindowRate = inWindow / matchRecords.length;
    const p1Wins = matchRecords.filter((r) => r.winner === 'valkyrie').length;
    const p2Wins = matchRecords.filter((r) => r.winner === 'ronin').length;
    const koCount = matchRecords.filter((r) => r.reason === 'ko').length;
    const timeoutCount = matchRecords.filter((r) => r.reason === 'timeout').length;
    const avgP1Ults = matchRecords.reduce((s, r) => s + r.p1.ultsUsed, 0) / matchRecords.length;
    const avgP2Ults = matchRecords.reduce((s, r) => s + r.p2.ultsUsed, 0) / matchRecords.length;
    const avgParries =
      matchRecords.reduce((s, r) => s + r.p1.perfectParries + r.p2.perfectParries, 0) /
      matchRecords.length;
    const avgBreaks =
      matchRecords.reduce(
        (s, r) => s + r.p1.armorBreaksInflicted + r.p2.armorBreaksInflicted,
        0,
      ) / matchRecords.length;
    const p1CoreRate =
      matchRecords.filter((r) => r.p1.coreShattered).length / matchRecords.length;
    const p2CoreRate =
      matchRecords.filter((r) => r.p2.coreShattered).length / matchRecords.length;
    const avgTotalUlts = avgP1Ults + avgP2Ults;

    console.log('--- [PART A] 真实引擎连跑回归结果 (v4.0 赛博楼顶机甲对拳) ---');
    console.log(`完成局数: ${matchRecords.length}/${NUM_MATCHES}, 总模拟帧数: ${totalFramesSimulated}`);
    console.log(
      `单局时长: 均值=${meanDur.toFixed(2)}s | 中位=${medianDur.toFixed(2)}s | 最短=${minDur.toFixed(1)}s | 最长=${maxDur.toFixed(1)}s`,
    );
    console.log(
      `${minSec}~${maxSec}s 达标率: ${inWindow}/${NUM_MATCHES} (${(inWindowRate * 100).toFixed(1)}%)`,
    );
    console.log(
      `胜率分布: Pearl Striker(P1)=${p1Wins}胜 (${((p1Wins / NUM_MATCHES) * 100).toFixed(1)}%) vs Obsidian Phantom(P2)=${p2Wins}胜 (${((p2Wins / NUM_MATCHES) * 100).toFixed(1)}%) | KO=${koCount}, Timeout=${timeoutCount}`,
    );
    console.log(
      `单局均值: Ults(P1=${avgP1Ults.toFixed(2)}, P2=${avgP2Ults.toFixed(2)}, 合计=${avgTotalUlts.toFixed(2)}) | 完美弹反=${avgParries.toFixed(2)} | 破盾=${avgBreaks.toFixed(2)} | 核心碎裂(P1=${(p1CoreRate * 100).toFixed(0)}%, P2=${(p2CoreRate * 100).toFixed(0)}%)`,
    );
    console.log(
      `安全校验: 运行异常=${runtimeErrors.length} | NaN/越界=${nanErrors.length} | 停机坪边界穿透=${boundaryViolations.length} | 无柱无水晶违规=${helipadRuleViolations.length} | 相机高度违规=${camSafetyViolations.length} | Restart残留=${restartLeakErrors.length}`,
    );
    console.log(
      `[v4.0 功夫格斗新招式统计 (${NUM_MATCHES}局累计 / 场均)]: fist_clash=${kungFuStats.actions.fist_clash.entries}次 (${(kungFuStats.actions.fist_clash.entries / NUM_MATCHES).toFixed(2)}/局, ${kungFuStats.actions.fist_clash.frames}帧) | aerial_slam=${kungFuStats.actions.aerial_slam.entries}次 (${(kungFuStats.actions.aerial_slam.entries / NUM_MATCHES).toFixed(2)}/局, ${kungFuStats.actions.aerial_slam.frames}帧) | spin_kick=${kungFuStats.actions.spin_kick.entries}次 (${(kungFuStats.actions.spin_kick.entries / NUM_MATCHES).toFixed(2)}/局, ${kungFuStats.actions.spin_kick.frames}帧) | skid_knockback=${kungFuStats.actions.skid_knockback.entries}次 (${(kungFuStats.actions.skid_knockback.entries / NUM_MATCHES).toFixed(2)}/局, ${kungFuStats.actions.skid_knockback.frames}帧)`,
    );
    console.log(
      `[v4.0 airHeight & fistChargeGlow 校验]: maxAirHeight=${kungFuStats.maxAirHeight.toFixed(2)}m (非负违规=${kungFuStats.airHeightViolations.length}, 结算未归零=${kungFuStats.airHeightResultViolations.length}) | maxFistChargeGlow=${kungFuStats.maxFistChargeGlow.toFixed(3)} (越界违规=${kungFuStats.fistChargeViolations.length}, >0.08活跃帧=${kungFuStats.fistChargeActiveFrames}, chargeVfx帧=${mock.stats.vfxChargeActiveFrames})`,
    );
    const avgUltFreezeSec =
      ultFreezeStats.freezeEventsDetected > 0
        ? (ultFreezeStats.frozenFramesVerified / ultFreezeStats.freezeEventsDetected + 1) * DT
        : 0;
    const avgKoSlowMoSec =
      koFallStats.koMatchesChecked > 0
        ? (koFallStats.koSlowMoTotalFrames / koFallStats.koMatchesChecked) * DT
        : 0;
    console.log(
      `[专项回归: 大招${COMBAT_RULES_CONFIG.ultimate.freezePauseDuration}s真冻结]: 捕获=${ultFreezeStats.freezeEventsDetected}次 (${ultFreezeStats.frozenFramesVerified}冻结帧, 均值=${avgUltFreezeSec.toFixed(2)}s) | 停表漂移=${ultFreezeStats.clockDriftViolations.length} | 物理滑移=${ultFreezeStats.physicsMoveViolations.length}`,
    );
    console.log(
      `[专项回归: KO 2.40s 败者真倒地]: KO局=${koFallStats.koMatchesChecked} (均值演出=${avgKoSlowMoSec.toFixed(2)}s) | 完整倒地(0->1)=${koFallStats.koFallCompletedCount}/${koFallStats.koMatchesChecked} | KO瞬清弹丸=${koFallStats.koImmediateProjClearCount}/${koFallStats.koMatchesChecked} | 违规=${koFallStats.koFallViolations.length}`,
    );
    const avgImpactFrames = mock.stats.pipelineImpactFrameCalls / matchRecords.length;
    console.log(
      `[专项回归: 电影化演艺]: 2.35:1黑边 max=${letterboxStats.maxRatio.toFixed(3)} (>0.5帧数=${letterboxStats.activeFramesOver05}, 违规=${letterboxStats.rangeViolations.length}) | ImpactFrame=${mock.stats.pipelineImpactFrameCalls}次 (场均${avgImpactFrames.toFixed(2)}次) ${JSON.stringify(mock.stats.pipelineImpactFrameByStyle)}`,
    );
    console.log(
      `[专项回归: 物理级VFX]: smokeBurst=${mock.stats.vfxSmokeBurstCalls}, metalDebris=${mock.stats.vfxMetalDebrisCalls}, muzzleShockRing=${mock.stats.vfxMuzzleShockRingCalls}, steamVent=${mock.stats.vfxSteamVentCalls}`,
    );
    console.log(
      `阶段机制: 到达${MATCH_CONFIG.overdrive.startTime}s=${overdriveChecks.matchesReaching60s}局 (Overdrive=${overdriveChecks.overdriveActivatedCount}) | 到达${MATCH_CONFIG.arenaCollapse.startTime}s=${collapseChecks.matchesReaching68s}局 (缩圈=${collapseChecks.collapseActivatedCount}, 最小半径=${collapseChecks.minObservedRadius.toFixed(2)}m)`,
    );

    console.log('\n--- 逐局明细 ---');
    for (const r of matchRecords) {
      console.log(
        `  #${String(r.matchIdx).padStart(2, '0')} | ${r.winner.padEnd(8)} | ${r.reason.padEnd(7)} | ${r.duration.toFixed(1).padStart(4)}s | P1 HP:${String(r.p1.finalHp).padStart(4)} Ult:${r.p1.ultsUsed} Pry:${r.p1.perfectParries} | P2 HP:${String(r.p2.finalHp).padStart(4)} Ult:${r.p2.ultsUsed} Pry:${r.p2.perfectParries} | KF[clsh:${r.kungFu.fist_clash} slam:${r.kungFu.aerial_slam} kick:${r.kungFu.spin_kick} skid:${r.kungFu.skid_knockback}]`,
      );
    }

    console.log('\n--- 视听接口联动统计 ---');
    console.log(
      `拳风轨迹 (isSlashActive): P1=${mock.stats.slashActivations.valkyrie}次 (${mock.stats.slashActiveFrames.valkyrie}帧), P2=${mock.stats.slashActivations.ronin}次 (${mock.stats.slashActiveFrames.ronin}帧)`,
    );
    console.log(
      `弹丸生命周期: spawned=${mock.stats.vfxProjSpawned}, removed=${mock.stats.vfxProjRemoved}, removedUnknownId=${mock.stats.vfxProjRemovedUnknownId}, clearedByReset=${mock.stats.vfxProjClearedByReset}, remainingActive=${mock.activeVfxProjIds.size}`,
    );
    console.log(
      `核心 VFX: afterimages=${mock.stats.vfxAfterimageCalls}, sparks=${mock.stats.vfxHitSparksCalls}, shieldBreaks=${mock.stats.vfxShieldBreakCalls}, explosions=${mock.stats.vfxExplosionCalls}, shockwaves=${mock.stats.vfxShockwaveCalls}, parryBursts=${mock.stats.vfxParryBurstCalls}, coreShatters=${mock.stats.vfxCoreShatterCalls}, ultBursts=${mock.stats.vfxUltBurstCalls}`,
    );
    console.log(
      `舞台/材质联动: floorImpacts=${mock.stats.arenaFloorImpactCalls}, pillarHits=${mock.stats.arenaPillarHitCalls}, hitFlashes(P1=${mock.stats.hitFlashCalls.valkyrie}, P2=${mock.stats.hitFlashCalls.ronin}), shieldHits(P1=${mock.stats.shieldHitCalls.valkyrie}, P2=${mock.stats.shieldHitCalls.ronin}), chromaticPulses=${mock.stats.pipelineChromaticCalls}`,
    );
    console.log(`BGM 阶段切换: ${JSON.stringify(mock.stats.audioBgmStages)}`);
    console.log(`SFX 触发分布: ${JSON.stringify(mock.stats.audioSfxCounts)}`);

    // ------------------------------------------------------------------------
    // PART B: 极端边缘 Case & AudioEngine 契约校验
    // ------------------------------------------------------------------------
    console.log('\n========================================================================');
    console.log('--- [PART B] 极端边缘 Case & AudioEngine 专项回归验证 ---');
    console.log('========================================================================');

    const edgeResults = {};

    // B.1: 超大 dt (5.0 / 10.0) + NaN / Infinity 脏输入防御 + Headless dispose() 零异常
    {
      const m2 = createInstrumentedMockArt();
      const cam2 = new DirectorCamera(16 / 9);
      const eng2 = new BattleEngine(m2.art, cam2);
      eng2.startDuel();
      for (let i = 0; i < 60 * 18; i++) eng2.update(DT);

      const errList = [];
      let maxClockJump = 0;
      let maxR = 0;

      for (const testDt of [5.0, 10.0, 0.0, -0.5, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 5.0]) {
        const c0 = eng2.getHudSnapshot().elapsedTime;
        eng2.update(testDt);
        const snap = eng2.getHudSnapshot();
        const c1 = snap.elapsedTime;
        if (!Number.isFinite(c1)) {
          errList.push(`elapsedTime became non-finite after update(${testDt})`);
        } else {
          maxClockJump = Math.max(maxClockJump, c1 - c0);
        }
        const p1 = m2.getLastMechaState('valkyrie');
        const p2 = m2.getLastMechaState('ronin');
        checkMechaStateFiniteAndBounds(p1, snap.p1, MECHA_CONFIGS.valkyrie, `dt(${testDt}):p1`, errList);
        checkMechaStateFiniteAndBounds(p2, snap.p2, MECHA_CONFIGS.ronin, `dt(${testDt}):p2`, errList);
        checkCameraFinite(cam2.camera, errList, `dt(${testDt})`);
        for (const st of [p1, p2]) {
          const r = Math.hypot(st.position.x, st.position.z);
          maxR = Math.max(maxR, r);
          if (r > snap.arenaRadius - BODY_R + 0.02) {
            errList.push(`Tunneling on dt(${testDt}): r=${r.toFixed(3)}`);
          }
        }
      }

      // 显式测试 DirectorCamera.update(..., NaN) 防御
      const snapForCam = eng2.getHudSnapshot();
      cam2.update(
        {
          phase: snapForCam.phase,
          introProgress: 1,
          p1: m2.getLastMechaState('valkyrie'),
          p2: m2.getLastMechaState('ronin'),
          arenaRadius: snapForCam.arenaRadius,
          winnerId: null,
          lastAttacker: null,
        },
        Number.NaN,
      );
      checkCameraFinite(cam2.camera, errList, 'DirectorCamera.update(NaN)');

      // 验证 NaN 后恢复正常 1/60s 推进
      const tBeforeResume = eng2.getHudSnapshot().elapsedTime;
      for (let i = 0; i < 60; i++) eng2.update(DT);
      const tAfterResume = eng2.getHudSnapshot().elapsedTime;
      if (!(tAfterResume > tBeforeResume + 0.3)) {
        errList.push(`Engine did not resume cleanly after NaN dt (${tBeforeResume} -> ${tAfterResume})`);
      }

      // 显式断言 Node Headless dispose() 零异常
      let headlessDisposeOk = true;
      try {
        eng2.dispose();
        cam2.dispose();
      } catch (e) {
        headlessDisposeOk = false;
        errList.push(`Headless dispose() threw: ${e}`);
      }

      edgeResults.hugeAndNanDtAndHeadlessDispose = {
        passed: errList.length === 0 && maxClockJump <= 0.1 && headlessDisposeOk,
        maxSingleStepClockJump: Number(maxClockJump.toFixed(4)),
        maxMechaRadius: Number(maxR.toFixed(3)),
        nanDtDefended: errList.length === 0,
        headlessDisposeOk,
        errors: errList,
      };
      console.log(
        `[B.1 超大dt + NaN/Inf防御 + Headless dispose()]: ${edgeResults.hugeAndNanDtAndHeadlessDispose.passed ? 'PASS' : 'FAIL'} | maxJump=${maxClockJump.toFixed(4)}s | maxR=${maxR.toFixed(2)}m | NaN防御=${edgeResults.hugeAndNanDtAndHeadlessDispose.nanDtDefended} | HeadlessDispose=${headlessDisposeOk} | errors=${errList.length}`,
      );
    }

    // B.2: 战中任意时刻连续 5 次 restart()（含停机坪 R=15.5m / airHeight=0 / fistChargeGlow=0 彻底重置）
    {
      const m3 = createInstrumentedMockArt();
      const cam3 = new DirectorCamera(16 / 9);
      const eng3 = new BattleEngine(m3.art, cam3);
      eng3.startDuel();

      const checkpoints = [150, 420, 1200, 3900, 80];
      const errList = [];
      for (let idx = 0; idx < checkpoints.length; idx++) {
        for (let f = 0; f < checkpoints[idx]; f++) {
          eng3.update(DT);
          if (eng3.getHudSnapshot().phase === 'result') break;
        }
        eng3.restartDuel();
        const postSnap = eng3.getHudSnapshot();
        if (m3.activeVfxProjIds.size !== 0) errList.push(`Restart #${idx + 1}: activeProj=${m3.activeVfxProjIds.size}`);
        if (m3.stats.vfxProjRemovedUnknownId !== 0) {
          errList.push(`Restart #${idx + 1}: removedUnknownId=${m3.stats.vfxProjRemovedUnknownId}`);
        }
        if (
          postSnap.phase !== 'intro' ||
          postSnap.elapsedTime !== 0 ||
          postSnap.p1.hp !== MECHA_CONFIGS.valkyrie.maxHp ||
          postSnap.p2.hp !== MECHA_CONFIGS.ronin.maxHp ||
          postSnap.p1.ultGauge !== COMBAT_RULES_CONFIG.ultimate.startingEnergy ||
          postSnap.p2.ultGauge !== COMBAT_RULES_CONFIG.ultimate.startingEnergy ||
          postSnap.isOverdrive ||
          Math.abs(postSnap.arenaRadius - HELIPAD_RADIUS) > 1e-4 ||
          postSnap.activeBanner !== null
        ) {
          errList.push(`Restart #${idx + 1}: state not reset`);
        }

        // 推进 1 帧同步 rig 状态，验证 airHeight/fistChargeGlow 均归 0 且无幽灵伤害
        eng3.update(DT);
        const rP1 = m3.getLastMechaState('valkyrie');
        const rP2 = m3.getLastMechaState('ronin');
        if ((rP1?.airHeight ?? 0) !== 0 || (rP2?.airHeight ?? 0) !== 0) {
          errList.push(`Restart #${idx + 1}: airHeight not reset`);
        }
        if ((rP1?.fistChargeGlow ?? 0) !== 0 || (rP2?.fistChargeGlow ?? 0) !== 0) {
          errList.push(`Restart #${idx + 1}: fistChargeGlow not reset`);
        }
        for (let f = 0; f < 59; f++) eng3.update(DT);
        const afterIntroSnap = eng3.getHudSnapshot();
        if (
          afterIntroSnap.p1.hp !== MECHA_CONFIGS.valkyrie.maxHp ||
          afterIntroSnap.p2.hp !== MECHA_CONFIGS.ronin.maxHp
        ) {
          errList.push(`Restart #${idx + 1}: phantom damage during intro`);
        }
      }

      eng3.dispose();
      cam3.dispose();

      edgeResults.midCombatRestart5x = {
        passed: errList.length === 0,
        removedUnknownId: m3.stats.vfxProjRemovedUnknownId,
        errors: errList,
      };
      console.log(
        `[B.2 战中连续 5 次 restart() 状态彻底重置]: ${edgeResults.midCombatRestart5x.passed ? 'PASS' : 'FAIL'} | removedUnknownId=${m3.stats.vfxProjRemovedUnknownId} | errors=${errList.length}`,
      );
    }

    // B.3: 0.5x / 1.0x / 1.5x 倍速 + 暂停 + 4 种镜头模式
    {
      const measureClockDelta = (speed) => {
        const ms = createInstrumentedMockArt();
        const cs = new DirectorCamera(16 / 9);
        const es = new BattleEngine(ms.art, cs);
        es.startDuel();
        while (es.getHudSnapshot().phase === 'intro') es.update(DT);
        es.setPlaybackSpeed(speed);
        const t0 = es.getHudSnapshot().elapsedTime;
        for (let i = 0; i < 120; i++) es.update(DT);
        const t1 = es.getHudSnapshot().elapsedTime;
        es.dispose();
        cs.dispose();
        return t1 - t0;
      };
      const avgSpeedDelta = (spd) => {
        let sum = 0;
        for (let k = 0; k < 5; k++) sum += measureClockDelta(spd);
        return sum / 5;
      };
      const d05 = avgSpeedDelta(0.5);
      const d10 = avgSpeedDelta(1.0);
      const d15 = avgSpeedDelta(1.5);

      const mp = createInstrumentedMockArt();
      const cp = new DirectorCamera(16 / 9);
      const ep = new BattleEngine(mp.art, cp);
      ep.startDuel();
      for (let i = 0; i < 60 * 10; i++) ep.update(DT);

      ep.togglePause();
      const pausedSnap0 = ep.getHudSnapshot();
      const p1Before = { ...mp.getLastMechaState('valkyrie').position };
      const p2Before = { ...mp.getLastMechaState('ronin').position };
      const vfxBefore = mp.stats.vfxUpdateCalls;
      const pauseErrors = [];

      for (let i = 0; i < 180; i++) {
        ep.update(DT);
        checkCameraFinite(cp.camera, pauseErrors, `paused_${i}`);
      }
      const pausedSnap1 = ep.getHudSnapshot();
      const vfxAfterPause = mp.stats.vfxUpdateCalls;
      const p1After = mp.getLastMechaState('valkyrie').position;
      const p2After = mp.getLastMechaState('ronin').position;
      if (!pausedSnap1.isPaused || pausedSnap1.elapsedTime !== pausedSnap0.elapsedTime) {
        pauseErrors.push('clock moved while paused');
      }
      if (p1After.x !== p1Before.x || p1After.z !== p1Before.z || p2After.x !== p2Before.x || p2After.z !== p2Before.z) {
        pauseErrors.push('position moved while paused');
      }
      if (vfxAfterPause !== vfxBefore) {
        pauseErrors.push('vfx updated while paused');
      }

      ep.togglePause();
      for (let i = 0; i < 60; i++) ep.update(DT);
      const resumedSnap = ep.getHudSnapshot();
      if (resumedSnap.isPaused || resumedSnap.elapsedTime <= pausedSnap1.elapsedTime + 0.5) {
        pauseErrors.push('failed to resume after pause');
      }

      const camModes = ['auto_cinematic', 'orbital', 'follow_p1', 'follow_p2'];
      for (const mode of camModes) {
        ep.setCameraMode(mode);
        for (let i = 0; i < 60; i++) {
          ep.update(DT);
          checkCameraFinite(cp.camera, pauseErrors, `mode_${mode}_${i}`);
          if (cp.camera.position.y < CAMERA_CONFIG.minHeightY - 1e-4) {
            pauseErrors.push(`mode_${mode} y < minHeightY`);
          }
        }
      }

      ep.dispose();
      cp.dispose();

      const speedOk = d05 < d10 && d10 < d15 && d05 >= 0.75 && d05 <= 1.15 && d10 >= 1.5 && d10 <= 2.1 && d15 >= 2.2 && d15 <= 3.1;
      edgeResults.speedAndPause = {
        passed: speedOk && pauseErrors.length === 0,
        clockDelta2sReal: {
          '0.5x': Number(d05.toFixed(3)),
          '1.0x': Number(d10.toFixed(3)),
          '1.5x': Number(d15.toFixed(3)),
        },
        pauseFrozenExact: pausedSnap1.elapsedTime === pausedSnap0.elapsedTime && vfxAfterPause === vfxBefore,
        resumedDelta1s: Number((resumedSnap.elapsedTime - pausedSnap1.elapsedTime).toFixed(3)),
        errors: pauseErrors,
      };
      console.log(
        `[B.3 倍速 & 暂停 & 4种镜头模式]: ${edgeResults.speedAndPause.passed ? 'PASS' : 'FAIL'} | 2.0s推进: 0.5x=${d05.toFixed(2)}s, 1.0x=${d10.toFixed(2)}s, 1.5x=${d15.toFixed(2)}s | 暂停绝对冻结=${edgeResults.speedAndPause.pauseFrozenExact} | errors=${pauseErrors.length}`,
      );
    }

    // B.4: 真实 AudioEngine 契约校验（含 isRunning() 与 Headless 安全生命周期）
    {
      const audioErrors = [];
      const realAudio = createAudioEngine();
      try {
        if (typeof realAudio.isRunning !== 'function') {
          audioErrors.push('AudioEngine missing isRunning() method');
        } else if (realAudio.isRunning() !== false) {
          audioErrors.push(`Expected headless AudioEngine.isRunning() === false, got ${realAudio.isRunning()}`);
        }
        realAudio.unlock();
        realAudio.startBgm();
        realAudio.setOverdrive(true);
        realAudio.setBgmStage('intense');
        realAudio.playSfx('melee_hit', 1.0);
        realAudio.setMuted(true);
        if (realAudio.isMuted() !== true) audioErrors.push('setMuted(true) did not reflect in isMuted()');
        realAudio.setMuted(false);
        if (realAudio.isMuted() !== false) audioErrors.push('setMuted(false) did not reflect in isMuted()');
        realAudio.stopBgm();
        realAudio.dispose();
      } catch (err) {
        audioErrors.push(`Real AudioEngine threw in headless: ${err}`);
      }
      edgeResults.audioContract = {
        passed: audioErrors.length === 0,
        errors: audioErrors,
      };
      console.log(
        `[B.4 真实 AudioEngine 契约 (含 isRunning() / Headless 安全)]: ${edgeResults.audioContract.passed ? 'PASS' : 'FAIL'} | errors=${audioErrors.length}`,
      );
    }

    // ------------------------------------------------------------------------
    // PART C: dist/ 生产产物一致性与离线纯洁性校验
    // ------------------------------------------------------------------------
    const distCheck = verifyDistArtifacts();
    console.log('\n========================================================================');
    console.log('--- [PART C] 新版 dist/ 生产构建产物一致性与离线纯洁性校验 ---');
    console.log('========================================================================');
    console.log(
      `[C.1 dist/ 校验]: ${distCheck.passed ? 'PASS' : 'FAIL'} | assets=${JSON.stringify(distCheck.summary?.assetSizes ?? {})} | externalUrls=${distCheck.summary?.externalUrlCount ?? 'N/A'} | errors=${distCheck.errors.length}`,
    );


    console.log({ recoveredUlts, groundedFrames, viewport });
    const allPassed =
      recoveredUlts > 0 && groundedFrames > 0 &&
      viewport.samples > 0 && viewport.clipped === 0 && viewport.outsideSafeY === 0 &&
      matchRecords.length === NUM_MATCHES &&
      runtimeErrors.length === 0 &&
      nanErrors.length === 0 &&
      boundaryViolations.length === 0 &&
      helipadRuleViolations.length === 0 &&
      camSafetyViolations.length === 0 &&
      restartLeakErrors.length === 0 &&
      // v4.0 功夫格斗核心断言
      kungFuStats.actions.fist_clash.entries > 0 &&
      kungFuStats.actions.aerial_slam.entries > 0 &&
      kungFuStats.actions.spin_kick.entries > 0 &&
      kungFuStats.actions.skid_knockback.entries > 0 &&
      kungFuStats.airHeightViolations.length === 0 &&
      kungFuStats.airHeightResultViolations.length === 0 &&
      kungFuStats.maxAirHeight >= 2.5 &&
      kungFuStats.fistChargeViolations.length === 0 &&
      kungFuStats.maxFistChargeGlow >= 0.85 &&
      kungFuStats.fistChargeActiveFrames > 0 &&
      // 单局时长 配置窗口 节奏断言
      inWindowRate >= BALANCE_META.targetWindowPassRate &&
      meanDur >= BALANCE_META.targetMeanDurationSec[0] &&
      meanDur <= BALANCE_META.targetMeanDurationSec[1] &&
      // 资源 & 弹丸零泄漏
      mock.stats.vfxProjSpawned === mock.stats.vfxProjRemoved &&
      mock.stats.vfxProjRemovedUnknownId === 0 &&
      mock.stats.vfxProjClearedByReset === 0 &&
      mock.activeVfxProjIds.size === 0 &&
      // 大招停表时长允许两帧采样误差
      ultFreezeStats.freezeEventsDetected > 0 &&
      ultFreezeStats.frozenFramesVerified > 0 &&
      Math.abs(avgUltFreezeSec - COMBAT_RULES_CONFIG.ultimate.freezePauseDuration) <= 2 * DT &&
      ultFreezeStats.clockDriftViolations.length === 0 &&
      ultFreezeStats.physicsMoveViolations.length === 0 &&
      // KO 2.40s 败者真倒地
      koFallStats.koMatchesChecked > 0 &&
      avgKoSlowMoSec >= 2.30 &&
      koFallStats.koFallCompletedCount === koFallStats.koMatchesChecked &&
      koFallStats.koImmediateProjClearCount === koFallStats.koMatchesChecked &&
      koFallStats.koFallViolations.length === 0 &&
      // 电影黑边与物理级 VFX
      letterboxStats.rangeViolations.length === 0 &&
      letterboxStats.maxRatio > 0.5 &&
      letterboxStats.activeFramesOver05 > 0 &&
      mock.stats.pipelineImpactFrameCalls > 0 &&
      mock.stats.vfxSmokeBurstCalls > 0 &&
      mock.stats.vfxMetalDebrisCalls > 0 &&
      mock.stats.vfxMuzzleShockRingCalls > 0 &&
      mock.stats.vfxSteamVentCalls > 0 &&
      // 边缘压测 + AudioEngine + dist 产物
      edgeResults.hugeAndNanDtAndHeadlessDispose.passed &&
      edgeResults.midCombatRestart5x.passed &&
      edgeResults.speedAndPause.passed &&
      edgeResults.audioContract.passed &&
      distCheck.passed;

    console.log(`\n========================================================================`);
    console.log(`FINAL QA REGRESSION VERDICT (v4.3): ${allPassed ? 'ALL PASS (0 VIOLATIONS)' : 'FAIL'}`);
    console.log(`========================================================================`);

    if (!allPassed) {
      console.error('Violations:', JSON.stringify({
        runtimeErrors,
        nanErrors,
        boundaryViolations,
        helipadRuleViolations,
        camSafetyViolations,
        restartLeakErrors,
        kungFuStats,
        durationSummary: { meanDur, inWindow, inWindowRate },
        ultFreezeStats: { ...ultFreezeStats, avgUltFreezeSec },
        koFallStats: { ...koFallStats, avgKoSlowMoSec },
        letterboxStats,
        edgeResults,
        distCheck,
      }, null, 2));
      process.exitCode = 1;
    }
  } finally {
    await server.close();
  }
}

main().catch((err) => {
  console.error('QA_VERIFY FATAL:', err);
  process.exit(1);
});
