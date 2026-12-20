/**
 * 程序化军工 PBR 微纹理生成器 (CanvasTexture)
 * 启动阶段离屏生成一次并缓存，零外部图片依赖。
 * - armorDetailMap: 灰度军工 Albedo 乘算贴图（分色甲块 + 深色接缝 AO 暗线 + 边角掉漆 Edge Wear + 工业微标线）
 * - armorBumpMap: 同步对齐的高精装甲刻线、散热百叶与铆钉凹凸图
 * - metalRoughnessMap: 喷砂/拉丝金属粗糙度变化图（接缝处哑光、磨损边缘略亮）
 * - floorBumpMap: 竞技场工业钢板防滑凹凸图
 */

import * as THREE from 'three';

export interface ProceduralTexturePack {
  readonly armorDetailMap: THREE.CanvasTexture;
  readonly armorBumpMap: THREE.CanvasTexture;
  readonly metalRoughnessMap: THREE.CanvasTexture;
  readonly floorBumpMap: THREE.CanvasTexture;
}

let cachedPack: ProceduralTexturePack | null = null;
let refCount = 0;

/** 确定性伪随机，保证每局视觉稳定一致 */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 共享装甲分块网格布局，保证 DetailMap / BumpMap / RoughnessMap 刻线像素级精准重合 */
const ARMOR_PANELS: readonly [number, number, number, number, number][] = [
  // [x, y, w, h, shadeDelta (-18..+10)]
  [12, 12, 232, 152, 4],
  [256, 12, 244, 218, -12],
  [12, 176, 232, 144, -8],
  [256, 242, 244, 258, 6],
  [12, 332, 232, 168, -14],
];

const RIVET_POSITIONS: readonly [number, number][] = [
  [24, 24], [232, 24], [24, 152], [232, 152],
  [268, 24], [488, 24], [268, 218], [488, 218],
  [24, 188], [232, 188], [24, 308], [232, 308],
  [24, 344], [232, 344], [24, 488], [232, 488],
  [268, 254], [488, 254], [268, 488], [488, 488],
];

/** 军工灰度 Albedo 乘算贴图：分色块 + 深色接缝 AO + 边角掉漆磨损 Edge Wear + 工业微标线 */
function createArmorDetailTexture(): THREE.CanvasTexture {
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const rand = mulberry32(314159);

  // 高明度中性基底，乘算至装甲色不压脏本色，留出清晰分缝对比
  ctx.fillStyle = '#e5e7ec';
  ctx.fillRect(0, 0, size, size);

  // 1. 微妙军工分色块（明暗相差约 10%~12%）
  for (const [x, y, w, h, delta] of ARMOR_PANELS) {
    const v = Math.min(250, Math.max(204, 236 + delta));
    ctx.fillStyle = `rgb(${v},${v + 1},${Math.min(255, v + 3)})`;
    ctx.fillRect(x, y, w, h);

    // 块内细微喷砂微颗粒与微弱脏污梯度
    const grad = ctx.createLinearGradient(x, y, x, y + h);
    grad.addColorStop(0, 'rgba(255,255,255,0.06)');
    grad.addColorStop(0.55, 'rgba(0,0,0,0.0)');
    grad.addColorStop(1, 'rgba(18,24,36,0.11)');
    ctx.fillStyle = grad;
    ctx.fillRect(x, y, w, h);
  }

  // 2. 细腻喷砂噪点与油渍微刮痕
  for (let i = 0; i < 1800; i++) {
    const x = rand() * size;
    const y = rand() * size;
    const len = 4 + rand() * 22;
    const dark = rand() > 0.35;
    ctx.fillStyle = dark ? 'rgba(20,26,38,0.055)' : 'rgba(255,255,255,0.065)';
    ctx.fillRect(x, y, len, 1);
  }

  // 3. 深色接缝 AO 暗线 + 边角高光掉漆磨损 (Edge Wear)
  for (const [x, y, w, h] of ARMOR_PANELS) {
    // 软 AO 接缝阴影晕
    ctx.strokeStyle = 'rgba(14,18,28,0.28)';
    ctx.lineWidth = 8;
    ctx.strokeRect(x, y, w, h);

    // 锐利深黑刻线槽
    ctx.strokeStyle = '#2d3340';
    ctx.lineWidth = 2.6;
    ctx.strokeRect(x, y, w, h);

    // 紧贴刻线内侧的断续银白掉漆高光边缘 (Edge Wear)
    ctx.strokeStyle = 'rgba(255,255,255,0.48)';
    ctx.lineWidth = 1.4;
    ctx.setLineDash([14, 7, 5, 11, 22, 6]);
    ctx.strokeRect(x + 2.8, y + 2.8, w - 5.6, h - 5.6);
    ctx.setLineDash([]);
  }

  // 4. 斜切维护检修口 + AO 细框
  ctx.strokeStyle = '#343b4a';
  ctx.lineWidth = 2.4;
  ctx.beginPath();
  ctx.moveTo(44, 44);
  ctx.lineTo(186, 44);
  ctx.lineTo(208, 66);
  ctx.lineTo(208, 134);
  ctx.lineTo(44, 134);
  ctx.closePath();
  ctx.stroke();

  // 5. 散热百叶格栅深色暗缝
  for (let i = 0; i < 8; i++) {
    const gy = 278 + i * 16;
    ctx.fillStyle = '#3c4352';
    ctx.fillRect(284, gy, 184, 5.5);
    ctx.fillStyle = 'rgba(255,255,255,0.38)';
    ctx.fillRect(284, gy + 5.5, 184, 1.5);
  }

  // 6. 微细工业警戒斜纹标线 & 机身编号微纹 (克制低饱和军工风格)
  ctx.save();
  ctx.beginPath();
  ctx.rect(28, 354, 88, 14);
  ctx.clip();
  ctx.fillStyle = '#626a7a';
  for (let sx = 16; sx < 130; sx += 14) {
    ctx.beginPath();
    ctx.moveTo(sx, 354);
    ctx.lineTo(sx + 7, 354);
    ctx.lineTo(sx + 1, 368);
    ctx.lineTo(sx - 6, 368);
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();

  // 极细维护指示微块
  ctx.fillStyle = '#555d6e';
  ctx.fillRect(278, 434, 42, 4);
  ctx.fillRect(326, 434, 14, 4);
  ctx.fillRect(278, 443, 68, 2);
  ctx.fillRect(48, 200, 34, 4);
  ctx.fillRect(88, 200, 12, 4);
  ctx.fillRect(48, 208, 56, 2);

  // 7. 工业铆钉暗圈 + 金属反光亮点
  for (const [rx, ry] of RIVET_POSITIONS) {
    ctx.fillStyle = 'rgba(24,30,42,0.58)';
    ctx.beginPath();
    ctx.arc(rx, ry, 4.4, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,0.52)';
    ctx.beginPath();
    ctx.arc(rx - 1, ry - 1, 1.8, 0, Math.PI * 2);
    ctx.fill();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 8;
  tex.needsUpdate = true;
  return tex;
}

function createArmorBumpTexture(): THREE.CanvasTexture {
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const rand = mulberry32(104729);

  // 中性高度基底
  ctx.fillStyle = '#808080';
  ctx.fillRect(0, 0, size, size);

  // 细微金属压延喷砂肌理
  for (let y = 0; y < size; y += 2) {
    const v = 124 + Math.floor((rand() - 0.5) * 14);
    ctx.fillStyle = `rgb(${v},${v},${v})`;
    ctx.fillRect(0, y, size, 2);
  }

  // 与 DetailMap 完全重合的分块装甲微隆起与深凹刻线
  for (const [x, y, w, h] of ARMOR_PANELS) {
    ctx.fillStyle = '#969696';
    ctx.fillRect(x, y, w, h);
    ctx.strokeStyle = '#c4c4c4';
    ctx.lineWidth = 2;
    ctx.strokeRect(x + 2, y + 2, w - 4, h - 4);
    ctx.strokeStyle = '#1d1d1d';
    ctx.lineWidth = 3.2;
    ctx.strokeRect(x, y, w, h);
  }

  // 斜切检修口刻线
  ctx.strokeStyle = '#181818';
  ctx.lineWidth = 2.6;
  ctx.beginPath();
  ctx.moveTo(44, 44);
  ctx.lineTo(186, 44);
  ctx.lineTo(208, 66);
  ctx.lineTo(208, 134);
  ctx.lineTo(44, 134);
  ctx.closePath();
  ctx.stroke();

  // 散热百叶格栅
  for (let i = 0; i < 8; i++) {
    const gy = 278 + i * 16;
    ctx.fillStyle = '#242424';
    ctx.fillRect(284, gy, 184, 6);
    ctx.fillStyle = '#bcbcbc';
    ctx.fillRect(284, gy + 6, 184, 2);
  }

  // 工业铆钉阵列
  for (const [rx, ry] of RIVET_POSITIONS) {
    ctx.fillStyle = '#222222';
    ctx.beginPath();
    ctx.arc(rx, ry, 5, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#c2c2c2';
    ctx.beginPath();
    ctx.arc(rx - 1, ry - 1, 2.4, 0, Math.PI * 2);
    ctx.fill();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 8;
  tex.needsUpdate = true;
  return tex;
}

function createMetalRoughnessTexture(): THREE.CanvasTexture {
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const rand = mulberry32(918733);

  // 半哑光军工烤漆基底
  ctx.fillStyle = '#d4d4d4';
  ctx.fillRect(0, 0, size, size);

  // 定向拉丝金属微划痕（局部偏光滑）
  for (let i = 0; i < 1800; i++) {
    const x = rand() * size;
    const y = rand() * size;
    const len = 20 + rand() * 88;
    const bright = rand() > 0.45 ? 215 + Math.floor(rand() * 35) : 132 + Math.floor(rand() * 48);
    ctx.fillStyle = `rgba(${bright},${bright},${bright},0.22)`;
    ctx.fillRect(x, y, len, 1 + (rand() > 0.82 ? 1 : 0));
  }

  // 哑光战损氧化斑块
  for (let i = 0; i < 46; i++) {
    const cx = rand() * size;
    const cy = rand() * size;
    const r = 18 + rand() * 54;
    const g = ctx.createRadialGradient(cx, cy, 2, cx, cy, r);
    const tone = rand() > 0.45 ? 245 : 155;
    g.addColorStop(0, `rgba(${tone},${tone},${tone},0.22)`);
    g.addColorStop(1, `rgba(${tone},${tone},${tone},0.0)`);
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fill();
  }

  // 装甲接缝处偏哑光（粗糙度高）+ 内缘掉漆边偏亮（粗糙度低）
  for (const [x, y, w, h] of ARMOR_PANELS) {
    ctx.strokeStyle = 'rgba(255,255,255,0.65)';
    ctx.lineWidth = 4;
    ctx.strokeRect(x, y, w, h);
    ctx.strokeStyle = 'rgba(90,90,90,0.45)';
    ctx.lineWidth = 1.6;
    ctx.strokeRect(x + 3, y + 3, w - 6, h - 6);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 8;
  tex.needsUpdate = true;
  return tex;
}

function createFloorBumpTexture(): THREE.CanvasTexture {
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const rand = mulberry32(44219);

  ctx.fillStyle = '#808080';
  ctx.fillRect(0, 0, size, size);

  // 细颗粒防滑工业钢板
  for (let i = 0; i < 2400; i++) {
    const x = rand() * size;
    const y = rand() * size;
    const v = 105 + Math.floor(rand() * 48);
    ctx.fillStyle = `rgb(${v},${v},${v})`;
    ctx.fillRect(x, y, 3, 3);
  }

  // 精密方格钢板拼缝
  ctx.strokeStyle = '#303030';
  ctx.lineWidth = 4;
  const step = 128;
  for (let x = 0; x <= size; x += step) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, size);
    ctx.stroke();
  }
  for (let y = 0; y <= size; y += step) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(size, y);
    ctx.stroke();
  }

  // 块内对角微压筋
  ctx.strokeStyle = '#9a9a9a';
  ctx.lineWidth = 2;
  for (let gx = 0; gx < size; gx += step) {
    for (let gy = 0; gy < size; gy += step) {
      ctx.strokeRect(gx + 10, gy + 10, step - 20, step - 20);
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(10, 10);
  tex.anisotropy = 8;
  tex.needsUpdate = true;
  return tex;
}

export function acquireProceduralTextures(): ProceduralTexturePack {
  if (!cachedPack) {
    cachedPack = {
      armorDetailMap: createArmorDetailTexture(),
      armorBumpMap: createArmorBumpTexture(),
      metalRoughnessMap: createMetalRoughnessTexture(),
      floorBumpMap: createFloorBumpTexture(),
    };
  }
  refCount++;
  return cachedPack;
}

export function releaseProceduralTextures(): void {
  refCount = Math.max(0, refCount - 1);
  if (refCount === 0 && cachedPack) {
    cachedPack.armorDetailMap.dispose();
    cachedPack.armorBumpMap.dispose();
    cachedPack.metalRoughnessMap.dispose();
    cachedPack.floorBumpMap.dispose();
    cachedPack = null;
  }
}
