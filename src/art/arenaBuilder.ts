/**
 * 雨雾赛博摩天楼顶停机坪竞技场构建器 (IArenaVisual — v4.0)
 * 1:1 还原冷雨雾赛博朋克摩天楼顶圆形发光停机坪电影视觉：
 * - 湿润反光深灰混凝土/拉丝钢板圆形楼顶停机坪 (R = 18.5m)：
 *   * 底层湿润水洼 PBR 材质 (color 0x222832, metalness 0.45, roughness 0.32 + 程序化湿润水洼粗糙度贴图) 精准倒映机甲与城市微光；
 *   * 上层停机坪 Shader (arenaFloorShader.ts)：1:1 致敬 00:03 垂直俯拍双嵌入式冷白发光圆环 (R=7.2m / R=13.5m)
 *     + 极细伸缩拼缝 + 细微雨滴水洼涟漪 + 重拳砸地淡白空气冲击涟漪；
 *   * 外缘低矮厚重工业混凝土女儿墙、防坠金属栏杆、低矮警示微灯柱与外檐楼顶设备箱，以及向下延伸至 -165m 的摩天大楼顶层建筑主体；
 * - 38 座高耸雨雾赛博摩天大楼天际线 (R = 48m ~ 190m, 高 90m ~ 260m, InstancedMesh, frustumCulled = false)：
 *   * 深灰蓝暗影塔身 + 稀疏高层冷暖窗格微光 + 退台冠层 + 通讯天线 + 异步闪烁楼顶航空红灯；
 *   * 4 座核心远景楼面镶嵌巨型柔雾霓虹城市广告巨幕 (暖橙/品红渐变巨屏、电光紫全息屏、冷青数据屏)，经雨雾柔和晕开；
 * - 450 条 GPU 驱动高速斜落细雨丝 (InstancedMesh, frustumCulled = false) + 14 片停机坪外围低空贴地流动冷湿雾 (NormalBlending, opacity <= 0.14)；
 * - 100% 兼容 IArenaVisual 接口，彻底移除太空星环、行星、全息鱼缸柱与中央水晶球。
 */

import * as THREE from 'three';
import type {
  ArenaRenderState,
  HoloPillarId,
  IArenaVisual,
  ReadonlyVec3,
} from '../types/game';
import type { ProceduralTexturePack } from './materials/proceduralTextures';
import {
  createArenaFloorOverlayMaterial,
  MAX_FLOOR_IMPACTS,
} from './shaders/arenaFloorShader';
import { createSkyDomeMaterial } from './shaders/skyDomeShader';
import { createArenaWallMaterial } from './shaders/holoBarrierShader';

const STAGE_RADIUS = 18.5;

interface FogDriftSheet {
  readonly mesh: THREE.Mesh;
  readonly baseAngle: number;
  readonly radius: number;
  readonly baseY: number;
  readonly driftSpeed: number;
  readonly phase: number;
}

/** 确定性伪随机，保证楼群天际线与雨丝布局稳定可复现 */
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

/** 生成 2 个正交交叉竖直细片几何体（4 三角形），保证细雨丝在 360° 环镜与俯仰视角下始终细腻可见 */
function createCrossedRaindropGeometry(width: number, height: number): THREE.BufferGeometry {
  const hw = width * 0.5;
  const hh = height * 0.5;
  const positions = new Float32Array([
    // Plane XY
    -hw, -hh, 0,   hw, -hh, 0,   hw, hh, 0,
    -hw, -hh, 0,   hw, hh, 0,   -hw, hh, 0,
    // Plane ZY
    0, -hh, -hw,   0, -hh, hw,   0, hh, hw,
    0, -hh, -hw,   0, hh, hw,    0, hh, -hw,
  ]);
  const uvs = new Float32Array([
    0, 0,  1, 0,  1, 1,
    0, 0,  1, 1,  0, 1,
    0, 0,  1, 0,  1, 1,
    0, 0,  1, 1,  0, 1,
  ]);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  return geo;
}

export class ArenaVisual implements IArenaVisual {
  public readonly group = new THREE.Group();

  private readonly floorOverlayMat: THREE.ShaderMaterial;
  private readonly wallMesh: THREE.Mesh;
  private readonly wallMat: THREE.ShaderMaterial;
  private readonly skyDomeMat: THREE.ShaderMaterial;
  private readonly beaconMat: THREE.ShaderMaterial;
  private readonly rainMat: THREE.ShaderMaterial;
  private readonly mistMat: THREE.ShaderMaterial;
  private readonly billboardMats: THREE.ShaderMaterial[] = [];
  private readonly edgeLampMat: THREE.MeshStandardMaterial;
  private readonly mistSheets: FogDriftSheet[] = [];

  private readonly dummy = new THREE.Object3D();
  private readonly tmpCamPos = new THREE.Vector3();

  private impactCursor = 0;
  private elapsedTime = 0;

  // 资源追踪，确保 dispose 100% 无泄漏释放
  private readonly geometries: THREE.BufferGeometry[] = [];
  private readonly materials: THREE.Material[] = [];
  private readonly textures: THREE.Texture[] = [];
  private readonly instancedMeshes: THREE.InstancedMesh[] = [];

  private readonly calmEdgeLampColor = new THREE.Color(0xc8dcf2);
  private readonly odEdgeLampColor = new THREE.Color(0xd9483b);

  constructor(textures: ProceduralTexturePack) {
    this.group.name = 'CyberRooftopHelipadArena';

    // 1. 阴雨冷灰蓝赛博摩天楼天穹 (fog: false, renderOrder: -100)
    const skyGeo = this.trackGeo(new THREE.SphereGeometry(360, 32, 20));
    this.skyDomeMat = this.trackMat(createSkyDomeMaterial());
    const skyMesh = new THREE.Mesh(skyGeo, this.skyDomeMat);
    skyMesh.renderOrder = -100;
    skyMesh.frustumCulled = false;
    this.group.add(skyMesh);

    // 2. 湿润反光深灰混凝土/拉丝钢板圆形停机坪 (R = 18.5m) + 向下延伸的巨型摩天大楼顶层主体
    const wetRoughnessTex = this.trackTex(this.createWetHelipadRoughnessTexture());
    const facadeWindowTex = this.trackTex(this.createSkyscraperWindowTexture());
    this.buildHelipadAndHostTower(textures, wetRoughnessTex, facadeWindowTex);

    // 3. 上层停机坪 Shader：双嵌入式冷白发光圆环 (R=7.2m / 13.5m) + 拼缝 + 雨滴涟漪 + 淡白冲击波
    const overlayGeo = this.trackGeo(new THREE.CircleGeometry(STAGE_RADIUS, 96));
    overlayGeo.rotateX(-Math.PI * 0.5);
    this.floorOverlayMat = this.trackMat(createArenaFloorOverlayMaterial(STAGE_RADIUS));
    const overlayMesh = new THREE.Mesh(overlayGeo, this.floorOverlayMat);
    overlayMesh.position.y = 0.014;
    overlayMesh.renderOrder = 1;
    this.group.add(overlayMesh);

    // 4. 终局缩圈低矮警戒光幕（非缩圈期间完全隐形，不遮挡楼顶开阔视野）
    const wallGeo = this.trackGeo(new THREE.CylinderGeometry(1, 1, 2.2, 64, 1, true));
    wallGeo.translate(0, 1.1, 0);
    this.wallMat = this.trackMat(createArenaWallMaterial());
    this.wallMesh = new THREE.Mesh(wallGeo, this.wallMat);
    this.wallMesh.scale.set(STAGE_RADIUS, 1, STAGE_RADIUS);
    this.wallMesh.visible = false;
    this.wallMesh.renderOrder = 3;
    this.group.add(this.wallMesh);

    // 5. 停机坪外缘工业混凝土女儿墙、防坠金属栏杆、低矮警示微灯柱与外檐楼顶设备箱
    this.edgeLampMat = this.buildHelipadPerimeter();

    // 6. 38 座高耸雨雾赛博摩天大楼天际线 + 顶部航空红灯 + 4 面巨型柔雾霓虹城市广告巨幕
    this.beaconMat = this.buildCyberSkylineAndBillboards(facadeWindowTex);

    // 7. 450 条 GPU 驱动高速斜落细雨丝 (InstancedMesh, frustumCulled = false)
    this.rainMat = this.buildDynamicRainStreaks(450);

    // 8. 14 片停机坪外围低空贴地流动冷湿雾 (NormalBlending, opacity <= 0.14)
    this.mistMat = this.buildLowAltitudeMist();
  }

  private trackGeo<T extends THREE.BufferGeometry>(g: T): T {
    this.geometries.push(g);
    return g;
  }

  private trackMat<T extends THREE.Material>(m: T): T {
    this.materials.push(m);
    return m;
  }

  private trackTex<T extends THREE.Texture>(t: T): T {
    this.textures.push(t);
    return t;
  }

  private trackInstanced(mesh: THREE.InstancedMesh): THREE.InstancedMesh {
    this.instancedMeshes.push(mesh);
    return mesh;
  }

  /**
   * 离屏生成停机坪湿润水洼粗糙度贴图：
   * 灰度值越暗越光滑（水洼镜面反光倒映机甲与远景微光），越亮越偏湿润沥青/混凝土微哑光。
   */
  private createWetHelipadRoughnessTexture(): THREE.CanvasTexture {
    const size = 512;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d')!;
    const rand = mulberry32(20260401);

    // 湿润深灰混凝土基础粗糙度 (~0.56)
    ctx.fillStyle = '#909090';
    ctx.fillRect(0, 0, size, size);

    // 细密拉丝钢板/雨打沥青颗粒微纹理
    for (let i = 0; i < 3200; i++) {
      const x = rand() * size;
      const y = rand() * size;
      const w = 2 + rand() * 14;
      const v = 110 + Math.floor(rand() * 72);
      ctx.fillStyle = `rgba(${v},${v},${v},0.20)`;
      ctx.fillRect(x, y, w, 1.5);
    }

    // 自然不规则雨水浅洼（暗灰 -> 极光滑镜面水膜，精准倒映机甲与发光环！）
    for (let i = 0; i < 42; i++) {
      const cx = rand() * size;
      const cy = rand() * size;
      const rx = 24 + rand() * 68;
      const grad = ctx.createRadialGradient(cx, cy, rx * 0.12, cx, cy, rx);
      const puddleDepth = 36 + Math.floor(rand() * 34); // roughness ~0.14..0.27
      grad.addColorStop(0, `rgba(${puddleDepth},${puddleDepth},${puddleDepth},0.78)`);
      grad.addColorStop(0.55, `rgba(${puddleDepth + 24},${puddleDepth + 24},${puddleDepth + 24},0.42)`);
      grad.addColorStop(1, 'rgba(144,144,144,0.0)');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(cx, cy, rx, 0, Math.PI * 2);
      ctx.fill();
    }

    // 干湿过渡微斑，增加真实建筑楼顶风化层次
    for (let i = 0; i < 24; i++) {
      const cx = rand() * size;
      const cy = rand() * size;
      const r = 18 + rand() * 44;
      const grad = ctx.createRadialGradient(cx, cy, 2, cx, cy, r);
      grad.addColorStop(0, 'rgba(196,196,196,0.34)');
      grad.addColorStop(1, 'rgba(196,196,196,0.0)');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.fill();
    }

    const tex = new THREE.CanvasTexture(canvas);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(3, 3);
    tex.anisotropy = 8;
    tex.needsUpdate = true;
    return tex;
  }

  /**
   * 离屏生成摩天大楼稀疏高层窗户点光贴图：
   * 绝大部分窗格为暗幕墙，仅稀疏点缀冷白/淡青/微暖办公层灯火，高级不花哨。
   */
  private createSkyscraperWindowTexture(): THREE.CanvasTexture {
    const w = 256;
    const h = 512;
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d')!;
    const rand = mulberry32(884217);

    ctx.fillStyle = '#000000';
    ctx.fillRect(0, 0, w, h);

    const cols = 16;
    const rows = 56;
    const cw = w / cols;
    const rh = h / rows;

    for (let r = 0; r < rows; r++) {
      // 部分楼层为设备暗层，其余楼层有稀疏零星灯光
      const floorLitBias = rand() < 0.24 ? 0.02 : rand() < 0.55 ? 0.10 : 0.19;
      for (let c = 0; c < cols; c++) {
        const roll = rand();
        if (roll < floorLitBias) {
          const warmRoll = rand();
          const lum = 0.45 + rand() * 0.55;
          let colorStr: string;
          if (warmRoll < 0.34) {
            // 稀疏暖琥珀办公室微光
            colorStr = `rgb(${Math.floor(235 * lum)},${Math.floor(178 * lum)},${Math.floor(115 * lum)})`;
          } else if (warmRoll < 0.78) {
            // 冷白阴雨夜窗光
            colorStr = `rgb(${Math.floor(175 * lum)},${Math.floor(208 * lum)},${Math.floor(240 * lum)})`;
          } else {
            // 极少冷青赛博机房微光
            colorStr = `rgb(${Math.floor(105 * lum)},${Math.floor(195 * lum)},${Math.floor(235 * lum)})`;
          }
          ctx.fillStyle = colorStr;
          ctx.fillRect(c * cw + 2.5, r * rh + 2.5, cw - 5, rh - 5);
        }
      }
    }

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.anisotropy = 4;
    tex.needsUpdate = true;
    return tex;
  }

  /**
   * 停机坪主体 + 悬挑钢托架 + 向下延伸至 -165m 的巨型摩天大楼顶层建筑主体
   */
  private buildHelipadAndHostTower(
    textures: ProceduralTexturePack,
    wetRoughnessTex: THREE.CanvasTexture,
    facadeWindowTex: THREE.CanvasTexture,
  ): void {
    // 1. 湿润反光深灰混凝土/拉丝钢板圆形停机坪 (R = 18.5m)
    const padGeo = this.trackGeo(
      new THREE.CylinderGeometry(STAGE_RADIUS, STAGE_RADIUS + 0.35, 1.35, 72, 1),
    );
    padGeo.translate(0, -0.675, 0);
    const padMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x222832,
        metalness: 0.45,
        roughness: 0.72,
        envMapIntensity: 0.88,
        bumpMap: textures.floorBumpMap,
        bumpScale: 0.018,
        roughnessMap: wetRoughnessTex,
      }),
    );
    const padMesh = new THREE.Mesh(padGeo, padMat);
    padMesh.receiveShadow = true;
    this.group.add(padMesh);

    // 停机坪外缘厚重混凝土包边钢梁圈
    const edgeRingGeo = this.trackGeo(
      new THREE.CylinderGeometry(STAGE_RADIUS + 0.65, STAGE_RADIUS + 0.45, 0.82, 72, 1, true),
    );
    edgeRingGeo.translate(0, -0.45, 0);
    const concreteMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x1d232d,
        metalness: 0.35,
        roughness: 0.62,
        envMapIntensity: 0.55,
      }),
    );
    const edgeRingMesh = new THREE.Mesh(edgeRingGeo, concreteMat);
    edgeRingMesh.receiveShadow = true;
    this.group.add(edgeRingMesh);

    // 2. 悬挑停机坪下方 12 根斜向重工钢支撑托架 (InstancedMesh)
    const strutCount = 12;
    const strutGeo = this.trackGeo(new THREE.BoxGeometry(0.85, 6.4, 1.15));
    const darkSteelMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x181f29,
        metalness: 0.72,
        roughness: 0.46,
        envMapIntensity: 0.65,
      }),
    );
    const struts = this.trackInstanced(
      new THREE.InstancedMesh(strutGeo, darkSteelMat, strutCount),
    );
    struts.frustumCulled = false;
    for (let i = 0; i < strutCount; i++) {
      const ang = (i / strutCount) * Math.PI * 2;
      const r = STAGE_RADIUS - 2.2;
      this.dummy.position.set(Math.cos(ang) * r, -3.5, Math.sin(ang) * r);
      this.dummy.rotation.set(0, -ang + Math.PI * 0.5, 0);
      this.dummy.rotateX(-0.56);
      this.dummy.scale.set(1, 1, 1);
      this.dummy.updateMatrix();
      struts.setMatrixAt(i, this.dummy.matrix);
    }
    struts.instanceMatrix.needsUpdate = true;
    this.group.add(struts);

    // 3. 向下延伸的巨型摩天大楼顶层建筑主体（退台混凝土屋顶平台 + 160m 深建筑塔身）
    // 上层屋顶设备基座平台（宽 42m × 42m，位于停机坪下方 -1.35m ~ -10m）
    const roofDeckGeo = this.trackGeo(new THREE.BoxGeometry(42, 8.6, 42));
    roofDeckGeo.translate(0, -5.65, 0);
    const roofDeckMesh = new THREE.Mesh(roofDeckGeo, concreteMat);
    roofDeckMesh.receiveShadow = true;
    this.group.add(roofDeckMesh);

    // 主楼中段退台躯干（宽 48m × 48m，-10m ~ -165m，带稀疏高层幕墙窗光）
    const towerBodyGeo = this.trackGeo(new THREE.BoxGeometry(48, 155, 48));
    towerBodyGeo.translate(0, -87.5, 0);
    const hostTowerMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x18202c,
        metalness: 0.58,
        roughness: 0.36,
        envMapIntensity: 0.72,
        emissive: new THREE.Color(0xc8dcf0),
        emissiveMap: facadeWindowTex,
        emissiveIntensity: 0.38,
      }),
    );
    const hostTowerMesh = new THREE.Mesh(towerBodyGeo, hostTowerMat);
    this.group.add(hostTowerMesh);

    // 摩天楼四角竖向重工结构立柱棱肋，俯拍时轮廓硬朗有建筑实感
    const cornerRibGeo = this.trackGeo(new THREE.BoxGeometry(4.2, 162, 4.2));
    const cornerRibs = this.trackInstanced(
      new THREE.InstancedMesh(cornerRibGeo, darkSteelMat, 4),
    );
    cornerRibs.frustumCulled = false;
    const cornerOffsets = [
      [-22.8, -22.8],
      [22.8, -22.8],
      [-22.8, 22.8],
      [22.8, 22.8],
    ];
    for (let i = 0; i < 4; i++) {
      this.dummy.position.set(cornerOffsets[i][0], -82, cornerOffsets[i][1]);
      this.dummy.rotation.set(0, 0, 0);
      this.dummy.scale.set(1, 1, 1);
      this.dummy.updateMatrix();
      cornerRibs.setMatrixAt(i, this.dummy.matrix);
    }
    cornerRibs.instanceMatrix.needsUpdate = true;
    this.group.add(cornerRibs);
  }

  /**
   * 停机坪外缘一圈低矮厚重的深灰工业混凝土女儿墙、防坠金属栏杆、低矮警示柱与外檐设备箱 (R = 18.5m)
   */
  private buildHelipadPerimeter(): THREE.MeshStandardMaterial {
    const concreteParapetMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x242c37,
        metalness: 0.32,
        roughness: 0.58,
        envMapIntensity: 0.55,
      }),
    );

    const railSteelMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x364150,
        metalness: 0.82,
        roughness: 0.34,
        envMapIntensity: 0.80,
      }),
    );

    // 1. 18 段低矮厚重工业混凝土女儿墙挡边（留出排水间隙，高仅 0.42m 绝不挡平拍机甲）
    const segCount = 18;
    const wallSegGeo = this.trackGeo(new THREE.BoxGeometry(5.2, 0.42, 0.56));
    wallSegGeo.translate(0, 0.21, 0);
    const parapetWalls = this.trackInstanced(
      new THREE.InstancedMesh(wallSegGeo, concreteParapetMat, segCount),
    );
    parapetWalls.castShadow = true;
    parapetWalls.receiveShadow = true;
    parapetWalls.frustumCulled = false;

    for (let i = 0; i < segCount; i++) {
      const ang = (i / segCount) * Math.PI * 2;
      const r = STAGE_RADIUS + 0.14;
      this.dummy.position.set(Math.cos(ang) * r, 0, Math.sin(ang) * r);
      this.dummy.rotation.set(0, -ang + Math.PI * 0.5, 0);
      this.dummy.scale.set(1, 1, 1);
      this.dummy.updateMatrix();
      parapetWalls.setMatrixAt(i, this.dummy.matrix);
    }
    parapetWalls.instanceMatrix.needsUpdate = true;
    this.group.add(parapetWalls);

    // 2. 36 根细长防坠金属栏杆立柱 + 2 圈极细金属护栏横杆 (高 1.02m)
    const postCount = 36;
    const postGeo = this.trackGeo(new THREE.CylinderGeometry(0.036, 0.044, 1.04, 6));
    postGeo.translate(0, 0.52, 0);
    const posts = this.trackInstanced(
      new THREE.InstancedMesh(postGeo, railSteelMat, postCount),
    );
    posts.castShadow = true;
    posts.frustumCulled = false;

    for (let i = 0; i < postCount; i++) {
      const ang = (i / postCount) * Math.PI * 2;
      const r = STAGE_RADIUS + 0.34;
      this.dummy.position.set(Math.cos(ang) * r, 0, Math.sin(ang) * r);
      this.dummy.rotation.set(0, 0, 0);
      this.dummy.scale.set(1, 1, 1);
      this.dummy.updateMatrix();
      posts.setMatrixAt(i, this.dummy.matrix);
    }
    posts.instanceMatrix.needsUpdate = true;
    this.group.add(posts);

    // 上下双层防坠细金属圆环扶手
    for (const railY of [0.64, 1.02]) {
      const railGeo = this.trackGeo(new THREE.TorusGeometry(STAGE_RADIUS + 0.34, 0.028, 6, 72));
      railGeo.rotateX(Math.PI * 0.5);
      const railMesh = new THREE.Mesh(railGeo, railSteelMat);
      railMesh.position.y = railY;
      this.group.add(railMesh);
    }

    // 3. 18 枚停机坪边缘低矮工业防撞警示柱与微光灯头（极克制冷白微光，不糊 Bloom）
    const bollardGeo = this.trackGeo(new THREE.CylinderGeometry(0.11, 0.14, 0.62, 8));
    bollardGeo.translate(0, 0.31, 0);
    const bollards = this.trackInstanced(
      new THREE.InstancedMesh(bollardGeo, railSteelMat, segCount),
    );
    bollards.frustumCulled = false;

    const lampGeo = this.trackGeo(new THREE.CylinderGeometry(0.085, 0.085, 0.09, 8));
    lampGeo.translate(0, 0.64, 0);
    const edgeLampMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xdceafa,
        emissive: new THREE.Color(0xc8dcf2),
        emissiveIntensity: 0.55,
        roughness: 0.25,
      }),
    );
    const lamps = this.trackInstanced(
      new THREE.InstancedMesh(lampGeo, edgeLampMat, segCount),
    );
    lamps.frustumCulled = false;

    for (let i = 0; i < segCount; i++) {
      const ang = ((i + 0.5) / segCount) * Math.PI * 2;
      const r = STAGE_RADIUS - 0.18;
      this.dummy.position.set(Math.cos(ang) * r, 0, Math.sin(ang) * r);
      this.dummy.rotation.set(0, 0, 0);
      this.dummy.scale.set(1, 1, 1);
      this.dummy.updateMatrix();
      bollards.setMatrixAt(i, this.dummy.matrix);
      lamps.setMatrixAt(i, this.dummy.matrix);
    }
    bollards.instanceMatrix.needsUpdate = true;
    lamps.instanceMatrix.needsUpdate = true;
    this.group.add(bollards, lamps);

    // 4. 停机坪外檐四周 4 组楼顶散热风机箱/检修平台（藏于外侧下方 y=-1.3..+0.35，俯拍极具实拍细节）
    const hvacGeo = this.trackGeo(new THREE.BoxGeometry(3.4, 1.65, 2.2));
    const hvacUnits = this.trackInstanced(
      new THREE.InstancedMesh(hvacGeo, concreteParapetMat, 4),
    );
    hvacUnits.frustumCulled = false;
    const hvacAngles = [Math.PI * 0.25, Math.PI * 0.75, Math.PI * 1.25, Math.PI * 1.75];
    for (let i = 0; i < 4; i++) {
      const ang = hvacAngles[i];
      const r = STAGE_RADIUS + 2.35;
      this.dummy.position.set(Math.cos(ang) * r, -0.55, Math.sin(ang) * r);
      this.dummy.rotation.set(0, -ang + Math.PI * 0.5, 0);
      this.dummy.scale.set(1, 1, 1);
      this.dummy.updateMatrix();
      hvacUnits.setMatrixAt(i, this.dummy.matrix);
    }
    hvacUnits.instanceMatrix.needsUpdate = true;
    this.group.add(hvacUnits);

    return edgeLampMat;
  }

  /**
   * 38 座高耸雨雾赛博摩天大楼天际线 (R = 48m ~ 190m, 高 90m ~ 260m)
   * + 楼顶微弱航空障碍红灯 + 4 面远景核心摩天楼巨型柔雾霓虹城市广告巨幕 (致敬 00:00 & 00:16)
   */
  private buildCyberSkylineAndBillboards(
    facadeWindowTex: THREE.CanvasTexture,
  ): THREE.ShaderMaterial {
    const rand = mulberry32(404917);

    interface TowerSpec {
      x: number;
      z: number;
      w: number;
      d: number;
      h: number;
      topY: number;
      yaw: number;
      hasSpire: boolean;
      billboardStyle?: number;
    }

    const towers: TowerSpec[] = [];

    // 先布置 4 栋处于黄金视觉方位的核心前景/中景赛博巨塔（镶嵌巨型柔雾霓虹城市广告巨幕）
    // 0: 暖橙/品红渐变巨屏 (致敬 00:00)
    // 1: 电光紫全息楼面屏 (致敬 00:16 左)
    // 2: 冷青赛博数据巨屏 (致敬 00:16 右)
    // 3: 暖金橙/绯红补位屏 (360° 环绕镜头背面同样酷炫)
    const heroSpecs: readonly [number, number, number, number, number, number][] = [
      // [angleRad, dist, width, depth, totalH, topY]
      [-Math.PI * 0.42, 74, 28, 22, 195, 64],   // 北偏东：暖橙品红巨屏
      [-Math.PI * 0.68, 82, 24, 22, 215, 76],   // 北偏西：电光紫全息屏
      [-Math.PI * 0.14, 78, 26, 20, 188, 58],   // 东偏北：冷青赛博数据屏
      [Math.PI * 0.66, 86, 26, 22, 200, 62],    // 南偏西：暖琥珀/品红补位屏
    ];

    for (let i = 0; i < heroSpecs.length; i++) {
      const [ang, dist, w, d, h, topY] = heroSpecs[i];
      const x = Math.cos(ang) * dist;
      const z = Math.sin(ang) * dist;
      // 面向原点停机坪
      const yaw = Math.atan2(-x, -z);
      towers.push({
        x,
        z,
        w,
        d,
        h,
        topY,
        yaw,
        hasSpire: i % 2 === 0,
        billboardStyle: i,
      });
    }

    // 再环绕 360° 错落布置 34 座宏伟暗影摩天大楼（总计 38 座，半径 48m ~ 190m，高 90m ~ 260m）
    const ringCount = 34;
    for (let i = 0; i < ringCount; i++) {
      const baseAng = (i / ringCount) * Math.PI * 2 + (rand() - 0.5) * 0.11;
      // 分内中外三圈错落分布，形成深邃的摩天楼峡谷纵深
      const tier = i % 3;
      const dist =
        tier === 0
          ? 52 + rand() * 28
          : tier === 1
            ? 86 + rand() * 44
            : 132 + rand() * 56;
      const x = Math.cos(baseAng) * dist;
      const z = Math.sin(baseAng) * dist;

      // 避免与 4 栋英雄广告塔重叠
      let tooClose = false;
      for (let j = 0; j < heroSpecs.length; j++) {
        const dx = x - towers[j].x;
        const dz = z - towers[j].z;
        if (dx * dx + dz * dz < 26 * 26) {
          tooClose = true;
          break;
        }
      }
      const finalDist = tooClose ? dist + 34 : dist;
      const fx = Math.cos(baseAng) * finalDist;
      const fz = Math.sin(baseAng) * finalDist;

      const w = 14 + rand() * 20;
      const d = 14 + rand() * 20;
      const h = 95 + rand() * 165; // 95m ~ 260m
      // 楼顶标高错落分布在 +16m ~ +112m（越远越高大，天际线层次史诗感极强）
      const topY = 16 + tier * 20 + rand() * 54;
      const yaw = (rand() - 0.5) * 0.5 + baseAng;

      towers.push({
        x: fx,
        z: fz,
        w,
        d,
        h,
        topY,
        yaw,
        hasSpire: rand() > 0.42,
      });
    }

    const totalTowers = towers.length;

    // 1. 摩天大楼主塔身 (InstancedMesh, 受场景 FogExp2(0x283546, 0.0082) 自然吞吐！)
    const bodyGeo = this.trackGeo(new THREE.BoxGeometry(1, 1, 1));
    const bodyMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x1a2433,
        metalness: 0.52,
        roughness: 0.42,
        envMapIntensity: 0.72,
        emissive: new THREE.Color(0xc2daf2),
        emissiveMap: facadeWindowTex,
        emissiveIntensity: 0.36,
      }),
    );
    const bodyInstanced = this.trackInstanced(
      new THREE.InstancedMesh(bodyGeo, bodyMat, totalTowers),
    );
    bodyInstanced.frustumCulled = false;

    // 2. 摩天大楼顶部退台冠层 / 屋顶设备层 (InstancedMesh)
    const crownGeo = this.trackGeo(new THREE.BoxGeometry(1, 1, 1));
    const crownMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x151e2b,
        metalness: 0.65,
        roughness: 0.48,
        envMapIntensity: 0.65,
      }),
    );
    const crownInstanced = this.trackInstanced(
      new THREE.InstancedMesh(crownGeo, crownMat, totalTowers),
    );
    crownInstanced.frustumCulled = false;

    // 3. 摩天大楼顶部避雷通讯尖塔天线
    const spireTowers = towers.filter((t) => t.hasSpire);
    const spireGeo = this.trackGeo(new THREE.CylinderGeometry(0.08, 0.36, 1, 5));
    const spireInstanced = this.trackInstanced(
      new THREE.InstancedMesh(spireGeo, crownMat, Math.max(1, spireTowers.length)),
    );
    spireInstanced.frustumCulled = false;

    // 4. 楼顶微弱航空障碍红灯 (InstancedMesh + 实例中心统一相位异步闪烁 + 匹配冷灰蓝雨雾衰减)
    const beaconGeo = this.trackGeo(new THREE.OctahedronGeometry(0.45, 0));
    const beaconMat = this.trackMat(
      new THREE.ShaderMaterial({
        uniforms: {
          uTime: { value: 0 },
          uOverdrive: { value: 0 },
          uUltDim: { value: 0 },
        },
        vertexShader: /* glsl */ `
          varying float vPhase;
          varying float vFogDist;
          void main() {
            vec4 instPos = vec4(position, 1.0);
            vec4 centerLocal = vec4(0.0, 0.0, 0.0, 1.0);
            #ifdef USE_INSTANCING
              instPos = instanceMatrix * instPos;
              centerLocal = instanceMatrix * centerLocal;
            #endif
            vec4 wp = modelMatrix * instPos;
            vec4 centerWp = modelMatrix * centerLocal;
            // 用实例中心计算统一相位，彻底避免单灯跨网格裂半闪烁
            vPhase = fract(sin(dot(floor(centerWp.xz * 0.2), vec2(12.9898, 78.233))) * 43758.5453) * 6.2831853;
            vec4 mvPos = viewMatrix * wp;
            vFogDist = length(mvPos.xyz);
            gl_Position = projectionMatrix * mvPos;
          }
        `,
        fragmentShader: /* glsl */ `
          precision highp float;
          uniform float uTime;
          uniform float uOverdrive;
          uniform float uUltDim;
          varying float vPhase;
          varying float vFogDist;

          void main() {
            float freq = mix(1.8, 4.2, uOverdrive);
            float pulse = smoothstep(0.40, 0.96, 0.5 + 0.5 * sin(uTime * freq + vPhase));
            float flash = 0.20 + 0.80 * (pulse * pulse);

            // 物理指数雨雾柔和衰减，远楼航标融入雨雾不违和
            float fogD = vFogDist * 0.0082;
            float fogVis = exp(-(fogD * fogD));
            vec3 fogCol = mix(vec3(0.022, 0.036, 0.058), vec3(0.013, 0.020, 0.035), uOverdrive);

            vec3 redLamp = vec3(1.55, 0.14, 0.12) * flash * (1.0 - uUltDim * 0.45);
            vec3 col = mix(fogCol, redLamp, clamp(fogVis * 1.15, 0.12, 1.0));
            gl_FragColor = vec4(col, 1.0);
          }
        `,
        fog: false,
      }),
    );
    const beaconPositions: THREE.Vector3[] = [];

    let spireIdx = 0;
    const toneColor = new THREE.Color();

    for (let i = 0; i < totalTowers; i++) {
      const t = towers[i];
      const centerY = t.topY - t.h * 0.5;

      // 主塔身
      this.dummy.position.set(t.x, centerY, t.z);
      this.dummy.rotation.set(0, t.yaw, 0);
      this.dummy.scale.set(t.w, t.h, t.d);
      this.dummy.updateMatrix();
      bodyInstanced.setMatrixAt(i, this.dummy.matrix);

      // 每座大楼微妙冷灰蓝明暗差异，打破单一色块感
      const shade = 0.78 + (i % 5) * 0.085;
      toneColor.setRGB(0.86 * shade, 0.94 * shade, 1.06 * shade);
      bodyInstanced.setColorAt(i, toneColor);

      // 退台冠层
      const crownH = 5.5 + (i % 4) * 3.8;
      const crownW = t.w * (0.58 + (i % 3) * 0.1);
      const crownD = t.d * (0.58 + ((i + 1) % 3) * 0.1);
      this.dummy.position.set(t.x, t.topY + crownH * 0.5 - 0.4, t.z);
      this.dummy.rotation.set(0, t.yaw, 0);
      this.dummy.scale.set(crownW, crownH, crownD);
      this.dummy.updateMatrix();
      crownInstanced.setMatrixAt(i, this.dummy.matrix);

      // 避雷天线与航空障碍红灯
      if (t.hasSpire) {
        const spireH = 12 + (i % 4) * 6.5;
        const spireBaseY = t.topY + crownH - 0.5;
        this.dummy.position.set(t.x, spireBaseY + spireH * 0.5, t.z);
        this.dummy.rotation.set(0, 0, 0);
        this.dummy.scale.set(1, spireH, 1);
        this.dummy.updateMatrix();
        spireInstanced.setMatrixAt(spireIdx++, this.dummy.matrix);
        beaconPositions.push(new THREE.Vector3(t.x, spireBaseY + spireH + 0.5, t.z));
      } else {
        // 无天线则于楼顶一角放置微弱红灯
        const c = Math.cos(t.yaw);
        const s = Math.sin(t.yaw);
        const ox = crownW * 0.44;
        const oz = crownD * 0.44;
        beaconPositions.push(
          new THREE.Vector3(
            t.x + ox * c - oz * s,
            t.topY + crownH + 0.35,
            t.z + ox * s + oz * c,
          ),
        );
      }

      // 镶嵌 4 面核心远景摩天楼巨型柔雾霓虹城市广告巨幕
      if (t.billboardStyle !== undefined) {
        this.mountNeonBillboardOnTower(t.x, t.z, t.w, t.d, t.topY, t.yaw, t.billboardStyle);
      }
    }

    bodyInstanced.instanceMatrix.needsUpdate = true;
    if (bodyInstanced.instanceColor) bodyInstanced.instanceColor.needsUpdate = true;
    crownInstanced.instanceMatrix.needsUpdate = true;
    spireInstanced.instanceMatrix.needsUpdate = true;

    const beaconInstanced = this.trackInstanced(
      new THREE.InstancedMesh(beaconGeo, beaconMat, Math.max(1, beaconPositions.length)),
    );
    beaconInstanced.frustumCulled = false;
    for (let i = 0; i < beaconPositions.length; i++) {
      this.dummy.position.copy(beaconPositions[i]);
      this.dummy.rotation.set(0, 0, 0);
      this.dummy.scale.set(1, 1, 1);
      this.dummy.updateMatrix();
      beaconInstanced.setMatrixAt(i, this.dummy.matrix);
    }
    beaconInstanced.instanceMatrix.needsUpdate = true;

    this.group.add(bodyInstanced, crownInstanced, spireInstanced, beaconInstanced);
    return beaconMat;
  }

  /**
   * 在远景核心摩天楼立面上镶嵌巨型柔雾霓虹城市广告巨幕（致敬参考片 00:00 & 00:16）：
   * - style 0: 暖橙/绯红/品红渐变巨屏（00:00 经典主背景！）
   * - style 1: 电光紫/靛青纵深全息屏（00:16 左楼！）
   * - style 2: 冷青/冰蓝赛博数据流巨屏（00:16 右楼！）
   * - style 3: 暖琥珀金/紫红都市流光巨屏（360° 背面呼应）
   */
  private mountNeonBillboardOnTower(
    tx: number,
    tz: number,
    tw: number,
    td: number,
    topY: number,
    yaw: number,
    style: number,
  ): void {
    const screenW = style === 0 ? tw * 0.88 : tw * 0.80;
    // 向中低层充分延展 (44~52m)，底边下探至 Y = 4~9m，确保水平功夫侧拍稳稳框住雨雾中的巨型霓虹广告幕！
    const screenHeights = [48, 52, 46, 44];
    const screenCenterYs = [29, 30, 27, 26];
    const screenH = screenHeights[style % screenHeights.length];
    const screenCenterY = Math.min(screenCenterYs[style % screenCenterYs.length], topY - screenH * 0.5 - 2.0);
    const screenGeo = this.trackGeo(new THREE.PlaneGeometry(screenW, screenH));

    // 主辅渐变霓虹配色（精确克制，经雨雾柔和晕染后如电影实拍 LED 幕墙）
    const palettes: readonly [number, number, number][] = [
      [0xff6e2e, 0xe8287c, 0xffc46b], // 0: 暖橙 / 品红 / 金辉 (00:00)
      [0x7a38ff, 0x268cff, 0xd866ff], // 1: 电光紫 / 靛青 / 淡紫 (00:16 左)
      [0x1ec8e8, 0x2a66e8, 0xa8f2ff], // 2: 冷青 / 冰蓝 / 亮白青 (00:16 右)
      [0xf27c2a, 0xa8288a, 0xffd27a], // 3: 暖金橙 / 霓虹紫红 (360° 补位)
    ];
    const [cA, cB, cC] = palettes[style % palettes.length];

    const mat = this.trackMat(
      new THREE.ShaderMaterial({
        uniforms: {
          uTime: { value: 0 },
          uOverdrive: { value: 0 },
          uUltDim: { value: 0 },
          uColorA: { value: new THREE.Color(cA) },
          uColorB: { value: new THREE.Color(cB) },
          uColorC: { value: new THREE.Color(cC) },
          uStyle: { value: style },
        },
        vertexShader: /* glsl */ `
          varying vec2 vUv;
          varying float vFogDist;
          void main() {
            vUv = uv;
            vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
            vFogDist = length(mvPos.xyz);
            gl_Position = projectionMatrix * mvPos;
          }
        `,
        fragmentShader: /* glsl */ `
          precision highp float;

          uniform float uTime;
          uniform float uOverdrive;
          uniform float uUltDim;
          uniform vec3 uColorA;
          uniform vec3 uColorB;
          uniform vec3 uColorC;
          uniform float uStyle;

          varying vec2 vUv;
          varying float vFogDist;

          float hash21(vec2 p) {
            p = fract(p * vec2(127.1, 311.7));
            p += dot(p, p + 34.5);
            return fract(p.x * p.y);
          }

          void main() {
            // 柔和屏幕边界暗框 + 四周羽化，避免硬贴纸感
            float edgeX = smoothstep(0.0, 0.08, vUv.x) * (1.0 - smoothstep(0.92, 1.0, vUv.x));
            float edgeY = smoothstep(0.0, 0.07, vUv.y) * (1.0 - smoothstep(0.93, 1.0, vUv.y));
            float frameMask = edgeX * edgeY;

            // 巨型柔雾霓虹渐变基底
            float diag = clamp(vUv.y * 0.72 + vUv.x * 0.38 + 0.08 * sin(uTime * 0.4 + uStyle), 0.0, 1.0);
            vec3 baseGrad = mix(uColorB, uColorA, smoothstep(0.12, 0.88, diag));

            // 抽象赛博广告视觉构图（柔光圆弧 / 流动全息数据条 / 扫描光带）
            vec2 p = vUv - vec2(0.5);
            float dOrb = length(p * vec2(1.0, 1.35) - vec2(0.08 * sin(uTime * 0.35 + uStyle), 0.08));
            float orbGlow = exp(-(dOrb * dOrb) * 5.5);

            // 水平/垂直赛博排版信息光条（低对比抽象字体条感，远看极逼真）
            float rowId = floor(vUv.y * 14.0);
            float colBar = step(0.32, hash21(vec2(rowId, floor(uStyle * 3.0 + 1.0))));
            float barWidth = 0.25 + 0.55 * hash21(vec2(rowId + 7.0, uStyle + 2.0));
            float textBlock = colBar *
              step(0.14, vUv.x) *
              step(vUv.x, 0.14 + barWidth * 0.72) *
              smoothstep(0.18, 0.35, fract(vUv.y * 14.0)) *
              (1.0 - smoothstep(0.68, 0.86, fract(vUv.y * 14.0)));

            // 垂直数据流（冷青/电光紫风格增强）
            float dataFlow = smoothstep(0.55, 0.98, sin(vUv.x * 42.0 + floor(vUv.x * 16.0) * 1.7)) *
                             (0.5 + 0.5 * sin(vUv.y * 18.0 + uTime * (1.8 + uStyle * 0.3)));

            // 细腻柔和 LED 扫描栅格（低频微幅，杜绝横移侧拍水平摩尔纹与栅栏闪）
            float scanline = 0.95 + 0.05 * sin(vUv.y * 48.0 - uTime * 1.2);
            float sweepY = fract(uTime * 0.14 + uStyle * 0.27);
            float dSweep = (vUv.y - sweepY) * 10.0;
            float scanBeam = exp(-(dSweep * dSweep)) * 0.32;

            vec3 screenCol = baseGrad * (0.68 + 0.42 * orbGlow);
            screenCol += uColorC * (orbGlow * 0.55 + textBlock * 0.42 + scanBeam);
            if (uStyle > 0.5 && uStyle < 2.5) {
              screenCol += uColorC * dataFlow * 0.08;
            }
            screenCol *= scanline;

            // 外缘柔光晕圈模拟雨雾中霓虹广告的空气散射
            float halo = smoothstep(0.0, 0.18, vUv.x) * (1.0 - smoothstep(0.82, 1.0, vUv.x)) *
                         smoothstep(0.0, 0.16, vUv.y) * (1.0 - smoothstep(0.84, 1.0, vUv.y));
            vec3 finalScreen = screenCol * mix(0.45, 1.42, frameMask);

            // 按场景 FogExp2(0x283546, 0.0082) 柔和融入雨雾（保留约 48%~65% 穿透霓虹感，像参考片般朦胧高级）
            float fogD = vFogDist * 0.0072;
            float fogTrans = exp(-(fogD * fogD));
            vec3 fogTint = mix(vec3(0.025, 0.042, 0.068), vec3(0.015, 0.024, 0.042), uOverdrive);
            vec3 col = mix(fogTint, finalScreen, clamp(fogTrans * 0.92, 0.28, 0.88));
            col *= (1.0 - uUltDim * 0.55);

            float alpha = clamp((frameMask * 0.92 + halo * 0.36) * (1.0 - uUltDim * 0.35), 0.0, 0.95);
            gl_FragColor = vec4(col, alpha);
          }
        `,
        transparent: true,
        depthWrite: false,
        fog: false,
      }),
    );
    this.billboardMats.push(mat);

    const mesh = new THREE.Mesh(screenGeo, mat);
    // 贴附在塔身面向停机坪的立面外侧 +0.65m 处（yaw 已经让局部 +Z 朝向停机坪中心）
    const offsetDist = td * 0.5 + 0.65;
    mesh.position.set(
      tx + Math.sin(yaw) * offsetDist,
      screenCenterY,
      tz + Math.cos(yaw) * offsetDist,
    );
    mesh.rotation.y = yaw;
    mesh.frustumCulled = false;
    mesh.renderOrder = -5;
    this.group.add(mesh);
  }

  /**
   * 450 条 GPU 驱动高速斜落细雨丝 (InstancedMesh, frustumCulled = false)
   * 顶点着色器按 uTime 驱动循环下落与微斜风切角，每帧零 CPU 矩阵遍历、零 GC 分配！
   */
  private buildDynamicRainStreaks(count: number): THREE.ShaderMaterial {
    const rand = mulberry32(773129);
    const rainGeo = this.trackGeo(createCrossedRaindropGeometry(0.018, 1.38));

    // 为每条细雨丝写入静态实例化参数：vec4(baseX, baseZ, heightPhase, speedScale)
    const aRainData = new Float32Array(count * 4);
    const aRainAlpha = new Float32Array(count);

    for (let i = 0; i < count; i++) {
      // 集中在停机坪与周边 27m 半径内，立体密度高且不挡远景天际线
      const r = Math.sqrt(rand()) * 27.5;
      const ang = rand() * Math.PI * 2;
      aRainData[i * 4 + 0] = Math.cos(ang) * r;
      aRainData[i * 4 + 1] = Math.sin(ang) * r;
      aRainData[i * 4 + 2] = rand();                  // 初始下落高度相位 [0, 1]
      aRainData[i * 4 + 3] = 0.82 + rand() * 0.42;    // 下落速度随机变化
      aRainAlpha[i] = 0.13 + rand() * 0.13;           // 柔和细腻半透明冷白雨丝 (0.13~0.26)
    }

    rainGeo.setAttribute('aRainData', new THREE.InstancedBufferAttribute(aRainData, 4));
    rainGeo.setAttribute('aRainAlpha', new THREE.InstancedBufferAttribute(aRainAlpha, 1));

    const rainMat = this.trackMat(
      new THREE.ShaderMaterial({
        uniforms: {
          uTime: { value: 0 },
          uOverdrive: { value: 0 },
          uUltDim: { value: 0 },
        },
        vertexShader: /* glsl */ `
          attribute vec4 aRainData;
          attribute float aRainAlpha;

          uniform float uTime;
          uniform float uOverdrive;

          varying vec2 vUv;
          varying float vAlpha;

          void main() {
            vUv = uv;

            float fallHeight = 30.0;
            float speed = (15.0 + uOverdrive * 4.0) * aRainData.w;
            float progress = fract(aRainData.z + (uTime * speed) / fallHeight);
            float y = (1.0 - progress) * fallHeight - 1.5;

            // 高空冷风轻微斜切雨丝 (沿 +X/+Z 微倾约 7.5°)
            float windTiltX = 0.13 + uOverdrive * 0.04;
            float windTiltZ = -0.06;
            float driftX = (progress - 0.5) * fallHeight * windTiltX;
            float driftZ = (progress - 0.5) * fallHeight * windTiltZ;

            // 将雨丝自身几何也沿风向微倾，轨迹与丝身完全一致
            vec3 localP = position;
            localP.x -= localP.y * windTiltX;
            localP.z -= localP.y * windTiltZ;

            vec3 worldPos = vec3(aRainData.x + driftX, y, aRainData.y + driftZ) + localP;
            vec4 mvPos = viewMatrix * vec4(worldPos, 1.0);
            float camDist = length(mvPos.xyz);

            // 顶部起落与触地前柔和淡入淡出 + 相机近距软淡出 (稳态侧拍清空贴脸前景雨丝频闪)
            float verticalFade = smoothstep(0.0, 0.08, progress) * (1.0 - smoothstep(0.90, 1.0, progress));
            float nearFade = smoothstep(2.6, 5.8, camDist);
            vAlpha = aRainAlpha * verticalFade * nearFade;

            gl_Position = projectionMatrix * mvPos;
          }
        `,
        fragmentShader: /* glsl */ `
          precision highp float;

          uniform float uUltDim;

          varying vec2 vUv;
          varying float vAlpha;

          void main() {
            // 中心细亮、两端尖锐柔和淡出的高速实拍运动模糊雨丝
            float lenFade = sin(vUv.y * 3.14159265);
            float widthFade = 1.0 - abs(vUv.x * 2.0 - 1.0);
            float streak = pow(max(lenFade, 0.0001), 1.35) * pow(max(widthFade, 0.0001), 0.7);

            // 冷白阴雨光泽，亮度严格低于 Bloom 阈值 (1.55) 绝不发糊，前景透明度压帽 <= 0.26
            vec3 rainCol = vec3(0.76, 0.86, 0.98) * (1.0 - uUltDim * 0.45);
            float alpha = clamp(vAlpha * streak * (1.0 - uUltDim * 0.35), 0.0, 0.26);
            if (alpha <= 0.004) discard;
            gl_FragColor = vec4(rainCol, alpha);
          }
        `,
        transparent: true,
        depthWrite: false,
        blending: THREE.NormalBlending,
        side: THREE.DoubleSide,
        fog: false,
      }),
    );

    const rainMesh = this.trackInstanced(new THREE.InstancedMesh(rainGeo, rainMat, count));
    rainMesh.frustumCulled = false;
    rainMesh.renderOrder = 6;

    // 写入单位矩阵，全部位置在顶点着色器内由 aRainData + uTime 高效驱动
    this.dummy.position.set(0, 0, 0);
    this.dummy.rotation.set(0, 0, 0);
    this.dummy.scale.set(1, 1, 1);
    this.dummy.updateMatrix();
    for (let i = 0; i < count; i++) {
      rainMesh.setMatrixAt(i, this.dummy.matrix);
    }
    rainMesh.instanceMatrix.needsUpdate = true;

    this.group.add(rainMesh);
    return rainMat;
  }

  /**
   * 停机坪外围低空贴地缓慢飘移的冷灰白湿雾层 (NormalBlending, opacity <= 0.14)
   * 还原参考片里风起云涌的雨雾空气流动感，同时保持停机坪中央主体极净清晰！
   */
  private buildLowAltitudeMist(): THREE.ShaderMaterial {
    const mistMat = this.trackMat(
      new THREE.ShaderMaterial({
        uniforms: {
          uTime: { value: 0 },
          uOverdrive: { value: 0 },
          uUltDim: { value: 0 },
        },
        vertexShader: /* glsl */ `
          varying vec2 vUv;
          varying vec3 vWorldPos;
          varying float vCamDist;
          void main() {
            vUv = uv;
            vec4 wp = modelMatrix * vec4(position, 1.0);
            vWorldPos = wp.xyz;
            vec4 mvPos = viewMatrix * wp;
            vCamDist = length(mvPos.xyz);
            gl_Position = projectionMatrix * mvPos;
          }
        `,
        fragmentShader: /* glsl */ `
          precision highp float;

          uniform float uTime;
          uniform float uOverdrive;
          uniform float uUltDim;

          varying vec2 vUv;
          varying vec3 vWorldPos;
          varying float vCamDist;

          float hash21(vec2 p) {
            p = fract(p * vec2(123.34, 456.21));
            p += dot(p, p + 45.32);
            return fract(p.x * p.y);
          }

          float noise2(vec2 p) {
            vec2 i = floor(p);
            vec2 f = fract(p);
            f = f * f * (3.0 - 2.0 * f);
            float a = hash21(i);
            float b = hash21(i + vec2(1.0, 0.0));
            float c = hash21(i + vec2(0.0, 1.0));
            float d = hash21(i + vec2(1.0, 1.0));
            return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
          }

          void main() {
            vec2 centered = (vUv - 0.5) * 2.0;
            float r2 = dot(centered, centered);
            if (r2 >= 1.0) discard;

            // 极柔和椭圆柔边羽化 + 贴地防切线羽化 + 相机近距软淡出
            float radial = pow(max(1.0 - r2, 0.0001), 2.1);
            float groundFade = smoothstep(-0.2, 2.2, vWorldPos.y);
            float camFade = smoothstep(2.0, 5.5, vCamDist);

            // 随风缓慢流动的双层湿雾纹理
            vec2 flowUv = vUv * vec2(2.6, 1.9) + vec2(uTime * 0.055, -uTime * 0.025) + vWorldPos.xz * 0.03;
            float n1 = noise2(flowUv);
            float n2 = noise2(flowUv * 2.1 - vec2(uTime * 0.04, 0.0));
            float wisps = smoothstep(0.24, 0.86, n1 * 0.65 + n2 * 0.35);

            // 冷灰白雨雾色调，Overdrive 时略沉冷
            vec3 mistCol = mix(vec3(0.42, 0.52, 0.64), vec3(0.28, 0.36, 0.48), uOverdrive);
            mistCol *= (1.0 - uUltDim * 0.55);

            // 严格遵守 opacity <= 0.14 铁律，轻薄高级不糊屏且零穿模硬切线
            float alpha = clamp(radial * groundFade * camFade * wisps * 0.135 * (1.0 - uUltDim * 0.45), 0.0, 0.14);
            if (alpha <= 0.003) discard;

            gl_FragColor = vec4(mistCol, alpha);
          }
        `,
        transparent: true,
        depthWrite: false,
        blending: THREE.NormalBlending,
        side: THREE.DoubleSide,
        fog: false,
      }),
    );

    const sheetGeo = this.trackGeo(new THREE.PlaneGeometry(1, 1));
    const sheetCount = 14;
    const rand = mulberry32(551903);

    for (let i = 0; i < sheetCount; i++) {
      const ang = (i / sheetCount) * Math.PI * 2 + (rand() - 0.5) * 0.2;
      const radius = 21.8 + (i % 3) * 6.0 + rand() * 3.5; // 外推至 21.8m+，确保停机坪核心区零穿模硬切线
      const baseY = 2.4 + (i % 4) * 1.45;
      const w = 18.0 + rand() * 14.0;
      const h = 6.5 + rand() * 4.5;

      const mesh = new THREE.Mesh(sheetGeo, mistMat);
      mesh.scale.set(w, h, 1);
      mesh.position.set(Math.cos(ang) * radius, baseY, Math.sin(ang) * radius);
      mesh.renderOrder = 2;
      this.group.add(mesh);

      this.mistSheets.push({
        mesh,
        baseAngle: ang,
        radius,
        baseY,
        driftSpeed: 0.018 + rand() * 0.022,
        phase: rand() * Math.PI * 2,
      });
    }

    return mistMat;
  }

  public update(state: ArenaRenderState, dt: number, camera: THREE.Camera): void {
    const safeDt = Math.min(Math.max(dt, 0), 0.1);
    this.elapsedTime += safeDt;
    const t = this.elapsedTime;
    const od = state.overdriveIntensity;
    const ultDim = state.ultDimIntensity;

    // 1. 更新停机坪地面叠加层（双冷白发光圆环 + 拼缝 + 雨滴波纹 + 淡白空气冲击涟漪）
    const fu = this.floorOverlayMat.uniforms;
    fu.uTime.value = t;
    fu.uArenaRadius.value = state.arenaRadius;
    fu.uOverdrive.value = od;
    fu.uCollapsing.value = state.isCollapsing ? 1.0 : 0.0;
    fu.uUltDim.value = ultDim;
    (fu.uP1Pos.value as THREE.Vector2).set(state.p1Pos.x, state.p1Pos.z);
    (fu.uP2Pos.value as THREE.Vector2).set(state.p2Pos.x, state.p2Pos.z);

    // 2. 终局缩圈警戒光幕（非缩圈阶段完全隐藏，保持纯粹开放楼顶停机坪）
    const showWall = state.isCollapsing;
    this.wallMesh.visible = showWall;
    if (showWall) {
      const radius = Math.max(4.0, state.arenaRadius);
      this.wallMesh.scale.set(radius, 1.0, radius);
      this.wallMat.uniforms.uTime.value = t;
      this.wallMat.uniforms.uOverdrive.value = od;
      this.wallMat.uniforms.uCollapsing.value = 1.0;
      this.wallMat.uniforms.uUltDim.value = ultDim;
    }

    // 3. 更新阴雨冷灰蓝天穹、高楼航空红灯与 4 面远景柔雾霓虹广告巨幕
    this.skyDomeMat.uniforms.uTime.value = t;
    this.skyDomeMat.uniforms.uOverdrive.value = od;
    this.skyDomeMat.uniforms.uUltDim.value = ultDim;

    this.beaconMat.uniforms.uTime.value = t;
    this.beaconMat.uniforms.uOverdrive.value = od;
    this.beaconMat.uniforms.uUltDim.value = ultDim;

    for (let i = 0; i < this.billboardMats.length; i++) {
      const bm = this.billboardMats[i].uniforms;
      bm.uTime.value = t;
      bm.uOverdrive.value = od;
      bm.uUltDim.value = ultDim;
    }

    // 4. 更新停机坪边缘防撞警示柱微灯（克制亮度 0.55，防横移跑马灯感）
    this.edgeLampMat.emissive.copy(this.calmEdgeLampColor).lerp(this.odEdgeLampColor, od * 0.75);
    this.edgeLampMat.emissiveIntensity = (0.55 + od * 0.12) * (1.0 - ultDim * 0.45);

    // 5. 更新 450 条 GPU 高速斜落细雨丝
    this.rainMat.uniforms.uTime.value = t;
    this.rainMat.uniforms.uOverdrive.value = od;
    this.rainMat.uniforms.uUltDim.value = ultDim;

    // 6. 更新停机坪外围低空贴地流动冷湿雾（缓慢环流并朝向相机水平面，零硬边穿帮）
    this.mistMat.uniforms.uTime.value = t;
    this.mistMat.uniforms.uOverdrive.value = od;
    this.mistMat.uniforms.uUltDim.value = ultDim;

    camera.getWorldPosition(this.tmpCamPos);
    for (let i = 0; i < this.mistSheets.length; i++) {
      const s = this.mistSheets[i];
      const ang = s.baseAngle + t * s.driftSpeed;
      const mx = Math.cos(ang) * s.radius;
      const mz = Math.sin(ang) * s.radius;
      const my = s.baseY + Math.sin(t * 0.45 + s.phase) * 0.45;
      s.mesh.position.set(mx, my, mz);
      // 仅绕 Y 轴水平朝向镜头，避免俯拍时压扁成怪异角度
      const yawToCam = Math.atan2(this.tmpCamPos.x - mx, this.tmpCamPos.z - mz);
      s.mesh.rotation.set(0, yawToCam, 0);
    }

    // 注：v4.0 雨雾摩天楼顶为纯粹开放式对拳停机坪，静默兼容 state.pillars / state.centralNode 而不渲染阻挡视线的全息柱与水晶球
  }

  public triggerFloorImpact(x: number, z: number, colorHex: number, strength = 1.0): void {
    const idx = this.impactCursor;
    this.impactCursor = (this.impactCursor + 1) % MAX_FLOOR_IMPACTS;
    const impacts = this.floorOverlayMat.uniforms.uImpacts.value as THREE.Vector4[];
    const colors = this.floorOverlayMat.uniforms.uImpactColors.value as THREE.Color[];
    impacts[idx].set(x, z, this.elapsedTime, strength);
    colors[idx].setHex(colorHex);
  }

  public triggerPillarHit(
    _pillarId: HoloPillarId,
    _worldPos: ReadonlyVec3,
    _colorHex: number,
  ): void {
    // 开放式楼顶停机坪无全息柱，静默兼容 IArenaVisual 契约
  }

  public reset(): void {
    const impacts = this.floorOverlayMat.uniforms.uImpacts.value as THREE.Vector4[];
    for (let i = 0; i < MAX_FLOOR_IMPACTS; i++) {
      impacts[i].set(0, 0, -99, 0);
    }
    this.impactCursor = 0;
    this.wallMesh.visible = false;
  }

  public dispose(): void {
    for (const im of this.instancedMeshes) im.dispose();
    for (const g of this.geometries) g.dispose();
    for (const m of this.materials) m.dispose();
    for (const tex of this.textures) tex.dispose();
  }
}

export function createArenaVisual(textures: ProceduralTexturePack): IArenaVisual {
  return new ArenaVisual(textures);
}
